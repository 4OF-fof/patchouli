//! Web やアプリから届いたファイルとリンクの取り込み。失敗には理由を付ける。

use std::io::Read;
use std::path::Path;
use std::time::Duration;

use base64::Engine;
use serde_json::{Value, json};

use super::{
    At, Caller, added, base64_of, changed, custom, opt_text, outs, place, text, texts, with,
};
use crate::Core;
use crate::fetch::{self, Fail, Reason};
use crate::library::{CustomPatch, ItemPatch, ListDiff, StoredItem, folder, orphan, shortcut};
use crate::net::{self, Url};
use crate::sniff::{self, Sniffed};
use crate::uploads;

/// 題名を取りに行くときに読む長さ。
const TITLE_LIMIT: u64 = 1 << 20;
/// 題名を取りに行くのを打ち切るまでの長さ。
const TITLE_TIMEOUT: Duration = Duration::from_secs(20);
/// 名前の長さの上限（文字数）。
const NAME_MAX: usize = 120;

/// 口から受けた取り込み。core はそのライブラリに絞ったもの。
pub(super) fn call(core: &Core, by: Caller, method: &str, p: &Value) -> Result<Value, Fail> {
    let owned = At::of(core)?;
    let cur = owned.as_ref();
    match method {
        "items.importData" => import_data(core, cur, by, p),
        "items.importUrl" => import_url(core, cur, by, p),
        "items.addLink" => add_link(core, cur, p),
        "items.duplicates" => duplicates(cur, by, p),
        _ => Err(format!("操作「{method}」は存在しません").into()),
    }
}

/// 分けて送る口。conn は送ってくる接続。
pub(super) fn uploads_call(conn: u64, method: &str, p: &Value) -> Result<Value, Fail> {
    match method {
        "uploads.begin" => Ok(json!({ "upload": uploads::begin(conn)? })),
        "uploads.fetch" => {
            let url = net::parse(&text(p, "url")?)?;
            let (id, got) = uploads::fill(conn, |to| fetch_to(p, &url, to))?;
            let mut v = json!({ "upload": id, "final": got.final_url });
            if let Some(t) = got.kind {
                v["type"] = json!(t);
            }
            if let Some(d) = got.disposition {
                v["disposition"] = json!(d);
            }
            Ok(v)
        }
        "uploads.append" => {
            let id = text(p, "upload")?;
            let offset = p
                .get("offset")
                .and_then(Value::as_u64)
                .ok_or("「offset」を指定してください")?;
            // 大きすぎるものはデコードする前に断る
            if opt_text(p, "data").is_some_and(|d| d.len() / 4 * 3 > uploads::CHUNK + 3) {
                return Err(Fail::new(
                    Reason::TooLarge,
                    format!("1 回に送れるのは {} MB までです", uploads::CHUNK >> 20),
                ));
            }
            let data = base64_of(p)?;
            Ok(json!({ "size": uploads::append(conn, &id, offset, &data)? }))
        }
        "uploads.cancel" => {
            uploads::cancel(conn, &text(p, "upload")?);
            Ok(Value::Null)
        }
        _ => Err(format!("操作「{method}」は存在しません").into()),
    }
}

fn given(p: &Value, key: &str) -> Option<String> {
    opt_text(p, key).filter(|s| !s.trim().is_empty())
}

/// expect を渡されたか。
fn expects(p: &Value) -> Result<bool, Fail> {
    match opt_text(p, "expect").as_deref() {
        None | Some("") => Ok(false),
        Some("image" | "audio" | "video") => Ok(true),
        Some(x) => Err(format!(
            "expect は image・audio・video のどれかを指定してください（指定：{x}）"
        )
        .into()),
    }
}

/// 保存先に内容が同じ素材があるときの扱い。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Duplicate {
    /// 取り込む
    Both,
    /// 取り込まずに、その素材にタグを追加する
    Use,
    /// 取り込まない
    Skip,
}

fn duplicate_of(p: &Value) -> Result<Duplicate, Fail> {
    match opt_text(p, "duplicate").as_deref() {
        None | Some("" | "both") => Ok(Duplicate::Both),
        Some("use") => Ok(Duplicate::Use),
        Some("skip") => Ok(Duplicate::Skip),
        Some(x) => Err(format!(
            "duplicate は both・use・skip のいずれかを指定してください（指定：{x}）"
        )
        .into()),
    }
}

/// cur にある、print が同じ 1 つのファイルの素材。新しい順。
fn same_content(cur: At, print: &str) -> Result<Vec<StoredItem>, Fail> {
    let rows = with(cur, |l| Ok(l.cache()))?.current_rows()?;
    let mut found: Vec<StoredItem> = rows
        .items()
        .filter(|it| !it.note && !folder::is_item(&it.ext) && it.print.as_deref() == Some(print))
        .cloned()
        .collect();
    found.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    Ok(found)
}

/// upload と内容が同じ素材。upload は残す。
fn duplicates(cur: At, by: Caller, p: &Value) -> Result<Value, Fail> {
    let t = uploads::take(by.conn, &text(p, "upload")?)?;
    let print = orphan::print(t.path());
    drop(t);
    let print = print.ok_or("アップロードしたファイルの読み込みに失敗しました")?;
    Ok(json!({ "items": outs(&same_content(cur, &print)?) }))
}

/// 内容が同じ素材に、取り込む項目に付けるはずだったタグを追加する。
fn tagged(core: &Core, cur: At, it: StoredItem, tags: &[String]) -> Result<StoredItem, Fail> {
    if tags.is_empty() {
        return Ok(it);
    }
    let patch = ItemPatch {
        tags: Some(ListDiff {
            add: tags.to_vec(),
            remove: vec![],
        }),
        ..ItemPatch::default()
    };
    let it = with(cur, |l| {
        l.save_item(&it.id, &patch)?;
        Ok(l.stored(&it.id)?.unwrap_or(it))
    })?;
    changed(core, vec![it.clone()]);
    Ok(it)
}

/// 取り込んだ項目。duplicate なら、内容が同じ素材があったため取り込まずに、その素材を返した。
struct Brought {
    item: StoredItem,
    duplicate: bool,
}

impl Brought {
    fn outgoing(&self) -> Value {
        let mut v = self.item.outgoing();
        if self.duplicate {
            v["duplicate"] = json!(true);
        }
        v
    }
}

/// 名前を決める手がかり。
#[derive(Default)]
struct Hints {
    /// Content-Disposition の値
    disposition: Option<String>,
    /// リダイレクトをたどったあとの URL
    final_url: Option<String>,
    /// 求めたファイルの URL
    file: Option<String>,
    fallback: Option<String>,
    /// Content-Type
    kind: Option<String>,
}

fn import_data(core: &Core, cur: At, by: Caller, p: &Value) -> Result<Value, Fail> {
    let custom = custom(p, by.space)?;
    let expect = expects(p)?;
    let duplicate = duplicate_of(p)?;
    let hints = Hints {
        disposition: given(p, "disposition"),
        final_url: given(p, "final"),
        file: given(p, "file"),
        fallback: given(p, "fallback"),
        kind: given(p, "type"),
    };
    let url = given(p, "url");
    let upload = given(p, "upload");
    if upload.is_some() && p.get("data").is_some_and(|d| !d.is_null()) {
        return Err("「upload」と「data」はどちらか 1 つを指定してください".into());
    }
    let web =
        upload.is_some() || hints.final_url.is_some() || hints.file.is_some() || url.is_some();
    let mark = (hints.file.is_some() || url.is_some()).then(|| Mark {
        referrer: url.clone(),
        host: hints.final_url.clone().or_else(|| hints.file.clone()),
    });
    let b = Bring {
        given: given(p, "name").map(|n| file_safe(&n)),
        hints,
        expect,
        duplicate,
        web,
        url,
        mark,
        custom,
    };
    let it = match upload {
        Some(id) => {
            let mut t = uploads::take(by.conn, &id)?;
            let r = bring(core, cur, p, Source::File(t.path()), b);
            if r.is_ok() {
                t.used();
            }
            r?
        }
        None => bring(core, cur, p, Source::Bytes(base64_of(p)?), b)?,
    };
    Ok(it.outgoing())
}

/// 取ってきたファイルの応答。
struct Fetched {
    /// リダイレクトをたどったあとの URL
    final_url: String,
    /// Content-Type
    kind: Option<String>,
    /// Content-Disposition
    disposition: Option<String>,
}

/// url を to に取ってくる。送るヘッダーとページは p から読む。取り直し・同時に取る数・プライベートなアドレスの決まりは fetch に従う。
fn fetch_to(p: &Value, url: &Url, to: &Path) -> Result<Fetched, Fail> {
    let page = given(p, "page");
    let (referer, cookie) = (given(p, "referer"), given(p, "cookie"));
    let (user_agent, accept) = (given(p, "userAgent"), given(p, "accept"));
    let got = fetch::open(&fetch::Ask {
        url,
        referer: referer.as_deref(),
        cookie: cookie.as_deref(),
        user_agent: user_agent.as_deref(),
        accept: accept.as_deref(),
        guard: page.as_deref().is_some_and(fetch::guards),
        retry: true,
        within: None,
    })?;
    let fetched = Fetched {
        final_url: got.url.to_string(),
        kind: got.header("content-type"),
        disposition: got.header("content-disposition"),
    };
    got.save(to, fetch::LIMIT)?;
    Ok(fetched)
}

fn import_url(core: &Core, cur: At, by: Caller, p: &Value) -> Result<Value, Fail> {
    let url = net::parse(&text(p, "url")?)?;
    let custom = custom(p, by.space)?;
    let expect = expects(p)?;
    let duplicate = duplicate_of(p)?;
    let page = given(p, "page");
    let dir = crate::store::work_dir(&format!("fetch-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let part = dir.join("download.part");
    let r = fetch_to(p, &url, &part).and_then(|got| {
        let hints = Hints {
            disposition: got.disposition,
            final_url: Some(got.final_url.clone()),
            file: Some(url.to_string()),
            fallback: given(p, "fallback"),
            kind: got.kind,
        };
        let b = Bring {
            given: given(p, "name").map(|n| file_safe(&n)),
            hints,
            expect,
            duplicate,
            web: true,
            url: Some(page.clone().unwrap_or_else(|| url.to_string())),
            mark: Some(Mark {
                referrer: page,
                host: Some(got.final_url.clone()),
            }),
            custom,
        };
        bring(core, cur, p, Source::File(&part), b).map(|it| (it, got.final_url))
    });
    let _ = std::fs::remove_dir_all(&dir);
    let (it, final_url) = r?;
    let mut v = it.outgoing();
    v["final"] = json!(final_url);
    Ok(v)
}

fn add_link(core: &Core, cur: At, p: &Value) -> Result<Value, Fail> {
    let url = net::parse(&text(p, "url")?)?;
    let guard = given(p, "page").as_deref().is_some_and(fetch::guards);
    let user_agent = given(p, "userAgent");
    let name = opt_text(p, "name")
        .or_else(|| page_title(&url, guard, user_agent.as_deref()))
        .map(|n| file_safe(&n))
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| file_safe(url.host_str().unwrap_or("link")));
    let body = shortcut::content(url.as_str());
    let at = place(p);
    let it = with(cur, |l| {
        l.import_data(&format!("{name}.{}", shortcut::EXT), body.as_bytes(), &at)
    })?;
    let items = added(core, cur, vec![it], &texts(p, "tags"), None)?;
    Ok(items.first().ok_or("取り込みに失敗しました")?.outgoing())
}

enum Source<'a> {
    Bytes(Vec<u8>),
    /// 作業用のフォルダのファイル。取り込むと動かすことがある
    File(&'a Path),
}

impl Source<'_> {
    /// 形式を見分ける先頭と、空か。
    fn peek(&self) -> Result<(Vec<u8>, bool), Fail> {
        match self {
            Source::Bytes(b) => Ok((b[..b.len().min(sniff::HEAD)].to_vec(), b.is_empty())),
            Source::File(path) => {
                let err = |e: std::io::Error| Fail::from(format!("{}: {e}", path.display()));
                let f = std::fs::File::open(path).map_err(err)?;
                let empty = f.metadata().map_err(err)?.len() == 0;
                let mut head = Vec::new();
                f.take(sniff::HEAD as u64)
                    .read_to_end(&mut head)
                    .map_err(err)?;
                Ok((head, empty))
            }
        }
    }

    /// 素材の print と同じ照合用の値。
    fn print(&self) -> Result<String, Fail> {
        match self {
            Source::Bytes(b) => Ok(orphan::print_bytes(b)),
            Source::File(path) => orphan::print(path)
                .ok_or_else(|| format!("{}: 読み込みに失敗しました", path.display()).into()),
        }
    }
}

/// インターネットから来た印に書く URL。
struct Mark {
    referrer: Option<String>,
    host: Option<String>,
}

/// 取り込みかた。
struct Bring {
    /// 渡された名前。なければ hints から決める
    given: Option<String>,
    hints: Hints,
    expect: bool,
    duplicate: Duplicate,
    /// Web から取ってきたもの
    web: bool,
    /// 項目の URL 欄
    url: Option<String>,
    mark: Option<Mark>,
    custom: Option<CustomPatch>,
}

fn bring(core: &Core, cur: At, p: &Value, src: Source, b: Bring) -> Result<Brought, Fail> {
    let (head, empty) = src.peek()?;
    if empty && (b.web || b.expect) {
        return Err(Fail::new(Reason::Empty, "中身が空のため取り込めません"));
    }
    let sniffed = sniff::sniff(&head);
    if b.expect && sniffed.not_media() {
        return Err(Fail::new(
            Reason::NotMedia,
            "画像・音声・動画ではないため取り込めません",
        ));
    }
    if b.duplicate != Duplicate::Both
        && let Some(it) = same_content(cur, &src.print()?)?.into_iter().next()
    {
        let item = match b.duplicate {
            Duplicate::Use => tagged(core, cur, it, &texts(p, "tags"))?,
            _ => it,
        };
        return Ok(Brought {
            item,
            duplicate: true,
        });
    }
    let name = name_of(b.given, &b.hints, sniffed, b.web);
    let at = place(p);
    let mark = b.mark.filter(|_| !crate::store::vault::mounted(cur.root));
    let marked = |to: &Path| {
        if let Some(m) = &mark {
            mark_from_web(to, m);
        }
    };
    let it = with(cur, |l| match &src {
        Source::Bytes(bytes) => l.import_with(&name, &at, |to| {
            crate::store::write(to, bytes)?;
            marked(to);
            Ok(())
        }),
        Source::File(from) => l.import_with(&name, &at, |to| {
            put_file(from, to)?;
            marked(to);
            Ok(())
        }),
    })?;
    let it = match b.custom {
        Some(c) => with(cur, |l| {
            let patch = ItemPatch {
                custom: Some(c),
                ..ItemPatch::default()
            };
            l.save_item(&it.id, &patch)?;
            Ok(l.stored(&it.id)?.unwrap_or(it))
        })?,
        None => it,
    };
    let items = added(core, cur, vec![it], &texts(p, "tags"), b.url)?;
    let item = items.into_iter().next().ok_or("取り込みに失敗しました")?;
    Ok(Brought {
        item,
        duplicate: false,
    })
}

/// 作業用のファイルを置く場所へ動かす。別のドライブなどで動かせなければ写す。
fn put_file(from: &Path, to: &Path) -> std::io::Result<()> {
    if crate::store::rename(from, to).is_ok() {
        return Ok(());
    }
    crate::store::copy(from, to).map(drop).inspect_err(|_| {
        let _ = crate::store::remove_file(to);
    })
}

/// インターネットから来た印を付ける拡張子。文書・アーカイブ・実行形式。
const MARKED: &[&str] = &[
    "pdf",
    "doc",
    "docx",
    "docm",
    "dot",
    "dotx",
    "dotm",
    "xls",
    "xlsx",
    "xlsm",
    "xlsb",
    "xlt",
    "xltx",
    "xltm",
    "ppt",
    "pptx",
    "pptm",
    "pot",
    "potx",
    "potm",
    "pps",
    "ppsx",
    "ppsm",
    "rtf",
    "odt",
    "ods",
    "odp",
    "zip",
    "7z",
    "rar",
    "tar",
    "gz",
    "tgz",
    "bz2",
    "xz",
    "zst",
    "cab",
    "iso",
    "img",
    "vhd",
    "vhdx",
    "exe",
    "com",
    "msi",
    "msix",
    "msixbundle",
    "appx",
    "appxbundle",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "hta",
    "lnk",
    "scr",
    "pif",
    "cpl",
    "dll",
    "jar",
    "reg",
    "chm",
    "msc",
];

/// Web から取り込んだ文書・アーカイブ・実行形式に、インターネットから来た印（Zone.Identifier）を付ける。
/// 付けられなくても取り込みは続ける。
fn mark_from_web(file: &Path, m: &Mark) {
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    if !ext.is_some_and(|e| MARKED.contains(&e.as_str())) {
        return;
    }
    #[cfg(windows)]
    {
        let line = |k: &str, v: &Option<String>| {
            v.as_deref()
                .map(|v| format!("{k}={}\r\n", v.replace(['\r', '\n'], "")))
                .unwrap_or_default()
        };
        let text = format!(
            "[ZoneTransfer]\r\nZoneId=3\r\n{}{}",
            line("ReferrerUrl", &m.referrer),
            line("HostUrl", &m.host)
        );
        let mut ads = file.as_os_str().to_owned();
        ads.push(":Zone.Identifier");
        if let Err(e) = std::fs::write(&ads, text) {
            log::warn!(
                "インターネットから来た印を付けられない: {}: {e}",
                file.display()
            );
        }
    }
    #[cfg(not(windows))]
    let _ = m;
}

fn page_title(url: &Url, guard: bool, user_agent: Option<&str>) -> Option<String> {
    let got = fetch::open(&fetch::Ask {
        url,
        referer: None,
        cookie: None,
        user_agent,
        accept: None,
        guard,
        retry: false,
        within: Some(TITLE_TIMEOUT),
    })
    .ok()?;
    let body = got.read(TITLE_LIMIT).ok()?;
    let html = String::from_utf8_lossy(&body);
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open = start + lower[start..].find('>')? + 1;
    let close = open + lower[open..].find("</title")?;
    let t = decode_entities(html[open..close].trim());
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    (!t.is_empty()).then_some(t)
}

fn decode_entities(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

/// 渡された名前がなければ手がかりから決め、中身の形式に合う拡張子にする。Web からのものは .url にしない。
/// 手がかりは Content-Disposition・リダイレクト後の URL・求めた URL・fallback の順に使う。
fn name_of(given: Option<String>, h: &Hints, sniffed: Sniffed, web: bool) -> String {
    let base = given.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| {
        [
            h.disposition.as_deref().and_then(disposition_name),
            h.final_url.as_deref().and_then(last_segment),
            h.file.as_deref().and_then(last_segment),
            h.fallback.clone(),
        ]
        .into_iter()
        .flatten()
        .map(|n| file_safe(&n))
        .find(|n| !n.is_empty())
        .unwrap_or_else(|| "download".into())
    });
    let name = with_ext(&base, sniffed, h.kind.as_deref());
    if web && ext_of(&name).is_some_and(|e| e.eq_ignore_ascii_case(shortcut::EXT)) {
        let ext = if sniffed.is_text() { "txt" } else { "bin" };
        return format!("{name}.{ext}");
    }
    name
}

/// 拡張子らしい名前の最後の部分。
fn ext_of(name: &str) -> Option<&str> {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| {
            !e.is_empty()
                && e.len() <= 8
                && e.chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        })
}

/// 形式が分からなくても、中身と合わなければ置き換えてよい拡張子。
const LOOSE: &[&str] = &[
    "php", "php3", "php4", "php5", "phtml", "asp", "aspx", "ashx", "axd", "jsp", "jspx", "cgi",
    "pl", "py", "do", "action", "html", "htm", "shtml", "xhtml", "bin", "dat", "data", "tmp",
    "file", "download", "image", "img", "txt", "url", "json", "xml",
];

/// 中身の形式が分かれば、拡張子をその形式に直す。分からず拡張子もなければ、Content-Type か文字の種類から付ける。
fn with_ext(name: &str, sniffed: Sniffed, kind: Option<&str>) -> String {
    let ext = ext_of(name).map(|e| (e.len(), e.to_ascii_lowercase()));
    match (sniffed.format(), ext) {
        (Some(f), Some((_, e))) if f.accepts(&e) => name.to_owned(),
        (Some(f), Some((n, e))) if sniff::known_ext(&e) || LOOSE.contains(&e.as_str()) => {
            format!("{}.{}", &name[..name.len() - n - 1], f.ext)
        }
        (Some(f), _) => format!("{name}.{}", f.ext),
        (None, None) => match kind.and_then(ext_of_type).or(sniffed.text_ext()) {
            Some(e) => format!("{name}.{e}"),
            None => name.to_owned(),
        },
        (None, Some(_)) => name.to_owned(),
    }
}

fn ext_of_type(kind: &str) -> Option<&'static str> {
    let kind = kind.split(';').next()?.trim().to_ascii_lowercase();
    Some(match kind.as_str() {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        "image/heic" => "heic",
        "image/tiff" => "tiff",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        "image/x-icon" | "image/vnd.microsoft.icon" => "ico",
        "video/mp4" => "mp4",
        "video/webm" => "webm",
        "video/quicktime" => "mov",
        "video/x-matroska" => "mkv",
        "audio/mpeg" => "mp3",
        "audio/mp4" | "audio/x-m4a" => "m4a",
        "audio/aac" => "aac",
        "audio/wav" | "audio/x-wav" => "wav",
        "audio/ogg" => "ogg",
        "audio/flac" => "flac",
        "application/pdf" => "pdf",
        "application/zip" => "zip",
        "application/json" => "json",
        "text/html" => "html",
        "text/plain" => "txt",
        _ => return None,
    })
}

/// URL などから作った名前を、ファイル名に使える形にする。Chromium と同じく、使えない文字と制御文字は _ にし、
/// 前後の空白と末尾の点を除き、Windows の予約名には前に _ を足す。隠しファイルにならないよう先頭の . も除く。
fn file_safe(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| if unusable(c) { '_' } else { c })
        .collect();
    let s = fit(trim(&s));
    let s = trim(&s);
    if reserved(s) {
        format!("_{s}")
    } else {
        s.to_owned()
    }
}

fn unusable(c: char) -> bool {
    c.is_control()
        || r#"\/:*?"<>|"#.contains(c)
        // 書式の制御文字。並びを入れ替えて拡張子を偽れる
        || matches!(
            c,
            '\u{AD}'
                | '\u{61C}'
                | '\u{180E}'
                | '\u{200B}'..='\u{200F}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2060}'..='\u{2064}'
                | '\u{2066}'..='\u{206F}'
                | '\u{FEFF}'
                | '\u{FFF9}'..='\u{FFFB}'
        )
}

fn trim(s: &str) -> &str {
    s.trim_start_matches(|c: char| c == '.' || c.is_whitespace())
        .trim_end_matches(|c: char| c == '.' || c.is_whitespace())
}

/// NAME_MAX 文字に縮める。拡張子は残す。
fn fit(s: &str) -> String {
    if s.chars().count() <= NAME_MAX {
        return s.to_owned();
    }
    match ext_of(s) {
        Some(e) => {
            let stem = &s[..s.len() - e.len() - 1];
            let keep = NAME_MAX - e.len() - 1;
            format!("{}.{e}", stem.chars().take(keep).collect::<String>())
        }
        None => s.chars().take(NAME_MAX).collect(),
    }
}

/// Windows の予約名（拡張子が付いていても使えない）か。
fn reserved(name: &str) -> bool {
    let base = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((base.starts_with("COM") || base.starts_with("LPT"))
            && base.len() == 4
            && matches!(base.as_bytes()[3], b'1'..=b'9'))
}

/// URL の最後の部分。
fn last_segment(u: &str) -> Option<String> {
    let u = Url::parse(u).ok()?;
    let seg = u.path_segments()?.next_back()?;
    Some(percent_decode(seg)).filter(|s| !s.is_empty())
}

/// Content-Disposition の値にある名前。RFC 6266 の filename* を filename より先に使う。
fn disposition_name(v: &str) -> Option<String> {
    let params = params(v);
    let get = |k: &str| params.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
    get("filename*")
        .and_then(ext_value)
        .or_else(|| get("filename").map(plain_value))
        .filter(|n| !n.trim().is_empty())
}

/// Content-Disposition の引数の名前（小文字）と値。値の引用符は外す。
fn params(v: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let Some((_, mut rest)) = v.split_once(';') else {
        return out;
    };
    loop {
        rest = rest.trim_start_matches(|c: char| c == ';' || c.is_whitespace());
        let Some(eq) = rest.find(['=', ';']) else {
            break;
        };
        if rest[eq..].starts_with(';') {
            rest = &rest[eq..];
            continue;
        }
        let name = rest[..eq].trim().to_ascii_lowercase();
        rest = rest[eq + 1..].trim_start();
        let value = if let Some(q) = rest.strip_prefix('"') {
            let mut s = String::new();
            let mut escaped = false;
            let mut end = q.len();
            for (i, c) in q.char_indices() {
                if escaped {
                    s.push(c);
                    escaped = false;
                } else if c == '\\' {
                    escaped = true;
                } else if c == '"' {
                    end = i + 1;
                    break;
                } else {
                    s.push(c);
                }
            }
            rest = &q[end..];
            s
        } else {
            let end = rest.find(';').unwrap_or(rest.len());
            let s = rest[..end].trim().to_owned();
            rest = &rest[end..];
            s
        };
        out.push((name, value));
    }
    out
}

/// RFC 5987 の値（charset'言語'パーセントで符号化した文字）。
fn ext_value(v: &str) -> Option<String> {
    let mut parts = v.splitn(3, '\'');
    let (charset, _, text) = (parts.next()?, parts.next()?, parts.next()?);
    decode_charset(charset, &unescape(text, b'%'))
}

/// filename の値。RFC 2047 の符号化と、パーセントでの符号化も読む。
fn plain_value(v: &str) -> String {
    if let Some(s) = encoded_word(v) {
        return s;
    }
    if v.contains('%')
        && let Ok(s) = String::from_utf8(unescape(v, b'%'))
    {
        return s;
    }
    v.to_owned()
}

/// RFC 2047 の =?charset?B?…?= か =?charset?Q?…?=。
fn encoded_word(v: &str) -> Option<String> {
    let inner = v.trim().strip_prefix("=?")?.strip_suffix("?=")?;
    let mut parts = inner.splitn(3, '?');
    let (charset, how, text) = (parts.next()?, parts.next()?, parts.next()?);
    let bytes = match how {
        "B" | "b" => base64::engine::general_purpose::STANDARD
            .decode(text)
            .ok()?,
        "Q" | "q" => unescape(&text.replace('_', " "), b'='),
        _ => return None,
    };
    decode_charset(charset, &bytes)
}

fn decode_charset(charset: &str, bytes: &[u8]) -> Option<String> {
    let enc = encoding_rs::Encoding::for_label(charset.trim().as_bytes())?;
    Some(enc.decode_without_bom_handling(bytes).0.into_owned())
}

/// mark に続く 16 進の 2 桁をバイトに戻す。
fn unescape(s: &str, mark: u8) -> Vec<u8> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == mark
            && let Some(v) = s
                .get(i + 1..i + 3)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(v);
            i += 3;
            continue;
        }
        out.push(b[i]);
        i += 1;
    }
    out
}

fn percent_decode(s: &str) -> String {
    String::from_utf8_lossy(&unescape(s, b'%')).into_owned()
}
