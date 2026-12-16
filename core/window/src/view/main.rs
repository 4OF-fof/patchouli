//! 本体の窓。左の一覧で所を切り替え、右に所の中身を出す。コアにつながっていなければその状態を出す。

use gpui::{
    AnyElement, Context, Entity, FontWeight, IntoElement, Render, SharedString, Subscription,
    Window, div, prelude::*,
};
use serde_json::Value;

use crate::core::{Core, Link, Section};
use crate::i18n::{t, tf};
use crate::theme::{self, Colors, colors};
use crate::ui::{self, button};

use super::{ai, clients, libraries, plugins, settings, work};

pub struct MainView {
    pub core: Entity<Core>,
    pub(super) libraries: libraries::State,
    pub(super) clients: clients::State,
    pub(super) plugins: plugins::State,
    pub(super) settings: settings::State,
    _subs: Vec<Subscription>,
}

impl MainView {
    pub fn new(core: Entity<Core>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let mut subs = vec![
            cx.observe(&core, |this, _, cx| {
                this.keep_details(cx);
                cx.notify();
            }),
            cx.observe_window_appearance(window, |_, _, cx| cx.notify()),
        ];
        let libraries = libraries::State::new(&mut subs, window, cx);
        let plugins = plugins::State::new();
        let settings = settings::State::new(&core, &mut subs, window, cx);
        MainView {
            core,
            libraries,
            clients: clients::State::default(),
            plugins,
            settings,
            _subs: subs,
        }
    }

    /// 開いている項目の記録とログを、コアの知らせに合わせて読み直す。
    fn keep_details(&self, cx: &mut Context<Self>) {
        match self.core.read(cx).section {
            Section::Clients => self.clients.keep(&self.core, cx),
            Section::Plugins => self.plugins.keep(&self.core, cx),
            _ => {}
        }
    }

    /// `ui::confirm` で確かめた操作を送る。確かめは済むまで出しておき、済んだら閉じる。
    /// confirm は、確かめている項目を持つ欄。
    pub(super) fn confirmed(
        &mut self,
        section: Section,
        busy: String,
        method: &str,
        params: Value,
        confirm: fn(&mut MainView) -> &mut Option<String>,
        cx: &mut Context<Self>,
    ) {
        let asked = confirm(self).clone();
        let task = self
            .core
            .update(cx, |core, cx| core.act(section, busy, method, params, cx));
        cx.spawn(async move |this, cx| {
            task.await;
            this.update(cx, |this, cx| {
                let now = confirm(this);
                if *now == asked {
                    *now = None;
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    /// コアの `window.open` の target。所ごとに、対象の項目を選ぶ。
    pub fn focus_target(&mut self, target: Option<String>, _: &mut Window, cx: &mut Context<Self>) {
        let Some(target) = target else { return };
        match self.core.read(cx).section {
            Section::Clients => self.clients.select(target, &self.core, cx),
            Section::Plugins => self.plugins.expand(target),
            Section::Libraries => self.libraries.highlight = Some(target),
            _ => {}
        }
        cx.notify();
    }

    fn sidebar(&self, core: &Core, c: &Colors, cx: &Context<Self>) -> impl IntoElement + use<> {
        let items = Section::ALL.into_iter().map(|s| {
            let selected = core.section == s;
            let hover = c.hover;
            div()
                .id(s.key())
                .flex()
                .items_center()
                .h(theme::H_MD)
                .px(theme::SPACE_12)
                .rounded(theme::RADIUS_MD)
                .text_size(theme::FS_CONTROL)
                .text_color(if selected { c.accent_ink } else { c.ink_2 })
                .when(selected, |d| {
                    d.bg(c.accent_soft).font_weight(FontWeight::MEDIUM)
                })
                .when(!selected, |d| {
                    d.cursor_pointer()
                        .hover(move |st| st.bg(hover))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.core.update(cx, |core, cx| core.select(s, cx));
                        }))
                })
                .child(t(&format!("nav.{}", s.key())))
        });
        div()
            .flex()
            .flex_col()
            .flex_none()
            .w(theme::W_SIDEBAR)
            .h_full()
            .bg(c.side)
            .border_r_1()
            .border_color(c.line)
            .p(theme::SPACE_12)
            .gap(theme::SPACE_2)
            .child(
                div()
                    .px(theme::SPACE_12)
                    .pt(theme::SPACE_8)
                    .pb(theme::SPACE_16)
                    .text_size(theme::FS_TITLE)
                    .font_weight(FontWeight::BOLD)
                    .text_color(c.ink)
                    .child(t("app.title")),
            )
            .children(items)
            .child(div().flex_1())
            .when_some(core.version.clone(), |d, v| {
                d.child(
                    div()
                        .px(theme::SPACE_12)
                        .text_size(theme::FS_META)
                        .text_color(c.muted)
                        .child(tf("app.version", &[("version", &v)])),
                )
            })
    }

    fn link_state(&self, core: &Core, c: &Colors, cx: &Context<Self>) -> Option<AnyElement> {
        let (title, detail, action): (SharedString, Option<SharedString>, Option<SharedString>) =
            match &core.link {
                Link::Ready => return None,
                Link::Connecting => (t("link.connecting"), None, None),
                Link::Lost => (t("link.lost"), None, Some(t("link.restart"))),
                Link::Failed(e) => (t("link.failed"), Some(e.clone()), Some(t("link.retry"))),
            };
        Some(
            div()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(theme::SPACE_12)
                .size_full()
                .child(
                    div()
                        .text_size(theme::FS_TITLE)
                        .font_weight(FontWeight::BOLD)
                        .text_color(c.ink)
                        .child(title),
                )
                .when_some(detail, |d, s| {
                    d.child(
                        div()
                            .max_w(gpui::px(480.))
                            .text_size(theme::FS_CONTROL)
                            .text_color(c.ink_2)
                            .child(s),
                    )
                })
                .when_some(action, |d, label| {
                    d.child(
                        button("restart-core", label)
                            .primary()
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.core.update(cx, |core, cx| core.connect(cx));
                            })),
                    )
                })
                .into_any_element(),
        )
    }

    fn section(
        &mut self,
        core: &Core,
        c: &'static Colors,
        window: &mut Window,
        cx: &Context<Self>,
    ) -> AnyElement {
        match core.section {
            Section::Libraries => libraries::render(self, core, c, window, cx),
            Section::Work => work::render(self, core, c, cx),
            Section::Clients => clients::render(self, core, c, cx),
            Section::Plugins => plugins::render(self, core, c, window, cx),
            Section::Ai => ai::render(self, core, c, cx),
            Section::Settings => settings::render(self, core, c, cx),
        }
    }

    fn quit_dialog(
        &self,
        pending: u64,
        c: &Colors,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let n = pending.to_string();
        div()
            .absolute()
            .inset_0()
            .flex()
            .items_center()
            .justify_center()
            .bg(c.scrim)
            .child(
                div()
                    .id("quit-dialog")
                    .occlude()
                    .flex()
                    .flex_col()
                    .gap(theme::SPACE_12)
                    .w(gpui::px(440.))
                    .p(theme::SPACE_24)
                    .rounded(theme::RADIUS_DIALOG)
                    .bg(c.raised)
                    .border_1()
                    .border_color(c.line_strong)
                    .shadow(ui::shadow(c.shadow))
                    .child(
                        div()
                            .text_size(theme::FS_TITLE)
                            .font_weight(FontWeight::BOLD)
                            .child(t("quit.title")),
                    )
                    .child(
                        div()
                            .text_size(theme::FS_BODY)
                            .text_color(c.ink_2)
                            .child(tf("quit.body", &[("count", &n)])),
                    )
                    .child(
                        div()
                            .flex()
                            .justify_end()
                            .gap(theme::SPACE_8)
                            .pt(theme::SPACE_8)
                            .child(button("quit-cancel", t("quit.cancel")).ghost().on_click(
                                cx.listener(|this, _, _, cx| {
                                    this.core.update(cx, |core, cx| core.cancel_quit(cx));
                                }),
                            ))
                            .child(button("quit-stop", t("quit.stop")).danger().on_click(
                                cx.listener(|this, _, _, cx| {
                                    this.core.update(cx, |core, cx| core.quit("stop", cx));
                                }),
                            ))
                            .child(button("quit-wait", t("quit.wait")).primary().on_click(
                                cx.listener(|this, _, _, cx| {
                                    this.core.update(cx, |core, cx| core.quit("wait", cx));
                                }),
                            )),
                    ),
            )
    }
}

impl Render for MainView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let c = colors(window.appearance());
        let entity = self.core.clone();
        let core = entity.read(cx);
        let section = core.section;
        let pending = core.quit_pending;
        let waiting = core.quitting;
        let sidebar = self.sidebar(core, c, cx);
        let body = match self.link_state(core, c, cx) {
            Some(state) => state,
            None => self.section(core, c, window, cx),
        };
        // アプリの所は、一覧と詳細が自分でスクロールする。
        let split = section == Section::Clients && core.ready();
        let reload = core.ready().then(|| {
            button("reload", t("common.reload"))
                .ghost()
                .small()
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.core.update(cx, |core, cx| core.reload(section, cx));
                }))
        });
        div()
            .relative()
            .flex()
            .size_full()
            .bg(c.paper)
            .text_color(c.ink)
            .text_size(theme::FS_BODY)
            .child(sidebar)
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .flex_none()
                            .h(theme::H_LG)
                            .mt(theme::SPACE_16)
                            .px(theme::PAD_PAGE)
                            .child(
                                div()
                                    .text_size(theme::FS_DISPLAY)
                                    .font_weight(FontWeight::BOLD)
                                    .child(t(&format!("nav.{}", section.key()))),
                            )
                            .children(reload),
                    )
                    .when(waiting, |d| {
                        d.child(
                            div()
                                .px(theme::PAD_PAGE)
                                .pt(theme::SPACE_8)
                                .child(ui::note(t("quit.waiting"), c)),
                        )
                    })
                    .child(
                        div()
                            .id("section-body")
                            .flex_1()
                            .min_h_0()
                            .px(theme::PAD_PAGE)
                            .when(!split, |d| d.overflow_y_scroll().pb(theme::SPACE_32))
                            .child(body),
                    ),
            )
            .when_some(pending, |d, n| d.child(self.quit_dialog(n, c, cx)))
    }
}
