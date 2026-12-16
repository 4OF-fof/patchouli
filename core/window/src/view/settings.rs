//! 設定：`core.settings` の欄と、`core.setup`（CLI を PATH に置く・skill の書き出し先・拡張機能の ID）。

use std::collections::HashMap;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, Focusable as _, PathPromptOptions, SharedString,
    Subscription, Task, Window, div, prelude::*, px,
};
use serde_json::{Value, json};

use crate::core::{Busy, Core, Section};
use crate::i18n::{t, tf};
use crate::input::{InputEvent, TextInput};
use crate::model;
use crate::theme::{self, Colors};
use crate::ui::{self, Mark, badge, button, segmented, switch};

use super::main::MainView;

const SECTION: Section = Section::Settings;

// `core.settings` の欄の名前。
const STARTUP: &str = "startup";
const KEEP_LOGS: &str = "keepLogs";
const LOG_LEVEL: &str = "logLevel";
const POPUP: &str = "popup";
const THUMB_THREADS: &str = "thumbThreads";
const THUMB_SIZE: &str = "thumbSize";
/// 秒で持つ。
const NOTE_DELAY: &str = "noteDelay";

const LOG_LEVELS: [(&str, &str); 2] = [
    ("info", "settings.log_info"),
    ("debug", "settings.log_debug"),
];
const POPUP_MODES: [(&str, &str); 3] = [
    ("auto", "settings.popup_auto"),
    ("always", "settings.popup_always"),
    ("off", "settings.popup_off"),
];
const THUMB_SIZES: [(&str, &str); 2] = [
    ("standard", "settings.thumb_size_standard"),
    ("large", "settings.thumb_size_large"),
];
const NUMBERS: [&str; 2] = [THUMB_THREADS, NOTE_DELAY];

pub struct State {
    numbers: HashMap<&'static str, Entity<TextInput>>,
    synced: HashMap<&'static str, String>,
    extension: Entity<TextInput>,
}

impl State {
    pub fn new(
        core: &Entity<Core>,
        subs: &mut Vec<Subscription>,
        window: &mut Window,
        cx: &mut Context<MainView>,
    ) -> State {
        let mut numbers = HashMap::new();
        for key in NUMBERS {
            let input = cx.new(|cx| TextInput::new("", cx));
            subs.push(
                cx.subscribe_in(&input, window, move |this, _, e: &InputEvent, _, cx| {
                    if let InputEvent::Submit = e {
                        save_number(this, key, cx);
                    }
                }),
            );
            numbers.insert(key, input);
        }
        let extension = cx.new(|cx| TextInput::new(t("settings.extension_placeholder"), cx));
        subs.push(
            cx.subscribe_in(&extension, window, |this, _, e: &InputEvent, _, cx| {
                if let InputEvent::Submit = e {
                    add_extension(this, cx);
                }
            }),
        );
        subs.push(cx.observe_in(core, window, |this, core, window, cx| {
            sync(this, &core, window, cx)
        }));
        State {
            numbers,
            synced: HashMap::new(),
            extension,
        }
    }
}

/// 読み込んだ値を、触っていない入力欄に写す。
fn sync(this: &mut MainView, core: &Entity<Core>, window: &mut Window, cx: &mut Context<MainView>) {
    let Some(settings) = core.read(cx).settings.data.clone() else {
        return;
    };
    for key in NUMBERS {
        let value = model::plain(settings.get(key).unwrap_or(&Value::Null));
        if this.settings.synced.get(key) == Some(&value) {
            continue;
        }
        let Some(input) = this.settings.numbers.get(key).cloned() else {
            continue;
        };
        if input.read(cx).focus_handle(cx).is_focused(window) {
            continue;
        }
        this.settings.synced.insert(key, value.clone());
        input.update(cx, |i, cx| i.set_text(value, cx));
    }
}

fn held(core: &Core, key: &str) -> Busy {
    core.busy(&set_key(key))
}

fn set_key(key: &str) -> String {
    format!("settings:set:{key}")
}

fn set(
    this: &mut MainView,
    key: &str,
    value: Value,
    cx: &mut Context<MainView>,
) -> Task<Option<Value>> {
    this.core.update(cx, |core, cx| {
        core.act(
            SECTION,
            set_key(key),
            "core.settings.set",
            json!({ "patch": { key: value } }),
            cx,
        )
    })
}

fn save_number(this: &mut MainView, key: &'static str, cx: &mut Context<MainView>) {
    let Some(input) = this.settings.numbers.get(key) else {
        return;
    };
    let text = input.read(cx).text().trim().to_owned();
    match text.parse::<u64>() {
        Ok(n) => {
            let saved = set(this, key, json!(n), cx);
            cx.spawn(async move |this, cx| {
                if saved.await.is_none() {
                    return;
                }
                this.update(cx, |this, cx| {
                    this.settings.synced.remove(key);
                    this.core.update(cx, |_, cx| cx.notify());
                })
                .ok();
            })
            .detach();
        }
        Err(_) => this.core.update(cx, |core, cx| {
            core.set_error(SECTION, t("error.number"), cx)
        }),
    }
}

fn setup(
    this: &mut MainView,
    busy: String,
    method: &'static str,
    params: Value,
    cx: &mut Context<MainView>,
) {
    this.core
        .update(cx, |core, cx| core.act(SECTION, busy, method, params, cx))
        .detach();
}

fn add_extension(this: &mut MainView, cx: &mut Context<MainView>) {
    let id = this.settings.extension.read(cx).text().trim().to_owned();
    if id.is_empty() {
        return;
    }
    this.settings.extension.update(cx, |i, cx| i.clear(cx));
    setup(
        this,
        "setup:extension".into(),
        "core.setup.extension",
        json!({ "id": id, "on": true }),
        cx,
    );
}

fn pick_skill_dir(_: &mut MainView, window: &mut Window, cx: &mut Context<MainView>) {
    let rx = cx.prompt_for_paths(PathPromptOptions {
        files: false,
        directories: true,
        multiple: false,
        prompt: Some(t("settings.skill_pick")),
    });
    cx.spawn_in(window, async move |this, cx| {
        let r = rx.await;
        this.update(cx, |this, cx| match r {
            Ok(Ok(Some(mut paths))) if !paths.is_empty() => {
                let dir = paths.remove(0).to_string_lossy().into_owned();
                setup(
                    this,
                    "setup:skill".into(),
                    "core.setup.skill",
                    json!({ "dir": dir, "on": true }),
                    cx,
                );
            }
            Ok(Err(e)) => this.core.update(cx, |core, cx| {
                core.set_error(SECTION, tf("error.dialog", &[("e", &e.to_string())]), cx)
            }),
            _ => {}
        })
        .ok();
    })
    .detach();
}

fn choice(
    id: &'static str,
    key: &'static str,
    options: &'static [(&'static str, &'static str)],
    current: Option<&str>,
    core: &Core,
    cx: &Context<MainView>,
) -> impl IntoElement + use<> {
    let labels = options.iter().map(|(_, label)| t(label)).collect();
    let selected = current.and_then(|v| options.iter().position(|(x, _)| *x == v));
    segmented(id, labels, selected)
        .busy(held(core, key))
        .on_select(cx.listener(move |this, i: &usize, _, cx| {
            if let Some((v, _)) = options.get(*i) {
                set(this, key, json!(v), cx).detach();
            }
        }))
}

fn toggle(
    id: &'static str,
    key: &'static str,
    on: bool,
    core: &Core,
    cx: &Context<MainView>,
) -> impl IntoElement + use<> {
    switch(id, on)
        .busy(held(core, key))
        .on_toggle(cx.listener(move |this, on: &bool, _, cx| {
            set(this, key, json!(*on), cx).detach();
        }))
}

fn number(
    this: &MainView,
    key: &'static str,
    core: &Core,
    cx: &Context<MainView>,
) -> impl IntoElement + use<> {
    let input = this.settings.numbers.get(key).cloned();
    div()
        .flex()
        .items_center()
        .gap(theme::SPACE_8)
        .children(input.map(|i| div().w(px(96.)).child(i)))
        .child(
            button(SharedString::from(format!("save-{key}")), t("common.save"))
                .small()
                .busy(held(core, key))
                .on_click(cx.listener(move |this, _, _, cx| save_number(this, key, cx))),
        )
}

fn list_rows(
    prefix: &'static str,
    items: Vec<String>,
    empty: SharedString,
    c: &'static Colors,
    busy: Busy,
    on_remove: impl Fn(&mut MainView, String, &mut Context<MainView>) + Clone + 'static,
    cx: &Context<MainView>,
) -> AnyElement {
    if items.is_empty() {
        return div()
            .py(theme::SPACE_8)
            .child(ui::note(empty, c))
            .into_any_element();
    }
    div()
        .flex()
        .flex_col()
        .children(items.into_iter().enumerate().map(|(i, item)| {
            let remove = on_remove.clone();
            let value = item.clone();
            div()
                .flex()
                .items_center()
                .gap(theme::SPACE_8)
                .py(theme::SPACE_4)
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_size(theme::FS_CONTROL)
                        .text_color(c.ink_2)
                        .child(item),
                )
                .child(
                    button((prefix, i), t("common.remove"))
                        .small()
                        .ghost()
                        .busy(busy)
                        .on_click(
                            cx.listener(move |this, _, _, cx| remove(this, value.clone(), cx)),
                        ),
                )
        }))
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
        .or(core.settings.error.clone())
        .or(core.setup.error.clone());
    let banner = error.map(|e| div().mt(theme::SPACE_12).child(ui::error_banner(e, c)));
    let general: AnyElement = match &core.settings.data {
        Some(s) => {
            let flag = |key: &str| s.get(key).and_then(Value::as_bool);
            let startup = flag(STARTUP)
                .or_else(|| core.status.data.as_ref().map(|st| st.startup))
                .unwrap_or(false);
            let keep = flag(KEEP_LOGS).unwrap_or(false);
            div()
                .flex()
                .flex_col()
                .child(ui::field(
                    t("settings.startup"),
                    Some(t("settings.startup_desc")),
                    toggle("set-startup", STARTUP, startup, core, cx),
                    c,
                ))
                .child(ui::field(
                    t("settings.keep_logs"),
                    Some(t("settings.keep_logs_desc")),
                    toggle("set-keep-logs", KEEP_LOGS, keep, core, cx),
                    c,
                ))
                .child(ui::field(
                    t("settings.log_level"),
                    None,
                    choice(
                        "set-log-level",
                        LOG_LEVEL,
                        &LOG_LEVELS,
                        s.get(LOG_LEVEL).and_then(Value::as_str),
                        core,
                        cx,
                    ),
                    c,
                ))
                .child(ui::field(
                    t("settings.popup"),
                    Some(t("settings.popup_desc")),
                    choice(
                        "set-popup",
                        POPUP,
                        &POPUP_MODES,
                        s.get(POPUP).and_then(Value::as_str),
                        core,
                        cx,
                    ),
                    c,
                ))
                .child(ui::field(
                    t("settings.thumb_threads"),
                    Some(t("settings.thumb_threads_desc")),
                    number(this, THUMB_THREADS, core, cx),
                    c,
                ))
                .child(ui::field(
                    t("settings.thumb_size"),
                    Some(t("settings.thumb_size_desc")),
                    choice(
                        "set-thumb-size",
                        THUMB_SIZE,
                        &THUMB_SIZES,
                        s.get(THUMB_SIZE).and_then(Value::as_str),
                        core,
                        cx,
                    ),
                    c,
                ))
                .child(ui::field(
                    t("settings.note_delay"),
                    Some(t("settings.note_delay_desc")),
                    number(this, NOTE_DELAY, core, cx),
                    c,
                ))
                .into_any_element()
        }
        None => div().into_any_element(),
    };
    let integration: AnyElement = match &core.setup.data {
        Some(s) => {
            let command = if s.command.is_empty() {
                "patchouli".to_owned()
            } else {
                s.command.clone()
            };
            let path_busy = core.busy("setup:path");
            let skill_busy = core.busy("setup:skill");
            let ext_busy = core.busy("setup:extension");
            div()
                .flex()
                .flex_col()
                .child(ui::field(
                    t("settings.cli_path"),
                    Some(tf("settings.cli_path_desc", &[("command", &command)])),
                    switch("setup-path", s.path)
                        .busy(path_busy)
                        .on_toggle(cx.listener(|this, on: &bool, _, cx| {
                            setup(
                                this,
                                "setup:path".into(),
                                "core.setup.path",
                                json!({ "on": *on }),
                                cx,
                            )
                        })),
                    c,
                ))
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .py(theme::SPACE_8)
                        .border_b_1()
                        .border_color(c.line)
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_between()
                                .child(
                                    div()
                                        .flex()
                                        .flex_col()
                                        .gap(theme::SPACE_2)
                                        .child(
                                            div()
                                                .text_size(theme::FS_CONTROL)
                                                .child(t("settings.skills")),
                                        )
                                        .child(ui::note(t("settings.skills_desc"), c)),
                                )
                                .child(
                                    button("setup-skill-add", t("settings.skill_add"))
                                        .small()
                                        .busy(skill_busy)
                                        .on_click(cx.listener(|this, _, window, cx| {
                                            pick_skill_dir(this, window, cx)
                                        })),
                                ),
                        )
                        .child(list_rows(
                            "setup-skill",
                            s.skill_dirs(),
                            t("settings.skills_empty"),
                            c,
                            skill_busy,
                            |this, dir, cx| {
                                setup(
                                    this,
                                    "setup:skill".into(),
                                    "core.setup.skill",
                                    json!({ "dir": dir, "on": false }),
                                    cx,
                                )
                            },
                            cx,
                        )),
                )
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(theme::SPACE_4)
                        .py(theme::SPACE_8)
                        .border_b_1()
                        .border_color(c.line)
                        .child(
                            div()
                                .text_size(theme::FS_CONTROL)
                                .child(t("settings.extensions")),
                        )
                        .child(ui::note(t("settings.extensions_desc"), c))
                        .child(list_rows(
                            "setup-ext",
                            s.extension_ids(),
                            t("settings.extensions_empty"),
                            c,
                            ext_busy,
                            |this, id, cx| {
                                setup(
                                    this,
                                    "setup:extension".into(),
                                    "core.setup.extension",
                                    json!({ "id": id, "on": false }),
                                    cx,
                                )
                            },
                            cx,
                        ))
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap(theme::SPACE_8)
                                .child(div().flex_1().child(this.settings.extension.clone()))
                                .child(
                                    button("setup-ext-add", t("settings.extension_add"))
                                        .small()
                                        .busy(ext_busy)
                                        .on_click(
                                            cx.listener(|this, _, _, cx| add_extension(this, cx)),
                                        ),
                                ),
                        ),
                )
                .into_any_element()
        }
        None => div().into_any_element(),
    };
    let about = core.status.data.as_ref().map(|st| {
        let version = if st.version.is_empty() {
            core.version.clone().unwrap_or_default().to_string()
        } else {
            st.version.clone()
        };
        ui::field(
            t("settings.core_version"),
            None,
            div()
                .flex()
                .items_center()
                .gap(theme::SPACE_8)
                .text_size(theme::FS_CONTROL)
                .text_color(c.ink_2)
                .child(version)
                .when(st.debug, |d| {
                    d.child(badge(t("settings.debug_badge"), Mark::Warn, c))
                }),
            c,
        )
    });
    // 2 つの読み込みの片方だけで描くと、もう片方が届いたときに下へずれる
    let loading = banner.is_none() && (core.settings.data.is_none() || core.setup.data.is_none());
    if loading {
        return div()
            .when(core.settings.slow || core.setup.slow, |d| {
                d.child(ui::empty(t("common.loading"), c))
            })
            .into_any_element();
    }
    div()
        .flex()
        .flex_col()
        .children(banner)
        .child(ui::heading(t("settings.general"), c))
        .child(general)
        .child(ui::heading(t("settings.integration"), c))
        .child(integration)
        .when_some(about, |d, a| {
            d.child(ui::heading(t("settings.about"), c)).child(a)
        })
        .into_any_element()
}
