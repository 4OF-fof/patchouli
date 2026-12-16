//! ライブラリ：一覧・開く・閉じる・追加・作成・秘匿ライブラリの作成と解除・名前の変更・一覧から削除・フォルダを表示。

use std::path::PathBuf;

use gpui::{
    AnyElement, AppContext as _, Context, Entity, Focusable as _, FontWeight, PathPromptOptions,
    SharedString, Subscription, Window, div, prelude::*,
};
use serde_json::json;

use crate::core::{Busy, Core, Section};
use crate::i18n::{t, tf};
use crate::input::{InputEvent, TextInput};
use crate::model::{self, Library};
use crate::theme::{self, Colors};
use crate::ui::{self, Mark, badge, button, checkbox};

use super::main::MainView;

const SECTION: Section = Section::Libraries;

pub enum Form {
    Create { path: PathBuf, secret: bool },
    Unlock { id: String, name: String },
    Rename { id: String, name: String },
}

pub struct State {
    form: Option<Form>,
    /// 一覧から削除するか確かめているライブラリの ID。
    confirm: Option<String>,
    name: Entity<TextInput>,
    password: Entity<TextInput>,
    password_again: Entity<TextInput>,
    remember: bool,
    pub highlight: Option<String>,
}

impl State {
    pub fn new(
        subs: &mut Vec<Subscription>,
        window: &mut Window,
        cx: &mut Context<MainView>,
    ) -> State {
        let name = cx.new(|cx| TextInput::new(t("library.name"), cx));
        let password = cx.new(|cx| TextInput::password(t("library.password"), cx));
        let password_again = cx.new(|cx| TextInput::password(t("library.password_again"), cx));
        for input in [&name, &password, &password_again] {
            subs.push(
                cx.subscribe_in(input, window, |this, _, e: &InputEvent, _, cx| {
                    if let InputEvent::Submit = e {
                        submit(this, cx);
                    }
                }),
            );
        }
        State {
            form: None,
            confirm: None,
            name,
            password,
            password_again,
            remember: false,
            highlight: None,
        }
    }

    fn reset(&mut self, cx: &mut Context<MainView>) {
        self.form = None;
        self.remember = false;
        for input in [&self.name, &self.password, &self.password_again] {
            input.update(cx, |i, cx| i.clear(cx));
        }
    }
}

fn open_form(this: &mut MainView, form: Form, window: &mut Window, cx: &mut Context<MainView>) {
    this.libraries.reset(cx);
    let focus = match &form {
        Form::Create { path, .. } => {
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            this.libraries.name.update(cx, |i, cx| i.set_text(name, cx));
            this.libraries.name.clone()
        }
        Form::Rename { name, .. } => {
            let name = name.clone();
            this.libraries.name.update(cx, |i, cx| i.set_text(name, cx));
            this.libraries.name.clone()
        }
        Form::Unlock { .. } => this.libraries.password.clone(),
    };
    this.libraries.form = Some(form);
    window.focus(&focus.read(cx).focus_handle(cx), cx);
    this.core
        .update(cx, |core, cx| core.clear_error(SECTION, cx));
    cx.notify();
}

fn pick_folder(
    prompt: SharedString,
    window: &mut Window,
    cx: &mut Context<MainView>,
    then: fn(&mut MainView, PathBuf, &mut Window, &mut Context<MainView>),
) {
    let rx = cx.prompt_for_paths(PathPromptOptions {
        files: false,
        directories: true,
        multiple: false,
        prompt: Some(prompt),
    });
    cx.spawn_in(window, async move |this, cx| {
        let r = rx.await;
        this.update_in(cx, |this, window, cx| match r {
            Ok(Ok(Some(mut paths))) if !paths.is_empty() => then(this, paths.remove(0), window, cx),
            Ok(Err(e)) => this.core.update(cx, |core, cx| {
                core.set_error(SECTION, tf("error.dialog", &[("e", &e.to_string())]), cx)
            }),
            _ => {}
        })
        .ok();
    })
    .detach();
}

fn add(this: &mut MainView, path: PathBuf, _: &mut Window, cx: &mut Context<MainView>) {
    let path = path.to_string_lossy().into_owned();
    this.core
        .update(cx, |core, cx| {
            core.act(
                SECTION,
                "lib:add",
                "core.library.add",
                json!({ "path": path }),
                cx,
            )
        })
        .detach();
}

fn forget(this: &mut MainView, id: String, cx: &mut Context<MainView>) {
    let task = this.core.update(cx, |core, cx| {
        core.act(
            SECTION,
            format!("lib:{id}:forget"),
            "core.library.forget",
            json!({ "id": id }),
            cx,
        )
    });
    cx.spawn(async move |this, cx| {
        task.await;
        this.update(cx, |this, cx| {
            this.libraries.confirm.take_if(|x| *x == id);
            cx.notify();
        })
        .ok();
    })
    .detach();
}

fn submit(this: &mut MainView, cx: &mut Context<MainView>) {
    let Some(form) = &this.libraries.form else {
        return;
    };
    let name = this.libraries.name.read(cx).text().trim().to_owned();
    let password = this.libraries.password.read(cx).text().to_string();
    let again = this.libraries.password_again.read(cx).text().to_string();
    let remember = this.libraries.remember;
    let invalid = |core: &Entity<Core>, key: &str, cx: &mut Context<MainView>| {
        core.update(cx, |core, cx| core.set_error(SECTION, t(key), cx));
    };
    let task = match form {
        Form::Create { path, secret } => {
            if name.is_empty() {
                return invalid(&this.core, "error.name", cx);
            }
            let path = path.to_string_lossy().into_owned();
            if *secret {
                if password.is_empty() {
                    return invalid(&this.core, "error.password", cx);
                }
                if password != again {
                    return invalid(&this.core, "error.password_mismatch", cx);
                }
                this.core.update(cx, |core, cx| {
                    core.act(
                        SECTION,
                        "lib:form",
                        "core.library.createSecret",
                        json!({ "path": path, "name": name, "password": password, "remember": remember }),
                        cx,
                    )
                })
            } else {
                this.core.update(cx, |core, cx| {
                    core.act(
                        SECTION,
                        "lib:form",
                        "core.library.create",
                        json!({ "path": path, "name": name }),
                        cx,
                    )
                })
            }
        }
        Form::Rename { id, .. } => {
            if name.is_empty() {
                return invalid(&this.core, "error.name", cx);
            }
            let id = id.clone();
            this.core.update(cx, |core, cx| {
                core.act(
                    SECTION,
                    "lib:form",
                    "core.library.rename",
                    json!({ "id": id, "name": name }),
                    cx,
                )
            })
        }
        Form::Unlock { id, .. } => {
            if password.is_empty() {
                return invalid(&this.core, "error.password", cx);
            }
            let id = id.clone();
            let core = this.core.clone();
            let unlock = core.update(cx, |core, cx| {
                core.act(
                    SECTION,
                    "lib:form",
                    "core.library.unlock",
                    json!({ "id": id, "password": password, "remember": remember }),
                    cx,
                )
            });
            cx.spawn(async move |_, cx| {
                let done = unlock.await;
                if done.is_some() {
                    let open = core.update(cx, |core, cx| {
                        core.act(
                            SECTION,
                            format!("lib:{id}:open"),
                            "core.library.open",
                            json!({ "id": id }),
                            cx,
                        )
                    });
                    open.await;
                }
                done
            })
        }
    };
    cx.spawn(async move |this, cx| {
        if task.await.is_some() {
            this.update(cx, |this, cx| {
                this.libraries.reset(cx);
                cx.notify();
            })
            .ok();
        }
    })
    .detach();
}

fn form_panel(
    this: &MainView,
    core: &Core,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> Option<AnyElement> {
    let s = &this.libraries;
    let form = s.form.as_ref()?;
    let busy = core.busy("lib:form");
    let (title, submit_label, show_name, show_password, show_again, note): (
        SharedString,
        SharedString,
        bool,
        bool,
        bool,
        Option<SharedString>,
    ) = match form {
        Form::Create { secret: false, .. } => (
            t("library.create_title"),
            t("library.submit_create"),
            true,
            false,
            false,
            None,
        ),
        Form::Create { secret: true, .. } => (
            t("library.create_secret_title"),
            t("library.submit_create"),
            true,
            true,
            true,
            Some(t("library.create_secret_note")),
        ),
        Form::Rename { name, .. } => (
            tf("library.rename_title", &[("name", name)]),
            t("library.submit_rename"),
            true,
            false,
            false,
            None,
        ),
        Form::Unlock { name, .. } => (
            tf("library.unlock_title", &[("name", name)]),
            t("library.unlock"),
            false,
            true,
            false,
            None,
        ),
    };
    let folder = match form {
        Form::Create { path, .. } => Some(path.to_string_lossy().into_owned()),
        _ => None,
    };
    let remember = s.remember;
    let label = |text: SharedString| {
        div()
            .w(gpui::px(140.))
            .flex_none()
            .text_size(theme::FS_CONTROL)
            .text_color(c.ink_2)
            .child(text)
    };
    let line = |l: SharedString, control: AnyElement| {
        div()
            .flex()
            .items_center()
            .gap(theme::SPACE_12)
            .child(label(l))
            .child(div().flex_1().min_w_0().child(control))
    };
    Some(
        div()
            .flex()
            .flex_col()
            .gap(theme::SPACE_12)
            .mt(theme::SPACE_16)
            .p(theme::SPACE_16)
            .rounded(theme::RADIUS_LG)
            .bg(c.card)
            .child(
                div()
                    .text_size(theme::FS_TITLE)
                    .font_weight(FontWeight::BOLD)
                    .child(title),
            )
            .when_some(note, |d, n| d.child(ui::note(n, c)))
            .when_some(folder, |d, f| {
                d.child(line(
                    t("library.folder"),
                    div()
                        .text_size(theme::FS_CONTROL)
                        .text_color(c.ink_2)
                        .truncate()
                        .child(f)
                        .into_any_element(),
                ))
            })
            .when(show_name, |d| {
                d.child(line(t("library.name"), s.name.clone().into_any_element()))
            })
            .when(show_password, |d| {
                d.child(line(
                    t("library.password"),
                    s.password.clone().into_any_element(),
                ))
            })
            .when(show_again, |d| {
                d.child(line(
                    t("library.password_again"),
                    s.password_again.clone().into_any_element(),
                ))
            })
            .when(show_password, |d| {
                d.child(div().pl(gpui::px(152.)).child(
                    checkbox("lib-remember", remember, t("library.remember")).on_toggle(
                        cx.listener(|this, on: &bool, _, cx| {
                            this.libraries.remember = *on;
                            cx.notify();
                        }),
                    ),
                ))
            })
            .child(
                div()
                    .flex()
                    .justify_end()
                    .gap(theme::SPACE_8)
                    .child(
                        button("lib-form-cancel", t("common.cancel"))
                            .ghost()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.libraries.reset(cx);
                                this.core
                                    .update(cx, |core, cx| core.clear_error(SECTION, cx));
                                cx.notify();
                            })),
                    )
                    .child(
                        button("lib-form-submit", submit_label)
                            .primary()
                            .busy(busy)
                            .on_click(cx.listener(|this, _, _, cx| submit(this, cx))),
                    ),
            )
            .into_any_element(),
    )
}

fn library_row(
    lib: &Library,
    core: &Core,
    highlight: bool,
    confirming: bool,
    c: &'static Colors,
    cx: &Context<MainView>,
) -> AnyElement {
    let id = lib.id.clone();
    let busy = |what: &str| core.busy(&format!("lib:{}:{what}", lib.id));
    let opening = lib.opening && busy("open") != Busy::Waiting;
    let mut meta: Vec<String> = Vec::new();
    if let Some(n) = lib.count {
        meta.push(tf("library.count", &[("count", &model::count(n))]).to_string());
    }
    if let Some(s) = lib.size {
        meta.push(model::size(s));
    }
    meta.push(match model::time(&lib.last_opened) {
        Some(at) => tf("library.last_opened", &[("at", &at)]).to_string(),
        None => t("library.never").to_string(),
    });
    let act = move |what: &'static str, method: &'static str| {
        let id = id.clone();
        cx.listener(move |this: &mut MainView, _, _, cx| {
            let id = id.clone();
            this.core
                .update(cx, |core, cx| {
                    core.act(
                        SECTION,
                        format!("lib:{id}:{what}"),
                        method,
                        json!({ "id": id }),
                        cx,
                    )
                })
                .detach();
        })
    };
    let main_action = if lib.secret && lib.locked {
        let (id, name) = (lib.id.clone(), lib.name.clone());
        button(ui::id("lib-unlock", &lib.id), t("library.unlock")).on_click(cx.listener(
            move |this, _, window, cx| {
                open_form(
                    this,
                    Form::Unlock {
                        id: id.clone(),
                        name: name.clone(),
                    },
                    window,
                    cx,
                )
            },
        ))
    } else if lib.open {
        button(ui::id("lib-close", &lib.id), t("library.close"))
            .busy(busy("close"))
            .on_click(act("close", "core.library.close"))
    } else {
        button(ui::id("lib-open", &lib.id), t("library.open"))
            .disabled(opening)
            .busy(busy("open"))
            .on_click(act("open", "core.library.open"))
    };
    let reveal_label = if cfg!(windows) {
        t("library.reveal")
    } else {
        t("library.reveal_other")
    };
    let (rid, rname) = (lib.id.clone(), lib.name.clone());
    let ask_id = lib.id.clone();
    let row = div()
        .flex()
        .items_center()
        .gap(theme::SPACE_12)
        .min_h(theme::H_LG)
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
                                .child(lib.name.clone()),
                        )
                        .when(lib.secret, |d| {
                            d.child(badge(t("library.secret_badge"), Mark::Warn, c))
                        })
                        .when(lib.open, |d| {
                            d.child(badge(t("library.open_badge"), Mark::Accent, c))
                        })
                        .when(opening, |d| {
                            d.child(badge(t("library.opening_badge"), Mark::Neutral, c))
                        })
                        .when(lib.secret && lib.locked, |d| {
                            d.child(badge(t("library.locked_badge"), Mark::Neutral, c))
                        }),
                )
                .child(
                    div()
                        .text_size(theme::FS_META)
                        .text_color(c.muted)
                        .child(meta.join(" · ")),
                )
                .child(
                    div()
                        .text_size(theme::FS_META)
                        .text_color(c.faint)
                        .truncate()
                        .child(lib.path.clone()),
                ),
        )
        .child(
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(theme::SPACE_8)
                .child(
                    button(ui::id("lib-rename", &lib.id), t("library.rename"))
                        .ghost()
                        .small()
                        .on_click(cx.listener(move |this, _, window, cx| {
                            open_form(
                                this,
                                Form::Rename {
                                    id: rid.clone(),
                                    name: rname.clone(),
                                },
                                window,
                                cx,
                            )
                        })),
                )
                .child(
                    button(ui::id("lib-reveal", &lib.id), reveal_label)
                        .ghost()
                        .small()
                        .on_click(act("reveal", "core.library.reveal")),
                )
                .child(
                    button(ui::id("lib-forget", &lib.id), t("library.forget"))
                        .danger()
                        .small()
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.libraries.confirm = Some(ask_id.clone());
                            cx.notify();
                        })),
                )
                .child(main_action),
        );
    let confirm = confirming.then(|| {
        let id = lib.id.clone();
        let text = if lib.secret {
            "library.forget_secret_confirm"
        } else {
            "library.forget_confirm"
        };
        ui::confirm(
            &lib.id,
            tf(text, &[("name", &lib.name)]),
            t("library.forget"),
            busy("forget"),
            cx.listener(|this, _, _, cx| {
                this.libraries.confirm = None;
                cx.notify();
            }),
            cx.listener(move |this, _, _, cx| forget(this, id.clone(), cx)),
            c,
        )
    });
    div()
        .flex()
        .flex_col()
        .py(theme::SPACE_8)
        .border_b_1()
        .border_color(c.line)
        .when(highlight, |d| d.bg(c.accent_soft))
        .child(row)
        .children(confirm)
        .into_any_element()
}

pub fn render(
    this: &mut MainView,
    core: &Core,
    c: &'static Colors,
    _: &mut Window,
    cx: &Context<MainView>,
) -> AnyElement {
    let actions = div()
        .flex()
        .flex_wrap()
        .gap(theme::SPACE_8)
        .pt(theme::SPACE_8)
        .child(
            button("lib-add", t("library.add"))
                .busy(core.busy("lib:add"))
                .on_click(cx.listener(|_, _, window, cx| {
                    pick_folder(t("library.pick_add"), window, cx, add)
                })),
        )
        .child(
            button("lib-create", t("library.create")).on_click(cx.listener(|_, _, window, cx| {
                pick_folder(
                    t("library.pick_create"),
                    window,
                    cx,
                    |this, path, window, cx| {
                        open_form(
                            this,
                            Form::Create {
                                path,
                                secret: false,
                            },
                            window,
                            cx,
                        )
                    },
                )
            })),
        )
        .child(
            button("lib-create-secret", t("library.create_secret")).on_click(cx.listener(
                |_, _, window, cx| {
                    pick_folder(
                        t("library.pick_create"),
                        window,
                        cx,
                        |this, path, window, cx| {
                            open_form(this, Form::Create { path, secret: true }, window, cx)
                        },
                    )
                },
            )),
        );
    let error = core
        .errors
        .get(&SECTION)
        .cloned()
        .or(core.libraries.error.clone());
    let list: AnyElement = match &core.libraries.data {
        None if core.libraries.slow => ui::empty(t("common.loading"), c).into_any_element(),
        None => div().into_any_element(),
        Some(list) if list.is_empty() => ui::empty(t("library.empty"), c).into_any_element(),
        Some(list) => div()
            .flex()
            .flex_col()
            .mt(theme::SPACE_16)
            .border_t_1()
            .border_color(c.line)
            .children(list.iter().map(|lib| {
                let highlight = this.libraries.highlight.as_deref() == Some(lib.id.as_str());
                let confirming = this.libraries.confirm.as_deref() == Some(lib.id.as_str());
                library_row(lib, core, highlight, confirming, c, cx)
            }))
            .into_any_element(),
    };
    div()
        .flex()
        .flex_col()
        .child(actions)
        .when_some(error, |d, e| {
            d.child(div().mt(theme::SPACE_12).child(ui::error_banner(e, c)))
        })
        .children(form_panel(this, core, c, cx))
        .child(list)
        .into_any_element()
}
