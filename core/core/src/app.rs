use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::background::Scene;
use crate::session::Current;
use crate::{plugin, settings};

/// コアから外に知らせること。つないでいるアプリやコアの窓に届ける。
pub trait Host: Send + Sync + 'static {
    /// library は知らせが属するライブラリの ID。ライブラリに属さない知らせは None。
    fn emit(&self, event: &str, library: Option<&str>, payload: Value);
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

/// 開いたライブラリ 1 つ分の置き場。ID ごとに 1 つ作り、閉じても捨てずに使い回す。
pub struct Slot {
    pub id: String,
    current: Current,
}

/// アプリが使うフォルダと、開いているライブラリ。複製しても同じものを指す。
/// at で 1 つのライブラリに絞ったものは、current がそのライブラリを指し、知らせにそのライブラリの ID を付ける。
#[derive(Clone)]
pub struct Core {
    inner: Arc<Inner>,
    at: Option<Arc<Slot>>,
}

struct Inner {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    /// どのライブラリにも絞っていないときの current。いつも空
    none: Current,
    paths: Paths,
    host: Box<dyn Host>,
}

impl Core {
    /// コアを終える前に呼ぶ。開いているノートを書き出し、裏の処理を止めて limit まで待ち、
    /// パスワードを使って取り出したものを消して、モデルとストアを閉じる。
    pub fn shutdown(&self, limit: Duration) {
        crate::notes::flush(&self.whole());
        crate::background::halt(self, Scene::Exit, limit);
        for at in self.libraries() {
            let archives = at.current().lock().as_ref().map(|s| s.archives.clone());
            if let Some(dir) = archives {
                crate::archive::forget(&dir);
            }
        }
        crate::ai::embed::shutdown();
        crate::store::shutdown();
    }

    pub fn new(paths: Paths, host: impl Host) -> Core {
        plugin::set_compiled_dir(paths.cache.join("wasm"));
        crate::store::init_temp(paths.cache.join("open"));
        crate::ai::embed::init(&paths.data);
        plugin::commands::init_work(&paths.data);
        let core = Core {
            inner: Arc::new(Inner {
                slots: Mutex::new(HashMap::new()),
                none: Current::default(),
                paths,
                host: Box::new(host),
            }),
            at: None,
        };
        settings::load(&core);
        crate::news::start(core.clone());
        core
    }

    fn slots(&self) -> MutexGuard<'_, HashMap<String, Arc<Slot>>> {
        self.inner
            .slots
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// id のライブラリに絞ったもの。まだ開いていなくても返す。
    pub fn at(&self, id: &str) -> Core {
        let slot = Arc::clone(self.slots().entry(id.to_owned()).or_insert_with(|| {
            Arc::new(Slot {
                id: id.to_owned(),
                current: Current::default(),
            })
        }));
        Core {
            inner: Arc::clone(&self.inner),
            at: Some(slot),
        }
    }

    /// 開いているライブラリに絞ったもの。開いていなければ None。
    pub fn opened(&self, id: &str) -> Option<Core> {
        let slot = Arc::clone(self.slots().get(id)?);
        slot.current.lock().as_ref()?;
        Some(Core {
            inner: Arc::clone(&self.inner),
            at: Some(slot),
        })
    }

    /// 開いているライブラリのそれぞれに絞ったもの。
    pub fn libraries(&self) -> Vec<Core> {
        let slots: Vec<Arc<Slot>> = self.slots().values().cloned().collect();
        slots
            .into_iter()
            .filter(|s| s.current.lock().is_some())
            .map(|slot| Core {
                inner: Arc::clone(&self.inner),
                at: Some(slot),
            })
            .collect()
    }

    /// 絞ったライブラリの ID。
    pub fn library_id(&self) -> Option<&str> {
        self.at.as_ref().map(|s| s.id.as_str())
    }

    /// ログに書く項目の呼び名。秘匿ライブラリでは名前を伏せて ID にする。
    pub fn label(&self, id: &str, name: &str) -> String {
        match self.library_id() {
            Some(l) if !crate::library::api::is_secret(l) => name.to_owned(),
            _ => id.to_owned(),
        }
    }

    /// どのライブラリにも絞っていないもの。
    pub fn whole(&self) -> Core {
        Core {
            inner: Arc::clone(&self.inner),
            at: None,
        }
    }

    pub fn current(&self) -> &Current {
        self.at.as_ref().map_or(&self.inner.none, |s| &s.current)
    }

    pub fn paths(&self) -> &Paths {
        &self.inner.paths
    }

    /// 知らせる。絞ったライブラリがあれば、そのライブラリの知らせにする。
    pub fn emit(&self, event: &str, payload: impl Serialize) {
        match serde_json::to_value(payload) {
            Ok(v) => self.inner.host.emit(event, self.library_id(), v),
            Err(e) => log::warn!("知らせるものを作れない（{event}）: {e}"),
        }
    }
}
