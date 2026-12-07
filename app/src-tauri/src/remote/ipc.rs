use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

use crate::commands::run;
use crate::remote::clients::{self, Ask};
use crate::remote::proto::HOST;
use crate::remote::setup;
use patchouli_core::Core;
use patchouli_core::library::api as libraries;
use patchouli_core::settings::{self, RemoteClient};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillPlace {
    dir: PathBuf,
    installed: bool,
    /// 候補として出す場所か。ほかは利用者が選択したフォルダ
    suggested: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteStatus {
    /// アプリと一緒に入れた CLI。見つからなければ None
    cli: Option<PathBuf>,
    /// PATH に置くコマンド
    command: PathBuf,
    path: bool,
    host: &'static str,
    skills: Vec<SkillPlace>,
    extensions: Vec<String>,
    clients: Vec<RemoteClient>,
    /// CLI の既定のライブラリの ID
    library: Option<String>,
    /// CLI の既定にできるライブラリ
    libraries: Vec<LibraryChoice>,
}

#[derive(Serialize)]
pub(crate) struct LibraryChoice {
    id: String,
    name: String,
}

#[tauri::command]
pub(crate) async fn remote_status(app: AppHandle) -> Result<RemoteStatus, String> {
    run(move || status(&app)).await
}

fn status(app: &AppHandle) -> Result<RemoteStatus, String> {
    let r = settings::remote(&app.state::<Core>())?;
    let suggested = setup::skill_candidates(app)?;
    let mut skills: Vec<SkillPlace> = suggested
        .iter()
        .map(|d| SkillPlace {
            installed: setup::skill_installed(d),
            dir: d.clone(),
            suggested: true,
        })
        .collect();
    for d in r.skills.iter().filter(|d| !suggested.contains(d)) {
        skills.push(SkillPlace {
            installed: setup::skill_installed(d),
            dir: d.clone(),
            suggested: false,
        });
    }
    let mut clients = r.clients;
    clients.sort_by(|a, b| b.last.total_cmp(&a.last));
    Ok(RemoteStatus {
        cli: setup::cli(),
        command: setup::command(app)?,
        path: r.path,
        host: HOST,
        skills,
        extensions: r.extensions,
        clients,
        library: r.library,
        // 秘匿ライブラリは CLI からは指定できないので、既定の候補に出さない
        libraries: libraries::libraries(&app.state::<Core>())?
            .into_iter()
            .filter(|l| !l.secret)
            .filter_map(|l| {
                Some(LibraryChoice {
                    id: l.id?,
                    name: l.name,
                })
            })
            .collect(),
    })
}

#[tauri::command]
pub(crate) async fn set_remote_library(app: AppHandle, id: Option<String>) -> Result<(), String> {
    run(move || {
        settings::update_remote(&app.state::<Core>(), |r| {
            r.library = id;
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn set_remote_path(app: AppHandle, on: bool) -> Result<(), String> {
    run(move || setup::set_path(&app, on)).await
}

#[tauri::command]
pub(crate) async fn install_skill(app: AppHandle, dir: PathBuf) -> Result<(), String> {
    run(move || setup::install_skill(&app, &dir)).await
}

#[tauri::command]
pub(crate) async fn remove_skill(app: AppHandle, dir: PathBuf) -> Result<(), String> {
    run(move || setup::remove_skill(&app, &dir)).await
}

#[tauri::command]
pub(crate) async fn pick_skill_dir(app: AppHandle) -> Result<Option<PathBuf>, String> {
    run(move || {
        app.dialog()
            .file()
            .set_title("skill をインストールするフォルダを選択")
            .blocking_pick_folder()
            .map(|p| p.into_path().map_err(|e| e.to_string()))
            .transpose()
    })
    .await
}

#[tauri::command]
pub(crate) async fn add_extension(app: AppHandle, id: String) -> Result<(), String> {
    let id = id.trim().to_owned();
    if !setup::valid_extension(&id) {
        return Err(format!("「{id}」は拡張機能の ID として使用できません"));
    }
    run(move || {
        settings::update_remote(&app.state::<Core>(), |r| {
            if !r.extensions.contains(&id) {
                r.extensions.push(id.clone());
            }
            Ok(())
        })?;
        setup::write_hosts(&app)
    })
    .await
}

#[tauri::command]
pub(crate) async fn remove_extension(app: AppHandle, id: String) -> Result<(), String> {
    run(move || {
        settings::update_remote(&app.state::<Core>(), |r| {
            r.extensions.retain(|x| x != &id);
            r.clients.retain(|c| c.key != format!("extension:{id}"));
            Ok(())
        })?;
        setup::write_hosts(&app)
    })
    .await
}

#[tauri::command]
pub(crate) async fn set_remote_client(
    app: AppHandle,
    key: String,
    allowed: bool,
    permissions: Vec<String>,
) -> Result<(), String> {
    run(move || {
        settings::update_remote(&app.state::<Core>(), |r| {
            let c = r
                .clients
                .iter_mut()
                .find(|c| c.key == key)
                .ok_or_else(|| format!("接続先「{key}」が見つかりません"))?;
            c.allowed = allowed;
            c.permissions = clients::known_permissions(permissions);
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn forget_remote_client(app: AppHandle, key: String) -> Result<(), String> {
    run(move || {
        settings::update_remote(&app.state::<Core>(), |r| {
            r.clients.retain(|c| c.key != key);
            Ok(())
        })
    })
    .await
}

#[tauri::command]
pub(crate) fn remote_asks() -> Vec<Ask> {
    clients::pending()
}

#[tauri::command]
pub(crate) fn answer_remote(id: u64, permissions: Option<Vec<String>>) {
    clients::answer(id, permissions);
}
