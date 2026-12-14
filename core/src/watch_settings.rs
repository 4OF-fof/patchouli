//! settings.json を外で書き換えたら読み直す。監視は OS の知らせで動かし、定期的には見ない。

use std::sync::mpsc;
use std::time::Duration;

use notify::{RecursiveMode, Watcher};
use patchouli_core::{Core, settings};
use patchouli_proto::event;
use serde_json::Value;

use crate::{grants, logger, startup};

/// 書き込みが続くあいだは待つ長さ。
const SETTLE: Duration = Duration::from_millis(300);

/// 外で書き換えた設定を読み直す。効かせることと知らせは、SETTINGS_CHANGED を受けた PipeHost が行う。
fn changed(core: &Core) {
    settings::reload(core);
    grants::load(core);
    core.whole().emit(event::SETTINGS_CHANGED, Value::Null);
}

/// 設定が変わったときに、コアの外側の処理に効かせる。
pub fn apply() {
    logger::set_level(settings::log_debug());
    startup::sync();
}

pub fn start(core: &Core) {
    let file = settings::file(core);
    let Some(dir) = file.parent().map(|d| d.to_owned()) else {
        return;
    };
    let _ = std::fs::create_dir_all(&dir);
    let (tx, rx) = mpsc::channel();
    let mut watcher = match notify::recommended_watcher(move |e: notify::Result<notify::Event>| {
        if let Ok(e) = e {
            let _ = tx.send(e);
        }
    }) {
        Ok(w) => w,
        Err(e) => {
            log::warn!("設定の監視を始められない: {e}");
            return;
        }
    };
    if let Err(e) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
        log::warn!("設定の監視を始められない: {e}");
        return;
    }
    let core = core.clone();
    let _ = std::thread::Builder::new()
        .name("watch-settings".into())
        .spawn(move || {
            let _watcher = watcher;
            while let Ok(e) = rx.recv() {
                if !e.paths.iter().any(|p| p == &file) {
                    continue;
                }
                while rx.recv_timeout(SETTLE).is_ok() {}
                if settings::written_by_core(&core) {
                    continue;
                }
                log::info!("設定が外で書き換えられたので読み直す");
                changed(&core);
            }
        });
}
