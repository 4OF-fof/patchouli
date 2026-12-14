//! Patchouli のコア。窓を持たずに常駐し、ライブラリを開いて、アプリ・CLI・拡張機能・コアの窓からの要求をパイプで受ける。

// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod asks;
mod audit;
mod grants;
mod hub;
mod install;
mod logger;
mod notices;
mod os;
mod paths;
mod peer;
mod secret_http;
mod server;
mod setup;
mod startup;
mod watch_settings;
mod window;

use std::time::Duration;

use patchouli_core::Core;

pub const VERSION: &str = env!("PATCHOULI_VERSION");

/// ログインと同時に起動したときに付ける引数。スタートアップの処理が落ち着くまで、ライブラリを読むのを待つ。
pub const STARTUP_ARG: &str = "--startup";
/// ログインと同時に起動したとき、ライブラリを開き始めるまで待つ長さ。
const STARTUP_DELAY: Duration = Duration::from_secs(30);
/// 終えるときに、裏の処理が止まるのを待つ長さ。
const QUIT_WAIT: Duration = Duration::from_secs(10);

fn main() {
    if let Some(code) = patchouli_core::ai::embed::worker::from_args() {
        std::process::exit(code);
    }
    if let Some(code) = install::from_args() {
        std::process::exit(code);
    }
    let startup = std::env::args().any(|a| a == STARTUP_ARG);
    // 二重に起動したときは、動いているコアの窓を開いて終える。ログインと同時の起動では開かない
    if server::forward_to_running(!startup) {
        return;
    }
    let paths = paths::Places::new();
    logger::init(&paths.logs);
    log::info!("コアを起動する（{VERSION}）");
    let hub = hub::Hub::new();
    let core = Core::new(paths.core(), hub::PipeHost(hub.clone()));
    logger::settle();
    // 口の許可は秘匿ライブラリかを見て決めるので、つなぐのを受ける前に一覧を読む
    if let Err(e) = patchouli_core::library::api::known(&core) {
        log::warn!("覚えているライブラリを読めない: {e}");
    }
    if let Err(e) = server::start(&core, &hub) {
        log::error!("パイプを作れない: {e}");
        return;
    }
    secret_http::start(&core, &hub);
    watch_settings::start(&core);
    startup::sync();
    window::ensure_running(false);
    {
        let core = core.clone();
        std::thread::spawn(move || {
            if startup {
                std::thread::sleep(STARTUP_DELAY);
            }
            patchouli_core::library::api::reopen_remembered(&core);
            setup::refresh(&core);
        });
    }
    let mode = hub.wait_quit();
    log::info!("コアを終える");
    hub.broadcast(
        patchouli_proto::event::STOPPING,
        None,
        serde_json::Value::Null,
    );
    let limit = match mode {
        hub::Quit::Wait => Duration::MAX,
        hub::Quit::Stop => QUIT_WAIT,
    };
    core.shutdown(limit);
    logger::flush();
}
