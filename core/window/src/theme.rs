//! 配色と寸法。値は `docs/design.md` と `app/packages/ui/tokens.css` のトークンに合わせ、
//! 派生する色は tokens.css と同じく `color-mix(in oklch, …)` の計算で作る。

use std::sync::LazyLock;

use gpui::{Hsla, Pixels, Rgba, WindowAppearance, px};

#[derive(Clone, Copy)]
struct Oklch {
    l: f32,
    c: f32,
    h: f32,
    a: f32,
}

const fn ok(l: f32, c: f32, h: f32) -> Oklch {
    Oklch { l, c, h, a: 1.0 }
}

const CLEAR: Oklch = Oklch {
    l: 0.0,
    c: 0.0,
    h: 0.0,
    a: 0.0,
};

/// `color-mix(in oklch, a p, b)`。色相のない色（彩度 0）は相手の色相に合わせ、透明との混合は不透明度だけを変える。
fn mix(a: Oklch, p: f32, b: Oklch) -> Oklch {
    let q = 1.0 - p;
    let alpha = a.a * p + b.a * q;
    if alpha <= 0.0 {
        return CLEAR;
    }
    let (wa, wb) = (a.a * p / alpha, b.a * q / alpha);
    let h = if a.c < 1e-4 || a.a == 0.0 {
        b.h
    } else if b.c < 1e-4 || b.a == 0.0 {
        a.h
    } else {
        let mut d = b.h - a.h;
        if d > 180.0 {
            d -= 360.0;
        } else if d < -180.0 {
            d += 360.0;
        }
        (a.h + d * q).rem_euclid(360.0)
    };
    Oklch {
        l: a.l * wa + b.l * wb,
        c: a.c * wa + b.c * wb,
        h,
        a: alpha,
    }
}

fn hsla(c: Oklch) -> Hsla {
    let (sin, cos) = c.h.to_radians().sin_cos();
    let (la, lb) = (c.c * cos, c.c * sin);
    let l_ = c.l + 0.396_337_78 * la + 0.215_803_76 * lb;
    let m_ = c.l - 0.105_561_346 * la - 0.063_854_17 * lb;
    let s_ = c.l - 0.089_484_18 * la - 1.291_485_5 * lb;
    let (l, m, s) = (l_.powi(3), m_.powi(3), s_.powi(3));
    let r = 4.076_741_7 * l - 3.307_711_6 * m + 0.230_969_94 * s;
    let g = -1.268_438 * l + 2.609_757_4 * m - 0.341_319_38 * s;
    let b = -0.004_196_086_3 * l - 0.703_418_6 * m + 1.707_614_7 * s;
    let gamma = |x: f32| {
        let x = x.clamp(0.0, 1.0);
        if x <= 0.003_130_8 {
            12.92 * x
        } else {
            1.055 * x.powf(1.0 / 2.4) - 0.055
        }
    };
    Rgba {
        r: gamma(r),
        g: gamma(g),
        b: gamma(b),
        a: c.a,
    }
    .into()
}

fn alpha(c: Oklch, a: f32) -> Oklch {
    Oklch { a, ..c }
}

pub struct Colors {
    pub side: Hsla,
    pub paper: Hsla,
    pub card: Hsla,
    pub line: Hsla,
    pub ink: Hsla,
    pub ink_2: Hsla,
    pub ink_3: Hsla,
    pub muted: Hsla,
    pub faint: Hsla,
    pub line_strong: Hsla,
    pub hover: Hsla,
    pub raised: Hsla,
    pub accent: Hsla,
    pub accent_soft: Hsla,
    pub accent_ink: Hsla,
    pub accent_strong: Hsla,
    pub on_accent_strong: Hsla,
    pub warn: Hsla,
    pub warn_line: Hsla,
    pub warn_bg: Hsla,
    pub warn_ink: Hsla,
    pub danger: Hsla,
    pub danger_soft: Hsla,
    pub danger_line: Hsla,
    pub ok: Hsla,
    pub scrim: Hsla,
    pub shadow: Hsla,
}

struct Base {
    side: Oklch,
    paper: Oklch,
    card: Oklch,
    line: Oklch,
    ink: Oklch,
    muted: Oklch,
    accent: Oklch,
    warn: Oklch,
    danger: Oklch,
    ok: Oklch,
}

const DARK: Base = Base {
    side: ok(0.218, 0.0, 0.0),
    paper: ok(0.239, 0.0, 0.0),
    card: ok(0.269, 0.0, 0.0),
    line: ok(0.285, 0.0, 0.0),
    ink: ok(0.925, 0.0, 0.0),
    muted: ok(0.676, 0.0, 0.0),
    accent: ok(0.673, 0.035, 235.0),
    warn: ok(0.68, 0.075, 54.0),
    danger: ok(0.69, 0.13, 25.0),
    ok: ok(0.665, 0.09, 155.0),
};

const LIGHT: Base = Base {
    side: ok(0.965, 0.0, 0.0),
    paper: ok(0.99, 0.0, 0.0),
    card: ok(0.935, 0.0, 0.0),
    line: ok(0.92, 0.0, 0.0),
    ink: ok(0.307, 0.0, 0.0),
    muted: ok(0.523, 0.0, 0.0),
    accent: ok(0.52, 0.045, 235.0),
    warn: ok(0.529, 0.09, 55.0),
    danger: ok(0.54, 0.15, 25.0),
    ok: ok(0.508, 0.11, 155.0),
};

fn build(b: &Base, dark: bool) -> Colors {
    let pick = |d: f32, l: f32| if dark { d } else { l };
    let accent_strong = if dark {
        mix(b.accent, 0.57, b.paper)
    } else {
        b.accent
    };
    Colors {
        side: hsla(b.side),
        paper: hsla(b.paper),
        card: hsla(b.card),
        line: hsla(b.line),
        ink: hsla(b.ink),
        ink_2: hsla(mix(b.ink, 0.72, b.muted)),
        ink_3: hsla(mix(b.ink, 0.30, b.muted)),
        muted: hsla(b.muted),
        faint: hsla(mix(b.muted, 0.66, b.paper)),
        line_strong: hsla(mix(b.line, 0.88, b.ink)),
        hover: hsla(alpha(b.ink, pick(0.06, 0.05))),
        raised: hsla(if dark { b.card } else { b.paper }),
        accent: hsla(b.accent),
        accent_soft: hsla(alpha(b.accent, pick(0.18, 0.12))),
        accent_ink: hsla(mix(b.accent, 0.37, b.ink)),
        accent_strong: hsla(accent_strong),
        on_accent_strong: hsla(if dark { b.ink } else { b.paper }),
        warn: hsla(b.warn),
        warn_line: hsla(mix(b.warn, 0.50, b.paper)),
        warn_bg: hsla(alpha(b.warn, pick(0.14, 0.10))),
        warn_ink: hsla(mix(b.warn, 0.36, b.ink)),
        danger: hsla(b.danger),
        danger_soft: hsla(alpha(b.danger, 0.12)),
        danger_line: hsla(alpha(b.danger, pick(0.45, 0.35))),
        ok: hsla(b.ok),
        scrim: if dark {
            Rgba {
                r: 10.0 / 255.0,
                g: 10.0 / 255.0,
                b: 10.0 / 255.0,
                a: 0.62,
            }
            .into()
        } else {
            Rgba {
                r: 0.0,
                g: 0.0,
                b: 0.0,
                a: 0.3,
            }
            .into()
        },
        shadow: Rgba {
            r: 0.0,
            g: 0.0,
            b: 0.0,
            a: pick(0.5, 0.12),
        }
        .into(),
    }
}

static DARK_COLORS: LazyLock<Colors> = LazyLock::new(|| build(&DARK, true));
static LIGHT_COLORS: LazyLock<Colors> = LazyLock::new(|| build(&LIGHT, false));

/// OS のライトとダークに合わせた配色。
pub fn colors(appearance: WindowAppearance) -> &'static Colors {
    match appearance {
        WindowAppearance::Dark | WindowAppearance::VibrantDark => &DARK_COLORS,
        _ => &LIGHT_COLORS,
    }
}

pub const FS_TINY: Pixels = px(11.);
pub const FS_META: Pixels = px(12.);
pub const FS_CONTROL: Pixels = px(13.);
pub const FS_BODY: Pixels = px(14.);
pub const FS_TITLE: Pixels = px(15.);
pub const FS_DISPLAY: Pixels = px(22.);

pub const SPACE_2: Pixels = px(2.);
pub const SPACE_4: Pixels = px(4.);
pub const SPACE_6: Pixels = px(6.);
pub const SPACE_8: Pixels = px(8.);
pub const SPACE_12: Pixels = px(12.);
pub const SPACE_16: Pixels = px(16.);
pub const SPACE_24: Pixels = px(24.);
pub const SPACE_32: Pixels = px(32.);

pub const H_SM: Pixels = px(24.);
pub const H_MD: Pixels = px(30.);
pub const H_LG: Pixels = px(40.);

pub const RADIUS_SM: Pixels = px(4.);
pub const RADIUS_MD: Pixels = px(6.);
pub const RADIUS_LG: Pixels = px(10.);
pub const RADIUS_DIALOG: Pixels = px(12.);

pub const PAD_PAGE: Pixels = px(24.);
pub const W_SIDEBAR: Pixels = px(240.);
