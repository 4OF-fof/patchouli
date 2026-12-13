//! 裏の処理・ログ・プラグインの設定とデータ・素材の絞り込みの値の変化の知らせ。変わったところで呼ぶと、知らせる係が間を空けてまとめて画面に知らせる。

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use crate::Core;

use crate::session::with_session;

/// 続けて変わったときに知らせる間隔。
const GAP: Duration = Duration::from_millis(250);

struct Pending {
    work: bool,
    logs: BTreeSet<String>,
    settings: BTreeSet<String>,
    data: BTreeMap<String, BTreeSet<String>>,
    filters: BTreeSet<String>,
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

/// id の素材の、プラグインの details と inspect が付けた絞り込みの値が変わった。
pub fn filters_changed(id: &str) {
    pending().filters.insert(id.to_owned());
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
            // ライブラリごとに、そのライブラリの分だけを知らせる。開いているライブラリがなければ、空のものを知らせる
            if p.work {
                crate::work::track(&core);
                let libraries = core.libraries();
                if libraries.is_empty() {
                    core.emit(patchouli_proto::event::WORK, crate::work::snapshot(&core));
                }
                for at in libraries {
                    at.emit(patchouli_proto::event::WORK, crate::work::snapshot(&at));
                }
            }
            // 値は載せない。設定には secret の値も含むため、受け取ったものが読み直す
            if !p.logs.is_empty() || !p.settings.is_empty() || !p.data.is_empty() {
                core.emit(
                    patchouli_proto::event::PLUGINS_CHANGED,
                    serde_json::json!({ "logs": p.logs, "settings": p.settings, "data": p.data }),
                );
            }
            // 素材の ID ごとに、変わったあとの値をすべて載せる
            if !p.filters.is_empty() {
                let ids: Vec<String> = p.filters.into_iter().collect();
                for at in core.libraries() {
                    let Ok(cache) = with_session(at.current(), |s| Ok(s.lib.cache())) else {
                        continue;
                    };
                    match cache.item_filters(Some(&ids)) {
                        Ok(f) if !f.is_empty() => at.emit(
                            patchouli_proto::event::LIBRARY_CHANGED,
                            serde_json::json!({ "filters": f }),
                        ),
                        Ok(_) => {}
                        Err(e) => log::warn!("絞り込みの値を読めない: {e}"),
                    }
                }
            }
            std::thread::sleep(GAP);
        }
    });
}
