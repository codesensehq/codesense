// SPDX-License-Identifier: MIT
//! An agent's cursor drawn over a Browser tab's page, in the tab's click-through overlay. The web
//! cursor decides where it goes ([`PointerView`]); this draws the same look and motion natively: the
//! pointer, the agent's face and name on its tag, the ring of a press, and the bubble once it
//! settles, moving along the web cursor's curve and easing (`crate::apps::browser_pointer`).
//! Main thread only.
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::Instant;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSBezierPath, NSColor, NSFont, NSFontAttributeName,
    NSForegroundColorAttributeName, NSImage, NSStringDrawing, NSView,
};
use objc2_foundation::{NSData, NSDictionary, NSPoint, NSRect, NSSize, NSString};

use crate::apps::browser_pointer::{at, bubble_box, face_png, rgba, Point, PointerView};

/// How long a press's ring grows and fades, and how long its squeeze takes.
const RING_MS: f64 = 250.0;
const SQUEEZE_MS: f64 = 100.0;
/// How long an idle cursor takes to fade out, and the bubble to fade in.
const FADE_MS: f64 = 600.0;
const BUBBLE_IN_MS: f64 = 200.0;
/// The face on the cursor's tag (C13).
const FACE_PX: f64 = 22.0;

/// One agent's cursor over a tab.
struct Drawn {
    from: Point,
    to: Point,
    start: Instant,
    ms: u32,
    name: String,
    color: [f64; 4],
    face: Option<Retained<NSImage>>,
    face_url: Option<String>,
    bubble: Option<String>,
    settled_at: Option<Instant>,
    press_at: Option<Instant>,
    fade_at: Option<Instant>,
}

impl Drawn {
    fn tip(&self, now: Instant) -> Point {
        let elapsed = now.duration_since(self.start).as_secs_f64() * 1000.0;
        at(self.from, self.to, self.ms, elapsed)
    }

    fn moving(&self, now: Instant) -> bool {
        (now.duration_since(self.start).as_secs_f64() * 1000.0) < self.ms as f64
    }

    /// Whether anything about it still changes on screen.
    fn animating(&self, now: Instant) -> bool {
        let since = |t: Option<Instant>, ms: f64| {
            t.is_some_and(|t| now.duration_since(t).as_secs_f64() * 1000.0 < ms)
        };
        self.moving(now)
            || since(self.press_at, RING_MS)
            || since(self.fade_at, FADE_MS)
            || since(self.settled_at, BUBBLE_IN_MS)
    }
}

pub struct PointerIvars {
    drawn: RefCell<HashMap<String, Drawn>>,
}

define_class!(
    /// The cursors over one tab's page: flipped, so it draws in the page's own top-left CSS px,
    /// and never the target of a click.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = PointerIvars]
    #[name = "CodeSenseAgentPointer"]
    pub struct AgentPointerView;

    impl AgentPointerView {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(hitTest:))]
        fn hit_test(&self, _point: NSPoint) -> *mut NSView {
            std::ptr::null_mut()
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _dirty: NSRect) {
            let bounds = self.bounds();
            let now = Instant::now();
            for drawn in self.ivars().drawn.borrow().values() {
                draw(drawn, bounds.size, now);
            }
        }
    }
);

impl AgentPointerView {
    fn new(mtm: MainThreadMarker, frame: NSRect) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(PointerIvars {
            drawn: RefCell::new(HashMap::new()),
        });
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        view.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        view
    }
}

thread_local! {
    /// Each tab's cursor view, by tile key.
    static VIEWS: RefCell<HashMap<String, Retained<AgentPointerView>>> = RefCell::new(HashMap::new());
}

/// Runs `f` on this thread's views, through a `LocalKey::with` the X1 census can resolve.
fn with_views<R>(f: impl FnOnce(&RefCell<HashMap<String, Retained<AgentPointerView>>>) -> R) -> R {
    std::thread::LocalKey::with(&VIEWS, f)
}

/// The cursor view over `key`'s page, made in its overlay the first time.
fn view_of(key: &str) -> Option<Retained<AgentPointerView>> {
    let mtm = MainThreadMarker::new()?;
    let overlay = super::engine::overlay(key)?;
    let found = with_views(|v| v.borrow().get(key).cloned());
    if let Some(view) = found {
        // A tab moved to another window has a new overlay: move the view with it.
        if unsafe { view.superview() }.as_deref() != Some(&*overlay.view) {
            view.removeFromSuperview();
            view.setFrame(overlay.view.bounds());
            overlay.view.addSubview(&view);
        }
        return Some(view);
    }
    let view = AgentPointerView::new(mtm, overlay.view.bounds());
    overlay.view.addSubview(&view);
    with_views(|v| v.borrow_mut().insert(key.to_string(), view.clone()));
    Some(view)
}

fn image_of(png: &[u8]) -> Option<Retained<NSImage>> {
    let data = NSData::with_bytes(png);
    NSImage::initWithData(NSImage::alloc(), &data)
}

/// Shows `session`'s cursor over `key` as `view` says, or takes it off (`None`). Returns whether
/// it still animates, so the caller keeps redrawing.
pub fn show(key: &str, session: &str, view: Option<PointerView>) -> bool {
    let Some(pointer) = view_of(key) else {
        return false;
    };
    let now = Instant::now();
    {
        let mut drawn = pointer.ivars().drawn.borrow_mut();
        match view {
            None => {
                drawn.remove(session);
            }
            Some(v) => {
                let to = Point { x: v.x, y: v.y };
                let entry = drawn.entry(session.to_string());
                let d = entry.or_insert_with(|| Drawn {
                    from: to,
                    to,
                    start: now,
                    ms: 0,
                    name: std::string::String::new(),
                    color: [0.0; 4],
                    face: None,
                    face_url: None,
                    bubble: None,
                    settled_at: None,
                    press_at: None,
                    fade_at: None,
                });
                if d.to != to {
                    // From where it is drawn now, even mid-move, so it never jumps.
                    d.from = d.tip(now);
                    d.to = to;
                    d.start = now;
                    d.ms = v.ms;
                }
                if v.face != d.face_url {
                    d.face = v
                        .face
                        .as_deref()
                        .and_then(face_png)
                        .and_then(|png| image_of(&png));
                    d.face_url = v.face.clone();
                }
                d.name = v.name;
                d.color = rgba(&v.color);
                if v.bubble.is_some() && d.bubble.is_none() {
                    d.settled_at = Some(now);
                }
                d.bubble = v.bubble;
                if v.pressing
                    && d.press_at
                        .is_none_or(|t| now.duration_since(t).as_secs_f64() * 1000.0 > RING_MS)
                {
                    d.press_at = Some(now);
                }
                if !v.pressing {
                    d.press_at = d
                        .press_at
                        .filter(|t| now.duration_since(*t).as_secs_f64() * 1000.0 < RING_MS);
                }
                d.fade_at = match (v.faded, d.fade_at) {
                    (true, None) => Some(now),
                    (true, kept) => kept,
                    (false, _) => None,
                };
            }
        }
    }
    // The tab's last cursor left: its view goes with it.
    if HashMap::is_empty(&pointer.ivars().drawn.borrow()) {
        forget(key);
        return false;
    }
    pointer.setNeedsDisplay(true);
    tick(key)
}

/// Redraws `key`'s cursors; whether any still animates.
pub fn tick(key: &str) -> bool {
    let Some(view) = with_views(|v| v.borrow().get(key).cloned()) else {
        return false;
    };
    view.setNeedsDisplay(true);
    let now = Instant::now();
    let animating = view
        .ivars()
        .drawn
        .borrow()
        .values()
        .any(|d| d.animating(now));
    animating
}

/// Takes `key`'s cursor view off its overlay, and lets it go.
pub(super) fn forget(key: &str) {
    if let Some(view) = with_views(|v| v.borrow_mut().remove(key)) {
        view.removeFromSuperview();
    }
}

fn color(c: [f64; 4], alpha: f64) -> Retained<NSColor> {
    NSColor::colorWithSRGBRed_green_blue_alpha(c[0], c[1], c[2], c[3] * alpha)
}

fn ms_since(t: Instant, now: Instant) -> f64 {
    now.duration_since(t).as_secs_f64() * 1000.0
}

fn text_attrs(size: f64, bold: bool, fg: &NSColor) -> Retained<NSDictionary<NSString, AnyObject>> {
    let font = if bold {
        NSFont::boldSystemFontOfSize(size)
    } else {
        NSFont::systemFontOfSize(size)
    };
    let keys: [&NSString; 2] = unsafe { [NSFontAttributeName, NSForegroundColorAttributeName] };
    let values: [&AnyObject; 2] = [font.as_ref(), fg.as_ref()];
    NSDictionary::from_slices(&keys, &values)
}

/// The web cursor's pointer, its tip at (1, 1) of a 14 by 18 box.
const POINTER: [(f64, f64); 7] = [
    (1.0, 1.0),
    (1.0, 15.0),
    (4.6, 11.6),
    (7.2, 17.0),
    (9.6, 15.9),
    (7.0, 10.6),
    (12.4, 10.6),
];

fn draw(d: &Drawn, size: NSSize, now: Instant) {
    let tip = d.tip(now);
    let alpha = match d.fade_at {
        Some(t) => (1.0 - ms_since(t, now) / FADE_MS).clamp(0.0, 1.0),
        None => 1.0,
    };
    if alpha <= 0.0 {
        return;
    }
    // A press: the pointer squeezes around its tip, and a ring grows out of the tip and fades.
    let press = d.press_at.map(|t| ms_since(t, now));
    let squeeze = match press {
        Some(e) if e < SQUEEZE_MS => 1.0 - 0.1 * (std::f64::consts::PI * e / SQUEEZE_MS).sin(),
        _ => 1.0,
    };
    if let Some(e) = press.filter(|e| *e < RING_MS) {
        let k = 1.0 - (1.0 - e / RING_MS).powi(2);
        let r = 12.0 * (0.25 + 0.75 * k);
        let ring = NSBezierPath::bezierPathWithOvalInRect(NSRect::new(
            NSPoint::new(tip.x - r, tip.y - r),
            NSSize::new(2.0 * r, 2.0 * r),
        ));
        ring.setLineWidth(2.0);
        color(d.color, 0.9 * (1.0 - k) * alpha).setStroke();
        ring.stroke();
    }
    // The pointer.
    let path = NSBezierPath::bezierPath();
    for (i, (x, y)) in POINTER.iter().enumerate() {
        let p = NSPoint::new(tip.x + (x - 1.0) * squeeze, tip.y + (y - 1.0) * squeeze);
        if i == 0 {
            path.moveToPoint(p);
        } else {
            path.lineToPoint(p);
        }
    }
    path.closePath();
    color(d.color, alpha).setFill();
    path.fill();
    NSColor::colorWithSRGBRed_green_blue_alpha(1.0, 1.0, 1.0, alpha).setStroke();
    path.setLineWidth(1.0);
    path.stroke();
    // The tag: the face and the name on a pill of the agent's colour.
    let white = NSColor::colorWithSRGBRed_green_blue_alpha(1.0, 1.0, 1.0, alpha);
    let attrs = text_attrs(11.0, true, &white);
    let name = NSString::from_str(&d.name);
    let name_size = unsafe { name.sizeWithAttributes(Some(&attrs)) };
    let name_w = name_size.width.min(160.0);
    let tag = NSRect::new(
        NSPoint::new(tip.x + 11.0, tip.y + 13.0),
        NSSize::new(1.0 + FACE_PX + 4.0 + name_w + 7.0, FACE_PX + 2.0),
    );
    color(d.color, alpha).setFill();
    NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(
        tag,
        tag.size.height / 2.0,
        tag.size.height / 2.0,
    )
    .fill();
    let face_box = NSRect::new(
        NSPoint::new(tag.origin.x + 1.0, tag.origin.y + 1.0),
        NSSize::new(FACE_PX, FACE_PX),
    );
    if let Some(face) = &d.face {
        let clip = NSBezierPath::bezierPathWithOvalInRect(face_box);
        unsafe {
            objc2_app_kit::NSGraphicsContext::saveGraphicsState_class();
        }
        clip.addClip();
        face.drawInRect(face_box);
        unsafe {
            objc2_app_kit::NSGraphicsContext::restoreGraphicsState_class();
        }
    }
    let name_at = NSPoint::new(
        face_box.origin.x + FACE_PX + 4.0,
        tag.origin.y + (tag.size.height - name_size.height) / 2.0,
    );
    unsafe {
        name.drawInRect_withAttributes(
            NSRect::new(name_at, NSSize::new(name_w, name_size.height)),
            Some(&attrs),
        );
    }
    // The bubble, once the cursor settled: the agent's latest message, fading in.
    if let (Some(text), false) = (&d.bubble, d.moving(now)) {
        let fade_in = d
            .settled_at
            .map_or(1.0, |t| (ms_since(t, now) / BUBBLE_IN_MS).clamp(0.0, 1.0));
        let a = alpha * fade_in;
        let (left, top, width) = bubble_box(tip, size.width, size.height);
        let ink = NSColor::colorWithSRGBRed_green_blue_alpha(0.1, 0.1, 0.12, a);
        let attrs = text_attrs(12.0, false, &ink);
        let words = NSString::from_str(text);
        let one_line = unsafe { words.sizeWithAttributes(Some(&attrs)) };
        let inner = width - 18.0;
        let lines = (one_line.width / inner).ceil().clamp(1.0, 3.0);
        let height = lines * 16.2 + 12.0;
        let w = if lines == 1.0 {
            one_line.width + 18.0
        } else {
            width
        };
        let bubble = NSRect::new(NSPoint::new(left, top), NSSize::new(w, height));
        let shape = NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(bubble, 10.0, 10.0);
        NSColor::colorWithSRGBRed_green_blue_alpha(1.0, 1.0, 1.0, 0.97 * a).setFill();
        shape.fill();
        color(d.color, a).setStroke();
        shape.setLineWidth(1.0);
        shape.stroke();
        unsafe {
            words.drawInRect_withAttributes(
                NSRect::new(
                    NSPoint::new(left + 9.0, top + 6.0),
                    NSSize::new(w - 18.0, lines * 16.2),
                ),
                Some(&attrs),
            );
        }
    }
}
