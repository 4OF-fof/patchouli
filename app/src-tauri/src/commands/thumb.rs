//! コアの thumb の操作を、画面から呼べるようにする。

use patchouli_core::Core;
use patchouli_core::thumb::api::Applied;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use super::run;

#[tauri::command]
pub async fn pick_custom_thumb(
    app: AppHandle,
    core: State<'_, Core>,
    id: String,
) -> Result<Option<Applied>, String> {
    let core = core.inner().clone();
    run(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .set_title("サムネイルの画像を選択")
            .add_filter("画像", &["png", "jpg", "jpeg", "webp", "gif", "bmp"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|e| e.to_string())?;
        patchouli_core::thumb::api::pick_custom_thumb(&core, id, &path).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn paste_custom_thumb(
    core: State<'_, Core>,
    id: String,
) -> Result<patchouli_core::thumb::api::Applied, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::thumb::api::paste_custom_thumb(&core, id)).await
}

#[tauri::command]
pub async fn clear_custom_thumb(core: State<'_, Core>, id: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::thumb::api::clear_custom_thumb(&core, id)).await
}

#[tauri::command]
pub async fn waveform(core: State<'_, Core>, id: String) -> Result<tauri::ipc::Response, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::thumb::api::waveform(&core, id))
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn link_page(url: String) -> Result<patchouli_core::link::Page, String> {
    run(move || patchouli_core::thumb::api::link_page(url)).await
}

#[tauri::command]
pub async fn link_thumbnail(
    core: State<'_, Core>,
    url: String,
) -> Result<tauri::ipc::Response, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::thumb::api::link_thumbnail(&core, url))
        .await
        .map(tauri::ipc::Response::new)
}
