//! つないできたプロセスの実行ファイル。コアの窓として名乗った口が、インストールした窓の実行ファイルかを確かめる。

use std::path::{Path, PathBuf};

use patchouli_proto::locate::WINDOW_EXE;

/// pid のプロセスの実行ファイル。
#[cfg(windows)]
pub fn exe_of(pid: u32) -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        QueryFullProcessImageNameW,
    };
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut buf = vec![0u16; 32_768];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
        CloseHandle(h);
        (ok != 0).then(|| PathBuf::from(std::ffi::OsString::from_wide(&buf[..len as usize])))
    }
}

#[cfg(target_os = "linux")]
pub fn exe_of(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe")).ok()
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn exe_of(_pid: u32) -> Option<PathBuf> {
    None
}

fn same(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// コアの窓の実行ファイル。コアの隣に置く。開発版は窓のクレートのビルドを使う（コアの隣には Tauri 版の古いビルドが残っていることがある）。
pub fn window_exe() -> Option<PathBuf> {
    let exe = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("window/target/debug")
            .join(WINDOW_EXE)
    } else {
        std::env::current_exe().ok()?.parent()?.join(WINDOW_EXE)
    };
    exe.is_file().then_some(exe)
}

/// pid のプロセスが、このコアと同じ実行ファイルか。
pub fn is_self(pid: Option<u32>) -> bool {
    let (Some(pid), Ok(me)) = (pid, std::env::current_exe()) else {
        return false;
    };
    exe_of(pid).is_some_and(|exe| same(&exe, &me))
}

pub fn is_window(pid: Option<u32>) -> bool {
    let (Some(pid), Some(want)) = (pid, window_exe()) else {
        return false;
    };
    exe_of(pid).is_some_and(|exe| same(&exe, &want))
}
