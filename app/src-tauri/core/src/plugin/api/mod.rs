pub mod call;
pub mod manage;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::Core;
use crate::plugin::{self, Registry, Runner};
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
    pub runner: Arc<Mutex<Runner>>,
    pub plugins: Arc<Registry>,
    pub thumbs: PathBuf,
}

impl Target {
    /// 素材だけを受け取る。
    pub fn of(cur: &Current, id: &str) -> Result<Target, String> {
        with_session(cur, |s| {
            s.lib.asset(id)?;
            let (path, ext, _) = s.lib.file(id)?;
            Ok(Target {
                id: id.to_owned(),
                path: path.to_owned(),
                ext,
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
