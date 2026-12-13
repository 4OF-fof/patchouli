//! 素材とサムネイルの読み場所。ふつうのライブラリはパスを返し、アプリが直接読む。
//! 秘匿ライブラリはディスクに平文で置かないので、コアが復号して 127.0.0.1 の HTTP で渡す。
//! URL には接続ごとの合言葉を入れ、その接続が切れたら使えなくする。

use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::OnceLock;

use patchouli_core::Core;
use patchouli_core::library::api as libraries;
use patchouli_proto::{RpcError, code};
use serde_json::{Value, json};

use crate::grants;
use crate::hub::{Conn, Hub};

static PORT: OnceLock<u16> = OnceLock::new();
static CORE: OnceLock<Core> = OnceLock::new();

pub fn start(core: &Core, hub: &Hub) {
    let _ = CORE.set(core.clone());
    let listener = match TcpListener::bind(("127.0.0.1", 0)) {
        Ok(l) => l,
        Err(e) => {
            log::warn!("秘匿ライブラリの中身を渡す口を作れない: {e}");
            return;
        }
    };
    if let Ok(a) = listener.local_addr() {
        let _ = PORT.set(a.port());
    }
    let hub = hub.clone();
    let _ = std::thread::Builder::new()
        .name("secret-http".into())
        .spawn(move || {
            for s in listener.incoming().flatten() {
                let hub = hub.clone();
                let _ = std::thread::Builder::new()
                    .name("secret-http-conn".into())
                    .spawn(move || {
                        if let Err(e) = serve(&hub, s) {
                            log::debug!("秘匿ライブラリの中身を渡せない: {e}");
                        }
                    });
            }
        });
}

/// items.path の答え。
pub fn paths(core: &Core, conn: &Conn, library: &str, p: &Value) -> Result<Value, RpcError> {
    let ids: Vec<String> = p
        .get("ids")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let secret = libraries::is_secret(library);
    let fail = |e: String| RpcError::new(code::FAILED, e);
    let mut out = Vec::new();
    for id in ids {
        let (file, thumb) = libraries::asset_paths(core, library, &id).map_err(fail)?;
        if secret {
            let port = PORT
                .get()
                .ok_or_else(|| fail("秘匿ライブラリの中身を渡す口がありません".into()))?;
            let base = format!("http://127.0.0.1:{port}/{}/{library}/{id}", conn.token);
            out.push(json!({
                "id": id,
                "url": format!("{base}/file"),
                "thumbUrl": thumb.map(|_| format!("{base}/thumb")),
            }));
        } else {
            out.push(json!({ "id": id, "file": file, "thumb": thumb }));
        }
    }
    Ok(json!(out))
}

fn mime(name: &str) -> &'static str {
    let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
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

fn reply(s: &mut TcpStream, status: &str) -> std::io::Result<()> {
    write!(
        s,
        "HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    )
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

fn serve(hub: &Hub, mut s: TcpStream) -> std::io::Result<()> {
    let mut r = BufReader::new(s.try_clone()?);
    let mut first = String::new();
    r.read_line(&mut first)?;
    let mut range = None;
    loop {
        let mut h = String::new();
        if r.read_line(&mut h)? == 0 || h.trim().is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':')
            && k.trim().eq_ignore_ascii_case("range")
        {
            range = Some(v.trim().to_owned());
        }
    }
    let mut parts = first.split_whitespace();
    let (Some(method), Some(target)) = (parts.next(), parts.next()) else {
        return reply(&mut s, "400 Bad Request");
    };
    if method != "GET" && method != "HEAD" {
        return reply(&mut s, "405 Method Not Allowed");
    }
    let seg: Vec<&str> = target.trim_start_matches('/').split('/').collect();
    let [token, library, id, kind] = seg[..] else {
        return reply(&mut s, "404 Not Found");
    };
    let Some(conn) = hub.by_token(token) else {
        return reply(&mut s, "403 Forbidden");
    };
    let allowed = conn
        .who()
        .is_some_and(|w| w.window() || grants::sees(&w.key, library));
    let Some(core) = CORE.get().filter(|_| allowed) else {
        return reply(&mut s, "403 Forbidden");
    };
    let Ok((file, thumb)) = libraries::asset_paths(core, library, id) else {
        return reply(&mut s, "404 Not Found");
    };
    let path = match kind {
        "file" => file,
        "thumb" => match thumb {
            Some(t) => t,
            None => return reply(&mut s, "404 Not Found"),
        },
        _ => return reply(&mut s, "404 Not Found"),
    };
    let Ok(mut f) = patchouli_core::store::open(&path) else {
        return reply(&mut s, "404 Not Found");
    };
    let len = patchouli_core::store::metadata(&path).map_or(0, |m| m.len());
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (status, from, to) = match range.as_deref().and_then(|v| range_of(v, len)) {
        Some((a, b)) => ("206 Partial Content", a, b),
        None => ("200 OK", 0, len.saturating_sub(1)),
    };
    let size = if len == 0 { 0 } else { to - from + 1 };
    let mut head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {}\r\nContent-Length: {size}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n",
        mime(&name)
    );
    if status.starts_with("206") {
        head.push_str(&format!("Content-Range: bytes {from}-{to}/{len}\r\n"));
    }
    head.push_str("\r\n");
    s.write_all(head.as_bytes())?;
    if method == "HEAD" || size == 0 {
        return Ok(());
    }
    f.seek(SeekFrom::Start(from))?;
    std::io::copy(&mut f.take(size), &mut s)?;
    Ok(())
}
