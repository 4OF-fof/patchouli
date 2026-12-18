//! URL のページの OGP とサムネイル。どの link のプラグインも受け持たない URL に使う。
//! どのホストにも接続するので、plugin.json の fetch に書いたホストにだけ接続できるプラグインでなく本体が作る。

use std::collections::HashMap;
use std::io::Cursor;
use std::sync::{Mutex, OnceLock};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use image::imageops::FilterType;
use image::{DynamicImage, ImageReader, RgbaImage};
use serde::Serialize;

use crate::net;
use crate::thumb;

/// ページの OGP。
#[derive(Debug, Clone, Default, Serialize)]
pub struct Page {
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    /// サイトのアイコン。ページに書いてある PNG・ICO などのうち、いちばん大きいもの。
    #[serde(skip)]
    pub icon: Option<String>,
}

/// サイトアイコンの PNG の一辺。アプリはこの大きさのサムネイルをサイトアイコンとして出す。
pub const SITE_ICON: u32 = 128;

/// 持っておくページの数。超えたら忘れる。
const KEPT: usize = 256;

fn pages() -> &'static Mutex<HashMap<String, Page>> {
    static P: OnceLock<Mutex<HashMap<String, Page>>> = OnceLock::new();
    P.get_or_init(Default::default)
}

fn get(url: &str) -> Result<(net::Head, Vec<u8>), String> {
    net::get(&net::parse(url)?, |_| Ok(()))
}

/// url のページを読み、OGP を拾う。HTML でなければ URL だけを返す。
pub fn page(url: &str) -> Result<Page, String> {
    if let Some(p) = pages().lock().ok().and_then(|m| m.get(url).cloned()) {
        return Ok(p);
    }
    refetch(url)
}

/// page と同じく読むが、前に読んだものを使わずに取り直す。
pub fn refetch(url: &str) -> Result<Page, String> {
    let (head, body) = get(url)?;
    let html = head
        .kind
        .as_deref()
        .is_some_and(|t| t.to_ascii_lowercase().contains("html"));
    let p = if head.status < 400 && html {
        parse(url, &head.url, &decode(&body, head.kind.as_deref()))
    } else {
        Page {
            url: url.to_owned(),
            ..Page::default()
        }
    };
    if let Ok(mut m) = pages().lock() {
        if m.len() >= KEPT {
            m.clear();
        }
        m.insert(url.to_owned(), p.clone());
    }
    Ok(p)
}

/// 詳細に出す行。
pub fn rows(p: &Page) -> Vec<(String, String)> {
    [("ページ名", &p.title), ("説明", &p.description)]
        .into_iter()
        .filter_map(|(label, v)| Some((label.to_owned(), v.clone()?)))
        .collect()
}

/// PNG と、元の大きさ。
pub type Thumb = (Vec<u8>, (u32, u32));

/// ページの画像を長いほうの辺が edge 以下の PNG にしたもの。画像がなければサイトアイコン。
pub fn thumbnail(url: &str, edge: u32) -> Result<Option<Thumb>, String> {
    let p = page(url)?;
    if let Some(t) = p.image.as_deref().and_then(|src| image(src, edge)) {
        return Ok(Some(t));
    }
    Ok(icon(&p).map(|png| (png, (SITE_ICON, SITE_ICON))))
}

fn image(src: &str, edge: u32) -> Option<Thumb> {
    let (head, body) = get(src)
        .inspect_err(|e| log::warn!("ページの画像を読めない: {src}: {e}"))
        .ok()?;
    if head.status >= 400 {
        return None;
    }
    let size = imagesize::blob_size(&body).ok()?;
    let png = thumb::shrink_bytes(&body, edge)
        .inspect_err(|e| log::warn!("ページの画像を読めない: {src}: {e}"))
        .ok()?;
    Some((png, (size.width as u32, size.height as u32)))
}

/// ページに書いてあるアイコン、なければ /favicon.ico を SITE_ICON の正方形の PNG にする。
fn icon(p: &Page) -> Option<Vec<u8>> {
    let fallback = url::Url::parse(&p.url)
        .and_then(|u| u.join("/favicon.ico"))
        .ok()
        .map(String::from);
    let mut tried = Vec::new();
    for src in [p.icon.clone(), fallback].into_iter().flatten() {
        if tried.contains(&src) {
            continue;
        }
        if let Some(img) = icon_bytes(&src).and_then(|b| decode_image(&b)) {
            return square(&img);
        }
        tried.push(src);
    }
    None
}

fn icon_bytes(src: &str) -> Option<Vec<u8>> {
    if let Some(rest) = src.strip_prefix("data:") {
        let (meta, data) = rest.split_once(',')?;
        return meta
            .ends_with(";base64")
            .then(|| STANDARD.decode(data.trim()).ok())
            .flatten();
    }
    let (head, body) = get(src).ok()?;
    (head.status < 400).then_some(body)
}

fn decode_image(b: &[u8]) -> Option<DynamicImage> {
    let s = imagesize::blob_size(b).ok()?;
    thumb::check_size(s.width as u64, s.height as u64).ok()?;
    ImageReader::new(Cursor::new(b))
        .with_guessed_format()
        .ok()?
        .decode()
        .ok()
}

fn square(img: &DynamicImage) -> Option<Vec<u8>> {
    let (w, h) = (img.width().max(1), img.height().max(1));
    let s = f64::from(SITE_ICON) / f64::from(w.max(h));
    let (nw, nh) = (
        ((f64::from(w) * s).round() as u32).max(1),
        ((f64::from(h) * s).round() as u32).max(1),
    );
    // 小さいアイコンは、拡大でぼやけないよう補間しない
    let filter = if w.max(h) >= SITE_ICON / 2 {
        FilterType::Triangle
    } else {
        FilterType::Nearest
    };
    let scaled = img.resize_exact(nw, nh, filter).to_rgba8();
    let mut out = RgbaImage::new(SITE_ICON, SITE_ICON);
    image::imageops::overlay(
        &mut out,
        &scaled,
        i64::from((SITE_ICON - nw) / 2),
        i64::from((SITE_ICON - nh) / 2),
    );
    let mut png = Vec::new();
    DynamicImage::ImageRgba8(out)
        .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
        .ok()?;
    Some(png)
}

fn charset_of(text: &str) -> Option<&str> {
    let at = text.to_ascii_lowercase().find("charset=")? + "charset=".len();
    let rest = text[at..].trim_start_matches(['"', '\'']);
    let end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_'))
        .unwrap_or(rest.len());
    (end > 0).then(|| &rest[..end])
}

/// 応答の type か、頭の meta の charset で文字にする。どちらもなければ UTF-8。
fn decode(body: &[u8], kind: Option<&str>) -> String {
    let head = String::from_utf8_lossy(&body[..body.len().min(4096)]);
    let label = kind.and_then(charset_of).or_else(|| {
        let lower = head.to_ascii_lowercase();
        let at = lower.find("<meta")?;
        let end = lower[at..].find('>').map_or(lower.len(), |e| at + e);
        charset_of(&head[at..end])
    });
    let enc = label
        .and_then(|l| encoding_rs::Encoding::for_label(l.as_bytes()))
        .unwrap_or(encoding_rs::UTF_8);
    enc.decode(body).0.into_owned()
}

type Attrs = Vec<(String, String)>;

/// ページの meta・link の属性と title。script・style・コメントの中は読まない。
#[derive(Default)]
struct Scanned {
    metas: Vec<Attrs>,
    links: Vec<Attrs>,
    title: Option<String>,
}

fn scan(html: &str) -> Scanned {
    // ASCII だけを小文字にするので、位置は html と同じ
    let lower = html.to_ascii_lowercase();
    let mut s = Scanned::default();
    let mut i = 0;
    while let Some(off) = lower[i..].find('<') {
        let at = i + off;
        if lower[at..].starts_with("<!--") {
            i = lower[at..].find("-->").map_or(lower.len(), |e| at + e + 3);
            continue;
        }
        let from = at + 1;
        let name_end = lower[from..]
            .find(|c: char| !c.is_ascii_alphanumeric())
            .map_or(lower.len(), |e| from + e);
        let name = &lower[from..name_end];
        let (attrs, end) = attrs_of(html, name_end);
        i = end;
        match name {
            "meta" => s.metas.push(attrs),
            "link" => s.links.push(attrs),
            "title" if s.title.is_none() => {
                if let Some(e) = lower[end..].find("</title") {
                    let t = unescape(&html[end..end + e]);
                    s.title = Some(t.split_whitespace().collect::<Vec<_>>().join(" "));
                    i = end + e;
                }
            }
            "script" | "style" => {
                let close = format!("</{name}");
                i = lower[end..].find(&close).map_or(lower.len(), |e| end + e);
            }
            _ => {}
        }
    }
    s
}

/// from から > までの属性。名前は小文字にする。返す位置は > のあと。
fn attrs_of(html: &str, from: usize) -> (Attrs, usize) {
    let b = html.as_bytes();
    let mut out = Vec::new();
    let mut i = from;
    let skip_space = |mut i: usize| {
        while i < b.len() && (b[i].is_ascii_whitespace() || b[i] == b'/') {
            i += 1;
        }
        i
    };
    loop {
        i = skip_space(i);
        if i >= b.len() {
            return (out, b.len());
        }
        if b[i] == b'>' {
            return (out, i + 1);
        }
        let start = i;
        while i < b.len() && !b[i].is_ascii_whitespace() && !matches!(b[i], b'=' | b'>' | b'/') {
            i += 1;
        }
        let name = html[start..i].to_ascii_lowercase();
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < b.len() && matches!(b[i], b'"' | b'\'') {
                let q = b[i];
                let v = i + 1;
                i = b[v..]
                    .iter()
                    .position(|&c| c == q)
                    .map_or(b.len(), |e| v + e);
                value = unescape(&html[v..i]);
                i = (i + 1).min(b.len());
            } else {
                let v = i;
                while i < b.len() && !b[i].is_ascii_whitespace() && b[i] != b'>' {
                    i += 1;
                }
                value = unescape(&html[v..i]);
            }
        }
        if !name.is_empty() {
            out.push((name, value));
        }
    }
}

/// 文字参照を文字に戻す。名前の参照は、よく使うものだけ。
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest[1..].find(';').map(|e| e + 1).filter(|&e| e <= 10);
        let ch = end.and_then(|e| {
            let name = &rest[1..e];
            match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some('\u{a0}'),
                _ => {
                    let n = name.strip_prefix('#')?;
                    let code = match n.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => n.parse().ok()?,
                    };
                    char::from_u32(code)
                }
            }
        });
        match (ch, end) {
            (Some(c), Some(e)) => {
                out.push(c);
                rest = &rest[e + 1..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn attr<'a>(a: &'a Attrs, name: &str) -> Option<&'a str> {
    a.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
}

fn absolute(href: &str, base: &str) -> Option<String> {
    let href = href.trim();
    if href.is_empty() {
        return None;
    }
    url::Url::parse(base)
        .and_then(|b| b.join(href))
        .ok()
        .map(String::from)
}

fn parse(url: &str, base: &str, html: &str) -> Page {
    let s = scan(html);
    let meta = |keys: &[&str]| {
        keys.iter().find_map(|k| {
            s.metas.iter().find_map(|m| {
                let key = attr(m, "property").or_else(|| attr(m, "name"))?;
                if !key.eq_ignore_ascii_case(k) {
                    return None;
                }
                let v = attr(m, "content")?.trim();
                (!v.is_empty()).then(|| v.to_owned())
            })
        })
    };
    Page {
        url: url.to_owned(),
        title: meta(&["og:title", "twitter:title"])
            .or_else(|| s.title.clone().filter(|t| !t.is_empty())),
        description: meta(&["og:description", "twitter:description", "description"]),
        image: meta(&["og:image", "og:image:url", "twitter:image"])
            .and_then(|h| absolute(&h, base)),
        icon: icon_of(&s.links, base),
    }
}

/// link の rel と sizes から、大きいものを選ぶ。SVG は描けないので使わない。
fn icon_of(links: &[Attrs], base: &str) -> Option<String> {
    let mut best: Option<(String, u32)> = None;
    for l in links {
        let rel = attr(l, "rel").unwrap_or_default().to_ascii_lowercase();
        let rel: Vec<&str> = rel.split_whitespace().collect();
        let touch = rel
            .iter()
            .any(|r| matches!(*r, "apple-touch-icon" | "apple-touch-icon-precomposed"));
        if !touch && !rel.contains(&"icon") {
            continue;
        }
        let Some(href) = attr(l, "href").and_then(|h| absolute(h, base)) else {
            continue;
        };
        let sizes = attr(l, "sizes").unwrap_or_default().to_ascii_lowercase();
        let svg = attr(l, "type").is_some_and(|t| t.to_ascii_lowercase().contains("svg"))
            || href
                .split(['?', '#'])
                .next()
                .is_some_and(|p| p.to_ascii_lowercase().ends_with(".svg"))
            || sizes == "any";
        if svg {
            continue;
        }
        let given = sizes
            .split_whitespace()
            .filter_map(|x| x.split('x').next()?.parse::<u32>().ok())
            .max()
            .unwrap_or(0);
        let size = if given > 0 {
            given
        } else if touch {
            180
        } else {
            16
        };
        if best.as_ref().is_none_or(|(_, s)| size > *s) {
            best = Some((href, size));
        }
    }
    best.map(|(h, _)| h)
}
