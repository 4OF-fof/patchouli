//! プロセスの動き：知らせの受け口・本体の窓の出し入れ・確かめの窓・Popup の窓・描画の資源の持ち方。

use futures::channel::mpsc::UnboundedSender;
use gpui::{
    App, AppContext as _, Bounds, Entity, Global, GraphicalEnvironment, SharedString,
    TitlebarOptions, Window, WindowBackgroundAppearance, WindowBounds, WindowHandle, WindowId,
    WindowKind, WindowOptions, WindowingRequest, point, px, size,
};
use patchouli_proto::client::Client;
use patchouli_proto::{Event, IDENT, event};
use serde_json::Value;

use crate::core::{Core, Section};
use crate::i18n::t;
use crate::model::{Ask, Notice};
use crate::view::ask::AskView;
use crate::view::main::MainView;
use crate::view::popup::{self, PopupView};
use crate::{os, tray};

pub enum Msg {
    /// 本体の窓を出す。二重に起動されたとき・トレイ・コアの `window.open`。
    Show {
        section: Option<Section>,
        target: Option<String>,
    },
    Quit,
    Connected {
        generation: u64,
        client: Client,
        hello: Value,
    },
    Failed {
        generation: u64,
        error: SharedString,
    },
    Event {
        generation: u64,
        event: Event,
    },
    Lost {
        generation: u64,
    },
    /// 確かめの列が変わった。
    Asks,
    /// Popup の列が変わった。
    Popups,
}

pub type Sender = UnboundedSender<Msg>;

/// 本体の窓を閉じたときの扱い。隠すと次に出すのが速いが、描画の資源（GPU のデバイスと垂直同期を待つスレッド）を持ち続ける。
/// 手放すと資源を返して描画なしに戻るが、次に出すときに作り直す。
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Close {
    Hide,
    Release,
}

const CLOSE: Close = Close::Hide;

/// 測るために、開発版では `PATCHOULI_WINDOW_CLOSE=release` で手放す動きに切り替えられる。
fn close_mode() -> Close {
    if !cfg!(debug_assertions) {
        return CLOSE;
    }
    match std::env::var("PATCHOULI_WINDOW_CLOSE").as_deref() {
        Ok("release") => Close::Release,
        Ok("hide") => Close::Hide,
        _ => CLOSE,
    }
}

pub struct Shell {
    pub core: Entity<Core>,
    main: Option<WindowHandle<MainView>>,
    main_opening: bool,
    main_shown: bool,
    ask: Option<WindowHandle<AskView>>,
    ask_opening: bool,
    popups: Option<WindowHandle<PopupView>>,
    popups_opening: bool,
    tray: Option<tray::Tray>,
}

impl Global for Shell {}

pub fn init(tx: Sender, background: bool, cx: &mut App) {
    let core = cx.new(|_| Core::new(tx.clone()));
    let tray = tray::Tray::create(tx.clone());
    cx.set_global(Shell {
        core: core.clone(),
        main: None,
        main_opening: false,
        main_shown: false,
        ask: None,
        ask_opening: false,
        popups: None,
        popups_opening: false,
        tray,
    });
    cx.on_window_closed(|cx, id| closed(id, cx)).detach();
    core.update(cx, |c, cx| c.connect(cx));
    if !background {
        show(None, None, cx);
    }
}

pub fn handle(msg: Msg, cx: &mut App) {
    let core = cx.global::<Shell>().core.clone();
    match msg {
        Msg::Show { section, target } => show(section, target, cx),
        Msg::Quit => core.update(cx, |c, cx| c.quit("ask", cx)),
        Msg::Connected {
            generation,
            client,
            hello,
        } => {
            core.update(cx, |c, cx| c.connected(generation, client, hello, cx));
            set_tooltip(None, cx);
        }
        Msg::Failed { generation, error } => {
            core.update(cx, |c, cx| c.failed(generation, error, cx));
            set_tooltip(Some(t("link.failed")), cx);
        }
        Msg::Lost { generation } => {
            if core.update(cx, |c, cx| c.lost(generation, cx)) {
                cx.quit();
                return;
            }
            if core.read(cx).generation() == generation {
                set_tooltip(Some(t("link.lost")), cx);
                sync_asks(cx);
            }
        }
        Msg::Event { generation, event } => {
            if core.read(cx).generation() != generation {
                return;
            }
            on_event(event, cx);
        }
        Msg::Asks => sync_asks(cx),
        Msg::Popups => sync_popups(cx),
    }
}

fn on_event(e: Event, cx: &mut App) {
    let core = cx.global::<Shell>().core.clone();
    match e.event.as_str() {
        event::WINDOW_OPEN => {
            let section = e
                .data
                .get("section")
                .and_then(Value::as_str)
                .and_then(Section::parse);
            let target = e
                .data
                .get("target")
                .and_then(Value::as_str)
                .map(str::to_owned);
            show(section, target, cx);
        }
        event::ASK => {
            if let Ok(ask) = serde_json::from_value::<Ask>(e.data) {
                core.update(cx, |c, cx| {
                    c.add_ask(ask);
                    cx.notify();
                });
                sync_asks(cx);
            }
        }
        event::POPUP => {
            if let Ok(n) = serde_json::from_value::<Notice>(e.data.clone()) {
                let target = e
                    .data
                    .get("target")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                if core.update(cx, |c, cx| c.add_popup(n, target, cx)) {
                    sync_popups(cx);
                }
            }
        }
        event::ASK_CLOSED => {
            core.update(cx, |c, cx| c.on_event(&e, cx));
            sync_asks(cx);
        }
        event::STOPPING => {}
        _ => core.update(cx, |c, cx| c.on_event(&e, cx)),
    }
}

fn set_tooltip(state: Option<SharedString>, cx: &mut App) {
    if let Some(tray) = &cx.global::<Shell>().tray {
        tray.set_state(state);
    }
}

/// 描画の資源を持っていなければ用意する。
fn windowed(cx: &mut App) -> gpui::Task<()> {
    if cx.graphical_environment().is_some() {
        return gpui::Task::ready(());
    }
    let task = cx.request_windowing(WindowingRequest::Windowed(GraphicalEnvironment::detect()));
    cx.spawn(async move |_| {
        let _ = task.await;
    })
}

/// 窓が 1 つもなくなったら、描画の資源を手放す。
fn settle(cx: &mut App) {
    let shell = cx.global::<Shell>();
    if shell.main_opening || shell.ask_opening || shell.popups_opening {
        return;
    }
    if cx.windows().is_empty() && cx.graphical_environment().is_some() {
        cx.request_windowing(WindowingRequest::Headless).detach();
    }
}

fn closed(id: WindowId, cx: &mut App) {
    let shell = cx.global_mut::<Shell>();
    if shell.main.is_some_and(|h| h.window_id() == id) {
        shell.main = None;
        shell.main_shown = false;
        let core = shell.core.clone();
        core.update(cx, |c, cx| c.set_visible(false, cx));
    }
    let shell = cx.global_mut::<Shell>();
    if shell.ask.is_some_and(|h| h.window_id() == id) {
        shell.ask = None;
    }
    if shell.popups.is_some_and(|h| h.window_id() == id) {
        shell.popups = None;
    }
    cx.defer(settle);
}

/// 本体の窓を出し、所を開く。
pub fn show(section: Option<Section>, target: Option<String>, cx: &mut App) {
    let core = cx.global::<Shell>().core.clone();
    if let Some(section) = section {
        core.update(cx, |c, cx| c.select(section, cx));
    }
    let shell = cx.global::<Shell>();
    if let Some(handle) = shell.main {
        let _ = handle.update(cx, |view, window, cx| {
            view.focus_target(target.clone(), window, cx);
            os::show(window);
            window.activate_window();
        });
        cx.global_mut::<Shell>().main_shown = true;
        core.update(cx, |c, cx| c.set_visible(true, cx));
        return;
    }
    if shell.main_opening {
        return;
    }
    cx.global_mut::<Shell>().main_opening = true;
    let ready = windowed(cx);
    cx.spawn(async move |cx| {
        ready.await;
        cx.update(|cx| open_main(core, target, cx));
    })
    .detach();
}

fn open_main(core: Entity<Core>, target: Option<String>, cx: &mut App) {
    let bounds = Bounds::centered(None, size(px(960.), px(640.)), cx);
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(bounds)),
        titlebar: Some(TitlebarOptions {
            title: Some(t("app.title")),
            appears_transparent: false,
            traffic_light_position: None,
        }),
        window_min_size: Some(size(px(720.), px(480.))),
        app_id: Some(IDENT.to_owned()),
        ..WindowOptions::default()
    };
    let view_core = core.clone();
    let task = cx.open_window(options, move |window, cx| {
        window.on_window_should_close(cx, should_close_main);
        cx.new(|cx| MainView::new(view_core, window, cx))
    });
    cx.spawn(async move |cx| {
        let handle = task.await;
        cx.update(|cx| {
            let shell = cx.global_mut::<Shell>();
            shell.main_opening = false;
            match handle {
                Ok(handle) => {
                    shell.main = Some(handle);
                    shell.main_shown = true;
                    let _ = handle.update(cx, |view, window, cx| {
                        view.focus_target(target, window, cx);
                        window.activate_window();
                    });
                    core.update(cx, |c, cx| c.set_visible(true, cx));
                }
                Err(_) => settle(cx),
            }
        });
    })
    .detach();
}

fn should_close_main(window: &mut Window, cx: &mut App) -> bool {
    let core = cx.global::<Shell>().core.clone();
    core.update(cx, |c, cx| c.set_visible(false, cx));
    cx.global_mut::<Shell>().main_shown = false;
    match close_mode() {
        Close::Hide => {
            os::hide(window);
            false
        }
        Close::Release => true,
    }
}

/// 確かめの窓を、確かめの列に合わせて出す・閉じる。
fn sync_asks(cx: &mut App) {
    let shell = cx.global::<Shell>();
    let core = shell.core.clone();
    let head = core.read(cx).asks.first().cloned();
    match (head, shell.ask) {
        (None, Some(handle)) => {
            let _ = handle.update(cx, |_, window, _| window.remove_window());
        }
        (Some(ask), Some(handle)) => {
            let _ = handle.update(cx, |view, window, cx| {
                view.set_ask(ask, window, cx);
                window.activate_window();
            });
        }
        (Some(ask), None) => {
            if shell.ask_opening {
                return;
            }
            cx.global_mut::<Shell>().ask_opening = true;
            let ready = windowed(cx);
            cx.spawn(async move |cx| {
                ready.await;
                cx.update(|cx| open_ask(core, ask, cx));
            })
            .detach();
        }
        (None, None) => {}
    }
}

fn open_ask(core: Entity<Core>, ask: Ask, cx: &mut App) {
    let bounds = Bounds::centered(None, crate::view::ask::size_for(&ask), cx);
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(bounds)),
        titlebar: None,
        kind: WindowKind::PopUp,
        is_movable: false,
        is_resizable: false,
        is_minimizable: false,
        app_id: Some(IDENT.to_owned()),
        ..WindowOptions::default()
    };
    let task = cx.open_window(options, move |window, cx| {
        window.on_window_should_close(cx, |_, _| false);
        cx.new(|cx| AskView::new(core, ask, window, cx))
    });
    cx.spawn(async move |cx| {
        let handle = task.await;
        cx.update(|cx| {
            let shell = cx.global_mut::<Shell>();
            shell.ask_opening = false;
            match handle {
                Ok(handle) => {
                    shell.ask = Some(handle);
                    let _ = handle.update(cx, |_, window, _| window.activate_window());
                    sync_asks(cx);
                }
                Err(_) => settle(cx),
            }
        });
    })
    .detach();
}

/// Popup の窓を、Popup の列に合わせて出す・大きさを変える・閉じる。
pub fn sync_popups(cx: &mut App) {
    let shell = cx.global::<Shell>();
    let core = shell.core.clone();
    let count = core.read(cx).popups.len();
    match (count, shell.popups) {
        (0, Some(handle)) => {
            let _ = handle.update(cx, |_, window, _| window.remove_window());
        }
        (n, Some(handle)) => {
            let _ = handle.update(cx, |_, window, _| window.resize(popup::size_for(n)));
        }
        (0, None) => {}
        (n, None) => {
            if shell.popups_opening {
                return;
            }
            cx.global_mut::<Shell>().popups_opening = true;
            let ready = windowed(cx);
            cx.spawn(async move |cx| {
                ready.await;
                cx.update(|cx| open_popups(core, n, cx));
            })
            .detach();
        }
    }
}

fn open_popups(core: Entity<Core>, n: usize, cx: &mut App) {
    let area = cx
        .primary_display()
        .map(|d| d.visible_bounds())
        .unwrap_or_else(|| Bounds::new(point(px(0.), px(0.)), size(px(1280.), px(720.))));
    let size = popup::size_for(n);
    let origin = point(
        area.origin.x + area.size.width - size.width - popup::MARGIN,
        area.origin.y + popup::MARGIN,
    );
    let options = WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::new(origin, size))),
        titlebar: None,
        kind: WindowKind::PopUp,
        focus: false,
        is_movable: false,
        is_resizable: false,
        is_minimizable: false,
        window_background: WindowBackgroundAppearance::Transparent,
        app_id: Some(IDENT.to_owned()),
        ..WindowOptions::default()
    };
    let task = cx.open_window(options, move |window, cx| {
        cx.new(|cx| PopupView::new(core, window, cx))
    });
    cx.spawn(async move |cx| {
        let handle = task.await;
        cx.update(|cx| {
            let shell = cx.global_mut::<Shell>();
            shell.popups_opening = false;
            match handle {
                Ok(handle) => {
                    shell.popups = Some(handle);
                    sync_popups(cx);
                }
                Err(_) => settle(cx),
            }
        });
    })
    .detach();
}
