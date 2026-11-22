//! コアの archive の操作を、画面から呼べるようにする。

use patchouli_core::Core;
use tauri::State;

use super::{Owned, run};

#[tauri::command]
pub async fn archive_entries(
    core: State<'_, Core>,
    id: String,
    job: u32,
) -> Result<Vec<patchouli_core::archive::api::Listed>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::archive::api::archive_entries(&core, id, job)).await
}

#[tauri::command]
pub async fn archive_extract(
    core: State<'_, Core>,
    id: String,
    path: String,
    job: u32,
) -> Result<patchouli_core::archive::api::Extracted, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::archive::api::archive_extract(&core, id, path, job)).await
}

#[tauri::command]
pub async fn archive_text(
    core: State<'_, Core>,
    id: String,
    path: String,
) -> Result<String, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::archive::api::archive_text(&core, id, path)).await
}

#[tauri::command]
pub async fn archive_waveform(
    core: State<'_, Core>,
    id: String,
    path: String,
) -> Result<tauri::ipc::Response, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::archive::api::archive_waveform(&core, id, path))
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn archive_thumbs(
    core: State<'_, Core>,
    id: String,
    paths: Vec<String>,
    job: u32,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::archive::api::archive_thumbs(&core, id, paths, job)).await
}

#[tauri::command]
pub async fn archive_put_thumb(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let raw = Owned::of(&request)?;
    run(move || raw.with(patchouli_core::archive::api::archive_put_thumb)).await
}

#[tauri::command]
pub async fn archive_put_wave(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let raw = Owned::of(&request)?;
    run(move || raw.with(patchouli_core::archive::api::archive_put_wave)).await
}

#[tauri::command]
pub fn archive_source_done(job: u32, none: bool) {
    patchouli_core::archive::api::archive_source_done(job, none)
}

#[tauri::command]
pub fn archive_stop(job: u32) {
    patchouli_core::archive::api::archive_stop(job)
}
