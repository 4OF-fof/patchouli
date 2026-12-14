//! OS の操作。エクスプローラーで場所を開く。

use std::path::Path;
use std::process::Command;

pub fn reveal(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("{} が見つかりません", path.display()));
    }
    #[cfg(windows)]
    let c = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("explorer");
        c.raw_arg(format!("\"{}\"", path.display()));
        c
    };
    #[cfg(target_os = "macos")]
    let c = {
        let mut c = Command::new("open");
        c.arg(path);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let c = {
        let mut c = Command::new("xdg-open");
        c.arg(path);
        c
    };
    launch(c).map_err(|e| format!("{}: {e}", path.display()))
}

/// 終わるのは裏で待ち、結果は見ない（explorer は開けても 0 以外で終わることがある）。待たないと、Unix では終わったプロセスが残る。
fn launch(mut c: Command) -> std::io::Result<()> {
    let child = c.spawn()?;
    #[cfg(unix)]
    {
        let mut child = child;
        std::thread::spawn(move || child.wait());
    }
    #[cfg(not(unix))]
    drop(child);
    Ok(())
}
