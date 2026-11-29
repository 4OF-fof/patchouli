//! 項目の検索。名前・別名・タグ・メモ・場所・本文・形式と、プラグインの inspect が返した文を、表記をそろえて探す。
//! 本文を平文にしてそろえたものを索引に持ち、写しの番号で変わった項目だけを作り直す。

mod fold;
mod query;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use crate::library::cache::{Cache, Row};
use crate::library::{StoredGroup, StoredProject, text};
use crate::plugin::Registry;

pub use fold::fold;
use fold::{marks, strength};
use query::{Kind, Loose, Query};

const NOTE_LABEL: &str = "ノート";

struct Doc {
    note: bool,
    name: String,
    aliases: Vec<String>,
    tags: Vec<String>,
    memo: String,
    /// 本文を平文にしたもの。
    plain: String,
    project: Option<String>,
    group: Option<String>,
    ext: String,
    /// プラグインの inspect が返した文。プラグインの ID と文。
    inspect: Vec<(String, String)>,
    f: Folded,
}

/// 探す欄をそろえたもの。
struct Folded {
    name: String,
    aliases: Vec<String>,
    tags: Vec<String>,
    memo: String,
    body: String,
    ext: String,
    inspect: Vec<String>,
}

type Texts = HashMap<PathBuf, Vec<(String, String)>>;

fn doc_of(r: Row, texts: &mut Texts) -> (String, Doc) {
    let it = r.item;
    let plain = it.body.as_deref().map(text::plain_text).unwrap_or_default();
    let aliases = it.aliases.unwrap_or_default();
    let inspect = texts.remove(&it.file).unwrap_or_default();
    let f = Folded {
        name: fold(&it.name),
        aliases: aliases.iter().map(|a| fold(a)).collect(),
        tags: it.tags.iter().map(|t| fold(t)).collect(),
        memo: fold(&it.memo),
        body: fold(&plain),
        ext: fold(&it.ext),
        inspect: inspect.iter().map(|(_, t)| fold(t)).collect(),
    };
    (
        it.id,
        Doc {
            note: it.note,
            name: it.name,
            aliases,
            tags: it.tags,
            memo: it.memo,
            plain,
            project: it.project,
            group: it.group,
            ext: it.ext,
            inspect,
            f,
        },
    )
}

/// 開いているライブラリの検索の索引。
#[derive(Default)]
pub struct Index {
    generation: Option<u64>,
    docs: HashMap<String, Doc>,
}

pub type Shared = Arc<Mutex<Index>>;

impl Index {
    fn refresh(&mut self, cache: &Cache) -> Result<(), String> {
        let now = cache.generation();
        match self.generation.and_then(|g| cache.changed_since(g)) {
            Some(ids) if ids.is_empty() => {}
            Some(ids) => {
                for id in &ids {
                    self.docs.remove(id);
                }
                let rows = cache.rows_by_id(&ids)?;
                let paths: Vec<PathBuf> = rows.iter().map(|r| r.item.file.clone()).collect();
                let mut texts = cache.inspect_texts(Some(&paths))?;
                self.docs
                    .extend(rows.into_iter().map(|r| doc_of(r, &mut texts)));
            }
            None => {
                let mut texts = cache.inspect_texts(None)?;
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
}

/// 確定した絞り込み。app/src/model/search.ts の Filter と合わせる。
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
    project: Option<String>,
    group: Option<String>,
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
    id: String,
    score: f64,
    /// 所属の名前。プロジェクトとグループの名前を「 / 」でつないだもの。
    #[serde(skip_serializing_if = "Option::is_none")]
    place: Option<String>,
    /// 所属とタグからは分からない当たり（別名・メモ・本文・inspect の文）。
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

/// inspect の文のうち、いま使っているプラグインのもので t を含むものの番号。
fn inspect_hit(d: &Doc, t: &str, names: &HashMap<String, String>) -> Option<usize> {
    d.f.inspect
        .iter()
        .zip(&d.inspect)
        .position(|(f, (plugin, _))| names.contains_key(plugin) && f.contains(t))
}

fn best(fs: &[String], t: &str) -> f64 {
    fs.iter().map(|f| strength(f, t)).fold(0.0, f64::max)
}

/// プロジェクトとグループ。
type PlaceKey = (Option<String>, Option<String>);

/// 所属の名前と、グループの下にあるグループ。
struct Places {
    groups: HashMap<String, StoredGroup>,
    /// プロジェクトの ID → 名前
    projects: HashMap<String, String>,
    names: HashMap<PlaceKey, Option<(String, String)>>,
}

impl Places {
    fn new(projects: Vec<StoredProject>, groups: Vec<StoredGroup>) -> Places {
        Places {
            groups: groups.into_iter().map(|g| (g.id.clone(), g)).collect(),
            projects: projects.into_iter().map(|p| (p.id, p.name)).collect(),
            names: HashMap::new(),
        }
    }

    /// 元の名前と、そろえた名前。
    fn of(
        &mut self,
        project: &Option<String>,
        group: &Option<String>,
    ) -> Option<&(String, String)> {
        let key = (project.clone(), group.clone());
        if !self.names.contains_key(&key) {
            let mut path = Vec::new();
            let mut at = group.as_deref();
            while let Some(g) = at.and_then(|id| self.groups.get(id)) {
                if path.len() > self.groups.len() {
                    break;
                }
                path.push(g.name.as_str());
                at = g.parent.as_deref();
            }
            path.extend(
                project
                    .as_deref()
                    .map(|id| self.projects.get(id).map_or(id, String::as_str)),
            );
            path.reverse();
            let name = (!path.is_empty()).then(|| path.join(" / "));
            let folded = name.map(|n| {
                let f = fold(&n);
                (n, f)
            });
            self.names.insert(key.clone(), folded);
        }
        self.names.get(&key).and_then(Option::as_ref)
    }

    /// id のグループと、その下にあるグループ。
    fn below(&self, id: &str) -> HashSet<String> {
        let mut out: HashSet<String> = HashSet::from([id.to_owned()]);
        loop {
            let more: Vec<String> = self
                .groups
                .values()
                .filter(|g| {
                    g.parent.as_ref().is_some_and(|p| out.contains(p)) && !out.contains(&g.id)
                })
                .map(|g| g.id.clone())
                .collect();
            if more.is_empty() {
                return out;
            }
            out.extend(more);
        }
    }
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

fn fits(d: &Doc, place: &str, label: &str, l: &Loose, names: &HashMap<String, String>) -> bool {
    if l.text.is_empty() {
        return true;
    }
    match l.kind {
        Kind::Tag => d.f.tags.iter().any(|t| t.contains(&l.text)),
        Kind::Place => place.contains(&l.text),
        Kind::Not => !contains(d, place, &l.text, names),
        Kind::Ext => d.f.ext.starts_with(&l.text) || label.contains(&l.text),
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
    let (f, spans) = fold::fold_map(part);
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
    let q: Query = query::parse(q);
    let mark_terms = q.mark_terms();
    let mut places = Places::new(cache.projects()?, cache.groups()?);
    let labels: HashMap<String, String> = plugins
        .formats()
        .into_iter()
        .map(|f| (f.ext, fold(&f.name)))
        .collect();
    let names = plugins.inspect_names();
    let in_groups: HashMap<&str, HashSet<String>> = chips
        .iter()
        .filter_map(|c| match c {
            Chip::Place {
                place: ChipPlace { group: Some(g), .. },
            } => Some((g.as_str(), places.below(g))),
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
    for (id, d) in &index.docs {
        let place = places.of(&d.project, &d.group).cloned();
        let place_f = place.as_ref().map_or("", |p| p.1.as_str());
        let chip_ok = chips.iter().all(|c| match c {
            Chip::Tag { tag } => d.tags.iter().any(|x| {
                x == tag
                    || x.strip_prefix(tag.as_str())
                        .is_some_and(|r| r.starts_with('/'))
            }),
            Chip::Ext { ext } => &d.ext == ext,
            Chip::Not { .. } => true,
            Chip::Place {
                place: ChipPlace { group: Some(g), .. },
            } => d
                .group
                .as_ref()
                .is_some_and(|x| in_groups.get(g.as_str()).is_some_and(|s| s.contains(x))),
            Chip::Place {
                place: ChipPlace { project, .. },
            } => &d.project == project,
        }) && nots.iter().all(|t| !contains(d, place_f, t, &names));
        if !chip_ok {
            continue;
        }
        let label = if d.note {
            fold(NOTE_LABEL)
        } else {
            labels
                .get(&d.ext)
                .cloned()
                .unwrap_or_else(|| fold(&d.ext.to_uppercase()))
        };
        if !q.loose.iter().all(|l| fits(d, place_f, &label, l, &names)) {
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
            found.push((id, d, score, hits, place.map(|p| p.0)));
        }
    }
    found.sort_by(|a, b| b.2.total_cmp(&a.2));
    Ok(found
        .into_iter()
        .map(|(id, d, score, hits, place)| {
            let why = why_of(d, &hits, &names);
            let marks = Marks {
                name: marks(&d.name, &mark_terms),
                place: place
                    .as_deref()
                    .map(|p| marks(p, &mark_terms))
                    .unwrap_or_default(),
                tags: d.tags.iter().map(|t| marks(t, &mark_terms)).collect(),
                why: why
                    .as_deref()
                    .map(|w| marks(w, &mark_terms))
                    .unwrap_or_default(),
            };
            Hit {
                id: id.clone(),
                score,
                place,
                why,
                marks,
            }
        })
        .collect())
}
