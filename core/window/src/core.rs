//! コアとの接続と、窓に出す状態。要求はコアの応答を待つので裏のスレッドで送り、結果をこの entity に戻す。

use std::collections::HashMap;
use std::time::Duration;

use futures::channel::oneshot;
use gpui::{App, Context, SharedString, Task};
use patchouli_proto::client::Client;
use patchouli_proto::{Event, HELLO, RpcError, code, event, locate, protocol_text};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::i18n::{t, tf};
use crate::model::{
    self, Ai, Ask, Audit, Conn, Library, LogLine, Notice, Plugin, Settings, Setup, Status, WorkList,
};
use crate::shell::{Msg, Sender};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Section {
    Libraries,
    Work,
    Clients,
    Plugins,
    Ai,
    Settings,
}

impl Section {
    pub const ALL: [Section; 6] = [
        Section::Libraries,
        Section::Work,
        Section::Clients,
        Section::Plugins,
        Section::Ai,
        Section::Settings,
    ];

    /// 口で使う名前（`window.show` の section など）。
    pub fn key(self) -> &'static str {
        match self {
            Section::Libraries => "libraries",
            Section::Work => "work",
            Section::Clients => "clients",
            Section::Plugins => "plugins",
            Section::Ai => "ai",
            Section::Settings => "settings",
        }
    }

    pub fn parse(s: &str) -> Option<Section> {
        Section::ALL.into_iter().find(|x| x.key() == s)
    }
}

pub enum Link {
    Connecting,
    Ready,
    Lost,
    Failed(SharedString),
}

/// 待ちがこれより長いときだけ、待っていることを画面に出す。すぐ済む操作で、出した表示がすぐ消えてちらつくのを防ぐ。
const SLOW: Duration = Duration::from_millis(300);

/// 操作が応答を待っているか。部品の `busy` に渡す。
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum Busy {
    #[default]
    Idle,
    /// 待ち始めたところ。押しても受けないが、見た目は変えない。
    Waiting,
    /// 待ちが長い。見た目にも出す。
    Slow,
}

struct Held {
    seq: u64,
    slow: bool,
}

/// 1 つの操作の結果。読み込み中か、最後の値か、失敗した理由を持つ。
pub struct Load<T> {
    pub data: Option<T>,
    pub error: Option<SharedString>,
    loading: bool,
    /// 読み始めた回数。
    round: u64,
    /// 最初の値を待っていて、待ちが長い。
    pub slow: bool,
    /// 読み始めたあとに変わった。読み直すまで前の値を出しておく。
    stale: bool,
}

impl<T> Default for Load<T> {
    fn default() -> Self {
        Load {
            data: None,
            error: None,
            loading: false,
            round: 0,
            slow: false,
            stale: false,
        }
    }
}

/// 何回目の読み込みかで、読み直しが済んだかを見る。
/// 知らせが続くと読み直しも続くので、読み込み中でなくなるのを待つと終わらないことがある。
trait Reading {
    /// いまの内容を映す最初の回。
    fn fresh(&self) -> u64;
    fn reached(&self, round: u64) -> bool;
}

impl<T> Reading for Load<T> {
    fn fresh(&self) -> u64 {
        self.round + u64::from(self.loading && self.stale)
    }

    fn reached(&self, round: u64) -> bool {
        !self.loading || self.round > round
    }
}

impl<T> Load<T> {
    fn start(&mut self) {
        self.round += 1;
        self.loading = true;
        self.slow = false;
        self.stale = false;
    }

    fn set(&mut self, r: Result<T, SharedString>) {
        self.loading = false;
        self.slow = false;
        match r {
            Ok(d) => {
                self.data = Some(d);
                self.error = None;
            }
            Err(e) => self.error = Some(e),
        }
    }

    fn needs(&self) -> bool {
        !self.loading && (self.stale || (self.data.is_none() && self.error.is_none()))
    }
}

#[derive(Clone)]
pub struct Popup {
    pub id: Value,
    pub level: String,
    pub text: SharedString,
    pub count: u64,
    pub section: Option<Section>,
    pub target: Option<String>,
    pub seq: u64,
}

impl Popup {
    /// エラーは閉じるまで残す。
    pub fn sticky(&self) -> bool {
        self.level == "error"
    }
}

const POPUP_LIFE: Duration = Duration::from_secs(5);
const POPUP_MAX: usize = 5;

pub struct Core {
    tx: Sender,
    generation: u64,
    client: Option<Client>,
    pub link: Link,
    pub version: Option<SharedString>,
    /// 本体の窓が出ているか。隠しているあいだは読み直さず、古いことだけを覚える。
    pub visible: bool,
    pub section: Section,
    /// 終了を頼んだ。接続が切れたら窓のプロセスも終える。
    pub quitting: bool,
    /// 終了を頼んだら処理が残っていた。待つか止めるかを聞く。
    pub quit_pending: Option<u64>,
    pub status: Load<Status>,
    pub libraries: Load<Vec<Library>>,
    pub work: Load<WorkList>,
    pub clients: Load<Vec<Conn>>,
    pub audit: HashMap<String, Load<Vec<Audit>>>,
    pub plugins: Load<Vec<Plugin>>,
    pub plugin_logs: HashMap<String, Load<Vec<LogLine>>>,
    pub ai: Load<Ai>,
    pub settings: Load<Settings>,
    pub setup: Load<Setup>,
    pub asks: Vec<Ask>,
    pub popups: Vec<Popup>,
    popup_seq: u64,
    /// 所ごとの、最後に失敗した操作の理由。
    pub errors: HashMap<Section, SharedString>,
    /// 応答を待っている操作。
    held: HashMap<String, Held>,
    held_seq: u64,
    waiters: Vec<Waiter>,
}

/// 所の読み直しが済むのを待っているもの。
struct Waiter {
    section: Section,
    rounds: Vec<u64>,
    tx: oneshot::Sender<()>,
}

fn ask_key(id: &Value) -> String {
    format!("ask:{}", model::plain(id))
}

pub fn describe(e: &RpcError) -> SharedString {
    match e.code {
        code::NOT_FOUND => t("error.unsupported"),
        code::DENIED => t("error.denied"),
        code::PROTOCOL => t("error.protocol"),
        code::CLOSED if e.message.is_empty() => t("error.closed"),
        _ if e.message.is_empty() => t("error.failed"),
        _ => e.message.clone().into(),
    }
}

fn open(generation: u64, tx: &Sender) -> Result<(Client, Value), SharedString> {
    locate::ensure_core(Duration::from_secs(20)).map_err(SharedString::from)?;
    let (events, closed) = (tx.clone(), tx.clone());
    let client = Client::connect(
        move |event| {
            let _ = events.unbounded_send(Msg::Event { generation, event });
        },
        move || {
            let _ = closed.unbounded_send(Msg::Lost { generation });
        },
    )
    .map_err(|e| tf("link.connect_error", &[("e", &e.to_string())]))?;
    let hello = client
        .call(
            HELLO,
            json!({ "client": "window", "name": "Patchouli", "protocol": protocol_text() }),
        )
        .map_err(|e| describe(&e))?;
    Ok((client, hello))
}

impl Core {
    pub fn new(tx: Sender) -> Core {
        Core {
            tx,
            generation: 0,
            client: None,
            link: Link::Connecting,
            version: None,
            visible: false,
            section: Section::Libraries,
            quitting: false,
            quit_pending: None,
            status: Load::default(),
            libraries: Load::default(),
            work: Load::default(),
            clients: Load::default(),
            audit: HashMap::new(),
            plugins: Load::default(),
            plugin_logs: HashMap::new(),
            ai: Load::default(),
            settings: Load::default(),
            setup: Load::default(),
            asks: Vec::new(),
            popups: Vec::new(),
            popup_seq: 0,
            errors: HashMap::new(),
            held: HashMap::new(),
            held_seq: 0,
            waiters: Vec::new(),
        }
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn ready(&self) -> bool {
        self.client.is_some()
    }

    /// コアを起こしてつなぐ。つなぎ直すときも使う。
    pub fn connect(&mut self, cx: &mut Context<Self>) {
        self.generation += 1;
        let generation = self.generation;
        self.client = None;
        self.link = Link::Connecting;
        let tx = self.tx.clone();
        let spawned = std::thread::Builder::new()
            .name("patchouli-connect".into())
            .spawn(move || {
                let msg = match open(generation, &tx) {
                    Ok((client, hello)) => Msg::Connected {
                        generation,
                        client,
                        hello,
                    },
                    Err(error) => Msg::Failed { generation, error },
                };
                let _ = tx.unbounded_send(msg);
            });
        if let Err(e) = spawned {
            self.link = Link::Failed(e.to_string().into());
        }
        cx.notify();
    }

    pub fn connected(
        &mut self,
        generation: u64,
        client: Client,
        hello: Value,
        cx: &mut Context<Self>,
    ) {
        if generation != self.generation {
            return;
        }
        self.client = Some(client);
        self.link = Link::Ready;
        self.version = hello
            .get("version")
            .and_then(Value::as_str)
            .map(|v| SharedString::from(v.to_owned()));
        self.errors.clear();
        self.quit_pending = None;
        self.libraries.stale = true;
        self.work.stale = true;
        self.clients.stale = true;
        self.plugins.stale = true;
        self.ai.stale = true;
        self.settings.stale = true;
        self.setup.stale = true;
        self.status.stale = true;
        self.audit.clear();
        self.plugin_logs.clear();
        self.load_asks(cx);
        self.load_notices(cx);
        if self.visible {
            self.refresh(self.section, cx);
        }
        cx.notify();
    }

    pub fn failed(&mut self, generation: u64, error: SharedString, cx: &mut Context<Self>) {
        if generation != self.generation {
            return;
        }
        self.link = Link::Failed(error);
        cx.notify();
    }

    /// 接続が切れた。終了を頼んでいたら true を返し、窓のプロセスも終える。
    pub fn lost(&mut self, generation: u64, cx: &mut Context<Self>) -> bool {
        if generation != self.generation {
            return false;
        }
        self.client = None;
        if self.quitting {
            return true;
        }
        self.link = Link::Lost;
        self.asks.clear();
        self.held.clear();
        self.waiters.clear();
        self.quit_pending = None;
        cx.notify();
        false
    }

    pub fn request(
        &self,
        method: &str,
        params: Value,
        cx: &App,
    ) -> Task<Result<Value, SharedString>> {
        let Some(client) = self.client.clone() else {
            return Task::ready(Err(t("error.offline")));
        };
        let method = method.to_owned();
        cx.background_executor()
            .spawn(async move { client.call(&method, params).map_err(|e| describe(&e)) })
    }

    fn fetch<T: DeserializeOwned + 'static>(
        &mut self,
        method: &'static str,
        params: Value,
        field: impl Fn(&mut Core) -> &mut Load<T> + Clone + 'static,
        cx: &mut Context<Self>,
    ) {
        let load = field(self);
        load.start();
        if load.data.is_none() {
            let field = field.clone();
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(SLOW).await;
                this.update(cx, |this, cx| {
                    let load = field(this);
                    if load.loading && load.data.is_none() {
                        load.slow = true;
                        cx.notify();
                    }
                })
                .ok();
            })
            .detach();
        }
        let task = self.request(method, params, cx);
        cx.spawn(async move |this, cx| {
            let r = task.await.and_then(|v| {
                serde_json::from_value::<T>(v)
                    .map_err(|e| tf("error.read", &[("e", &e.to_string())]))
            });
            this.update(cx, |this, cx| {
                field(this).set(r);
                if this.visible {
                    this.refresh(this.section, cx);
                }
                this.wake();
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn readings(&self, section: Section) -> Vec<&dyn Reading> {
        match section {
            Section::Libraries => vec![&self.libraries],
            Section::Work => vec![&self.work],
            Section::Clients => vec![&self.clients],
            Section::Plugins => vec![&self.plugins],
            Section::Ai => vec![&self.ai],
            Section::Settings => vec![&self.settings, &self.setup, &self.status],
        }
    }

    /// 所のいまの内容を読み終えたら届く。
    fn settled(&mut self, section: Section) -> oneshot::Receiver<()> {
        let (tx, done) = oneshot::channel();
        let rounds = self.readings(section).iter().map(|r| r.fresh()).collect();
        self.waiters.push(Waiter {
            section,
            rounds,
            tx,
        });
        self.wake();
        done
    }

    fn wake(&mut self) {
        for w in std::mem::take(&mut self.waiters) {
            let reached = self
                .readings(w.section)
                .iter()
                .zip(&w.rounds)
                .all(|(r, round)| r.reached(*round));
            if reached {
                let _ = w.tx.send(());
            } else {
                self.waiters.push(w);
            }
        }
    }

    pub fn load_libraries(&mut self, cx: &mut Context<Self>) {
        self.fetch("core.libraries", json!({}), |c| &mut c.libraries, cx);
    }

    fn load_work(&mut self, cx: &mut Context<Self>) {
        self.fetch("core.work", json!({}), |c| &mut c.work, cx);
    }

    fn load_clients(&mut self, cx: &mut Context<Self>) {
        self.fetch("core.clients", json!({}), |c| &mut c.clients, cx);
    }

    fn load_plugins(&mut self, cx: &mut Context<Self>) {
        self.fetch("core.plugins", json!({}), |c| &mut c.plugins, cx);
    }

    fn load_ai(&mut self, cx: &mut Context<Self>) {
        self.fetch("core.ai", json!({}), |c| &mut c.ai, cx);
    }

    fn load_settings(&mut self, cx: &mut Context<Self>) {
        self.fetch("core.settings", json!({}), |c| &mut c.settings, cx);
    }

    fn load_setup(&mut self, cx: &mut Context<Self>) {
        self.fetch("core.setup", json!({}), |c| &mut c.setup, cx);
    }

    fn load_status(&mut self, cx: &mut Context<Self>) {
        self.fetch("core.status", json!({}), |c| &mut c.status, cx);
    }

    pub fn load_audit(&mut self, key: &str, cx: &mut Context<Self>) {
        let params = json!({ "key": key });
        let key = key.to_owned();
        self.fetch(
            "core.client.audit",
            params,
            move |c| c.audit.entry(key.clone()).or_default(),
            cx,
        );
    }

    pub fn load_plugin_logs(&mut self, id: &str, cx: &mut Context<Self>) {
        let params = json!({ "id": id });
        let id = id.to_owned();
        self.fetch(
            "core.plugin.logs",
            params,
            move |c| c.plugin_logs.entry(id.clone()).or_default(),
            cx,
        );
    }

    /// 画面に出している操作の記録が、古いか読んでいなければ読む。
    pub fn keep_audit(&mut self, key: &str, cx: &mut Context<Self>) {
        if self.following() && self.audit.entry(key.to_owned()).or_default().needs() {
            self.load_audit(key, cx);
        }
    }

    /// 画面に出しているログが、古いか読んでいなければ読む。
    pub fn keep_plugin_logs(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.following() && self.plugin_logs.entry(id.to_owned()).or_default().needs() {
            self.load_plugin_logs(id, cx);
        }
    }

    fn following(&self) -> bool {
        self.visible && self.client.is_some()
    }

    fn load_asks(&mut self, cx: &mut Context<Self>) {
        let task = self.request("core.asks", json!({}), cx);
        let generation = self.generation;
        cx.spawn(async move |this, cx| {
            let Ok(v) = task.await else { return };
            let Ok(list) = serde_json::from_value::<Vec<Ask>>(v) else {
                return;
            };
            this.update(cx, |this, cx| {
                if this.generation != generation {
                    return;
                }
                for ask in list {
                    this.add_ask(ask);
                }
                cx.notify();
                let tx = this.tx.clone();
                let _ = tx.unbounded_send(Msg::Asks);
            })
            .ok();
        })
        .detach();
    }

    /// つなぐ前に出ていたエラーの知らせ。情報の知らせは古いので出さない。
    fn load_notices(&mut self, cx: &mut Context<Self>) {
        let task = self.request("core.notices", json!({}), cx);
        cx.spawn(async move |this, cx| {
            let Ok(v) = task.await else { return };
            let Ok(list) = serde_json::from_value::<Vec<Notice>>(v) else {
                return;
            };
            this.update(cx, |this, cx| {
                let mut any = false;
                for n in list.into_iter().filter(|n| n.level == "error") {
                    any |= this.add_popup(n, None, cx);
                }
                if any {
                    let _ = this.tx.unbounded_send(Msg::Popups);
                }
            })
            .ok();
        })
        .detach();
    }

    /// 本体の窓を出した・隠した。出したら古くなった所を読み直す。
    pub fn set_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        self.visible = visible;
        if visible {
            self.refresh(self.section, cx);
        }
    }

    pub fn select(&mut self, section: Section, cx: &mut Context<Self>) {
        self.section = section;
        self.refresh(section, cx);
        cx.notify();
    }

    /// 所に要るものの中で、古いか読んでいないものを読む。
    pub fn refresh(&mut self, section: Section, cx: &mut Context<Self>) {
        if self.client.is_none() {
            return;
        }
        let libraries = self.libraries.needs();
        match section {
            Section::Libraries => {
                if libraries {
                    self.load_libraries(cx);
                }
            }
            Section::Work => {
                if self.work.needs() {
                    self.load_work(cx);
                }
                if libraries {
                    self.load_libraries(cx);
                }
            }
            Section::Clients => {
                if self.clients.needs() {
                    self.load_clients(cx);
                }
                if libraries {
                    self.load_libraries(cx);
                }
            }
            Section::Plugins => {
                if self.plugins.needs() {
                    self.load_plugins(cx);
                }
            }
            Section::Ai => {
                if self.ai.needs() {
                    self.load_ai(cx);
                }
                if libraries {
                    self.load_libraries(cx);
                }
            }
            Section::Settings => {
                if self.settings.needs() {
                    self.load_settings(cx);
                }
                if self.setup.needs() {
                    self.load_setup(cx);
                }
                if self.status.needs() {
                    self.load_status(cx);
                }
            }
        }
    }

    /// 所のものをすべて読み直す。
    pub fn reload(&mut self, section: Section, cx: &mut Context<Self>) {
        match section {
            Section::Libraries => self.libraries.stale = true,
            Section::Work => self.work.stale = true,
            Section::Clients => self.clients.stale = true,
            Section::Plugins => self.plugins.stale = true,
            Section::Ai => self.ai.stale = true,
            Section::Settings => {
                self.settings.stale = true;
                self.setup.stale = true;
                self.status.stale = true;
            }
        }
        self.refresh(section, cx);
    }

    /// 操作を送る。失敗したら所にエラーを出し、成功したら所を読み直す。結果は Some で返す。
    /// 読み直した値が届くまでを busy の待ちとし、そのあいだに同じ busy で送ったものは捨てる。
    pub fn act(
        &mut self,
        section: Section,
        busy: impl Into<String>,
        method: &str,
        params: Value,
        cx: &mut Context<Self>,
    ) -> Task<Option<Value>> {
        let busy = busy.into();
        if self.held.contains_key(&busy) {
            return Task::ready(None);
        }
        let seq = self.hold(&busy, cx);
        let task = self.request(method, params, cx);
        cx.spawn(async move |this, cx| {
            let out = match task.await {
                Ok(v) => {
                    let settled = this
                        .update(cx, |this, cx| {
                            this.errors.remove(&section);
                            this.reload(section, cx);
                            this.settled(section)
                        })
                        .ok()?;
                    settled.await.ok();
                    Some(v)
                }
                Err(e) => {
                    this.update(cx, |this, _| this.errors.insert(section, e))
                        .ok()?;
                    None
                }
            };
            this.update(cx, |this, cx| this.release(&busy, seq, cx))
                .ok()?;
            out
        })
    }

    fn hold(&mut self, key: &str, cx: &mut Context<Self>) -> u64 {
        self.held_seq += 1;
        let seq = self.held_seq;
        self.held.insert(key.to_owned(), Held { seq, slow: false });
        let key = key.to_owned();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(SLOW).await;
            this.update(cx, |this, cx| {
                if let Some(h) = this.held.get_mut(&key).filter(|h| h.seq == seq) {
                    h.slow = true;
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
        cx.notify();
        seq
    }

    fn release(&mut self, key: &str, seq: u64, cx: &mut Context<Self>) {
        if self.held.get(key).is_some_and(|h| h.seq == seq) {
            self.held.remove(key);
        }
        cx.notify();
    }

    pub fn busy(&self, key: &str) -> Busy {
        match self.held.get(key) {
            None => Busy::Idle,
            Some(h) if h.slow => Busy::Slow,
            Some(_) => Busy::Waiting,
        }
    }

    pub fn set_error(&mut self, section: Section, e: SharedString, cx: &mut Context<Self>) {
        self.errors.insert(section, e);
        cx.notify();
    }

    pub fn clear_error(&mut self, section: Section, cx: &mut Context<Self>) {
        if self.errors.remove(&section).is_some() {
            cx.notify();
        }
    }

    /// 窓だけで扱う知らせのほかを受ける。
    pub fn on_event(&mut self, e: &Event, cx: &mut Context<Self>) {
        let stale = match e.event.as_str() {
            event::LIBRARIES_CHANGED => {
                self.libraries.stale = true;
                true
            }
            event::WORK => {
                self.work.stale = true;
                true
            }
            event::CLIENTS_CHANGED => {
                self.clients.stale = true;
                self.audit.values_mut().for_each(|l| l.stale = true);
                true
            }
            event::PLUGINS_CHANGED => {
                self.plugins.stale = true;
                self.plugin_logs.values_mut().for_each(|l| l.stale = true);
                true
            }
            event::AI_CHANGED => {
                self.ai.stale = true;
                true
            }
            event::SETTINGS_CHANGED => {
                self.settings.stale = true;
                self.setup.stale = true;
                self.status.stale = true;
                true
            }
            event::ASK_CLOSED => {
                let id = e.data.get("id").cloned().unwrap_or(Value::Null);
                self.asks.retain(|a| a.id != id);
                false
            }
            _ => return,
        };
        if stale && self.visible {
            self.refresh(self.section, cx);
        }
        cx.notify();
    }

    pub fn add_ask(&mut self, ask: Ask) {
        if !self.asks.iter().any(|a| a.id == ask.id) {
            self.asks.push(ask);
        }
    }

    /// 確かめに答える。答えたら列から外す。失敗したら理由を返して列に残す。
    pub fn answer(
        &mut self,
        params: Value,
        cx: &mut Context<Self>,
    ) -> Task<Result<(), SharedString>> {
        let id = params.get("id").cloned().unwrap_or(Value::Null);
        let busy = ask_key(&id);
        let seq = self.hold(&busy, cx);
        let task = self.request("core.ask.answer", params, cx);
        cx.spawn(async move |this, cx| {
            let r = task.await;
            this.update(cx, |this, cx| {
                this.release(&busy, seq, cx);
                if r.is_ok() {
                    this.asks.retain(|a| a.id != id);
                    cx.notify();
                    let _ = this.tx.unbounded_send(Msg::Asks);
                }
            })
            .ok();
            r.map(|_| ())
        })
    }

    /// 確かめへの答えが応答を待っているか。
    pub fn answering(&self, id: &Value) -> Busy {
        self.busy(&ask_key(id))
    }

    /// 知らせを Popup の列に積む。同じものはまとめて件数を出す。積んだら true。
    pub fn add_popup(&mut self, n: Notice, target: Option<String>, cx: &mut Context<Self>) -> bool {
        if n.text.is_empty() {
            return false;
        }
        self.popup_seq += 1;
        let seq = self.popup_seq;
        let section = n.section.as_deref().and_then(Section::parse);
        let same = self.popups.iter().position(|p| {
            (!n.id.is_null() && p.id == n.id) || (p.level == n.level && p.text.as_ref() == n.text)
        });
        let sticky = match same {
            Some(i) => {
                let mut p = self.popups.remove(i);
                p.count = n.count.unwrap_or(p.count + 1).max(p.count);
                p.seq = seq;
                p.id = n.id;
                let sticky = p.sticky();
                self.popups.insert(0, p);
                sticky
            }
            None => {
                let p = Popup {
                    id: n.id,
                    level: n.level,
                    text: n.text.into(),
                    count: n.count.unwrap_or(1),
                    section,
                    target,
                    seq,
                };
                let sticky = p.sticky();
                self.popups.insert(0, p);
                self.popups.truncate(POPUP_MAX);
                sticky
            }
        };
        if !sticky {
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(POPUP_LIFE).await;
                this.update(cx, |this, cx| {
                    let before = this.popups.len();
                    this.popups.retain(|p| p.seq != seq);
                    if this.popups.len() != before {
                        cx.notify();
                        let _ = this.tx.unbounded_send(Msg::Popups);
                    }
                })
                .ok();
            })
            .detach();
        }
        cx.notify();
        true
    }

    /// Popup を閉じる。押して閉じたものと × で閉じたものは、コアの知らせからも外す。
    pub fn dismiss_popup(&mut self, index: usize, cx: &mut Context<Self>) {
        if index >= self.popups.len() {
            return;
        }
        let p = self.popups.remove(index);
        if !p.id.is_null() {
            self.request("core.notice.dismiss", json!({ "id": p.id }), cx)
                .detach();
        }
        cx.notify();
        let _ = self.tx.unbounded_send(Msg::Popups);
    }

    /// 終了を頼む。mode は ask・wait・stop。つないでいなければ窓のプロセスだけを終える。
    pub fn quit(&mut self, mode: &'static str, cx: &mut Context<Self>) {
        if self.client.is_none() {
            cx.quit();
            return;
        }
        self.quitting = true;
        self.quit_pending = None;
        let task = self.request("core.quit", json!({ "mode": mode }), cx);
        cx.spawn(async move |this, cx| {
            let r = task.await;
            this.update(cx, |this, cx| match r {
                Ok(v) => {
                    let n = model::pending(&v);
                    if mode == "ask" && n > 0 {
                        this.quitting = false;
                        this.quit_pending = Some(n);
                        let _ = this.tx.unbounded_send(Msg::Show {
                            section: None,
                            target: None,
                        });
                    }
                    cx.notify();
                }
                Err(e) => {
                    this.quitting = false;
                    this.add_popup(
                        Notice {
                            level: "error".into(),
                            text: tf("quit.failed", &[("e", &e)]).to_string(),
                            ..Notice::default()
                        },
                        None,
                        cx,
                    );
                    let _ = this.tx.unbounded_send(Msg::Popups);
                }
            })
            .ok();
        })
        .detach();
    }

    pub fn cancel_quit(&mut self, cx: &mut Context<Self>) {
        self.quit_pending = None;
        cx.notify();
    }

    pub fn library_name(&self, id: &str) -> Option<SharedString> {
        self.libraries
            .data
            .as_ref()?
            .iter()
            .find(|l| l.id == id)
            .map(|l| SharedString::from(l.name.clone()))
    }
}
