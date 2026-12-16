//! AI：有効化とモデルのダウンロード、タグの候補・内容の検索の切り替え、ベクトルの作り直し。

use gpui::{AnyElement, Context, FontWeight, SharedString, div, prelude::*};
use serde_json::{Value, json};

use crate::core::{Busy, Core, Section};
use crate::i18n::{t, tf};
use crate::model::Ai;
use crate::theme::{self, Colors};
use crate::ui::{self, Mark, badge, button, segmented, switch};

use super::main::MainView;

const SECTION: Section = Section::Ai;

fn set_key(key: &str) -> String {
    format!("ai:set:{key}")
}

fn set(this: &mut MainView, key: &str, value: Value, cx: &mut Context<MainView>) {
    this.core
        .update(cx, |core, cx| {
            core.act(
                SECTION,
                set_key(key),
                "core.ai.set",
                json!({ key: value }),
                cx,
            )
        })
        .detach();
}

fn megabytes(bytes: f64) -> String {
    format!("{:.0}", bytes.max(0.0) / 1_000_000.0)
}

/// GPU の選び方。モデルを入れる前は、使える GPU が分からないので出さない。
fn gpu_control(
    ai: &Ai,
    busy: Busy,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> Option<AnyElement> {
    let gpus = ai.gpus.as_ref()?;
    if gpus.is_empty() {
        return Some(ui::note(t("ai.gpu_empty"), c).into_any_element());
    }
    let values: Vec<String> = ["auto".to_owned(), "cpu".to_owned()]
        .into_iter()
        .chain(gpus.iter().cloned())
        .collect();
    let labels = [t("ai.gpu_auto"), t("ai.gpu_cpu")]
        .into_iter()
        .chain(gpus.iter().map(|g| SharedString::from(g.clone())))
        .collect();
    let selected = values.iter().position(|v| *v == ai.gpu);
    Some(
        segmented("ai-gpu", labels, selected)
            .busy(busy)
            .on_select(cx.listener(move |this, i: &usize, _, cx| {
                if let Some(v) = values.get(*i) {
                    set(this, "gpu", json!(v), cx);
                }
            }))
            .into_any_element(),
    )
}

/// モデルのダウンロードの進み具合。前に中止したときの続きから数える。
fn download_progress(ai: &Ai, c: &'static Colors) -> AnyElement {
    let done = (ai.size - ai.need).max(0.0);
    let fraction = (ai.size > 0.0).then(|| (done / ai.size) as f32);
    div()
        .flex()
        .items_center()
        .gap(theme::SPACE_12)
        .child(div().flex_1().child(ui::progress(fraction, c)))
        .child(ui::note(
            tf(
                "ai.progress",
                &[("done", &megabytes(done)), ("total", &megabytes(ai.size))],
            ),
            c,
        ))
        .into_any_element()
}

pub fn render(
    _: &mut MainView,
    core: &Core,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let error = core.errors.get(&SECTION).cloned().or(core.ai.error.clone());
    let banner = error.map(|e| div().mt(theme::SPACE_12).child(ui::error_banner(e, c)));
    let Some(ai) = &core.ai.data else {
        return div()
            .flex()
            .flex_col()
            .children(banner)
            .when(core.ai.slow, |d| d.child(ui::empty(t("common.loading"), c)))
            .into_any_element();
    };
    let held = |key: &str| core.busy(&set_key(key));
    let enabled = ai.enabled;
    let model_state = match (ai.downloading, ai.installed) {
        (true, _) => badge(t("ai.downloading"), Mark::Accent, c),
        (false, true) => badge(t("ai.model_ready"), Mark::Ok, c),
        (false, false) => badge(t("ai.model_missing"), Mark::Neutral, c),
    };
    let model_text = if ai.installed || ai.downloading || ai.need <= 0.0 {
        t("ai.model_name")
    } else {
        tf("ai.model_size", &[("size", &megabytes(ai.need))])
    };
    let model_action: AnyElement = match ai.downloading {
        true => button("ai-cancel-download", t("ai.cancel_download"))
            .small()
            .busy(core.busy("ai:cancel"))
            .on_click(cx.listener(|this, _, _, cx| {
                this.core
                    .update(cx, |core, cx| {
                        core.act(
                            SECTION,
                            "ai:cancel",
                            "core.ai.cancelDownload",
                            json!({}),
                            cx,
                        )
                    })
                    .detach();
            }))
            .into_any_element(),
        false if !ai.installed => button("ai-download", t("ai.download"))
            .small()
            .primary()
            .busy(core.busy("ai:download"))
            .on_click(cx.listener(|this, _, _, cx| {
                this.core
                    .update(cx, |core, cx| {
                        core.act(SECTION, "ai:download", "core.ai.download", json!({}), cx)
                    })
                    .detach();
            }))
            .into_any_element(),
        false => div().into_any_element(),
    };
    let libraries = core.libraries.data.clone().unwrap_or_default();
    div()
        .flex()
        .flex_col()
        .children(banner)
        .child(ui::heading(t("ai.features"), c))
        .child(ui::field(
            t("ai.enabled"),
            Some(t("ai.enabled_desc")),
            switch("ai-enabled", enabled)
                .busy(held("enabled"))
                .on_toggle(
                    cx.listener(|this, on: &bool, _, cx| set(this, "enabled", json!(*on), cx)),
                ),
            c,
        ))
        .child(ui::field(
            t("ai.suggest"),
            Some(t("ai.suggest_desc")),
            switch("ai-suggest", ai.suggest != "off")
                .disabled(!enabled)
                .busy(held("suggest"))
                .on_toggle(cx.listener(|this, on: &bool, _, cx| {
                    let mode = if *on { "confirm" } else { "off" };
                    set(this, "suggest", json!(mode), cx);
                })),
            c,
        ))
        .child(ui::field(
            t("ai.content"),
            Some(t("ai.content_desc")),
            switch("ai-content", ai.search)
                .disabled(!enabled)
                .busy(held("search"))
                .on_toggle(
                    cx.listener(|this, on: &bool, _, cx| set(this, "search", json!(*on), cx)),
                ),
            c,
        ))
        .child(ui::heading(t("ai.model"), c))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(theme::SPACE_8)
                .py(theme::SPACE_8)
                .border_b_1()
                .border_color(c.line)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(theme::SPACE_8)
                        .min_h(theme::H_MD)
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(theme::FS_CONTROL)
                                .font_weight(FontWeight::MEDIUM)
                                .child(model_text),
                        )
                        .child(model_state)
                        .child(model_action),
                )
                .when(ai.downloading, |d| d.child(download_progress(ai, c)))
                .when_some(ai.failed.clone(), |d, e| d.child(ui::error_banner(e, c))),
        )
        .when_some(gpu_control(ai, held("gpu"), c, cx), |d, g| {
            d.child(ui::field(t("ai.gpu"), None, g, c))
        })
        .child(ui::heading(t("ai.vectors"), c))
        .child(ui::note(t("ai.rebuild_desc"), c))
        .child(
            div()
                .flex()
                .flex_col()
                .mt(theme::SPACE_8)
                .border_t_1()
                .border_color(c.line)
                .children(libraries.into_iter().map(|lib| {
                    let id = lib.id.clone();
                    let key = format!("ai:rebuild:{id}");
                    ui::row(c)
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(theme::FS_CONTROL)
                                .child(lib.name.clone()),
                        )
                        .child(
                            button(
                                SharedString::from(format!("ai-rebuild-{id}")),
                                t("ai.rebuild_submit"),
                            )
                            .small()
                            .disabled(!enabled)
                            .busy(core.busy(&key))
                            .on_click(cx.listener(
                                move |this, _, _, cx| {
                                    let id = id.clone();
                                    this.core
                                        .update(cx, |core, cx| {
                                            core.act(
                                                SECTION,
                                                format!("ai:rebuild:{id}"),
                                                "core.ai.rebuild",
                                                json!({ "library": id }),
                                                cx,
                                            )
                                        })
                                        .detach();
                                },
                            )),
                        )
                })),
        )
        .into_any_element()
}
