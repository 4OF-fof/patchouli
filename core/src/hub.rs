//! つないでいる口の一覧と、コアからの知らせの配り先。

use std::collections::HashSet;
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};

use interprocess::local_socket::Stream;
use patchouli_core::appdata;
use patchouli_core::library::api as libraries;
use patchouli_proto::{ClientKind, EVENT_METHOD, Event, event, strip_paths};
use serde_json::{Map, Value, json};

use crate::grants;

/// 名乗った口。
#[derive(Debug, Clone)]
pub struct Who {
    pub key: String,
    pub name: String,
    pub kind: ClientKind,
    /// 拡張機能を動かしているブラウザ。拡張機能のホストが決める
    pub browser: Option<String>,
}

impl Who {
    pub fn window(&self) -> bool {
        self.kind == ClientKind::Window
    }

    /// 拡張機能の ID。
    pub fn extension(&self) -> Option<&str> {
        self.key.strip_prefix("extension:")
    }

    /// 項目の custom と、data.* の置き場の名前空間。アプリはアプリ名、ほかの口は key をそのまま使う。
    /// 拡張機能は名前を自由に名乗れるので、name からは決めない。
    pub fn space(&self) -> &str {
        self.key.strip_prefix("app:").unwrap_or(&self.key)
    }
}

#[derive(Default)]
pub struct State {
    pub who: Option<Who>,
    pub subs: HashSet<String>,
    /// 名乗りで指定した、ライブラリを指定しない操作の既定のライブラリ
    pub library: Option<String>,
    /// コアの窓で切った
    pub cut: bool,
    /// 名乗りで、中身をディスクの場所から直接読むと求めた
    pub paths: bool,
}

pub struct Conn {
    pub id: u64,
    stream: Stream,
    write: Mutex<()>,
    pub pid: Option<u32>,
    /// 中身を 127.0.0.1 で渡すときの合言葉
    pub token: String,
    state: Mutex<State>,
}

impl Conn {
    pub fn stream(&self) -> &Stream {
        &self.stream
    }

    pub fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn who(&self) -> Option<Who> {
        self.state().who.clone()
    }

    /// 1 行を送る。書き終えるまで、ほかの書き込みを待たせる。
    pub fn send(&self, msg: &Value) -> bool {
        let _w = self.write.lock().unwrap_or_else(PoisonError::into_inner);
        let mut s = &self.stream;
        s.write_all(format!("{msg}\n").as_bytes()).is_ok()
    }

    /// library のディスクの場所（PATH_KEYS の欄）をこの口に渡してよいか。
    /// 名乗りで求め、素材を読む権限があり、秘匿でないライブラリのときだけ渡す。
    pub fn shows_paths(&self, library: Option<&str>) -> bool {
        let st = self.state();
        let Some(who) = &st.who else { return false };
        st.paths
            && (who.window() || grants::permits(&who.key, "asset.read"))
            && library.is_none_or(|l| !libraries::is_secret(l))
    }

    /// 口へ送る答えや知らせから、渡さないディスクの場所を取り除く。
    pub fn shape(&self, library: Option<&str>, v: &mut Value) {
        if !self.shows_paths(library) {
            strip_paths(v);
        }
    }

    pub fn event(&self, name: &str, library: Option<&str>, mut data: Value) -> bool {
        self.shape(library, &mut data);
        let mut params = json!(Event {
            event: name.to_owned(),
            library: library.map(str::to_owned),
            data: Value::Null,
        });
        params["data"] = data;
        self.send(&rpc([("method", EVENT_METHOD.into()), ("params", params)]))
    }

    /// この口に届けてよい知らせか。
    fn wants(&self, name: &str, library: Option<&str>) -> bool {
        let st = self.state();
        let Some(who) = &st.who else { return false };
        if who.window() {
            return true;
        }
        if !st.subs.contains(name) {
            return false;
        }
        match library {
            None => true,
            Some(lib) => grants::sees(&who.key, lib),
        }
    }
}

/// JSON-RPC の 1 行。json! に Value を入れると丸ごと作り直すので、答えや知らせの中身は移して組み立てる。
pub fn rpc<const N: usize>(fields: [(&str, Value); N]) -> Value {
    let mut m = Map::new();
    m.insert("jsonrpc".into(), "2.0".into());
    for (k, v) in fields {
        m.insert(k.into(), v);
    }
    Value::Object(m)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Quit {
    /// 裏の処理が終わるのを待つ
    Wait,
    /// 裏の処理を止めて終える
    Stop,
}

pub struct Inner {
    conns: Mutex<Vec<Arc<Conn>>>,
    next: AtomicU64,
    quit: Mutex<Option<Quit>>,
    quitting: Condvar,
}

#[derive(Clone)]
pub struct Hub(Arc<Inner>);

impl Hub {
    pub fn new() -> Hub {
        Hub(Arc::new(Inner {
            conns: Mutex::default(),
            next: AtomicU64::new(1),
            quit: Mutex::new(None),
            quitting: Condvar::new(),
        }))
    }

    fn conns(&self) -> MutexGuard<'_, Vec<Arc<Conn>>> {
        self.0.conns.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn add(&self, stream: Stream, pid: Option<u32>) -> Arc<Conn> {
        let c = Arc::new(Conn {
            id: self.0.next.fetch_add(1, Ordering::Relaxed),
            stream,
            write: Mutex::new(()),
            pid,
            token: uuid::Uuid::new_v4().simple().to_string(),
            state: Mutex::default(),
        });
        self.conns().push(Arc::clone(&c));
        c
    }

    pub fn remove(&self, id: u64) {
        self.conns().retain(|c| c.id != id);
    }

    pub fn all(&self) -> Vec<Arc<Conn>> {
        self.conns().clone()
    }

    pub fn by_token(&self, token: &str) -> Option<Arc<Conn>> {
        self.conns().iter().find(|c| c.token == token).cloned()
    }

    /// 名乗った口のうち、key のもの。
    pub fn of_key(&self, key: &str) -> Vec<Arc<Conn>> {
        self.conns()
            .iter()
            .filter(|c| c.who().is_some_and(|w| w.key == key))
            .cloned()
            .collect()
    }

    pub fn windows(&self) -> Vec<Arc<Conn>> {
        self.conns()
            .iter()
            .filter(|c| c.who().is_some_and(|w| w.window()))
            .cloned()
            .collect()
    }

    /// 知らせを、受け取れる口に配る。
    pub fn broadcast(&self, name: &str, library: Option<&str>, data: Value) {
        for c in self.all() {
            if c.wants(name, library) {
                c.event(name, library, data.clone());
            }
        }
    }

    /// data.changed を、同じアプリの口にだけ配る。
    fn data_changed(&self, library: Option<&str>, mut data: Value) {
        let app = data.as_object_mut().and_then(|m| m.remove("app"));
        for c in self.all() {
            let same = c.who().is_some_and(|w| {
                !w.window()
                    && app.as_ref().and_then(Value::as_str)
                        == Some(appdata::folder_name(w.space()).as_str())
            });
            if same && c.wants(event::DATA_CHANGED, library) {
                c.event(event::DATA_CHANGED, library, data.clone());
            }
        }
    }

    /// コアの窓だけに送る。
    pub fn to_windows(&self, name: &str, data: Value) -> bool {
        let mut sent = false;
        for c in self.windows() {
            sent |= c.event(name, None, data.clone());
        }
        sent
    }

    /// name を購読しているアプリがあるか。
    /// library の知らせを受け取るアプリがあるか。窓は数えない。
    pub fn subscribed(&self, name: &str, library: Option<&str>) -> bool {
        self.all().iter().any(|c| {
            let app = c.state().who.as_ref().is_some_and(|w| !w.window());
            app && c.wants(name, library)
        })
    }

    pub fn quit(&self, mode: Quit) {
        *self.0.quit.lock().unwrap_or_else(PoisonError::into_inner) = Some(mode);
        self.0.quitting.notify_all();
    }

    pub fn wait_quit(&self) -> Quit {
        let mut q = self.0.quit.lock().unwrap_or_else(PoisonError::into_inner);
        loop {
            if let Some(m) = *q {
                return m;
            }
            q = self
                .0
                .quitting
                .wait(q)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }
}

/// コアからの知らせを、つないでいる口に配る。
pub struct PipeHost(pub Hub);

impl patchouli_core::Host for PipeHost {
    fn emit(&self, name: &str, library: Option<&str>, payload: Value) {
        if name == event::NOTICE {
            crate::notices::post(&self.0, library, payload);
            return;
        }
        if name == event::DATA_CHANGED {
            self.0.data_changed(library, payload);
            return;
        }
        if name == event::SETTINGS_CHANGED {
            crate::watch_settings::apply();
        }
        self.0.broadcast(name, library, payload);
    }
}
