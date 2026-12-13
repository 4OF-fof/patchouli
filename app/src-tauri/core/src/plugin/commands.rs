use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::background::{self, Kind, Policy};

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

pub fn find(name: &str) -> Option<PathBuf> {
    if !valid(name) {
        return None;
    }
    // 場所を指定したものは、そこになければ PATH から探さない
    if let Some(p) = fixed().read().ok().and_then(|f| f.get(name).cloned()) {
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

/// spawn で常駐させたコマンドの出力のうち、残しておく末尾の長さ。
const TAIL: usize = 64 * 1024;

type Tail = Arc<Mutex<VecDeque<u8>>>;

fn tail(r: Option<impl Read + Send + 'static>) -> Tail {
    let buf: Tail = Arc::default();
    if let Some(mut r) = r {
        let b = Arc::clone(&buf);
        std::thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            while let Ok(n) = r.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                let mut b = b.lock().unwrap_or_else(|e| e.into_inner());
                b.extend(&chunk[..n]);
                let over = b.len().saturating_sub(TAIL);
                b.drain(..over);
            }
        });
    }
    buf
}

fn take(t: &Tail) -> Vec<u8> {
    t.lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .copied()
        .collect()
}

/// 子プロセスと、その子プロセスが起動したプロセスをまとめて止めるためのジョブ。ハンドルを閉じるとジョブごと止まる。
#[cfg(windows)]
struct Job(usize);

#[cfg(windows)]
impl Job {
    fn bind(child: &Child) -> Option<Job> {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&info).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) != 0
                && AssignProcessToJobObject(job, child.as_raw_handle()) != 0;
            if !ok {
                CloseHandle(job);
                return None;
            }
            Some(Job(job as usize))
        }
    }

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

struct Resident {
    child: Child,
    #[cfg(windows)]
    job: Option<Job>,
    stdout: Tail,
    stderr: Tail,
    /// 標準入力に書くものを渡す先。開かずに起動したときと、閉じたあとは None。
    stdin: Option<Sender<Vec<u8>>>,
    /// 終わったときの番号。終わっていなければ None。
    exited: Option<Option<i32>>,
}

/// 書くのは別のスレッドで行う。読まないコマンドに書いても、呼んだ側が止まらないようにする。
fn feed(stdin: Option<ChildStdin>) -> Option<Sender<Vec<u8>>> {
    let mut stdin = stdin?;
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        for chunk in rx {
            if stdin
                .write_all(&chunk)
                .and_then(|()| stdin.flush())
                .is_err()
            {
                break;
            }
        }
    });
    Some(tx)
}

impl Resident {
    fn poll(&mut self) -> Option<Option<i32>> {
        if self.exited.is_none() {
            self.exited = exit_of(&mut self.child).unwrap_or(Some(None));
        }
        self.exited
    }
}

impl Drop for Resident {
    fn drop(&mut self) {
        // Python の venv の起動ファイルなどは子をジョブの外に出すため、ジョブを閉じるだけでは止まらない子孫もたどって止める
        #[cfg(windows)]
        {
            let tree = if self.poll().is_none() {
                descendants(self.child.id())
            } else {
                Vec::new()
            };
            for pid in tree {
                terminate(pid);
            }
            drop(self.job.take());
        }
        #[cfg(unix)]
        kill_group(&self.child, rustix::process::Signal::TERM);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub enum Spawned {
    None,
    Running,
    Exited(Output),
}

/// (プラグインの ID, 起動のキー) → 常駐させたコマンド。
fn residents() -> std::sync::MutexGuard<'static, HashMap<(String, String), Resident>> {
    static RESIDENTS: OnceLock<Mutex<HashMap<(String, String), Resident>>> = OnceLock::new();
    RESIDENTS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// 起動のキーに使えるのは、英小文字・数字・「_ -」で 64 文字まで。先頭は英小文字か数字。一時フォルダの名前にも使う。
fn check_key(key: &str) -> Result<(), String> {
    let ok = (1..=64).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"_-".contains(&b))
        && key
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit());
    if ok {
        Ok(())
    } else {
        Err(format!(
            "起動のキー「{key}」は使えません。英小文字・数字・_・- で 64 文字までにし、先頭は英小文字か数字にしてください"
        ))
    }
}

/// spawn の起動のしかた。env はアプリの環境変数に足す。cwd が None ならその起動の一時フォルダで動かす。
pub struct SpawnOpts {
    pub env: Vec<(String, String)>,
    pub cwd: Option<PathBuf>,
    pub stdin: bool,
}

/// key の名前で name のコマンドを常駐させる。同じ key が動いていれば何もしない。
/// unloaded が true なら起動しない（stop_resident と入れ違いにならないよう、表の鍵の中で確かめる）。
pub fn spawn(
    owner: &str,
    key: &str,
    name: &str,
    path: &Path,
    args: &[OsString],
    opts: SpawnOpts,
    unloaded: impl Fn() -> bool,
) -> Result<(), String> {
    check_key(key)?;
    for (k, v) in &opts.env {
        if k.is_empty() || k.contains(['=', '\0']) || v.contains('\0') {
            return Err(format!("環境変数「{k}」は渡せません"));
        }
    }
    let cwd = match opts.cwd {
        Some(d) if !d.is_absolute() => {
            return Err(format!(
                "作業フォルダ「{}」が絶対パスではありません",
                d.display()
            ));
        }
        Some(d) if !d.is_dir() => {
            return Err(format!("作業フォルダ「{}」が見つかりません", d.display()));
        }
        Some(d) => d,
        None => temp_dir(owner, key)?,
    };
    let mut all = residents();
    let id = (owner.to_owned(), key.to_owned());
    if all.get_mut(&id).is_some_and(|r| r.poll().is_none()) {
        return Ok(());
    }
    if unloaded() {
        return Err(format!(
            "プラグインを再読み込みしているため、外部ツール「{name}」を起動できません"
        ));
    }
    let old = all.remove(&id);
    let mut c = Command::new(path);
    c.args(args)
        .envs(opts.env)
        .current_dir(cwd)
        .stdin(if opts.stdin {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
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
        .map_err(|e| format!("外部ツール「{name}」の起動に失敗しました：{e}"))?;
    #[cfg(windows)]
    let job = Job::bind(&child);
    #[cfg(windows)]
    if job.is_none() {
        log::warn!("外部ツール「{name}」をジョブに入れられない");
    }
    let stdout = tail(child.stdout.take());
    let stderr = tail(child.stderr.take());
    let stdin = feed(child.stdin.take());
    all.insert(
        id,
        Resident {
            child,
            #[cfg(windows)]
            job,
            stdout,
            stderr,
            stdin,
            exited: None,
        },
    );
    drop(all);
    drop(old);
    Ok(())
}

pub fn status(owner: &str, key: &str) -> Spawned {
    let mut all = residents();
    let Some(r) = all.get_mut(&(owner.to_owned(), key.to_owned())) else {
        return Spawned::None;
    };
    match r.poll() {
        None => Spawned::Running,
        Some(code) => Spawned::Exited(Output {
            code,
            stdout: take(&r.stdout),
            stderr: String::from_utf8_lossy(&take(&r.stderr)).into_owned(),
        }),
    }
}

/// 常駐させたコマンドのここまでの出力。動いているあいだは code が None。
pub fn output(owner: &str, key: &str) -> Option<Output> {
    let mut all = residents();
    let r = all.get_mut(&(owner.to_owned(), key.to_owned()))?;
    Some(Output {
        code: r.poll().flatten(),
        stdout: take(&r.stdout),
        stderr: String::from_utf8_lossy(&take(&r.stderr)).into_owned(),
    })
}

/// 標準入力に書く。書くのは裏で行い、待たずに返る。
pub fn write(owner: &str, key: &str, data: Vec<u8>) -> Result<(), String> {
    let mut all = residents();
    let r = all
        .get_mut(&(owner.to_owned(), key.to_owned()))
        .ok_or_else(|| format!("「{key}」は起動していません"))?;
    if r.poll().is_some() {
        return Err(format!("「{key}」は終了しています"));
    }
    let tx = r
        .stdin
        .as_ref()
        .ok_or_else(|| format!("「{key}」の標準入力は開いていないか、閉じています"))?;
    tx.send(data)
        .map_err(|_| format!("「{key}」の標準入力に書けません"))
}

/// 標準入力を閉じる。それまでに書いたものは書き終えてから閉じる。
pub fn close_stdin(owner: &str, key: &str) -> Result<(), String> {
    let mut all = residents();
    let r = all
        .get_mut(&(owner.to_owned(), key.to_owned()))
        .ok_or_else(|| format!("「{key}」は起動していません"))?;
    r.stdin = None;
    Ok(())
}

/// 止めて、その起動の一時フォルダを消す。
pub fn stop(owner: &str, key: &str) {
    let r = residents().remove(&(owner.to_owned(), key.to_owned()));
    drop(r);
    if check_key(key).is_ok()
        && let Some(base) = TEMP.get()
    {
        remove_temp(&base.join(owner).join(key));
    }
}

/// owner の動いている起動のキー。
pub fn running(owner: &str) -> Vec<String> {
    let mut keys: Vec<String> = residents()
        .iter_mut()
        .filter_map(|((o, k), r)| (o == owner && r.poll().is_none()).then(|| k.clone()))
        .collect();
    keys.sort();
    keys
}

/// 常駐させたコマンドをすべて止める。
pub fn stop_resident() {
    let all = std::mem::take(&mut *residents());
    drop(all);
    if let Some(base) = TEMP.get() {
        remove_temp(base);
    }
}

/// 常駐させたコマンド。止める場面ではいつも止める。
static RESIDENT: Kind = Kind {
    stop: |_, _| stop_resident(),
    policy: |_| Policy::Stop,
};

static TEMP: OnceLock<PathBuf> = OnceLock::new();

/// 常駐させるコマンドの一時フォルダの置き場。前に起動したときの残りを消す。
pub fn init_temp(dir: PathBuf) {
    remove_temp(&dir);
    let _ = TEMP.set(dir);
    background::register(&RESIDENT);
}

/// owner の key の起動の一時フォルダ。その起動を stop で止めたときと、stop_resident のときに中身ごと消す。
pub fn temp_dir(owner: &str, key: &str) -> Result<PathBuf, String> {
    check_key(key)?;
    let dir = TEMP
        .get()
        .ok_or("一時フォルダを用意できません")?
        .join(owner)
        .join(key);
    std::fs::create_dir_all(&dir).map_err(|e| format!("一時フォルダの作成に失敗しました：{e}"))?;
    Ok(dir)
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
