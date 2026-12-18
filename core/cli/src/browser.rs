//! 拡張機能のホストを起動したブラウザ。親のプロセスの実行ファイルの名前から決め、分からなければ起動の引数の形から決める。

/// 親をたどるときに飛ばすプロセス。Chromium 系は Windows でホストを cmd.exe から起動する。
const SHELLS: [&str; 8] = [
    "cmd",
    "conhost",
    "powershell",
    "pwsh",
    "sh",
    "bash",
    "dash",
    "zsh",
];
/// たどる親の数。
const DEPTH: usize = 4;
/// 実行ファイルの名前と、窓に出すブラウザの名前。
const KNOWN: [(&str, &str); 6] = [
    ("firefox", "Firefox"),
    ("chrome", "Chrome"),
    ("msedge", "Edge"),
    ("brave", "Brave"),
    ("vivaldi", "Vivaldi"),
    ("opera", "Opera"),
];

/// firefox は Firefox の起動の引数の形で起動されたか。
pub fn detect(firefox: bool) -> &'static str {
    let parent = ancestors()
        .into_iter()
        .map(|n| {
            let n = n.to_ascii_lowercase();
            n.strip_suffix(".exe").map(str::to_owned).unwrap_or(n)
        })
        .find(|n| !SHELLS.contains(&n.as_str()));
    let known = parent.and_then(|n| {
        KNOWN
            .iter()
            .find(|(exe, _)| {
                n.strip_prefix(exe)
                    .is_some_and(|rest| rest.is_empty() || rest.starts_with(['-', '_']))
            })
            .map(|(_, name)| *name)
    });
    known.unwrap_or(if firefox { "Firefox" } else { "Chromium" })
}

/// 親から順に、DEPTH 代までの実行ファイルの名前。
#[cfg(windows)]
fn ancestors() -> Vec<String> {
    use std::collections::HashMap;

    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };

    let mut procs: HashMap<u32, (u32, String)> = HashMap::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let mut e = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..PROCESSENTRY32W::default()
        };
        let mut ok = Process32FirstW(snap, &mut e);
        while ok != 0 {
            let len = e
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(e.szExeFile.len());
            let name = String::from_utf16_lossy(&e.szExeFile[..len]);
            procs.insert(e.th32ProcessID, (e.th32ParentProcessID, name));
            ok = Process32NextW(snap, &mut e);
        }
        CloseHandle(snap);
    }
    let mut out = Vec::new();
    let mut at = std::process::id();
    for _ in 0..DEPTH {
        let Some(&(parent, _)) = procs.get(&at) else {
            break;
        };
        let Some((_, name)) = procs.get(&parent) else {
            break;
        };
        out.push(name.clone());
        at = parent;
    }
    out
}

#[cfg(target_os = "linux")]
fn ancestors() -> Vec<String> {
    fn parent_of(pid: u32) -> Option<u32> {
        let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
        let (_, rest) = stat.rsplit_once(')')?;
        rest.split_whitespace().nth(1)?.parse().ok()
    }
    let mut out = Vec::new();
    let mut at = std::process::id();
    for _ in 0..DEPTH {
        let Some(parent) = parent_of(at).filter(|&p| p > 1) else {
            break;
        };
        let Some(name) = std::fs::read_link(format!("/proc/{parent}/exe"))
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        else {
            break;
        };
        out.push(name);
        at = parent;
    }
    out
}

#[cfg(not(any(windows, target_os = "linux")))]
fn ancestors() -> Vec<String> {
    Vec::new()
}
