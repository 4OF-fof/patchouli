pub mod call;
pub mod manage;
pub mod menu;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::Core;
use crate::ai::embed;
use crate::library::{Library, StoredItem};
use crate::ops::Refs;
use crate::plugin::record::{self};
use crate::plugin::{self, Env, ItemInfo, Registry, Runner, TargetFile};
use crate::session::{Current, with_session};
use crate::{settings, tidy};

/// プラグインの置き場。同期するライブラリには入れず、アプリのデータフォルダにライブラリごとに置く。
/// 開発中は、どのライブラリも同じところを使う。
pub fn plugin_dir(core: &Core, root: &Path) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        let _ = (core, root);
        Ok(crate::session::dev_path(
            "PATCHOULI_PLUGIN_DIR",
            "dev-plugins",
        ))
    }
    #[cfg(not(debug_assertions))]
    Ok(plugins_home(core)?.join(format!(
        "{:016x}",
        crate::thumb::fnv(&[root.as_os_str().as_encoded_bytes()])
    )))
}

#[cfg(not(debug_assertions))]
fn plugins_home(core: &Core) -> Result<PathBuf, String> {
    Ok(core.paths().data.join("plugins"))
}

/// ライブラリごとの置き場に置く、どのライブラリのものかの印。
#[cfg(not(debug_assertions))]
const OWNER: &str = ".library";

/// 置き場を作り、どのライブラリのものかを書いておく。
pub fn make_plugin_dir(core: &Core, root: &Path) -> Result<PathBuf, String> {
    let dir = plugin_dir(core, root)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    #[cfg(not(debug_assertions))]
    {
        let owner = dir.join(OWNER);
        if !owner.is_file() {
            std::fs::write(&owner, root.to_string_lossy().as_bytes())
                .map_err(|e| format!("{}: {e}", owner.display()))?;
        }
    }
    Ok(dir)
}

/// 開発用のプラグインの ZIP を広げる置き場。cache はアプリのキャッシュの置き場。
pub fn dev_unpack_dir(cache: &Path) -> PathBuf {
    cache.join("dev-plugins")
}

pub fn dev_places(core: &Core) -> Option<plugin::Dev> {
    let d = settings::developer(core)
        .inspect_err(|e| log::warn!("開発者モードの設定を読めない: {e}"))
        .ok()
        .filter(|d| d.enabled)?;
    Some(plugin::Dev {
        dirs: d.plugin_dirs,
        repos: d.repos,
        unpack: dev_unpack_dir(&core.paths().cache),
    })
}

pub fn plugin_ids(root: &Path) -> Option<Vec<String>> {
    if !root.is_dir() {
        return None;
    }
    let r = record::Record::read(&record::path(root)).ok()?;
    Some(r.plugins.into_keys().collect())
}

pub struct Target {
    pub id: String,
    pub path: PathBuf,
    pub ext: String,
    pub note: bool,
    pub runner: Arc<Mutex<Runner>>,
    pub plugins: Arc<Registry>,
    pub thumbs: PathBuf,
}

impl Target {
    pub fn of(cur: &Current, id: &str) -> Result<Target, String> {
        with_session(cur, |s| s.lib.asset(id).map(|_| ()))?;
        Target::any(cur, id)
    }

    /// ノートも受け取る。右クリックメニューに使う。
    pub fn any(cur: &Current, id: &str) -> Result<Target, String> {
        with_session(cur, |s| {
            let (path, ext, note) = s.lib.file(id)?;
            Ok(Target {
                id: id.to_owned(),
                path: path.to_owned(),
                ext,
                note,
                runner: Arc::clone(&s.runner),
                plugins: Arc::clone(&s.plugins),
                thumbs: s.thumbs.clone(),
            })
        })
    }

    /// プラグインを呼ぶ。ほかの呼び出しが使っているあいだは待たず、新しく作って使う。
    pub fn run<T>(&self, f: impl FnOnce(&mut Runner, &str, &Path) -> T) -> T {
        self.runner(|r| f(r, &self.ext, &self.path))
    }

    pub fn runner<T>(&self, f: impl FnOnce(&mut Runner) -> T) -> T {
        match self.runner.try_lock() {
            Ok(mut r) => f(&mut r),
            Err(_) => f(&mut Runner::new(Arc::clone(&self.plugins))),
        }
    }
}

pub fn targets(cur: &Current, ids: &[String]) -> Result<Vec<Target>, String> {
    ids.iter().map(|id| Target::any(cur, id)).collect()
}

/// targets に渡す項目 1 つ。TargetFile は借りた形なので、持ち主をこれにする。
pub struct Found {
    path: PathBuf,
    ext: String,
    note: bool,
    info: Option<ItemInfo>,
}

impl Found {
    pub fn file(&self) -> TargetFile<'_> {
        TargetFile {
            ext: &self.ext,
            note: self.note,
            path: &self.path,
            info: self.info.clone(),
        }
    }
}

pub fn found(l: &Library, ids: &[String]) -> Result<Vec<Found>, String> {
    let folders = if ids.is_empty() {
        Vec::new()
    } else {
        l.cache().folders().unwrap_or_default()
    };
    let refs = Refs::new(&folders);
    ids.iter()
        .map(|id| {
            let (path, ext, note) = l.file(id)?;
            Ok(Found {
                path: path.to_owned(),
                ext,
                note,
                info: l.stored(id)?.map(|it| info_in(&refs, it)),
            })
        })
        .collect()
}

pub fn info_of(l: &Library, it: StoredItem) -> ItemInfo {
    let folders = if it.folder.is_some() {
        l.cache().folders().unwrap_or_default()
    } else {
        Vec::new()
    };
    info_in(&Refs::new(&folders), it)
}

/// info_of と同じものを、読んでおいたフォルダから作る。
pub fn info_in(refs: &Refs, it: StoredItem) -> ItemInfo {
    let folder = it.folder.map(|id| {
        let name = refs.name(&id).unwrap_or_default().to_owned();
        let path = refs.path(&id);
        (id, name, path)
    });
    ItemInfo {
        id: it.id,
        name: it.name,
        note: it.note,
        folder,
        tags: it.tags,
        memo: it.memo,
        url: it.url,
    }
}

/// library・embed がライブラリを引く窓口。
pub fn env_of(core: &Core, thumbs: &Path) -> Arc<Env> {
    let a = core.clone();
    Arc::new(Env {
        ai: embed::installed() && settings::auto_tag(core).unwrap_or(false),
        thumbs: thumbs.to_owned(),
        info: Arc::new(move |id| {
            with_session(a.current(), |s| {
                Ok(s.lib.stored(id)?.map(|it| info_of(&s.lib, it)))
            })
            .ok()
            .flatten()
        }),
    })
}

/// プラグインの置き場と、そこを使うライブラリ。最近開いたものにないライブラリは、使っていないことにする。
pub fn plugin_places(
    core: &Core,
    current: Option<&Path>,
    recent: &[settings::Recent],
) -> Result<Vec<(PathBuf, Vec<PathBuf>)>, String> {
    #[cfg(debug_assertions)]
    {
        let mut users: Vec<PathBuf> = current.map(Path::to_owned).into_iter().collect();
        users.extend(recent.iter().map(|r| r.path.clone()));
        Ok(vec![(plugin_dir(core, Path::new(""))?, users)])
    }
    #[cfg(not(debug_assertions))]
    {
        let Ok(rd) = std::fs::read_dir(plugins_home(core)?) else {
            return Ok(Vec::new());
        };
        Ok(rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .map(|dir| {
                let owner = std::fs::read_to_string(dir.join(OWNER))
                    .ok()
                    .map(PathBuf::from)
                    .filter(|o| {
                        current == Some(o.as_path()) || recent.iter().any(|r| &r.path == o)
                    });
                (dir, owner.into_iter().collect())
            })
            .collect())
    }
}

pub fn remove_plugins(core: &Core, plugins: Vec<(tidy::Unused, PathBuf)>) -> Result<(), String> {
    let mut gone = Vec::new();
    for (u, path) in plugins {
        std::fs::remove_dir_all(&path).map_err(|e| format!("{}: {e}", u.name))?;
        gone.push(u.id);
        // ライブラリの置き場が印だけになったら、置き場ごと消す
        #[cfg(not(debug_assertions))]
        if let Some(dir) = path.parent()
            && std::fs::read_dir(dir).is_ok_and(|rd| rd.flatten().all(|e| e.file_name() == OWNER))
        {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
    // ダウンロードしたモデルと作業フォルダは、同じプラグインを入れたライブラリがなくなったら消す
    if let Ok(places) = plugin_places(core, None, &[]) {
        for id in gone {
            if !places.iter().any(|(dir, _)| dir.join(&id).is_dir()) {
                plugin::models::forget(&id);
                plugin::commands::forget_work(&id);
            }
        }
    }
    Ok(())
}
