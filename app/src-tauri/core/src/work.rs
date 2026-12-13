//! コアの裏の処理の一覧。コアの窓に進み具合を見せ、止める・やり直すを受ける。
//! アプリからの頼み（work.request）は優先度に入れ、待っている処理のうち頼まれた項目を先にする。

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::Core;
use crate::plugin::Part;
use crate::plugin::api::manage::{plugin_work, stop_hooks, stop_plugin_work};

/// conn が core のライブラリで ids を先に処理するよう頼む。high は開いている素材として、そのほかは見えている素材として扱う。
/// 同じ接続の前の頼みは置き換える。core は 1 つのライブラリに絞ったもの。
pub fn request(core: &Core, conn: u64, ids: &[String], high: bool) {
    if let Some(library) = core.library_id() {
        crate::priority::request(library, conn, ids, high);
    }
}

/// すべてのライブラリで、待っているか動いている処理の数。
pub fn pending(core: &Core) -> usize {
    let v = snapshot(&core.whole());
    ["thumbnails", "waveforms", "inspections", "hooks"]
        .iter()
        .map(|k| v[k].as_array().map_or(0, Vec::len))
        .sum::<usize>()
        + usize::from(v["checking"].as_bool() == Some(true))
}

/// core のライブラリの、処理の種類ごとの待っているか動いている項目の ID。ライブラリに絞っていなければ、すべてのライブラリのもの。
pub fn snapshot(core: &Core) -> Value {
    serde_json::to_value(plugin_work(core)).unwrap_or_else(|_| json!({}))
}

/// 処理の種類：一覧の ID と kind。
const KINDS: [(&str, &str); 4] = [
    ("thumbnails", "thumbnail"),
    ("waveforms", "waveform"),
    ("inspections", "inspect"),
    ("hooks", "hook"),
];
/// 履歴に残す数。
const HISTORY: usize = 30;

struct Run {
    seq: u64,
    done: usize,
    total: usize,
}

#[derive(Default)]
struct Track {
    runs: BTreeMap<&'static str, Run>,
    history: VecDeque<Value>,
    seq: u64,
}

static TRACK: Mutex<Option<Track>> = Mutex::new(None);

fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

fn item(id: &str, seq: u64, kind: &str, r: &Run, state: &str) -> Value {
    json!({ "id": format!("{id}@{seq}"), "kind": kind, "done": r.done, "total": r.total, "state": state, "at": now_ms() })
}

/// 待ち行列の長さから、種類ごとの進み具合を数え直す。空になったものは履歴に移す。
/// 待っている数が減った分を済んだ数、増えた分を総数に足す。
pub fn track(core: &Core) -> Value {
    let v = snapshot(&core.whole());
    let mut g = TRACK.lock().unwrap_or_else(PoisonError::into_inner);
    let t = g.get_or_insert_with(Track::default);
    let mut running = Vec::new();
    for (id, kind) in KINDS {
        let left = v[id].as_array().map_or(0, Vec::len);
        if left == 0 {
            if let Some(r) = t.runs.remove(id) {
                let r = Run { done: r.total, ..r };
                t.history.push_front(item(id, r.seq, kind, &r, "done"));
            }
            continue;
        }
        if !t.runs.contains_key(id) {
            t.seq += 1;
        }
        let seq = t.seq;
        let r = t.runs.entry(id).or_insert(Run {
            seq,
            done: 0,
            total: left,
        });
        if left > r.total - r.done {
            r.total = r.done + left;
        } else {
            r.done = r.total - left;
        }
        running.push(item(id, r.seq, kind, r, "running"));
    }
    t.history.truncate(HISTORY);
    if v["checking"].as_bool() == Some(true) {
        running.push(json!({ "id": "checking", "kind": "check", "state": "running" }));
    }
    json!({ "running": running, "history": t.history })
}

fn canceled(id: &str) {
    let mut g = TRACK.lock().unwrap_or_else(PoisonError::into_inner);
    let t = g.get_or_insert_with(Track::default);
    if let Some(r) = t.runs.remove(id) {
        let kind = KINDS.iter().find(|k| k.0 == id).map_or(id, |k| k.1);
        t.history.push_front(item(id, r.seq, kind, &r, "canceled"));
    }
}

/// 種類 id の処理を止める。id は thumbnails・waveforms・inspections・hooks か、`core.work` の一覧の ID。
pub fn cancel(core: &Core, id: &str) -> Result<(), String> {
    let id = id.split('@').next().unwrap_or(id);
    canceled(id);
    match id {
        "thumbnails" => stop_plugin_work(core, Some(Part::Thumbnail)),
        "waveforms" => stop_plugin_work(core, Some(Part::Waveform)),
        "inspections" => stop_plugin_work(core, Some(Part::Inspect)),
        "hooks" => stop_hooks(core),
        _ => return Err(format!("処理「{id}」はありません")),
    }
    crate::news::work_changed();
    Ok(())
}

/// 種類 id の処理を、開いているライブラリのすべてでやり直す。
pub fn retry(core: &Core, id: &str) -> Result<(), String> {
    match id.split('@').next().unwrap_or(id) {
        "thumbnails" | "waveforms" | "inspections" => {
            for at in core.libraries() {
                crate::plugin::api::manage::reload_plugins(&at, true)?;
            }
            Ok(())
        }
        _ => Err(format!("処理「{id}」はやり直せません")),
    }
}
