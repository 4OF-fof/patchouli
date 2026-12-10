//! コアから画面への知らせと頼みを、Tauri で受ける。

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::shell::web::MAIN;

pub struct TauriHost {
    app: AppHandle,
    held: Held,
}

impl TauriHost {
    pub fn new(app: AppHandle, held: Held) -> Self {
        Self { app, held }
    }
}

/// 画面への知らせ。窓を作り始めてから画面が待ち受けるまで（ライブラリを開くまで）は溜めておき、あとでまとめて渡す。
/// 窓より先にライブラリを開き始めるときと、窓を作りながら外から頼まれたときと、画面を読み込み直すときに使う。
#[derive(Clone, Default)]
pub struct Held(Arc<Mutex<Option<Events>>>);

type Events = Vec<(String, Value)>;

impl Held {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Events>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// これからの知らせを、画面が待ち受けるまで溜める。
    pub fn hold(&self) {
        self.lock().get_or_insert_with(Vec::new);
    }

    /// 溜めた知らせを渡し、これからの知らせはそのまま渡す。
    /// 渡すあいだはロックを放し、そのあいだの知らせは順番が入れ替わらないよう溜めて、続けて渡す。
    pub fn release(&self, app: &AppHandle) {
        loop {
            let events = {
                let mut held = self.lock();
                match held.take() {
                    Some(events) if !events.is_empty() => {
                        *held = Some(Vec::new());
                        events
                    }
                    _ => return,
                }
            };
            for (event, payload) in events {
                send(app, &event, payload);
            }
        }
    }

    fn tell(&self, app: &AppHandle, event: &str, payload: Value) {
        let mut held = self.lock();
        match held.as_mut() {
            Some(held) => held.push((event.to_owned(), payload)),
            None => {
                drop(held);
                send(app, event, payload);
            }
        }
    }
}

fn send(app: &AppHandle, event: &str, payload: Value) {
    if let Err(e) = app.emit_to(MAIN, event, payload) {
        log::warn!("画面に知らせられない（{event}）: {e}");
    }
}

/// 画面に知らせる。画面がまだ待ち受けていなければ、待ち受けるまで溜める。
pub fn tell(app: &AppHandle, event: &str, payload: impl Serialize) {
    match serde_json::to_value(payload) {
        Ok(v) => app.state::<Held>().tell(app, event, v),
        Err(e) => log::warn!("画面への知らせを作れない（{event}）: {e}"),
    }
}

impl patchouli_core::Host for TauriHost {
    fn emit(&self, event: &str, payload: Value) {
        self.held.tell(&self.app, event, payload);
    }

    fn allow_dir(&self, dir: &Path) -> Result<(), String> {
        self.app
            .asset_protocol_scope()
            .allow_directory(dir, true)
            .map_err(|e| e.to_string())
    }

    fn save_file(&self, name: &str) -> Option<PathBuf> {
        let mut dialog = self
            .app
            .dialog()
            .file()
            .set_title("書き出し先を選択")
            .set_file_name(name);
        if let Some(ext) = Path::new(name).extension().and_then(|x| x.to_str()) {
            dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
        }
        dialog.blocking_save_file()?.into_path().ok()
    }
}
