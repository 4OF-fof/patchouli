//! コアと窓の実行ファイルの場所。インストールしたときは `HKCU\Software\<IDENT>` の `Path` に入れた場所を書き、
//! アプリはそこからコアを見つけて起こす。開発中は、呼んだ実行ファイルと同じフォルダを探す。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub const CORE_EXE: &str = if cfg!(windows) {
    "patchouli-core.exe"
} else {
    "patchouli-core"
};
pub const WINDOW_EXE: &str = if cfg!(windows) {
    "patchouli.exe"
} else {
    "patchouli"
};
pub const CLI_EXE: &str = if cfg!(windows) {
    "patchouli-cli.exe"
} else {
    "patchouli-cli"
};

/// インストールした場所。登録がなければ None。
#[cfg(windows)]
pub fn install_dir() -> Option<PathBuf> {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(format!(r"Software\{}", crate::IDENT))
        .ok()?;
    let p: String = key.get_value("Path").ok()?;
    let p = PathBuf::from(p);
    p.is_dir().then_some(p)
}

#[cfg(not(windows))]
pub fn install_dir() -> Option<PathBuf> {
    None
}

fn beside_me(name: &str) -> Option<PathBuf> {
    let p = std::env::current_exe().ok()?.parent()?.join(name);
    p.is_file().then_some(p)
}

/// name の実行ファイル。呼んだ実行ファイルの隣を先に探し、なければインストールした場所を探す。
pub fn exe(name: &str) -> Option<PathBuf> {
    beside_me(name).or_else(|| {
        let p = install_dir()?.join(name);
        p.is_file().then_some(p)
    })
}

/// コアを起こす。すでに動いていれば何もしない。つながるようになるまで limit まで待つ。
pub fn ensure_core(limit: Duration) -> Result<(), String> {
    if running() {
        return Ok(());
    }
    let core = exe(CORE_EXE).ok_or_else(|| {
        "Patchouli のコアが見つかりません。Patchouli をインストールしてください".to_owned()
    })?;
    spawn(&core, &[]).map_err(|e| format!("{}: {e}", core.display()))?;
    let until = Instant::now() + limit;
    while Instant::now() < until {
        if running() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("Patchouli のコアが起動しませんでした".into())
}

/// コアが待ち受けているか。
pub fn running() -> bool {
    use interprocess::local_socket::{Stream, prelude::*};
    crate::pipe_name().and_then(Stream::connect).is_ok()
}

/// 親から切り離して起こす。
pub fn spawn(exe: &Path, args: &[&str]) -> std::io::Result<()> {
    let mut c = Command::new(exe);
    c.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        let flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
        // 呼んだものがジョブに入っていると（ブラウザが起こした Native Messaging のホストなど）、ジョブと一緒に終わらされる。
        // 切り離しを許さないジョブでは失敗するので、そのときは切り離さずに起こす
        c.creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB);
        if let Ok(child) = c.spawn() {
            drop(child);
            return Ok(());
        }
        c.creation_flags(flags);
    }
    c.spawn().map(drop)
}
