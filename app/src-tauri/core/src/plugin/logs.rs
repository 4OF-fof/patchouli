//! プラグインごとの直近のログ。開発者モードのとき、プラグインの詳細画面に出す。

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

/// プラグインごとに残す行の数。
const KEEP: usize = 300;
/// 1 行の長さの上限（バイト）。
const LINE_MAX: usize = 4096;

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Info,
    Warn,
}

#[derive(Debug, Clone, Serialize)]
pub struct LogLine {
    /// UNIX 時間（ミリ秒）。
    pub time: u64,
    pub level: Level,
    pub text: String,
}

static LOGS: Mutex<Option<HashMap<String, VecDeque<LogLine>>>> = Mutex::new(None);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

pub fn push(plugin: &str, level: Level, text: &str) {
    let mut end = text.len().min(LINE_MAX);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let line = LogLine {
        time: now(),
        level,
        text: text[..end].to_owned(),
    };
    let mut logs = LOGS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let lines = logs
        .get_or_insert_default()
        .entry(plugin.to_owned())
        .or_default();
    if lines.len() >= KEEP {
        lines.pop_front();
    }
    lines.push_back(line);
    drop(logs);
    crate::news::log_added(plugin);
}

pub fn warn(plugin: &str, text: &str) {
    push(plugin, Level::Warn, text);
}

/// plugin のログ。古いものから。
pub fn list(plugin: &str) -> Vec<LogLine> {
    LOGS.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .and_then(|l| l.get(plugin))
        .map(|l| l.iter().cloned().collect())
        .unwrap_or_default()
}

pub fn clear(plugin: &str) {
    if let Some(l) = LOGS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_mut()
    {
        l.remove(plugin);
    }
}
