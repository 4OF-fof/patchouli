//! トレイのアイコン。左クリックで窓を出し、メニューは「開く」と「終了」。
//! アイコンの知らせは GPUI のメッセージループの中で届くので、GPUI の状態には触れず受け口に送るだけにする。

use gpui::SharedString;
use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};

use crate::i18n::t;
use crate::shell::{Msg, Sender};

pub struct Tray {
    icon: TrayIcon,
}

#[cfg(windows)]
fn icon() -> Option<Icon> {
    Icon::from_resource(1, None).ok()
}

#[cfg(not(windows))]
fn icon() -> Option<Icon> {
    let img = image::load_from_memory(include_bytes!("../../icons/32x32.png"))
        .ok()?
        .into_rgba8();
    let (w, h) = img.dimensions();
    Icon::from_rgba(img.into_raw(), w, h).ok()
}

impl Tray {
    pub fn create(tx: Sender) -> Option<Tray> {
        let open = MenuItem::new(t("tray.open"), true, None);
        let quit = MenuItem::new(t("tray.quit"), true, None);
        let menu = Menu::new();
        menu.append_items(&[&open, &PredefinedMenuItem::separator(), &quit])
            .ok()?;
        let (open_id, quit_id) = (open.id().clone(), quit.id().clone());
        let menu_tx = tx.clone();
        MenuEvent::set_event_handler(Some(std::sync::Arc::new(move |e: MenuEvent| {
            let msg = if e.id == open_id {
                Msg::Show {
                    section: None,
                    target: None,
                }
            } else if e.id == quit_id {
                Msg::Quit
            } else {
                return;
            };
            let _ = menu_tx.unbounded_send(msg);
        })));
        TrayIconEvent::set_event_handler(Some(move |e: TrayIconEvent| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                let _ = tx.unbounded_send(Msg::Show {
                    section: None,
                    target: None,
                });
            }
        }));
        let mut builder = TrayIconBuilder::new()
            .with_menu(Box::new(menu))
            .with_menu_on_left_click(false)
            .with_tooltip(t("tray.tooltip"));
        if let Some(icon) = icon() {
            builder = builder.with_icon(icon);
        }
        let icon = builder.build().ok()?;
        Some(Tray { icon })
    }

    /// コアにつながっていないときは、その状態をツールチップに添える。
    pub fn set_state(&self, state: Option<SharedString>) {
        let tip = match state {
            Some(s) => format!("{}（{s}）", t("tray.tooltip")),
            None => t("tray.tooltip").to_string(),
        };
        let _ = self.icon.set_tooltip(Some(tip));
    }
}
