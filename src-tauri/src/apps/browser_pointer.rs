// SPDX-License-Identifier: MIT
//! An agent's cursor over a Browser tab's page. The page is a native view, so the web cursor
//! (`src/features/presence/components/agent-cursors.tsx`) can't draw over it; the web cursor still
//! decides where the cursor goes and sends that here ([`PointerView`]), and the tab's native overlay
//! (`crate::browser::pointer`) draws it. This module is the part with no platform in it: the curve
//! and easing the web cursor moves along, the colour, and where the bubble sits, so both draw the
//! same motion.
use base64::Engine as _;
use serde::Deserialize;

/// What the web cursor sends for one agent over a Browser tab: the point (relative to the tab,
/// top-left CSS px), how long the move there takes, and the agent's look.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PointerView {
    pub session: String,
    pub x: f64,
    pub y: f64,
    /// The move's length in ms; 0 jumps.
    pub ms: u32,
    pub name: String,
    /// A CSS colour: `#rgb`, `#rrggbb`, `rgb(...)` or `rgba(...)`.
    pub color: String,
    /// The face as a PNG data URL.
    pub face: Option<String>,
    /// The agent's latest message to the person, once the cursor settled.
    pub bubble: Option<String>,
    /// A press is landing: the ring shows.
    #[serde(default)]
    pub pressing: bool,
    /// Idle: the cursor fades out.
    #[serde(default)]
    pub faded: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// The control point of the curve from `from` to `to`: a fifth of the reach to the side a right
/// hand sweeps, as the web cursor bends.
fn control(from: Point, to: Point) -> Point {
    let (dx, dy) = (to.x - from.x, to.y - from.y);
    let d = dx.hypot(dy);
    let n = if d == 0.0 { 1.0 } else { d };
    let bow = d * 0.2;
    Point {
        x: (from.x + to.x) / 2.0 - dy / n * bow,
        y: (from.y + to.y) / 2.0 + dx / n * bow,
    }
}

/// The point at `t` (0 to 1) along the curve from `from` to `to`.
pub fn on_curve(from: Point, to: Point, t: f64) -> Point {
    let c = control(from, to);
    let u = 1.0 - t;
    Point {
        x: u * u * from.x + 2.0 * u * t * c.x + t * t * to.x,
        y: u * u * from.y + 2.0 * u * t * c.y + t * t * to.y,
    }
}

/// The web cursor's easing, `cubic-bezier(0.3, 0.1, 0.2, 1)`: a quick start, a long gentle
/// landing. `t` is the time fraction; the answer is the progress fraction.
pub fn ease(t: f64) -> f64 {
    const X1: f64 = 0.3;
    const Y1: f64 = 0.1;
    const X2: f64 = 0.2;
    const Y2: f64 = 1.0;
    let t = t.clamp(0.0, 1.0);
    let bez = |s: f64, a: f64, b: f64| {
        3.0 * (1.0 - s).powi(2) * s * a + 3.0 * (1.0 - s) * s * s * b + s.powi(3)
    };
    let dbez = |s: f64, a: f64, b: f64| {
        3.0 * (1.0 - s).powi(2) * a + 6.0 * (1.0 - s) * s * (b - a) + 3.0 * s * s * (1.0 - b)
    };
    // The curve's parameter whose x is `t`: Newton's method, then bisection if it stalls.
    let mut s = t;
    for _ in 0..8 {
        let x = bez(s, X1, X2) - t;
        let d = dbez(s, X1, X2);
        if x.abs() < 1e-6 {
            return bez(s, Y1, Y2);
        }
        if d.abs() < 1e-6 {
            break;
        }
        s = (s - x / d).clamp(0.0, 1.0);
    }
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..40 {
        s = (lo + hi) / 2.0;
        if bez(s, X1, X2) < t {
            lo = s;
        } else {
            hi = s;
        }
    }
    bez(s, Y1, Y2)
}

/// Where the cursor is `elapsed` ms into a move of `ms` from `from` to `to`.
pub fn at(from: Point, to: Point, ms: u32, elapsed: f64) -> Point {
    if ms == 0 || elapsed >= ms as f64 {
        return to;
    }
    on_curve(from, to, ease(elapsed / ms as f64))
}

/// A CSS colour's red, green, blue (0 to 1) and alpha; the focus blue when it can't be read.
pub fn rgba(css: &str) -> [f64; 4] {
    const FALLBACK: [f64; 4] = [0.23, 0.51, 0.96, 1.0];
    let css = css.trim();
    if let Some(hex) = css.strip_prefix('#') {
        let digits: Vec<u8> = hex
            .chars()
            .filter_map(|c| c.to_digit(16).map(|d| d as u8))
            .collect();
        if digits.len() != hex.len() {
            return FALLBACK;
        }
        let (r, g, b) = match digits.as_slice() {
            [r, g, b] => (r * 17, g * 17, b * 17),
            [r1, r2, g1, g2, b1, b2] => (r1 * 16 + r2, g1 * 16 + g2, b1 * 16 + b2),
            _ => return FALLBACK,
        };
        return [r as f64 / 255.0, g as f64 / 255.0, b as f64 / 255.0, 1.0];
    }
    let inner = css
        .strip_prefix("rgba(")
        .or_else(|| css.strip_prefix("rgb("))
        .and_then(|s| s.strip_suffix(')'));
    let Some(inner) = inner else { return FALLBACK };
    let parts: Vec<f64> = inner
        .split([',', ' ', '/'])
        .filter(|p| !str::is_empty(p))
        .filter_map(|p| Result::ok(str::parse(str::trim(p))))
        .collect();
    match parts.as_slice() {
        [r, g, b] => [r / 255.0, g / 255.0, b / 255.0, 1.0],
        [r, g, b, a] => [r / 255.0, g / 255.0, b / 255.0, a.clamp(0.0, 1.0)],
        _ => FALLBACK,
    }
}

/// The bubble's box beside a cursor at `tip`, inside a tab `w` by `h`: at most 240 wide and never
/// wider than the tab allows, 14 px right of the tip and 36 below, kept 4 px inside the edges
/// (the web cursor's rule). `(left, top, width)`.
pub fn bubble_box(tip: Point, w: f64, h: f64) -> (f64, f64, f64) {
    let width = (w - 8.0).min(240.0).max(80.0);
    let left = (tip.x + 14.0).min(w - width - 4.0).max(4.0);
    let top = (tip.y + 36.0).min(h - 72.0).max(4.0);
    (left, top, width)
}

/// A face's PNG bytes from its data URL; none for anything but a base64 PNG.
pub fn face_png(data_url: &str) -> Option<Vec<u8>> {
    let b64 = data_url.strip_prefix("data:image/png;base64,")?;
    Result::ok(base64::engine::general_purpose::STANDARD.decode(b64))
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: Point = Point { x: 0.0, y: 0.0 };
    const B: Point = Point { x: 100.0, y: 0.0 };

    #[test]
    fn the_curve_starts_and_ends_on_its_points_and_bows_to_the_side() {
        assert_eq!(on_curve(A, B, 0.0), A);
        assert_eq!(on_curve(A, B, 1.0), B);
        let mid = on_curve(A, B, 0.5);
        assert!((mid.x - 50.0).abs() < 1e-9);
        // A fifth of the reach, halved at the middle of a quadratic: 10 px to the side.
        assert!((mid.y - 10.0).abs() < 1e-9);
    }

    #[test]
    fn the_easing_starts_quick_lands_gently_and_keeps_its_ends() {
        assert!(ease(0.0).abs() < 1e-6);
        assert!((ease(1.0) - 1.0).abs() < 1e-6);
        assert!(ease(0.5) > 0.6, "{}", ease(0.5));
        let mut last = 0.0;
        for i in 1..=20 {
            let e = ease(i as f64 / 20.0);
            assert!(e >= last);
            last = e;
        }
    }

    #[test]
    fn a_move_of_no_time_jumps() {
        assert_eq!(at(A, B, 0, 0.0), B);
        assert_eq!(at(A, B, 300, 400.0), B);
        assert_eq!(at(A, B, 300, 0.0), A);
    }

    #[test]
    fn colours_read_from_hex_and_rgb_else_the_focus_blue() {
        assert_eq!(rgba("#fff"), [1.0, 1.0, 1.0, 1.0]);
        assert_eq!(rgba("#ff0000"), [1.0, 0.0, 0.0, 1.0]);
        assert_eq!(rgba("rgb(0, 255, 0)"), [0.0, 1.0, 0.0, 1.0]);
        assert_eq!(rgba("rgba(0 0 255 / 0.5)"), [0.0, 0.0, 1.0, 0.5]);
        assert_eq!(rgba("oklch(0.5 0.1 200)"), [0.23, 0.51, 0.96, 1.0]);
        assert_eq!(rgba("#zzz"), [0.23, 0.51, 0.96, 1.0]);
    }

    #[test]
    fn the_bubble_stays_inside_even_a_narrow_tab() {
        assert_eq!(
            bubble_box(Point { x: 50.0, y: 50.0 }, 800.0, 600.0),
            (64.0, 86.0, 240.0)
        );
        let (left, top, width) = bubble_box(Point { x: 190.0, y: 590.0 }, 200.0, 600.0);
        assert!(left >= 4.0 && left + width <= 196.0, "{left} {width}");
        assert_eq!(top, 528.0);
    }

    #[test]
    fn a_face_is_a_png_data_url() {
        assert_eq!(face_png("data:image/png;base64,AAEC"), Some(vec![0, 1, 2]));
        assert_eq!(face_png("data:image/svg+xml;base64,AAEC"), None);
    }

    #[test]
    fn the_view_reads_from_the_web_cursor() {
        let v: PointerView = serde_json::from_value(serde_json::json!({
            "session": "s", "x": 1, "y": 2, "ms": 300, "name": "Ada", "color": "#fff",
            "face": null, "bubble": "On it"
        }))
        .unwrap();
        assert_eq!((v.pressing, v.faded, v.ms), (false, false, 300));
    }
}
