use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::fs::{self, File as FsFile};
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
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

use super::{Fit, Manifest, Media, Part, Reads, Registry, Scene, commands, logs};
use crate::net;
use crate::{library, store, thumb};

// 役割ごとの export は WASM によってあったりなかったりするので、world 全体の型と import だけを使い、export は名前で呼ぶ
wasmtime::component::bindgen!({
    world: "full",
    path: "../../app/plugins/sdk/wit",
});

use patchouli::plugin::commands::{CommandArg, CommandOutput};
use patchouli::plugin::types::{self, File};
pub use patchouli::plugin::types::{ExcerptBudget, ExcerptMedia, ExcerptPart};

/// plugin.wit の package の版と合わせる。
const WIT_VERSION: (u64, u64, u64) = (0, 23, 0);

pub const READ_MAX: u32 = 16 << 20;

/// 渡すファイル。拡張子と場所。
type Input<'a> = (&'a str, &'a Path);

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
const CONTENT_LIMIT: Budget = Budget {
    time: Duration::from_secs(120),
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
/// 波形の時間の上限をなくしたときに使う長さ。
const UNLIMITED: Duration = Duration::from_secs(60 * 60 * 24);

/// 1 つの Store に入れてよいインスタンス・テーブル・メモリの数。Store にはプラグインをいくつも入れる。
const STORE_ITEMS: usize = 1000;

/// WASM が返すバイト列（サムネイル・decode・excerpt）の上限。
const OUTPUT_MAX: usize = 256 << 20;

const TICK: Duration = Duration::from_millis(100);

/// WASM を動かしている数。0 の間は epoch を進めず、係を寝かせておく。
static RUNNING: Mutex<usize> = Mutex::new(0);
static RUN_WAKE: Condvar = Condvar::new();

fn running() -> MutexGuard<'static, usize> {
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// 持っている間だけ epoch を進める。
struct Ticking;

impl Ticking {
    fn new() -> Self {
        *running() += 1;
        RUN_WAKE.notify_one();
        Ticking
    }
}

impl Drop for Ticking {
    fn drop(&mut self) {
        *running() -= 1;
    }
}

fn engine() -> &'static Engine {
    static E: OnceLock<Engine> = OnceLock::new();
    E.get_or_init(|| {
        let mut config = Config::new();
        config.epoch_interruption(true);
        let engine = Engine::new(&config).expect("WASM の実行環境を作れない");
        let ticker = engine.clone();
        std::thread::spawn(move || {
            loop {
                let mut n = running();
                while *n == 0 {
                    n = RUN_WAKE.wait(n).unwrap_or_else(PoisonError::into_inner);
                }
                drop(n);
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

fn start(store: &mut Store<HostState>, budget: Budget) -> Ticking {
    let st = store.data_mut();
    st.limit = budget.time;
    st.limits = limits(budget.memory);
    st.started = Instant::now();
    st.outside = Duration::ZERO;
    store.set_epoch_deadline(1);
    Ticking::new()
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

pub struct HostState {
    wasi: WasiCtx,
    table: ResourceTable,
    files: Vec<PathBuf>,
    /// プラグインの関数を呼んでいる場面。通信できるかが決まる。
    scene: Scene,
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
            scene: Scene::Show,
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
            locals: HashMap::new(),
            readers: HashMap::new(),
            reader_order: Vec::new(),
            writers: HashMap::new(),
            writer_order: Vec::new(),
        }
    }

    /// 待つあいだに、止めるよう頼まれたかを確かめる関数。
    fn stop_probe(&self) -> impl Fn() -> bool + use<> {
        let stop = self.stop.clone();
        let reg = self.reg.clone();
        move || {
            stop.as_ref().is_some_and(|s| s.load(Ordering::Relaxed))
                || reg.as_ref().is_some_and(|r| r.stopped())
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

    fn owner(&self) -> Result<String, String> {
        let reg = self
            .reg
            .as_ref()
            .ok_or("現在は外部ツールを実行できません")?;
        Ok(reg.plugins[self.index].manifest.id.clone())
    }

    fn path(&self, f: &File) -> Result<&Path, String> {
        self.files
            .get(f.handle as usize)
            .map(PathBuf::as_path)
            .ok_or_else(|| "プラグインに渡されていないファイルです".into())
    }

    /// メディアの読み込みやコマンドに渡すファイルの場所。秘匿ライブラリの中なら、一時フォルダに復号したもの。
    fn local(&mut self, f: &File) -> Result<PathBuf, String> {
        let path = self.path(f)?.to_owned();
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
        if !self.writers.contains_key(&handle)
            && self.writers.len() >= OPEN_FILES_MAX
            && let Some(old) = self.writer_order.first().copied()
        {
            self.close_writer(old)?;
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

    /// 接続できる場面か。
    fn connecting(&self, what: &str) -> Result<(), String> {
        if self.scene.connects() {
            Ok(())
        } else {
            Err(format!(
                "{what} は link-thumbnail・link-details・link-excerpt 内でのみ利用できます"
            ))
        }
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

    fn work_dir(&mut self) -> Result<String, String> {
        path_string(commands::work_dir(&self.owner()?)?)
    }
}

fn path_string(p: PathBuf) -> Result<String, String> {
    p.into_os_string()
        .into_string()
        .map_err(|_| "フォルダのパスを文字列にできません".to_owned())
}

impl patchouli::plugin::host::Host for HostState {
    fn read(&mut self, f: File, offset: u64, len: u32) -> Result<Vec<u8>, String> {
        if f.folder {
            return Err(
                "フォルダ素材は read で読み込めません（entries と open-entry を使用してください）"
                    .into(),
            );
        }
        let path = self.path(&f)?.to_owned();
        self.flush_writer(f.handle)?;
        if !self.readers.contains_key(&f.handle)
            && self.readers.len() >= OPEN_FILES_MAX
            && let Some(old) = self.reader_order.first().copied()
        {
            self.close_reader(old);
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
        let dir = self.path(&f)?;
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

    fn open_entry(&mut self, f: File, path: String) -> Result<File, String> {
        let dir = self.path(&f)?;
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
        let handle = u32::try_from(self.files.len()).map_err(|e| e.to_string())?;
        self.files.push(p);
        Ok(File {
            handle,
            ext,
            size: m.len(),
            folder: false,
        })
    }

    fn image_size(&mut self, f: File) -> Option<types::Dimensions> {
        let path = self.path(&f).ok()?.to_owned();
        self.flush_writer(f.handle).ok()?;
        let (width, height) = library::image_size(&path)?;
        Some(types::Dimensions { width, height })
    }

    fn image_thumbnail(&mut self, f: File, edge: u32) -> Result<Vec<u8>, String> {
        let path = self.path(&f)?.to_owned();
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
    Archive,
    Inspect,
}

/// 役割ごとに export する interface と、その中の関数。
const ROLES: [(Role, &str, &[&str]); 10] = [
    (Role::Thumbnail, "thumbnail", &["thumbnail"]),
    (Role::View, "view", &["decode"]),
    (Role::Details, "details", &["details"]),
    (Role::Excerpt, "excerpt", &["excerpt"]),
    (Role::Waveform, "waveform", &["waveform"]),
    (Role::LinkThumbnail, "link-thumbnail", &["thumbnail"]),
    (Role::LinkDetails, "link-details", &["details"]),
    (Role::LinkExcerpt, "link-excerpt", &["excerpt"]),
    (Role::Archive, "archive", &["entries", "extract"]),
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

impl Prepared {
    /// commands は dependencies にコマンドを書いたときだけ渡す。渡さないものを使う WASM は読み込まない。
    pub fn new(wasm: &[u8], m: &Manifest) -> Result<Prepared, String> {
        use patchouli::plugin::{commands, host, types};
        use wasmtime::component::HasSelf;
        let engine = engine();
        let component = component(engine, wasm)?;
        let commands_ok = !m.dependencies().commands.is_empty();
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
        }
        let (roles, funcs) = roles_of(engine, &component)?;
        let mut linker = Linker::new(engine);
        let e = |e: wasmtime::Error| e.to_string();
        wasmtime_wasi::p2::add_to_linker_sync(&mut linker).map_err(e)?;
        types::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        host::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
        if commands_ok {
            commands::add_to_linker::<_, HasSelf<_>>(&mut linker, |s| s).map_err(e)?;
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
    /// ショートカットが指す URL。
    Link {
        url: String,
    },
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
}

impl Runner {
    pub fn new(reg: Arc<Registry>) -> Runner {
        Runner {
            store: store(HostState::new(Some(Arc::clone(&reg)))),
            reg,
            instances: HashMap::new(),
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
        Some(self.run(i, Scene::Show, &format, (ext, path), limit, f))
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

    /// files の順に handle を 0 から振って渡す。scene は呼ぶ場面で、通信できるかが決まる。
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
            .and_then(|(_, p)| p.file_name())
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
        let _ticking = start(&mut self.store, limit);
        // 初期化の中からホストの関数を呼ぶものもあるので、どのプラグインかは起動する前に決める
        let st = self.store.data_mut();
        st.files = files.iter().map(|(_, p)| p.to_path_buf()).collect();
        st.current = id.clone();
        st.index = i;
        st.scene = scene;
        if !self.instances.contains_key(&i) {
            let Some(pre) = self.reg.plugins[i].wasm.as_ref() else {
                let st = self.store.data_mut();
                st.readers.clear();
                st.writers.clear();
                st.files.clear();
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
            .map(|((ext, path), handle)| {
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
        let mut files: Vec<Input> = vec![(ext, path)];
        files.extend(outputs.iter().map(|o| ("", o.file.as_path())));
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

    pub fn decode(&mut self, ext: &str, path: &Path) -> Result<Vec<u8>, String> {
        self.call(ext, Part::View, path, VIEW_LIMIT, |p, s, fmt, file| {
            p.call_decode(s, fmt, &file)
        })
        .ok_or("詳細表示に対応するプラグインがありません")??
    }

    /// plugins の i 番目の inspect の applies に、ext の素材を渡す。
    pub fn applies(&mut self, i: usize, ext: &str, path: &Path) -> Result<bool, String> {
        self.run(
            i,
            Scene::Show,
            ext,
            (ext, path),
            INSPECT_LIMIT,
            |p, s, fmt, file| p.call_applies(s, fmt, &file),
        )?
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
            (ext, path),
            INSPECT_LIMIT,
            |p, s, fmt, file| p.call_inspect(s, fmt, &file),
        )??;
        Ok(out.map(|x| Inspected {
            rows: x.rows.into_iter().map(Row::of).collect(),
            text: x.text,
        }))
    }
}
