//! ログイン時の自動起動と、アプリがコアを見つけるための場所の登録。
//! 自動起動はインストールした直後から有効にし、設定の startup で切れる。開発版は自動起動しない。

use patchouli_core::settings;

/// アンインストールの前に、自動起動とコアの場所の登録を外す。設定は書き換えない。
pub fn unregister() -> Result<(), String> {
    platform::unregister()
}

/// 設定に合わせて登録し直す。コアの場所も書いておく。
pub fn sync() {
    platform::register_path();
    if cfg!(debug_assertions) {
        // 前の開発版のビルドが残した登録も外す。残すとログインのたびに古いビルドが端末の窓つきで起動する
        if platform::enabled().is_some()
            && let Err(e) = platform::set(false)
        {
            log::warn!("{e}");
        }
        return;
    }
    let on = settings::startup();
    if platform::enabled() != Some(on)
        && let Err(e) = platform::set(on)
    {
        log::warn!("{e}");
    }
}

#[cfg(windows)]
mod platform {
    use std::io::ErrorKind;

    use patchouli_proto::IDENT;
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};

    use crate::STARTUP_ARG;

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    // 0.2.0 と開発版の登録を上書きしない
    const NAME: &str = IDENT;

    fn command() -> Result<String, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        Ok(format!("\"{}\" {STARTUP_ARG}", exe.display()))
    }

    /// アプリは HKCU\Software\<IDENT> の Path からコアを見つけて起こす。
    pub fn register_path() {
        let Some(dir) = std::env::current_exe()
            .ok()
            .and_then(|e| e.parent().map(|p| p.to_owned()))
        else {
            return;
        };
        let r = RegKey::predef(HKEY_CURRENT_USER)
            .create_subkey(format!(r"Software\{IDENT}"))
            .and_then(|(k, _)| k.set_value("Path", &dir.to_string_lossy().into_owned()));
        if let Err(e) = r {
            log::warn!("コアの場所を登録できない: {e}");
        }
    }

    pub fn unregister() -> Result<(), String> {
        set(false)?;
        match RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(format!(r"Software\{IDENT}")) {
            Err(e) if e.kind() != ErrorKind::NotFound => {
                Err(format!("コアの場所の登録を外せませんでした：{e}"))
            }
            _ => Ok(()),
        }
    }

    pub fn enabled() -> Option<bool> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let command = command().ok();
        let registered = hkcu
            .open_subkey(RUN)
            .and_then(|k| k.get_value::<String, _>(NAME))
            .is_ok_and(|v| command.is_some_and(|c| v.eq_ignore_ascii_case(&c)));
        // タスクマネージャーで無効にすると先頭のバイトが奇数になる
        let approved = hkcu
            .open_subkey(APPROVED)
            .and_then(|k| k.get_raw_value(NAME))
            .map_or(true, |v| v.bytes.first().is_none_or(|b| b & 1 == 0));
        Some(registered && approved)
    }

    pub fn set(on: bool) -> Result<(), String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        // タスクマネージャーで無効にした記録が残っていると Run に書いても起動しない
        if let Ok(k) = hkcu.open_subkey_with_flags(APPROVED, KEY_SET_VALUE) {
            let _ = k.delete_value(NAME);
        }
        let (run, _) = hkcu.create_subkey(RUN).map_err(fail)?;
        if on {
            return run.set_value(NAME, &command()?).map_err(fail);
        }
        match run.delete_value(NAME) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(fail(e)),
            _ => Ok(()),
        }
    }

    fn fail(e: std::io::Error) -> String {
        format!("スタートアップの設定の変更に失敗しました：{e}")
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn register_path() {}

    pub fn unregister() -> Result<(), String> {
        Ok(())
    }

    pub fn enabled() -> Option<bool> {
        None
    }

    pub fn set(_on: bool) -> Result<(), String> {
        Err("この OS ではスタートアップの設定を変更できません".into())
    }
}
