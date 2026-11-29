use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::ai::{content, suggest};
use crate::plugin::Manifest;
use crate::plugin::api::{plugin_ids, plugin_places, remove_plugins};
use crate::session::{cache_dir, root_of};
use crate::store;
use crate::{Core, background, settings, thumb};

pub fn cache_usage(core: &Core) -> Result<Usage, String> {
    let root = root_of(core.current())?;
    Ok(usage(&cache_dir(core, &root), &root))
}

pub fn clear_cache(core: &Core, kind: Kind) -> Result<(), String> {
    let root = root_of(core.current())?;
    let unused = match kind {
        Kind::All => unused_plugins_of(core)?,
        _ => Vec::new(),
    };
    close_for_clearing(core)?;
    clear(&cache_dir(core, &root), &root, kind)?;
    remove_plugins(core, unused)
}

/// サムネイルの大きさを変えたときは、作り直すためにサムネイルのキャッシュを消す。
pub fn set_app_settings(core: &Core, s: settings::AppSettings) -> Result<(), String> {
    let before = settings::app_settings(core)?;
    let root = if before.thumb_size != s.thumb_size {
        let root = root_of(core.current())?;
        close_for_clearing(core)?;
        Some(root)
    } else {
        None
    };
    settings::set_app_settings(core, &s)?;
    settings::apply(&s);
    if let Some(root) = root {
        clear(&cache_dir(core, &root), &root, Kind::Thumbs)?;
    }
    Ok(())
}

/// キャッシュを消す前に、裏の仕事を止めて終わるのを待ち、ライブラリを閉じる。
fn close_for_clearing(core: &Core) -> Result<(), String> {
    const LIMIT: std::time::Duration = std::time::Duration::from_secs(60);
    thumb::stop();
    content::stop();
    suggest::stop();
    if !background::wait(LIMIT) {
        return Err("実行中の処理が完了しないため、キャッシュを削除できませんでした".into());
    }
    let closed = core.current().lock().take();
    if let Some(s) = closed {
        s.plugins.stop();
        crate::plugin::commands::stop_resident();
    }
    // 閉じる前に始まったものを待つ。閉じたあとは、新しく始まらない
    if !background::wait(LIMIT) {
        log::warn!("裏の処理が終わらないまま、キャッシュを消す");
    }
    Ok(())
}

pub fn unused_plugins_of(core: &Core) -> Result<Vec<(Unused, PathBuf)>, String> {
    let current = root_of(core.current()).ok();
    let recent = settings::recent(core)?;
    let mut out = Vec::new();
    for (dir, users) in plugin_places(core, current.as_deref(), &recent)? {
        let used: HashSet<String> = users
            .iter()
            .flat_map(|u| {
                plugin_ids(u).unwrap_or_else(|| {
                    recent
                        .iter()
                        .find(|r| &r.path == u)
                        .map(|r| r.plugins.clone())
                        .unwrap_or_default()
                })
            })
            .collect();
        out.extend(unused(&dir, &used));
    }
    out.sort_by(|a, b| a.0.name.cmp(&b.0.name));
    Ok(out)
}

pub fn unused_plugins(core: &Core) -> Result<Vec<Unused>, String> {
    Ok(unused_plugins_of(core)?
        .into_iter()
        .map(|(u, _)| u)
        .collect())
}

pub fn remove_unused_plugins(core: &Core) -> Result<(), String> {
    remove_plugins(core, unused_plugins_of(core)?)
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Library,
    Thumbs,
    All,
}

#[derive(Debug, Clone, Serialize)]
pub struct Usage {
    pub library: u64,
    pub thumbs: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct Unused {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub bytes: u64,
}

fn size_of(path: &Path) -> u64 {
    let Ok(m) = store::symlink_metadata(path) else {
        return 0;
    };
    if !m.is_dir() {
        return m.len();
    }
    store::read_dir(path).map_or(0, |rd| rd.iter().map(|e| size_of(&e.path)).sum())
}

fn library_files(cache: &Path, root: &Path) -> Vec<PathBuf> {
    let main = crate::library::cache::path_for(cache, root);
    let (Some(dir), Some(stem)) = (main.parent(), main.file_stem().and_then(|s| s.to_str())) else {
        return Vec::new();
    };
    let Ok(rd) = store::read_dir(dir) else {
        return Vec::new();
    };
    rd.into_iter()
        .filter(|e| e.name.to_str().is_some_and(|n| n.starts_with(stem)))
        .map(|e| e.path)
        .collect()
}

pub fn usage(cache: &Path, root: &Path) -> Usage {
    Usage {
        library: library_files(cache, root).iter().map(|p| size_of(p)).sum(),
        thumbs: size_of(&crate::thumb::dir_for(cache, root))
            + size_of(&crate::archive::dir_for(cache, root)),
    }
}

fn remove(p: &Path) -> Result<(), String> {
    let r = if store::is_dir(p) {
        store::remove_dir_all(p)
    } else {
        store::remove_file(p)
    };
    match r {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{}: {e}", p.display())),
    }
}

pub fn clear(cache: &Path, root: &Path, kind: Kind) -> Result<(), String> {
    if matches!(kind, Kind::Thumbs | Kind::All) {
        remove(&crate::thumb::dir_for(cache, root))?;
        remove(&crate::archive::dir_for(cache, root))?;
    }
    if matches!(kind, Kind::Library | Kind::All) {
        for p in library_files(cache, root) {
            remove(&p)?;
        }
    }
    Ok(())
}

pub fn unused(dir: &Path, used: &HashSet<String>) -> Vec<(Unused, PathBuf)> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<(Unused, PathBuf)> = rd
        .filter_map(Result::ok)
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let id = e.file_name().into_string().ok()?;
            if id.starts_with('.') || used.contains(&id) {
                return None;
            }
            let path = e.path();
            let m = Manifest::read(&path).ok();
            Some((
                Unused {
                    name: m.as_ref().map_or_else(|| id.clone(), |m| m.name.clone()),
                    version: m.map(|m| m.version),
                    bytes: size_of(&path),
                    id,
                },
                path,
            ))
        })
        .collect();
    out.sort_by(|a, b| a.0.name.cmp(&b.0.name));
    out
}
