//! 検索バーに書いた言葉。app/src/model/search.ts の parseQuery と合わせる。

use std::sync::LazyLock;

use regex::Regex;

use super::fold::fold;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Tag,
    Place,
    Ext,
    Not,
}

/// 「#」「@」「.」「-」の語。text はそろえたもの。
#[derive(Debug)]
pub struct Loose {
    pub kind: Kind,
    pub text: String,
}

#[derive(Debug, Default)]
pub struct Query {
    /// そろえた言葉。「"…"」で囲んだものは、空白を含めて 1 つ。
    pub terms: Vec<String>,
    pub loose: Vec<Loose>,
}

impl Query {
    /// 結果の中で印を付ける言葉。
    pub fn mark_terms(&self) -> Vec<String> {
        self.terms
            .iter()
            .chain(
                self.loose
                    .iter()
                    .filter(|l| l.kind != Kind::Not)
                    .map(|l| &l.text),
            )
            .filter(|t| !t.is_empty())
            .cloned()
            .collect()
    }
}

static TOKEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(\S?)"([^"]*)("?)|\S+"#).expect("正規表現が正しくない"));

fn kind_of(head: &str) -> Option<Kind> {
    match fold(head).as_str() {
        "#" => Some(Kind::Tag),
        "@" => Some(Kind::Place),
        "." => Some(Kind::Ext),
        "-" => Some(Kind::Not),
        _ => None,
    }
}

pub fn parse(q: &str) -> Query {
    let src: String = q
        .chars()
        .map(|c| match c {
            '“' | '”' | '„' | '＂' => '"',
            c => c,
        })
        .collect();
    let mut out = Query::default();
    for c in TOKEN.captures_iter(&src) {
        let whole = &c[0];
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
        match kind {
            Some(kind) => out.loose.push(Loose {
                kind,
                text: fold(raw),
            }),
            None if !raw.trim().is_empty() => out.terms.push(fold(raw)),
            None => {}
        }
    }
    out
}
