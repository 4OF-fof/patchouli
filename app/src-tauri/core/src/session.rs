use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use crate::Core;
use crate::background::{self, Scene};

use crate::library::Library;
use crate::library::identity::Identity;
use crate::plugin::{Registry, Runner};
use crate::settings;

#[derive(Default)]
pub struct Current(pub Mutex<Option<Session>>);

impl Current {
    /// 持っていたスレッドが落ちても、ライブラリは開いたままにする。
    pub fn lock(&self) -> MutexGuard<'_, Option<Session>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub struct Session {
    /// 素材を読み直すたびに変わる。裏の突き合わせが、読み直す前の結果を持ち込まないようにする。
    pub id: u64,
    /// ライブラリの ID と名前。CLI や外部アプリが指定したライブラリと突き合わせる
    pub library: Identity,
    pub lib: Library,
    pub thumbs: PathBuf,
    /// アーカイブの目次と、取り出したファイルの置き場。
    pub archives: PathBuf,
    pub plugins: Arc<Registry>,
    /// 詳細の表示に使う。プラグインが長く動いてもほかの操作を止めないよう、Session のロックを放してから使う。
    pub runner: Arc<Mutex<Runner>>,
    /// GitHub から入れたプラグインの、調べて分かった最新のリリースのタグ。
    pub latest: HashMap<String, String>,
    /// 開いたときに見つけた問題。画面を作り直したときにも出す。
    pub problems: Vec<String>,
    pub search: crate::search::Shared,
    /// 画面で本文を書き換えて、まだ離れていないノート。
    pub edited: HashSet<String>,
    /// ライブラリのフォルダの監視。手放すと止まる。
    pub watch: Option<crate::library::watch::Watch>,
}

#[cfg(debug_assertions)]
pub fn dev_path(var: &str, dir: &str) -> PathBuf {
    std::env::var_os(var).map_or_else(
        || {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../../../example")
                .join(dir)
        },
        PathBuf::from,
    )
}

pub fn next_session() -> u64 {
    static N: AtomicU64 = AtomicU64::new(0);
    N.fetch_add(1, Ordering::Relaxed)
}

/// キャッシュの置き場。秘匿ライブラリのものは、ライブラリの中に暗号化して置く。
pub fn cache_dir(core: &Core, root: &Path) -> PathBuf {
    if crate::store::seal::is_secret(root) {
        root.join(crate::library::STATE_DIR).join("cache")
    } else {
        core.paths().cache.clone()
    }
}

pub fn library_root(core: &Core) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    if let Some(p) = std::env::var_os("PATCHOULI_LIBRARY") {
        return Ok(PathBuf::from(p));
    }
    if let Some(p) = settings::library(core)? {
        return Ok(p);
    }
    #[cfg(debug_assertions)]
    return Ok(dev_path("PATCHOULI_LIBRARY", "dev-library"));
    #[cfg(not(debug_assertions))]
    Err("ライブラリが選択されていません".into())
}

pub fn with<T>(
    cur: &Current,
    f: impl FnOnce(&mut Library) -> Result<T, String>,
) -> Result<T, String> {
    with_session(cur, |s| f(&mut s.lib))
}

pub fn with_session<T>(
    cur: &Current,
    f: impl FnOnce(&mut Session) -> Result<T, String>,
) -> Result<T, String> {
    let mut g = cur.lock();
    let s = g.as_mut().ok_or("ライブラリが開かれていません")?;
    f(s)
}

pub fn root_of(cur: &Current) -> Result<PathBuf, String> {
    with(cur, |l| Ok(l.root().to_owned()))
}

/// 開いているライブラリを閉じる。裏の処理を止めて終わるのを待ってから外し、プラグインを止める。
/// limit までに終わらなければ、閉じずに false を返す。
pub fn close(core: &Core, limit: Duration) -> bool {
    if !background::halt(core, Scene::Library, limit) {
        return false;
    }
    if let Some(s) = core.current().lock().take() {
        s.plugins.stop();
    }
    // 閉じる前に始まったものを止めて待つ。閉じたあとは、新しく始まらない
    if !background::halt(core, Scene::Library, limit) {
        log::warn!("裏の処理が終わらないまま、ライブラリを閉じる");
    }
    true
}
