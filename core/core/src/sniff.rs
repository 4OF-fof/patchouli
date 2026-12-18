//! 中身の先頭のバイトから形式を見分ける。拡張子や Content-Type は信じない。

/// 見分けるのに読む、先頭の長さ。
pub const HEAD: usize = 8 << 10;

/// 見分けられた形式。ext はその形式の拡張子で、also は同じ中身に付いていてもよいほかの拡張子。
#[derive(Debug, PartialEq, Eq)]
pub struct Format {
    pub ext: &'static str,
    pub also: &'static [&'static str],
}

impl Format {
    pub fn accepts(&self, ext: &str) -> bool {
        self.ext == ext || self.also.contains(&ext)
    }
}

const fn f(ext: &'static str, also: &'static [&'static str]) -> Format {
    Format { ext, also }
}

const JPEG: Format = f("jpg", &["jpeg", "jpe", "jfif", "pjpeg", "pjp"]);
const PNG: Format = f("png", &["apng"]);
const GIF: Format = f("gif", &[]);
const WEBP: Format = f("webp", &[]);
const AVIF: Format = f("avif", &["avifs"]);
const HEIC: Format = f("heic", &["heif", "heics", "heifs", "hif"]);
const BMP: Format = f("bmp", &["dib"]);
/// カメラの RAW の多くも TIFF の入れ物を使う。
const TIFF: Format = f(
    "tiff",
    &[
        "tif", "dng", "cr2", "nef", "nrw", "arw", "srf", "sr2", "pef", "srw", "erf", "kdc", "dcr",
        "mos", "3fr", "iiq", "raw", "rwl", "gpr",
    ],
);
const ICO: Format = f("ico", &[]);
const SVG: Format = f("svg", &[]);
const MP4: Format = f(
    "mp4",
    &[
        "m4v", "m4a", "m4b", "m4p", "mov", "3gp", "3g2", "f4v", "f4a", "f4p",
    ],
);
const MOV: Format = f("mov", &["qt", "mp4", "m4v", "m4a"]);
const M4A: Format = f("m4a", &["m4b", "m4p", "mp4"]);
const THREE_GP: Format = f("3gp", &["3g2", "3gpp", "3gpp2", "mp4"]);
const WEBM: Format = f("webm", &["weba", "mkv", "mka"]);
const MKV: Format = f("mkv", &["mka", "mk3d", "mks", "webm", "weba"]);
const AVI: Format = f("avi", &[]);
const OGG: Format = f("ogg", &["oga", "ogv", "ogx", "opus", "spx"]);
const MP3: Format = f("mp3", &["mp2", "mp1", "mpga"]);
const AAC: Format = f("aac", &["adts"]);
const WAV: Format = f("wav", &["wave"]);
const FLAC: Format = f("flac", &[]);
/// Illustrator の .ai も中身は PDF。
const PDF: Format = f("pdf", &["ai"]);

const ALL: [&Format; 23] = [
    &JPEG, &PNG, &GIF, &WEBP, &AVIF, &HEIC, &BMP, &TIFF, &ICO, &SVG, &MP4, &MOV, &M4A, &THREE_GP,
    &WEBM, &MKV, &AVI, &OGG, &MP3, &AAC, &WAV, &FLAC, &PDF,
];

/// ext が、見分けられるどれかの形式の拡張子か。
pub fn known_ext(ext: &str) -> bool {
    ALL.iter().any(|f| f.accepts(ext))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sniffed {
    Known(&'static Format),
    Html,
    Json,
    /// SVG ではない XML
    Xml,
    /// ただの文字
    Text,
    /// 文字ではないが、形式は分からない
    Unknown,
}

impl Sniffed {
    pub fn format(self) -> Option<&'static Format> {
        match self {
            Sniffed::Known(f) => Some(f),
            _ => None,
        }
    }

    /// 画像・音声・動画を求めたときに断る中身か。
    pub fn not_media(self) -> bool {
        matches!(
            self,
            Sniffed::Html | Sniffed::Json | Sniffed::Xml | Sniffed::Text
        )
    }

    /// 文字の中身の拡張子。
    pub fn text_ext(self) -> Option<&'static str> {
        Some(match self {
            Sniffed::Html => "html",
            Sniffed::Json => "json",
            Sniffed::Xml => "xml",
            Sniffed::Text => "txt",
            _ => return None,
        })
    }

    pub fn is_text(self) -> bool {
        self.text_ext().is_some() || self == Sniffed::Known(&SVG)
    }
}

/// head（中身の先頭。HEAD まで読めば足りる）の形式。
pub fn sniff(head: &[u8]) -> Sniffed {
    match binary(head) {
        Some(f) => Sniffed::Known(f),
        None if is_text(head) => markup(head),
        None => Sniffed::Unknown,
    }
}

fn at(b: &[u8], i: usize, sig: &[u8]) -> bool {
    b.get(i..i + sig.len()) == Some(sig)
}

fn binary(b: &[u8]) -> Option<&'static Format> {
    if at(b, 0, b"\xFF\xD8\xFF") {
        return Some(&JPEG);
    }
    if at(b, 0, b"\x89PNG\r\n\x1A\n") {
        return Some(&PNG);
    }
    if at(b, 0, b"GIF87a") || at(b, 0, b"GIF89a") {
        return Some(&GIF);
    }
    if at(b, 0, b"RIFF") {
        return match b.get(8..12)? {
            b"WEBP" => Some(&WEBP),
            b"WAVE" => Some(&WAV),
            b"AVI " => Some(&AVI),
            _ => None,
        };
    }
    if at(b, 4, b"ftyp") {
        return iso_media(b);
    }
    if [b"moov", b"mdat", b"wide", b"free", b"skip", b"pnot"]
        .iter()
        .any(|s| at(b, 4, *s))
        && b.first() == Some(&0)
    {
        return Some(&MOV);
    }
    if at(b, 0, b"\x1A\x45\xDF\xA3") {
        let head = &b[..b.len().min(64)];
        return Some(if head.windows(4).any(|w| w == b"webm") {
            &WEBM
        } else {
            &MKV
        });
    }
    if at(b, 0, b"OggS") {
        return Some(&OGG);
    }
    if at(b, 0, b"fLaC") {
        return Some(&FLAC);
    }
    if at(b, 0, b"%PDF-") {
        return Some(&PDF);
    }
    if at(b, 0, b"II*\0") || at(b, 0, b"MM\0*") {
        return Some(&TIFF);
    }
    if at(b, 0, b"BM") {
        let dib = u32::from_le_bytes(b.get(14..18)?.try_into().ok()?);
        return matches!(dib, 12 | 40 | 52 | 56 | 64 | 108 | 124).then_some(&BMP);
    }
    if at(b, 0, b"\0\0\x01\0") && b.get(4..6).is_some_and(|n| n != [0, 0]) {
        return Some(&ICO);
    }
    if at(b, 0, b"ID3") && matches!(b.get(3), Some(2..=4)) && b.get(4) == Some(&0) {
        let size = b
            .get(6..10)?
            .iter()
            .fold(0usize, |n, x| (n << 7) | usize::from(x & 0x7F));
        let footer = if b[5] & 0x10 != 0 { 10 } else { 0 };
        let rest = b.get(10 + size + footer..).unwrap_or_default();
        if at(rest, 0, b"fLaC") {
            return Some(&FLAC);
        }
        return Some(match frame(rest) {
            Some(f) => f,
            None => &MP3,
        });
    }
    frame(b)
}

/// MPEG の音声のフレームの頭。ADTS は AAC。
fn frame(b: &[u8]) -> Option<&'static Format> {
    let (&b0, &b1, &b2) = (b.first()?, b.get(1)?, b.get(2)?);
    if b0 != 0xFF || b1 & 0xE0 != 0xE0 {
        return None;
    }
    if b1 & 0xF6 == 0xF0 {
        return Some(&AAC);
    }
    let version = (b1 >> 3) & 3;
    let layer = (b1 >> 1) & 3;
    let bitrate = b2 >> 4;
    let rate = (b2 >> 2) & 3;
    (version != 1 && layer != 0 && bitrate != 0xF && rate != 3).then_some(&MP3)
}

/// ISO の入れ物（MP4・MOV・HEIF・AVIF など）。ブランドで見分ける。
fn iso_media(b: &[u8]) -> Option<&'static Format> {
    let major = b.get(8..12)?;
    let size = u32::from_be_bytes(b.get(0..4)?.try_into().ok()?) as usize;
    let compat: &[[u8; 4]] = b
        .get(16..size.clamp(16, b.len()))
        .unwrap_or_default()
        .as_chunks::<4>()
        .0;
    let has = |brand: &[u8; 4]| major == brand || compat.contains(brand);
    match major {
        b"avif" | b"avis" => Some(&AVIF),
        b"heic" | b"heix" | b"heim" | b"heis" | b"hevc" | b"hevx" => Some(&HEIC),
        b"mif1" | b"msf1" if has(b"avif") || has(b"avis") => Some(&AVIF),
        b"mif1" | b"msf1" => Some(&HEIC),
        b"qt  " => Some(&MOV),
        b"M4A " | b"M4B " | b"M4P " => Some(&M4A),
        b"crx " | b"jp2 " | b"jpx " | b"jpm " | b"jxl " => None,
        m if m.starts_with(b"3gp") || m.starts_with(b"3g2") => Some(&THREE_GP),
        _ => Some(&MP4),
    }
}

/// WHATWG の MIME の見分け方と同じく、文字に使われない制御文字がなければ文字とみなす。
fn is_text(b: &[u8]) -> bool {
    if b.is_empty() {
        return false;
    }
    if at(b, 0, b"\xFE\xFF") || at(b, 0, b"\xFF\xFE") {
        return true;
    }
    !b.iter()
        .any(|&c| matches!(c, 0x00..=0x08 | 0x0B | 0x0E..=0x1A | 0x1C..=0x1F))
}

/// 文字の中身を、最初の要素で HTML・JSON・SVG・XML・ただの文字に分ける。
fn markup(b: &[u8]) -> Sniffed {
    let b = b.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(b);
    let lower = b.to_ascii_lowercase();
    let mut s: &[u8] = &lower;
    let mut xml = false;
    loop {
        s = s.trim_ascii_start();
        if s.starts_with(b"<?") {
            xml |= s.starts_with(b"<?xml");
            match find(s, b"?>") {
                Some(i) => s = &s[i + 2..],
                None => return Sniffed::Xml,
            }
        } else if s.starts_with(b"<!--") {
            match find(s, b"-->") {
                Some(i) => s = &s[i + 3..],
                None => return if xml { Sniffed::Xml } else { Sniffed::Html },
            }
        } else if s.starts_with(b"<!doctype") {
            if s[9..].trim_ascii_start().starts_with(b"html") {
                return Sniffed::Html;
            }
            match find(s, b">") {
                Some(i) => s = &s[i + 1..],
                None => return Sniffed::Xml,
            }
        } else {
            break;
        }
    }
    let tag = |name: &[u8]| {
        s.strip_prefix(b"<")
            .and_then(|r| r.strip_prefix(name))
            .is_some_and(|r| {
                r.first()
                    .is_none_or(|c| matches!(c, b' ' | b'>' | b'/' | b'\t' | b'\r' | b'\n' | b':'))
            })
    };
    if tag(b"svg") {
        return Sniffed::Known(&SVG);
    }
    const HTML: [&[u8]; 16] = [
        b"html", b"head", b"body", b"script", b"iframe", b"h1", b"div", b"font", b"table", b"a",
        b"style", b"title", b"b", b"br", b"p", b"meta",
    ];
    if HTML.iter().any(|t| tag(t)) {
        return Sniffed::Html;
    }
    if s.first() == Some(&b'<') && s.get(1).is_some_and(u8::is_ascii_alphabetic) {
        return Sniffed::Xml;
    }
    if xml {
        return Sniffed::Xml;
    }
    match s.first() {
        Some(b'{') => Sniffed::Json,
        Some(b'[')
            if s[1..].trim_ascii_start().first().is_none_or(|c| {
                matches!(
                    c,
                    b'{' | b'[' | b'"' | b']' | b'-' | b'0'..=b'9' | b't' | b'f' | b'n'
                )
            }) =>
        {
            Sniffed::Json
        }
        _ => Sniffed::Text,
    }
}

fn find(s: &[u8], pat: &[u8]) -> Option<usize> {
    s.windows(pat.len()).position(|w| w == pat)
}

/// 画像として OS の機能に渡さない中身（SVG・HTML・XML など、外のものを読みに行きうる文字）か。
pub fn is_markup(head: &[u8]) -> bool {
    binary(head).is_none() && is_text(head)
}
