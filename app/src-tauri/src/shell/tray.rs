//! タスクトレイのアイコン。ウィンドウを閉じても、裏で動き続けられるようにする。
//! トレイに残っているあいだは WebView を持たず、ウィンドウを出すときに作る。

use std::sync::Mutex;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager};

use crate::host::Held;
use crate::shell::web::{self, MAIN};
use patchouli_core::{Core, settings};

/// 画面が書きかけのものを保存し終えるのと、フックが終わるのを待つ長さ。過ぎたら、待たずに終える。
pub const QUIT_WAIT: Duration = Duration::from_secs(5);

/// 本体のウィンドウを開かずに起動する引数。CLI がアプリを起動するときに付ける。
pub const BACKGROUND: &str = "--background";

pub fn background() -> bool {
    std::env::args().any(|a| a == BACKGROUND)
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "ウィンドウを表示", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "終了", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Patchouli")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "show" => show_main(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// 本体のウィンドウを作る。タブを別のウィンドウに出すときの window.open を受けるため、設定から自分で作る。
pub fn create_main(app: &AppHandle) -> Result<(), String> {
    static CREATING: Mutex<()> = Mutex::new(());
    let _held = CREATING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.set_focus();
        return Ok(());
    }
    let conf = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN)
        .ok_or("本体のウィンドウの設定がありません")?
        .clone();
    app.state::<Held>().hold();
    let handle = app.clone();
    let mut window = tauri::WebviewWindowBuilder::from_config(app, &conf)
        .map_err(|e| e.to_string())?
        .visible(true)
        .on_new_window(move |url, features| web::popout(&handle, url, features))
        // 読み込み直した画面が待ち受けるまでの知らせも溜める
        .on_page_load(|w, p| {
            if p.event() == PageLoadEvent::Started {
                w.state::<Held>().hold();
            }
        });
    if let Some(color) =
        settings::window_background(&app.state::<Core>()).and_then(|c| c.parse().ok())
    {
        window = window.background_color(color);
    }
    let w = window.build().map_err(|e| e.to_string())?;
    web::no_autofill(&w);
    let _ = w.set_focus();
    Ok(())
}

pub fn show_main(app: &AppHandle) {
    let Some(main) = app.get_webview_window(MAIN) else {
        // 窓は裏で作るので、作り終える前に呼んだ側が知らせても溜まるよう、ここから溜める
        app.state::<Held>().hold();
        // Windows では、イベントを処理しているスレッドで窓を作ると止まってしまう
        let app = app.clone();
        std::thread::spawn(move || {
            if let Err(e) = create_main(&app) {
                log::warn!("ウィンドウを作れない: {e}");
            }
        });
        return;
    };
    for (label, w) in app.webview_windows() {
        if web::ours(&label)
            && let Err(e) = w.show()
        {
            log::warn!("ウィンドウを出せない: {label}: {e}");
        }
    }
    let _ = main.unminimize();
    let _ = main.set_focus();
}

/// ウィンドウをすべて閉じたとき。トレイに残すなら、アプリを終えずに動き続ける。
pub fn keep_running(app: &AppHandle) -> bool {
    settings::app_settings(&app.state::<Core>()).is_ok_and(|s| s.close_to_tray)
}

/// 画面に保存を済ませてもらってから終える。画面がないか応えなければ、待たずに終える。
pub fn quit(app: &AppHandle) {
    if app.get_webview_window(MAIN).is_none() || app.emit_to(MAIN, "app-quit", ()).is_err() {
        app.exit(0);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_WAIT);
        app.exit(0);
    });
}

#[tauri::command]
pub(crate) async fn quit_app(app: AppHandle) {
    app.exit(0);
}
