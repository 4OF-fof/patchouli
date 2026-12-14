//! コアの処理：実行中の一覧と進み具合・中止・どのライブラリか、終わったものの履歴、失敗とやり直し。

use gpui::{AnyElement, Context, FontWeight, SharedString, div, prelude::*};
use serde_json::{Value, json};

use crate::core::{Core, Section};
use crate::i18n::{t, tf, try_t};
use crate::model::{self, Work};
use crate::theme::{self, Colors};
use crate::ui::{self, Mark, badge, button};

use super::main::MainView;

const SECTION: Section = Section::Work;

fn kind_label(kind: &str) -> SharedString {
    try_t(&format!("work.kind.{kind}")).unwrap_or_else(|| SharedString::from(kind.to_owned()))
}

fn id_key(id: &Value) -> String {
    model::plain(id)
}

fn title(w: &Work, core: &Core, c: &'static Colors) -> impl IntoElement {
    let library = w.library.as_deref().map(|id| {
        core.library_name(id)
            .unwrap_or_else(|| SharedString::from(id.to_owned()))
    });
    div()
        .flex()
        .items_center()
        .gap(theme::SPACE_8)
        .min_w_0()
        .child(
            div()
                .text_size(theme::FS_CONTROL)
                .font_weight(FontWeight::MEDIUM)
                .truncate()
                .child(kind_label(&w.kind)),
        )
        .when_some(library, |d, l| {
            d.child(
                div()
                    .text_size(theme::FS_META)
                    .text_color(c.muted)
                    .truncate()
                    .child(l),
            )
        })
}

fn running_row(w: &Work, core: &Core, c: &'static Colors, cx: &Context<MainView>) -> AnyElement {
    let key = id_key(&w.id);
    let busy = core.is_busy(&format!("work:{key}:cancel"));
    let fraction = (w.total > 0.0).then(|| (w.done / w.total) as f32);
    let id = w.id.clone();
    ui::row(c)
        .child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .gap(theme::SPACE_6)
                .child(title(w, core, c))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(theme::SPACE_12)
                        .child(div().flex_1().child(ui::progress(fraction, c)))
                        .when(w.total > 0.0, |d| {
                            d.child(
                                div()
                                    .flex_none()
                                    .text_size(theme::FS_META)
                                    .text_color(c.muted)
                                    .child(tf(
                                        "work.progress",
                                        &[
                                            ("done", &model::count(w.done)),
                                            ("total", &model::count(w.total)),
                                        ],
                                    )),
                            )
                        }),
                ),
        )
        .when(w.cancelable, |d| {
            d.child(
                button(ui::id("work-cancel", &key), t("work.cancel"))
                    .small()
                    .disabled(busy)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id.clone();
                        let key = format!("work:{}:cancel", id_key(&id));
                        this.core
                            .update(cx, |core, cx| {
                                core.act(SECTION, key, "core.work.cancel", json!({ "id": id }), cx)
                            })
                            .detach();
                    })),
            )
        })
        .into_any_element()
}

fn history_row(w: &Work, core: &Core, c: &'static Colors, cx: &Context<MainView>) -> AnyElement {
    let key = id_key(&w.id);
    let (label, mark) = match w.state.as_str() {
        "done" => (t("work.state_done"), Mark::Ok),
        "failed" => (t("work.state_failed"), Mark::Danger),
        "canceled" | "cancelled" => (t("work.state_canceled"), Mark::Neutral),
        other => (SharedString::from(other.to_owned()), Mark::Neutral),
    };
    let retry = w.state == "failed" && w.retry;
    let busy = core.is_busy(&format!("work:{key}:retry"));
    let id = w.id.clone();
    ui::row(c)
        .child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w_0()
                .gap(theme::SPACE_2)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(theme::SPACE_8)
                        .child(title(w, core, c))
                        .child(badge(label, mark, c)),
                )
                .when_some(w.error.clone().filter(|e| !e.is_empty()), |d, e| {
                    d.child(
                        div()
                            .text_size(theme::FS_META)
                            .text_color(c.danger)
                            .line_clamp(2)
                            .child(e),
                    )
                })
                .when_some(model::time(&w.at), |d, at| {
                    d.child(
                        div()
                            .text_size(theme::FS_META)
                            .text_color(c.muted)
                            .child(at),
                    )
                }),
        )
        .when(retry, |d| {
            d.child(
                button(ui::id("work-retry", &key), t("work.retry"))
                    .small()
                    .disabled(busy)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id.clone();
                        let key = format!("work:{}:retry", id_key(&id));
                        this.core
                            .update(cx, |core, cx| {
                                core.act(SECTION, key, "core.work.retry", json!({ "id": id }), cx)
                            })
                            .detach();
                    })),
            )
        })
        .into_any_element()
}

pub fn render(
    _: &mut MainView,
    core: &Core,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let error = core
        .errors
        .get(&SECTION)
        .cloned()
        .or(core.work.error.clone());
    let Some(list) = &core.work.data else {
        return div()
            .flex()
            .flex_col()
            .when_some(error, |d, e| {
                d.child(div().mt(theme::SPACE_12).child(ui::error_banner(e, c)))
            })
            .when(core.work.loading, |d| {
                d.child(ui::empty(t("common.loading"), c))
            })
            .into_any_element();
    };
    div()
        .flex()
        .flex_col()
        .when_some(error, |d, e| {
            d.child(div().mt(theme::SPACE_12).child(ui::error_banner(e, c)))
        })
        .child(ui::heading(t("work.running"), c))
        .child(if list.running.is_empty() {
            ui::empty(t("work.running_empty"), c).into_any_element()
        } else {
            div()
                .flex()
                .flex_col()
                .border_t_1()
                .border_color(c.line)
                .children(list.running.iter().map(|w| running_row(w, core, c, cx)))
                .into_any_element()
        })
        .child(ui::heading(t("work.history"), c))
        .child(if list.history.is_empty() {
            ui::empty(t("work.history_empty"), c).into_any_element()
        } else {
            div()
                .flex()
                .flex_col()
                .border_t_1()
                .border_color(c.line)
                .children(list.history.iter().map(|w| history_row(w, core, c, cx)))
                .into_any_element()
        })
        .into_any_element()
}
