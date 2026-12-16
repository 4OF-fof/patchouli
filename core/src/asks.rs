//! コアの窓で利用者に確かめること（接続の許可・秘匿ライブラリの解除）。答えるまで待つ。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError, mpsc};

use patchouli_proto::event;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::hub::Hub;
use crate::window;

/// 窓からの答え。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default)]
pub struct Answer {
    pub allow: bool,
    /// 見せるライブラリの ID
    pub libraries: Vec<String>,
    pub password: Option<String>,
    pub remember: bool,
}

struct Pending {
    id: u64,
    body: Value,
    tx: mpsc::Sender<Answer>,
}

static NEXT: AtomicU64 = AtomicU64::new(1);
static PENDING: Mutex<Vec<Pending>> = Mutex::new(Vec::new());

fn pending() -> MutexGuard<'static, Vec<Pending>> {
    PENDING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 確かめを出して、答えを待つ。body には kind などの中身を入れる。窓がなければ起こす。
pub fn ask(hub: &Hub, mut body: Value) -> Answer {
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    body["id"] = json!(id);
    let (tx, rx) = mpsc::channel();
    pending().push(Pending {
        id,
        body: body.clone(),
        tx,
    });
    if !hub.to_windows(event::ASK, body) {
        window::ensure_running(true);
    }
    let answer = rx.recv().unwrap_or_default();
    pending().retain(|p| p.id != id);
    hub.to_windows(event::ASK_CLOSED, json!({ "id": id }));
    answer
}

pub fn list() -> Vec<Value> {
    pending().iter().map(|p| p.body.clone()).collect()
}

pub fn body(id: u64) -> Option<Value> {
    pending()
        .iter()
        .find(|p| p.id == id)
        .map(|p| p.body.clone())
}

pub fn answer(id: u64, a: Answer) -> Result<(), String> {
    let g = pending();
    let p = g
        .iter()
        .find(|p| p.id == id)
        .ok_or("確かめはすでに閉じています")?;
    let _ = p.tx.send(a);
    Ok(())
}

/// 窓がつないできたとき、待っている確かめを出し直す。
pub fn resend(hub: &Hub) {
    for b in list() {
        hub.to_windows(event::ASK, b);
    }
}
