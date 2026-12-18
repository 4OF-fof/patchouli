//! アプリ：つないだ口の一覧、許した権限、触れてよいライブラリ、秘匿ライブラリを見せるか、切る、忘れる、行った操作の記録。

use gpui::{AnyElement, Context, Div, Entity, FontWeight, SharedString, div, prelude::*, px};
use patchouli_proto::permission_label;
use serde_json::{Value, json};

use crate::core::{Busy, Core, Section};
use crate::i18n::{t, tf, try_t};
use crate::model::{self, Conn, Library};
use crate::theme::{self, Colors};
use crate::ui::{self, Mark, badge, button, checkbox, switch};

use super::main::MainView;

const SECTION: Section = Section::Clients;

#[derive(Default)]
pub struct State {
    selected: Option<String>,
    /// 許可を削除するか確かめているアプリの鍵。
    confirm: Option<String>,
}

impl State {
    pub fn select(&mut self, key: String, core: &Entity<Core>, cx: &mut Context<MainView>) {
        core.update(cx, |c, cx| c.load_audit(&key, cx));
        self.selected = Some(key);
        self.confirm = None;
    }

    pub fn keep(&self, core: &Entity<Core>, cx: &mut Context<MainView>) {
        if let Some(key) = &self.selected {
            core.update(cx, |c, cx| c.keep_audit(key, cx));
        }
    }
}

fn permission_text(p: &str) -> SharedString {
    try_t(&format!("permission.{p}"))
        .unwrap_or_else(|| SharedString::from(permission_label(p).to_owned()))
}

/// 権限の並び。接続の許可の窓でも使う。
pub fn permission_list(permissions: &[String], c: &Colors) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(theme::SPACE_4)
        .children(permissions.iter().map(|p| {
            div()
                .flex()
                .items_center()
                .gap(theme::SPACE_8)
                .min_h(px(22.))
                .text_size(theme::FS_CONTROL)
                .child(div().flex_none().size(px(4.)).rounded_full().bg(c.ink_3))
                .child(permission_text(p))
        }))
}

fn kind_label(kind: &str) -> SharedString {
    try_t(&format!("clients.kind.{kind}")).unwrap_or_else(|| SharedString::from(kind.to_owned()))
}

fn name(conn: &Conn) -> String {
    if conn.name.is_empty() {
        conn.key.clone()
    } else {
        conn.name.clone()
    }
}

fn cut(this: &mut MainView, key: &str, cx: &mut Context<MainView>) {
    this.core
        .update(cx, |core, cx| {
            core.act(
                SECTION,
                format!("client:{key}:cut"),
                "core.client.cut",
                json!({ "key": key }),
                cx,
            )
        })
        .detach();
}

fn forget(this: &mut MainView, key: &str, cx: &mut Context<MainView>) {
    this.confirmed(
        SECTION,
        format!("client:{key}:forget"),
        "core.client.forget",
        json!({ "key": key }),
        |v| &mut v.clients.confirm,
        cx,
    );
}

fn set(this: &mut MainView, key: &str, patch: Value, cx: &mut Context<MainView>) {
    let mut params = json!({ "key": key });
    if let (Value::Object(p), Value::Object(extra)) = (&mut params, patch) {
        p.extend(extra);
    }
    let busy = format!("client:{key}:set");
    this.core
        .update(cx, |core, cx| {
            core.act(SECTION, busy, "core.client.set", params, cx)
        })
        .detach();
}

fn list_row(conn: &Conn, selected: bool, c: &'static Colors, cx: &Context<MainView>) -> AnyElement {
    let key = conn.key.clone();
    let hover = c.hover;
    div()
        .id(SharedString::from(format!("client-{}", conn.key)))
        .flex()
        .flex_col()
        .gap(theme::SPACE_2)
        .px(theme::SPACE_12)
        .py(theme::SPACE_8)
        .rounded(theme::RADIUS_MD)
        .when(selected, |d| d.bg(c.accent_soft))
        .when(!selected, |d| {
            d.cursor_pointer()
                .hover(move |s| s.bg(hover))
                .on_click(cx.listener(move |this, _, _, cx| {
                    let core = this.core.clone();
                    this.clients.select(key.clone(), &core, cx);
                    cx.notify();
                }))
        })
        .child(
            div()
                .flex()
                .items_center()
                .gap(theme::SPACE_6)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(theme::FS_CONTROL)
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(if selected { c.accent_ink } else { c.ink })
                        .child(name(conn)),
                )
                .when(!conn.allowed, |d| {
                    d.child(badge(t("clients.denied_badge"), Mark::Danger, c))
                }),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(theme::SPACE_6)
                .text_size(theme::FS_META)
                .text_color(c.muted)
                .child(kind_label(&conn.kind))
                .when_some(conn.browser.clone().filter(|b| !b.is_empty()), |d, b| {
                    d.child("·").child(b)
                })
                .child("·")
                .child(if conn.connected {
                    div().text_color(c.ok).child(t("clients.connected"))
                } else {
                    div().child(t("clients.disconnected"))
                }),
        )
        .into_any_element()
}

fn library_rows(
    conn: &Conn,
    libraries: &[Library],
    busy: Busy,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let all = conn.all_libraries();
    let ids: Vec<String> = libraries
        .iter()
        .filter(|l| !l.secret || conn.shows_secret(&l.id))
        .map(|l| l.id.clone())
        .collect();
    let key = conn.key.clone();
    let current = model::ids(&conn.libraries);
    let secret_ids = model::ids(&conn.secret);
    div()
        .flex()
        .flex_col()
        .gap(theme::SPACE_4)
        .child(
            checkbox(
                SharedString::from(format!("client-all-{key}")),
                all,
                t("clients.all_libraries"),
            )
            .busy(busy)
            .on_toggle(cx.listener({
                let key = key.clone();
                let ids = ids.clone();
                move |this, on: &bool, _, cx| {
                    let libraries = if *on { json!("*") } else { json!(ids) };
                    set(this, &key, json!({ "libraries": libraries }), cx);
                }
            })),
        )
        .children(libraries.iter().map(|lib| {
            let has = conn.has_library(&lib.id);
            let shows = conn.shows_secret(&lib.id);
            let lib_id = lib.id.clone();
            let toggle_key = key.clone();
            let current = current.clone();
            let secret_key = key.clone();
            let secret_ids = secret_ids.clone();
            let secret_lib = lib.id.clone();
            div()
                .flex()
                .items_center()
                .gap(theme::SPACE_16)
                .pl(theme::SPACE_24)
                .child(
                    checkbox(
                        SharedString::from(format!("client-lib-{key}-{}", lib.id)),
                        has,
                        lib.name.clone(),
                    )
                    .disabled(all)
                    .busy(busy)
                    .on_toggle(cx.listener(move |this, on: &bool, _, cx| {
                        let mut list = current.clone();
                        list.retain(|x| x != &lib_id);
                        if *on {
                            list.push(lib_id.clone());
                        }
                        set(this, &toggle_key, json!({ "libraries": list }), cx);
                    })),
                )
                .when(lib.secret, |d| {
                    d.child(badge(t("library.secret_badge"), Mark::Warn, c))
                        .child(
                            checkbox(
                                SharedString::from(format!("client-secret-{key}-{}", lib.id)),
                                shows,
                                t("clients.secret"),
                            )
                            .disabled(!has)
                            .busy(busy)
                            .on_toggle(cx.listener(
                                move |this, on: &bool, _, cx| {
                                    let mut list = secret_ids.clone();
                                    list.retain(|x| x != &secret_lib);
                                    if *on {
                                        list.push(secret_lib.clone());
                                    }
                                    set(this, &secret_key, json!({ "secret": list }), cx);
                                },
                            )),
                        )
                })
        }))
        .into_any_element()
}

fn detail(
    conn: &Conn,
    core: &Core,
    confirming: bool,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let key = conn.key.clone();
    let busy = core.busy(&format!("client:{key}:set"));
    let libraries = core.libraries.data.clone().unwrap_or_default();
    let (cut_key, ask_key) = (key.clone(), key.clone());
    let audit: AnyElement = match core.audit.get(&key) {
        Some(load) => match &load.data {
            Some(list) if list.is_empty() => {
                ui::empty(t("clients.audit_empty"), c).into_any_element()
            }
            Some(list) => div()
                .flex()
                .flex_col()
                .border_t_1()
                .border_color(c.line)
                .children(list.iter().map(|a| {
                    let library = a.library.as_deref().map(|id| {
                        core.library_name(id)
                            .unwrap_or_else(|| SharedString::from(id.to_owned()))
                    });
                    ui::row(c)
                        .text_size(theme::FS_META)
                        .child(
                            div()
                                .w(px(130.))
                                .flex_none()
                                .text_color(c.muted)
                                .child(model::time(&a.at).unwrap_or_default()),
                        )
                        .child(div().flex_1().min_w_0().truncate().child(a.method.clone()))
                        .when_some(library, |d, l| {
                            d.child(div().text_color(c.ink_2).truncate().child(l))
                        })
                        .when(!a.ids.is_empty(), |d| {
                            d.child(div().flex_none().text_color(c.muted).child(tf(
                                "clients.audit_items",
                                &[("count", &a.ids.len().to_string())],
                            )))
                        })
                        .into_any_element()
                }))
                .into_any_element(),
            None if load.slow => ui::empty(t("common.loading"), c).into_any_element(),
            None => load
                .error
                .clone()
                .map(|e| ui::error_banner(e, c).into_any_element())
                .unwrap_or_else(|| div().into_any_element()),
        },
        None => div().into_any_element(),
    };
    let allowed = conn.allowed;
    let allow_key = key.clone();
    div()
        .flex()
        .flex_col()
        .child(
            div()
                .flex()
                .items_center()
                .gap(theme::SPACE_8)
                .pb(theme::SPACE_8)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(theme::FS_TITLE)
                        .font_weight(FontWeight::BOLD)
                        .child(name(conn)),
                )
                .when(conn.connected, |d| {
                    d.child(
                        button(
                            SharedString::from(format!("client-cut-{key}")),
                            t("clients.cut"),
                        )
                        .small()
                        .busy(core.busy(&format!("client:{key}:cut")))
                        .on_click(cx.listener(move |this, _, _, cx| cut(this, &cut_key, cx))),
                    )
                })
                .child(
                    button(
                        SharedString::from(format!("client-forget-{key}")),
                        t("clients.forget"),
                    )
                    .small()
                    .danger()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.clients.confirm = Some(ask_key.clone());
                        cx.notify();
                    })),
                ),
        )
        .when(confirming, |d| {
            let key = key.clone();
            d.child(ui::confirm(
                &conn.key,
                tf("clients.forget_confirm", &[("name", &name(conn))]),
                t("clients.forget"),
                core.busy(&format!("client:{key}:forget")),
                cx.listener(|this, _, _, cx| {
                    this.clients.confirm = None;
                    cx.notify();
                }),
                cx.listener(move |this, _, _, cx| forget(this, &key, cx)),
                c,
            ))
        })
        .when_some(model::time(&conn.last), |d, at| {
            d.child(ui::note(tf("clients.last", &[("at", &at)]), c))
        })
        .child(ui::field(
            t("clients.allowed"),
            Some(t("clients.allowed_desc")),
            switch(SharedString::from(format!("client-allowed-{key}")), allowed)
                .busy(busy)
                .on_toggle(cx.listener(move |this, on: &bool, _, cx| {
                    set(this, &allow_key, json!({ "allowed": *on }), cx);
                })),
            c,
        ))
        .child(ui::heading(t("clients.permissions"), c))
        .child(if conn.permissions.is_empty() {
            ui::note(t("clients.permissions_empty"), c)
        } else {
            permission_list(&conn.permissions, c)
        })
        .child(ui::heading(t("clients.libraries"), c))
        .child(library_rows(conn, &libraries, busy, c, cx))
        .child(ui::heading(t("clients.audit"), c))
        .child(audit)
        .into_any_element()
}

pub fn render(
    this: &mut MainView,
    core: &Core,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let error = core
        .errors
        .get(&SECTION)
        .cloned()
        .or(core.clients.error.clone());
    let banner = error.map(|e| div().mt(theme::SPACE_12).child(ui::error_banner(e, c)));
    let Some(list) = &core.clients.data else {
        return div()
            .flex()
            .flex_col()
            .children(banner)
            .when(core.clients.slow, |d| {
                d.child(ui::empty(t("common.loading"), c))
            })
            .into_any_element();
    };
    if list.is_empty() {
        return div()
            .flex()
            .flex_col()
            .children(banner)
            .child(ui::empty(t("clients.empty"), c))
            .into_any_element();
    }
    let selected = this
        .clients
        .selected
        .as_deref()
        .and_then(|k| list.iter().find(|x| x.key == k));
    let pane = |id: SharedString| {
        div()
            .id(id)
            .min_h_0()
            .overflow_y_scroll()
            .pt(theme::SPACE_16)
            .pb(theme::SPACE_32)
    };
    div()
        .flex()
        .flex_col()
        .size_full()
        .children(banner.map(|b| b.flex_none()))
        .child(
            div()
                .flex()
                .flex_1()
                .min_h_0()
                .gap(theme::SPACE_16)
                .child(
                    pane("client-list".into()).flex_none().w(px(240.)).child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(theme::SPACE_2)
                            .children(list.iter().map(|conn| {
                                let on = selected.is_some_and(|s| s.key == conn.key);
                                list_row(conn, on, c, cx)
                            })),
                    ),
                )
                .child(div().flex_none().w(px(1.)).mt(theme::SPACE_16).bg(c.line))
                .child(match selected {
                    Some(conn) => {
                        let confirming = this.clients.confirm.as_deref() == Some(&conn.key);
                        pane(format!("client-detail-{}", conn.key).into())
                            .flex_1()
                            .min_w_0()
                            .child(detail(conn, core, confirming, c, cx))
                            .into_any_element()
                    }
                    None => div()
                        .flex_1()
                        .pt(theme::SPACE_16)
                        .child(ui::empty(t("clients.select"), c))
                        .into_any_element(),
                }),
        )
        .into_any_element()
}
