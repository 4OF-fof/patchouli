use std::path::PathBuf;

use patchouli_core::session::with;
use patchouli_core::{Core, plugin, settings, store, tidy};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use super::run;
use crate::shell::{ghost, os, web};

#[tauri::command]
pub async fn developer(core: State<'_, Core>) -> Result<settings::Developer, String> {
    let core = core.inner().clone();
    run(move || settings::developer(&core)).await
}

#[tauri::command]
pub async fn set_developer(
    core: State<'_, Core>,
    developer: settings::Developer,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || settings::set_developer(&core, &developer)).await
}

#[tauri::command]
pub async fn set_window_background(core: State<'_, Core>, color: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || settings::set_window_background(&core, &color)).await
}

#[tauri::command]
pub async fn app_settings(core: State<'_, Core>) -> Result<settings::AppSettings, String> {
    let core = core.inner().clone();
    run(move || settings::app_settings(&core)).await
}

#[tauri::command]
pub async fn set_app_settings(
    core: State<'_, Core>,
    settings: settings::AppSettings,
) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || tidy::set_app_settings(&core, settings)).await
}

#[tauri::command]
pub async fn cache_usage(core: State<'_, Core>) -> Result<tidy::Usage, String> {
    let core = core.inner().clone();
    run(move || tidy::cache_usage(&core)).await
}

#[tauri::command]
pub async fn clear_cache(core: State<'_, Core>, kind: tidy::Kind) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || tidy::clear_cache(&core, kind)).await
}

#[tauri::command]
pub async fn unused_plugins(core: State<'_, Core>) -> Result<Vec<tidy::Unused>, String> {
    let core = core.inner().clone();
    run(move || tidy::unused_plugins(&core)).await
}

#[tauri::command]
pub async fn remove_unused_plugins(core: State<'_, Core>) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || tidy::remove_unused_plugins(&core)).await
}

#[tauri::command]
pub async fn pick_command(app: tauri::AppHandle, name: String) -> Result<Option<PathBuf>, String> {
    run(move || {
        app.dialog()
            .file()
            .set_title(format!("{name} の場所を選択"))
            .blocking_pick_file()
            .map(|p| p.into_path().map_err(|e| e.to_string()))
            .transpose()
    })
    .await
}

#[tauri::command]
pub async fn pick_dev_path(app: tauri::AppHandle, repo: bool) -> Result<Option<PathBuf>, String> {
    let title = if repo {
        "プラグインリポジトリを選択"
    } else {
        "開発用プラグインフォルダを選択"
    };
    run(move || {
        let Some(p) = app.dialog().file().set_title(title).blocking_pick_folder() else {
            return Ok(None);
        };
        let p = p.into_path().map_err(|e| e.to_string())?;
        if repo && !p.join(plugin::MANIFEST).is_file() {
            return Err(format!(
                "{}: {} が見つかりません",
                p.display(),
                plugin::MANIFEST
            ));
        }
        Ok(Some(p))
    })
    .await
}

#[tauri::command]
pub async fn reveal_item(core: State<'_, Core>, id: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || {
        let path = with(core.current(), |l| Ok(l.path(&id)?.to_owned()))?;
        if store::sealed(&path) {
            return Err("秘匿ライブラリのファイルは保存先のフォルダを開けません".into());
        }
        os::reveal(&path)
    })
    .await
}

#[tauri::command]
pub async fn open_item_default(core: State<'_, Core>, id: String) -> Result<(), String> {
    let core = core.inner().clone();
    run(move || {
        let path = with(core.current(), |l| {
            let (path, ext, _) = l.file(&id)?;
            if l.is_extracted(&id) && patchouli_core::archive::is_executable(&ext) {
                return Err("アーカイブ内の実行形式のファイルは開けません".into());
            }
            Ok(path.to_owned())
        })?;
        if store::sealed(&path) {
            return Err("秘匿ライブラリのファイルは既定のアプリで開けません".into());
        }
        os::open(&path)
    })
    .await
}

#[tauri::command]
pub async fn item_path(core: State<'_, Core>, id: String) -> Result<PathBuf, String> {
    let core = core.inner().clone();
    run(move || {
        let path = with(core.current(), |l| Ok(l.path(&id)?.to_owned()))?;
        if store::sealed(&path) {
            return Err("秘匿ライブラリのファイルのパスはコピーできません".into());
        }
        Ok(path)
    })
    .await
}

#[tauri::command]
pub async fn open_url(url: String) -> Result<(), String> {
    os::open_url(&patchouli_core::net::parse(&url)?)
}

#[tauri::command]
pub async fn browser_show(
    app: tauri::AppHandle,
    pages: State<'_, web::Pages>,
    key: String,
    url: String,
    bounds: web::Bounds,
) -> Result<(), String> {
    web::show(&app, &pages, &key, &url, bounds)
}

#[tauri::command]
pub async fn browser_go(app: tauri::AppHandle, key: String, to: web::Go) -> Result<(), String> {
    web::go(&app, &key, to)
}

#[tauri::command]
pub async fn browser_layer(app: tauri::AppHandle, layers: Vec<web::Layer>) -> Result<(), String> {
    web::layer(&app, layers)
}

#[tauri::command]
pub async fn browser_shade(
    app: tauri::AppHandle,
    key: String,
    color: Option<String>,
) -> Result<(), String> {
    web::shade(&app, &key, color.as_deref())
}

#[tauri::command]
pub async fn browser_pointer(app: tauri::AppHandle) -> Result<Option<web::Point>, String> {
    web::pointer(&app)
}

#[tauri::command]
pub async fn browser_hide(app: tauri::AppHandle, key: String) -> Result<(), String> {
    web::hide(&app, &key)
}

#[tauri::command]
pub async fn browser_close(
    app: tauri::AppHandle,
    pages: State<'_, web::Pages>,
    key: String,
) -> Result<(), String> {
    web::close(&app, &pages, &key)
}

#[tauri::command]
pub async fn browser_close_all(
    app: tauri::AppHandle,
    pages: State<'_, web::Pages>,
) -> Result<(), String> {
    web::close_all(&app, &pages)
}

#[tauri::command]
pub async fn ghost_show(
    app: tauri::AppHandle,
    page: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<(), String> {
    ghost::show(&app, &page, x, y, w, h)
        .inspect_err(|e| log::warn!("つかんだタブの写しの窓を出せない: {e}"))
}

#[tauri::command]
pub async fn ghost_move(app: tauri::AppHandle, x: f64, y: f64) -> Result<(), String> {
    ghost::place(&app, x, y)
}

#[tauri::command]
pub async fn ghost_hide(app: tauri::AppHandle) -> Result<(), String> {
    ghost::hide(&app)
}
