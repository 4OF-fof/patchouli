//! コアから画面への知らせと頼みを、Tauri で受ける。

use std::path::{Path, PathBuf};

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::DialogExt;

pub struct TauriHost(pub AppHandle);

impl patchouli_core::Host for TauriHost {
    fn emit(&self, event: &str, payload: Value) {
        if let Err(e) = self.0.emit(event, payload) {
            log::warn!("画面に知らせられない（{event}）: {e}");
        }
    }

    fn allow_dir(&self, dir: &Path) -> Result<(), String> {
        self.0
            .asset_protocol_scope()
            .allow_directory(dir, true)
            .map_err(|e| e.to_string())
    }

    fn save_file(&self, name: &str) -> Option<PathBuf> {
        let mut dialog = self
            .0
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
