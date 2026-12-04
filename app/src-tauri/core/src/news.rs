//! 裏の処理・ログ・プラグインの設定とデータ・素材の絞り込みの値の変化の知らせ。変わったところで呼ぶと、知らせる係が間を空けてまとめて画面に知らせる。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use crate::Core;
use crate::plugin::api::manage::plugin_work;
use crate::session::with_session;

/// 続けて変わったときに知らせる間隔。
const GAP: Duration = Duration::from_millis(250);

struct Pending {
    work: bool,
    logs: BTreeSet<String>,
    settings: BTreeSet<String>,
    data: BTreeMap<String, BTreeSet<String>>,
    filters: BTreeSet<PathBuf>,
}

impl Pending {
    fn is_empty(&self) -> bool {
        !self.work
            && self.logs.is_empty()
            && self.settings.is_empty()
            && self.data.is_empty()
            && self.filters.is_empty()
    }
}

static PENDING: Mutex<Pending> = Mutex::new(Pending {
    work: false,
    logs: BTreeSet::new(),
    settings: BTreeSet::new(),
    data: BTreeMap::new(),
    filters: BTreeSet::new(),
});
static WAKE: Condvar = Condvar::new();

fn pending() -> MutexGuard<'static, Pending> {
    PENDING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// サムネイル・波形・フック・inspect・ライブラリの確かめ直しの、待っているものか動いているものが変わった。
pub fn work_changed() {
    pending().work = true;
    WAKE.notify_one();
}

/// plugin のログに行を足した。
pub fn log_added(plugin: &str) {
    pending().logs.insert(plugin.to_owned());
    WAKE.notify_one();
}

/// plugin の設定を変えた。
pub fn settings_changed(plugin: &str) {
    pending().settings.insert(plugin.to_owned());
    WAKE.notify_one();
}

/// plugin のデータの key を書き換えた。
pub fn data_changed(plugin: &str, key: &str) {
    pending()
        .data
        .entry(plugin.to_owned())
        .or_default()
        .insert(key.to_owned());
    WAKE.notify_one();
}

/// path の素材の、プラグインの details と inspect が付けた絞り込みの値が変わった。
pub fn filters_changed(path: &Path) {
    pending().filters.insert(path.to_owned());
    WAKE.notify_one();
}

/// 知らせる係を始める。Core を作るときに 1 回呼ぶ。
pub(crate) fn start(core: Core) {
    std::thread::spawn(move || {
        loop {
            let p = {
                let mut p = pending();
                while p.is_empty() {
                    p = WAKE.wait(p).unwrap_or_else(PoisonError::into_inner);
                }
                Pending {
                    work: std::mem::take(&mut p.work),
                    logs: std::mem::take(&mut p.logs),
                    settings: std::mem::take(&mut p.settings),
                    data: std::mem::take(&mut p.data),
                    filters: std::mem::take(&mut p.filters),
                }
            };
            if p.work {
                core.emit("work", plugin_work());
            }
            if !p.logs.is_empty() {
                core.emit("plugin-logs", p.logs);
            }
            // 値は載せない。設定には secret の値も含むため、受け取った画面が読み直す
            if !p.settings.is_empty() {
                core.emit("plugin-settings", p.settings);
            }
            if !p.data.is_empty() {
                core.emit("plugin-data", p.data);
            }
            // 素材の ID ごとに、変わったあとの値をすべて載せる。ライブラリを切り替えたあとに届いた前のライブラリの素材は送らない
            if !p.filters.is_empty()
                && let Ok(cache) = with_session(core.current(), |s| Ok(s.lib.cache()))
            {
                let paths: Vec<PathBuf> = p.filters.into_iter().collect();
                match cache.item_filters(Some(&paths)) {
                    Ok(f) if !f.is_empty() => core.emit("item-filters", f),
                    Ok(_) => {}
                    Err(e) => log::warn!("絞り込みの値を読めない: {e}"),
                }
            }
            std::thread::sleep(GAP);
        }
    });
}
