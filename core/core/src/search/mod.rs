//! 項目の検索。名前・別名・タグ・メモ・場所・本文・形式と、プラグインの details と inspect が返した文を、表記をそろえて探す。
//! 本文を平文にしてそろえたものを索引に持ち、写しの番号で変わった項目だけを作り直す。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::library::cache::{Cache, Row};
use crate::library::text;
use crate::library::trash::Trashed;
use crate::ops::Refs;
use crate::plugin::Registry;

pub use patchouli_rules::search::fold;
use patchouli_rules::search::{
    FilterKind as Kind, Loose, Query, fold_map, marks, parse_query, strength,
};

const NOTE_LABEL: &str = "ノート";

struct Doc {
    note: bool,
    name: String,
    aliases: Vec<String>,
    tags: Vec<String>,
    memo: String,
    /// 本文を平文にしたもの。
    plain: String,
    folder: Option<String>,
    ext: String,
    /// プラグインの details と inspect が返した文。プラグインの ID と文。
    inspect: Vec<(String, String)>,
    f: Folded,
}

impl Doc {
    fn folded(self) -> Doc {
        let f = Folded {
            name: fold(&self.name),
            aliases: self.aliases.iter().map(|a| fold(a)).collect(),
            tags: self.tags.iter().map(|t| fold(t)).collect(),
            memo: fold(&self.memo),
            body: fold(&self.plain),
            ext: fold(&self.ext),
            inspect: self.inspect.iter().map(|(_, t)| fold(t)).collect(),
        };
        Doc { f, ..self }
    }
}

/// 探す欄をそろえたもの。
#[derive(Default)]
struct Folded {
    name: String,
    aliases: Vec<String>,
    tags: Vec<String>,
    memo: String,
    body: String,
    ext: String,
    inspect: Vec<String>,
}

type Texts = HashMap<String, Vec<(String, String)>>;

fn doc_of(r: Row, texts: &mut Texts) -> (String, Doc) {
    let it = r.item;
    let doc = Doc {
        note: it.note,
        name: it.name,
        aliases: it.aliases.unwrap_or_default(),
        tags: it.tags,
        memo: it.memo,
        plain: it.body.as_deref().map(text::plain_text).unwrap_or_default(),
        folder: it.folder,
        ext: it.ext,
        inspect: texts.remove(&it.id).unwrap_or_default(),
        f: Folded::default(),
    };
    (it.id, doc.folded())
}

fn trashed_doc(t: &Trashed) -> Doc {
    let w = t.words();
    Doc {
        note: t.note,
        name: t.name.clone(),
        aliases: w.aliases,
        tags: w.tags,
        memo: w.memo,
        plain: w.body.as_deref().map(text::plain_text).unwrap_or_default(),
        folder: t.parent.clone(),
        ext: t.ext.clone(),
        inspect: Vec::new(),
        f: Folded::default(),
    }
    .folded()
}

/// 開いているライブラリの検索の索引。
#[derive(Default)]
pub struct Index {
    generation: Option<u64>,
    docs: HashMap<String, Doc>,
    /// 削除済みの項目。写しに値が残らないので、探すときにファイルから読み、同じものは使い回す。
    trash: HashMap<String, (Trashed, Doc)>,
}

pub type Shared = Arc<Mutex<Index>>;

impl Index {
    fn refresh(&mut self, cache: &Cache) -> Result<(), String> {
        let (now, changed) = match self.generation {
            Some(g) => cache.changed_since(g),
            None => (cache.generation(), None),
        };
        match changed {
            Some(ids) if ids.is_empty() => {}
            Some(ids) => {
                for id in &ids {
                    self.docs.remove(id);
                }
                let rows = cache.rows_by_id(&ids)?;
                let mut texts = cache.result_texts(Some(&ids))?;
                self.docs
                    .extend(rows.into_iter().map(|r| doc_of(r, &mut texts)));
            }
            None => {
                let mut texts = cache.result_texts(None)?;
                self.docs = cache
                    .rows()?
                    .into_values()
                    .map(|r| doc_of(r, &mut texts))
                    .collect();
            }
        }
        self.generation = Some(now);
        Ok(())
    }

    fn refresh_trash(&mut self, list: &[Trashed]) {
        let mut was = std::mem::take(&mut self.trash);
        for t in list {
            let doc = match was.remove(&t.id) {
                Some((old, doc)) if old == *t => doc,
                _ => trashed_doc(t),
            };
            self.trash.insert(t.id.clone(), (t.clone(), doc));
        }
    }
}

/// 確定した絞り込み。
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Chip {
    Tag { tag: String },
    Place { place: ChipPlace },
    Ext { ext: String },
    Not { text: String },
}

#[derive(Debug, Deserialize)]
pub struct ChipPlace {
    /// None はフォルダなし
    folder: Option<String>,
}

#[derive(Debug, Default, Serialize)]
pub struct Marks {
    name: Vec<[u32; 2]>,
    place: Vec<[u32; 2]>,
    tags: Vec<Vec<[u32; 2]>>,
    why: Vec<[u32; 2]>,
}

/// 当たった項目。並べ方は、score が同じものを画面が最近開いた順などで決める。
#[derive(Debug, Serialize)]
pub struct Hit {
    pub(crate) id: String,
    score: f64,
    /// フォルダの道筋。外側から順に並べたフォルダの名前を「 / 」でつないだもの。
    #[serde(skip_serializing_if = "Option::is_none")]
    place: Option<String>,
    /// フォルダとタグからは分からない当たり（別名・メモ・本文・details と inspect の文）。
    #[serde(skip_serializing_if = "Option::is_none")]
    why: Option<String>,
    marks: Marks,
}

#[derive(Clone, Copy, PartialEq)]
enum Field {
    Name,
    Alias,
    Tag,
    Memo,
    Place,
    Body,
    Ext,
    Inspect,
}

impl Field {
    fn weight(self) -> f64 {
        match self {
            Field::Name | Field::Alias => 6.0,
            Field::Tag => 4.0,
            Field::Memo => 3.0,
            Field::Place => 2.0,
            Field::Body | Field::Ext | Field::Inspect => 1.0,
        }
    }
}

/// details と inspect の文のうち、いま使っているプラグインのもので t を含むものの番号。
fn inspect_hit(d: &Doc, t: &str, names: &HashMap<String, String>) -> Option<usize> {
    d.f.inspect
        .iter()
        .zip(&d.inspect)
        .position(|(f, (plugin, _))| names.contains_key(plugin) && f.contains(t))
}

fn best(fs: &[String], t: &str) -> f64 {
    fs.iter().map(|f| strength(f, t)).fold(0.0, f64::max)
}

fn contains(d: &Doc, place: &str, t: &str, names: &HashMap<String, String>) -> bool {
    [&d.f.name, &d.f.memo, &d.f.body, &d.f.ext]
        .into_iter()
        .chain(&d.f.aliases)
        .chain(&d.f.tags)
        .any(|f| f.contains(t))
        || place.contains(t)
        || inspect_hit(d, t, names).is_some()
}

fn fits(
    d: &Doc,
    place: &str,
    l: &Loose,
    names: &HashMap<String, String>,
    labels: &HashMap<String, String>,
    note_label: &str,
) -> bool {
    if l.text.is_empty() {
        return true;
    }
    match l.kind {
        Kind::Tag => d.f.tags.iter().any(|t| t.contains(&l.text)),
        Kind::Place => place.contains(&l.text),
        Kind::Not => !contains(d, place, &l.text, names),
        Kind::Ext => {
            d.f.ext.starts_with(&l.text)
                || if d.note {
                    note_label.contains(&l.text)
                } else if let Some(label) = labels.get(&d.ext) {
                    label.contains(&l.text)
                } else {
                    fold(&d.ext.to_uppercase()).contains(&l.text)
                }
        }
    }
}

const NEAR: [usize; 3] = [32, 1024, 32768];

fn byte_at(s: &str, chars: usize) -> usize {
    s.char_indices().nth(chars).map_or(s.len(), |(i, _)| i)
}

/// 元の文字列で、そろえた t のまわりを切り出す。
fn snippet(text: &str, t: &str, folded: &str) -> String {
    // 長い本文を丸ごと対応付けると重いので、そろえたもので当たった位置のまわりだけを対応付ける。
    // そろえても文字数はほとんど変わらないので、たいていは元の文字列の同じ位置のまわりにある
    if let Some(i) = folded.find(t) {
        let at = folded[..i].chars().count();
        let len = t.chars().count();
        for near in NEAR {
            let from = byte_at(text, at.saturating_sub(near));
            let to = from + byte_at(&text[from..], near * 2 + len);
            if let Some(s) = around(text, from, &text[from..to], t) {
                return s;
            }
        }
    }
    around(text, 0, text, t).unwrap_or_else(|| text[..byte_at(text, 24)].to_owned())
}

/// text の at から始まる part で t を探し、そのまわりを text から切り出す。
fn around(text: &str, at: usize, part: &str, t: &str) -> Option<String> {
    let (f, spans) = fold_map(part);
    let i = f.find(t)?;
    let p = at + spans[i].0;
    let end = at + spans[i + t.len() - 1].1;
    let head = text[..p].char_indices().rev().nth(7).map_or(0, |(i, _)| i);
    let tail = end + byte_at(&text[end..], 16);
    Some(format!("…{}…", &text[head..tail]))
}

fn why_of(d: &Doc, hits: &[(Field, String)], names: &HashMap<String, String>) -> Option<String> {
    let why: Vec<String> = hits
        .iter()
        .filter_map(|(field, t)| match field {
            Field::Alias => d
                .aliases
                .iter()
                .zip(&d.f.aliases)
                .find(|(_, f)| f.contains(t.as_str()))
                .map(|(a, _)| format!("別名 {a}")),
            Field::Memo => Some(format!("メモ {}", snippet(&d.memo, t, &d.f.memo))),
            Field::Inspect => {
                let i = inspect_hit(d, t, names)?;
                let (plugin, text) = &d.inspect[i];
                Some(format!(
                    "{} {}",
                    names.get(plugin)?,
                    snippet(text, t, &d.f.inspect[i])
                ))
            }
            _ => Some(format!("本文 {}", snippet(&d.plain, t, &d.f.body))),
        })
        .collect();
    (!why.is_empty()).then(|| why.join(" | "))
}

/// 開いているライブラリから探す。q は検索バーに書いたまま。
pub fn search(
    index: &Shared,
    cache: &Cache,
    plugins: &Registry,
    q: &str,
    chips: &[Chip],
) -> Result<Vec<Hit>, String> {
    let mut index = index.lock().unwrap_or_else(PoisonError::into_inner);
    index.refresh(cache)?;
    find(index.docs.iter(), cache, plugins, q, chips)
}

/// 削除済みの list から、search と同じ当たりで探し、当たったものの ID を返す。
pub fn search_trash(
    index: &Shared,
    cache: &Cache,
    plugins: &Registry,
    q: &str,
    list: &[Trashed],
) -> Result<HashSet<String>, String> {
    let mut index = index.lock().unwrap_or_else(PoisonError::into_inner);
    index.refresh_trash(list);
    let docs = index.trash.iter().map(|(id, (_, d))| (id, d));
    let hits = find(docs, cache, plugins, q, &[])?;
    Ok(hits.into_iter().map(|h| h.id).collect())
}

fn find<'a>(
    docs: impl Iterator<Item = (&'a String, &'a Doc)>,
    cache: &Cache,
    plugins: &Registry,
    q: &str,
    chips: &[Chip],
) -> Result<Vec<Hit>, String> {
    let q: Query = parse_query(q);
    let mark_terms = q.mark_terms();
    let folders = cache.folders()?;
    let refs = Refs::new(&folders);
    let places: HashMap<String, (String, String)> = folders
        .iter()
        .filter_map(|f| {
            let path = refs.path(&f.id);
            (!path.is_empty()).then(|| {
                let folded = fold(&path);
                (f.id.clone(), (path, folded))
            })
        })
        .collect();
    let has_ext_loose = q.loose.iter().any(|l| matches!(l.kind, Kind::Ext));
    let labels: HashMap<String, String> = if has_ext_loose {
        plugins
            .formats()
            .into_iter()
            .map(|f| (f.ext, fold(&f.name)))
            .collect()
    } else {
        HashMap::new()
    };
    let note_label = if has_ext_loose {
        fold(NOTE_LABEL)
    } else {
        String::new()
    };
    let names = plugins.result_names();
    let within: HashMap<&str, HashSet<String>> = chips
        .iter()
        .filter_map(|c| match c {
            Chip::Place {
                place: ChipPlace { folder: Some(f) },
            } => Some((f.as_str(), refs.within(f))),
            _ => None,
        })
        .collect();
    let nots: Vec<String> = chips
        .iter()
        .filter_map(|c| match c {
            Chip::Not { text } => Some(fold(text)),
            _ => None,
        })
        .collect();
    let mut found = Vec::new();
    for (id, d) in docs {
        let place = d.folder.as_deref().and_then(|fid| places.get(fid));
        let place_f = place.map_or("", |p| p.1.as_str());
        let chip_ok = chips.iter().all(|c| match c {
            Chip::Tag { tag } => d.tags.iter().any(|x| {
                x == tag
                    || x.strip_prefix(tag.as_str())
                        .is_some_and(|r| r.starts_with('/'))
            }),
            Chip::Ext { ext } => &d.ext == ext,
            Chip::Not { .. } => true,
            Chip::Place {
                place: ChipPlace { folder: Some(f) },
            } => d
                .folder
                .as_ref()
                .is_some_and(|x| within.get(f.as_str()).is_some_and(|s| s.contains(x))),
            Chip::Place {
                place: ChipPlace { folder: None },
            } => d.folder.is_none(),
        }) && nots.iter().all(|t| !contains(d, place_f, t, &names));
        if !chip_ok {
            continue;
        }
        if !q
            .loose
            .iter()
            .all(|l| fits(d, place_f, l, &names, &labels, &note_label))
        {
            continue;
        }
        let mut score = 0.0;
        let mut hits: Vec<(Field, String)> = Vec::new();
        let ok = q.terms.iter().all(|t| {
            let by = [
                (Field::Name, strength(&d.f.name, t)),
                (Field::Alias, best(&d.f.aliases, t)),
                (Field::Tag, best(&d.f.tags, t)),
                (Field::Memo, strength(&d.f.memo, t)),
                (Field::Place, strength(place_f, t)),
                (
                    Field::Body,
                    if d.f.body.contains(t.as_str()) {
                        1.0
                    } else {
                        0.0
                    },
                ),
                (Field::Ext, strength(&d.f.ext, t)),
                (
                    Field::Inspect,
                    if inspect_hit(d, t, &names).is_some() {
                        1.0
                    } else {
                        0.0
                    },
                ),
            ];
            let (field, s) = by.into_iter().fold(by[0], |a, b| {
                if b.0.weight() * b.1 > a.0.weight() * a.1 {
                    b
                } else {
                    a
                }
            });
            if s == 0.0 {
                return false;
            }
            score += field.weight() * s;
            if matches!(
                field,
                Field::Alias | Field::Memo | Field::Body | Field::Inspect
            ) {
                hits.push((field, t.clone()));
            }
            true
        });
        if ok {
            found.push((id, d, score, hits, place.map(|p| p.0.as_str())));
        }
    }
    found.sort_by(|a, b| b.2.total_cmp(&a.2));
    Ok(found
        .into_iter()
        .map(|(id, d, score, hits, place)| {
            let why = why_of(d, &hits, &names);
            let marks = Marks {
                name: marks(&d.name, &mark_terms),
                place: place.map(|p| marks(p, &mark_terms)).unwrap_or_default(),
                tags: d.tags.iter().map(|t| marks(t, &mark_terms)).collect(),
                why: why
                    .as_deref()
                    .map(|w| marks(w, &mark_terms))
                    .unwrap_or_default(),
            };
            Hit {
                id: id.clone(),
                score,
                place: place.map(str::to_owned),
                why,
                marks,
            }
        })
        .collect())
}
