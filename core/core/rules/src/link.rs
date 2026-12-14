//! ノートの本文に書く、項目へのリンクと埋め込み。

use std::sync::LazyLock;

use indexmap::{IndexMap, IndexSet};
use regex::Regex;
use serde::{Deserialize, Serialize};

pub const LINK_SCHEME: &str = "patchouli:";

/// 埋め込みの大きさ。ふだんの大きさに対する %。リンク先の後ろに ?w=50% のように書き、100 のときは書かない。
pub const EMBED_SCALES: [u32; 7] = [25, 50, 75, 100, 125, 150, 200];

fn re(s: &str) -> Regex {
    Regex::new(s).expect("正規表現が正しくない")
}

static LINK: LazyLock<Regex> =
    LazyLock::new(|| re(r"!?\[((?:\\.|[^\]\\])*)\]\(patchouli:([^)\s?]+)[^)\s]*\)"));
static WIDTH: LazyLock<Regex> = LazyLock::new(|| re(r"(?:^|&)w=([0-9]+)%(?:&|$)"));
static LABEL_ESCAPE: LazyLock<Regex> = LazyLock::new(|| re(r"\\([\\\[\]])"));

/// リンク先の ID と、?w= に書いた埋め込みの大きさ。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Target {
    pub id: String,
    pub scale: u32,
}

/// href がリンクなら、そのリンク先。
pub fn target_of(href: &str) -> Option<Target> {
    let rest = href.strip_prefix(LINK_SCHEME)?;
    let mut parts = rest.split('?');
    let id = parts.next().unwrap_or("");
    let query = parts.next().unwrap_or("");
    let w = WIDTH
        .captures(query)
        .and_then(|c| c[1].parse::<u32>().ok())
        .filter(|w| EMBED_SCALES.contains(w));
    (!id.is_empty()).then(|| Target {
        id: id.to_owned(),
        scale: w.unwrap_or(100),
    })
}

pub fn href_of(id: &str, scale: u32) -> String {
    if scale == 100 {
        format!("{LINK_SCHEME}{id}")
    } else {
        format!("{LINK_SCHEME}{id}?w={scale}%")
    }
}

/// 本文にあるリンクと埋め込みのリンク先の ID。書いた順で、重ならない。
pub fn refs_of(body: &str) -> Vec<String> {
    let ids: IndexSet<&str> = LINK
        .captures_iter(body)
        .filter_map(|c| c.get(2).map(|m| m.as_str()))
        .collect();
    ids.into_iter().map(str::to_owned).collect()
}

/// リンク先ごとの、本文に最初に書いた表示名。リンク切れの名前に使う。
pub fn ref_labels_of(body: &str) -> IndexMap<String, String> {
    let mut out: IndexMap<String, String> = IndexMap::new();
    for c in LINK.captures_iter(body) {
        let id = &c[2];
        if !out.contains_key(id) {
            out.insert(
                id.to_owned(),
                LABEL_ESCAPE.replace_all(&c[1], "$1").into_owned(),
            );
        }
    }
    out
}
