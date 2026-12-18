//! 分けて送られてくるファイル。接続ごとに持ち、作業用のフォルダに書く。
//! 取り込んだとき・接続が切れたとき・しばらく続きが来ないときに捨てる。

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use crate::fetch::{self, Fail, Reason};

/// 1 回に受け取る大きさの上限（デコードしたあと）。
pub const CHUNK: usize = 8 << 20;
/// 続きが来ないまま、これだけたったら捨てる。
const IDLE: Duration = Duration::from_secs(600);
/// 捨てるものを探す間。
const SWEEP: Duration = Duration::from_secs(60);

struct Upload {
    conn: u64,
    path: PathBuf,
    size: u64,
    touched: Instant,
}

static UPLOADS: Mutex<BTreeMap<String, Upload>> = Mutex::new(BTreeMap::new());
/// 捨てるものを探すスレッドが動いている。UPLOADS のロックの中で読み書きする
static SWEEPING: AtomicBool = AtomicBool::new(false);

fn uploads() -> MutexGuard<'static, BTreeMap<String, Upload>> {
    UPLOADS.lock().unwrap_or_else(PoisonError::into_inner)
}

fn dir() -> PathBuf {
    crate::store::work_dir("uploads")
}

fn missing(id: &str) -> Fail {
    format!("アップロード「{id}」が見つかりません").into()
}

fn keep(map: &mut BTreeMap<String, Upload>, id: String, u: Upload) {
    map.insert(id, u);
    if !SWEEPING.swap(true, Ordering::Relaxed) {
        std::thread::spawn(|| {
            loop {
                std::thread::sleep(SWEEP);
                let mut map = uploads();
                let stale: Vec<String> = map
                    .iter()
                    .filter(|(_, u)| u.touched.elapsed() > IDLE)
                    .map(|(id, _)| id.clone())
                    .collect();
                for id in stale {
                    if let Some(u) = map.remove(&id) {
                        let _ = fs::remove_file(&u.path);
                    }
                }
                if map.is_empty() {
                    SWEEPING.store(false, Ordering::Relaxed);
                    return;
                }
            }
        });
    }
}

/// conn のアップロードを始め、その ID を返す。
pub fn begin(conn: u64) -> Result<String, Fail> {
    let (id, ()) = fill(conn, |path| {
        fs::File::create(path)
            .map(drop)
            .map_err(|e| format!("{}: {e}", path.display()).into())
    })?;
    Ok(id)
}

/// f が書いたファイルで conn のアップロードを始め、その ID と f の結果を返す。f が失敗したら何も残さない。
/// 書いているあいだは一覧に入れないので、書き足しも片付けもされない。
pub fn fill<T>(conn: u64, f: impl FnOnce(&Path) -> Result<T, Fail>) -> Result<(String, T), Fail> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let dir = dir();
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = dir.join(&id);
    let written = f(&path).and_then(|out| {
        let size = fs::metadata(&path)
            .map_err(|e| format!("{}: {e}", path.display()))?
            .len();
        Ok((out, size))
    });
    let (out, size) = match written {
        Ok(w) => w,
        Err(e) => {
            let _ = fs::remove_file(&path);
            return Err(e);
        }
    };
    let u = Upload {
        conn,
        path,
        size,
        touched: Instant::now(),
    };
    keep(&mut uploads(), id.clone(), u);
    Ok((id, out))
}

/// offset（今の大きさ）に data を書き足し、書き足したあとの大きさを返す。
pub fn append(conn: u64, id: &str, offset: u64, data: &[u8]) -> Result<u64, Fail> {
    if data.len() > CHUNK {
        return Err(Fail::new(
            Reason::TooLarge,
            format!("1 回に送れるのは {} MB までです", CHUNK >> 20),
        ));
    }
    let mut map = uploads();
    let u = map
        .get_mut(id)
        .filter(|u| u.conn == conn)
        .ok_or_else(|| missing(id))?;
    if offset != u.size {
        return Err(format!("offset が今の大きさ（{}）と違います", u.size).into());
    }
    if u.size + data.len() as u64 > fetch::LIMIT {
        return Err(Fail::new(
            Reason::TooLarge,
            format!(
                "大きすぎるため取り込めません（上限：{} GB）",
                fetch::LIMIT >> 30
            ),
        ));
    }
    OpenOptions::new()
        .append(true)
        .open(&u.path)
        .and_then(|mut f| f.write_all(data))
        .map_err(|e| format!("{}: {e}", u.path.display()))?;
    u.size += data.len() as u64;
    u.touched = Instant::now();
    Ok(u.size)
}

pub fn cancel(conn: u64, id: &str) {
    let mut map = uploads();
    if map.get(id).is_some_and(|u| u.conn == conn)
        && let Some(u) = map.remove(id)
    {
        let _ = fs::remove_file(&u.path);
    }
}

/// 接続が切れたので、その接続のアップロードをすべて捨てる。
pub fn forget(conn: u64) {
    let mut map = uploads();
    let gone: Vec<String> = map
        .iter()
        .filter(|(_, u)| u.conn == conn)
        .map(|(id, _)| id.clone())
        .collect();
    for id in gone {
        if let Some(u) = map.remove(&id) {
            let _ = fs::remove_file(&u.path);
        }
    }
}

/// 取り込むために預かったアップロード。used で捨て、そうでなければ手放すときに戻す。
pub struct Taken {
    id: String,
    upload: Option<Upload>,
    used: bool,
}

impl Taken {
    pub fn path(&self) -> &std::path::Path {
        self.upload
            .as_ref()
            .map_or(std::path::Path::new(""), |u| &u.path)
    }

    pub fn used(&mut self) {
        self.used = true;
    }
}

impl Drop for Taken {
    fn drop(&mut self) {
        let Some(mut u) = self.upload.take() else {
            return;
        };
        if self.used {
            let _ = fs::remove_file(&u.path);
        } else {
            u.touched = Instant::now();
            keep(&mut uploads(), std::mem::take(&mut self.id), u);
        }
    }
}

/// conn のアップロードを取り込むために預かる。預かっているあいだは書き足せない。
pub fn take(conn: u64, id: &str) -> Result<Taken, Fail> {
    let mut map = uploads();
    if !map.get(id).is_some_and(|u| u.conn == conn) {
        return Err(missing(id));
    }
    Ok(Taken {
        id: id.to_owned(),
        upload: map.remove(id),
        used: false,
    })
}
