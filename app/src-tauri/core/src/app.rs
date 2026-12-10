use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::background::Scene;
use crate::plugin::api::manage::Staging;
use crate::session::Current;
use crate::{plugin, settings};

/// コアから画面に知らせることと、画面に頼むこと。画面がないときは、知らせを捨て、頼みには None を返す。
pub trait Host: Send + Sync + 'static {
    /// 画面に知らせる。
    fn emit(&self, event: &str, payload: Value);
    /// 画面から dir の中のファイルを読めるようにする。
    fn allow_dir(&self, dir: &Path) -> Result<(), String>;
    /// 書き出す先を聞く。name は既定の名前。やめたときと聞けないときは None。
    fn save_file(&self, name: &str) -> Option<PathBuf>;
}

/// アプリが使うフォルダ。
pub struct Paths {
    /// プラグインや AI のモデルなど、端末に残すもの。
    pub data: PathBuf,
    /// 消しても作り直せるもの。
    pub cache: PathBuf,
    /// 設定のファイルの置き場。
    pub config: PathBuf,
}

/// 開いているライブラリと、アプリが使うフォルダ。複製しても同じものを指す。
#[derive(Clone)]
pub struct Core(Arc<Inner>);

struct Inner {
    current: Current,
    staging: Staging,
    paths: Paths,
    host: Box<dyn Host>,
}

impl Core {
    /// アプリを終える前に呼ぶ。開いているノートを書き出し、裏の処理を止めて limit まで待ち、モデルとストアを閉じる。
    pub fn shutdown(&self, limit: Duration) {
        crate::library::api::close_notes(self);
        crate::background::halt(self, Scene::Exit, limit);
        crate::ai::embed::shutdown();
        crate::store::shutdown();
    }

    pub fn new(paths: Paths, host: impl Host) -> Core {
        // 前に起動したときに広げた開発版は、もう使っていない
        let _ = std::fs::remove_dir_all(plugin::api::dev_unpack_dir(&paths.cache));
        plugin::set_compiled_dir(paths.cache.join("wasm"));
        crate::store::init_temp(paths.cache.join("open"));
        plugin::commands::init_temp(paths.cache.join("commands"));
        crate::ai::embed::init(&paths.data);
        plugin::models::init(&paths.data);
        plugin::commands::init_work(&paths.data);
        let core = Core(Arc::new(Inner {
            current: Current::default(),
            staging: Staging::default(),
            paths,
            host: Box::new(host),
        }));
        if let Ok(s) = settings::app_settings(&core) {
            settings::apply(&s);
        }
        crate::news::start(core.clone());
        core
    }

    pub fn current(&self) -> &Current {
        &self.0.current
    }

    pub fn staging(&self) -> &Staging {
        &self.0.staging
    }

    pub fn paths(&self) -> &Paths {
        &self.0.paths
    }

    pub fn host(&self) -> &dyn Host {
        self.0.host.as_ref()
    }

    /// 画面に知らせる。
    pub fn emit(&self, event: &str, payload: impl Serialize) {
        match serde_json::to_value(payload) {
            Ok(v) => self.0.host.emit(event, v),
            Err(e) => log::warn!("画面に知らせるものを作れない（{event}）: {e}"),
        }
    }
}
