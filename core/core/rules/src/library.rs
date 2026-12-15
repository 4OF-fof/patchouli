//! 規則が使う項目とフォルダの形と、ライブラリへの問い合わせ。app/src/model/library.ts の Item と Library のうち、規則に要るところだけを持つ。

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

/// 項目。規則が使う欄だけを持つ。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub note: bool,
    pub name: String,
    pub ext: String,
    /// 入っているいちばん内側のフォルダの ID。ライブラリの直下なら None。
    pub folder: Option<String>,
    pub tags: Vec<String>,
    /// 何日前に更新したか。日の区切りは利用者の時間帯で決まるので、アプリが数える。
    pub moved: u32,
    /// 更新した時刻（ミリ秒）。同じ日のものを並べるのに使う。
    #[serde(default)]
    pub mtime: f64,
    /// 大きさと先頭・末尾のハッシュ。同じものを重複とする。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub print: Option<String>,
}

impl Item {
    /// フォルダに入っているか。
    pub fn in_folder(&self) -> bool {
        self.folder.as_deref().is_some_and(|f| !f.is_empty())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub name: String,
    /// 親のフォルダの ID。ライブラリの直下なら None。
    pub parent: Option<String>,
}

/// 素材を置く場所。folder はフォルダの ID で、None はライブラリの直下。
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Place {
    pub folder: Option<String>,
}

/// 規則が引くライブラリの中身。
pub trait Library {
    /// すべての項目。候補の件数が同じときは、この並びで先に出たものを先にする。
    fn items(&self) -> impl Iterator<Item = &Item>;
    fn item(&self, id: &str) -> Option<&Item>;
    /// すべてのフォルダ。更新が新しい順。候補の件数が同じときは、この並びの順にする。
    fn folders(&self) -> impl Iterator<Item = &Folder>;
    /// 形式の名前。ノートは「ノート」。
    fn format_label(&self, it: &Item) -> String;
    /// 概要のあるタグと、その概要に中身があるか。
    fn tag_covers(&self) -> impl Iterator<Item = (&str, bool)>;
}

/// ほかの素材と print が同じ素材。素材を足し引きするたびに、その print の分だけ直す。
#[derive(Debug, Clone, Default)]
pub struct Dups {
    by_print: HashMap<String, HashSet<String>>,
    dups: HashSet<String>,
}

impl Dups {
    pub fn of<'a>(items: impl IntoIterator<Item = &'a Item>) -> Dups {
        let mut d = Dups::default();
        for it in items {
            d.add(it);
        }
        d
    }

    pub fn add(&mut self, it: &Item) {
        let Some(p) = print_of(it) else { return };
        let ids = self.by_print.entry(p.to_owned()).or_default();
        if !ids.insert(it.id.clone()) {
            return;
        }
        match ids.len() {
            1 => {}
            2 => self.dups.extend(ids.iter().cloned()),
            _ => {
                self.dups.insert(it.id.clone());
            }
        }
    }

    pub fn remove(&mut self, it: &Item) {
        let Some(p) = print_of(it) else { return };
        let Some(ids) = self.by_print.get_mut(p) else {
            return;
        };
        if !ids.remove(&it.id) {
            return;
        }
        self.dups.remove(&it.id);
        match ids.len() {
            0 => {
                self.by_print.remove(p);
            }
            1 => {
                if let Some(last) = ids.iter().next() {
                    self.dups.remove(last);
                }
            }
            _ => {}
        }
    }

    pub fn contains(&self, id: &str) -> bool {
        self.dups.contains(id)
    }
}

fn print_of(it: &Item) -> Option<&str> {
    it.print.as_deref().filter(|p| !p.is_empty())
}

/// フォルダの ID の表。重なる ID は後のものを使う。
pub(crate) struct Folders<'a>(HashMap<&'a str, &'a Folder>);

impl<'a> Folders<'a> {
    pub(crate) fn new(folders: impl Iterator<Item = &'a Folder>) -> Self {
        Folders(folders.map(|f| (f.id.as_str(), f)).collect())
    }

    /// 外側から順に並べたフォルダ。いちばん後ろが id のフォルダ。
    pub(crate) fn path(&self, id: &str) -> Vec<&'a Folder> {
        let mut out: Vec<&Folder> = Vec::new();
        let mut at = self.0.get(id).copied();
        while let Some(f) = at {
            if out.iter().any(|x| std::ptr::eq(*x, f)) {
                break;
            }
            out.push(f);
            at = f.parent.as_deref().and_then(|p| self.0.get(p).copied());
        }
        out.reverse();
        out
    }

    /// 「フォルダ / フォルダ / …」の形の名前。
    pub(crate) fn place_name(&self, id: &str) -> Option<String> {
        let names: Vec<&str> = self.path(id).iter().map(|f| f.name.as_str()).collect();
        (!names.is_empty()).then(|| names.join(" / "))
    }

    /// フォルダごとの、中の項目の数。中のフォルダにあるものも含む。
    pub(crate) fn counts<'b>(
        &self,
        items: impl Iterator<Item = &'b Item>,
    ) -> HashMap<String, usize> {
        let mut n: HashMap<String, usize> = HashMap::new();
        for it in items {
            let Some(id) = it.folder.as_deref() else {
                continue;
            };
            let mut seen: HashSet<&str> = HashSet::new();
            let mut at = Some(id);
            while let Some(id) = at {
                if !seen.insert(id) {
                    break;
                }
                *n.entry(id.to_owned()).or_default() += 1;
                at = self.0.get(id).and_then(|f| f.parent.as_deref());
            }
        }
        n
    }
}
