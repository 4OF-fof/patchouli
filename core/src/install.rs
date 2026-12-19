//! インストーラーとアンインストーラーから呼ぶ口。入れ替える前に動いているコア・窓・拡張機能のホストを止め、
//! アンインストールの前に実行ファイルを指す登録を外す。設定とデータは残すので、入れ直すと起動時に登録し直す。

use std::io::{BufRead, BufReader, Write};
use std::time::{Duration, Instant};

use interprocess::local_socket::{Stream, prelude::*};
use patchouli_proto::{STOP, pipe_name};
use serde_json::{Value, json};

use crate::{paths, setup, startup, window};

const QUIT_ARG: &str = "--quit";
const UNINSTALL_ARG: &str = "--uninstall";
/// 止まるのを待つ長さ。コアは裏の処理を止めるのに 10 秒まで待つ。
const WAIT: Duration = Duration::from_secs(30);
const POLL: Duration = Duration::from_millis(100);

/// 引数が --quit か --uninstall なら行い、終了コードを返す。止められなければ 2、登録を外せなければ 1。
pub fn from_args() -> Option<i32> {
    let uninstall = match std::env::args().nth(1)?.as_str() {
        QUIT_ARG => false,
        UNINSTALL_ARG => true,
        _ => return None,
    };
    let fail = |e: String, code: i32| {
        eprintln!("{e}");
        code
    };
    if let Err(e) = quit() {
        return Some(fail(e, 2));
    }
    if uninstall && let Err(e) = unregister() {
        return Some(fail(e, 1));
    }
    Some(0)
}

/// 動いているコアと窓を止め、プロセスが終わるまで待つ。
fn quit() -> Result<(), String> {
    let until = Instant::now() + WAIT;
    let windows = match stop_core()? {
        Some((core, windows)) => {
            if !wait_exit(core, until) {
                return Err("コアが終わりませんでした".into());
            }
            windows
        }
        None => Vec::new(),
    };
    // コアが落ちて、窓のプロセスだけが残っていることもある
    if window::exit_window() {
        while window::window_running() {
            if Instant::now() > until {
                return Err("コアの窓が終わりませんでした".into());
            }
            std::thread::sleep(POLL);
        }
    }
    for pid in windows {
        if !wait_exit(pid, until) {
            return Err("コアの窓が終わりませんでした".into());
        }
    }
    for pid in hosts() {
        if !end(pid) || !wait_exit(pid, until) {
            return Err("拡張機能のホストが終わりませんでした".into());
        }
    }
    Ok(())
}

/// 隣にある CLI として動いているプロセス。拡張機能が起こした Native Messaging のホストは、
/// コアが止まってもつなぎ直せるよう動き続けるので、止めないと入れ替えられない。拡張機能は次の操作で起こし直す。
#[cfg(windows)]
fn hosts() -> Vec<u32> {
    use patchouli_proto::locate::CLI_EXE;
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    let Some(cli) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent()?.join(CLI_EXE).canonicalize().ok())
    else {
        return Vec::new();
    };
    let named = |e: &PROCESSENTRY32W| {
        let len = e
            .szExeFile
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(e.szExeFile.len());
        String::from_utf16_lossy(&e.szExeFile[..len]).eq_ignore_ascii_case(CLI_EXE)
    };
    let mut found = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return found;
        }
        let mut e: PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut more = Process32FirstW(snap, &mut e) != 0;
        while more {
            if named(&e) {
                found.push(e.th32ProcessID);
            }
            more = Process32NextW(snap, &mut e) != 0;
        }
        CloseHandle(snap);
    }
    found.retain(|&pid| {
        crate::peer::exe_of(pid)
            .and_then(|p| p.canonicalize().ok())
            .is_some_and(|p| p == cli)
    });
    found
}

#[cfg(not(windows))]
fn hosts() -> Vec<u32> {
    Vec::new()
}

/// pid のプロセスを終わらせる。もう終わっていれば true。
#[cfg(windows)]
fn end(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    unsafe {
        let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if h.is_null() {
            return true;
        }
        let ok = TerminateProcess(h, 1) != 0;
        CloseHandle(h);
        ok
    }
}

#[cfg(not(windows))]
fn end(_pid: u32) -> bool {
    true
}

/// コアが動いていれば止まるよう頼み、コアと窓のプロセスの ID を返す。
fn stop_core() -> Result<Option<(u32, Vec<u32>)>, String> {
    let Ok(conn) = pipe_name().and_then(Stream::connect) else {
        return Ok(None);
    };
    let req = json!({ "jsonrpc": "2.0", "id": 1, "method": STOP });
    (&conn)
        .write_all(format!("{req}\n").as_bytes())
        .map_err(|e| format!("コアに止まるよう頼めませんでした：{e}"))?;
    let mut line = String::new();
    BufReader::new(&conn)
        .read_line(&mut line)
        .map_err(|e| format!("コアの返事を読めませんでした：{e}"))?;
    let v: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    if let Some(e) = v.get("error") {
        return Err(e
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("コアが止まるのを断りました")
            .to_owned());
    }
    let pid = |v: &Value| v.as_u64().and_then(|n| u32::try_from(n).ok());
    let r = &v["result"];
    let core = pid(&r["pid"]).ok_or("コアのプロセスの ID がありません")?;
    let windows = r["windows"]
        .as_array()
        .map(|a| a.iter().filter_map(pid).collect())
        .unwrap_or_default();
    Ok(Some((core, windows)))
}

/// pid のプロセスが終わるまで待つ。until までに終われば true。
#[cfg(windows)]
fn wait_exit(pid: u32, until: Instant) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };
    let ms = until.saturating_duration_since(Instant::now()).as_millis();
    unsafe {
        let h = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        // 開けないのは、もう終わっているとき
        if h.is_null() {
            return true;
        }
        let r = WaitForSingleObject(h, u32::try_from(ms).unwrap_or(u32::MAX));
        CloseHandle(h);
        r == WAIT_OBJECT_0
    }
}

#[cfg(not(windows))]
fn wait_exit(pid: u32, until: Instant) -> bool {
    let p = std::path::PathBuf::from(format!("/proc/{pid}"));
    while p.exists() {
        if Instant::now() > until {
            return false;
        }
        std::thread::sleep(POLL);
    }
    true
}

/// 実行ファイルを指す登録（自動起動・コアの場所・PATH・Native Messaging）を外す。1 つ外せなくても残りは外す。
fn unregister() -> Result<(), String> {
    let places = paths::Places::new();
    let errors: Vec<String> = [startup::unregister(), setup::unregister(&places.data)]
        .into_iter()
        .filter_map(Result::err)
        .collect();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("\n"))
    }
}
