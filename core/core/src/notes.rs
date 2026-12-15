//! ノートの同時編集。本文（前置きを除く）を Yjs の Y.Text「body」で持ち、参加した接続の更新を混ぜてほかの参加者に回す。
//! 状態は保存せず、最初の参加者が来たときに .md から作る。手が止まって設定の秒数がたったら .md に書き、
//! そのあいだにアプリの外で書き換えた分は差分として Y.Text に当てる。

use std::collections::{BTreeMap, HashMap};
use std::sync::{Condvar, Mutex, MutexGuard, Once, PoisonError};
use std::time::{Duration, Instant};

use base64::Engine;
use patchouli_proto::{RpcError, code, event};
use serde_json::{Value, json};
use similar::{ChangeTag, TextDiff};
use yrs::updates::decoder::Decode;
use yrs::{Doc, GetString, OffsetKind, Options, ReadTxn, StateVector, Text, Transact, Update};

use crate::Core;
use crate::library::api::{note_body, sync_note};

/// Y.Text の名前。アプリも同じ名前で持つ。
const TEXT: &str = "body";
/// 書き換えたノートができたときに、書く係を起こす。
static WRITE_WAKE: Condvar = Condvar::new();
/// .md への書き込みは 1 つずつ行う。重なると、どちらも書く前の本文を土台に混ぜるので、同じ変更が 2 重に入る。
static WRITING: Mutex<()> = Mutex::new(());

struct Note {
    core: Core,
    doc: Doc,
    /// 最後に .md に書いたか読んだ本文
    written: String,
    /// 書いていない更新を最初に受けた時刻
    dirty: Option<Instant>,
    /// 参加している接続と、そのアプリの名前
    peers: BTreeMap<u64, String>,
}

/// （ライブラリの ID, ノートの ID）→ 開いているノート。
static NOTES: Mutex<Option<HashMap<(String, String), Note>>> = Mutex::new(None);

fn notes() -> MutexGuard<'static, Option<HashMap<(String, String), Note>>> {
    NOTES.lock().unwrap_or_else(PoisonError::into_inner)
}

fn b64() -> base64::engine::GeneralPurpose {
    base64::engine::general_purpose::STANDARD
}

fn failed(e: String) -> RpcError {
    RpcError::new(code::FAILED, e)
}

fn text(p: &Value, key: &str) -> Result<String, RpcError> {
    p.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| RpcError::new(code::INVALID, format!("「{key}」を指定してください")))
}

fn new_doc(body: &str) -> Doc {
    let doc = Doc::with_options(Options {
        offset_kind: OffsetKind::Utf16,
        ..Options::default()
    });
    let t = doc.get_or_insert_text(TEXT);
    t.insert(&mut doc.transact_mut(), 0, body);
    doc
}

fn body_of(doc: &Doc) -> String {
    doc.get_or_insert_text(TEXT).get_string(&doc.transact())
}

/// doc の本文を to にする書き換えを当て、その更新を返す。
fn apply_diff(doc: &Doc, to: &str) -> Option<Vec<u8>> {
    let from = body_of(doc);
    if from == to {
        return None;
    }
    let t = doc.get_or_insert_text(TEXT);
    let before = doc.transact().state_vector();
    {
        let mut txn = doc.transact_mut();
        let mut at: u32 = 0;
        for c in TextDiff::from_chars(from.as_str(), to).iter_all_changes() {
            let s = c.value();
            let len = s.encode_utf16().count() as u32;
            match c.tag() {
                ChangeTag::Equal => at += len,
                ChangeTag::Delete => t.remove_range(&mut txn, at, len),
                ChangeTag::Insert => {
                    t.insert(&mut txn, at, s);
                    at += len;
                }
            }
        }
    }
    Some(doc.transact().encode_state_as_update_v1(&before))
}

/// core は 1 つのライブラリに絞ったもの。
pub fn call(
    core: &Core,
    conn: u64,
    name: &str,
    method: &str,
    p: &Value,
) -> Result<Value, RpcError> {
    start_writer();
    let lib = core.library_id().unwrap_or_default().to_owned();
    let id = text(p, "id")?;
    let key = (lib, id.clone());
    match method {
        "notes.join" => {
            let mut g = notes();
            let all = g.get_or_insert_with(HashMap::new);
            if !all.contains_key(&key) {
                let body = note_body(core, id.clone()).map_err(failed)?;
                all.insert(
                    key.clone(),
                    Note {
                        core: core.clone(),
                        doc: new_doc(&body),
                        written: body,
                        dirty: None,
                        peers: BTreeMap::new(),
                    },
                );
            }
            let n = all.get_mut(&key).expect("入れたばかり");
            n.peers.insert(conn, name.to_owned());
            let state = n
                .doc
                .transact()
                .encode_state_as_update_v1(&StateVector::default());
            Ok(json!({ "state": b64().encode(state), "peers": n.peers.len(), "from": conn }))
        }
        "notes.update" => {
            let data = b64().decode(text(p, "update")?.trim()).map_err(|e| {
                RpcError::new(code::INVALID, format!("update を読み込めません：{e}"))
            })?;
            let update = Update::decode_v1(&data).map_err(|e| {
                RpcError::new(code::INVALID, format!("update を読み込めません：{e}"))
            })?;
            {
                let mut g = notes();
                let n = joined(&mut g, &key, conn)?;
                n.doc
                    .transact_mut()
                    .apply_update(update)
                    .map_err(|e| failed(format!("更新を当てられません：{e}")))?;
                if n.dirty.is_none() {
                    n.dirty = Some(Instant::now());
                    WRITE_WAKE.notify_one();
                }
            }
            core.emit(
                event::NOTE_UPDATE,
                json!({ "id": id, "from": conn, "update": text(p, "update")? }),
            );
            Ok(Value::Null)
        }
        "notes.awareness" => {
            joined(&mut notes(), &key, conn)?;
            core.emit(
                event::NOTE_AWARENESS,
                awareness(&id, conn, name, p.get("state").unwrap_or(&Value::Null)),
            );
            Ok(Value::Null)
        }
        "notes.leave" => {
            leave(conn, &key);
            Ok(Value::Null)
        }
        _ => Err(RpcError::new(
            code::NOT_FOUND,
            format!("操作「{method}」は存在しません"),
        )),
    }
}

/// conn が参加しているノート。
fn joined<'a>(
    all: &'a mut Option<HashMap<(String, String), Note>>,
    key: &(String, String),
    conn: u64,
) -> Result<&'a mut Note, RpcError> {
    all.as_mut()
        .and_then(|all| all.get_mut(key))
        .filter(|n| n.peers.contains_key(&conn))
        .ok_or_else(|| RpcError::new(code::INVALID, "notes.join で参加してから操作してください"))
}

/// state の本文を to にする書き換えの更新。state を取ったあとに元の doc が変わっていても、その doc に当てられる。
fn change_since(state: &[u8], to: &str) -> Result<Option<Vec<u8>>, String> {
    let doc = Doc::with_options(Options {
        offset_kind: OffsetKind::Utf16,
        ..Options::default()
    });
    apply(&doc, state)?;
    Ok(apply_diff(&doc, to))
}

fn apply(doc: &Doc, update: &[u8]) -> Result<(), String> {
    let update = Update::decode_v1(update).map_err(|e| e.to_string())?;
    doc.transact_mut()
        .apply_update(update)
        .map_err(|e| e.to_string())
}

/// .md に書く。書いたあとのファイルの本文が送った本文と違えば（アプリの外の書き換えを混ぜたとき）、その差分を doc に当てて参加者に回す。
/// doc が変わっていなければ書かずにファイルを読み、ほかが書いた分を取り込む。
/// 書いている間も更新は届くので、doc をファイルの本文に合わせるのではなく、書き始めたときの本文との差分だけを混ぜる。
fn write(key: &(String, String)) {
    let _one = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    let (core, written, body, state) = {
        let mut g = notes();
        let Some(n) = g.as_mut().and_then(|all| all.get_mut(key)) else {
            return;
        };
        n.dirty = None;
        let state = n
            .doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        (n.core.clone(), n.written.clone(), body_of(&n.doc), state)
    };
    let file = if body == written {
        note_body(&core, key.1.clone())
    } else {
        sync_note(&core, key.1.clone(), written.clone(), body.clone()).and_then(|s| {
            serde_json::to_value(&s)
                .ok()
                .and_then(|v| v.get("body").and_then(Value::as_str).map(str::to_owned))
                .ok_or_else(|| "書いた本文を読めません".to_owned())
        })
    };
    let file = match file {
        Ok(f) if f == written && f == body => return,
        Ok(f) => f,
        Err(e) => {
            log::warn!("ノートを書けない: {e}");
            return;
        }
    };
    let merged = change_since(&state, &file).and_then(|update| {
        let mut g = notes();
        let Some(n) = g.as_mut().and_then(|all| all.get_mut(key)) else {
            return Ok(None);
        };
        if let Some(u) = &update {
            apply(&n.doc, u)?;
        }
        n.written = file;
        Ok(update)
    });
    let update = match merged {
        Ok(u) => u,
        Err(e) => {
            log::warn!("ノートにファイルの変更を混ぜられない: {e}");
            return;
        }
    };
    if let Some(u) = update {
        core.emit(
            event::NOTE_UPDATE,
            json!({ "id": key.1, "from": Value::Null, "update": b64().encode(u) }),
        );
    }
}

/// 手が止まったノートを書く係を始める。書き換えたノートがない間は寝ている。
fn start_writer() {
    static STARTED: Once = Once::new();
    STARTED.call_once(|| {
        std::thread::spawn(|| {
            loop {
                let ready: Vec<(String, String)> = {
                    let mut g = notes();
                    loop {
                        let due: Vec<(&(String, String), Instant)> = g
                            .iter()
                            .flatten()
                            .filter_map(|(k, n)| {
                                let delay = crate::settings::core_settings(&n.core)
                                    .map_or(3, |s| s.note_delay);
                                Some((k, n.dirty? + Duration::from_secs(delay.into())))
                            })
                            .collect();
                        let now = Instant::now();
                        let ready: Vec<(String, String)> = due
                            .iter()
                            .filter(|(_, at)| *at <= now)
                            .map(|(k, _)| (*k).clone())
                            .collect();
                        if !ready.is_empty() {
                            break ready;
                        }
                        let next = due.iter().map(|(_, at)| *at).min();
                        g = match next {
                            Some(at) => {
                                WRITE_WAKE
                                    .wait_timeout(g, at - now)
                                    .unwrap_or_else(PoisonError::into_inner)
                                    .0
                            }
                            None => WRITE_WAKE.wait(g).unwrap_or_else(PoisonError::into_inner),
                        };
                    }
                };
                for key in ready {
                    write(&key);
                }
            }
        });
    });
}

/// アプリの名前から決まる色（#rrggbb）。同じアプリはいつも同じ色になる。
fn color_of(name: &str) -> String {
    let hue = (crate::thumb::fnv(&[name.as_bytes()]) % 360) as f32 / 60.0;
    let (c, l) = (0.65f32, 0.5f32);
    let x = c * (1.0 - (hue % 2.0 - 1.0).abs());
    let (r, g, b) = match hue as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = l - c / 2.0;
    let byte = |v: f32| ((v + m) * 255.0).round() as u8;
    format!("#{:02x}{:02x}{:02x}", byte(r), byte(g), byte(b))
}

/// ほかのアプリに回すカーソルなど。アプリの名前と色はコアが添える。
fn awareness(id: &str, conn: u64, name: &str, state: &Value) -> Value {
    json!({ "id": id, "from": conn, "name": name, "color": color_of(name), "state": state })
}

fn leave(conn: u64, key: &(String, String)) {
    let (core, name, last) = {
        let mut g = notes();
        let Some(n) = g.as_mut().and_then(|all| all.get_mut(key)) else {
            return;
        };
        let name = n.peers.remove(&conn).unwrap_or_default();
        (n.core.clone(), name, n.peers.is_empty())
    };
    core.emit(
        event::NOTE_AWARENESS,
        awareness(&key.1, conn, &name, &Value::Null),
    );
    if last {
        write(key);
        // 書いている間に参加したアプリがいれば持ち続ける
        if let Some(all) = notes().as_mut()
            && all.get(key).is_some_and(|n| n.peers.is_empty())
        {
            all.remove(key);
        }
    }
}

/// 接続が切れたとき。参加していたノートのすべてから抜ける。
pub fn leave_all(_core: &Core, conn: u64) {
    let keys: Vec<(String, String)> = notes()
        .as_ref()
        .map(|all| {
            all.iter()
                .filter(|(_, n)| n.peers.contains_key(&conn))
                .map(|(k, _)| k.clone())
                .collect()
        })
        .unwrap_or_default();
    for key in keys {
        leave(conn, &key);
    }
}

/// ids のノートのうち同時編集中のものに、ファイルの本文を取り込む。notes.write とアプリの外の書き換えのあとに呼ぶ。
/// core は 1 つのライブラリに絞ったもの。
pub fn refresh(core: &Core, ids: &[String]) {
    let Some(lib) = core.library_id() else {
        return;
    };
    let keys: Vec<(String, String)> = notes()
        .as_ref()
        .map(|all| {
            all.keys()
                .filter(|k| k.0 == lib && ids.contains(&k.1))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    for key in keys {
        write(&key);
    }
}

/// ライブラリを閉じる前とコアを終える前に、書いていないノートを書いて手放す。core を絞っていなければすべて。
pub fn flush(core: &Core) {
    let lib = core.library_id().map(str::to_owned);
    let keys: Vec<(String, String)> = notes()
        .as_ref()
        .map(|all| {
            all.keys()
                .filter(|k| lib.as_ref().is_none_or(|l| *l == k.0))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    for key in keys {
        write(&key);
        if let Some(all) = notes().as_mut() {
            all.remove(&key);
        }
    }
}
