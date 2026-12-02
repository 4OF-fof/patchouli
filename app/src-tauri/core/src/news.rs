//! 裏で変わり続ける状態の知らせ。変わったところで呼ぶと、知らせる係が間を空けてまとめて画面に知らせる。

use std::collections::BTreeSet;
use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use crate::Core;
use crate::plugin::api::manage::plugin_work;

/// 続けて変わったときに知らせる間隔。
const GAP: Duration = Duration::from_millis(250);

struct Pending {
    work: bool,
    logs: BTreeSet<String>,
}

static PENDING: Mutex<Pending> = Mutex::new(Pending {
    work: false,
    logs: BTreeSet::new(),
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

/// 知らせる係を始める。Core を作るときに 1 回呼ぶ。
pub(crate) fn start(core: Core) {
    std::thread::spawn(move || {
        loop {
            let (work, logs) = {
                let mut p = pending();
                while !p.work && p.logs.is_empty() {
                    p = WAKE.wait(p).unwrap_or_else(PoisonError::into_inner);
                }
                (std::mem::take(&mut p.work), std::mem::take(&mut p.logs))
            };
            if work {
                core.emit("work", plugin_work());
            }
            if !logs.is_empty() {
                core.emit("plugin-logs", logs);
            }
            std::thread::sleep(GAP);
        }
    });
}
