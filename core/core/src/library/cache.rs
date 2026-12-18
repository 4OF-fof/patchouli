use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::library::folder::{self, StoredFolder};
use crate::library::trash::Trashed;
use crate::library::{StoredItem, meta_path, mtime_of};
use crate::news;
use crate::plugin::Reads;
use crate::store;
use crate::thumb::Info;

/// 中身の形を変えたら上げる。違う版の写しは捨てて作り直す。
const VERSION: i32 = 23;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Sig {
    file: f64,
    meta: f64,
}

impl Sig {
    /// 1 つの素材の形のフォルダは、中のものの最新の更新日時を使う。
    pub fn of(path: &Path) -> Sig {
        Sig {
            file: match store::metadata(path) {
                Ok(m) if m.is_dir() => folder::millis(folder::stamp(path).0),
                Ok(m) => m.modified().map_or(0.0, folder::millis),
                Err(_) => 0.0,
            },
            meta: mtime_of(&meta_path(path)),
        }
    }

    /// フォルダを読んだときに取れた更新日時から作る。of と同じ値になる
    pub fn from_times(file: f64, meta: f64) -> Sig {
        Sig { file, meta }
    }

    /// ファイルの更新日時。
    pub fn file(&self) -> f64 {
        self.file
    }
}

/// プラグインの details か inspect の結果 1 つ。kind は details か inspect。
/// sig はファイルとプラグインの版の印、cond は applies を呼んだときの印（details は sig と同じ）。
/// json は Detailed・Inspected か null で、applies が false のときとまだ作っていないときは None。
/// filters は json の行のうち絞り込みに使うものの、段の名前と値。
pub struct Saved {
    pub plugin: String,
    pub kind: String,
    pub sig: String,
    pub cond: String,
    pub applies: bool,
    pub json: Option<String>,
    pub text: Option<String>,
    pub filters: Vec<(String, String)>,
}

/// 素材の絞り込みの値 1 つ。label は段の名前。
#[derive(Debug, Clone, Serialize)]
pub struct ItemFilter {
    pub plugin: String,
    pub label: String,
    pub value: String,
}

fn filters_json(f: &[(String, String)]) -> Result<Option<String>, String> {
    if f.is_empty() {
        return Ok(None);
    }
    serde_json::to_string(f)
        .map(Some)
        .map_err(|e| e.to_string())
}

fn filters_of(json: Option<String>) -> Vec<(String, String)> {
    json.and_then(|j| serde_json::from_str(&j).ok())
        .unwrap_or_default()
}

/// 残した結果の印。made は json があるか。
pub struct Mark {
    pub plugin: String,
    pub kind: String,
    pub sig: String,
    pub cond: String,
    pub applies: bool,
    pub made: bool,
}

/// 残した結果の絞り込みの値。applies が false のものと、結果のないものは None。
fn filters_at(
    c: &Connection,
    id: &str,
    plugin: &str,
    kind: &str,
) -> Result<Option<String>, String> {
    c.query_row(
        "SELECT CASE WHEN applies THEN filters END FROM results WHERE id = ?1 AND plugin = ?2 AND kind = ?3",
        params![id, plugin, kind],
        |r| r.get::<_, Option<String>>(0),
    )
    .optional()
    .map(Option::flatten)
    .map_err(|e| e.to_string())
}

#[derive(Debug, Clone)]
pub struct Row {
    pub item: StoredItem,
    pub saved: bool,
    pub sig: Sig,
}

impl Row {
    pub fn same_item(&self, other: &Row) -> bool {
        self.item == other.item
    }
}

pub struct Snapshot {
    pub rows: Arc<Rows>,
    pub folders: Vec<StoredFolder>,
    pub tag_covers: Map<String, Value>,
}

/// 写しの項目の行を読んだ時点の番号とともに持つ。file の順に並ぶ。書き換えのたびに作り直さず、変わった行だけを入れ替える。
#[derive(Default)]
pub struct Rows {
    generation: u64,
    list: Vec<Arc<Row>>,
}

impl Rows {
    /// 読んだ時点の書き換えの番号。同じなら中身も同じ。
    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn iter(&self) -> impl Iterator<Item = &Row> {
        self.list.iter().map(|r| &**r)
    }

    pub fn items(&self) -> impl Iterator<Item = &StoredItem> {
        self.iter().map(|r| &r.item)
    }

    /// 行の並び。変わっていない行は、前に読んだ Rows と同じ Arc を持つ。
    pub fn shared(&self) -> &[Arc<Row>] {
        &self.list
    }

    pub fn len(&self) -> usize {
        self.list.len()
    }

    pub fn is_empty(&self) -> bool {
        self.list.is_empty()
    }
}

pub struct Cache(
    Mutex<Connection>,
    Mutex<Changed>,
    PathBuf,
    Mutex<Option<Arc<Rows>>>,
);

/// 項目を書き換えるたびに上げる番号。開き直した写しどうしでも重ならないよう、全体で 1 つ。
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn next_generation() -> u64 {
    GENERATION.fetch_add(1, Ordering::Relaxed) + 1
}

/// since より後に、どの項目がいつ変わったか。
struct Changed {
    since: u64,
    current: u64,
    ids: HashMap<String, u64>,
}

impl Changed {
    fn fresh() -> Changed {
        let now = next_generation();
        Changed {
            since: now,
            current: now,
            ids: HashMap::new(),
        }
    }

    fn record(&mut self, ids: impl IntoIterator<Item = String>) {
        let at = next_generation();
        self.current = at;
        for id in ids {
            self.ids.insert(id, at);
        }
    }
}

fn warn(what: &str, e: impl std::fmt::Display) {
    log::warn!("ライブラリの写しを{what}: {e}");
}

pub fn path_for(cache: &Path, root: &Path) -> PathBuf {
    cache.join("library").join(format!(
        "{:016x}.sqlite",
        crate::thumb::fnv(&[root.as_os_str().as_encoded_bytes()])
    ))
}

const KEEP: Duration = Duration::from_secs(180 * 24 * 60 * 60);

pub fn touch(path: &Path) {
    if store::exists(path)
        && let Err(e) = store::set_modified(path, SystemTime::now())
    {
        warn("開いた日を書けない", e);
    }
}

pub fn sweep(cache: &Path, root: &Path) {
    let current = path_for(cache, root);
    let Some(current) = current.file_stem().and_then(|s| s.to_str()) else {
        return;
    };
    let library = cache.join("library");
    let old = |p: &Path| {
        std::fs::metadata(p)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|d| d > KEEP)
    };
    let others = |dir: &Path| -> Vec<(String, PathBuf)> {
        let Ok(rd) = std::fs::read_dir(dir) else {
            return Vec::new();
        };
        rd.filter_map(Result::ok)
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                // 「<16 桁>」で始まるものだけ（写しは -wal などが付くこともある）
                let key = name.get(..16)?;
                (key.bytes().all(|b| b.is_ascii_hexdigit()) && key != current)
                    .then(|| (key.to_owned(), e.path()))
            })
            .collect()
    };
    // 写しを消すと目印がなくなるので、サムネイルから消す
    for (key, dir) in others(&cache.join("thumbs")) {
        let opened = library.join(format!("{key}.sqlite"));
        if old(if opened.exists() { &opened } else { &dir })
            && let Err(e) = std::fs::remove_dir_all(&dir)
        {
            log::warn!("使わなくなったサムネイルを消せない: {}: {e}", dir.display());
        }
    }
    for (key, dir) in others(&cache.join("archives")) {
        let opened = library.join(format!("{key}.sqlite"));
        if old(if opened.exists() { &opened } else { &dir })
            && let Err(e) = std::fs::remove_dir_all(&dir)
        {
            log::warn!(
                "使わなくなったアーカイブの置き場を消せない: {}: {e}",
                dir.display()
            );
        }
    }
    for (key, file) in others(&library) {
        if (old(&library.join(format!("{key}.sqlite"))) || old(&file))
            && let Err(e) = std::fs::remove_file(&file)
        {
            warn("消せない", e);
        }
    }
}

fn connect(path: &Path) -> rusqlite::Result<Connection> {
    let c = store::db::open(path)?;
    c.busy_timeout(std::time::Duration::from_secs(5))?;
    c.pragma_update(None, "journal_mode", "WAL")?;
    // 1 件ずつ書くたびにディスクへの書き込みを待たない。電源が落ちて最後の分が消えても、次に開いたときに読み直せる
    c.pragma_update(None, "synchronous", "NORMAL")?;
    let v: i32 = c.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if v != VERSION {
        c.execute_batch(
            "DROP TABLE IF EXISTS items; DROP TABLE IF EXISTS projects; DROP TABLE IF EXISTS folders; DROP TABLE IF EXISTS groups; DROP TABLE IF EXISTS state;
            DROP TABLE IF EXISTS tag_covers; DROP TABLE IF EXISTS thumb_reads; DROP TABLE IF EXISTS thumb_info;
            DROP TABLE IF EXISTS inspections; DROP TABLE IF EXISTS results; DROP TABLE IF EXISTS trashed;",
        )?;
        c.pragma_update(None, "user_version", VERSION)?;
    }
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS items (
            path TEXT PRIMARY KEY,
            id TEXT NOT NULL,
            note INTEGER NOT NULL,
            file_mtime REAL NOT NULL,
            meta_mtime REAL NOT NULL,
            saved INTEGER NOT NULL,
            item TEXT NOT NULL,
            body TEXT
        );
        CREATE INDEX IF NOT EXISTS items_id ON items(id);
        CREATE INDEX IF NOT EXISTS items_note ON items(note) WHERE note = 1;
        CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, dir TEXT NOT NULL, folder TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS folders_dir ON folders(dir);
        CREATE TABLE IF NOT EXISTS tag_covers (id INTEGER PRIMARY KEY CHECK (id = 0), covers TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS trashed (id INTEGER PRIMARY KEY CHECK (id = 0), list TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS thumb_reads (id TEXT PRIMARY KEY, reads TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS thumb_info (id TEXT PRIMARY KEY, info TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS results (
            id TEXT NOT NULL,
            plugin TEXT NOT NULL,
            kind TEXT NOT NULL,
            sig TEXT NOT NULL,
            cond TEXT NOT NULL,
            applies INTEGER NOT NULL,
            json TEXT,
            text TEXT,
            filters TEXT,
            PRIMARY KEY (id, plugin, kind)
        );",
    )?;
    Ok(c)
}

/// サムネイルの値を残す ID。ライブラリの項目と削除済みのもの。
const SHOWN: &str = "SELECT id FROM items UNION SELECT json_extract(j.value, '$.id') FROM trashed, json_each(trashed.list) AS j";

fn put_trashed(c: &Connection, list: &[Trashed]) -> Result<(), String> {
    let json = serde_json::to_string(list).map_err(|e| e.to_string())?;
    c.execute(
        "INSERT OR REPLACE INTO trashed (id, list) VALUES (0, ?1)",
        [json],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn forget_thumb(c: &Connection, id: &str) -> Result<(), String> {
    for sql in [
        "DELETE FROM thumb_reads WHERE id = ?1",
        "DELETE FROM thumb_info WHERE id = ?1",
    ] {
        c.execute(sql, [id]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn put_rows(c: &Connection, rows: &[Row]) -> Result<(), String> {
    let mut st = c
        .prepare_cached(
            "INSERT OR REPLACE INTO items (path, id, note, file_mtime, meta_mtime, saved, item, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        )
        .map_err(|e| e.to_string())?;
    for r in rows {
        let item = serde_json::to_string(&r.item).map_err(|e| e.to_string())?;
        st.execute(params![
            r.item.file.to_string_lossy(),
            r.item.id,
            r.item.note,
            r.sig.file,
            r.sig.meta,
            r.saved,
            item,
            r.item.body
        ])
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn read_rows<P: rusqlite::Params>(
    c: &Connection,
    filter: &str,
    params: P,
    out: &mut HashMap<PathBuf, Row>,
) -> Result<(), String> {
    let mut st = c
        .prepare(&format!(
            "SELECT file_mtime, meta_mtime, saved, item, body FROM items {filter}"
        ))
        .map_err(|e| e.to_string())?;
    let it = st
        .query_map(params, |r| {
            Ok((
                Sig {
                    file: r.get(0)?,
                    meta: r.get(1)?,
                },
                r.get::<_, bool>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let raw = it
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let parsed = crate::pool::map_large(&raw, |(_, _, item, _)| {
        serde_json::from_str::<StoredItem>(item)
    });
    for ((sig, saved, _, body), item) in raw.into_iter().zip(parsed) {
        match item {
            Ok(mut item) => {
                item.body = body;
                out.insert(item.file.clone(), Row { item, saved, sig });
            }
            Err(e) => warn("一部読めない", e),
        }
    }
    Ok(())
}

fn row_in(c: &Connection, path: &Path) -> Result<Option<Row>, String> {
    let mut out = HashMap::new();
    read_rows(c, "WHERE path = ?1", [path.to_string_lossy()], &mut out)?;
    Ok(out.into_values().next())
}

fn put_folders(c: &Connection, folders: &[StoredFolder]) -> Result<(), String> {
    let mut st = c
        .prepare_cached("INSERT OR REPLACE INTO folders (id, dir, folder) VALUES (?1, ?2, ?3)")
        .map_err(|e| e.to_string())?;
    for f in folders {
        let json = serde_json::to_string(f).map_err(|e| e.to_string())?;
        st.execute(params![f.id, f.dir.to_string_lossy(), json])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn put_tag_covers(c: &Connection, covers: &Map<String, Value>) -> Result<(), String> {
    let json = serde_json::to_string(covers).map_err(|e| e.to_string())?;
    c.execute(
        "INSERT OR REPLACE INTO tag_covers (id, covers) VALUES (0, ?1)",
        [json],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

impl Cache {
    /// 開けなければ作り直し、それでも開けなければメモリの中に置く（次に開くときは残らない）。
    pub fn open(path: &Path, root: &Path) -> Cache {
        if let Some(dir) = path.parent()
            && let Err(e) = store::create_dir_all(dir)
        {
            warn("置くフォルダを作れない", e);
        }
        let c = connect(path)
            .or_else(|e| {
                warn("開けない", e);
                let _ = store::remove_file(path);
                connect(path)
            })
            .unwrap_or_else(|e| {
                warn("作れない", e);
                Connection::open_in_memory().expect("メモリの中に SQLite を開けない")
            });
        Cache(
            Mutex::new(c),
            Mutex::new(Changed::fresh()),
            root.to_owned(),
            Mutex::new(None),
        )
    }

    pub fn library_root(&self) -> &Path {
        &self.2
    }

    fn with<T>(
        &self,
        what: &str,
        f: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut g = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        f(&mut g).map_err(|e| format!("ライブラリの写しを{what}: {e}"))
    }

    pub fn load(&self) -> Result<Option<Snapshot>, String> {
        let Some(tag_covers) = self.stored_covers()? else {
            return Ok(None);
        };
        Ok(Some(Snapshot {
            rows: self.current_rows()?,
            folders: self.folders()?,
            tag_covers,
        }))
    }

    /// すべての項目の行。前に読んだときから変わった行だけを読み直す。
    pub fn current_rows(&self) -> Result<Arc<Rows>, String> {
        let mut memo = self.3.lock().unwrap_or_else(PoisonError::into_inner);
        let (now, changed) = match memo.as_ref() {
            Some(r) => self.changed_since(r.generation),
            None => (self.generation(), None),
        };
        let list = match (memo.as_ref(), changed) {
            (Some(r), Some(ids)) if ids.is_empty() => return Ok(Arc::clone(r)),
            (Some(r), Some(ids)) => {
                let changed: HashSet<&str> = ids.iter().map(String::as_str).collect();
                let kept: Vec<Arc<Row>> = r
                    .list
                    .iter()
                    .filter(|row| !changed.contains(row.item.id.as_str()))
                    .cloned()
                    .collect();
                let mut fresh = self.rows_by_id(&ids)?;
                fresh.sort_by(|a, b| a.item.file.cmp(&b.item.file));
                // 残した行は file の順のままなので、読み直した行の場所だけを二分探索で探して差し込む
                let at: Vec<usize> = fresh
                    .iter()
                    .map(|row| kept.partition_point(|x| x.item.file <= row.item.file))
                    .collect();
                let mut list = Vec::with_capacity(kept.len() + fresh.len());
                let mut old = kept.into_iter();
                let mut taken = 0;
                for (row, at) in fresh.into_iter().zip(at) {
                    list.extend(old.by_ref().take(at - taken));
                    taken = at;
                    list.push(Arc::new(row));
                }
                list.extend(old);
                list
            }
            _ => {
                let mut list: Vec<Arc<Row>> = self.rows()?.into_values().map(Arc::new).collect();
                list.sort_by(|a, b| a.item.file.cmp(&b.item.file));
                list
            }
        };
        let rows = Arc::new(Rows {
            generation: now,
            list,
        });
        *memo = Some(Arc::clone(&rows));
        Ok(rows)
    }

    /// 項目の数。
    pub fn count(&self) -> Result<usize, String> {
        self.with("読めない", |c| {
            c.query_row("SELECT count(*) FROM items", [], |r| r.get::<_, i64>(0))
                .map(|n| n as usize)
                .map_err(|e| e.to_string())
        })
    }

    pub fn rows(&self) -> Result<HashMap<PathBuf, Row>, String> {
        self.query_rows("", [])
    }

    /// ノートの行だけ。
    pub fn note_rows(&self) -> Result<HashMap<PathBuf, Row>, String> {
        self.query_rows("WHERE note = 1", [])
    }

    /// ids の行。ないものは含まない。
    pub fn rows_by_id(&self, ids: &[String]) -> Result<Vec<Row>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        self.with("読めない", |c| {
            let mut out = HashMap::new();
            for chunk in ids.chunks(500) {
                let marks = vec!["?"; chunk.len()].join(", ");
                read_rows(
                    c,
                    &format!("WHERE id IN ({marks})"),
                    rusqlite::params_from_iter(chunk),
                    &mut out,
                )?;
            }
            Ok(out.into_values().collect())
        })
    }

    pub fn row(&self, path: &Path) -> Result<Option<Row>, String> {
        self.with("読めない", |c| row_in(c, path))
    }

    fn query_rows<P: rusqlite::Params>(
        &self,
        filter: &str,
        params: P,
    ) -> Result<HashMap<PathBuf, Row>, String> {
        self.with("読めない", |c| {
            let mut out = HashMap::new();
            read_rows(c, filter, params, &mut out)?;
            Ok(out)
        })
    }

    /// フォルダの場所の順。
    pub fn folders(&self) -> Result<Vec<StoredFolder>, String> {
        self.folders_where("", [])
    }

    pub fn folder(&self, id: &str) -> Result<Option<StoredFolder>, String> {
        Ok(self.folders_where("WHERE id = ?1", [id])?.pop())
    }

    pub fn folder_at(&self, dir: &Path) -> Result<Option<StoredFolder>, String> {
        Ok(self
            .folders_where("WHERE dir = ?1", [dir.to_string_lossy()])?
            .pop())
    }

    /// dir の中（下のフォルダも含む）の項目のうち、最新の mtime。
    pub fn latest_under(&self, dir: &Path) -> Result<Option<f64>, String> {
        // dir に区切り文字を足したものから、区切り文字の次の文字を足したものの手前までが、dir の中のパス
        let dir = dir.to_string_lossy();
        let sep = std::path::MAIN_SEPARATOR;
        let from = format!("{dir}{sep}");
        let to = format!("{dir}{}", char::from(sep as u8 + 1));
        self.with("読めない", |c| {
            c.query_row(
                "SELECT MAX(json_extract(item, '$.mtime')) FROM items WHERE path >= ?1 AND path < ?2",
                [from, to],
                |r| r.get::<_, Option<f64>>(0),
            )
            .map_err(|e| e.to_string())
        })
    }

    fn folders_where<P: rusqlite::Params>(
        &self,
        filter: &str,
        p: P,
    ) -> Result<Vec<StoredFolder>, String> {
        self.with("読めない", |c| {
            let mut st = c
                .prepare(&format!("SELECT folder FROM folders {filter} ORDER BY dir"))
                .map_err(|e| e.to_string())?;
            let it = st
                .query_map(p, |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for f in it {
                let f = f.map_err(|e| e.to_string())?;
                out.push(serde_json::from_str(&f).map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn tag_covers(&self) -> Result<Map<String, Value>, String> {
        Ok(self.stored_covers()?.unwrap_or_default())
    }

    /// 写しに書いたタグの概要。突き合わせ終えた写しがなければ None。
    fn stored_covers(&self) -> Result<Option<Map<String, Value>>, String> {
        self.with("読めない", |c| {
            let s: Option<String> = c
                .query_row("SELECT covers FROM tag_covers WHERE id = 0", [], |r| {
                    r.get(0)
                })
                .optional()
                .map_err(|e| e.to_string())?;
            Ok(s.map(|s| serde_json::from_str(&s).unwrap_or_default()))
        })
    }

    pub fn replace(
        &self,
        rows: &[Row],
        folders: &[StoredFolder],
        tag_covers: &Map<String, Value>,
        trashed: &[Trashed],
    ) -> Result<(), String> {
        self.with("書けない", |c| {
            let tx = c.transaction().map_err(|e| e.to_string())?;
            tx.execute_batch("DELETE FROM items; DELETE FROM folders;")
                .map_err(|e| e.to_string())?;
            put_rows(&tx, rows)?;
            put_trashed(&tx, trashed)?;
            tx.execute_batch(&format!(
                "DELETE FROM thumb_reads WHERE id NOT IN ({SHOWN});
                DELETE FROM thumb_info WHERE id NOT IN ({SHOWN});
                DELETE FROM results WHERE id NOT IN (SELECT id FROM items);"
            ))
            .map_err(|e| e.to_string())?;
            put_folders(&tx, folders)?;
            put_tag_covers(&tx, tag_covers)?;
            tx.commit().map_err(|e| e.to_string())
        })?;
        *self.1.lock().unwrap_or_else(PoisonError::into_inner) = Changed::fresh();
        Ok(())
    }

    pub fn update(&self, rows: &[Row], gone: &[PathBuf]) -> Result<(), String> {
        self.put(rows, gone, true)
    }

    /// 削除済みにしたものを外す。完全に削除するまでサムネイルを出し、戻したときに作り直さずに済むよう、サムネイルの値は残す。
    pub fn trash(&self, gone: &[PathBuf]) -> Result<(), String> {
        self.put(&[], gone, false)
    }

    fn put(&self, rows: &[Row], gone: &[PathBuf], forget: bool) -> Result<(), String> {
        if rows.is_empty() && gone.is_empty() {
            return Ok(());
        }
        // 動かしたものは、新しい場所の行と前の場所の gone が同じ ID になる
        let kept: HashSet<&str> = rows.iter().map(|r| r.item.id.as_str()).collect();
        let gone_ids = self.with("書けない", |c| {
            let tx = c.transaction().map_err(|e| e.to_string())?;
            put_rows(&tx, rows)?;
            let mut ids = Vec::new();
            for p in gone {
                let id = tx
                    .query_row(
                        "SELECT id FROM items WHERE path = ?1",
                        [p.to_string_lossy()],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                tx.execute("DELETE FROM items WHERE path = ?1", [p.to_string_lossy()])
                    .map_err(|e| e.to_string())?;
                if let Some(id) = id.as_deref().filter(|id| !kept.contains(id)) {
                    if forget {
                        forget_thumb(&tx, id)?;
                    }
                    tx.execute("DELETE FROM results WHERE id = ?1", [id])
                        .map_err(|e| e.to_string())?;
                }
                ids.extend(id);
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(ids)
        })?;
        self.touch(rows.iter().map(|r| r.item.id.clone()).chain(gone_ids));
        Ok(())
    }

    /// id の素材の、プラグインの details と inspect の結果。
    pub fn results(&self, id: &str) -> Result<Vec<Saved>, String> {
        self.with("読めない", |c| {
            let mut st = c
                .prepare_cached(
                    "SELECT plugin, kind, sig, cond, applies, json, text, filters FROM results WHERE id = ?1",
                )
                .map_err(|e| e.to_string())?;
            let it = st
                .query_map([id], |r| {
                    Ok(Saved {
                        plugin: r.get(0)?,
                        kind: r.get(1)?,
                        sig: r.get(2)?,
                        cond: r.get(3)?,
                        applies: r.get(4)?,
                        json: r.get(5)?,
                        text: r.get(6)?,
                        filters: filters_of(r.get(7)?),
                    })
                })
                .map_err(|e| e.to_string())?;
            it.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())
        })
    }

    /// 素材の ID ごとの、details と inspect の結果の印。
    pub fn result_marks(&self) -> Result<HashMap<String, Vec<Mark>>, String> {
        self.with("読めない", |c| {
            let mut st = c
                .prepare(
                    "SELECT id, plugin, kind, sig, cond, applies, json IS NOT NULL FROM results",
                )
                .map_err(|e| e.to_string())?;
            let it = st
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        Mark {
                            plugin: r.get(1)?,
                            kind: r.get(2)?,
                            sig: r.get(3)?,
                            cond: r.get(4)?,
                            applies: r.get(5)?,
                            made: r.get(6)?,
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut out: HashMap<String, Vec<Mark>> = HashMap::new();
            for x in it {
                let (id, mark) = x.map_err(|e| e.to_string())?;
                out.entry(id).or_default().push(mark);
            }
            Ok(out)
        })
    }

    /// 指定した素材の ID ごとの、details と inspect の結果の印。
    pub fn result_marks_for(&self, ids: &[String]) -> Result<HashMap<String, Vec<Mark>>, String> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        self.with("読めない", |c| {
            let mut out: HashMap<String, Vec<Mark>> = HashMap::new();
            for chunk in ids.chunks(500) {
                let marks = vec!["?"; chunk.len()].join(", ");
                let mut st = c
                    .prepare(&format!(
                        "SELECT id, plugin, kind, sig, cond, applies, json IS NOT NULL FROM results WHERE id IN ({marks})"
                    ))
                    .map_err(|e| e.to_string())?;
                let it = st
                    .query_map(rusqlite::params_from_iter(chunk), |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            Mark {
                                plugin: r.get(1)?,
                                kind: r.get(2)?,
                                sig: r.get(3)?,
                                cond: r.get(4)?,
                                applies: r.get(5)?,
                                made: r.get(6)?,
                            },
                        ))
                    })
                    .map_err(|e| e.to_string())?;
                for x in it {
                    let (id, mark) = x.map_err(|e| e.to_string())?;
                    out.entry(id).or_default().push(mark);
                }
            }
            Ok(out)
        })
    }

    /// 検索に使う、details と inspect の文。素材の ID ごとに、プラグインの ID と文。ids を渡せば、その素材のものだけ。
    pub fn result_texts(
        &self,
        ids: Option<&[String]>,
    ) -> Result<HashMap<String, Vec<(String, String)>>, String> {
        const SQL: &str = "SELECT id, plugin, text FROM results WHERE text IS NOT NULL AND applies";
        fn add(
            out: &mut HashMap<String, Vec<(String, String)>>,
            mut rows: rusqlite::Rows,
        ) -> rusqlite::Result<()> {
            while let Some(r) = rows.next()? {
                out.entry(r.get::<_, String>(0)?)
                    .or_default()
                    .push((r.get(1)?, r.get(2)?));
            }
            Ok(())
        }
        self.with("読めない", |c| {
            let mut out = HashMap::new();
            match ids {
                None => {
                    let mut st = c.prepare(SQL).map_err(|e| e.to_string())?;
                    add(&mut out, st.query([]).map_err(|e| e.to_string())?)
                        .map_err(|e| e.to_string())?;
                }
                Some(ids) => {
                    let mut st = c
                        .prepare_cached(&format!("{SQL} AND id = ?1"))
                        .map_err(|e| e.to_string())?;
                    for id in ids {
                        let rows = st.query([id]).map_err(|e| e.to_string())?;
                        add(&mut out, rows).map_err(|e| e.to_string())?;
                    }
                }
            }
            Ok(out)
        })
    }

    /// details か inspect の結果を残し、検索の索引に知らせる。絞り込みの値が変わったら画面にも知らせる。
    pub fn put_result(&self, id: &str, r: &Saved) -> Result<(), String> {
        let filters = if r.applies {
            filters_json(&r.filters)?
        } else {
            None
        };
        let moved = self.with("書けない", |c| {
            let before = filters_at(c, id, &r.plugin, &r.kind)?;
            c.execute(
                "INSERT OR REPLACE INTO results (id, plugin, kind, sig, cond, applies, json, text, filters) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![id, r.plugin, r.kind, r.sig, r.cond, r.applies, r.json, r.text, filters],
            )
            .map_err(|e| e.to_string())?;
            Ok(before != filters)
        })?;
        if moved {
            news::filters_changed(id);
        }
        self.touch([id.to_owned()]);
        Ok(())
    }

    /// 受け持つものがいなくなった結果を消し、検索の索引に知らせる。keys は素材・プラグイン・種類。
    /// 絞り込みの値があった素材は画面にも知らせる。
    pub fn drop_results(&self, keys: &[(String, String, String)]) -> Result<(), String> {
        if keys.is_empty() {
            return Ok(());
        }
        let moved = self.with("書けない", |c| {
            let tx = c.transaction().map_err(|e| e.to_string())?;
            let mut moved = Vec::new();
            for (id, plugin, kind) in keys {
                if filters_at(&tx, id, plugin, kind)?.is_some() {
                    moved.push(id);
                }
                tx.execute(
                    "DELETE FROM results WHERE id = ?1 AND plugin = ?2 AND kind = ?3",
                    params![id, plugin, kind],
                )
                .map_err(|e| e.to_string())?;
            }
            tx.commit().map_err(|e| e.to_string())?;
            Ok(moved)
        })?;
        for id in moved {
            news::filters_changed(id);
        }
        self.touch(keys.iter().map(|(id, _, _)| id.clone()));
        Ok(())
    }

    /// 素材の ID ごとの絞り込みの値。ids を渡せば、その素材のものだけを返し、値のない素材は空にする。
    pub fn item_filters(
        &self,
        ids: Option<&[String]>,
    ) -> Result<HashMap<String, Vec<ItemFilter>>, String> {
        fn add(out: &mut Vec<ItemFilter>, plugin: String, json: Option<String>) {
            out.extend(
                filters_of(json)
                    .into_iter()
                    .map(|(label, value)| ItemFilter {
                        plugin: plugin.clone(),
                        label,
                        value,
                    }),
            );
        }
        self.with("読めない", |c| {
            let mut out: HashMap<String, Vec<ItemFilter>> = HashMap::new();
            match ids {
                None => {
                    let mut st = c
                        .prepare(
                            "SELECT id, plugin, filters FROM results WHERE filters IS NOT NULL AND applies AND id IN (SELECT id FROM items)",
                        )
                        .map_err(|e| e.to_string())?;
                    let mut rows = st.query([]).map_err(|e| e.to_string())?;
                    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
                        let id: String = r.get(0).map_err(|e| e.to_string())?;
                        add(
                            out.entry(id).or_default(),
                            r.get(1).map_err(|e| e.to_string())?,
                            r.get(2).map_err(|e| e.to_string())?,
                        );
                    }
                }
                Some(ids) => {
                    let mut st = c
                        .prepare_cached(
                            "SELECT plugin, filters FROM results WHERE id = ?1 AND filters IS NOT NULL AND applies",
                        )
                        .map_err(|e| e.to_string())?;
                    for id in ids {
                        let to = out.entry(id.clone()).or_default();
                        let mut rows = st.query([id]).map_err(|e| e.to_string())?;
                        while let Some(r) = rows.next().map_err(|e| e.to_string())? {
                            add(
                                to,
                                r.get(0).map_err(|e| e.to_string())?,
                                r.get(1).map_err(|e| e.to_string())?,
                            );
                        }
                    }
                }
            }
            Ok(out)
        })
    }

    fn touch(&self, ids: impl IntoIterator<Item = String>) {
        let mut g = self.1.lock().unwrap_or_else(PoisonError::into_inner);
        g.record(ids);
    }

    /// いまの番号。これより後の書き換えは changed_since で分かる。
    pub fn generation(&self) -> u64 {
        self.1
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .current
    }

    /// generation より後に変わった項目の ID と、取得時点の最新番号。丸ごと入れ替えたあとなど、分からなければ None。
    pub fn changed_since(&self, generation: u64) -> (u64, Option<Vec<String>>) {
        let g = self.1.lock().unwrap_or_else(PoisonError::into_inner);
        let changed = (generation >= g.since).then(|| {
            g.ids
                .iter()
                .filter(|(_, at)| **at > generation)
                .map(|(id, _)| id.clone())
                .collect()
        });
        (g.current, changed)
    }

    pub fn put_folder(&self, folder: &StoredFolder) -> Result<(), String> {
        self.with("書けない", |c| {
            put_folders(c, std::slice::from_ref(folder))
        })
    }

    pub fn replace_folders(&self, folders: &[StoredFolder]) -> Result<(), String> {
        self.with("書けない", |c| {
            let tx = c.transaction().map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM folders", [])
                .map_err(|e| e.to_string())?;
            put_folders(&tx, folders)?;
            tx.commit().map_err(|e| e.to_string())
        })
    }

    pub fn put_tag_covers(&self, covers: &Map<String, Value>) -> Result<(), String> {
        self.with("書けない", |c| put_tag_covers(c, covers))
    }

    /// 削除済みの一覧。突き合わせるたびに書き直す。
    pub fn trashed(&self) -> Result<Vec<Trashed>, String> {
        self.with("読めない", |c| {
            let s: Option<String> = c
                .query_row("SELECT list FROM trashed WHERE id = 0", [], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            Ok(s.and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default())
        })
    }

    pub fn put_trashed(&self, list: &[Trashed]) -> Result<(), String> {
        self.with("書けない", |c| put_trashed(c, list))
    }

    pub fn set_thumb(
        &self,
        src: &Path,
        thumb: &Path,
        (width, height): (u32, u32),
        reads: &Reads,
    ) -> Result<Option<StoredItem>, String> {
        let item = self.with("書けない", |c| {
            let tx = c.transaction().map_err(|e| e.to_string())?;
            let Some(mut row) = row_in(&tx, src)? else {
                return Ok(None);
            };
            let wave = crate::thumb::is_wave_thumb(thumb);
            if row.item.custom_thumb.is_none() {
                row.item.thumb = Some(thumb.to_owned());
                row.item.wave_thumb = wave;
            } else if !wave && row.item.thumb.as_deref() != Some(thumb) {
                row.item.standard_thumb = Some(thumb.to_owned());
            }
            if row.item.width.is_none() {
                (row.item.width, row.item.height) = (Some(width), Some(height));
            }
            put_rows(&tx, std::slice::from_ref(&row))?;
            let id = &row.item.id;
            if reads.is_empty() {
                tx.execute("DELETE FROM thumb_reads WHERE id = ?1", [id])
            } else {
                let json = serde_json::to_string(reads).map_err(|e| e.to_string())?;
                tx.execute(
                    "INSERT OR REPLACE INTO thumb_reads (id, reads) VALUES (?1, ?2)",
                    params![id, json],
                )
            }
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(Some(row.item))
        })?;
        if let Some(ref it) = item {
            self.touch([it.id.clone()]);
        }
        Ok(item)
    }

    /// WASM の thumbnail が返した出し方を残す。size は元の大きさで、まだ分かっていなければ使う。
    /// 項目と、出し方が変わったかを返す。
    pub fn set_thumb_info(
        &self,
        src: &Path,
        info: Info,
        size: Option<(u32, u32)>,
    ) -> Result<Option<(StoredItem, bool)>, String> {
        let json = serde_json::to_string(&info).map_err(|e| e.to_string())?;
        let out = self.with("書けない", |c| {
            let tx = c.transaction().map_err(|e| e.to_string())?;
            let Some(mut row) = row_in(&tx, src)? else {
                return Ok(None);
            };
            let changed = row.item.fit != Some(info.fit) || row.item.media != info.media;
            row.item.fit = Some(info.fit);
            row.item.media = info.media;
            if row.item.width.is_none()
                && let Some((w, h)) = size
            {
                (row.item.width, row.item.height) = (Some(w), Some(h));
            }
            put_rows(&tx, std::slice::from_ref(&row))?;
            tx.execute(
                "INSERT OR REPLACE INTO thumb_info (id, info) VALUES (?1, ?2)",
                params![row.item.id, json],
            )
            .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(Some((row.item, changed)))
        })?;
        if let Some((ref it, _)) = out {
            self.touch([it.id.clone()]);
        }
        Ok(out)
    }

    /// 中身を入れ替えたときに、前の中身から読んだ値と出し方を捨てる。
    pub fn forget_thumb(&self, id: &str) -> Result<(), String> {
        self.with("書けない", |c| forget_thumb(c, id))
    }

    /// 項目の ID ごとの出し方。
    pub fn thumb_infos(&self) -> Result<HashMap<String, Info>, String> {
        self.with("読めない", |c| {
            let mut st = c
                .prepare("SELECT id, info FROM thumb_info")
                .map_err(|e| e.to_string())?;
            let it = st
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            let mut out = HashMap::new();
            for r in it {
                let (id, info) = r.map_err(|e| e.to_string())?;
                match serde_json::from_str(&info) {
                    Ok(info) => {
                        out.insert(id, info);
                    }
                    Err(e) => warn("一部読めない", e),
                }
            }
            Ok(out)
        })
    }

    pub fn thumb_info(&self, id: &str) -> Result<Option<Info>, String> {
        self.with("読めない", |c| {
            c.query_row("SELECT info FROM thumb_info WHERE id = ?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .map_err(|e| e.to_string())?
            .map(|info| serde_json::from_str(&info).map_err(|e| e.to_string()))
            .transpose()
        })
    }

    pub fn set_shown_thumb(&self, it: &StoredItem) -> Result<(), String> {
        let id = self.with("書けない", |c| {
            let tx = c.transaction().map_err(|e| e.to_string())?;
            let Some(mut row) = row_in(&tx, &it.file)? else {
                return Ok(None);
            };
            row.item.thumb.clone_from(&it.thumb);
            row.item.standard_thumb.clone_from(&it.standard_thumb);
            row.item.wave_thumb = it.wave_thumb;
            row.item.custom_thumb = it.custom_thumb;
            row.item.fit = it.fit;
            row.item.media = it.media;
            put_rows(&tx, std::slice::from_ref(&row))?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(Some(row.item.id))
        })?;
        if let Some(id) = id {
            self.touch([id]);
        }
        Ok(())
    }

    pub fn thumb_read(&self, id: &str) -> Result<Option<Reads>, String> {
        self.with("読めない", |c| {
            c.query_row("SELECT reads FROM thumb_reads WHERE id = ?1", [id], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .map_err(|e| e.to_string())?
            .map(|reads| serde_json::from_str(&reads).map_err(|e| e.to_string()))
            .transpose()
        })
    }

    /// 項目の ID ごとの、サムネイルを作るときに読んだ設定。
    pub fn thumb_reads(&self) -> Result<HashMap<String, Reads>, String> {
        self.with("読めない", |c| {
            let mut st = c
                .prepare("SELECT id, reads FROM thumb_reads")
                .map_err(|e| e.to_string())?;
            let it = st
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            let mut out = HashMap::new();
            for r in it {
                let (id, reads) = r.map_err(|e| e.to_string())?;
                match serde_json::from_str(&reads) {
                    Ok(reads) => {
                        out.insert(id, reads);
                    }
                    Err(e) => warn("一部読めない", e),
                }
            }
            Ok(out)
        })
    }
}
