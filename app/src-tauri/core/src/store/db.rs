//! SQLite のファイル。秘匿ライブラリの中のものは、メモリに読み込んで使い、暗号化して書き戻す。
//!
//! 同じファイルを開いた接続どうしが同じ中身を見るよう、メモリの中のデータベースは名前を付けて共有する（memdb）。
//! 持ち主の接続を 1 つ残しておき、変わっていれば一定の間隔と閉じるときに書き戻す。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use rusqlite::backup::Backup;
use rusqlite::{Connection, MAIN_DB};
use sha2::{Digest, Sha256};

use super::vault;

const SAVE_EVERY: Duration = Duration::from_secs(10);

struct Held {
    path: PathBuf,
    keeper: Connection,
    version: i64,
}

static HELD: Mutex<Vec<Held>> = Mutex::new(Vec::new());

fn held() -> std::sync::MutexGuard<'static, Vec<Held>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

fn shared_name(path: &Path) -> String {
    let h = Sha256::digest(path.to_string_lossy().as_bytes());
    let hex: String = h.iter().take(16).map(|b| format!("{b:02x}")).collect();
    format!("file:/patchouli-{hex}?vfs=memdb")
}

fn io_err(e: std::io::Error) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_IOERR),
        Some(e.to_string()),
    )
}

fn data_version(c: &Connection) -> rusqlite::Result<i64> {
    c.query_row("PRAGMA data_version", [], |r| r.get(0))
}

fn load(path: &Path, keeper: &mut Connection) -> rusqlite::Result<()> {
    let Some(v) = vault::find(path) else {
        return Ok(());
    };
    let physical = v.physical(path).map_err(io_err)?;
    if !physical.is_file() {
        return Ok(());
    }
    let len = vault::plain_len(&physical).map_err(io_err)?;
    let mut tmp = Connection::open_in_memory()?;
    tmp.deserialize_read_exact(
        MAIN_DB,
        v.open(&physical).map_err(io_err)?,
        len as usize,
        false,
    )?;
    Backup::new(&tmp, keeper)?.run_to_completion(1024, Duration::ZERO, None)
}

/// SQLite のファイルを開く。秘匿ライブラリの中なら、メモリに読み込んだものを開く。
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    if vault::check(path).map_err(io_err)?.is_none() {
        return Connection::open(path);
    }
    let name = shared_name(path);
    let mut g = held();
    if !g.iter().any(|h| h.path == path) {
        let mut keeper = Connection::open(&name)?;
        keeper.busy_timeout(Duration::from_secs(5))?;
        load(path, &mut keeper)?;
        let version = data_version(&keeper)?;
        g.push(Held {
            path: path.to_owned(),
            keeper,
            version,
        });
        start_saving();
    }
    drop(g);
    Connection::open(&name)
}

fn save(h: &mut Held) -> Result<(), String> {
    let version = data_version(&h.keeper).map_err(|e| e.to_string())?;
    if version == h.version {
        return Ok(());
    }
    let v = vault::find(&h.path).ok_or("秘匿ライブラリが閉じられています")?;
    let c = &mut h.keeper;
    // 書き出すあいだ、ほかの接続に書き換えられないよう読み込みの鍵を持つ
    c.execute_batch("BEGIN; SELECT count(*) FROM sqlite_schema;")
        .map_err(|e| e.to_string())?;
    let written = c
        .serialize(MAIN_DB)
        .map_err(|e| e.to_string())
        .and_then(|data| {
            v.physical_for_write(&h.path)
                .and_then(|p| v.write(&p, &data[..]))
                .map_err(|e| format!("{}: {e}", h.path.display()))
        });
    let _ = c.execute_batch("COMMIT");
    written?;
    h.version = version;
    Ok(())
}

fn start_saving() {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    std::thread::spawn(|| {
        loop {
            std::thread::sleep(SAVE_EVERY);
            for h in held().iter_mut() {
                if let Err(e) = save(h) {
                    log::warn!("{}: 書き戻せない: {e}", h.path.display());
                }
            }
        }
    });
}

/// root の下で開いたものを書き戻して閉じる。ライブラリを閉じるときと、アプリを閉じるとき。
pub fn close(root: &Path) {
    let mut g = held();
    for h in g.iter_mut().filter(|h| h.path.starts_with(root)) {
        if let Err(e) = save(h) {
            log::warn!("{}: 書き戻せない: {e}", h.path.display());
        }
    }
    g.retain(|h| !h.path.starts_with(root));
}

/// 開いたものをすべて書き戻す。
pub fn close_all() {
    let mut g = held();
    for h in g.iter_mut() {
        if let Err(e) = save(h) {
            log::warn!("{}: 書き戻せない: {e}", h.path.display());
        }
    }
    g.clear();
}

/// ファイルを消したとき。書き戻さずに手放す。
pub fn forget(path: &Path) {
    held().retain(|h| h.path != path);
}

pub fn forget_under(path: &Path) {
    held().retain(|h| !h.path.starts_with(path));
}
