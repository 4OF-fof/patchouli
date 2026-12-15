//! プラグイン：ZIP からインストール・有効と無効・アンインストール・設定の欄・ログ・重なったときの選択。

use std::collections::HashMap;
use std::path::PathBuf;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, FontWeight, PathPromptOptions, SharedString,
    Subscription, Window, div, prelude::*,
};
use serde_json::{Value, json};

use crate::core::{Core, Section};
use crate::i18n::{t, tf};
use crate::input::{InputEvent, TextInput};
use crate::model::{self, Plugin, PluginCommand, PluginField};
use crate::theme::{self, Colors};
use crate::ui::{self, Mark, badge, button, segmented, switch};

use super::main::MainView;

const SECTION: Section = Section::Plugins;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Settings,
    Logs,
}

pub struct State {
    expanded: Option<(String, Tab)>,
    confirm: Option<String>,
    inputs: HashMap<String, Entity<TextInput>>,
    subs: Vec<Subscription>,
}

impl State {
    pub fn new() -> State {
        State {
            expanded: None,
            confirm: None,
            inputs: HashMap::new(),
            subs: Vec::new(),
        }
    }

    pub fn expand(&mut self, id: String) {
        self.expanded = Some((id, Tab::Settings));
    }
}

fn input_key(id: &str, key: &str) -> String {
    format!("{id}\u{0}{key}")
}

/// 設定の欄の値。文字列か数値の欄だけを入力欄で書き換える。
fn editable(f: &PluginField) -> bool {
    f.options.is_empty() && matches!(f.value, Value::String(_) | Value::Number(_) | Value::Null)
}

fn open_tab(
    this: &mut MainView,
    plugin: &Plugin,
    tab: Tab,
    window: &mut Window,
    cx: &mut Context<MainView>,
) {
    let id = plugin.id.clone();
    if this.plugins.expanded.as_ref() == Some(&(id.clone(), tab)) {
        this.plugins.expanded = None;
        this.plugins.inputs.clear();
        this.plugins.subs.clear();
        cx.notify();
        return;
    }
    this.plugins.expanded = Some((id.clone(), tab));
    this.plugins.inputs.clear();
    this.plugins.subs.clear();
    match tab {
        Tab::Settings => {
            for f in plugin.fields().into_iter().filter(editable) {
                let value = model::plain(&f.value);
                let input = cx.new(|cx| {
                    let mut i = TextInput::new(f.label.clone(), cx);
                    i.set_text(value, cx);
                    i
                });
                let (pid, key, numeric) = (id.clone(), f.key.clone(), f.value.is_number());
                this.plugins.subs.push(cx.subscribe_in(
                    &input,
                    window,
                    move |this, _, e: &InputEvent, _, cx| {
                        if let InputEvent::Submit = e {
                            save(this, &pid, &key, numeric, cx);
                        }
                    },
                ));
                this.plugins.inputs.insert(input_key(&id, &f.key), input);
            }
        }
        Tab::Logs => this
            .core
            .update(cx, |core, cx| core.load_plugin_logs(&id, cx)),
    }
    cx.notify();
}

fn set_setting(this: &mut MainView, id: &str, key: &str, value: Value, cx: &mut Context<MainView>) {
    let busy = format!("plugin:{id}:setting");
    let params = json!({ "id": id, "key": key, "value": value });
    this.core
        .update(cx, |core, cx| {
            core.act(SECTION, busy, "core.plugin.setSetting", params, cx)
        })
        .detach();
}

fn save(this: &mut MainView, id: &str, key: &str, numeric: bool, cx: &mut Context<MainView>) {
    let Some(input) = this.plugins.inputs.get(&input_key(id, key)) else {
        return;
    };
    let text = input.read(cx).text().trim().to_owned();
    let value = if numeric {
        match text.parse::<i64>() {
            Ok(n) => json!(n),
            Err(_) => match text.parse::<f64>() {
                Ok(f) => json!(f),
                Err(_) => {
                    this.core.update(cx, |core, cx| {
                        core.set_error(SECTION, t("error.number"), cx)
                    });
                    return;
                }
            },
        }
    } else {
        json!(text)
    };
    set_setting(this, id, key, value, cx);
}

/// ファイルを 1 つ選んでもらい、その場所を then に渡す。
fn pick_file(
    prompt: SharedString,
    window: &mut Window,
    cx: &mut Context<MainView>,
    then: impl FnOnce(&mut MainView, PathBuf, &mut Context<MainView>) + 'static,
) {
    let rx = cx.prompt_for_paths(PathPromptOptions {
        files: true,
        directories: false,
        multiple: false,
        prompt: Some(prompt),
    });
    cx.spawn_in(window, async move |this, cx| {
        let r = rx.await;
        this.update(cx, |this, cx| match r {
            Ok(Ok(Some(mut paths))) if !paths.is_empty() => then(this, paths.remove(0), cx),
            Ok(Err(e)) => this.core.update(cx, |core, cx| {
                core.set_error(SECTION, tf("error.dialog", &[("e", &e.to_string())]), cx)
            }),
            _ => {}
        })
        .ok();
    })
    .detach();
}

fn install(_: &mut MainView, window: &mut Window, cx: &mut Context<MainView>) {
    pick_file(t("plugins.pick"), window, cx, |this, path, cx| {
        let zip = path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("zip"));
        let shown = path.to_string_lossy().into_owned();
        if !zip {
            this.core.update(cx, |core, cx| {
                core.set_error(SECTION, tf("error.zip", &[("path", &shown)]), cx)
            });
            return;
        }
        this.core
            .update(cx, |core, cx| {
                core.act(
                    SECTION,
                    "plugin:install",
                    "core.plugin.install",
                    json!({ "zip": shown }),
                    cx,
                )
            })
            .detach();
    });
}

/// 外部ツールの場所を送る。path がなければ PATH から探す。
fn set_command(this: &mut MainView, name: &str, path: Option<String>, cx: &mut Context<MainView>) {
    let params = json!({ "name": name, "path": path });
    this.core
        .update(cx, |core, cx| {
            core.act(
                SECTION,
                format!("plugin:command:{name}"),
                "core.plugin.setCommand",
                params,
                cx,
            )
        })
        .detach();
}

fn command_row(
    id: &str,
    cmd: PluginCommand,
    core: &Core,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let busy = core.is_busy(&format!("plugin:command:{}", cmd.name));
    let place = match (&cmd.fixed, &cmd.path) {
        (Some(p), _) => tf("plugins.command_fixed", &[("path", p)]),
        (None, Some(p)) => tf("plugins.command_found", &[("path", p)]),
        (None, None) => t("plugins.command_missing"),
    };
    let pick_name = cmd.name.clone();
    let clear_name = cmd.name.clone();
    div()
        .flex()
        .items_center()
        .justify_between()
        .gap(theme::SPACE_16)
        .min_h(theme::H_LG)
        .py(theme::SPACE_8)
        .border_b_1()
        .border_color(c.line)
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
                        .child(
                            div()
                                .text_size(theme::FS_CONTROL)
                                .text_color(c.ink)
                                .child(cmd.name.clone()),
                        )
                        .when_some(cmd.version, |d, v| {
                            d.child(ui::note(tf("plugins.version", &[("version", &v)]), c))
                        })
                        .when(cmd.optional, |d| {
                            d.child(badge(t("plugins.command_optional"), Mark::Neutral, c))
                        }),
                )
                .when(!cmd.description.is_empty(), |d| {
                    d.child(ui::note(cmd.description, c))
                })
                .child(ui::note(place, c))
                .when_some(cmd.problem, |d, p| {
                    d.child(
                        div()
                            .text_size(theme::FS_META)
                            .text_color(if p.level == "error" {
                                c.danger
                            } else {
                                c.warn_ink
                            })
                            .child(p.text),
                    )
                }),
        )
        .child(
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(theme::SPACE_8)
                .when(cmd.fixed.is_some(), |d| {
                    d.child(
                        button(
                            SharedString::from(format!("pc-clear-{id}-{clear_name}")),
                            t("plugins.command_clear"),
                        )
                        .small()
                        .ghost()
                        .disabled(busy)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            set_command(this, &clear_name, None, cx);
                        })),
                    )
                })
                .child(
                    button(
                        SharedString::from(format!("pc-pick-{id}-{pick_name}")),
                        t("plugins.command_pick"),
                    )
                    .small()
                    .disabled(busy)
                    .on_click(cx.listener(move |_, _, window, cx| {
                        let name = pick_name.clone();
                        let prompt = tf("plugins.command_prompt", &[("name", &name)]);
                        pick_file(prompt, window, cx, move |this, path, cx| {
                            set_command(this, &name, Some(path.to_string_lossy().into_owned()), cx);
                        });
                    })),
                ),
        )
        .into_any_element()
}

fn settings_panel(
    this: &MainView,
    p: &Plugin,
    core: &Core,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let fields = p.fields();
    if fields.is_empty() && p.commands.is_empty() {
        return ui::empty(t("plugins.no_settings"), c).into_any_element();
    }
    let busy = core.is_busy(&format!("plugin:{}:setting", p.id));
    let commands = (!p.commands.is_empty()).then(|| {
        div()
            .flex()
            .flex_col()
            .child(ui::heading(t("plugins.commands"), c))
            .child(ui::note(t("plugins.commands_note"), c))
            .children(
                p.commands
                    .iter()
                    .map(|cmd| command_row(&p.id, cmd.clone(), core, c, cx)),
            )
    });
    div()
        .flex()
        .flex_col()
        .children(fields.into_iter().map(|f| {
            let id = p.id.clone();
            let key = f.key.clone();
            let control: AnyElement = if let Value::Bool(on) = f.value {
                switch(SharedString::from(format!("ps-{id}-{key}")), on)
                    .disabled(busy)
                    .on_toggle(cx.listener(move |this, on: &bool, _, cx| {
                        set_setting(this, &id, &key, json!(*on), cx);
                    }))
                    .into_any_element()
            } else if !f.options.is_empty() {
                let selected = f.options.iter().position(|o| o.value == f.value);
                let labels = f
                    .options
                    .iter()
                    .map(|o| SharedString::from(o.label.clone()))
                    .collect();
                let values: Vec<Value> = f.options.iter().map(|o| o.value.clone()).collect();
                segmented(
                    SharedString::from(format!("ps-{id}-{key}")),
                    labels,
                    selected,
                )
                .disabled(busy)
                .on_select(cx.listener(move |this, i: &usize, _, cx| {
                    if let Some(v) = values.get(*i) {
                        set_setting(this, &id, &key, v.clone(), cx);
                    }
                }))
                .into_any_element()
            } else if let Some(input) = this.plugins.inputs.get(&input_key(&id, &key)) {
                let numeric = f.value.is_number();
                div()
                    .flex()
                    .items_center()
                    .gap(theme::SPACE_8)
                    .child(div().w(gpui::px(220.)).child(input.clone()))
                    .child(
                        button(
                            SharedString::from(format!("ps-save-{id}-{key}")),
                            t("common.save"),
                        )
                        .small()
                        .disabled(busy)
                        .on_click(
                            cx.listener(move |this, _, _, cx| save(this, &id, &key, numeric, cx)),
                        ),
                    )
                    .into_any_element()
            } else {
                div()
                    .text_size(theme::FS_CONTROL)
                    .text_color(c.ink_2)
                    .child(model::plain(&f.value))
                    .into_any_element()
            };
            ui::field(f.label, None, control, c)
        }))
        .children(commands)
        .into_any_element()
}

fn logs_panel(p: &Plugin, core: &Core, c: &'static Colors, cx: &Context<MainView>) -> AnyElement {
    let id = p.id.clone();
    let reload_id = p.id.clone();
    let list: AnyElement = match core.plugin_logs.get(&p.id) {
        Some(load) => match &load.data {
            Some(lines) if lines.is_empty() => {
                ui::empty(t("plugins.logs_empty"), c).into_any_element()
            }
            Some(lines) => div()
                .flex()
                .flex_col()
                .max_h(gpui::px(320.))
                .id(SharedString::from(format!("logs-{}", p.id)))
                .overflow_y_scroll()
                .children(lines.iter().map(|l| {
                    let mark = match l.level.as_str() {
                        "error" => Mark::Danger,
                        "warn" | "warning" => Mark::Warn,
                        _ => Mark::Neutral,
                    };
                    div()
                        .flex()
                        .items_start()
                        .gap(theme::SPACE_8)
                        .py(theme::SPACE_4)
                        .border_b_1()
                        .border_color(c.line)
                        .text_size(theme::FS_META)
                        .child(
                            div()
                                .w(gpui::px(120.))
                                .flex_none()
                                .text_color(c.muted)
                                .child(model::time(&l.time).unwrap_or_default()),
                        )
                        .when(!l.level.is_empty(), |d| {
                            d.child(badge(l.level.clone(), mark, c))
                        })
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .text_color(c.ink_2)
                                .child(l.text.clone()),
                        )
                }))
                .into_any_element(),
            None if load.loading => ui::empty(t("common.loading"), c).into_any_element(),
            None => load
                .error
                .clone()
                .map(|e| ui::error_banner(e, c).into_any_element())
                .unwrap_or_else(|| div().into_any_element()),
        },
        None => div().into_any_element(),
    };
    div()
        .flex()
        .flex_col()
        .gap(theme::SPACE_8)
        .child(
            div()
                .flex()
                .justify_end()
                .gap(theme::SPACE_8)
                .child(
                    button(
                        SharedString::from(format!("logs-reload-{id}")),
                        t("common.reload"),
                    )
                    .small()
                    .ghost()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.core
                            .update(cx, |core, cx| core.load_plugin_logs(&reload_id, cx));
                    })),
                )
                .child(
                    button(
                        SharedString::from(format!("logs-clear-{id}")),
                        t("plugins.clear_logs"),
                    )
                    .small()
                    .disabled(core.is_busy(&format!("plugin:{id}:clearLogs")))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id.clone();
                        let core = this.core.clone();
                        let task = core.update(cx, |core, cx| {
                            core.act(
                                SECTION,
                                format!("plugin:{id}:clearLogs"),
                                "core.plugin.clearLogs",
                                json!({ "id": id }),
                                cx,
                            )
                        });
                        cx.spawn(async move |_, cx| {
                            if task.await.is_some() {
                                core.update(cx, |core, cx| core.load_plugin_logs(&id, cx));
                            }
                        })
                        .detach();
                    })),
                ),
        )
        .child(list)
        .into_any_element()
}

fn plugin_row(
    this: &MainView,
    p: &Plugin,
    core: &Core,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let id = p.id.clone();
    let expanded = this
        .plugins
        .expanded
        .as_ref()
        .filter(|(x, _)| x == &p.id)
        .map(|(_, tab)| *tab);
    let confirming = this.plugins.confirm.as_deref() == Some(p.id.as_str());
    let name = if p.name.is_empty() {
        p.id.clone()
    } else {
        p.name.clone()
    };
    let tab_button = |label: SharedString, tab: Tab| {
        let plugin = p.clone();
        button(
            SharedString::from(format!("plugin-{}-{}", p.id, label)),
            label,
        )
        .small()
        .ghost()
        .on_click(cx.listener(move |this, _, window, cx| open_tab(this, &plugin, tab, window, cx)))
    };
    let enable_id = id.clone();
    div()
        .flex()
        .flex_col()
        .border_b_1()
        .border_color(c.line)
        .child(
            div()
                .flex()
                .items_center()
                .gap(theme::SPACE_12)
                .min_h(theme::H_LG)
                .py(theme::SPACE_8)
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
                                .child(
                                    div()
                                        .text_size(theme::FS_BODY)
                                        .font_weight(FontWeight::MEDIUM)
                                        .truncate()
                                        .child(name.clone()),
                                )
                                .when(!p.version.is_empty(), |d| {
                                    d.child(ui::note(
                                        tf("plugins.version", &[("version", &p.version)]),
                                        c,
                                    ))
                                }),
                        )
                        .when(!p.description.is_empty(), |d| {
                            d.child(ui::note(p.description.clone(), c))
                        }),
                )
                .child(tab_button(t("plugins.settings"), Tab::Settings))
                .child(tab_button(t("plugins.logs"), Tab::Logs))
                .child(
                    button(
                        SharedString::from(format!("plugin-remove-{id}")),
                        t("plugins.uninstall"),
                    )
                    .small()
                    .danger()
                    .on_click(cx.listener({
                        let id = id.clone();
                        move |this, _, _, cx| {
                            this.plugins.confirm = Some(id.clone());
                            cx.notify();
                        }
                    })),
                )
                .child(
                    switch(
                        SharedString::from(format!("plugin-enabled-{id}")),
                        p.enabled,
                    )
                    .disabled(core.is_busy(&format!("plugin:{id}:enable")))
                    .on_toggle(cx.listener(move |this, on: &bool, _, cx| {
                        let id = enable_id.clone();
                        let params = json!({ "id": id, "on": *on });
                        this.core
                            .update(cx, |core, cx| {
                                core.act(
                                    SECTION,
                                    format!("plugin:{id}:enable"),
                                    "core.plugin.enable",
                                    params,
                                    cx,
                                )
                            })
                            .detach();
                    })),
                ),
        )
        .when(confirming, |d| {
            let id = id.clone();
            d.child(
                div()
                    .flex()
                    .items_center()
                    .gap(theme::SPACE_8)
                    .mb(theme::SPACE_8)
                    .p(theme::SPACE_12)
                    .rounded(theme::RADIUS_MD)
                    .bg(c.danger_soft)
                    .child(
                        div()
                            .flex_1()
                            .text_size(theme::FS_CONTROL)
                            .child(tf("plugins.uninstall_confirm", &[("name", &name)])),
                    )
                    .child(
                        button("plugin-remove-cancel", t("common.cancel"))
                            .small()
                            .ghost()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.plugins.confirm = None;
                                cx.notify();
                            })),
                    )
                    .child(
                        button("plugin-remove-ok", t("plugins.uninstall"))
                            .small()
                            .danger()
                            .disabled(core.is_busy(&format!("plugin:{id}:remove")))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.plugins.confirm = None;
                                let id = id.clone();
                                this.core
                                    .update(cx, |core, cx| {
                                        core.act(
                                            SECTION,
                                            format!("plugin:{id}:remove"),
                                            "core.plugin.remove",
                                            json!({ "id": id }),
                                            cx,
                                        )
                                    })
                                    .detach();
                            })),
                    ),
            )
        })
        .when_some(expanded, |d, tab| {
            d.child(
                div()
                    .pb(theme::SPACE_12)
                    .pl(theme::SPACE_16)
                    .child(match tab {
                        Tab::Settings => settings_panel(this, p, core, c, cx),
                        Tab::Logs => logs_panel(p, core, c, cx),
                    }),
            )
        })
        .into_any_element()
}

/// 重なった種類を、すべてのプラグインからまとめる。
fn conflicts(list: &[Plugin]) -> Vec<(String, Vec<String>, Option<String>)> {
    let mut out: Vec<(String, Vec<String>, Option<String>)> = Vec::new();
    for p in list {
        for c in p.conflict_list() {
            let entry = match out.iter_mut().find(|(k, _, _)| *k == c.key) {
                Some(e) => e,
                None => {
                    out.push((c.key.clone(), Vec::new(), None));
                    out.last_mut().expect("pushed")
                }
            };
            for id in c.plugins.iter().chain(std::iter::once(&p.id)) {
                if !entry.1.contains(id) {
                    entry.1.push(id.clone());
                }
            }
            if entry.2.is_none() {
                entry.2 = c.chosen;
            }
        }
    }
    out
}

fn conflict_panel(
    list: &[Plugin],
    core: &Core,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> Option<AnyElement> {
    let all = conflicts(list);
    if all.is_empty() {
        return None;
    }
    let name_of = |id: &str| {
        list.iter()
            .find(|p| p.id == id && !p.name.is_empty())
            .map_or_else(|| id.to_owned(), |p| p.name.clone())
    };
    Some(
        div()
            .flex()
            .flex_col()
            .child(ui::heading(t("plugins.conflicts"), c))
            .child(ui::note(t("plugins.conflicts_note"), c))
            .children(all.into_iter().map(|(key, plugins, chosen)| {
                let labels = plugins
                    .iter()
                    .map(|id| SharedString::from(name_of(id)))
                    .collect();
                let selected = chosen
                    .as_ref()
                    .and_then(|ch| plugins.iter().position(|p| p == ch));
                let busy = core.is_busy(&format!("plugin:choose:{key}"));
                let k = key.clone();
                ui::field(
                    tf("plugins.conflict_key", &[("key", &key)]),
                    None,
                    segmented(
                        SharedString::from(format!("conflict-{key}")),
                        labels,
                        selected,
                    )
                    .disabled(busy)
                    .on_select(cx.listener(move |this, i: &usize, _, cx| {
                        let Some(plugin) = plugins.get(*i).cloned() else {
                            return;
                        };
                        let params = json!({ "key": k, "plugin": plugin });
                        this.core
                            .update(cx, |core, cx| {
                                core.act(
                                    SECTION,
                                    format!("plugin:choose:{k}"),
                                    "core.plugin.choose",
                                    params,
                                    cx,
                                )
                            })
                            .detach();
                    })),
                    c,
                )
            }))
            .into_any_element(),
    )
}

pub fn render(
    this: &mut MainView,
    core: &Core,
    c: &'static Colors,
    _: &mut Window,
    cx: &Context<MainView>,
) -> AnyElement {
    let error = core
        .errors
        .get(&SECTION)
        .cloned()
        .or(core.plugins.error.clone());
    let actions = div().flex().gap(theme::SPACE_8).pt(theme::SPACE_8).child(
        button("plugin-install", t("plugins.install"))
            .disabled(core.is_busy("plugin:install"))
            .on_click(cx.listener(|this, _, window, cx| install(this, window, cx))),
    );
    let body: AnyElement = match &core.plugins.data {
        None if core.plugins.loading => ui::empty(t("common.loading"), c).into_any_element(),
        None => div().into_any_element(),
        Some(list) if list.is_empty() => ui::empty(t("plugins.empty"), c).into_any_element(),
        Some(list) => div()
            .flex()
            .flex_col()
            .children(conflict_panel(list, core, c, cx))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .mt(theme::SPACE_16)
                    .border_t_1()
                    .border_color(c.line)
                    .children(list.iter().map(|p| plugin_row(this, p, core, c, cx))),
            )
            .into_any_element(),
    };
    div()
        .flex()
        .flex_col()
        .child(actions)
        .when_some(error, |d, e| {
            d.child(div().mt(theme::SPACE_12).child(ui::error_banner(e, c)))
        })
        .child(body)
        .into_any_element()
}
