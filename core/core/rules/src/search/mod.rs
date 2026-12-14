//! 検索の規則。表記のそろえ方・検索バーに書いた言葉・当たりの並べ方・絞り込みの候補・操作の当たり方。

mod fold;
mod query;

use std::cmp::Ordering;
use std::collections::HashMap;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

pub use fold::{FoldMap, fold, fold_map, fold_map_utf16, marks, strength};
pub use query::{FilterKind, Loose, Query, parse_query};

use crate::library::{Folders, Item, Library, Place};
use crate::sort::newer_first;

/// 確定した絞り込み。place はフォルダで、中のフォルダも含む。not の text はそろえたもの。
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Filter {
    Tag { tag: String },
    Place { place: Place },
    Ext { ext: String },
    Not { text: String },
}

impl Filter {
    pub fn kind(&self) -> FilterKind {
        match self {
            Filter::Tag { .. } => FilterKind::Tag,
            Filter::Place { .. } => FilterKind::Place,
            Filter::Ext { .. } => FilterKind::Ext,
            Filter::Not { .. } => FilterKind::Not,
        }
    }
}

/// 確定した絞り込みと、その札の名前。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Chip {
    pub filter: Filter,
    pub label: String,
}

/// 当たった範囲。元の文字列の UTF-16 の位置。
pub type Range = [u32; 2];

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Marks {
    pub name: Vec<Range>,
    pub place: Vec<Range>,
    pub tags: Vec<Vec<Range>>,
    pub why: Vec<Range>,
}

/// 当たった項目。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hit {
    pub id: String,
    pub score: f64,
    /// フォルダの道筋。外側から順にフォルダの名前を「 / 」でつないだもの。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<String>,
    /// フォルダとタグからは分からない当たり（別名・メモ・本文）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    pub marks: Marks,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Found {
    pub it: Item,
    pub hit: Hit,
}

/// ライブラリにある項目の当たりを並べる。点数が同じなら、opened（最近開いた項目の ID、新しい順）にあるものを開いた順に、
/// ほかは新しい順に並べる。
pub fn rank_hits(lib: &impl Library, hits: Vec<Hit>, opened: &[String]) -> Vec<Found> {
    let rank: HashMap<&str, usize> = opened
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let rank_of = |it: &Item| rank.get(it.id.as_str()).copied().unwrap_or(rank.len());
    let mut found: Vec<Found> = hits
        .into_iter()
        .filter_map(|hit| {
            lib.item(&hit.id).map(|it| Found {
                it: it.clone(),
                hit,
            })
        })
        .collect();
    found.sort_by(|a, b| {
        b.hit
            .score
            .partial_cmp(&a.hit.score)
            .unwrap_or(Ordering::Equal)
            .then_with(|| rank_of(&a.it).cmp(&rank_of(&b.it)))
            .then_with(|| newer_first(&a.it, &b.it))
    });
    found
}

/// 絞り込みの候補。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Candidate {
    pub filter: Filter,
    pub label: String,
    /// 補足（種類の名前など）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sub: Option<String>,
    pub n: usize,
}

const CANDIDATES: usize = 6;

/// 打っている途中の「#」「@」「.」の語に合う、タグ・場所・種類。「-」なら、その語を除く候補 1 つ。
/// containing は、「-」の語を含む項目の数。
pub fn candidates(
    lib: &impl Library,
    typing: &Loose,
    chips: &[Filter],
    containing: usize,
) -> Vec<Candidate> {
    if typing.kind == FilterKind::Not {
        let filter = Filter::Not {
            text: typing.text.clone(),
        };
        if typing.text.is_empty() || chips.contains(&filter) {
            return Vec::new();
        }
        return vec![Candidate {
            filter,
            label: typing.raw.clone(),
            sub: None,
            n: containing,
        }];
    }
    let mut all: Vec<Candidate> = Vec::new();
    match typing.kind {
        FilterKind::Tag => {
            let mut groups: IndexMap<&str, usize> = IndexMap::new();
            for it in lib.items() {
                for t in &it.tags {
                    *groups.entry(t).or_default() += 1;
                }
            }
            all.extend(groups.into_iter().map(|(tag, n)| Candidate {
                filter: Filter::Tag {
                    tag: tag.to_owned(),
                },
                label: tag.to_owned(),
                sub: None,
                n,
            }));
        }
        FilterKind::Place => {
            let folders = Folders::new(lib.folders());
            let counts = folders.counts(lib.items());
            for f in lib.folders() {
                all.push(Candidate {
                    filter: Filter::Place {
                        place: Place {
                            folder: Some(f.id.clone()),
                        },
                    },
                    label: folders.place_name(&f.id).unwrap_or_else(|| f.name.clone()),
                    sub: None,
                    n: counts.get(&f.id).copied().unwrap_or(0),
                });
            }
        }
        _ => {
            let mut by_ext: IndexMap<&str, (&Item, usize)> = IndexMap::new();
            for it in lib.items() {
                by_ext.entry(&it.ext).or_insert((it, 0)).1 += 1;
            }
            all.extend(by_ext.into_iter().map(|(ext, (first, n))| Candidate {
                filter: Filter::Ext {
                    ext: ext.to_owned(),
                },
                label: format!(".{ext}"),
                sub: Some(lib.format_label(first)),
                n,
            }));
        }
    }
    let mut scored: Vec<(Candidate, f64)> = all
        .into_iter()
        .filter(|c| !chips.contains(&c.filter))
        .map(|c| {
            let label = c.label.strip_prefix('.').unwrap_or(&c.label);
            let s = strength(&fold(label), &typing.text).max(strength(
                &fold(c.sub.as_deref().unwrap_or("")),
                &typing.text,
            ));
            (c, s)
        })
        .filter(|(_, s)| *s > 0.0)
        .collect();
    scored.sort_by(|(a, sa), (b, sb)| {
        sb.partial_cmp(sa)
            .unwrap_or(Ordering::Equal)
            .then(b.n.cmp(&a.n))
    });
    scored
        .into_iter()
        .take(CANDIDATES)
        .map(|(c, _)| c)
        .collect()
}

/// 操作の名前に q が合うか。続いていれば 2 以上、飛び飛びでも順に入っていれば 1、合わなければ 0。
fn label_score(label: &str, q: &str) -> f64 {
    let t: String = fold(q).chars().filter(|c| !c.is_whitespace()).collect();
    if t.is_empty() {
        return 1.0;
    }
    let f = fold(label);
    let s = strength(&f, &t);
    if s > 0.0 {
        return 1.0 + s;
    }
    let mut want = t.chars().peekable();
    for c in f.chars() {
        if want.peek() == Some(&c) {
            want.next();
        }
    }
    if want.peek().is_none() { 1.0 } else { 0.0 }
}

/// 操作に q が合うか。英語でも引けるよう、名前に加えて英語の id（plugins・settings など）でも見る。
pub fn command_score(label: &str, id: &str, q: &str) -> f64 {
    label_score(label, q).max(label_score(id, q))
}
