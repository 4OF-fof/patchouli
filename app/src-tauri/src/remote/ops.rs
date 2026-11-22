//! 外から頼まれた操作。権限は確かめてある。窓を扱うものだけをここで行い、ほかはコアに渡す。

use std::sync::Mutex;

use patchouli_core::Core;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::shell::{tray, web};

pub fn call(app: &AppHandle, method: &str, p: &Value) -> Result<Value, String> {
    match method {
        "app.show" => show(app, p),
        "app.quit" => {
            tray::quit(app);
            Ok(Value::Null)
        }
        _ => patchouli_core::ops::run(&app.state::<Core>(), method, p),
    }
}

/// 開くよう頼まれた素材かノート。窓をこれから作るときは、画面ができてから受け取る。
static OPEN: Mutex<Option<String>> = Mutex::new(None);

pub fn take_open() -> Option<String> {
    OPEN.lock().unwrap_or_else(|e| e.into_inner()).take()
}

fn show(app: &AppHandle, p: &Value) -> Result<Value, String> {
    if let Some(id) = patchouli_core::ops::opt_text(p, "id") {
        patchouli_core::ops::exists(&app.state::<Core>(), &id)?;
        *OPEN.lock().unwrap_or_else(|e| e.into_inner()) = Some(id);
        let _ = app.emit_to(web::MAIN, "remote-open", ());
    }
    tray::show_main(app);
    Ok(Value::Null)
}
