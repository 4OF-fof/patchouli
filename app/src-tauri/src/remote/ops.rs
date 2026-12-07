//! 外から頼まれた操作。権限は確かめてある。窓を扱うものだけをここで行い、ほかはコアに渡す。

use std::path::Path;

use patchouli_core::Core;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::host;
use crate::shell::tray;

/// root は操作するライブラリ。None なら開いているもの。
pub fn call(
    app: &AppHandle,
    root: Option<&Path>,
    method: &str,
    p: &Value,
) -> Result<Value, String> {
    match method {
        "app.show" => show(app, root, p),
        "app.quit" => {
            tray::quit(app);
            Ok(Value::Null)
        }
        _ => patchouli_core::ops::run(&app.state::<Core>(), root, method, p),
    }
}

/// 窓を出し、id があればその素材かノートを開くよう画面に知らせる。窓をこれから作るときは、画面が待ち受けてから届く。
fn show(app: &AppHandle, root: Option<&Path>, p: &Value) -> Result<Value, String> {
    let id = patchouli_core::ops::opt_text(p, "id");
    if let Some(id) = &id {
        patchouli_core::ops::exists(&app.state::<Core>(), root, id)?;
    }
    tray::show_main(app);
    if let Some(id) = id {
        host::tell(app, "remote-open", id);
    }
    Ok(Value::Null)
}
