//! コアの ai の操作を、画面から呼べるようにする。

use patchouli_core::Core;
use tauri::State;

use super::run;

#[tauri::command]
pub async fn auto_tag(core: State<'_, Core>) -> Result<patchouli_core::ai::api::AutoTag, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::auto_tag(&core)).await
}

#[tauri::command]
pub async fn set_auto_tag(core: State<'_, Core>, on: bool) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::set_auto_tag(&core, on)).await
}

#[tauri::command]
pub fn cancel_auto_tag_download() {
    patchouli_core::ai::api::cancel_auto_tag_download()
}

#[tauri::command]
pub async fn set_tag_suggest(
    core: State<'_, Core>,
    mode: patchouli_core::settings::TagSuggest,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::set_tag_suggest(&core, mode)).await
}

#[tauri::command]
pub async fn set_content_search(core: State<'_, Core>, on: bool) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::set_content_search(&core, on)).await
}

#[tauri::command]
pub async fn prepare_content_search(core: State<'_, Core>) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::prepare_content_search(&core)).await
}

#[tauri::command]
pub async fn search_content(
    core: State<'_, Core>,
    query: String,
) -> Result<Vec<patchouli_core::ai::search::Hit>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::search_content(&core, query)).await
}

#[tauri::command]
pub async fn near_items(
    core: State<'_, Core>,
    id: String,
) -> Result<Vec<patchouli_core::ai::search::Hit>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::near_items(&core, id)).await
}

#[tauri::command]
pub async fn record_tags(
    core: State<'_, Core>,
    item: String,
    chosen: Vec<String>,
    rejected: Vec<String>,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::record_tags(&core, item, chosen, rejected)).await
}

#[tauri::command]
pub async fn undo_tags(core: State<'_, Core>, item: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::ai::api::undo_tags(&core, item)).await
}

#[tauri::command]
pub async fn suggest_tags(id: String) -> Result<Vec<String>, String> {
    run(move || Ok(patchouli_core::ai::api::suggest_tags(id))).await
}
