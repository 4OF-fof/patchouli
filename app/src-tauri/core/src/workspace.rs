//! 開いていたタブとサイドバーのピン。同期の要るライブラリの情報ではないので、この端末のアプリ側の SQLite にライブラリの ID ごとに持つ。
//! 秘匿ライブラリのものは、中身を外に出さないようライブラリの中に暗号化して置く。

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value};

use crate::Core;
use crate::library::STATE_DIR;
use crate::store::{self, seal};

const FILE: &str = "state.sqlite";

fn path(core: &Core, root: &Path) -> PathBuf {
    if seal::is_secret(root) {
        return root.join(STATE_DIR).join(FILE);
    }
    if cfg!(debug_assertions) {
        return PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../example/dev-state.sqlite");
    }
    core.paths().data.join(FILE)
}

fn connect(core: &Core, root: &Path) -> Result<Connection, String> {
    let p = path(core, root);
    if let Some(dir) = p.parent() {
        store::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let c = store::db::open(&p).map_err(|e| format!("{}: {e}", p.display()))?;
    c.busy_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS tabs (library TEXT PRIMARY KEY, tabs TEXT NOT NULL);",
    )
    .map_err(|e| e.to_string())?;
    Ok(c)
}

/// 中身は画面側が決めるので、そのまま渡す。
pub fn tabs(core: &Core, root: &Path, library: &str) -> Result<Option<Map<String, Value>>, String> {
    let json: Option<String> = connect(core, root)?
        .query_row("SELECT tabs FROM tabs WHERE library = ?1", [library], |r| {
            r.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    json.map(|s| serde_json::from_str(&s).map_err(|e| e.to_string()))
        .transpose()
}

pub fn save_tabs(
    core: &Core,
    root: &Path,
    library: &str,
    tabs: &Map<String, Value>,
) -> Result<(), String> {
    let json = serde_json::to_string(tabs).map_err(|e| e.to_string())?;
    connect(core, root)?
        .execute(
            "INSERT OR REPLACE INTO tabs (library, tabs) VALUES (?1, ?2)",
            params![library, json],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}
