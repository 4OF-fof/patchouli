//! 知らせ。購読したアプリがあればアプリが出し、なければコアの窓が Popup で出す。
//! 同じ文の知らせはまとめて件数を数える。エラーは閉じるまで残す。

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use patchouli_core::settings::{self, Popup};
use patchouli_proto::event;
use serde::Serialize;
use serde_json::{Value, json};

use crate::hub::Hub;

#[derive(Debug, Clone, Serialize)]
pub struct Notice {
    pub id: u64,
    pub level: String,
    pub text: String,
    pub count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    pub at: f64,
}

static NOTICES: Mutex<Vec<Notice>> = Mutex::new(Vec::new());
static NEXT: Mutex<u64> = Mutex::new(1);
/// 窓に残しておく知らせの数。
const KEEP: usize = 50;

fn notices() -> MutexGuard<'static, Vec<Notice>> {
    NOTICES.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |d| d.as_millis() as f64)
}

fn add(level: &str, text: &str, section: Option<&str>) -> Notice {
    let mut list = notices();
    if let Some(n) = list.iter_mut().find(|n| n.level == level && n.text == text) {
        n.count += 1;
        n.at = now();
        return n.clone();
    }
    let id = {
        let mut next = NEXT.lock().unwrap_or_else(PoisonError::into_inner);
        *next += 1;
        *next
    };
    let n = Notice {
        id,
        level: level.to_owned(),
        text: text.to_owned(),
        count: 1,
        section: section.map(str::to_owned),
        at: now(),
    };
    list.push(n.clone());
    if list.len() > KEEP {
        list.remove(0);
    }
    n
}

/// コアの中から出た知らせ。payload は { level, text, section? }。library の知らせは、そのライブラリを見てよいアプリにだけ送る。
pub fn post(hub: &Hub, library: Option<&str>, payload: Value) {
    let level = payload
        .get("level")
        .and_then(Value::as_str)
        .unwrap_or("info");
    let text = payload
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let section = payload.get("section").and_then(Value::as_str);
    if level == "error" {
        log::warn!("{text}");
    }
    let n = add(level, text, section);
    let data = json!(n);
    let to_app = hub.subscribed(event::NOTICE, library);
    if to_app {
        hub.broadcast(event::NOTICE, library, data.clone());
    }
    let shown = match settings::popup() {
        Popup::Auto => !to_app,
        Popup::Always => true,
        Popup::Off => false,
    };
    if shown {
        hub.to_windows(event::POPUP, data);
    }
}

/// アプリに頼まれた知らせ。コアの Popup で出す。
pub fn popup(hub: &Hub, level: &str, text: &str, section: Option<&str>) {
    let n = add(level, text, section);
    if settings::popup() != Popup::Off {
        hub.to_windows(event::POPUP, json!(n));
    }
}

pub fn list() -> Vec<Notice> {
    notices().clone()
}

pub fn dismiss(id: u64) {
    notices().retain(|n| n.id != id);
}
