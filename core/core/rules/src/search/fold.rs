//! 検索のために表記をそろえる。NFKC にし、小文字にし、カタカナをひらがなにする。

use std::cell::RefCell;
use std::collections::HashMap;

use icu_normalizer::ComposingNormalizerBorrowed;
use icu_properties::props::{GeneralCategory, GeneralCategoryGroup};
use icu_properties::{CodePointMapData, CodePointMapDataBorrowed};
use serde::{Deserialize, Serialize};

const NFKC: ComposingNormalizerBorrowed<'static> = ComposingNormalizerBorrowed::new_nfkc();
const GC: CodePointMapDataBorrowed<'static, GeneralCategory> =
    CodePointMapData::<GeneralCategory>::new();

thread_local! {
    // 本文をまとめてそろえると、同じ文字の NFKC を何万回も作るので、文字ごとの結果を覚えておく
    static CHARS: RefCell<HashMap<char, Box<str>>> = RefCell::new(HashMap::new());
}

/// 濁点などの結合文字（Unicode の Mark）と半角の濁点・半濁点は、前の文字とまとめてそろえる。
fn joins(c: char) -> bool {
    matches!(c, '\u{FF9E}' | '\u{FF9F}') || GeneralCategoryGroup::Mark.contains(GC.get(c))
}

fn hiragana(c: char) -> char {
    match c {
        'ァ'..='ヶ' | 'ヽ' | 'ヾ' => char::from_u32(c as u32 - 0x60).unwrap_or(c),
        _ => c,
    }
}

fn fold_slow(u: &str) -> Box<str> {
    NFKC.normalize(u)
        .to_lowercase()
        .chars()
        .map(hiragana)
        .collect::<String>()
        .into_boxed_str()
}

fn fold_unit(u: &str, out: &mut String) {
    let mut cs = u.chars();
    let Some(c) = cs.next() else { return };
    if !cs.as_str().is_empty() {
        out.push_str(&fold_slow(u));
    } else if c.is_ascii() {
        out.push(c.to_ascii_lowercase());
    } else {
        CHARS.with(|m| {
            out.push_str(m.borrow_mut().entry(c).or_insert_with(|| fold_slow(u)));
        });
    }
}

/// 文字と、それに続く結合文字のまとまりの、バイトの範囲。
fn units(s: &str) -> impl Iterator<Item = (usize, usize)> + '_ {
    let mut it = s.char_indices().peekable();
    std::iter::from_fn(move || {
        let (from, c) = it.next()?;
        let mut to = from + c.len_utf8();
        while let Some(&(i, n)) = it.peek() {
            if !joins(n) {
                break;
            }
            to = i + n.len_utf8();
            it.next();
        }
        Some((from, to))
    })
}

/// 検索のために表記をそろえる。NFKC にし、小文字にし、カタカナをひらがなにする。
pub fn fold(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase();
    }
    let mut out = String::with_capacity(s.len());
    for (a, b) in units(s) {
        fold_unit(&s[a..b], &mut out);
    }
    out
}

/// そろえた文字列と、その 1 バイトずつが元の文字列のどのバイトの範囲にあたるか。
pub fn fold_map(s: &str) -> (String, Vec<(usize, usize)>) {
    let mut text = String::with_capacity(s.len());
    let mut spans = Vec::with_capacity(s.len());
    for (a, b) in units(s) {
        let at = text.len();
        fold_unit(&s[a..b], &mut text);
        spans.resize(spans.len() + (text.len() - at), (a, b));
    }
    (text, spans)
}

/// そろえた文字列と、その 1 文字ずつが元の文字列のどこからどこまでにあたるか。
/// from と to は text の UTF-16 の 1 単位ずつに 1 つあり、位置は元の文字列の UTF-16 で数える。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoldMap {
    pub text: String,
    pub from: Vec<u32>,
    pub to: Vec<u32>,
}

/// fold_map の位置を UTF-16 で数えたもの。app/src/model/search.ts の foldMap と同じ形。
pub fn fold_map_utf16(s: &str) -> FoldMap {
    let mut text = String::with_capacity(s.len());
    let mut from = Vec::with_capacity(s.len());
    let mut to = Vec::with_capacity(s.len());
    let mut at = 0;
    for (a, b) in units(s) {
        let len = s[a..b].encode_utf16().count() as u32;
        let start = text.len();
        fold_unit(&s[a..b], &mut text);
        let n = text[start..].encode_utf16().count();
        from.resize(from.len() + n, at);
        to.resize(to.len() + n, at + len);
        at += len;
    }
    FoldMap { text, from, to }
}

fn sep(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '_' | '-'
                | '.'
                | '/'
                | '・'
                | '('
                | ')'
                | '['
                | ']'
                | '（'
                | '）'
                | '「'
                | '」'
                | '『'
                | '』'
                | '、'
                | '。'
                | ','
                | ':'
                | '：'
                | '|'
        )
}

/// t が f のどこにあるかで決める一致の強さ。完全 3・前方 2・語の先頭 1.5・部分 1・なし 0。
pub fn strength(f: &str, t: &str) -> f64 {
    if t.is_empty() {
        return 1.0;
    }
    let Some(mut i) = f.find(t) else {
        return 0.0;
    };
    if f.len() == t.len() {
        return 3.0;
    }
    if i == 0 {
        return 2.0;
    }
    // 重なる当たりも見る（「a-a」は「xa-a-a」の 2 つめの当たりが語の先頭）
    loop {
        if f[..i].chars().next_back().is_some_and(sep) {
            return 1.5;
        }
        let next = i + f[i..].chars().next().map_or(1, char::len_utf8);
        match f[next..].find(t) {
            Some(k) => i = next + k,
            None => return 1.0,
        }
    }
}

/// 元の文字列で、そろえた terms のどれかに当たるところ。UTF-16 の位置で、重ならず並ぶ。
pub fn marks(text: &str, terms: &[String]) -> Vec<[u32; 2]> {
    if terms.iter().all(String::is_empty) {
        return Vec::new();
    }
    let (f, spans) = fold_map(text);
    let mut on: Vec<(usize, usize)> = Vec::new();
    for t in terms.iter().filter(|t| !t.is_empty()) {
        let mut i = 0;
        while let Some(k) = f[i..].find(t.as_str()) {
            let at = i + k;
            on.push((spans[at].0, spans[at + t.len() - 1].1));
            i = at + t.len();
        }
    }
    on.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for (a, b) in on {
        match merged.last_mut() {
            Some(last) if a <= last.1 => last.1 = last.1.max(b),
            _ => merged.push((a, b)),
        }
    }
    let u16_at = |b: usize| text[..b].encode_utf16().count() as u32;
    merged
        .into_iter()
        .map(|(a, b)| [u16_at(a), u16_at(b)])
        .collect()
}
