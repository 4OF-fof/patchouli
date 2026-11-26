//! コアの library の操作を、画面から呼べるようにする。

use patchouli_core::Core;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use super::{Owned, run};

#[tauri::command]
pub async fn open_library(
    core: State<'_, Core>,
) -> Result<patchouli_core::library::Opened, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::open(&core)).await
}

/// 選んだフォルダを、開くライブラリにする。選ばなかったときは false。
#[tauri::command]
pub async fn choose_library(app: AppHandle, core: State<'_, Core>) -> Result<bool, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("ライブラリのフォルダを選択")
        .blocking_pick_folder()
    else {
        return Ok(false);
    };
    let dir = picked.into_path().map_err(|e| e.to_string())?;
    patchouli_core::library::api::choose_library(&core, &dir)?;
    Ok(true)
}

#[tauri::command]
pub fn checking() -> bool {
    patchouli_core::library::api::checking()
}

/// 保存先を選んでもらって項目を書き出し、書き出した場所を返す。選ぶのをやめたら None。
#[tauri::command]
pub async fn export_items(
    core: State<'_, Core>,
    ids: Vec<String>,
) -> Result<Option<std::path::PathBuf>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::export::export_items(&core, &ids)).await
}

#[tauri::command]
pub async fn inspect_drop(
    core: State<'_, Core>,
    paths: Vec<std::path::PathBuf>,
) -> Result<patchouli_core::library::import::DropInfo, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::inspect_drop(&core, paths)).await
}

#[tauri::command]
pub async fn import_files(
    core: State<'_, Core>,
    paths: Vec<std::path::PathBuf>,
    place: patchouli_core::library::Place,
) -> Result<patchouli_core::library::import::Imported, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::import_files(&core, paths, place)).await
}

#[tauri::command]
pub async fn import_data(
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
) -> Result<patchouli_core::library::StoredItem, String> {
    let raw = Owned::of(&request)?;
    let core = core.inner().clone();
    run(move || raw.with(|r| patchouli_core::library::api::import_data(&core, r))).await
}

#[tauri::command]
pub async fn libraries(
    core: State<'_, Core>,
) -> Result<Vec<patchouli_core::library::api::KnownLibrary>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::libraries(&core)).await
}

#[tauri::command]
pub async fn switch_library(core: State<'_, Core>, path: std::path::PathBuf) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::switch_library(&core, path)).await
}

#[tauri::command]
pub async fn rename_library(
    core: State<'_, Core>,
    name: String,
) -> Result<patchouli_core::library::identity::Identity, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::rename_library(&core, &name)).await
}

#[tauri::command]
pub async fn forget_library(core: State<'_, Core>, path: std::path::PathBuf) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::forget_library(&core, path)).await
}

/// 空のフォルダを選んでもらい、秘匿ライブラリを作って開くライブラリにする。選ばなかったときは false。
#[tauri::command]
pub async fn create_secret_library(
    app: AppHandle,
    core: State<'_, Core>,
    name: String,
    password: String,
    remember: bool,
) -> Result<bool, String> {
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("秘匿ライブラリを作成する空のフォルダを選択")
        .blocking_pick_folder()
    else {
        return Ok(false);
    };
    let dir = picked.into_path().map_err(|e| e.to_string())?;
    let core = core.inner().clone();
    run(move || {
        patchouli_core::library::api::create_secret_library(&core, &dir, &name, &password, remember)
    })
    .await?;
    Ok(true)
}

#[tauri::command]
pub async fn locked_library(core: State<'_, Core>) -> Result<Option<String>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::locked_library(&core)).await
}

#[tauri::command]
pub async fn unlock_library(
    core: State<'_, Core>,
    password: String,
    remember: bool,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::unlock_library(&core, &password, remember)).await
}

#[tauri::command]
pub async fn save_item(
    core: State<'_, Core>,
    id: String,
    patch: patchouli_core::library::ItemPatch,
) -> Result<patchouli_core::library::api::Saved, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::save_item(&core, id, patch)).await
}

#[tauri::command]
pub async fn note_body(core: State<'_, Core>, id: String) -> Result<String, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::note_body(&core, id)).await
}

#[tauri::command]
pub async fn sync_note(
    core: State<'_, Core>,
    id: String,
    base: String,
    body: String,
) -> Result<patchouli_core::library::merge::Synced, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::sync_note(&core, id, base, body)).await
}

#[tauri::command]
pub async fn search_items(
    core: State<'_, Core>,
    query: String,
    chips: Vec<patchouli_core::search::Chip>,
) -> Result<Vec<patchouli_core::search::Hit>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::search_items(&core, query, chips)).await
}

#[tauri::command]
pub async fn move_item(
    core: State<'_, Core>,
    id: String,
    place: patchouli_core::library::Place,
) -> Result<patchouli_core::library::StoredItem, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::move_item(&core, id, place)).await
}

#[tauri::command]
pub async fn rename_item(
    core: State<'_, Core>,
    id: String,
    name: String,
) -> Result<patchouli_core::library::StoredItem, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::rename_item(&core, id, name)).await
}

#[tauri::command]
pub fn note_left(core: State<'_, Core>, id: String) {
    patchouli_core::library::api::note_left(&core, id)
}

#[tauri::command]
pub async fn delete_item(core: State<'_, Core>, id: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::delete_item(&core, id)).await
}

#[tauri::command]
pub async fn save_state(
    core: State<'_, Core>,
    state: patchouli_core::library::LibraryState,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::save_state(&core, state)).await
}

#[tauri::command]
pub async fn tag_history(core: State<'_, Core>) -> Result<Vec<String>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::tag_history(&core)).await
}

#[tauri::command]
pub async fn save_tag_history(core: State<'_, Core>, tags: Vec<String>) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::save_tag_history(&core, tags)).await
}

#[tauri::command]
pub async fn open_history(core: State<'_, Core>) -> Result<Vec<String>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::open_history(&core)).await
}

#[tauri::command]
pub async fn save_open_history(core: State<'_, Core>, ids: Vec<String>) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::save_open_history(&core, ids)).await
}

#[tauri::command]
pub async fn tabs(
    core: State<'_, Core>,
) -> Result<Option<serde_json::Map<String, serde_json::Value>>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::tabs(&core)).await
}

#[tauri::command]
pub async fn save_tabs(
    core: State<'_, Core>,
    tabs: serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::save_tabs(&core, tabs)).await
}

#[tauri::command]
pub async fn create_note(
    core: State<'_, Core>,
    name: String,
    place: patchouli_core::library::Place,
) -> Result<patchouli_core::library::StoredItem, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::create_note(&core, name, place)).await
}

#[tauri::command]
pub async fn create_project(
    core: State<'_, Core>,
    name: String,
) -> Result<patchouli_core::library::StoredProject, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::create_project(&core, name)).await
}

#[tauri::command]
pub async fn create_group(
    core: State<'_, Core>,
    name: String,
    place: patchouli_core::library::Place,
) -> Result<patchouli_core::library::StoredGroup, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::create_group(&core, name, place)).await
}

#[tauri::command]
pub async fn save_project(
    core: State<'_, Core>,
    name: String,
    cover: serde_json::Value,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::save_project(&core, name, cover)).await
}

#[tauri::command]
pub async fn save_tag_cover(
    core: State<'_, Core>,
    tag: String,
    cover: serde_json::Value,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::save_tag_cover(&core, tag, cover)).await
}

#[tauri::command]
pub async fn rename_tag(
    core: State<'_, Core>,
    from: String,
    to: String,
    keep_from: bool,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::rename_tag(&core, from, to, keep_from)).await
}

#[tauri::command]
pub async fn delete_tag_cover(core: State<'_, Core>, tag: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::delete_tag_cover(&core, tag)).await
}

#[tauri::command]
pub async fn rename_project(core: State<'_, Core>, from: String, to: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::rename_project(&core, from, to)).await
}

#[tauri::command]
pub async fn delete_project(core: State<'_, Core>, name: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::delete_project(&core, name)).await
}

#[tauri::command]
pub async fn relink_meta(
    core: State<'_, Core>,
    meta: std::path::PathBuf,
    to: String,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::relink_meta(&core, meta, to)).await
}

#[tauri::command]
pub async fn discard_meta(core: State<'_, Core>, meta: std::path::PathBuf) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::library::api::discard_meta(&core, meta)).await
}
