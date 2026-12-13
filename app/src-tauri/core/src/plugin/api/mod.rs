pub mod call;
pub mod manage;
pub mod menu;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::Core;
use crate::ai::embed;
use crate::library::{Library, StoredItem};
use crate::ops::Refs;
use crate::plugin::{self, Env, ItemInfo, Registry, Runner, TargetFile};
use crate::session::{Current, with_session};
use crate::settings;

/// プラグインの置き場。PC ごとに 1 つで、記録（plugins.json）・設定とデータ（data/）・入れたもの（installed/）を置く。
pub fn plugin_home(core: &Core) -> PathBuf {
    #[cfg(debug_assertions)]
    {
        let _ = core;
        crate::session::dev_path("PATCHOULI_PLUGIN_DIR", "dev-plugins")
    }
    #[cfg(not(debug_assertions))]
    core.paths().data.join("plugins")
}

/// 入れたプラグインのフォルダの置き場。
pub fn installed_dir(core: &Core) -> PathBuf {
    plugin_home(core).join("installed")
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
