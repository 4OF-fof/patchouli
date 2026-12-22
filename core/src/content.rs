//! 素材とサムネイルの中身を 127.0.0.1 の HTTP で渡す。どのライブラリも同じ形の URL で読める。
//! 秘匿ライブラリはディスクに平文で置かないので、コアが復号して渡す。
//! URL には接続ごとの合言葉を入れ、その接続が切れたら使えなくする。

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{LazyLock, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use patchouli_core::Core;
use patchouli_core::appdata;
use patchouli_core::library::api::{self as libraries, Content, Hold};

use crate::grants;
use crate::hub::{Conn, Hub};

/// 次の要求を待つ長さ。過ぎたら接続を閉じる。
const IDLE: Duration = Duration::from_secs(30);
/// 中身を読むために開いたライブラリを、最後に読まれてから開いておく長さ。
const LINGER: Duration = Duration::from_secs(60);

/// アプリの置き場のファイルを読む URL の、最後の部分。
const DATA: &str = "data";

static PORT: OnceLock<u16> = OnceLock::new();
static CORE: OnceLock<Core> = OnceLock::new();
/// 中身を読むために開いておくライブラリと、最後に読まれた時刻。
static HELD: LazyLock<Mutex<HashMap<String, (Hold, Instant)>>> = LazyLock::new(Mutex::default);

fn held() -> MutexGuard<'static, HashMap<String, (Hold, Instant)>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn start(core: &Core, hub: &Hub) {
    let _ = CORE.set(core.clone());
    let listener = match TcpListener::bind(("127.0.0.1", 0)) {
        Ok(l) => l,
        Err(e) => {
            log::warn!("中身を渡す口を作れない: {e}");
            return;
        }
    };
    if let Ok(a) = listener.local_addr() {
        let _ = PORT.set(a.port());
    }
    let hub = hub.clone();
    let _ = std::thread::Builder::new()
        .name("content-http".into())
        .spawn(move || {
            for s in listener.incoming().flatten() {
                let hub = hub.clone();
                let _ = std::thread::Builder::new()
                    .name("content-http-conn".into())
                    .spawn(move || {
                        if let Err(e) = serve(&hub, s) {
                            log::debug!("中身を渡せない: {e}");
                        }
                    });
            }
        });
    let _ = std::thread::Builder::new()
        .name("content-linger".into())
        .spawn(|| {
            loop {
                std::thread::sleep(LINGER / 4);
                release_idle();
            }
        });
}

/// conn が中身を読む URL の頭。`<頭><ライブラリ>/<項目>/<部分>` と `<頭><ライブラリ>/data?path=<パス>` で読む。
pub fn base(conn: &Conn) -> Option<String> {
    PORT.get()
        .map(|p| format!("http://127.0.0.1:{p}/{}/", conn.token))
}

/// 読んだライブラリをしばらく開いたままにする。新しい分を置いてから前の分を手放し、そのあいだも開いたままにする。
fn linger(library: &str, hold: Hold) {
    let old = held().insert(library.to_owned(), (hold, Instant::now()));
    drop(old);
}

fn release_idle() {
    let idle: Vec<Hold> = {
        let mut h = held();
        let ids: Vec<String> = h
            .iter()
            .filter(|(_, (_, at))| at.elapsed() >= LINGER)
            .map(|(id, _)| id.clone())
            .collect();
        ids.iter()
            .filter_map(|id| h.remove(id))
            .map(|(hold, _)| hold)
            .collect()
    };
    // 閉じ終えるまで待つので、ロックの外で手放す
    drop(idle);
}

struct Request {
    method: String,
    target: String,
    range: Option<String>,
    keep: bool,
}

/// 要求の行と見出しを読む。接続が閉じていれば None。
fn read_request(r: &mut impl BufRead) -> io::Result<Option<Request>> {
    let mut first = String::new();
    while first.trim().is_empty() {
        first.clear();
        if r.read_line(&mut first)? == 0 {
            return Ok(None);
        }
    }
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or_default().to_owned();
    let target = parts.next().unwrap_or_default().to_owned();
    let mut keep = parts.next() != Some("HTTP/1.0");
    let mut range = None;
    loop {
        let mut h = String::new();
        if r.read_line(&mut h)? == 0 || h.trim().is_empty() {
            break;
        }
        let Some((k, v)) = h.split_once(':') else {
            continue;
        };
        let (k, v) = (k.trim(), v.trim());
        if k.eq_ignore_ascii_case("range") {
            range = Some(v.to_owned());
        } else if k.eq_ignore_ascii_case("connection") {
            if v.eq_ignore_ascii_case("close") {
                keep = false;
            } else if v.eq_ignore_ascii_case("keep-alive") {
                keep = true;
            }
        }
    }
    Ok(Some(Request {
        method,
        target,
        range,
        keep,
    }))
}

fn serve(hub: &Hub, s: TcpStream) -> io::Result<()> {
    s.set_read_timeout(Some(IDLE))?;
    // Windows の try_clone の写しは子プロセス（AI・外部コマンド）に受け継がれ、閉じても相手に伝わらない。
    // 相手は切れていない接続として使い回し、誰も読まない要求の答えを待ち続けるので、写しを作らずに読み書きする。
    let mut r = BufReader::new(&s);
    let mut w = &s;
    loop {
        let req = match read_request(&mut r) {
            Ok(Some(req)) => req,
            Ok(None) => return Ok(()),
            Err(e) if matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        // 本文のある要求のあとは次の要求の始まりが分からないので、接続を閉じる
        let keep = req.keep && matches!(req.method.as_str(), "GET" | "HEAD" | "OPTIONS");
        answer(hub, &mut w, &req, keep)?;
        if !keep {
            return Ok(());
        }
    }
}

/// 答えの見出し。extra は 1 行ずつ「\r\n」で終える。
fn head(w: &mut impl Write, status: &str, keep: bool, extra: &str) -> io::Result<()> {
    let connection = if keep { "keep-alive" } else { "close" };
    write!(
        w,
        "HTTP/1.1 {status}\r\nAccess-Control-Allow-Origin: *\r\nConnection: {connection}\r\n{extra}\r\n"
    )
}

fn reply(w: &mut impl Write, status: &str, keep: bool) -> io::Result<()> {
    head(w, status, keep, "Content-Length: 0\r\n")
}

fn answer(hub: &Hub, w: &mut impl Write, req: &Request, keep: bool) -> io::Result<()> {
    match req.method.as_str() {
        "GET" | "HEAD" => {}
        "OPTIONS" => {
            return head(
                w,
                "204 No Content",
                keep,
                "Access-Control-Allow-Methods: GET, HEAD\r\nAccess-Control-Allow-Headers: Range\r\nContent-Length: 0\r\n",
            );
        }
        _ => return reply(w, "405 Method Not Allowed", keep),
    }
    let (path, query) = req
        .target
        .split_once('?')
        .unwrap_or((req.target.as_str(), ""));
    let seg: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let (token, library, id, kind) = match seg[..] {
        [token, library, id, kind] => (token, library, id, kind),
        [token, library, DATA] => (token, library, "", DATA),
        _ => return reply(w, "404 Not Found", keep),
    };
    let (Some(library), Some(id)) = (decode(library), decode(id)) else {
        return reply(w, "400 Bad Request", keep);
    };
    let Some(conn) = hub.by_token(token) else {
        return reply(w, "403 Forbidden", keep);
    };
    // アプリの置き場は、ライブラリに触れてよい口なら権限なしで読める
    let who = conn.who().filter(|who| {
        who.window()
            || (grants::sees(&who.key, &library)
                && (kind == DATA || grants::permits(&who.key, "asset.read")))
    });
    let (Some(core), Some(who)) = (CORE.get(), who) else {
        return reply(w, "403 Forbidden", keep);
    };
    if libraries::is_locked(core, &library) {
        return reply(w, "423 Locked", keep);
    }
    let Ok(hold) = libraries::hold(core, &library) else {
        return reply(w, "404 Not Found", keep);
    };
    let found = match kind {
        "file" => libraries::content_path(core, &library, &id, Content::File),
        "thumb" => libraries::content_path(core, &library, &id, Content::Thumb),
        "standardThumb" => libraries::content_path(core, &library, &id, Content::StandardThumb),
        "archive" => match query_value(query, "path") {
            Some(p) => libraries::entry_thumb_path(core, &library, &id, &p),
            None => return reply(w, "400 Bad Request", keep),
        },
        DATA => match query_value(query, "path") {
            Some(p) => appdata::content_path(core, &library, who.space(), &p).map(Some),
            None => return reply(w, "400 Bad Request", keep),
        },
        _ => return reply(w, "404 Not Found", keep),
    };
    linger(&library, hold);
    let Ok(Some(path)) = found else {
        return reply(w, "404 Not Found", keep);
    };
    let Ok(mut f) = patchouli_core::store::open(&path) else {
        return reply(w, "404 Not Found", keep);
    };
    let len = patchouli_core::store::metadata(&path).map_or(0, |m| m.len());
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (status, from, to) = match req.range.as_deref().and_then(|v| range_of(v, len)) {
        Some((a, b)) => ("206 Partial Content", a, b),
        None => ("200 OK", 0, len.saturating_sub(1)),
    };
    let size = if len == 0 { 0 } else { to - from + 1 };
    let cache = if libraries::is_secret(&library) {
        "no-store"
    } else if query_value(query, "v").is_some() {
        "private, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let mut extra = format!(
        "Content-Type: {}\r\nContent-Length: {size}\r\nAccept-Ranges: bytes\r\nCache-Control: {cache}\r\n",
        mime(&name)
    );
    if status.starts_with("206") {
        extra.push_str(&format!("Content-Range: bytes {from}-{to}/{len}\r\n"));
    }
    head(w, status, keep, &extra)?;
    if req.method == "HEAD" || size == 0 {
        return Ok(());
    }
    f.seek(SeekFrom::Start(from))?;
    if io::copy(&mut f.take(size), w)? != size {
        // 送ると言った長さに足りないと次の答えと混ざるので、接続を閉じる
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "読んでいるあいだにファイルが短くなりました",
        ));
    }
    Ok(())
}

/// 問い合わせの key の値。
fn query_value(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
        if k == key { decode(v) } else { None }
    })
}

/// URL の %XX を戻す。
fn decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            out.push(u8::from_str_radix(s.get(i + 1..i + 3)?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn mime(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "heic" => "image/heic",
        "tif" | "tiff" => "image/tiff",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "md" | "txt" => "text/plain; charset=utf-8",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// Range の「bytes=a-b」。
fn range_of(v: &str, len: u64) -> Option<(u64, u64)> {
    let (a, b) = v.trim().strip_prefix("bytes=")?.split_once('-')?;
    let (from, to) = match (a.trim(), b.trim()) {
        ("", n) => {
            let n: u64 = n.parse().ok()?;
            (len.saturating_sub(n), len.checked_sub(1)?)
        }
        (a, "") => (a.parse().ok()?, len.checked_sub(1)?),
        (a, b) => (
            a.parse().ok()?,
            b.parse::<u64>().ok()?.min(len.checked_sub(1)?),
        ),
    };
    (from <= to).then_some((from, to))
}
