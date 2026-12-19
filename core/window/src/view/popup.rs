//! Popup。画面の右上に積む透明な窓 1 つに、知らせのカードを並べる。

use gpui::{
    Context, Entity, Pixels, SharedString, Size, Subscription, TextOverflow, Window, div,
    prelude::*, px, size,
};

use crate::core::Core;
use crate::i18n::{t, tf};
use crate::shell;
use crate::theme::{self, colors};

const CARD_W: f32 = 340.;
const CARD_H: f32 = 64.;
/// カードに出す文の行数。改行で分けた行も数える。
const LINES: usize = 2;
const GAP: f32 = 8.;
/// 画面の端から窓までの間。
pub const MARGIN: Pixels = px(20.);

pub fn size_for(n: usize) -> Size<Pixels> {
    let n = n.max(1) as f32;
    size(px(CARD_W), px(CARD_H * n + GAP * (n - 1.)))
}

pub struct PopupView {
    core: Entity<Core>,
    _subs: Vec<Subscription>,
}

impl PopupView {
    pub fn new(core: Entity<Core>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let subs = vec![
            cx.observe(&core, |_, _, cx| cx.notify()),
            cx.observe_window_appearance(window, |_, _, cx| cx.notify()),
        ];
        PopupView { core, _subs: subs }
    }
}

impl Render for PopupView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let c = colors(window.appearance());
        let popups = self.core.read(cx).popups.clone();
        div()
            .flex()
            .flex_col()
            .gap(px(GAP))
            .size_full()
            .text_color(c.ink)
            .children(popups.into_iter().enumerate().map(|(i, p)| {
                let stripe = match p.level.as_str() {
                    "error" => c.danger,
                    "warn" | "warning" => c.warn,
                    _ => c.accent,
                };
                let (section, target) = (p.section, p.target.clone());
                let hover = c.hover;
                div()
                    .id(("popup", p.seq as usize))
                    .flex()
                    .flex_none()
                    .w(px(CARD_W))
                    .h(px(CARD_H))
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.core.update(cx, |core, cx| core.dismiss_popup(i, cx));
                        shell::show(section, target.clone(), cx);
                    }))
                    .child(div().flex_none().w(px(4.)).h_full().bg(stripe))
                    .child(
                        div()
                            .flex()
                            .flex_1()
                            .min_w_0()
                            .h_full()
                            .items_center()
                            .gap(theme::SPACE_8)
                            .pl(theme::SPACE_16)
                            .pr(theme::SPACE_8)
                            .rounded_r(theme::RADIUS_LG)
                            .bg(c.raised)
                            .border_t_1()
                            .border_r_1()
                            .border_b_1()
                            .border_color(c.line_strong)
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .text_size(theme::FS_CONTROL)
                                    .line_clamp(LINES)
                                    // 改行も 1 行と数えて LINES 行で切る。line_clamp だけでは折り返しの行しか数えない
                                    .text_overflow(TextOverflow::Truncate(SharedString::default()))
                                    .child(p.text.clone()),
                            )
                            .when(p.count > 1, |d| {
                                d.child(
                                    div()
                                        .flex_none()
                                        .text_size(theme::FS_META)
                                        .text_color(c.muted)
                                        .child(tf(
                                            "popup.count",
                                            &[("count", &p.count.to_string())],
                                        )),
                                )
                            })
                            .child(
                                div()
                                    .id(("popup-close", p.seq as usize))
                                    .flex()
                                    .flex_none()
                                    .items_center()
                                    .justify_center()
                                    .size(theme::H_SM)
                                    .rounded(theme::RADIUS_SM)
                                    .text_color(c.muted)
                                    .hover(move |s| s.bg(hover))
                                    .tooltip(|_, cx| cx.new(|_| Tip(t("popup.close"))).into())
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.core.update(cx, |core, cx| core.dismiss_popup(i, cx));
                                    }))
                                    .child("×"),
                            ),
                    )
            }))
    }
}

struct Tip(SharedString);

impl Render for Tip {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let c = colors(window.appearance());
        div()
            .px(theme::SPACE_8)
            .py(theme::SPACE_4)
            .rounded(theme::RADIUS_SM)
            .bg(c.raised)
            .border_1()
            .border_color(c.line_strong)
            .text_size(theme::FS_META)
            .text_color(c.ink)
            .child(self.0.clone())
    }
}
