//! EmbeddingGemma 2 を AI の子プロセスで動かし、区間と文章をベクトルにする。
//! 子プロセスは本体の実行ファイルを worker::ARG 付きで起動したもので、使うときに起動し、5 分使わなければ止める。
//! AI が落ちても本体は落ちず、止めれば GPU のメモリを返す。アプリが落ちても残らないよう、
//! Windows ではジョブに入れ、ほかでは子プロセスが本体の終了を見て止まる。

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Condvar, Mutex, OnceLock, PoisonError, TryLockError};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;

use crate::plugin::ExcerptMedia;
use worker::{Reply, Request};

pub mod install;
pub mod worker;

/// ベクトルの鍵に入れるモデルの名前。モデルか、モデルへの渡し方を変えたら変える。
pub const MODEL: &str = "embeddinggemma-2-Q8_0/1";

const MODEL_FILE: &str = "embeddinggemma-2-Q8_0.gguf";
const MMPROJ_FILE: &str = "mmproj-embeddinggemma-2-Q8_0.gguf";

/// 使わないまま、これだけたったら止める。
const IDLE: Duration = Duration::from_secs(300);
const START_LIMIT: Duration = Duration::from_secs(90);
const EMBED_TIMEOUT: Duration = Duration::from_secs(120);

static DIR: OnceLock<PathBuf> = OnceLock::new();
/// 処理中に止めるよう頼まれた。
static STOP: AtomicBool = AtomicBool::new(false);

/// GPU の選び方。AI エンジンに任せる。
pub const GPU_AUTO: &str = worker::GPU_AUTO;
/// GPU の選び方。GPU を使わない。
pub const GPU_CPU: &str = worker::GPU_CPU;

/// 子プロセスに渡す GPU の選び方。
static GPU: Mutex<String> = Mutex::new(String::new());

/// GPU の選び方を変える。変わったら、動いている子プロセスを止め、次に使うときに選び直して起こす。
pub fn set_gpu(gpu: &str) {
    let mut g = GPU.lock().unwrap_or_else(PoisonError::into_inner);
    if *g == gpu {
        return;
    }
    let first = g.is_empty();
    gpu.clone_into(&mut g);
    drop(g);
    if !first {
        shutdown();
    }
}

fn gpu() -> String {
    let g = GPU.lock().unwrap_or_else(PoisonError::into_inner);
    if g.is_empty() {
        GPU_AUTO.to_owned()
    } else {
        g.clone()
    }
}

/// モデルの置き場。開発中は PATCHOULI_EMBED_DIR か example/dev-embed を使う。
pub fn init(app_data: &Path) {
    #[cfg(debug_assertions)]
    let dir = {
        let _ = app_data;
        crate::session::dev_path("PATCHOULI_EMBED_DIR", "dev-embed")
    };
    #[cfg(not(debug_assertions))]
    let dir = app_data.join("embed");
    let _ = DIR.set(dir);
}

fn dir() -> PathBuf {
    DIR.get().cloned().unwrap_or_default()
}

fn models() -> PathBuf {
    dir().join("models")
}

pub fn installed() -> bool {
    models().join(MODEL_FILE).is_file() && models().join(MMPROJ_FILE).is_file()
}

struct Worker {
    child: Child,
    stdin: ChildStdin,
    replies: Receiver<Reply>,
    used: Instant,
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn worker() -> &'static Mutex<Option<Worker>> {
    static W: OnceLock<Mutex<Option<Worker>>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(None))
}

/// 子プロセスを起こしたときに、止める係を起こす。
static IDLE_WAKE: Condvar = Condvar::new();

/// 使わないまま IDLE たったら止める。子プロセスがない間は寝ている。
fn watch_idle() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        std::thread::spawn(|| {
            let mut g = worker().lock().unwrap_or_else(PoisonError::into_inner);
            loop {
                g = match g.as_ref().map(|w| w.used.elapsed()) {
                    Some(t) if t >= IDLE => {
                        log::info!("AI の子プロセスを止めた");
                        *g = None;
                        continue;
                    }
                    Some(t) => {
                        IDLE_WAKE
                            .wait_timeout(g, IDLE - t)
                            .unwrap_or_else(PoisonError::into_inner)
                            .0
                    }
                    None => IDLE_WAKE.wait(g).unwrap_or_else(PoisonError::into_inner),
                };
            }
        });
    });
}

/// 本体の実行ファイルを、黒い窓を出さずに起動する。
fn command(arg: &str) -> Result<Command, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut c = Command::new(exe);
    c.arg(arg);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c.stderr(if cfg!(debug_assertions) {
        Stdio::inherit()
    } else {
        Stdio::null()
    });
    Ok(c)
}

/// 子プロセスの応答の行。ほかの行は llama.cpp が書いたものなので読み飛ばす。
fn parse(line: &str) -> Option<Reply> {
    serde_json::from_str(line.strip_prefix(worker::MARK)?).ok()
}

/// AI が使える GPU の名前。空なら CPU で動かす。
pub fn gpus() -> Result<Vec<String>, String> {
    static FOUND: Mutex<Option<Vec<String>>> = Mutex::new(None);
    let mut g = FOUND.lock().map_err(|e| e.to_string())?;
    if let Some(v) = g.as_ref() {
        return Ok(v.clone());
    }
    let out = command(worker::DEVICES_ARG)?
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("AI エンジンの起動に失敗しました：{e}"))?;
    let v = String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|l| match parse(l) {
            Some(Reply::Devices(v)) => Some(v),
            _ => None,
        })
        .ok_or("利用可能な GPU を取得できません")?;
    *g = Some(v.clone());
    Ok(v)
}

/// アプリのジョブに入れる。ジョブのハンドルは閉じずに持ち、アプリが終わるとジョブごと止まる。
#[cfg(windows)]
fn bind(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };
    static JOB: OnceLock<usize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return 0;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&info).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok == 0 { 0 } else { job as usize }
    });
    if job == 0 || unsafe { AssignProcessToJobObject(job as HANDLE, child.as_raw_handle()) } == 0 {
        log::warn!("AI の子プロセスをアプリのジョブに入れられない");
    }
}

#[cfg(not(windows))]
fn bind(_: &Child) {}

fn start() -> Result<Worker, String> {
    if !installed() {
        return Err("AI モデルが見つかりません".into());
    }
    watch_idle();
    let start = Instant::now();
    let mut child = command(worker::ARG)?
        .arg(models().join(MODEL_FILE))
        .arg(models().join(MMPROJ_FILE))
        .arg(gpu())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|e| format!("AI エンジンの起動に失敗しました：{e}"))?;
    bind(&child);
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("AI エンジンと接続できません".into());
    };
    let (tx, replies) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if let Some(r) = parse(&line)
                && tx.send(r).is_err()
            {
                break;
            }
        }
    });
    let w = Worker {
        child,
        stdin,
        replies,
        used: Instant::now(),
    };
    match w.replies.recv_timeout(START_LIMIT) {
        Ok(Reply::Ready) => {}
        Ok(Reply::Error(e)) => return Err(e),
        Ok(_) | Err(RecvTimeoutError::Disconnected) => {
            return Err("AI エンジンが途中で終了しました".into());
        }
        Err(RecvTimeoutError::Timeout) => {
            return Err(format!(
                "AI エンジンの起動が {} 秒以内に終わりませんでした",
                START_LIMIT.as_secs()
            ));
        }
    }
    log::info!(
        "AI の子プロセスを起動した（{:.1} 秒）",
        start.elapsed().as_secs_f32()
    );
    Ok(w)
}

/// 動いている子プロセス。なければ起動する。
fn running(g: &mut Option<Worker>) -> Result<&mut Worker, String> {
    if g.as_mut()
        .is_some_and(|w| !matches!(w.child.try_wait(), Ok(None)))
    {
        *g = None;
    }
    if g.is_none() {
        if STOP.load(Ordering::Relaxed) {
            return Err("AI 処理を中止しました".into());
        }
        *g = Some(start()?);
        IDLE_WAKE.notify_one();
    }
    let w = g.as_mut().ok_or("AI エンジンが見つかりません")?;
    w.used = Instant::now();
    Ok(w)
}

/// AI の子プロセスを起動し終えるまで待つ。
pub fn warm() -> Result<(), String> {
    let mut g = worker().lock().map_err(|e| e.to_string())?;
    let r = running(&mut g).map(|_| ());
    if STOP.swap(false, Ordering::Relaxed) {
        *g = None;
    }
    r
}

/// 処理中なら、終わってから止める。
pub fn shutdown() {
    match worker().try_lock() {
        Ok(mut g) => *g = None,
        Err(TryLockError::Poisoned(e)) => *e.into_inner() = None,
        Err(TryLockError::WouldBlock) => STOP.store(true, Ordering::Relaxed),
    }
}

pub fn normalize(mut v: Vec<f32>) -> Vec<f32> {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
    v.iter_mut().for_each(|x| *x /= n);
    v
}

/// ベクトルにできなかったわけ。
#[derive(Debug)]
pub enum Fault {
    /// 渡したものを読めない。ほかのものは続けられる。
    Input(String),
    /// AI の子プロセスが起動しないか、途中で終わった。
    Engine(String),
}

impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let (Fault::Input(e) | Fault::Engine(e)) = self;
        f.write_str(e)
    }
}

impl From<Fault> for String {
    fn from(f: Fault) -> String {
        let (Fault::Input(e) | Fault::Engine(e)) = f;
        e
    }
}

/// 頼みは 1 つずつ流す。
fn embed(req: &Request) -> Result<Vec<f32>, Fault> {
    let line = serde_json::to_string(req).map_err(|e| Fault::Input(e.to_string()))?;
    let mut g = worker().lock().map_err(|e| Fault::Engine(e.to_string()))?;
    let w = match running(&mut g) {
        Ok(w) => w,
        Err(e) => {
            if STOP.swap(false, Ordering::Relaxed) {
                *g = None;
            }
            return Err(Fault::Engine(e));
        }
    };
    let r = writeln!(w.stdin, "{line}")
        .and_then(|()| w.stdin.flush())
        .map_err(|_| RecvTimeoutError::Disconnected)
        .and_then(|()| w.replies.recv_timeout(EMBED_TIMEOUT));
    w.used = Instant::now();
    if STOP.swap(false, Ordering::Relaxed) {
        *g = None;
    }
    match r {
        Ok(Reply::Vector(v)) => Ok(normalize(v)),
        Ok(Reply::Error(e)) => Err(Fault::Input(e)),
        Ok(Reply::EngineError(e)) => Err(Fault::Engine(e)),
        Ok(_) | Err(RecvTimeoutError::Disconnected) => {
            *g = None;
            Err(Fault::Engine("AI エンジンが途中で終了しました".into()))
        }
        Err(RecvTimeoutError::Timeout) => {
            *g = None;
            Err(Fault::Engine(format!(
                "AI 処理が {} 秒以内に終わりませんでした",
                EMBED_TIMEOUT.as_secs()
            )))
        }
    }
}

fn media_of<'a>(parts: impl IntoIterator<Item = &'a [u8]>) -> Request {
    Request::Media {
        parts: parts.into_iter().map(|b| STANDARD.encode(b)).collect(),
    }
}

/// 素材の文章は classification、検索の言葉は search result の書き方で渡す。
pub fn text(task: &str, s: &str) -> Result<Vec<f32>, Fault> {
    embed(&Request::Text {
        text: format!("task: {task} | query: {s}"),
    })
}

pub fn image(b: &[u8]) -> Result<Vec<f32>, Fault> {
    embed(&media_of([b]))
}

pub fn media(m: &ExcerptMedia) -> Result<Vec<f32>, Fault> {
    match m {
        ExcerptMedia::Images(bs) => embed(&media_of(bs.iter().map(Vec::as_slice))),
        ExcerptMedia::Audio(wav) => embed(&media_of([wav.as_slice()])),
        ExcerptMedia::Text(s) => text("classification", s),
    }
}
