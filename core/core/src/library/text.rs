//! ノートの本文から作る、平文・抜粋・リンク先。画面の抜粋と全文検索に使う。

use std::sync::LazyLock;

use regex::Regex;

/// 抜粋の長さ（文字数）。画面の表紙の抜粋がいちばん長い。
const EXCERPT: usize = 400;

fn re(s: &str) -> Regex {
    Regex::new(s).expect("正規表現が正しくない")
}

static LINK: LazyLock<Regex> =
    LazyLock::new(|| re(r"!?\[((?:\\.|[^\]\\])*)\]\(patchouli:([^)\s?]+)[^)\s]*\)"));
static IMAGE: LazyLock<Regex> = LazyLock::new(|| re(r"!\[(?:\\.|[^\]\\])*\]\([^)]*\)"));
static ANCHOR: LazyLock<Regex> = LazyLock::new(|| re(r"\[((?:\\.|[^\]\\])*)\]\([^)]*\)"));
static EMPHASIS: LazyLock<Regex> = LazyLock::new(|| re(r"[*`~]+"));
static ESCAPED: LazyLock<Regex> = LazyLock::new(|| re(r"\\([!-/:-@\[-`{-~])"));
static FENCE: LazyLock<Regex> = LazyLock::new(|| re(r"^ {0,3}(```|~~~)"));
static TABLE_RULE: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*\|?\s*:?-{3,}"));
static HEADING: LazyLock<Regex> = LazyLock::new(|| re(r"^ {0,3}#{1,6}\s+"));
static QUOTE: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*(?:>\s?)+"));
static LIST: LazyLock<Regex> = LazyLock::new(|| re(r"^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?"));
static SPACES: LazyLock<Regex> = LazyLock::new(|| re(r"\s+"));

/// 本文にあるリンクと埋め込みのリンク先の ID。書いた順で、重ならない。
pub fn links_of(body: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in LINK.captures_iter(body) {
        let id = &c[2];
        if !out.iter().any(|x| x == id) {
            out.push(id.to_owned());
        }
    }
    out
}

/// 本文のリンクと埋め込みのうち、to が返した ID のリンク先を、返した値に書き換える。
pub fn relink(body: &str, to: impl Fn(&str) -> Option<String>) -> String {
    LINK.replace_all(body, |c: &regex::Captures| match to(&c[2]) {
        Some(dest) => {
            let bang = if c[0].starts_with('!') { "!" } else { "" };
            format!("{bang}[{}]({dest})", &c[1])
        }
        None => c[0].to_owned(),
    })
    .into_owned()
}

fn inline_text(s: &str) -> String {
    let s = IMAGE.replace_all(s, "");
    let s = ANCHOR.replace_all(&s, "$1");
    let s = EMPHASIS.replace_all(&s, "");
    ESCAPED.replace_all(&s, "$1").into_owned()
}

/// 本文を 1 行の平文にする。見出し・引用・リストの記号とフェンスの行を外し、リンクは表示名にし、画像は消す。
pub fn plain_text(body: &str) -> String {
    let lines: Vec<String> = body
        .split('\n')
        .filter(|l| !FENCE.is_match(l) && !TABLE_RULE.is_match(l))
        .map(|l| {
            let l = HEADING.replace(l, "");
            let l = QUOTE.replace(&l, "");
            let l = LIST.replace(&l, "");
            inline_text(&l).replace('|', " ")
        })
        .collect();
    SPACES.replace_all(&lines.join(" "), " ").trim().to_owned()
}

/// 平文の先頭。空なら None。
pub fn excerpt_of(body: &str) -> Option<String> {
    let plain = plain_text(body);
    let cut = plain
        .char_indices()
        .nth(EXCERPT)
        .map_or(plain.len(), |(i, _)| i);
    (!plain.is_empty()).then(|| plain[..cut].to_owned())
}
