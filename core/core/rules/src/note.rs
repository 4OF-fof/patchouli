//! ノートの本文と名前の規則。

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::library::Library;

fn re(s: &str) -> Regex {
    Regex::new(s).expect("正規表現が正しくない")
}

static IMAGE: LazyLock<Regex> = LazyLock::new(|| re(r"!\[(?:\\.|[^\]\\])*\]\([^)]*\)"));
static ANCHOR: LazyLock<Regex> = LazyLock::new(|| re(r"\[((?:\\.|[^\]\\])*)\]\([^)]*\)"));
static EMPHASIS: LazyLock<Regex> = LazyLock::new(|| re(r"[*`~]+"));
static ESCAPED: LazyLock<Regex> = LazyLock::new(|| re(r"\\([!-/:-@\[-`{-~])"));
static FENCE: LazyLock<Regex> = LazyLock::new(|| re(r"^ {0,3}(```|~~~)"));
static HEADING: LazyLock<Regex> = LazyLock::new(|| re(r"^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$"));

/// 1 行の書式を外した文。画像は消し、リンクは表示名にする。
pub fn inline_text(s: &str) -> String {
    let s = IMAGE.replace_all(s, "");
    let s = ANCHOR.replace_all(&s, "$1");
    let s = EMPHASIS.replace_all(&s, "");
    ESCAPED.replace_all(&s, "$1").into_owned()
}

/// コードのフェンス（``` か ~~~）の行か。
pub fn is_fence(line: &str) -> bool {
    FENCE.is_match(line)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Heading {
    pub level: usize,
    pub text: String,
}

/// 本文の見出し。フェンスの中は除く。
pub fn headings_of(body: &str) -> Vec<Heading> {
    let mut out = Vec::new();
    let mut fence = false;
    for l in body.split('\n') {
        if is_fence(l) {
            fence = !fence;
        }
        if fence {
            continue;
        }
        if let Some(c) = HEADING.captures(l)
            && let (Some(marks), Some(text)) = (c.get(1), c.get(2))
            && !text.is_empty()
        {
            out.push(Heading {
                level: marks.len(),
                text: inline_text(text.as_str()),
            });
        }
    }
    out
}

/// ほかの項目と重ならないノートの名前。name を省くと「新しいノート」。重なれば「name 2」「name 3」…にする。
pub fn new_note_name(lib: &impl Library, name: Option<&str>) -> String {
    let base = name.unwrap_or("新しいノート");
    let used: HashSet<&str> = lib.items().map(|it| it.name.as_str()).collect();
    let mut n = base.to_owned();
    let mut k = 2;
    while used.contains(n.as_str()) {
        n = format!("{base} {k}");
        k += 1;
    }
    n
}

/// ファイル名に使えない文字と、末尾の . を消す。
pub fn file_safe(name: &str) -> String {
    let kept: String = name
        .chars()
        .filter(|c| {
            !matches!(
                c,
                '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\0'..='\x1f'
            )
        })
        .collect();
    kept.trim().trim_end_matches('.').trim().to_owned()
}
