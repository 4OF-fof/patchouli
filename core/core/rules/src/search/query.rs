//! 検索バーに書いた言葉。

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use super::fold::fold;

/// 絞り込みの種類。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FilterKind {
    Tag,
    Place,
    Ext,
    Not,
}

/// 「#」「@」「.」「-」の語。text はそろえたもの、raw は書いたまま、at は入力の中で記号のある位置（UTF-16 で数える）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Loose {
    pub kind: FilterKind,
    pub text: String,
    pub raw: String,
    pub at: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Query {
    /// そろえた言葉。「"…"」で囲んだものは、空白を含めて 1 つ。
    pub terms: Vec<String>,
    /// 書いたままの「#」「@」「.」「-」の語。部分一致で絞る（「-」は除く）。
    pub loose: Vec<Loose>,
    /// 打っている途中の「#」「@」「.」「-」の語。入力の最後にあって、後ろに空白がないもの。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typing: Option<Loose>,
}

impl Query {
    /// 結果の中で印を付ける言葉。
    pub fn mark_terms(&self) -> Vec<String> {
        self.terms
            .iter()
            .chain(
                self.loose
                    .iter()
                    .filter(|l| l.kind != FilterKind::Not)
                    .map(|l| &l.text),
            )
            .filter(|t| !t.is_empty())
            .cloned()
            .collect()
    }
}

// 画面の正規表現は UTF-16 の 1 単位ずつ見るので、BMP の外の文字は「"…"」の前に付く 1 文字にならない
static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"([^\s\x{10000}-\x{10FFFF}]?)"([^"]*)("?)|\S+"#).expect("正規表現が正しくない")
});

fn kind_of(head: &str) -> Option<FilterKind> {
    match fold(head).as_str() {
        "#" => Some(FilterKind::Tag),
        "@" => Some(FilterKind::Place),
        "." => Some(FilterKind::Ext),
        "-" => Some(FilterKind::Not),
        _ => None,
    }
}

/// 検索バーに書いたままの言葉を分ける。
pub fn parse_query(q: &str) -> Query {
    let src: String = q
        .chars()
        .map(|c| match c {
            '“' | '”' | '„' | '＂' => '"',
            c => c,
        })
        .collect();
    let mut out = Query::default();
    let mut last: Option<(Option<Loose>, bool)> = None;
    let (mut byte, mut u16) = (0, 0);
    for c in TOKEN.captures_iter(&src) {
        let Some(m) = c.get(0) else { continue };
        u16 += src[byte..m.start()].encode_utf16().count() as u32;
        byte = m.start();
        let whole = m.as_str();
        let quoted = c.get(2).map(|m| m.as_str());
        let head = match quoted {
            Some(_) => c.get(1).map_or("", |m| m.as_str()),
            None => whole
                .char_indices()
                .nth(1)
                .map_or(whole, |(i, _)| &whole[..i]),
        };
        let kind = kind_of(head);
        if quoted.is_some() && !head.is_empty() && kind.is_none() {
            out.terms.push(fold(head));
        }
        let raw = match (quoted, kind) {
            (Some(q), _) => q,
            (None, Some(_)) => &whole[head.len()..],
            (None, None) => whole,
        };
        let loose = kind.map(|kind| Loose {
            kind,
            text: fold(raw),
            raw: raw.to_owned(),
            at: u16,
        });
        match &loose {
            Some(l) => out.loose.push(l.clone()),
            None if !raw.trim().is_empty() => out.terms.push(fold(raw)),
            None => {}
        }
        let open = quoted.is_some() && c.get(3).is_none_or(|m| m.as_str().is_empty());
        last = Some((loose, open || m.end() == src.len()));
    }
    if let Some((Some(l), true)) = last {
        out.typing = Some(l);
    }
    out
}
