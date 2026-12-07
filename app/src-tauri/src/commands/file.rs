//! 秘匿ライブラリのファイルを画面に渡すプロトコル。ファイルは暗号化して置いてあるので、asset プロトコルの代わりに復号して返す。

use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use patchouli_core::{Core, store};
use tauri::http::{Method, Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager};

use super::plugin::not_found;

pub const SCHEME: &str = "patchouli-file";

/// 1 回の Range の応答で返す上限。
const MAX_LEN: u64 = 1024 * 1024;

pub fn library_file(app: &AppHandle, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = patchouli_core::library::api::sealed_file(&app.state::<Core>(), req.uri().path());
    let Some(path) = path else {
        return not_found();
    };
    serve(&path, req).unwrap_or_else(|e| {
        log::warn!("{}: 画面に渡せない: {e}", path.display());
        let mut r = Response::new(Vec::new());
        *r.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
        r
    })
}

fn serve(path: &Path, req: &Request<Vec<u8>>) -> Result<Response<Vec<u8>>, String> {
    let len = store::metadata(path).map_err(|e| e.to_string())?.len();
    let res = Response::builder()
        .header(
            header::CONTENT_TYPE,
            patchouli_core::plugin::files::mime_of(path),
        )
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCEPT_RANGES, "bytes")
        // 復号した中身を WebView のディスクのキャッシュに残さない
        .header(header::CACHE_CONTROL, "no-store");
    let asked = req
        .headers()
        .get(header::RANGE)
        .and_then(|h| h.to_str().ok());
    let Some(asked) = asked else {
        let body = if req.method() == Method::HEAD {
            Vec::new()
        } else {
            store::read(path).map_err(|e| e.to_string())?
        };
        return res
            .header(header::CONTENT_LENGTH, len)
            .body(body)
            .map_err(|e| e.to_string());
    };
    let Some((start, end)) = range(asked, len) else {
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{len}"))
            .body(Vec::new())
            .map_err(|e| e.to_string());
    };
    let end = end.min(start + MAX_LEN - 1);
    let mut size = end + 1 - start;
    let mut body = Vec::new();
    if req.method() != Method::HEAD {
        body.reserve_exact(size as usize);
        let mut file = store::open(path).map_err(|e| e.to_string())?;
        file.seek(SeekFrom::Start(start))
            .and_then(|_| file.take(size).read_to_end(&mut body))
            .map_err(|e| e.to_string())?;
        size = body.len() as u64;
    }
    res.status(StatusCode::PARTIAL_CONTENT)
        .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "content-range")
        .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"))
        .header(header::CONTENT_LENGTH, size)
        .body(body)
        .map_err(|e| e.to_string())
}

/// Range の見出しの最初の範囲。両端を含む。いくつも頼まれても、最初の範囲だけを返す。
fn range(asked: &str, len: u64) -> Option<(u64, u64)> {
    let first = asked.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (from, to) = first.split_once('-')?;
    let last = len.checked_sub(1)?;
    let (start, end) = if from.is_empty() {
        let n: u64 = to.parse().ok()?;
        (len - n.min(len), last)
    } else {
        let start: u64 = from.parse().ok()?;
        let end = if to.is_empty() {
            last
        } else {
            to.parse::<u64>().ok()?.min(last)
        };
        (start, end)
    };
    (start <= end).then_some((start, end))
}
