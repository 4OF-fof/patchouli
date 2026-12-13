use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::fs::{self, File as FsFile};
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use wasmtime::component::{
    Component, ComponentExportIndex, ComponentNamedList, Instance, InstancePre, Lift, Linker,
    Lower, ResourceTable, TypedFunc,
};
use wasmtime::{Config, Engine, Store, StoreLimits, StoreLimitsBuilder, UpdateDeadline};
use wasmtime_wasi::{WasiCtx, WasiCtxView, WasiView};

use super::{
    Fit, Manifest, Media, Part, Reads, Registry, Scene, Slot, UiRef, commands, logs, models,
};
use crate::ai::{embed, search};
use crate::net;
use crate::ops::{self, Caller};
use crate::{library, store, thumb};

// 役割ごとの export は WASM によってあったりなかったりするので、world 全体の型と import だけを使い、export は名前で呼ぶ
wasmtime::component::bindgen!({
    world: "full",
    path: "../../plugins/sdk/wit",
    with: { "patchouli:plugin/socket.connection": net::Socket },
});

pub use exports::patchouli::plugin::hook::HookEvent;
use patchouli::plugin::commands::{CommandArg, CommandOutput, SpawnOptions, Spawned};
use patchouli::plugin::types::{self, File, MenuOutput};
pub use patchouli::plugin::types::{ExcerptBudget, ExcerptMedia, ExcerptPart};

/// plugin.wit の package の版と合わせる。
const WIT_VERSION: (u64, u64, u64) = (0, 21, 0);

pub const READ_MAX: u32 = 16 << 20;

/// 渡したファイルの中身を読むのに要る権限。
const READ_ASSET: Option<&str> = Some("read.asset");
const READ_NOTE: Option<&str> = Some("read.note");

/// 渡すファイル。拡張子と場所と、中身を読むのに要る権限。
type Input<'a> = (&'a str, &'a Path, Option<&'static str>);

/// 役割ごとの上限。time は WASM が続けて動いてよい長さで、外部ツールを動かしている時間は数えない。
/// memory は線形メモリ 1 つの大きさ（バイト）で、超えて増やそうとすると止める。
#[derive(Debug, Clone, Copy)]
struct Budget {
    time: Duration,
    memory: usize,
}

const THUMBNAIL_LIMIT: Budget = Budget {
    time: Duration::from_secs(10),
    memory: 1 << 30,
};
const VIEW_LIMIT: Budget = Budget {
    time: Duration::from_secs(30),
    memory: 2 << 30,
};
const DETAILS_LIMIT: Budget = Budget {
    time: Duration::from_secs(30),
    memory: 1 << 30,
};
const MENU_LIMIT: Budget = Budget {
    time: Duration::from_secs(30),
    memory: 1 << 30,
};
const CALL_LIMIT: Budget = Budget {
    time: Duration::from_secs(30),
    memory: 1 << 30,
};
const CONTENT_LIMIT: Budget = Budget {
    time: Duration::from_secs(120),
    memory: 1 << 30,
};
const HOOK_LIMIT: Budget = Budget {
    time: Duration::from_secs(60),
    memory: 1 << 30,
};
const RENDER_LIMIT: Budget = Budget {
    time: Duration::from_secs(10),
    memory: 1 << 30,
};
const ARCHIVE_LIMIT: Budget = Budget {
    time: Duration::from_secs(600),
    memory: 2 << 30,
};
const WAVEFORM_LIMIT: Budget = Budget {
    time: Duration::from_secs(60),
    memory: 1 << 30,
};
const INSPECT_LIMIT: Budget = Budget {
    time: Duration::from_secs(30),
    memory: 1 << 30,
};
const JOB_LIMIT: Budget = Budget {
    time: Duration::from_secs(600),
    memory: 1 << 30,
};
/// job に止めるよう頼んでから、片付けを待つ長さ。過ぎたら WASM を止める。
const JOB_GRACE: Duration = Duration::from_secs(10);
/// task の progress で受け取る data の上限。
const PROGRESS_DATA_MAX: usize = 8 << 20;
/// 波形の時間の上限をなくしたときに使う長さ。
const UNLIMITED: Duration = Duration::from_secs(60 * 60 * 24);

/// 1 つの Store に入れてよいインスタンス・テーブル・メモリの数。Store にはプラグインをいくつも入れる。
const STORE_ITEMS: usize = 1000;

/// WASM が返すバイト列（サムネイル・decode・excerpt・call）の上限。
const OUTPUT_MAX: usize = 256 << 20;

const TICK: Duration = Duration::from_millis(100);

fn engine() -> &'static Engine {
    static E: OnceLock<Engine> = OnceLock::new();
    E.get_or_init(|| {
        let mut config = Config::new();
        config.epoch_interruption(true);
        let engine = Engine::new(&config).expect("WASM の実行環境を作れない");
        let ticker = engine.clone();
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(TICK);
                ticker.increment_epoch();
            }
        });
        engine
    })
}

#[derive(Debug)]
struct TimedOut(Duration);

impl std::fmt::Display for TimedOut {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} 秒以内に終わりませんでした", self.0.as_secs())
    }
}

impl std::error::Error for TimedOut {}

#[derive(Debug)]
struct Stopped;

impl std::fmt::Display for Stopped {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "処理を中止しました")
    }
}

impl std::error::Error for Stopped {}

fn store(state: HostState) -> Store<HostState> {
    let mut store = Store::new(engine(), state);
    store.limiter(|s| &mut s.limits);
    store.epoch_deadline_callback(|mut s| {
        let st = s.data_mut();
        if st.stopping() {
            return Err(wasmtime::Error::new(Stopped));
        }
        if st.job.as_ref().is_some_and(JobCtx::stopping)
            && st.stop_seen.get_or_insert_with(Instant::now).elapsed() > JOB_GRACE
        {
            return Err(wasmtime::Error::new(Stopped));
        }
        if st.started.elapsed().saturating_sub(st.outside) > st.limit {
            return Err(wasmtime::Error::new(TimedOut(st.limit)));
        }
        Ok(UpdateDeadline::Continue(1))
    });
    store
}

fn limits(memory: usize) -> StoreLimits {
    StoreLimitsBuilder::new()
        .memory_size(memory)
        .instances(STORE_ITEMS)
        .tables(STORE_ITEMS)
        .memories(STORE_ITEMS)
        .trap_on_grow_failure(true)
        .build()
}

fn start(store: &mut Store<HostState>, budget: Budget) {
    let st = store.data_mut();
    st.limit = budget.time;
    st.limits = limits(budget.memory);
    st.started = Instant::now();
    st.outside = Duration::ZERO;
    store.set_epoch_deadline(1);
}

fn failed(id: &str, e: &wasmtime::Error) -> String {
    match e.downcast_ref::<TimedOut>() {
        Some(t) => format!(
            "プラグイン「{id}」の処理が {} 秒以内に終わらなかったため、停止しました",
            t.0.as_secs()
        ),
        None => format!("{id}: {e}"),
    }
}

/// ライブラリが持つ情報。permissions に library を書いたプラグインに渡す。
#[derive(Debug, Clone)]
pub struct ItemInfo {
    pub id: String,
    pub name: String,
    pub note: bool,
    /// 入っているいちばん内側のフォルダの ID・名前・道筋
    pub folder: Option<(String, String, String)>,
    pub tags: Vec<String>,
    pub memo: String,
    pub url: Option<String>,
}

impl ItemInfo {
    fn to_wit(&self) -> types::ItemInfo {
        types::ItemInfo {
            id: self.id.clone(),
            name: self.name.clone(),
            note: self.note,
            folder: self
                .folder
                .clone()
                .map(|(id, name, path)| types::FolderInfo { id, name, path }),
            tags: self.tags.clone(),
            meta: types::ItemMeta {
                memo: self.memo.clone(),
                url: self.url.clone(),
            },
        }
    }
}

/// targets に渡すもの 1 つ。ext はノートなら md。
pub struct TargetFile<'a> {
    pub ext: &'a str,
    pub note: bool,
    pub path: &'a Path,
    pub info: Option<ItemInfo>,
}

fn inputs<'a>(files: &[TargetFile<'a>]) -> Vec<Input<'a>> {
    files
        .iter()
        .map(|m| (m.ext, m.path, if m.note { READ_NOTE } else { READ_ASSET }))
        .collect()
}

/// run_files が files に振った handles を、targets の形にする。
fn targets_of(files: &[TargetFile], handles: Vec<File>) -> Vec<types::Target> {
    files
        .iter()
        .zip(handles)
        .map(|(m, file)| types::Target {
            format: m.ext.to_owned(),
            file,
        })
        .collect()
}

/// ID からライブラリの情報を引く。
pub type Lookup = Arc<dyn Fn(&str) -> Option<ItemInfo> + Send + Sync>;

/// library・embed がライブラリを引く窓口。
pub struct Env {
    /// embed を使えるか。AI 機能が有効で、モデルが入っているとき。
    pub ai: bool,
    /// 内容での検索の索引がある場所（サムネイルの置き場）。
    pub thumbs: PathBuf,
    pub info: Lookup,
}

/// 呼び出しの種類。使える関数が変わる。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Context {
    Menu,
    Hook,
    /// スクリプトから呼ぶ call。作ったものは終わってから取り込む。
    Call,
    /// job。作ったものはその場で取り込む。
    Job,
    /// 右クリックメニュー・フック・call・job のほか。ライブラリを書き換えられない
    Other,
}

/// job が作ったものと進み具合の受け手。
pub trait JobSink: Send + Sync {
    /// data は画面のスクリプトに渡す JSON。None なら前に渡したものを残す。
    fn progress(&self, value: Option<f32>, text: String, data: Option<Value>);
    /// files の create で用意したファイルを、job を始めたときの置き場に取り込む。
    fn import(&self, path: PathBuf, name: Option<String>) -> Result<(), String>;
    fn note(&self, name: String, body: String) -> Result<(), String>;
}

/// 動かしている job。
pub struct JobCtx {
    pub sink: Arc<dyn JobSink>,
    pub stop: Arc<AtomicBool>,
}

impl JobCtx {
    fn stopping(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }
}

/// run-menu の結果の出し方。
pub enum MenuShown {
    None,
    Toast {
        text: String,
        level: &'static str,
    },
    Overlay {
        title: Option<String>,
        rows: Vec<(String, String)>,
    },
    /// state は画面の entry() に渡す JSON。
    Screen {
        id: String,
        state: Option<serde_json::Value>,
    },
}

/// run-menu・added の中で頼まれ、終わってからアプリが起こすこと。target は渡したものの順番。
pub enum Action {
    Copy(String),
    Note {
        name: String,
        body: String,
    },
    Asset {
        path: PathBuf,
        name: Option<String>,
    },
    /// base は、プラグインが読んだときの本文。
    Body {
        target: usize,
        body: String,
        base: String,
    },
    Rename {
        target: usize,
        name: String,
    },
    Tags {
        target: usize,
        tags: Vec<String>,
    },
    Replace {
        target: usize,
        path: PathBuf,
    },
    Export {
        path: PathBuf,
        name: String,
    },
}

pub struct MenuRun {
    pub shown: MenuShown,
    pub ran: Ran,
}

/// 頼まれたこと。
pub struct Ran {
    /// 頼んだプラグインの名前。
    pub plugin: String,
    pub actions: Vec<Action>,
    /// files の create で用意したファイルの置き場。起こし終えるまで持っておく。
    pub scratch: Option<Scratch>,
}

/// files の create で用意したファイルの置き場。手放すと消す。
pub struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Err(e) = fs::remove_dir_all(&self.0) {
            log::warn!(
                "プラグインの作業用フォルダを消せない: {}: {e}",
                self.0.display()
            );
        }
    }
}

pub struct HostState {
    wasi: WasiCtx,
    table: ResourceTable,
    files: Vec<PathBuf>,
    /// files と同じ順の、中身を読むのに要る権限。
    need: Vec<Option<&'static str>>,
    /// files と同じ順の、ライブラリの情報。
    items: Vec<Option<ItemInfo>>,
    /// files の頭からこの数だけが targets。
    targets: usize,
    context: Context,
    /// プラグインの関数を呼んでいる場面。使える権限が決まる。
    scene: Scene,
    env: Option<Arc<Env>>,
    created: Vec<u32>,
    added: Vec<u32>,
    exported: Option<u32>,
    actions: Vec<Action>,
    /// targets の番号ごとの、プラグインが最初に読んだときのノートの本文。
    bases: HashMap<usize, String>,
    scratch: Option<Scratch>,
    /// task の temp-dir で渡した、job の一時フォルダ。job が終わると消す。
    job_temp: Option<Scratch>,
    current: String,
    index: usize,
    reg: Option<Arc<Registry>>,
    reads: Option<Reads>,
    started: Instant,
    limit: Duration,
    limits: StoreLimits,
    outside: Duration,
    stop: Option<Arc<AtomicBool>>,
    /// extract で渡した出力先の handle と、まだ書ける大きさ。
    outputs: HashMap<u32, u64>,
    /// 書ききった出力先の番号を知らせる先。
    finished: Option<SyncSender<usize>>,
    job: Option<JobCtx>,
    /// job に渡された項目。
    job_targets: Vec<types::Target>,
    /// job に止めるよう頼んだのに気づいた時刻。
    stop_seen: Option<Instant>,
    /// 秘匿ライブラリのファイルを、メディアの読み込みやコマンドに渡すために復号したもの。handle ごと。
    locals: HashMap<u32, store::Local>,
    readers: HashMap<u32, store::Reader>,
    reader_order: Vec<u32>,
    writers: HashMap<u32, BufWriter<FsFile>>,
    writer_order: Vec<u32>,
}

const OPEN_FILES_MAX: usize = 32;

fn touch_order(order: &mut Vec<u32>, handle: u32) {
    if let Some(i) = order.iter().position(|&h| h == handle) {
        order.remove(i);
    }
    order.push(handle);
}

impl HostState {
    fn new(reg: Option<Arc<Registry>>) -> HostState {
        // 環境変数・ファイル・ネットワークは何も渡さない
        HostState {
            wasi: WasiCtx::builder().build(),
            table: ResourceTable::new(),
            files: Vec::new(),
            need: Vec::new(),
            items: Vec::new(),
            targets: 0,
            context: Context::Other,
            scene: Scene::Show,
            env: None,
            created: Vec::new(),
            added: Vec::new(),
            exported: None,
            actions: Vec::new(),
            bases: HashMap::new(),
            scratch: None,
            job_temp: None,
            current: String::new(),
            index: 0,
            reg,
            reads: None,
            started: Instant::now(),
            limit: Duration::ZERO,
            limits: limits(THUMBNAIL_LIMIT.memory),
            outside: Duration::ZERO,
            stop: None,
            outputs: HashMap::new(),
            finished: None,
            job: None,
            job_targets: Vec::new(),
            stop_seen: None,
            locals: HashMap::new(),
            readers: HashMap::new(),
            reader_order: Vec::new(),
            writers: HashMap::new(),
            writer_order: Vec::new(),
        }
    }

    /// task の stopping が返すもの。job に止めるよう頼んだときも true。
    fn task_stopping(&self) -> bool {
        self.stopping() || self.job.as_ref().is_some_and(JobCtx::stopping)
    }

    /// 待つあいだに、止めるよう頼まれたかを確かめる関数。
    fn stop_probe(&self) -> impl Fn() -> bool + use<> {
        let stop = self.stop.clone();
        let job = self.job.as_ref().map(|j| Arc::clone(&j.stop));
        let reg = self.reg.clone();
        move || {
            stop.as_ref().is_some_and(|s| s.load(Ordering::Relaxed))
                || job.as_ref().is_some_and(|s| s.load(Ordering::Relaxed))
                || reg.as_ref().is_some_and(|r| r.stopped())
        }
    }

    /// job の中なら、その受け手。
    fn job_sink(&self) -> Option<Arc<dyn JobSink>> {
        match self.context {
            Context::Job => self.job.as_ref().map(|j| Arc::clone(&j.sink)),
            _ => None,
        }
    }

    /// 止めるよう頼まれたか。プラグインを読み直すときは、Registry ごと止める。
    fn stopping(&self) -> bool {
        self.stop
            .as_ref()
            .is_some_and(|s| s.load(Ordering::Relaxed))
            || self.reg.as_ref().is_some_and(|r| r.stopped())
    }

    fn command(&self, name: &str) -> Result<PathBuf, String> {
        let reg = self
            .reg
            .as_ref()
            .ok_or("現在は外部ツールを実行できません")?;
        let dep = reg.plugins[self.index]
            .manifest
            .declares(name)
            .ok_or_else(|| {
                format!(
                    "外部ツール「{name}」が plugin.json の dependencies の commands に記載されていません"
                )
            })?;
        commands::check(name, dep).map_err(|u| match u {
            commands::Unmet::Missing => format!("{name} が見つかりません"),
            commands::Unmet::Old(v) => format!("{name} のバージョン（{v}）が古すぎます"),
            commands::Unmet::Unknown(e) => format!("{name} のバージョンを確認できません：{e}"),
        })
    }

    /// targets を書き換える頼みは右クリックメニューとフックの後で起こすので、job の中では受けない。
    fn outside_job(&self, what: &str) -> Result<(), String> {
        if self.job.is_some() {
            return Err(format!("{what} は job 内では使用できません"));
        }
        Ok(())
    }

    fn owner(&self) -> Result<String, String> {
        let reg = self
            .reg
            .as_ref()
            .ok_or("現在は外部ツールを実行できません")?;
        Ok(reg.plugins[self.index].manifest.id.clone())
    }

    fn created(&self, f: &File) -> Result<&Path, String> {
        if !self.created.contains(&f.handle) {
            return Err("files の create で用意したファイルではありません".into());
        }
        self.path(f)
    }

    fn path(&self, f: &File) -> Result<&Path, String> {
        self.files
            .get(f.handle as usize)
            .map(PathBuf::as_path)
            .ok_or_else(|| "プラグインに渡されていないファイルです".into())
    }

    /// 中身を読むファイルの場所。targets のノートは read.note、素材は read.asset の権限が要る。
    fn readable(&self, f: &File) -> Result<&Path, String> {
        let path = self.path(f)?;
        if let Some(p) = self.need.get(f.handle as usize).copied().flatten() {
            let reg = self.reg.as_ref().ok_or("現在はファイルを読み取れません")?;
            if !reg
                .permissions_at(self.index, self.scene)
                .iter()
                .any(|x| x == p)
            {
                return Err(format!(
                    "plugin.json の permissions に「{p}」が記載されていないため、このファイルを読み取れません"
                ));
            }
        }
        Ok(path)
    }

    /// メディアの読み込みやコマンドに渡すファイルの場所。秘匿ライブラリの中なら、一時フォルダに復号したもの。
    fn local(&mut self, f: &File) -> Result<PathBuf, String> {
        let path = self.readable(f)?.to_owned();
        self.close_writer(f.handle)?;
        self.close_reader(f.handle);
        if !store::sealed(&path) {
            return Ok(path);
        }
        if let Some(l) = self.locals.get(&f.handle) {
            return Ok(l.path().to_owned());
        }
        let l = store::local(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let p = l.path().to_owned();
        self.locals.insert(f.handle, l);
        Ok(p)
    }

    fn close_reader(&mut self, handle: u32) {
        self.readers.remove(&handle);
        if let Some(i) = self.reader_order.iter().position(|&h| h == handle) {
            self.reader_order.remove(i);
        }
    }

    fn write_handle(&mut self, handle: u32, path: &Path, data: &[u8]) -> Result<(), String> {
        if !self.writers.contains_key(&handle) && self.writers.len() >= OPEN_FILES_MAX {
            if let Some(old) = self.writer_order.first().copied() {
                self.close_writer(old)?;
            }
        }
        let w = match self.writers.entry(handle) {
            Entry::Occupied(e) => e.into_mut(),
            Entry::Vacant(e) => {
                let file = fs::OpenOptions::new()
                    .append(true)
                    .open(path)
                    .map_err(|e| e.to_string())?;
                e.insert(BufWriter::new(file))
            }
        };
        touch_order(&mut self.writer_order, handle);
        w.write_all(data).map_err(|e| e.to_string())
    }

    fn flush_writer(&mut self, handle: u32) -> Result<(), String> {
        if let Some(w) = self.writers.get_mut(&handle) {
            w.flush().map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn close_writer(&mut self, handle: u32) -> Result<(), String> {
        if let Some(i) = self.writer_order.iter().position(|&h| h == handle) {
            self.writer_order.remove(i);
        }
        if let Some(mut w) = self.writers.remove(&handle) {
            w.flush().map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn flush_writers(&mut self) -> Result<(), String> {
        self.writer_order.clear();
        let mut first = None;
        for (_, mut w) in self.writers.drain() {
            if let Err(e) = w.flush()
                && first.is_none()
            {
                first = Some(e.to_string());
            }
        }
        match first {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    /// targets の何番目か。
    fn target(&self, f: &File) -> Result<usize, String> {
        let i = f.handle as usize;
        if i < self.targets {
            Ok(i)
        } else {
            Err("targets のファイルではありません".into())
        }
    }

    fn note_target(&self, f: &File) -> Result<usize, String> {
        let i = self.target(f)?;
        match self.items.get(i).and_then(Option::as_ref) {
            Some(it) if it.note => Ok(i),
            _ => Err("ノートではありません".into()),
        }
    }

    fn asset_target(&self, f: &File) -> Result<usize, String> {
        let i = self.target(f)?;
        match self.items.get(i).and_then(Option::as_ref) {
            Some(it) if !it.note => Ok(i),
            _ => Err("素材ではありません".into()),
        }
    }

    fn menu_only(&self, what: &str) -> Result<(), String> {
        match self.context {
            Context::Menu => Ok(()),
            Context::Hook => Err(format!("{what} はフック内では使用できません")),
            Context::Call => Err(format!("{what} は call 内では使用できません")),
            Context::Job => Err(format!("{what} は job 内では使用できません")),
            Context::Other => Err(format!("{what} は右クリックメニュー内でのみ利用できます")),
        }
    }

    fn acting(&self, what: &str) -> Result<(), String> {
        match self.context {
            Context::Menu | Context::Hook | Context::Call | Context::Job => Ok(()),
            Context::Other => Err(format!(
                "{what} は右クリックメニュー・フック・call・job 内でのみ利用できます"
            )),
        }
    }

    /// 接続できる場面か。
    fn connecting(&self, what: &str) -> Result<(), String> {
        if self.scene.connects() {
            Ok(())
        } else {
            Err(format!(
                "{what} は URL 表示・call・job・右クリックメニュー・フック内でのみ利用できます"
            ))
        }
    }

    /// コアの操作の一覧で、method を呼べるか確かめる。id は対象の項目。
    fn allow(&self, method: &str, id: Option<&str>) -> Result<(), String> {
        let reg = self
            .reg
            .as_ref()
            .ok_or("現在はライブラリを操作できません")?;
        let permissions = reg.permissions_at(self.index, self.scene);
        let scope: Vec<String> = self.items[..self.targets.min(self.items.len())]
            .iter()
            .flatten()
            .map(|it| it.id.clone())
            .collect();
        let caller = Caller::Plugin {
            permissions: &permissions,
            scope: &scope,
            action: self.context != Context::Other,
        };
        let p = id.map_or(Value::Null, |id| serde_json::json!({ "id": id }));
        ops::check(&caller, method, &p)
            .map(|_| ())
            .map_err(String::from)
    }

    /// targets の i 番目の項目の ID。
    fn id_of(&self, i: usize) -> Option<&str> {
        self.items
            .get(i)
            .and_then(Option::as_ref)
            .map(|it| it.id.as_str())
    }

    /// 作業用の置き場に、空のファイルを用意する。
    fn scratch_file(&mut self, name: &str) -> Result<File, String> {
        library::check_name(name)?;
        let dir = match &self.scratch {
            Some(s) => s.0.clone(),
            None => {
                let dir = store::work_dir(&format!("plugin-{}", uuid::Uuid::new_v4().simple()));
                fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
                self.scratch = Some(Scratch(dir.clone()));
                dir
            }
        };
        let path = dir.join(name);
        FsFile::create_new(&path).map_err(|e| format!("「{name}」を用意できません：{e}"))?;
        let ext = path
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or_default()
            .to_lowercase();
        let handle = u32::try_from(self.files.len()).map_err(|e| e.to_string())?;
        self.files.push(path);
        self.need.push(None);
        Ok(File {
            handle,
            ext,
            size: 0,
            folder: false,
        })
    }

    fn env(&self) -> Result<&Env, String> {
        self.env
            .as_deref()
            .ok_or_else(|| "現在はライブラリを読み取れません".into())
    }

    fn ai(&self) -> Result<&Env, String> {
        let env = self.env()?;
        if !env.ai {
            return Err(
                "AI 機能が無効か、モデルがインストールされていないため、embed を利用できません"
                    .into(),
            );
        }
        Ok(env)
    }
}

impl WasiView for HostState {
    fn ctx(&mut self) -> WasiCtxView<'_> {
        WasiCtxView {
            ctx: &mut self.wasi,
            table: &mut self.table,
        }
    }
}

impl types::Host for HostState {}

impl patchouli::plugin::commands::Host for HostState {
    fn available(&mut self, name: String) -> bool {
        self.command(&name).is_ok()
    }

    fn run(
        &mut self,
        name: String,
        args: Vec<CommandArg>,
        timeout_ms: Option<u32>,
    ) -> Result<CommandOutput, String> {
        let path = self.command(&name)?;
        let args = args
            .into_iter()
            .map(|a| match a {
                CommandArg::Text(s) => Ok(s.into()),
                CommandArg::File(f) => Ok(self.local(&f)?.into_os_string()),
            })
            .collect::<Result<Vec<_>, String>>()?;
        let timeout = timeout_ms
            .map_or(commands::TIMEOUT, |ms| {
                std::time::Duration::from_millis(u64::from(ms))
            })
            .min(commands::TIMEOUT_MAX);
        let stop = self.stop_probe();
        let begun = Instant::now();
        let out = commands::run(&path, &args, timeout, stop);
        self.outside += begun.elapsed();
        let out = out?;
        Ok(CommandOutput {
            code: out.code,
            stdout: out.stdout,
            stderr: out.stderr,
        })
    }

    fn spawn(
        &mut self,
        key: String,
        name: String,
        args: Vec<String>,
        opts: SpawnOptions,
    ) -> Result<(), String> {
        let path = self.command(&name)?;
        let owner = self.owner()?;
        let args: Vec<_> = args.into_iter().map(std::ffi::OsString::from).collect();
        let opts = commands::SpawnOpts {
            env: opts.env,
            cwd: opts.cwd.map(PathBuf::from),
            stdin: opts.stdin,
        };
        let reg = self.reg.clone();
        commands::spawn(&owner, &key, &name, &path, &args, opts, || {
            reg.as_ref().is_none_or(|r| r.stopped())
        })
    }

    fn status(&mut self, key: String) -> Spawned {
        let Ok(owner) = self.owner() else {
            return Spawned::None;
        };
        match commands::status(&owner, &key) {
            commands::Spawned::None => Spawned::None,
            commands::Spawned::Running => Spawned::Running,
            commands::Spawned::Exited(out) => Spawned::Exited(CommandOutput {
                code: out.code,
                stdout: out.stdout,
                stderr: out.stderr,
            }),
        }
    }

    fn output(&mut self, key: String) -> Option<CommandOutput> {
        let out = commands::output(&self.owner().ok()?, &key)?;
        Some(CommandOutput {
            code: out.code,
            stdout: out.stdout,
            stderr: out.stderr,
        })
    }

    fn write(&mut self, key: String, data: Vec<u8>) -> Result<(), String> {
        commands::write(&self.owner()?, &key, data)
    }

    fn close_stdin(&mut self, key: String) -> Result<(), String> {
        commands::close_stdin(&self.owner()?, &key)
    }

    fn stop(&mut self, key: String) {
        if let Ok(owner) = self.owner() {
            commands::stop(&owner, &key);
        }
    }

    fn running(&mut self) -> Vec<String> {
        self.owner()
            .map(|owner| commands::running(&owner))
            .unwrap_or_default()
    }

    fn temp_dir(&mut self, key: String) -> Result<String, String> {
        path_string(commands::temp_dir(&self.owner()?, &key)?)
    }

    fn work_dir(&mut self) -> Result<String, String> {
        path_string(commands::work_dir(&self.owner()?)?)
    }
}

fn path_string(p: PathBuf) -> Result<String, String> {
    p.into_os_string()
        .into_string()
        .map_err(|_| "フォルダのパスを文字列にできません".to_owned())
}

impl HostState {
    /// plugin.json の models に書いた name の、ダウンロードし終えたファイル。
    fn model(&self, name: &str) -> Option<PathBuf> {
        let p = &self.reg.as_ref()?.plugins[self.index];
        models::path(&p.manifest.id, &p.models, name)
    }
}

impl patchouli::plugin::models::Host for HostState {
    fn path(&mut self, name: String) -> Option<String> {
        self.model(&name)?.into_os_string().into_string().ok()
    }

    fn open(&mut self, name: String) -> Result<File, String> {
        let path = self.model(&name).ok_or_else(|| {
            format!("models の「{name}」が存在しないか、ダウンロードが完了していません")
        })?;
        let size = fs::metadata(&path)
            .map_err(|e| format!("{name}: {e}"))?
            .len();
        let ext = path
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or_default()
            .to_lowercase();
        let handle = u32::try_from(self.files.len()).map_err(|e| e.to_string())?;
        self.files.push(path);
        self.need.push(None);
        Ok(File {
            handle,
            ext,
            size,
            folder: false,
        })
    }
}

impl patchouli::plugin::host::Host for HostState {
    fn read(&mut self, f: File, offset: u64, len: u32) -> Result<Vec<u8>, String> {
        if f.folder {
            return Err(
                "フォルダ素材は read で読み込めません（entries と open-entry を使用してください）"
                    .into(),
            );
        }
        let path = self.readable(&f)?.to_owned();
        self.flush_writer(f.handle)?;
        if let Ok(i) = self.note_target(&f)
            && !self.bases.contains_key(&i)
        {
            self.bases.insert(i, library::merge::file_body(&path)?);
        }
        if !self.readers.contains_key(&f.handle) && self.readers.len() >= OPEN_FILES_MAX {
            if let Some(old) = self.reader_order.first().copied() {
                self.close_reader(old);
            }
        }
        let file = match self.readers.entry(f.handle) {
            Entry::Occupied(e) => e.into_mut(),
            Entry::Vacant(e) => {
                let r = store::open(&path).map_err(|e| e.to_string())?;
                e.insert(r)
            }
        };
        touch_order(&mut self.reader_order, f.handle);
        read_from(file, offset, len)
    }

    fn write(&mut self, f: File, data: Vec<u8>) -> Result<(), String> {
        let left = *self
            .outputs
            .get(&f.handle)
            .ok_or("extract で受け取ったファイルではありません")?;
        let rest = left
            .checked_sub(data.len() as u64)
            .ok_or("entries で返したサイズを超えて書き込もうとしました")?;
        self.outputs.insert(f.handle, rest);
        let path = self.path(&f)?.to_owned();
        self.write_handle(f.handle, &path, &data)?;
        if rest == 0 {
            self.close_writer(f.handle)?;
            if !data.is_empty()
                && let Some(finished) = &self.finished
            {
                // 受け手が追いつくまで待つ。待っている時間は制限時間に数えない
                let begun = Instant::now();
                let _ = finished.send(f.handle as usize - 1);
                self.outside += begun.elapsed();
            }
        }
        Ok(())
    }

    fn entries(&mut self, f: File) -> Result<Vec<types::FolderEntry>, String> {
        let dir = self.readable(&f)?;
        if !store::is_dir(dir) {
            return Err("フォルダの素材ではありません".into());
        }
        Ok(library::folder::files(dir)
            .into_iter()
            .map(|x| types::FolderEntry {
                path: x.path,
                size: x.size,
                mtime: x.mtime as u64,
            })
            .collect())
    }

    /// 開いたファイルを読むには、フォルダと同じ権限が要る。
    fn open_entry(&mut self, f: File, path: String) -> Result<File, String> {
        let dir = self.readable(&f)?;
        if !store::is_dir(dir) {
            return Err("フォルダの素材ではありません".into());
        }
        let p = library::folder::inner(dir, &path)?;
        let m = store::metadata(&p).map_err(|e| format!("{path}: {e}"))?;
        if m.is_dir() {
            return Err(format!("{path}: フォルダは開けません"));
        }
        let ext = p
            .extension()
            .and_then(|x| x.to_str())
            .unwrap_or_default()
            .to_lowercase();
        let need = self.need.get(f.handle as usize).copied().flatten();
        let handle = u32::try_from(self.files.len()).map_err(|e| e.to_string())?;
        self.files.push(p);
        self.need.push(need);
        Ok(File {
            handle,
            ext,
            size: m.len(),
            folder: false,
        })
    }

    fn image_size(&mut self, f: File) -> Option<types::Dimensions> {
        let path = self.readable(&f).ok()?.to_owned();
        self.flush_writer(f.handle).ok()?;
        let (width, height) = library::image_size(&path)?;
        Some(types::Dimensions { width, height })
    }

    fn image_thumbnail(&mut self, f: File, edge: u32) -> Result<Vec<u8>, String> {
        let path = self.readable(&f)?.to_owned();
        self.flush_writer(f.handle)?;
        let begun = Instant::now();
        let png = thumb::shrink(&path, edge);
        self.outside += begun.elapsed();
        png
    }

    fn media_info(&mut self, f: File) -> Result<types::MediaMeta, String> {
        let path = self.local(&f)?;
        let begun = Instant::now();
        let info = patchouli_media::info(&path);
        self.outside += begun.elapsed();
        let info = info?;
        Ok(types::MediaMeta {
            duration: info.duration,
            video: info
                .video
                .map(|(width, height)| types::Dimensions { width, height }),
            audio: info.audio,
        })
    }

    fn video_frame(&mut self, f: File, at: f64, edge: u32) -> Result<Vec<u8>, String> {
        if edge == 0 {
            return Err("edge は 1 以上にしてください".into());
        }
        let path = self.local(&f)?;
        let begun = Instant::now();
        let png = patchouli_media::video_frame(&path, at, edge).and_then(|fr| {
            let img = image::RgbaImage::from_raw(fr.width, fr.height, fr.rgba)
                .ok_or("フレームのサイズが一致しません")?;
            let rgb = image::DynamicImage::ImageRgba8(img).into_rgb8();
            thumb::encode(image::DynamicImage::ImageRgb8(rgb), edge)
        });
        self.outside += begun.elapsed();
        png
    }

    fn decode_audio(
        &mut self,
        f: File,
        start: f64,
        end: Option<f64>,
        sample_rate: u32,
    ) -> Result<Vec<f32>, String> {
        let path = self.local(&f)?;
        let begun = Instant::now();
        let pcm = patchouli_media::decode_audio(&path, start, end, sample_rate, OUTPUT_MAX / 4);
        self.outside += begun.elapsed();
        pcm
    }

    fn setting(&mut self, key: String) -> Option<types::SettingValue> {
        let v = self.reg.as_ref()?.setting(self.index, &key)?;
        let w = to_wit(&v);
        if let Some(r) = &mut self.reads {
            r.insert(key, v);
        }
        w
    }

    fn get_data(&mut self, key: String) -> Option<String> {
        self.reg.as_ref()?.data(self.index, &key)
    }

    fn set_data(&mut self, key: String, value: Option<String>) -> Result<(), String> {
        self.reg
            .as_ref()
            .ok_or("現在は値を保存できません")?
            .set_data(self.index, &key, value)
    }

    fn fetch(&mut self, req: types::Request) -> Result<types::Fetched, String> {
        self.connecting("fetch ")?;
        let reg = Arc::clone(self.reg.as_ref().ok_or("現在は接続できません")?);
        let i = self.index;
        let url = net::parse(&req.url)?;
        reg.may_fetch_at(i, url.host_str().unwrap_or_default())?;
        let method = match req.method {
            types::Method::Get => net::Method::Get,
            types::Method::Post => net::Method::Post,
            types::Method::Put => net::Method::Put,
            types::Method::Patch => net::Method::Patch,
            types::Method::Delete => net::Method::Delete,
        };
        let headers: Vec<(String, String)> =
            req.headers.into_iter().map(|h| (h.name, h.value)).collect();
        let body = req.body;
        let timeout = net::timeout_of(req.timeout_ms);
        let shown = url.to_string();
        let (tx, rx) = mpsc::channel();
        // 止めるよう頼まれたら応答を待たずに戻れるよう、裏のスレッドで送る。通信は打ち切りの時間まで裏に残る
        std::thread::spawn(move || {
            let sent = net::Request {
                method,
                url: &url,
                headers: &headers,
                body: body.as_deref(),
                timeout,
            };
            let allow = |u: &net::Url| reg.may_fetch_at(i, u.host_str().unwrap_or_default());
            let _ = tx.send(net::send(&sent, allow));
        });
        let stop = self.stop_probe();
        let begun = Instant::now();
        let got = loop {
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(r) => break r,
                Err(RecvTimeoutError::Timeout) if !stop() => {}
                Err(RecvTimeoutError::Timeout) => {
                    break Err(format!(
                        "{shown}: キャンセルされたため、応答の待機を中止しました"
                    ));
                }
                Err(RecvTimeoutError::Disconnected) => {
                    break Err(format!("{shown}: 通信が途中で中断されました"));
                }
            }
        };
        self.outside += begun.elapsed();
        let r = got?;
        Ok(types::Fetched {
            status: r.head.status,
            url: r.head.url,
            headers: r
                .headers
                .into_iter()
                .map(|(name, value)| types::Header { name, value })
                .collect(),
            content_type: r.head.kind,
            body: r.body,
        })
    }

    fn log(&mut self, message: String) {
        log::info!("[{}] {message}", self.current);
        logs::push(&self.current, logs::Level::Info, &message);
    }
}

impl patchouli::plugin::items::Host for HostState {
    fn get(&mut self, f: File) -> Result<types::ItemInfo, String> {
        let i = self.target(&f)?;
        let info = self
            .items
            .get(i)
            .and_then(Option::as_ref)
            .ok_or("ライブラリの項目ではないファイルです")?;
        self.allow("items.get", Some(&info.id))?;
        Ok(info.to_wit())
    }

    fn rename(&mut self, f: File, name: String) -> Result<(), String> {
        self.outside_job("items の rename")?;
        let target = self.target(&f)?;
        self.allow("items.rename", self.id_of(target))?;
        library::check_name(&name)?;
        self.actions.push(Action::Rename { target, name });
        Ok(())
    }

    fn set_tags(&mut self, f: File, tags: Vec<String>) -> Result<(), String> {
        self.outside_job("items の set-tags")?;
        let target = self.target(&f)?;
        self.allow("items.setTags", self.id_of(target))?;
        let mut out: Vec<String> = Vec::new();
        for t in tags.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
            if !out.iter().any(|x| x == t) {
                out.push(t.to_owned());
            }
        }
        self.actions.push(Action::Tags { target, tags: out });
        Ok(())
    }

    fn import(&mut self, f: File, name: Option<String>) -> Result<(), String> {
        self.allow("items.importData", None)?;
        let path = self.created(&f)?.to_owned();
        if self.added.contains(&f.handle) {
            return Err("このファイルはすでに登録されています".into());
        }
        if let Some(n) = &name {
            library::check_name(n)?;
        }
        self.close_writer(f.handle)?;
        self.added.push(f.handle);
        if let Some(sink) = self.job_sink() {
            let begun = Instant::now();
            let r = sink.import(path, name);
            self.outside += begun.elapsed();
            return r;
        }
        self.actions.push(Action::Asset { path, name });
        Ok(())
    }

    fn replace(&mut self, target: File, source: File) -> Result<(), String> {
        self.outside_job("items の replace")?;
        let target = self.asset_target(&target)?;
        self.allow("items.replace", self.id_of(target))?;
        let path = self.created(&source)?.to_owned();
        if self.added.contains(&source.handle) {
            return Err("このファイルはすでに使用されています".into());
        }
        self.close_writer(source.handle)?;
        self.added.push(source.handle);
        self.actions.push(Action::Replace { target, path });
        Ok(())
    }
}

impl patchouli::plugin::notes::Host for HostState {
    fn create(&mut self, name: String, body: String) -> Result<(), String> {
        self.allow("notes.create", None)?;
        library::check_name(&name)?;
        if let Some(sink) = self.job_sink() {
            let begun = Instant::now();
            let r = sink.note(name, body);
            self.outside += begun.elapsed();
            return r;
        }
        self.actions.push(Action::Note { name, body });
        Ok(())
    }

    fn write(&mut self, f: File, body: String) -> Result<(), String> {
        self.outside_job("notes の write")?;
        let target = self.note_target(&f)?;
        self.allow("notes.write", self.id_of(target))?;
        let base = match self.bases.get(&target) {
            Some(b) => b.clone(),
            None => library::merge::file_body(self.path(&f)?)?,
        };
        self.actions.push(Action::Body { target, body, base });
        Ok(())
    }
}

impl patchouli::plugin::export::Host for HostState {
    fn clipboard(&mut self, text: String) -> Result<(), String> {
        self.allow("export.clipboard", None)?;
        self.menu_only("export の clipboard")?;
        self.actions.push(Action::Copy(text));
        Ok(())
    }

    fn file(&mut self, f: File) -> Result<(), String> {
        self.allow("export.file", None)?;
        self.menu_only("export の file")?;
        let path = self.created(&f)?.to_owned();
        if self.exported.is_some() {
            return Err("一度に書き出せるファイルは 1 件のみです".into());
        }
        self.close_writer(f.handle)?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_owned();
        self.exported = Some(f.handle);
        self.actions.push(Action::Export { path, name });
        Ok(())
    }
}

impl patchouli::plugin::files::Host for HostState {
    fn create(&mut self, name: String) -> Result<File, String> {
        self.acting("files の create")?;
        let f = self.scratch_file(&name)?;
        self.created.push(f.handle);
        Ok(f)
    }

    fn write(&mut self, f: File, data: Vec<u8>) -> Result<(), String> {
        let path = self.created(&f)?.to_owned();
        self.write_handle(f.handle, &path, &data)
    }
}

impl patchouli::plugin::task::Host for HostState {
    fn progress(&mut self, value: Option<f32>, text: String, data: Option<String>) {
        let Some(sink) = self.job_sink() else { return };
        let value = value.filter(|v| v.is_finite()).map(|v| v.clamp(0.0, 1.0));
        let data = data.and_then(|d| {
            if d.len() > PROGRESS_DATA_MAX {
                log::warn!("task の progress の data が大きすぎるため渡さない");
                return None;
            }
            serde_json::from_str::<Value>(&d)
                .inspect_err(|e| log::warn!("task の progress の data が JSON ではない: {e}"))
                .ok()
        });
        sink.progress(value, text, data);
    }

    fn stopping(&mut self) -> bool {
        self.task_stopping()
    }

    fn sleep(&mut self, ms: u32) {
        if self.job_sink().is_none() {
            return;
        }
        let stop = self.stop_probe();
        let begun = Instant::now();
        let until = begun + Duration::from_millis(u64::from(ms));
        while !stop() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            std::thread::sleep(left.min(Duration::from_millis(50)));
        }
        self.outside += begun.elapsed();
    }

    fn targets(&mut self) -> Vec<types::Target> {
        self.job_targets.clone()
    }

    fn temp_dir(&mut self) -> Result<String, String> {
        if self.job_sink().is_none() {
            return Err("task の temp-dir は job 内でのみ利用できます".into());
        }
        if let Some(s) = &self.job_temp {
            return path_string(s.0.clone());
        }
        let dir = store::work_dir(&format!("plugin-job-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
        self.job_temp = Some(Scratch(dir.clone()));
        path_string(dir)
    }
}

impl patchouli::plugin::socket::Host for HostState {
    fn connect(
        &mut self,
        url: String,
        headers: Vec<types::Header>,
    ) -> Result<wasmtime::component::Resource<net::Socket>, String> {
        self.connecting("socket の connect")?;
        let reg = Arc::clone(self.reg.as_ref().ok_or("現在は接続できません")?);
        let i = self.index;
        let headers: Vec<(String, String)> =
            headers.into_iter().map(|h| (h.name, h.value)).collect();
        let begun = Instant::now();
        let s = net::connect(&url, &headers, |u| {
            reg.may_fetch_at(i, u.host_str().unwrap_or_default())
        });
        self.outside += begun.elapsed();
        self.table.push(s?).map_err(|e| e.to_string())
    }
}

impl patchouli::plugin::socket::HostConnection for HostState {
    fn send(
        &mut self,
        c: wasmtime::component::Resource<net::Socket>,
        m: patchouli::plugin::socket::Message,
    ) -> Result<(), String> {
        use patchouli::plugin::socket::Message;
        let s = self.table.get_mut(&c).map_err(|e| e.to_string())?;
        let begun = Instant::now();
        let r = s.send(match m {
            Message::Text(t) => net::Frame::Text(t),
            Message::Binary(b) => net::Frame::Binary(b),
        });
        self.outside += begun.elapsed();
        r
    }

    fn receive(
        &mut self,
        c: wasmtime::component::Resource<net::Socket>,
        timeout_ms: u32,
    ) -> Result<Option<patchouli::plugin::socket::Message>, String> {
        use patchouli::plugin::socket::Message;
        let stop = self.stop_probe();
        let s = self.table.get_mut(&c).map_err(|e| e.to_string())?;
        let begun = Instant::now();
        let until = begun + Duration::from_millis(u64::from(timeout_ms));
        // 止めるよう頼まれたら早めに戻れるよう、短く区切って待つ
        let got = loop {
            let left = until.saturating_duration_since(Instant::now());
            match s.receive(left.clamp(Duration::from_millis(1), Duration::from_millis(200))) {
                Ok(None) if !left.is_zero() && !stop() => {}
                r => break r,
            }
        };
        self.outside += begun.elapsed();
        Ok(got?.map(|f| match f {
            net::Frame::Text(t) => Message::Text(t),
            net::Frame::Binary(b) => Message::Binary(b),
        }))
    }

    fn drop(&mut self, c: wasmtime::component::Resource<net::Socket>) -> wasmtime::Result<()> {
        self.table.delete(c)?;
        Ok(())
    }
}

impl patchouli::plugin::search::Host for HostState {
    fn available(&mut self) -> bool {
        self.allow("search.embed", None).is_ok() && self.ai().is_ok()
    }

    fn embed(&mut self, s: String) -> Result<Vec<f32>, String> {
        self.allow("search.embed", None)?;
        self.ai()?;
        let begun = Instant::now();
        let v = embed::text("sentence similarity", &s);
        self.outside += begun.elapsed();
        Ok(v?)
    }

    fn content(&mut self, s: String, limit: u32) -> Result<Vec<types::SimilarItem>, String> {
        self.allow("search.content", None)?;
        let env = self.ai()?;
        let begun = Instant::now();
        let hits = search::similar(&env.thumbs, &s, limit as usize);
        let out = hits.map(|hs| {
            hs.into_iter()
                .filter_map(|(id, score)| {
                    Some(types::SimilarItem {
                        info: (env.info)(&id)?.to_wit(),
                        score,
                    })
                })
                .collect()
        });
        self.outside += begun.elapsed();
        out
    }
}

fn read_from(file: &mut store::Reader, offset: u64, len: u32) -> Result<Vec<u8>, String> {
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    file.take(u64::from(len.min(READ_MAX)))
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    Ok(buf)
}

pub fn read(path: &Path, offset: u64, len: u32) -> Result<Vec<u8>, String> {
    let mut file = store::open(path).map_err(|e| e.to_string())?;
    read_from(&mut file, offset, len)
}

fn to_wit(v: &Value) -> Option<types::SettingValue> {
    Some(match v {
        Value::Bool(b) => types::SettingValue::Toggle(*b),
        Value::Number(n) => types::SettingValue::Number(n.as_f64()?),
        Value::String(s) => types::SettingValue::Text(s.clone()),
        _ => return None,
    })
}

static COMPILED: OnceLock<PathBuf> = OnceLock::new();

/// コンパイルしたものを残す場所。決めなければ、毎回コンパイルする。
pub fn set_compiled_dir(dir: PathBuf) {
    let _ = COMPILED.set(dir);
}

/// 同じ WASM と実行環境なら、前にコンパイルしたものを読む。古いものや壊れたものは作り直す。
fn component(engine: &Engine, wasm: &[u8]) -> Result<Component, String> {
    let Some(dir) = COMPILED.get() else {
        return Component::new(engine, wasm).map_err(|e| e.to_string());
    };
    let mut env = std::hash::DefaultHasher::new();
    std::hash::Hash::hash(&engine.precompile_compatibility_hash(), &mut env);
    let env = std::hash::Hasher::finish(&env);
    // ファイルの頭に鍵を書いておき、別の WASM から作ったものを読まないようにする
    let key: [u8; 32] = Sha256::new()
        .chain_update(wasm)
        .chain_update(env.to_le_bytes())
        .finalize()
        .into();
    let name: String = key[..8].iter().map(|b| format!("{b:02x}")).collect();
    let path = dir.join(format!("{name}.cwasm"));
    if let Ok(saved) = fs::read(&path) {
        match saved.strip_prefix(&key[..]) {
            // 自分で書いたファイルだけを読む。合わない環境で作ったものは、ここで失敗する
            Some(body) => match unsafe { Component::deserialize(engine, body) } {
                Ok(c) => return Ok(c),
                Err(e) => log::warn!("コンパイル済みの WASM を読めない: {}: {e}", path.display()),
            },
            None => log::warn!("コンパイル済みの WASM の鍵が合わない: {}", path.display()),
        }
    }
    let bytes = engine
        .precompile_component(wasm)
        .map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4().simple()));
    let saved = fs::create_dir_all(dir)
        .and_then(|_| fs::write(&tmp, [&key[..], &bytes].concat()))
        .and_then(|_| fs::rename(&tmp, &path));
    if let Err(e) = saved {
        let _ = fs::remove_file(&tmp);
        log::warn!("コンパイルした WASM を残せない: {}: {e}", path.display());
    }
    unsafe { Component::deserialize(engine, &bytes) }.map_err(|e| e.to_string())
}

/// WASM が受け持つ役割。plugin.wit の役割ごとの world と合わせる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Role {
    Thumbnail,
    View,
    Details,
    Excerpt,
    Waveform,
    LinkThumbnail,
    LinkDetails,
    LinkExcerpt,
    Menu,
    Hook,
    Call,
    Code,
    Archive,
    Job,
    Inspect,
}

/// 役割ごとに export する interface と、その中の関数。
const ROLES: [(Role, &str, &[&str]); 15] = [
    (Role::Thumbnail, "thumbnail", &["thumbnail"]),
    (Role::View, "view", &["decode"]),
    (Role::Details, "details", &["details"]),
    (Role::Excerpt, "excerpt", &["excerpt"]),
    (Role::Waveform, "waveform", &["waveform"]),
    (Role::LinkThumbnail, "link-thumbnail", &["thumbnail"]),
    (Role::LinkDetails, "link-details", &["details"]),
    (Role::LinkExcerpt, "link-excerpt", &["excerpt"]),
    (Role::Menu, "menu", &["menu", "run-menu"]),
    (Role::Hook, "hook", &["hook"]),
    (Role::Call, "call", &["call"]),
    (Role::Code, "code", &["render"]),
    (Role::Archive, "archive", &["entries", "extract"]),
    (Role::Job, "job", &["run"]),
    (Role::Inspect, "inspect", &["applies", "inspect"]),
];

/// 役割と関数の名前ごとの、export の場所。
type Funcs = HashMap<(Role, &'static str), ComponentExportIndex>;

fn roles_of(engine: &Engine, component: &Component) -> Result<(Vec<Role>, Funcs), String> {
    let mut roles = Vec::new();
    let mut funcs = HashMap::new();
    let ty = component.component_type();
    for (name, _) in ty.exports(engine) {
        let Some(rest) = name.strip_prefix("patchouli:plugin/") else {
            continue;
        };
        check_version(rest)?;
        let iface = rest.split('@').next().unwrap_or(rest);
        let Some(&(role, _, fs)) = ROLES.iter().find(|(_, n, _)| *n == iface) else {
            continue;
        };
        let Some(at) = component.get_export_index(None, name) else {
            continue;
        };
        for &f in fs {
            let i = component
                .get_export_index(Some(&at), f)
                .ok_or_else(|| format!("{iface} の {f} が見つかりません"))?;
            funcs.insert((role, f), i);
        }
        roles.push(role);
    }
    Ok((roles, funcs))
}

fn parse_version(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.split('.').map(|x| x.parse::<u64>().ok());
    let r = (it.next()??, it.next()??, it.next()??);
    it.next().is_none().then_some(r)
}

/// 同じマイナー版（1.0 からは同じメジャー版）で、アプリの版以下のものだけを読む。
fn check_version(name: &str) -> Result<(), String> {
    let (hm, hn, hp) = WIT_VERSION;
    let host = format!("{hm}.{hn}.{hp}");
    let v = name.split_once('@').map_or("", |(_, v)| v);
    let Some((m, n, p)) = parse_version(v) else {
        return Err(format!(
            "プラグインの SDK バージョン（{v}）の形式が正しくありません"
        ));
    };
    let compatible = m == hm && (m > 0 || n == hn);
    if compatible && (m, n, p) <= WIT_VERSION {
        Ok(())
    } else if (m, n, p) > WIT_VERSION {
        Err(format!(
            "プラグインの SDK バージョン（{v}）がアプリ（{host}）より新しいため、読み込めません"
        ))
    } else {
        Err(format!(
            "プラグインの SDK バージョン（{v}）に互換性がないため、読み込めません"
        ))
    }
}

pub struct Prepared {
    pre: InstancePre<HostState>,
    roles: Vec<Role>,
    funcs: Arc<Funcs>,
}

/// interface を渡す権限。どれかを書いていれば渡す。
fn granting(iface: &str) -> Option<&'static [&'static str]> {
    Some(match iface {
        "items" => &[
            "read.metadata",
            "write.metadata",
            "create.asset",
            "write.asset",
        ],
        "notes" => &["create.note", "write.note"],
        "search" => &["search.similar"],
        "export" => &["export.clipboard", "export.file"],
        "files" => &["create.asset", "write.asset", "export.file"],
        _ => return None,
    })
}

impl Prepared {
    /// commands はどれかの type の dependencies にコマンドを書いたときだけ、ほかは permissions に書いた権限で使えるものだけを渡す。
    /// 渡さないものを使う WASM は読み込まない。
    pub fn new(wasm: &[u8], m: &Manifest) -> Result<Prepared, String> {
        use patchouli::plugin::{
            commands, export, files, host, items, models, notes, search, socket, task, types,
        };
        use wasmtime::component::HasSelf;
        let engine = engine();
        let component = component(engine, wasm)?;
        let commands_ok = !m.dependencies().commands.is_empty();
        let permissions = m.permissions();
        let has = |iface: &str| {
            granting(iface).is_some_and(|ps| ps.iter().any(|p| permissions.iter().any(|x| x == p)))
        };
        let mut missing = Vec::new();
        for (name, _) in component.component_type().imports(engine) {
            let Some(rest) = name.strip_prefix("patchouli:plugin/") else {
                continue;
            };
            check_version(rest)?;
            let iface = rest.split('@').next().unwrap_or(rest);
            if iface == "commands" && !commands_ok {
                return Err(
                    "plugin.json の dependencies に commands が記載されていないため、外部ツールを実行できません"
                        .into(),
                );
            }
            if let Some(ps) = granting(iface)
                && !has(iface)
            {
                missing.push(format!("{iface}（{}）", ps.join("・")));
            }
        }
        if !missing.is_empty() {
            return Err(format!(
                "plugin.json の permissions に必要な権限が記載されていないため、{} を利用できません",
                missing.join("、")
            ));
        }
        let (roles, funcs) = roles_of(engine, &component)?;
        let mut linker = Linker::new(engine);
        let e = |e: wasmtime::Error| e.to_string();
        wasmtime_wasi::p2::add_to_linker_sync(&mut linker).map_err(e)?;
        types::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        host::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        task::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        socket::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        models::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        if commands_ok {
            commands::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        }
        if has("items") {
            items::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        }
        if has("notes") {
            notes::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        }
        if has("search") {
            search::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        }
        if has("export") {
            export::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        }
        if has("files") {
            files::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        }
        let pre = linker
            .instantiate_pre(&component)
            .map_err(|e| e.to_string())?;
        Ok(Prepared {
            pre,
            roles,
            funcs: Arc::new(funcs),
        })
    }

    pub fn has(&self, role: Role) -> bool {
        self.roles.contains(&role)
    }

    fn instantiate(&self, store: &mut Store<HostState>) -> wasmtime::Result<Plugin> {
        let inst = self.pre.instantiate(store)?;
        Ok(Plugin {
            inst,
            funcs: Arc::clone(&self.funcs),
        })
    }
}

/// 動かしている WASM。役割ごとの export を名前で呼ぶ。
struct Plugin {
    inst: Instance,
    funcs: Arc<Funcs>,
}

impl Plugin {
    fn func<P, R>(
        &self,
        s: &mut Store<HostState>,
        role: Role,
        name: &'static str,
    ) -> wasmtime::Result<TypedFunc<P, R>>
    where
        P: ComponentNamedList + Lower,
        R: ComponentNamedList + Lift,
    {
        let at = self
            .funcs
            .get(&(role, name))
            .ok_or_else(|| wasmtime::format_err!("{name} を export していません"))?;
        self.inst.get_typed_func::<P, R>(&mut *s, at)
    }

    fn call_thumbnail(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
        edge: u32,
    ) -> wasmtime::Result<Result<Option<types::ThumbnailResult>, String>> {
        let (r,): (Result<Option<types::ThumbnailResult>, String>,) = self
            .func::<(&str, &File, u32), _>(s, Role::Thumbnail, "thumbnail")?
            .call(&mut *s, (fmt, f, edge))?;
        Ok(r.and_then(thumbnail_within))
    }

    fn call_decode(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
    ) -> wasmtime::Result<Result<Vec<u8>, String>> {
        let (r,): (Result<Vec<u8>, String>,) = self
            .func::<(&str, &File), _>(s, Role::View, "decode")?
            .call(&mut *s, (fmt, f))?;
        Ok(r.and_then(|b| within(b.len()).map(|()| b)))
    }

    fn call_details(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
    ) -> wasmtime::Result<Result<types::DetailsResult, String>> {
        let (r,): (Result<types::DetailsResult, String>,) = self
            .func::<(&str, &File), _>(s, Role::Details, "details")?
            .call(&mut *s, (fmt, f))?;
        Ok(r.and_then(details_within))
    }

    fn call_excerpt(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
        budget: ExcerptBudget,
    ) -> wasmtime::Result<Result<Vec<ExcerptPart>, String>> {
        let (r,): (Result<Vec<ExcerptPart>, String>,) = self
            .func::<(&str, &File, ExcerptBudget), _>(s, Role::Excerpt, "excerpt")?
            .call(&mut *s, (fmt, f, budget))?;
        Ok(r.and_then(excerpt_within))
    }

    fn call_waveform(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
        count: u32,
    ) -> wasmtime::Result<Result<Vec<f32>, String>> {
        let (r,): (Result<Vec<f32>, String>,) = self
            .func::<(&str, &File, u32), _>(s, Role::Waveform, "waveform")?
            .call(&mut *s, (fmt, f, count))?;
        Ok(r.and_then(|w| within(w.len() * 4).map(|()| w)))
    }

    fn call_link_thumbnail(
        &self,
        s: &mut Store<HostState>,
        url: &str,
        edge: u32,
    ) -> wasmtime::Result<Result<Option<types::ThumbnailResult>, String>> {
        let (r,): (Result<Option<types::ThumbnailResult>, String>,) = self
            .func::<(&str, u32), _>(s, Role::LinkThumbnail, "thumbnail")?
            .call(&mut *s, (url, edge))?;
        Ok(r.and_then(thumbnail_within))
    }

    fn call_link_details(
        &self,
        s: &mut Store<HostState>,
        url: &str,
    ) -> wasmtime::Result<Result<types::DetailsResult, String>> {
        let (r,): (Result<types::DetailsResult, String>,) = self
            .func::<(&str,), _>(s, Role::LinkDetails, "details")?
            .call(&mut *s, (url,))?;
        Ok(r.and_then(details_within))
    }

    fn call_link_excerpt(
        &self,
        s: &mut Store<HostState>,
        url: &str,
        budget: ExcerptBudget,
    ) -> wasmtime::Result<Result<Vec<ExcerptPart>, String>> {
        let (r,): (Result<Vec<ExcerptPart>, String>,) = self
            .func::<(&str, ExcerptBudget), _>(s, Role::LinkExcerpt, "excerpt")?
            .call(&mut *s, (url, budget))?;
        Ok(r.and_then(excerpt_within))
    }

    fn call_menu(
        &self,
        s: &mut Store<HostState>,
        targets: &[types::Target],
    ) -> wasmtime::Result<Result<Vec<types::MenuItem>, String>> {
        let (r,) = self
            .func::<(&[types::Target],), _>(s, Role::Menu, "menu")?
            .call(&mut *s, (targets,))?;
        Ok(r)
    }

    fn call_run_menu(
        &self,
        s: &mut Store<HostState>,
        targets: &[types::Target],
        id: &str,
    ) -> wasmtime::Result<Result<MenuOutput, String>> {
        let (r,) = self
            .func::<(&[types::Target], &str), _>(s, Role::Menu, "run-menu")?
            .call(&mut *s, (targets, id))?;
        Ok(r)
    }

    fn call_hook(
        &self,
        s: &mut Store<HostState>,
        event: HookEvent,
        target: &types::Target,
    ) -> wasmtime::Result<Result<(), String>> {
        let (r,) = self
            .func::<(HookEvent, &types::Target), _>(s, Role::Hook, "hook")?
            .call(&mut *s, (event, target))?;
        Ok(r)
    }

    fn call_render(
        &self,
        s: &mut Store<HostState>,
        lang: &str,
        source: &str,
    ) -> wasmtime::Result<Result<types::CodeImage, String>> {
        let (r,): (Result<types::CodeImage, String>,) = self
            .func::<(&str, &str), _>(s, Role::Code, "render")?
            .call(&mut *s, (lang, source))?;
        Ok(r.and_then(|c| {
            within(match &c {
                types::CodeImage::Svg(t) => t.len(),
                types::CodeImage::Png(b) => b.len(),
            })?;
            Ok(c)
        }))
    }

    fn call_call(
        &self,
        s: &mut Store<HostState>,
        method: &str,
        args: &str,
        targets: &[types::Target],
    ) -> wasmtime::Result<Result<String, String>> {
        let (r,): (Result<String, String>,) = self
            .func::<(&str, &str, &[types::Target]), _>(s, Role::Call, "call")?
            .call(&mut *s, (method, args, targets))?;
        Ok(r.and_then(|x| within(x.len()).map(|()| x)))
    }

    fn call_entries(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
    ) -> wasmtime::Result<Result<Vec<types::ArchiveEntry>, String>> {
        let (r,): (Result<Vec<types::ArchiveEntry>, String>,) = self
            .func::<(&str, &File), _>(s, Role::Archive, "entries")?
            .call(&mut *s, (fmt, f))?;
        Ok(r.and_then(|l| within(l.iter().map(|e| e.path.len()).sum()).map(|()| l)))
    }

    fn call_extract(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
        outputs: &[types::ArchiveOutput],
    ) -> wasmtime::Result<Result<(), String>> {
        let (r,) = self
            .func::<(&str, &File, &[types::ArchiveOutput]), _>(s, Role::Archive, "extract")?
            .call(&mut *s, (fmt, f, outputs))?;
        Ok(r)
    }

    fn call_job(
        &self,
        s: &mut Store<HostState>,
        name: &str,
        args: &str,
    ) -> wasmtime::Result<Result<Option<String>, String>> {
        let (r,): (Result<Option<String>, String>,) = self
            .func::<(&str, &str), _>(s, Role::Job, "run")?
            .call(&mut *s, (name, args))?;
        Ok(r.and_then(|x| within(x.as_ref().map_or(0, String::len)).map(|()| x)))
    }

    fn call_applies(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
    ) -> wasmtime::Result<Result<bool, String>> {
        let (r,) = self
            .func::<(&str, &File), _>(s, Role::Inspect, "applies")?
            .call(&mut *s, (fmt, f))?;
        Ok(r)
    }

    fn call_inspect(
        &self,
        s: &mut Store<HostState>,
        fmt: &str,
        f: &File,
    ) -> wasmtime::Result<Result<Option<types::Inspection>, String>> {
        let (r,): (Result<Option<types::Inspection>, String>,) = self
            .func::<(&str, &File), _>(s, Role::Inspect, "inspect")?
            .call(&mut *s, (fmt, f))?;
        Ok(r.and_then(|x| {
            let size = x.as_ref().map_or(0, |x| {
                x.rows
                    .iter()
                    .map(|d| d.label.len() + d.value.len())
                    .sum::<usize>()
                    + x.data.as_ref().map_or(0, String::len)
                    + x.text.as_ref().map_or(0, String::len)
            });
            within(size).map(|()| x)
        }))
    }
}

fn details_within(d: types::DetailsResult) -> Result<types::DetailsResult, String> {
    let size = d
        .rows
        .iter()
        .map(|x| x.label.len() + x.value.len())
        .sum::<usize>()
        + d.text.as_ref().map_or(0, String::len);
    within(size).map(|()| d)
}

fn within(len: usize) -> Result<(), String> {
    if len > OUTPUT_MAX {
        Err(format!(
            "プラグインが返したデータが大きすぎます（{} MB まで）",
            OUTPUT_MAX >> 20
        ))
    } else {
        Ok(())
    }
}

fn excerpt_size(p: &ExcerptPart) -> usize {
    match &p.media {
        ExcerptMedia::Images(l) => l.iter().map(Vec::len).sum(),
        ExcerptMedia::Audio(b) => b.len(),
        ExcerptMedia::Text(t) => t.len(),
    }
}

fn excerpt_within(ps: Vec<ExcerptPart>) -> Result<Vec<ExcerptPart>, String> {
    within(ps.iter().map(excerpt_size).sum())?;
    Ok(ps)
}

fn thumbnail_within(
    t: Option<types::ThumbnailResult>,
) -> Result<Option<types::ThumbnailResult>, String> {
    within(
        t.as_ref()
            .and_then(|t| t.image.as_ref())
            .map_or(0, Vec::len),
    )?;
    Ok(t)
}

/// WASM の thumbnail の結果。image はアプリが読める形式の画像で、縮めるのはアプリ。
pub struct Made {
    pub image: Option<Vec<u8>>,
    pub size: Option<(u32, u32)>,
    pub fit: Fit,
    pub media: Option<Media>,
    pub reads: Reads,
}

impl Made {
    fn of(t: types::ThumbnailResult, reads: Reads) -> Made {
        Made {
            image: t.image,
            size: t.size.map(|d| (d.width, d.height)),
            fit: match t.fit {
                types::Fit::Center => Fit::Center,
                types::Fit::Top => Fit::Top,
                types::Fit::Contain => Fit::Contain,
            },
            media: t.media.map(|m| match m {
                types::Media::Image => Media::Image,
                types::Media::Video => Media::Video,
                types::Media::Audio => Media::Audio,
            }),
            reads,
        }
    }
}

/// アーカイブから取り出すファイル 1 つ。file は空のファイルを用意して渡す。
pub struct ArchiveOut {
    pub path: String,
    pub file: PathBuf,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ViewOut {
    Image,
    Video,
    Audio,
    Decoded,
    /// スクリプトの view を先に使う。書き出していなければ then を出す。
    Ui {
        #[serde(flatten)]
        ui: UiRef,
        #[serde(skip_serializing_if = "Option::is_none")]
        then: Option<Box<ViewOut>>,
    },
    /// ショートカットが指す URL。URL ごとに受け持つものが描く。
    Link {
        url: String,
    },
}

/// WASM が描いたノートのコードブロック。
pub enum CodeOut {
    Svg(String),
    Png(Vec<u8>),
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct Row {
    pub label: String,
    pub value: String,
    /// 絞り込みに使う値。label が段の名前。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<String>,
}

impl Row {
    fn of(d: types::Detail) -> Row {
        Row {
            label: d.label,
            value: d.value,
            filter: d.filter.filter(|f| !f.trim().is_empty()),
        }
    }
}

/// details の結果。キャッシュに JSON で残す。
#[derive(Debug, Clone, Default, Serialize, serde::Deserialize)]
pub struct Detailed {
    pub rows: Vec<Row>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl Detailed {
    fn of(d: types::DetailsResult) -> Detailed {
        Detailed {
            rows: d.rows.into_iter().map(Row::of).collect(),
            text: d.text,
        }
    }
}

/// inspect の結果。キャッシュに JSON で残す。
#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct Inspected {
    pub rows: Vec<Row>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// 共有の係が持ち続ける Runner。ライブラリごとにプラグインの一覧が違うので、一覧ごとに 1 つ持つ。
#[derive(Default)]
pub struct Runners(Vec<Runner>);

impl Runners {
    /// reg の Runner。止めた一覧のものは捨てる。
    pub fn of(&mut self, reg: &Arc<Registry>) -> &mut Runner {
        self.0.retain(|r| !r.reg.stopped());
        let i = match self.0.iter().position(|r| Arc::ptr_eq(&r.reg, reg)) {
            Some(i) => i,
            None => {
                self.0.push(Runner::new(Arc::clone(reg)));
                self.0.len() - 1
            }
        };
        &mut self.0[i]
    }
}

pub struct Runner {
    reg: Arc<Registry>,
    store: Store<HostState>,
    instances: HashMap<usize, Plugin>,
    env: Option<Arc<Env>>,
}

impl Runner {
    pub fn new(reg: Arc<Registry>) -> Runner {
        Runner {
            store: store(HostState::new(Some(Arc::clone(&reg)))),
            reg,
            instances: HashMap::new(),
            env: None,
        }
    }

    pub fn registry(&self) -> &Arc<Registry> {
        &self.reg
    }

    fn call<T>(
        &mut self,
        ext: &str,
        part: Part,
        path: &Path,
        limit: Budget,
        f: impl FnOnce(
            &Plugin,
            &mut Store<HostState>,
            &str,
            File,
        ) -> wasmtime::Result<Result<T, String>>,
    ) -> Option<Result<Result<T, String>, String>> {
        let (i, format) = self.reg.slot(ext, part)?;
        let format = format.to_owned();
        Some(self.run(i, Scene::Show, &format, (ext, path, READ_ASSET), limit, f))
    }

    fn run<T>(
        &mut self,
        i: usize,
        scene: Scene,
        format: &str,
        file: Input,
        limit: Budget,
        f: impl FnOnce(
            &Plugin,
            &mut Store<HostState>,
            &str,
            File,
        ) -> wasmtime::Result<Result<T, String>>,
    ) -> Result<Result<T, String>, String> {
        self.run_files(i, scene, &[file], limit, |p, s, mut files| {
            f(p, s, format, files.remove(0))
        })
    }

    /// files の順に handle を 0 から振って渡す。scene は呼ぶ場面で、使える権限が決まる。
    /// 失敗はプラグインのログにも残す。
    fn run_files<T>(
        &mut self,
        i: usize,
        scene: Scene,
        files: &[Input],
        limit: Budget,
        f: impl FnOnce(&Plugin, &mut Store<HostState>, Vec<File>) -> wasmtime::Result<Result<T, String>>,
    ) -> Result<Result<T, String>, String> {
        let id = self.reg.plugins[i].manifest.id.clone();
        let at = files
            .first()
            .and_then(|(_, p, _)| p.file_name())
            .map(|n| format!("{}: ", n.to_string_lossy()))
            .unwrap_or_default();
        let r = self.run_files_raw(i, scene, files, limit, f);
        match &r {
            Ok(Err(e)) | Err(e) => logs::warn(&id, &format!("{at}{e}")),
            Ok(Ok(_)) => {}
        }
        r
    }

    fn run_files_raw<R>(
        &mut self,
        i: usize,
        scene: Scene,
        files: &[Input],
        limit: Budget,
        f: impl FnOnce(&Plugin, &mut Store<HostState>, Vec<File>) -> wasmtime::Result<R>,
    ) -> Result<R, String> {
        let id = self.reg.plugins[i].manifest.id.clone();
        start(&mut self.store, limit);
        // 初期化の中からホストの関数を呼ぶものもあるので、どのプラグインかは起動する前に決める
        let st = self.store.data_mut();
        st.files = files.iter().map(|(_, p, _)| p.to_path_buf()).collect();
        st.need = files.iter().map(|(_, _, n)| *n).collect();
        st.current = id.clone();
        st.index = i;
        st.scene = scene;
        if !self.instances.contains_key(&i) {
            let Some(pre) = self.reg.plugins[i].wasm.as_ref() else {
                let st = self.store.data_mut();
                st.readers.clear();
                st.writers.clear();
                st.files.clear();
                st.need.clear();
                st.locals.clear();
                return Err(format!("プラグイン「{id}」の plugin.wasm が見つかりません"));
            };
            match pre.instantiate(&mut self.store) {
                Ok(p) => {
                    self.instances.insert(i, p);
                }
                Err(e) => {
                    self.reset();
                    return Err(if e.is::<TimedOut>() {
                        failed(&id, &e)
                    } else {
                        format!("プラグイン「{id}」の起動に失敗しました：{e}")
                    });
                }
            }
        }
        let plugin = &self.instances[&i];
        let handles = files
            .iter()
            .zip(0u32..)
            .map(|((ext, path, _), handle)| {
                let m = store::metadata(path).ok();
                let folder = m.as_ref().is_some_and(store::Meta::is_dir);
                File {
                    handle,
                    ext: (*ext).to_owned(),
                    size: match &m {
                        Some(_) if folder => library::folder::stamp(path).1,
                        Some(m) => m.len(),
                        None => 0,
                    },
                    folder,
                }
            })
            .collect();
        let r = f(plugin, &mut self.store, handles);
        let st = self.store.data_mut();
        let flushed = st.flush_writers();
        st.readers.clear();
        st.reader_order.clear();
        st.files.clear();
        st.need.clear();
        st.locals.clear();
        let r = r.map_err(|e| {
            self.reset();
            failed(&id, &e)
        })?;
        flushed?;
        Ok(r)
    }

    /// 止まったプラグインを作り直す。止まったあとの store には入れないので、store から作り直す。
    fn reset(&mut self) {
        let reads = self.store.data_mut().reads.take();
        let stop = self.store.data_mut().stop.take();
        self.store = store(HostState::new(Some(Arc::clone(&self.reg))));
        self.store.data_mut().reads = reads;
        self.store.data_mut().stop = stop;
        self.instances.clear();
    }

    /// stop が立つと、動いている WASM を止める。
    pub fn set_stop(&mut self, stop: Arc<AtomicBool>) {
        self.store.data_mut().stop = Some(stop);
    }

    pub fn reading<R>(&mut self, f: impl FnOnce(&mut Runner) -> R) -> (R, Reads) {
        self.store.data_mut().reads = Some(Reads::new());
        let r = f(self);
        (r, self.store.data_mut().reads.take().unwrap_or_default())
    }

    pub fn thumbnail(&mut self, ext: &str, path: &Path, edge: u32) -> Result<Option<Made>, String> {
        let (t, reads) = self.reading(|r| {
            r.call(
                ext,
                Part::Thumbnail,
                path,
                THUMBNAIL_LIMIT,
                |p, s, fmt, file| p.call_thumbnail(s, fmt, &file, edge),
            )
        });
        let t = t.unwrap_or(Ok(Ok(None)))??;
        Ok(t.map(|t| Made::of(t, reads)))
    }

    /// WASM の waveform。区間ごとの音の大きさ。limit は秒で、0 なら上限なし。受け持たなければ None。
    pub fn waveform(
        &mut self,
        ext: &str,
        path: &Path,
        count: u32,
        limit: u32,
    ) -> Option<Result<Vec<f32>, String>> {
        let budget = Budget {
            time: if limit == 0 {
                UNLIMITED
            } else {
                Duration::from_secs(u64::from(limit))
            },
            ..WAVEFORM_LIMIT
        };
        let r = self.call(ext, Part::Waveform, path, budget, |p, s, fmt, file| {
            p.call_waveform(s, fmt, &file, count)
        })?;
        Some(r.and_then(|x| x))
    }

    /// url を受け持つ link のプラグインの WASM で、role の関数を呼ぶ。受け持たなければ None。
    fn link_run<R>(
        &mut self,
        url: &str,
        role: Role,
        limit: Budget,
        f: impl FnOnce(&Plugin, &mut Store<HostState>) -> wasmtime::Result<Result<R, String>>,
    ) -> Option<Result<R, String>> {
        let i = self.reg.link_wasm(url, role)?;
        Some(
            self.run_files(i, Scene::Url, &[], limit, |p, s, _| f(p, s))
                .and_then(|x| x),
        )
    }

    pub fn link_thumbnail(&mut self, url: &str, edge: u32) -> Option<Result<Option<Made>, String>> {
        let (t, reads) = self.reading(|r| {
            r.link_run(url, Role::LinkThumbnail, THUMBNAIL_LIMIT, |p, s| {
                p.call_link_thumbnail(s, url, edge)
            })
        });
        Some(t?.map(|t| t.map(|t| Made::of(t, reads))))
    }

    /// url の link-details。受け持つものがいなければ None。
    pub fn link_details(&mut self, url: &str) -> Option<Result<Detailed, String>> {
        let ds = self.link_run(url, Role::LinkDetails, DETAILS_LIMIT, |p, s| {
            p.call_link_details(s, url)
        })?;
        Some(ds.map(Detailed::of))
    }

    pub fn link_excerpt(
        &mut self,
        url: &str,
        budget: ExcerptBudget,
    ) -> Option<Result<Vec<ExcerptPart>, String>> {
        self.link_run(url, Role::LinkExcerpt, CONTENT_LIMIT, |p, s| {
            p.call_link_excerpt(s, url, budget)
        })
    }

    /// ext の素材の details。受け持つものがいなければ None。
    pub fn details(&mut self, ext: &str, path: &Path) -> Option<Result<Detailed, String>> {
        let r = self.call(
            ext,
            Part::Details,
            path,
            DETAILS_LIMIT,
            |p, s, fmt, file| p.call_details(s, fmt, &file),
        )?;
        Some(r.and_then(|x| x).map(Detailed::of))
    }

    /// アーカイブの中のファイルの一覧。受け持つものがいなければ None。
    pub fn archive_entries(
        &mut self,
        ext: &str,
        path: &Path,
    ) -> Option<Result<Vec<types::ArchiveEntry>, String>> {
        let r = self.call(
            ext,
            Part::Archive,
            path,
            ARCHIVE_LIMIT,
            |p, s, fmt, file| p.call_entries(s, fmt, &file),
        )?;
        Some(r.and_then(|x| x))
    }

    /// outputs を空のファイルへ取り出す。書ききったものから順に finished へ outputs の番号を送る。
    pub fn archive_extract(
        &mut self,
        ext: &str,
        path: &Path,
        outputs: &[ArchiveOut],
        finished: Option<SyncSender<usize>>,
    ) -> Result<(), String> {
        let (i, format) = self
            .reg
            .slot(ext, Part::Archive)
            .ok_or_else(|| format!("「.{ext}」の内容を読み取れるプラグインがありません"))?;
        let format = format.to_owned();
        let mut files: Vec<Input> = vec![(ext, path, READ_ASSET)];
        files.extend(outputs.iter().map(|o| ("", o.file.as_path(), None)));
        let r = self.run_files(i, Scene::Show, &files, ARCHIVE_LIMIT, |p, s, files| {
            let st = s.data_mut();
            st.outputs = (1u32..).zip(outputs).map(|(h, o)| (h, o.size)).collect();
            st.finished = finished;
            let mut files = files.into_iter();
            let archive = files.next().expect("アーカイブ自身は必ず渡している");
            let targets: Vec<types::ArchiveOutput> = outputs
                .iter()
                .zip(files)
                .map(|(o, file)| types::ArchiveOutput {
                    path: o.path.clone(),
                    file,
                })
                .collect();
            p.call_extract(s, &format, &archive, &targets)
        });
        let st = self.store.data_mut();
        st.finished = None;
        let left = std::mem::take(&mut st.outputs);
        r??;
        if left.values().any(|&n| n != 0) {
            return Err(format!(
                "プラグイン「{}」によるファイルの展開が途中で終了しました",
                self.reg.plugins[i].manifest.id
            ));
        }
        Ok(())
    }

    /// WASM の excerpt。受け持たなければ None。
    pub fn excerpt(
        &mut self,
        ext: &str,
        path: &Path,
        budget: ExcerptBudget,
    ) -> Option<Result<Vec<ExcerptPart>, String>> {
        let r = self.call(
            ext,
            Part::Excerpt,
            path,
            CONTENT_LIMIT,
            |p, s, fmt, file| p.call_excerpt(s, fmt, &file, budget),
        )?;
        Some(r.and_then(|x| x))
    }

    /// files を targets として渡す。頼まれたことと作業用の置き場も返す。
    fn call_targets<T>(
        &mut self,
        i: usize,
        files: &[TargetFile],
        context: Context,
        limit: Budget,
        f: impl FnOnce(
            &Plugin,
            &mut Store<HostState>,
            Vec<types::Target>,
        ) -> wasmtime::Result<Result<T, String>>,
    ) -> Result<(Result<T, String>, Ran), String> {
        let scene = if context == Context::Call {
            Scene::Call
        } else {
            Scene::Act
        };
        let st = self.store.data_mut();
        st.items = files.iter().map(|m| m.info.clone()).collect();
        st.targets = files.len();
        st.context = context;
        st.env.clone_from(&self.env);
        let r = self.run_files(i, scene, &inputs(files), limit, |p, s, handles| {
            f(p, s, targets_of(files, handles))
        });
        let st = self.store.data_mut();
        st.items.clear();
        st.targets = 0;
        st.context = Context::Other;
        st.env = None;
        st.created.clear();
        st.added.clear();
        st.exported = None;
        st.bases.clear();
        let ran = Ran {
            plugin: self.reg.plugin_name(i).to_owned(),
            actions: std::mem::take(&mut st.actions),
            scratch: st.scratch.take(),
        };
        Ok((r?, ran))
    }

    fn menu_index(&self, plugin: &str, files: &[TargetFile]) -> Result<usize, String> {
        let i = self.reg.index_of(plugin)?;
        if !files.iter().all(|m| self.reg.menu_covers(i, m.ext, m.note)) {
            return Err(format!(
                "プラグイン「{plugin}」の右クリックメニューは、選択した項目に対応していません"
            ));
        }
        Ok(i)
    }

    /// library・embed がライブラリを引く窓口を渡す。
    pub fn set_env(&mut self, env: Option<Arc<Env>>) {
        self.env = env;
    }

    pub fn menu(
        &mut self,
        plugin: &str,
        files: &[TargetFile],
    ) -> Result<Vec<(String, String, Option<String>)>, String> {
        let i = self.menu_index(plugin, files)?;
        let (items, _) = self.call_targets(i, files, Context::Menu, MENU_LIMIT, |p, s, ts| {
            p.call_menu(s, &ts)
        })?;
        Ok(items?
            .into_iter()
            .map(|m| (m.id, m.label, m.icon))
            .collect())
    }

    /// 失敗したときは、頼まれたことを捨てる。
    pub fn run_menu(
        &mut self,
        plugin: &str,
        files: &[TargetFile],
        id: &str,
    ) -> Result<MenuRun, String> {
        let i = self.menu_index(plugin, files)?;
        let (out, ran) = self.call_targets(i, files, Context::Menu, MENU_LIMIT, |p, s, ts| {
            p.call_run_menu(s, &ts, id)
        })?;
        let shown = match out? {
            MenuOutput::None => MenuShown::None,
            MenuOutput::Toast(t) => MenuShown::Toast {
                text: t.text,
                level: match t.level {
                    types::ToastLevel::Info => "info",
                    types::ToastLevel::Success => "success",
                    types::ToastLevel::Warning => "warning",
                    types::ToastLevel::Error => "error",
                },
            },
            MenuOutput::Overlay(o) => MenuShown::Overlay {
                title: o.title,
                rows: o.rows.into_iter().map(|d| (d.label, d.value)).collect(),
            },
            MenuOutput::Screen(s) => MenuShown::Screen {
                id: s.id,
                state: s
                    .state
                    .map(|x| {
                        serde_json::from_str(&x)
                            .map_err(|e| format!("画面に渡す state が JSON ではありません：{e}"))
                    })
                    .transpose()?,
            },
        };
        Ok(MenuRun { shown, ran })
    }

    /// 1 つを、plugins の i 番目のフックに渡す。失敗したときは、頼まれたことを捨てる。
    pub fn hook(&mut self, i: usize, event: HookEvent, file: &TargetFile) -> Result<Ran, String> {
        let (out, ran) = self.call_targets(
            i,
            std::slice::from_ref(file),
            Context::Hook,
            HOOK_LIMIT,
            |p, s, mut ts| p.call_hook(s, event, &ts.remove(0)),
        )?;
        out?;
        Ok(ran)
    }

    pub fn decode(&mut self, ext: &str, path: &Path) -> Result<Vec<u8>, String> {
        self.call(ext, Part::View, path, VIEW_LIMIT, |p, s, fmt, file| {
            p.call_decode(s, fmt, &file)
        })
        .ok_or("詳細表示に対応するプラグインがありません")??
    }

    /// ノートのコードブロックを、plugin の WASM の code の render で描く。
    pub fn render_code(
        &mut self,
        plugin: &str,
        lang: &str,
        source: &str,
    ) -> Result<CodeOut, String> {
        let i = self.reg.index_of(plugin)?;
        if self.reg.owner(Slot::Note, &lang.to_ascii_lowercase()) != Some(i) {
            return Err(format!(
                "プラグイン「{plugin}」はコードブロック「{lang}」に対応していません"
            ));
        }
        if !self.reg.plugins[i]
            .wasm
            .as_ref()
            .is_some_and(|w| w.has(Role::Code))
        {
            return Err(format!(
                "プラグイン「{plugin}」の WASM は code の render を export していません"
            ));
        }
        let out = self.run_files(i, Scene::Show, &[], RENDER_LIMIT, |p, s, _| {
            p.call_render(s, lang, source)
        })??;
        Ok(match out {
            types::CodeImage::Svg(s) => CodeOut::Svg(s),
            types::CodeImage::Png(b) => CodeOut::Png(b),
        })
    }

    /// 素材の画面のスクリプトから、開いている素材 file を受け持つプラグインか、その依存先 target の WASM の call を呼ぶ。
    pub fn format_call(
        &mut self,
        file: &TargetFile,
        target: Option<&str>,
        method: &str,
        args: &str,
    ) -> Result<(String, Ran), String> {
        let (i, _) = self
            .reg
            .format_owner(file.ext)
            .filter(|&(i, _)| self.reg.plugins[i].script.is_some())
            .ok_or("スクリプトで対応するプラグインがありません")?;
        let i = match target {
            None => i,
            Some(t) => self
                .reg
                .reachable(i)
                .into_iter()
                .map(|(q, _)| q)
                .find(|&q| self.reg.plugins[q].manifest.id == t)
                .ok_or_else(|| {
                    format!("プラグイン「{t}」は依存先に含まれていないか、有効になっていないため呼び出せません")
                })?,
        };
        if !self.reg.plugins[i]
            .wasm
            .as_ref()
            .is_some_and(|w| w.has(Role::Call))
        {
            return Err(format!(
                "プラグイン「{}」の WASM は call を export していません",
                self.reg.plugins[i].manifest.id
            ));
        }
        // 読んだ設定はサムネイルを受け持つプラグインのものとして残すので、依存先が読んだものは残さない
        let reads = target.and_then(|_| self.store.data_mut().reads.take());
        let r = self.call_with(i, std::slice::from_ref(file), method, args);
        if reads.is_some() {
            self.store.data_mut().reads = reads;
        }
        r
    }

    /// 画面と詳細欄の節のスクリプトから、plugin の WASM の call を呼ぶ。files は api.call の items で渡された項目。
    pub fn page_call(
        &mut self,
        plugin: &str,
        files: &[TargetFile],
        method: &str,
        args: &str,
    ) -> Result<(String, Ran), String> {
        let i = self.reg.call_wasm(plugin, false)?;
        self.call_with(i, files, method, args)
    }

    /// files を targets に渡して、i 番目のプラグインの WASM の call を呼ぶ。作ったものも返す。失敗したときは、作ったものを捨てる。
    fn call_with(
        &mut self,
        i: usize,
        files: &[TargetFile],
        method: &str,
        args: &str,
    ) -> Result<(String, Ran), String> {
        let (out, ran) = self.call_targets(i, files, Context::Call, CALL_LIMIT, |p, s, ts| {
            p.call_call(s, method, args, &ts)
        })?;
        Ok((out?, ran))
    }

    /// WASM の job を動かす。作ったものと進み具合は ctx の受け手に渡す。
    /// files は jobs.start の items で渡された項目で、task の targets で受け取れる。
    pub fn job(
        &mut self,
        plugin: &str,
        name: &str,
        args: &str,
        files: &[TargetFile],
        ctx: JobCtx,
    ) -> Result<Option<String>, String> {
        let i = self.reg.call_wasm(plugin, true)?;
        let st = self.store.data_mut();
        st.job = Some(ctx);
        st.stop_seen = None;
        st.context = Context::Job;
        st.env.clone_from(&self.env);
        st.items = files.iter().map(|m| m.info.clone()).collect();
        st.targets = files.len();
        let r = self.run_files(
            i,
            Scene::Call,
            &inputs(files),
            JOB_LIMIT,
            |p, s, handles| {
                s.data_mut().job_targets = targets_of(files, handles);
                p.call_job(s, name, args)
            },
        );
        let st = self.store.data_mut();
        st.job = None;
        st.job_targets.clear();
        st.items.clear();
        st.targets = 0;
        st.stop_seen = None;
        st.context = Context::Other;
        st.env = None;
        st.created.clear();
        st.added.clear();
        drop(st.scratch.take());
        drop(st.job_temp.take());
        r?
    }

    /// plugins の i 番目の inspect の applies に、ext の素材を渡す。info は items の get で返すもの。
    pub fn applies(
        &mut self,
        i: usize,
        ext: &str,
        path: &Path,
        info: Option<ItemInfo>,
    ) -> Result<bool, String> {
        let st = self.store.data_mut();
        st.items = vec![info];
        st.targets = 1;
        let r = self.run(
            i,
            Scene::Show,
            ext,
            (ext, path, READ_ASSET),
            INSPECT_LIMIT,
            |p, s, fmt, file| p.call_applies(s, fmt, &file),
        );
        let st = self.store.data_mut();
        st.items.clear();
        st.targets = 0;
        r?
    }

    /// plugins の i 番目の inspect に、ext の素材を渡す。
    pub fn inspect(
        &mut self,
        i: usize,
        ext: &str,
        path: &Path,
    ) -> Result<Option<Inspected>, String> {
        let out = self.run(
            i,
            Scene::Show,
            ext,
            (ext, path, READ_ASSET),
            INSPECT_LIMIT,
            |p, s, fmt, file| p.call_inspect(s, fmt, &file),
        )??;
        Ok(out.map(|x| Inspected {
            rows: x.rows.into_iter().map(Row::of).collect(),
            data: x.data,
            text: x.text,
        }))
    }
}
