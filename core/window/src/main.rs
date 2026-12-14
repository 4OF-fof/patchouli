//! Patchouli のトレイとコアの窓。コア（patchouli-core）を起こして `client: "window"` でつなぎ、
//! ライブラリ・処理・接続・プラグイン・AI・設定の窓と、接続の許可の確かめ、知らせの Popup を出す。
//! `--background` で起動したときは窓を出さずトレイだけにする。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod core;
mod i18n;
mod input;
mod model;
mod os;
mod shell;
mod single;
mod theme;
mod tray;
mod ui;
mod view;

use futures::StreamExt as _;
use gpui::{QuitMode, WindowingRequest};

fn application() -> gpui::Application {
    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
    {
        gpui_platform::linux(gpui::WindowingModes::all())
    }
    #[cfg(not(any(target_os = "linux", target_os = "freebsd")))]
    {
        gpui_platform::application()
    }
}

fn main() {
    let background = std::env::args().skip(1).any(|a| a == "--background");
    let listener = match single::claim(!background) {
        single::Claim::Running => return,
        single::Claim::First(l) => l,
    };
    let (tx, mut rx) = futures::channel::mpsc::unbounded();
    if let Some(l) = listener {
        single::serve(l, tx.clone());
    }
    // 窓を出すまで GPU の資源を持たないよう、描画なしで始める。
    application()
        .with_windowing(WindowingRequest::Headless)
        .with_quit_mode(QuitMode::Explicit)
        .run(move |cx| {
            input::bind_keys(cx);
            shell::init(tx, background, cx);
            cx.spawn(async move |cx| {
                while let Some(msg) = rx.next().await {
                    cx.update(|cx| shell::handle(msg, cx));
                }
            })
            .detach();
        });
}
