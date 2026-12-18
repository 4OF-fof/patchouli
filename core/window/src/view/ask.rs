//! 確かめの窓。答えるまで閉じない。`connect` は見せるライブラリを選んで許可か拒否、`permission` は権限の追加を許可か拒否、
//! `unlock` はパスワードを聞く。

use std::collections::HashSet;

use gpui::{
    AppContext as _, Context, Div, Entity, Focusable as _, FontWeight, Pixels, SharedString, Size,
    Subscription, Window, div, prelude::*, px, size,
};
use serde_json::json;

use crate::core::{Busy, Core};
use crate::i18n::{t, tf};
use crate::input::{InputEvent, TextInput};
use crate::model::Ask;
use crate::theme::{self, colors};
use crate::ui::{self, Mark, badge, button, checkbox};

use super::clients::permission_list;

const WIDTH: f32 = 460.;
const MAX_HEIGHT: f32 = 620.;

pub fn size_for(ask: &Ask) -> Size<Pixels> {
    let source = source(ask).len() as f32;
    let who = if source > 0. { 44. + source * 26. } else { 0. };
    let permissions = ask.permissions.len() as f32 * 26.;
    let height = match ask.kind.as_str() {
        "unlock" => 300.,
        "permission" => (160. + who + permissions).min(MAX_HEIGHT),
        _ => (260. + who + permissions + ask.libraries.len() as f32 * 28.).min(MAX_HEIGHT),
    };
    size(px(WIDTH), px(height))
}

/// 要求元の行（見出しと値）。拡張機能のほかはない。
fn source(ask: &Ask) -> Vec<(SharedString, String)> {
    [
        ("ask.browser", &ask.browser),
        ("ask.extension", &ask.extension),
    ]
    .into_iter()
    .filter_map(|(label, v)| {
        v.as_ref()
            .filter(|v| !v.is_empty())
            .map(|v| (t(label), v.clone()))
    })
    .collect()
}

/// 「要求元」の見出しと行。拡張機能のほかは出さない。
fn source_rows(ask: &Ask, first: bool, c: &'static theme::Colors) -> Option<Div> {
    let rows = source(ask);
    if rows.is_empty() {
        return None;
    }
    let pt = if first { px(0.) } else { theme::SPACE_12 };
    Some(
        div()
            .flex()
            .flex_col()
            .gap(theme::SPACE_4)
            .child(ui::heading(t("ask.source"), c).pt(pt))
            .children(rows.into_iter().map(|(label, value)| {
                div()
                    .flex()
                    .items_center()
                    .gap(theme::SPACE_12)
                    .min_h(px(22.))
                    .text_size(theme::FS_CONTROL)
                    .child(
                        div()
                            .flex_none()
                            .w(px(96.))
                            .text_color(c.muted)
                            .child(label),
                    )
                    .child(div().flex_1().min_w_0().truncate().child(value))
            })),
    )
}

/// 初めに選んでおくライブラリ。秘匿ライブラリは選ばずに出す。
fn preset(ask: &Ask) -> HashSet<String> {
    ask.libraries
        .iter()
        .filter(|l| !l.secret)
        .map(|l| l.id.clone())
        .collect()
}

pub struct AskView {
    core: Entity<Core>,
    ask: Ask,
    password: Entity<TextInput>,
    remember: bool,
    /// 許すライブラリの ID。
    libraries: HashSet<String>,
    error: Option<SharedString>,
    _subs: Vec<Subscription>,
}

impl AskView {
    pub fn new(core: Entity<Core>, ask: Ask, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let password = cx.new(|cx| TextInput::password(t("library.password"), cx));
        let subs = vec![
            cx.observe(&core, |_, _, cx| cx.notify()),
            cx.observe_window_appearance(window, |_, _, cx| cx.notify()),
            cx.subscribe_in(&password, window, |this, _, e: &InputEvent, _, cx| {
                if let InputEvent::Submit = e {
                    this.respond(true, cx);
                }
            }),
        ];
        let mut view = AskView {
            core,
            ask: ask.clone(),
            password,
            remember: false,
            libraries: preset(&ask),
            error: None,
            _subs: subs,
        };
        view.set_ask(ask, window, cx);
        view
    }

    pub fn set_ask(&mut self, ask: Ask, window: &mut Window, cx: &mut Context<Self>) {
        let same = self.ask.id == ask.id && self.ask.kind == ask.kind;
        if !same {
            self.remember = false;
            self.libraries = preset(&ask);
            self.error = None;
            self.password.update(cx, |i, cx| i.clear(cx));
        }
        window.resize(size_for(&ask));
        if ask.kind == "unlock" {
            window.focus(&self.password.read(cx).focus_handle(cx), cx);
        }
        self.ask = ask;
        cx.notify();
    }

    fn busy(&self, cx: &Context<Self>) -> Busy {
        self.core.read(cx).answering(&self.ask.id)
    }

    fn respond(&mut self, allow: bool, cx: &mut Context<Self>) {
        if self.busy(cx) != Busy::Idle {
            return;
        }
        let id = self.ask.id.clone();
        let params = match (self.ask.kind.as_str(), allow) {
            (_, false) => json!({ "id": id, "allow": false }),
            ("unlock", true) => {
                let password = self.password.read(cx).text().to_string();
                if password.is_empty() {
                    self.error = Some(t("error.password"));
                    cx.notify();
                    return;
                }
                json!({ "id": id, "allow": true, "password": password, "remember": self.remember })
            }
            _ => json!({ "id": id, "allow": true, "libraries": self.libraries }),
        };
        self.error = None;
        let task = self.core.update(cx, |core, cx| core.answer(params, cx));
        cx.spawn(async move |this, cx| {
            let r = task.await;
            this.update(cx, |this, cx| {
                if let Err(e) = r {
                    this.error = Some(e);
                    if this.ask.kind == "unlock" {
                        this.password.update(cx, |i, cx| i.clear(cx));
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn connect_body(&self, c: &'static theme::Colors, cx: &Context<Self>) -> gpui::AnyElement {
        div()
            .flex()
            .flex_col()
            .gap(theme::SPACE_4)
            .child(ui::note(t("ask.connect_body"), c))
            .children(source_rows(&self.ask, false, c))
            .when(!self.ask.permissions.is_empty(), |d| {
                d.child(ui::heading(t("ask.permissions"), c).pt(theme::SPACE_12))
                    .child(permission_list(&self.ask.permissions, c))
            })
            .when(!self.ask.libraries.is_empty(), |d| {
                d.child(ui::heading(t("ask.libraries"), c).pt(theme::SPACE_12))
                    .children(self.ask.libraries.iter().map(|lib| {
                        let id = lib.id.clone();
                        div()
                            .flex()
                            .items_center()
                            .gap(theme::SPACE_8)
                            .child(
                                checkbox(
                                    SharedString::from(format!("ask-library-{}", lib.id)),
                                    self.libraries.contains(&lib.id),
                                    lib.name.clone(),
                                )
                                .busy(self.busy(cx))
                                .on_toggle(cx.listener(
                                    move |this, on: &bool, _, cx| {
                                        if *on {
                                            this.libraries.insert(id.clone());
                                        } else {
                                            this.libraries.remove(&id);
                                        }
                                        cx.notify();
                                    },
                                )),
                            )
                            .when(lib.secret, |d| {
                                d.child(badge(t("library.secret_badge"), Mark::Warn, c))
                            })
                    }))
                    .child(ui::note(t("ask.libraries_note"), c).pt(theme::SPACE_4))
            })
            .into_any_element()
    }

    fn permission_body(&self, c: &'static theme::Colors) -> gpui::AnyElement {
        let source = source_rows(&self.ask, true, c);
        let first = source.is_none();
        div()
            .flex()
            .flex_col()
            .gap(theme::SPACE_4)
            .children(source)
            .child(ui::heading(t("ask.permissions"), c).pt(if first {
                px(0.)
            } else {
                theme::SPACE_12
            }))
            .child(permission_list(&self.ask.permissions, c))
            .into_any_element()
    }

    fn unlock_body(&self, c: &'static theme::Colors, cx: &Context<Self>) -> gpui::AnyElement {
        div()
            .flex()
            .flex_col()
            .gap(theme::SPACE_12)
            .when(!self.ask.by.is_empty(), |d| {
                d.child(ui::note(tf("ask.unlock_by", &[("by", &self.ask.by)]), c))
            })
            .child(self.password.clone())
            .child(
                checkbox("ask-remember", self.remember, t("library.remember"))
                    .busy(self.busy(cx))
                    .on_toggle(cx.listener(|this, on: &bool, _, cx| {
                        this.remember = *on;
                        cx.notify();
                    })),
            )
            .into_any_element()
    }
}

impl Render for AskView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let c = colors(window.appearance());
        let kind = self.ask.kind.as_str();
        let unlock = kind == "unlock";
        let known = matches!(kind, "unlock" | "connect" | "permission");
        let library = self
            .ask
            .library
            .as_ref()
            .map(|l| l.name.clone())
            .unwrap_or_default();
        let name = if self.ask.name.is_empty() {
            &self.ask.key
        } else {
            &self.ask.name
        };
        let title = match kind {
            "unlock" => tf("ask.unlock_title", &[("name", &library)]),
            "connect" => tf("ask.connect_title", &[("name", name)]),
            "permission" => tf("ask.permission_title", &[("name", name)]),
            _ => t("ask.unknown"),
        };
        let others = self.core.read(cx).asks.len().saturating_sub(1);
        let (yes, no) = if unlock {
            (t("ask.unlock"), t("ask.cancel"))
        } else {
            (t("ask.allow"), t("ask.deny"))
        };
        let body = match kind {
            "unlock" => self.unlock_body(c, cx),
            "connect" => self.connect_body(c, cx),
            "permission" => self.permission_body(c),
            _ => div().into_any_element(),
        };
        div()
            .flex()
            .flex_col()
            .size_full()
            .bg(c.raised)
            .border_1()
            .border_color(c.line_strong)
            .text_color(c.ink)
            .text_size(theme::FS_BODY)
            .child(
                div()
                    .flex_none()
                    .px(theme::SPACE_24)
                    .pt(theme::SPACE_24)
                    .pb(theme::SPACE_12)
                    .text_size(theme::FS_TITLE)
                    .font_weight(FontWeight::BOLD)
                    .child(title),
            )
            .child(
                div()
                    .id("ask-body")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .px(theme::SPACE_24)
                    .child(body),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_none()
                    .gap(theme::SPACE_12)
                    .px(theme::SPACE_24)
                    .pt(theme::SPACE_12)
                    .pb(theme::SPACE_24)
                    .when_some(self.error.clone(), |d, e| d.child(ui::error_banner(e, c)))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(theme::SPACE_8)
                            .child(div().flex_1().when(others > 0, |d| {
                                d.child(ui::note(
                                    tf("ask.more", &[("count", &others.to_string())]),
                                    c,
                                ))
                            }))
                            .child(
                                button("ask-no", no).busy(self.busy(cx)).on_click(
                                    cx.listener(|this, _, _, cx| this.respond(false, cx)),
                                ),
                            )
                            .when(known, |d| {
                                d.child(
                                    button("ask-yes", yes)
                                        .primary()
                                        .busy(self.busy(cx))
                                        .on_click(
                                            cx.listener(|this, _, _, cx| this.respond(true, cx)),
                                        ),
                                )
                            }),
                    ),
            )
    }
}
