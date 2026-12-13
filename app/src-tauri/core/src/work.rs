//! コアの裏の処理の一覧。コアの窓に進み具合を見せ、止める・やり直すを受ける。
//! アプリからの頼み（work.request）は優先度に入れ、待っている処理のうち頼まれた項目を先にする。

use std::sync::{Mutex, PoisonError};

use serde_json::{Value, json};

use crate::Core;
use crate::plugin::Part;
use crate::plugin::api::manage::{plugin_work, stop_hooks, stop_plugin_work};

/// 頼まれた項目。high は開いている素材として、そのほかは見えている素材として扱う。
static ASKED: Mutex<(Vec<String>, Vec<String>)> = Mutex::new((Vec::new(), Vec::new()));

/// ids を先に処理するよう頼む。前の頼みは置き換える。
pub fn request(_core: &Core, ids: &[String], high: bool) {
    let mut a = ASKED.lock().unwrap_or_else(PoisonError::into_inner);
    if high {
        a.0 = ids.to_vec();
        crate::priority::set_opened(a.0.clone());
    } else {
        a.1 = ids.to_vec();
        crate::priority::set_seen(a.1.clone());
    }
}

/// 待っているか動いている処理の数。
pub fn pending() -> usize {
    let v = snapshot();
    ["thumbnails", "waveforms", "inspections", "hooks"]
        .iter()
        .map(|k| v[k].as_array().map_or(0, Vec::len))
        .sum::<usize>()
        + usize::from(v["checking"].as_bool() == Some(true))
}

/// 処理の種類ごとの、待っているか動いている項目の ID。
pub fn snapshot() -> Value {
    serde_json::to_value(plugin_work()).unwrap_or_else(|_| json!({}))
}

/// 種類 id の処理を止める。thumbnails・waveforms・inspections・hooks。
pub fn cancel(_core: &Core, id: &str) -> Result<(), String> {
    match id {
        "thumbnails" => stop_plugin_work(Some(Part::Thumbnail)),
        "waveforms" => stop_plugin_work(Some(Part::Waveform)),
        "inspections" => stop_plugin_work(Some(Part::Inspect)),
        "hooks" => stop_hooks(),
        _ => return Err(format!("処理「{id}」はありません")),
    }
    crate::news::work_changed();
    Ok(())
}

/// 種類 id の処理を、開いているライブラリのすべてでやり直す。
pub fn retry(core: &Core, id: &str) -> Result<(), String> {
    match id {
        "thumbnails" | "waveforms" | "inspections" => {
            for at in core.libraries() {
                crate::plugin::api::manage::reload_plugins(&at, true)?;
            }
            Ok(())
        }
        _ => Err(format!("処理「{id}」はやり直せません")),
    }
}
