//! 口から受けた書き込みと削除の記録。接続ごとに、コアの窓の「アプリ」で見られるようにする。
//! 秘匿ライブラリの中身が出ないよう、記録するのは操作の名前と項目の ID だけにする。

use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use patchouli_core::Core;
use serde_json::{Value, json};

const FILE: &str = "audit.jsonl";
/// 記録の大きさの上限。超えたら古いほうの半分を捨てる。
const LIMIT: u64 = 4 << 20;
/// 窓に返す件数。
const SHOW: usize = 500;

static LOCK: Mutex<()> = Mutex::new(());

fn path(core: &Core) -> PathBuf {
    core.paths().data.join(FILE)
}

fn ids_of(p: &Value) -> Vec<String> {
    let mut ids: Vec<String> = p
        .get("ids")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if let Some(id) = p.get("id").and_then(Value::as_str) {
        ids.push(id.to_owned());
    }
    ids
}

pub fn record(core: &Core, key: &str, library: Option<&str>, method: &str, p: &Value) {
    let at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let line =
        json!({ "at": at, "key": key, "library": library, "method": method, "ids": ids_of(p) });
    let _held = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let p = path(core);
    if let Some(d) = p.parent() {
        let _ = fs::create_dir_all(d);
    }
    if fs::metadata(&p).is_ok_and(|m| m.len() > LIMIT)
        && let Ok(text) = fs::read_to_string(&p)
    {
        let lines: Vec<&str> = text.lines().collect();
        let _ = fs::write(&p, lines[lines.len() / 2..].join("\n") + "\n");
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&p) {
        let _ = writeln!(f, "{line}");
    }
}

pub fn of(core: &Core, key: &str) -> Vec<Value> {
    let _held = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let Ok(f) = fs::File::open(path(core)) else {
        return Vec::new();
    };
    let mut out: Vec<Value> = BufReader::new(f)
        .lines()
        .map_while(Result::ok)
        .filter_map(|l| serde_json::from_str::<Value>(&l).ok())
        .filter(|v| v.get("key").and_then(Value::as_str) == Some(key))
        .collect();
    if out.len() > SHOW {
        out.drain(..out.len() - SHOW);
    }
    out.reverse();
    out
}

pub fn forget(core: &Core, key: &str) {
    let _held = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let p = path(core);
    let Ok(text) = fs::read_to_string(&p) else {
        return;
    };
    let kept: String = text
        .lines()
        .filter(|l| {
            serde_json::from_str::<Value>(l)
                .ok()
                .and_then(|v| v.get("key").and_then(Value::as_str).map(|k| k != key))
                .unwrap_or(false)
        })
        .map(|l| format!("{l}\n"))
        .collect();
    let _ = fs::write(&p, kept);
}
