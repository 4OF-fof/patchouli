//! 窓で使う部品。

use std::rc::Rc;
use std::sync::Arc;

use gpui::{
    App, BoxShadow, ClickEvent, Div, ElementId, FontWeight, Hsla, SharedString, Window, div, point,
    prelude::*, px, relative,
};

use crate::core::Busy;
use crate::i18n::t;
use crate::theme::{self, Colors, colors};

type OnClick = Rc<dyn Fn(&ClickEvent, &mut Window, &mut App)>;
type OnToggle = Rc<dyn Fn(&bool, &mut Window, &mut App)>;
type OnSelect = Rc<dyn Fn(&usize, &mut Window, &mut App)>;

/// 一覧の行ごとの部品の ID。
pub fn id(prefix: &str, key: &str) -> ElementId {
    ElementId::Name(SharedString::from(format!("{prefix}-{key}")))
}

/// 部品を操作できるか。
#[derive(Clone, Copy, Default)]
struct Gate {
    disabled: bool,
    busy: Busy,
}

impl Gate {
    fn dim(self) -> bool {
        self.disabled || self.busy == Busy::Slow
    }

    fn accepts(self) -> bool {
        !self.disabled && self.busy == Busy::Idle
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tone {
    Primary,
    Normal,
    Danger,
    Ghost,
}

#[derive(IntoElement)]
pub struct Button {
    id: ElementId,
    label: SharedString,
    tone: Tone,
    gate: Gate,
    small: bool,
    on_click: Option<OnClick>,
}

pub fn button(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Button {
    Button {
        id: id.into(),
        label: label.into(),
        tone: Tone::Normal,
        gate: Gate::default(),
        small: false,
        on_click: None,
    }
}

impl Button {
    /// 主要な操作。1 つの領域に 1 つだけ置く。
    pub fn primary(mut self) -> Self {
        self.tone = Tone::Primary;
        self
    }

    pub fn danger(mut self) -> Self {
        self.tone = Tone::Danger;
        self
    }

    pub fn ghost(mut self) -> Self {
        self.tone = Tone::Ghost;
        self
    }

    pub fn small(mut self) -> Self {
        self.small = true;
        self
    }

    pub fn disabled(mut self, disabled: bool) -> Self {
        self.gate.disabled = disabled;
        self
    }

    pub fn busy(mut self, busy: Busy) -> Self {
        self.gate.busy = busy;
        self
    }

    pub fn on_click(mut self, f: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static) -> Self {
        self.on_click = Some(Rc::new(f));
        self
    }
}

impl RenderOnce for Button {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        let c = colors(window.appearance());
        let clear = gpui::transparent_black();
        let (bg, fg, border) = match self.tone {
            Tone::Primary => (c.accent_strong, c.on_accent_strong, c.accent_strong),
            Tone::Normal => (clear, c.ink, c.line_strong),
            Tone::Danger => (clear, c.danger, c.danger_line),
            Tone::Ghost => (clear, c.ink_2, clear),
        };
        let primary = self.tone == Tone::Primary;
        let hover = c.hover;
        div()
            .id(self.id)
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .h(if self.small { theme::H_SM } else { theme::H_MD })
            .px(if self.small {
                theme::SPACE_8
            } else {
                theme::SPACE_12
            })
            .rounded(theme::RADIUS_MD)
            .border_1()
            .border_color(border)
            .bg(bg)
            .text_color(fg)
            .text_size(theme::FS_CONTROL)
            .font_weight(FontWeight::MEDIUM)
            .whitespace_nowrap()
            .when(self.gate.dim(), |d| d.opacity(0.5))
            .when(!self.gate.dim(), |d| {
                d.cursor_pointer()
                    .when(primary, |d| d.hover(|s| s.opacity(0.9)))
                    .when(!primary, |d| d.hover(move |s| s.bg(hover)))
            })
            .when_some(self.on_click.filter(|_| self.gate.accepts()), |d, f| {
                d.on_click(move |e, w, cx| f(e, w, cx))
            })
            .child(self.label)
    }
}

#[derive(IntoElement)]
pub struct Switch {
    id: ElementId,
    on: bool,
    gate: Gate,
    on_toggle: Option<OnToggle>,
}

pub fn switch(id: impl Into<ElementId>, on: bool) -> Switch {
    Switch {
        id: id.into(),
        on,
        gate: Gate::default(),
        on_toggle: None,
    }
}

impl Switch {
    pub fn disabled(mut self, disabled: bool) -> Self {
        self.gate.disabled = disabled;
        self
    }

    pub fn busy(mut self, busy: Busy) -> Self {
        self.gate.busy = busy;
        self
    }

    pub fn on_toggle(mut self, f: impl Fn(&bool, &mut Window, &mut App) + 'static) -> Self {
        self.on_toggle = Some(Rc::new(f));
        self
    }
}

impl RenderOnce for Switch {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        let c = colors(window.appearance());
        let on = self.on;
        div()
            .id(self.id)
            .flex()
            .flex_none()
            .items_center()
            .w(px(34.))
            .h(px(20.))
            .px(px(3.))
            .rounded_full()
            .bg(if on { c.accent } else { c.line_strong })
            .when(on, |d| d.justify_end())
            .when(self.gate.dim(), |d| d.opacity(0.5))
            .when(!self.gate.dim(), |d| d.cursor_pointer())
            .when_some(self.on_toggle.filter(|_| self.gate.accepts()), |d, f| {
                d.on_click(move |_, w, cx| f(&!on, w, cx))
            })
            .child(
                div()
                    .size(px(14.))
                    .rounded_full()
                    .bg(if on { c.paper } else { c.muted }),
            )
    }
}

#[derive(IntoElement)]
pub struct Checkbox {
    id: ElementId,
    checked: bool,
    label: SharedString,
    gate: Gate,
    on_toggle: Option<OnToggle>,
}

pub fn checkbox(
    id: impl Into<ElementId>,
    checked: bool,
    label: impl Into<SharedString>,
) -> Checkbox {
    Checkbox {
        id: id.into(),
        checked,
        label: label.into(),
        gate: Gate::default(),
        on_toggle: None,
    }
}

impl Checkbox {
    pub fn disabled(mut self, disabled: bool) -> Self {
        self.gate.disabled = disabled;
        self
    }

    pub fn busy(mut self, busy: Busy) -> Self {
        self.gate.busy = busy;
        self
    }

    pub fn on_toggle(mut self, f: impl Fn(&bool, &mut Window, &mut App) + 'static) -> Self {
        self.on_toggle = Some(Rc::new(f));
        self
    }
}

impl RenderOnce for Checkbox {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        let c = colors(window.appearance());
        let checked = self.checked;
        div()
            .id(self.id)
            .flex()
            .items_center()
            .gap(theme::SPACE_8)
            .min_h(theme::H_SM)
            .text_size(theme::FS_CONTROL)
            .text_color(c.ink)
            .when(self.gate.dim(), |d| d.opacity(0.5))
            .when(!self.gate.dim(), |d| d.cursor_pointer())
            .when_some(self.on_toggle.filter(|_| self.gate.accepts()), |d, f| {
                d.on_click(move |_, w, cx| f(&!checked, w, cx))
            })
            .child(
                div()
                    .flex()
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .size(px(16.))
                    .rounded(theme::RADIUS_SM)
                    .border_1()
                    .border_color(if checked { c.accent } else { c.line_strong })
                    .when(checked, |d| d.bg(c.accent))
                    .text_size(theme::FS_TINY)
                    .text_color(c.paper)
                    .when(checked, |d| d.child("✓")),
            )
            .child(self.label)
    }
}

/// 2〜4 個の選択肢。
#[derive(IntoElement)]
pub struct Segmented {
    id: ElementId,
    options: Vec<SharedString>,
    selected: Option<usize>,
    busy: Busy,
    on_select: Option<OnSelect>,
}

pub fn segmented(
    id: impl Into<ElementId>,
    options: Vec<SharedString>,
    selected: Option<usize>,
) -> Segmented {
    Segmented {
        id: id.into(),
        options,
        selected,
        busy: Busy::Idle,
        on_select: None,
    }
}

impl Segmented {
    pub fn busy(mut self, busy: Busy) -> Self {
        self.busy = busy;
        self
    }

    pub fn on_select(mut self, f: impl Fn(&usize, &mut Window, &mut App) + 'static) -> Self {
        self.on_select = Some(Rc::new(f));
        self
    }
}

impl RenderOnce for Segmented {
    fn render(self, window: &mut Window, _: &mut App) -> impl IntoElement {
        let c = colors(window.appearance());
        let id = self.id.clone();
        let gate = Gate {
            disabled: false,
            busy: self.busy,
        };
        div()
            .id(self.id)
            .flex()
            .flex_none()
            .h(theme::H_MD)
            .p(theme::SPACE_2)
            .gap(theme::SPACE_2)
            .rounded(theme::RADIUS_MD)
            .border_1()
            .border_color(c.line_strong)
            .when(gate.dim(), |d| d.opacity(0.5))
            .children(self.options.into_iter().enumerate().map(|(i, label)| {
                let selected = self.selected == Some(i);
                let on_select = self.on_select.clone().filter(|_| gate.accepts());
                let hover = c.hover;
                div()
                    .id(ElementId::NamedChild(
                        Arc::new(id.clone()),
                        SharedString::from(i.to_string()),
                    ))
                    .flex()
                    .items_center()
                    .px(theme::SPACE_12)
                    .rounded(theme::RADIUS_SM)
                    .text_size(theme::FS_CONTROL)
                    .whitespace_nowrap()
                    .text_color(if selected { c.accent_ink } else { c.ink_2 })
                    .when(selected, |d| {
                        d.bg(c.accent_soft).font_weight(FontWeight::MEDIUM)
                    })
                    .when(!selected && !gate.dim(), |d| {
                        d.cursor_pointer()
                            .hover(move |s| s.bg(hover))
                            .when_some(on_select, |d, f| d.on_click(move |_, w, cx| f(&i, w, cx)))
                    })
                    .child(label)
            }))
    }
}

#[derive(Clone, Copy)]
pub enum Mark {
    Neutral,
    Accent,
    Warn,
    Danger,
    Ok,
}

/// 状態の札。
pub fn badge(label: impl Into<SharedString>, mark: Mark, c: &Colors) -> Div {
    let (fg, bg, line) = match mark {
        Mark::Neutral => (c.ink_2, gpui::transparent_black(), c.line_strong),
        Mark::Accent => (c.accent_ink, c.accent_soft, c.accent_soft),
        Mark::Warn => (c.warn_ink, c.warn_bg, c.warn_line),
        Mark::Danger => (c.danger, c.danger_soft, c.danger_line),
        Mark::Ok => (c.ok, gpui::transparent_black(), c.ok.opacity(0.5)),
    };
    div()
        .flex()
        .flex_none()
        .items_center()
        .h(px(20.))
        .px(theme::SPACE_6)
        .rounded(theme::RADIUS_SM)
        .border_1()
        .border_color(line)
        .bg(bg)
        .text_size(theme::FS_TINY)
        .text_color(fg)
        .whitespace_nowrap()
        .child(label.into())
}

/// 設定の 1 行。左に名前と説明、右に操作を置く。
pub fn field(
    label: impl Into<SharedString>,
    description: Option<SharedString>,
    control: impl IntoElement,
    c: &Colors,
) -> Div {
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
                        .text_size(theme::FS_CONTROL)
                        .text_color(c.ink)
                        .child(label.into()),
                )
                .when_some(description, |d, s| {
                    d.child(div().text_size(theme::FS_META).text_color(c.muted).child(s))
                }),
        )
        .child(
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(theme::SPACE_8)
                .child(control),
        )
}

/// 節の見出し。
pub fn heading(text: impl Into<SharedString>, c: &Colors) -> Div {
    div()
        .pt(theme::SPACE_24)
        .pb(theme::SPACE_8)
        .text_size(theme::FS_META)
        .font_weight(FontWeight::MEDIUM)
        .text_color(c.ink_3)
        .child(text.into())
}

pub fn error_banner(text: impl Into<SharedString>, c: &Colors) -> Div {
    div()
        .flex()
        .items_center()
        .gap(theme::SPACE_8)
        .px(theme::SPACE_12)
        .py(theme::SPACE_8)
        .rounded(theme::RADIUS_MD)
        .border_1()
        .border_color(c.danger_line)
        .bg(c.danger_soft)
        .text_size(theme::FS_CONTROL)
        .text_color(c.danger)
        .child(div().flex_1().min_w_0().child(text.into()))
}

/// 取り消せない操作を行う前に、その行の下に出す確かめ。
pub fn confirm(
    key: &str,
    text: impl Into<SharedString>,
    submit: impl Into<SharedString>,
    busy: Busy,
    on_cancel: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    on_submit: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    c: &Colors,
) -> Div {
    div()
        .flex()
        .items_center()
        .gap(theme::SPACE_8)
        .my(theme::SPACE_8)
        .p(theme::SPACE_12)
        .rounded(theme::RADIUS_MD)
        .bg(c.danger_soft)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .text_size(theme::FS_CONTROL)
                .child(text.into()),
        )
        .child(
            button(id("confirm-cancel", key), t("common.cancel"))
                .small()
                .ghost()
                .on_click(on_cancel),
        )
        .child(
            button(id("confirm-submit", key), submit)
                .small()
                .danger()
                .busy(busy)
                .on_click(on_submit),
        )
}

pub fn empty(text: impl Into<SharedString>, c: &Colors) -> Div {
    div()
        .flex()
        .items_center()
        .justify_center()
        .py(theme::SPACE_32)
        .text_size(theme::FS_CONTROL)
        .text_color(c.muted)
        .child(text.into())
}

pub fn note(text: impl Into<SharedString>, c: &Colors) -> Div {
    div()
        .text_size(theme::FS_META)
        .text_color(c.muted)
        .child(text.into())
}

/// 進み具合の棒。分からなければ全体を薄く塗る。
pub fn progress(fraction: Option<f32>, c: &Colors) -> Div {
    let bar = match fraction {
        Some(f) => div()
            .h_full()
            .w(relative(f.clamp(0.0, 1.0)))
            .rounded_full()
            .bg(c.accent),
        None => div().h_full().w_full().rounded_full().bg(c.accent_soft),
    };
    div()
        .w_full()
        .h(px(4.))
        .rounded_full()
        .bg(c.line)
        .child(bar)
}

pub fn shadow(color: Hsla) -> Vec<BoxShadow> {
    vec![BoxShadow {
        color,
        offset: point(px(0.), px(8.)),
        blur_radius: px(24.),
        spread_radius: px(0.),
        inset: false,
    }]
}

/// 一覧の行。区切りは `--line`。
pub fn row(c: &Colors) -> Div {
    div()
        .flex()
        .items_center()
        .gap(theme::SPACE_12)
        .min_h(theme::H_LG)
        .py(theme::SPACE_8)
        .border_b_1()
        .border_color(c.line)
}
