use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock, RwLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Probe {
    #[serde(default)]
    pub args: Vec<String>,
    pub pattern: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CommandDep {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<Probe>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// なくても動くもの。
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
}

pub enum Unmet {
    Missing,
    Old(String),
    Unknown(String),
}

pub fn check(name: &str, dep: &CommandDep) -> Result<PathBuf, Unmet> {
    let path = find(name).ok_or(Unmet::Missing)?;
    let Some(min) = &dep.min else {
        return Ok(path);
    };
    let probe = dep.version.as_ref().ok_or_else(|| {
        Unmet::Unknown("plugin.json にバージョンの取得方法（version）がありません".into())
    })?;
    let found = version_of(&path, probe).map_err(Unmet::Unknown)?;
    if older(&found, min) {
        Err(Unmet::Old(found))
    } else {
        Ok(path)
    }
}

pub fn version_of(path: &Path, probe: &Probe) -> Result<String, String> {
    type Seen = HashMap<(PathBuf, Probe), Result<String, String>>;
    static SEEN: OnceLock<Mutex<Seen>> = OnceLock::new();
    let seen = SEEN.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (path.to_owned(), probe.clone());
    if let Some(r) = seen.lock().ok().and_then(|s| s.get(&key).cloned()) {
        return r;
    }
    let r = probe_version(path, probe);
    if let Ok(mut s) = seen.lock() {
        s.insert(key, r.clone());
    }
    r
}

fn probe_version(path: &Path, probe: &Probe) -> Result<String, String> {
    let re = regex::Regex::new(&probe.pattern)
        .map_err(|e| format!("バージョンを取り出す正規表現が正しくありません：{e}"))?;
    let args: Vec<OsString> = probe.args.iter().map(OsString::from).collect();
    let out = run(path, &args, TIMEOUT, || false)?;
    let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), out.stderr);
    let c = re
        .captures(&text)
        .ok_or("出力からバージョンが見つかりません")?;
    Ok(c.get(1)
        .or_else(|| c.get(0))
        .map_or("", |m| m.as_str())
        .to_owned())
}

pub fn older(a: &str, b: &str) -> bool {
    let parts = |s: &str| -> Vec<u64> {
        s.split('.')
            .map(|p| {
                let digits: String = p
                    .trim_start_matches(|c: char| !c.is_ascii_digit())
                    .chars()
                    .take_while(char::is_ascii_digit)
                    .collect();
                digits.parse().unwrap_or(0)
            })
            .collect()
    };
    let (a, b) = (parts(a), parts(b));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (
            a.get(i).copied().unwrap_or(0),
            b.get(i).copied().unwrap_or(0),
        );
        if x != y {
            return x < y;
        }
    }
    false
}

pub const TIMEOUT: Duration = Duration::from_secs(30);
/// プラグインが指定できる長さの上限。
pub const TIMEOUT_MAX: Duration = Duration::from_secs(600);

/// コマンドの名前に使えるのは、英数字と「. _ + -」だけ（パスは書けない）。
pub fn valid(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
        && name
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_alphanumeric())
}

/// 設定で場所を指定した外部ツール。名前 → 場所。
fn fixed() -> &'static RwLock<HashMap<String, PathBuf>> {
    static FIXED: OnceLock<RwLock<HashMap<String, PathBuf>>> = OnceLock::new();
    FIXED.get_or_init(Default::default)
}

pub fn set_fixed(paths: HashMap<String, PathBuf>) {
    if let Ok(mut f) = fixed().write() {
        *f = paths;
    }
}

pub fn fixed_path(name: &str) -> Option<PathBuf> {
    fixed().read().ok()?.get(name).cloned()
}

pub fn find(name: &str) -> Option<PathBuf> {
    if !valid(name) {
        return None;
    }
    // 場所を指定したものは、そこになければ PATH から探さない
    if let Some(p) = fixed_path(name) {
        return p.is_file().then_some(p);
    }
    // 見つからないときの動きを確かめるとき（「ffmpeg,magick」のように並べる）
    #[cfg(debug_assertions)]
    if std::env::var("PATCHOULI_NO_COMMANDS").is_ok_and(|v| v.split(',').any(|n| n == name)) {
        return None;
    }
    let files: Vec<String> = if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.com")]
    } else {
        vec![name.to_owned()]
    };
    std::env::split_paths(&std::env::var_os("PATH")?)
        .flat_map(|d| files.iter().map(move |f| d.join(f)))
        .find(|p| p.is_file())
}

pub struct Output {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

/// run で受け取る標準出力と標準エラー出力の、それぞれの上限。
const OUTPUT_MAX: usize = 256 << 20;

fn drain(r: Option<impl Read + Send + 'static>) -> JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(r) = r {
            let _ = r.take(OUTPUT_MAX as u64 + 1).read_to_end(&mut buf);
        }
        buf
    })
}

/// 子プロセスを、それが起動したプロセスごと止める。
fn kill_tree(child: &mut Child, #[cfg(windows)] job: Option<&Job>) {
    #[cfg(windows)]
    {
        if let Some(job) = job {
            job.terminate();
        } else {
            for pid in descendants(child.id()) {
                terminate(pid);
            }
        }
    }
    #[cfg(unix)]
    kill_group(child, rustix::process::Signal::KILL);
    let _ = child.kill();
    let _ = child.wait();
}

/// child のプロセスグループに signal を送る。child を wait する前に呼ぶ。
#[cfg(unix)]
fn kill_group(child: &Child, signal: rustix::process::Signal) {
    let _ = rustix::process::kill_process_group(rustix::process::Pid::from_child(child), signal);
}

/// 終わっていれば終了コード（シグナルで終わったなら None）。動いていれば None。
#[cfg(windows)]
fn exit_of(child: &mut Child) -> std::io::Result<Option<Option<i32>>> {
    Ok(child.try_wait()?.map(|s| s.code()))
}

/// 終わっていれば終了コード（シグナルで終わったなら None）。動いていれば None。
/// try_wait で確かめると PID が空き、残ったプロセスを止めるときに、その PID を使い回した別のプロセスのグループに届くことがある。
#[cfg(unix)]
fn exit_of(child: &mut Child) -> std::io::Result<Option<Option<i32>>> {
    use rustix::process::{Pid, WaitId, WaitIdOptions, waitid};
    let s = waitid(
        WaitId::Pid(Pid::from_child(child)),
        WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT,
    )?;
    Ok(s.map(|s| s.exit_status()))
}

/// stopped が true を返したら、子プロセスを止める。
pub fn run(
    path: &Path,
    args: &[OsString],
    timeout: Duration,
    stopped: impl Fn() -> bool,
) -> Result<Output, String> {
    let name = path
        .file_stem()
        .map_or_else(String::new, |s| s.to_string_lossy().into_owned());
    let mut c = Command::new(path);
    c.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // 黒い窓を出さない
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    let mut child = c
        .spawn()
        .map_err(|e| format!("外部ツール「{name}」の実行に失敗しました：{e}"))?;
    #[cfg(windows)]
    let job = Job::bind_group(&child);
    // 出力が詰まって止まらないよう、どちらも別のスレッドで読み続ける
    let stdout = drain(child.stdout.take());
    let stderr = drain(child.stderr.take());
    let start = Instant::now();
    // 子プロセスが終わっても、それが起動したプロセスが出力を開いたままのことがあるため、読み終わるまで待つ
    let ended = loop {
        match exit_of(&mut child) {
            Ok(Some(code)) if stdout.is_finished() && stderr.is_finished() => break Ok(code),
            Ok(_) => {}
            Err(e) => break Err(e.to_string()),
        }
        if stopped() {
            break Err(format!("外部ツール「{name}」の処理を中止しました"));
        }
        if start.elapsed() > timeout {
            break Err(format!(
                "外部ツール「{name}」が {} 秒以内に終了しませんでした",
                timeout.as_secs_f64()
            ));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let code = ended.inspect_err(|_| {
        #[cfg(windows)]
        kill_tree(&mut child, job.as_ref());
        #[cfg(not(windows))]
        kill_tree(&mut child);
    })?;
    let _ = child.wait();
    let stdout = stdout
        .join()
        .map_err(|_| format!("外部ツール「{name}」の出力の読み込みに失敗しました"))?;
    let stderr = stderr
        .join()
        .map_err(|_| format!("外部ツール「{name}」の出力の読み込みに失敗しました"))?;
    if stdout.len().max(stderr.len()) > OUTPUT_MAX {
        return Err(format!(
            "外部ツール「{name}」の出力が大きすぎます（{} MB まで）",
            OUTPUT_MAX >> 20
        ));
    }
    Ok(Output {
        code,
        stdout,
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
    })
}

/// 子プロセスと、その子プロセスが起動したプロセスをまとめて止めるためのジョブ。
#[cfg(windows)]
struct Job(usize);

#[cfg(windows)]
impl Job {
    /// 閉じただけでは止めず、terminate を呼んだときだけ子孫ごと止めるジョブに入れる。
    fn bind_group(child: &Child) -> Option<Job> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW};
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            if AssignProcessToJobObject(job, child.as_raw_handle()) == 0 {
                CloseHandle(job);
                return None;
            }
            Some(Job(job as usize))
        }
    }

    fn terminate(&self) {
        use windows_sys::Win32::Foundation::HANDLE;
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        unsafe {
            TerminateJobObject(self.0 as HANDLE, 1);
        }
    }
}

/// pid の子孫のプロセス。使い回された PID を取り違えないよう、親より後に作られたものだけをたどる。
#[cfg(windows)]
fn descendants(root: u32) -> Vec<u32> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    let created = |pid: u32| -> Option<u64> {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let mut t: [FILETIME; 4] = std::mem::zeroed();
            let [c, e, k, u] = &mut t;
            let ok = GetProcessTimes(h, c, e, k, u) != 0;
            CloseHandle(h);
            ok.then(|| (u64::from(c.dwHighDateTime) << 32) | u64::from(c.dwLowDateTime))
        }
    };
    let mut pairs = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut e) != 0;
        while more {
            pairs.push((e.th32ProcessID, e.th32ParentProcessID));
            more = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
    }
    let mut out = Vec::new();
    let Some(t) = created(root) else {
        return out;
    };
    let mut queue = vec![(root, t)];
    while let Some((parent, born)) = queue.pop() {
        for &(pid, ppid) in &pairs {
            if ppid != parent || pid == parent || out.contains(&pid) {
                continue;
            }
            if let Some(t) = created(pid).filter(|t| *t >= born) {
                out.push(pid);
                queue.push((pid, t));
            }
        }
    }
    out
}

#[cfg(windows)]
fn terminate(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !h.is_null() {
            TerminateProcess(h, 1);
            CloseHandle(h);
        }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(
                self.0 as windows_sys::Win32::Foundation::HANDLE,
            );
        }
    }
}

static WORK: OnceLock<PathBuf> = OnceLock::new();

/// プラグインの作業フォルダの置き場。開発中は PATCHOULI_PLUGIN_WORK_DIR か example/dev-plugin-work を使う。
pub fn init_work(app_data: &Path) {
    #[cfg(debug_assertions)]
    let dir = {
        let _ = app_data;
        crate::session::dev_path("PATCHOULI_PLUGIN_WORK_DIR", "dev-plugin-work")
    };
    #[cfg(not(debug_assertions))]
    let dir = app_data.join("plugin-work");
    let _ = WORK.set(dir);
}

/// owner の作業フォルダ。ライブラリをまたいで同じもので、なければ作る。
pub fn work_dir(owner: &str) -> Result<PathBuf, String> {
    let dir = WORK
        .get()
        .ok_or("作業フォルダを用意できません")?
        .join(owner);
    std::fs::create_dir_all(&dir).map_err(|e| format!("作業フォルダの作成に失敗しました：{e}"))?;
    Ok(dir)
}

/// owner を入れたライブラリがなくなったとき、作業フォルダを消す。
pub fn forget_work(owner: &str) {
    if let Some(base) = WORK.get() {
        remove_temp(&base.join(owner));
    }
}

// 止めたコマンドの子孫は TerminateProcess の後も少しのあいだファイルを開いたままのことがあるので、消せるまで少し待つ
fn remove_temp(dir: &Path) {
    for _ in 0..10 {
        match std::fs::remove_dir_all(dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                std::thread::sleep(Duration::from_millis(50));
            }
            _ => return,
        }
    }
    log::warn!("{}: 一時フォルダを削除できない", dir.display());
}
