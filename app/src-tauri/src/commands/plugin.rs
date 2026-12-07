//! コアの plugin の操作を、画面から呼べるようにする。

use std::path::PathBuf;

use patchouli_core::Core;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use super::{Owned, run};

/// スクリプトから、コアの操作の一覧にある操作を呼ぶ。
#[tauri::command]
pub async fn run_op(
    app: AppHandle,
    method: String,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    run(move || {
        patchouli_core::ops::check(&patchouli_core::ops::Caller::Script, &method, &params)?;
        crate::remote::ops::call(&app, None, &method, &params)
    })
    .await
}

#[tauri::command]
pub async fn pick_plugin(app: AppHandle) -> Result<Option<PathBuf>, String> {
    run(move || {
        app.dialog()
            .file()
            .set_title("プラグインの ZIP ファイルを選択")
            .add_filter("zip", &["zip"])
            .blocking_pick_file()
            .map(|p| p.into_path().map_err(|e| e.to_string()))
            .transpose()
    })
    .await
}

/// plugin: の URL で、プラグインのファイルを出す。
pub fn plugin_file(
    app: &AppHandle,
    req: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::Manager;
    use tauri::http::{Response, header};
    let found =
        patchouli_core::plugin::api::call::plugin_file(&app.state::<Core>(), req.uri().path());
    let Some((body, mime)) = found else {
        return not_found();
    };
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        // 本体の画面とは origin が違うので、module の script として読めるようにする
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body)
        .unwrap_or_else(|_| not_found())
}

pub fn not_found() -> tauri::http::Response<Vec<u8>> {
    let mut r = tauri::http::Response::new(Vec::new());
    *r.status_mut() = tauri::http::StatusCode::NOT_FOUND;
    r
}

#[tauri::command]
pub async fn item_view(
    core: State<'_, Core>,
    id: String,
) -> Result<Option<patchouli_core::plugin::ViewOut>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::item_view(&core, id)).await
}

#[tauri::command]
pub async fn item_details(
    core: State<'_, Core>,
    id: String,
) -> Result<patchouli_core::plugin::api::call::Details, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::item_details(&core, id)).await
}

#[tauri::command]
pub async fn item_decoded(
    core: State<'_, Core>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::item_decoded(&core, id))
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn plugin_fetch(
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let raw = Owned::of(&request)?;
    let core = core.inner().clone();
    run(move || raw.with(|r| patchouli_core::plugin::api::call::plugin_fetch(&core, r.body)))
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn plugin_read(
    core: State<'_, Core>,
    id: String,
    offset: u64,
    length: u32,
) -> Result<tauri::ipc::Response, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::plugin_read(&core, id, offset, length))
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn plugin_call(
    core: State<'_, Core>,
    id: String,
    plugin: Option<String>,
    method: String,
    args: String,
) -> Result<String, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::plugin_call(&core, id, plugin, method, args))
        .await
}

#[tauri::command]
pub async fn render_code(
    core: State<'_, Core>,
    plugin: String,
    lang: String,
    source: String,
) -> Result<tauri::ipc::Response, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::render_code(&core, plugin, lang, source))
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn page_call(
    core: State<'_, Core>,
    plugin: String,
    method: String,
    args: String,
    items: Vec<String>,
    place: Option<patchouli_core::library::Place>,
) -> Result<String, String> {
    let core = core.inner().clone();
    run(move || {
        patchouli_core::plugin::api::call::page_call(&core, plugin, method, args, items, place)
    })
    .await
}

#[tauri::command]
pub async fn item_inspections(
    core: State<'_, Core>,
    id: String,
) -> Result<Vec<patchouli_core::plugin::inspect::Section>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::item_inspections(&core, id)).await
}

#[tauri::command]
pub async fn item_filters(
    core: State<'_, Core>,
) -> Result<
    std::collections::HashMap<String, Vec<patchouli_core::library::cache::ItemFilter>>,
    String,
> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::item_filters(&core)).await
}

#[tauri::command]
pub async fn start_job(
    core: State<'_, Core>,
    plugin: String,
    name: String,
    args: String,
    place: patchouli_core::library::Place,
    opts: patchouli_core::plugin::jobs::JobOptions,
) -> Result<u64, String> {
    let core = core.inner().clone();
    run(move || {
        patchouli_core::plugin::api::call::start_job(&core, plugin, name, args, place, opts)
    })
    .await
}

#[tauri::command]
pub fn stop_job(core: State<'_, Core>, id: u64) -> Result<(), String> {
    patchouli_core::plugin::api::call::stop_job(&core, id)
}

#[tauri::command]
pub fn jobs() -> Vec<patchouli_core::plugin::jobs::JobStatus> {
    patchouli_core::plugin::api::call::jobs()
}

#[tauri::command]
pub fn plugin_logs(plugin: String) -> Vec<patchouli_core::plugin::logs::LogLine> {
    patchouli_core::plugin::logs::list(&plugin)
}

#[tauri::command]
pub fn clear_plugin_logs(plugin: String) {
    patchouli_core::plugin::logs::clear(&plugin);
}

/// スクリプトの読み込みや描画の失敗を、プラグインのログに残す。
#[tauri::command]
pub fn plugin_log(plugin: String, text: String) {
    patchouli_core::plugin::logs::warn(&plugin, &text);
}

#[tauri::command]
pub async fn plugin_data(
    core: State<'_, Core>,
    plugin: String,
    key: String,
) -> Result<Option<String>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::plugin_data(&core, plugin, key)).await
}

#[tauri::command]
pub async fn set_plugin_data(
    core: State<'_, Core>,
    plugin: String,
    key: String,
    value: Option<String>,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::set_plugin_data(&core, plugin, key, value)).await
}

#[tauri::command]
pub async fn plugin_settings(
    core: State<'_, Core>,
    plugin: String,
) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::plugin_settings(&core, plugin)).await
}

#[tauri::command]
pub async fn plugin_models(
    core: State<'_, Core>,
    plugin: String,
) -> Result<patchouli_core::plugin::models::State, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::plugin_models(&core, plugin)).await
}

#[tauri::command]
pub async fn download_plugin_models(core: State<'_, Core>, plugin: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::call::download_plugin_models(&core, plugin)).await
}

#[tauri::command]
pub fn cancel_plugin_models(plugin: String) {
    patchouli_core::plugin::api::call::cancel_plugin_models(plugin);
}

#[tauri::command]
pub async fn reload_plugins(
    core: State<'_, Core>,
    wait: bool,
) -> Result<patchouli_core::library::Opened, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::reload_plugins(&core, wait)).await
}

#[tauri::command]
pub fn plugin_work() -> patchouli_core::plugin::api::manage::Work {
    patchouli_core::plugin::api::manage::plugin_work()
}

#[tauri::command]
pub fn stop_plugin_work(part: Option<patchouli_core::plugin::Part>) {
    patchouli_core::plugin::api::manage::stop_plugin_work(part)
}

#[tauri::command]
pub fn stop_hooks() {
    patchouli_core::plugin::api::manage::stop_hooks()
}

#[tauri::command]
pub async fn plugins(
    core: State<'_, Core>,
) -> Result<patchouli_core::plugin::PluginReport, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::plugins(&core)).await
}

#[tauri::command]
pub async fn prepare_plugin(
    core: State<'_, Core>,
    source: patchouli_core::plugin::record::Source,
) -> Result<patchouli_core::plugin::api::manage::Prepared, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::prepare_plugin(&core, source)).await
}

#[tauri::command]
pub async fn prepare_update(
    core: State<'_, Core>,
    id: String,
    tag: Option<String>,
) -> Result<patchouli_core::plugin::api::manage::Prepared, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::prepare_update(&core, id, tag)).await
}

#[tauri::command]
pub async fn commit_plugin(core: State<'_, Core>, token: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::commit_plugin(&core, token)).await
}

#[tauri::command]
pub async fn cancel_plugin(core: State<'_, Core>, token: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || {
        patchouli_core::plugin::api::manage::cancel_plugin(&core, token);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn plugin_latest(core: State<'_, Core>, id: String) -> Result<String, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::plugin_latest(&core, id)).await
}

#[tauri::command]
pub async fn set_plugin_prerelease(
    core: State<'_, Core>,
    id: String,
    prerelease: bool,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::set_plugin_prerelease(&core, id, prerelease))
        .await
}

#[tauri::command]
pub async fn set_plugin_enabled(
    core: State<'_, Core>,
    id: String,
    dev: bool,
    enabled: bool,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::set_plugin_enabled(&core, id, dev, enabled))
        .await
}

#[tauri::command]
pub async fn remove_plugin(core: State<'_, Core>, id: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::remove_plugin(&core, id)).await
}

#[tauri::command]
pub async fn set_plugin_setting(
    core: State<'_, Core>,
    id: String,
    key: String,
    value: serde_json::Value,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::set_plugin_setting(&core, id, key, value))
        .await
}

#[tauri::command]
pub async fn set_plugin_choice(
    core: State<'_, Core>,
    kind: patchouli_core::plugin::Slot,
    value: String,
    plugin: Option<String>,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::manage::set_plugin_choice(&core, kind, value, plugin))
        .await
}

#[tauri::command]
pub async fn export_data(
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<std::path::PathBuf>, String> {
    let raw = Owned::of(&request)?;
    let core = core.inner().clone();
    run(move || raw.with(|r| patchouli_core::plugin::api::menu::export_data(&core, r))).await
}

#[tauri::command]
pub async fn item_menu(
    core: State<'_, Core>,
    ids: Vec<String>,
) -> Result<Vec<patchouli_core::plugin::api::menu::MenuGroup>, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::menu::item_menu(&core, ids)).await
}

#[tauri::command]
pub async fn run_item_menu(
    core: State<'_, Core>,
    ids: Vec<String>,
    plugin: String,
    entry: String,
) -> Result<patchouli_core::plugin::api::menu::MenuDone, String> {
    let core = core.inner().clone();
    run(move || patchouli_core::plugin::api::menu::run_item_menu(&core, ids, plugin, entry)).await
}
