// SPDX-License-Identifier: MIT
//! Where a window goes: the one function that computes a window's bounds ([`place`]), the one
//! that turns what a window reports back into a saved [`Placement`] ([`to_placement`]), and the
//! one that moves or sizes a window ([`apply_placement`]).
//!
//! A saved placement is the window's **outer** top-left relative to its monitor's work area and
//! its **inner** size, in logical units, plus the monitor it was on ([`MonitorKey`]). A monitor
//! matches on its full key; else on its name alone (a rescue on that monitor, home kept); else
//! the window is centred on the primary monitor (a rescue). Every result is then fitted so the
//! window's outer rectangle lies inside the chosen work area.
//!
//! Units differ per platform: tao sets and reports a macOS window in points scaled by the
//! window's own backing scale, and everywhere else in physical virtual-desktop pixels.
//! [`CoordSpace::native`] picks one at runtime, so both arms compile and test on every OS.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::time::{Duration, Instant};

use super::label::MAIN_LABEL;
use super::persist;
use super::registry::{Locked, WindowHost, WindowRegistry};
use tauri::{
    LogicalPosition, LogicalSize, PhysicalPosition, PhysicalSize, Position, Runtime, Size,
};

/// The strip above a window's inner area, in logical units: the fit keeps it on screen.
pub const TITLE_BAR: f64 = 28.0;

/// `main`'s size when it has no saved placement (`tauri.conf.json`).
pub const MAIN_DEFAULT: LogicalSize<f64> = LogicalSize {
    width: 1024.0,
    height: 768.0,
};

/// Tauri's default window size, used when no monitor is known.
pub const NO_MONITOR_DEFAULT: LogicalSize<f64> = LogicalSize {
    width: 800.0,
    height: 600.0,
};

/// A new window's share of its anchor monitor's work area, and its smallest size.
const NEW_WINDOW_SHARE: f64 = 0.6;
const NEW_WINDOW_MIN: LogicalSize<f64> = LogicalSize {
    width: 640.0,
    height: 480.0,
};

/// The fields a newer build wrote that this one does not read, written back as they were. They
/// never make two placements or keys differ.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Extras(pub Map<String, Value>);

impl PartialEq for Extras {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

impl Eq for Extras {}

/// A monitor as tauri reports it: its name (absent for some displays), physical size and
/// physical position. Saved with each placement and matched at the next launch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorKey {
    pub name: Option<String>,
    pub size: PhysicalSize<u32>,
    pub position: PhysicalPosition<i32>,
    #[serde(flatten)]
    pub extras: Extras,
}

/// A window's saved place. `x, y` is the outer top-left relative to the monitor's work area and
/// `width, height` the inner size, all logical. A placement missing a field reads as none.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    pub monitor_key: MonitorKey,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
    #[serde(flatten)]
    pub extras: Extras,
}

/// A monitor as placement reads it, built from tauri's `Monitor` by [`read_monitors`] (or by
/// hand in tests). Sizes and positions are physical, as tauri reports them.
#[derive(Debug, Clone, PartialEq)]
pub struct MonitorInfo {
    pub name: Option<String>,
    pub size: PhysicalSize<u32>,
    pub position: PhysicalPosition<i32>,
    pub work_area_position: PhysicalPosition<i32>,
    pub work_area_size: PhysicalSize<u32>,
    pub scale: f64,
}

impl MonitorInfo {
    pub fn key(&self) -> MonitorKey {
        MonitorKey {
            name: Option::clone(&self.name),
            size: self.size,
            position: self.position,
            extras: <Extras as Default>::default(),
        }
    }

    /// The work area's top-left in the space's desktop coordinates.
    fn work_origin(&self, space: CoordSpace) -> (f64, f64) {
        let p = self.work_area_position;
        match space {
            CoordSpace::Points => (f64::from(p.x) / self.scale, f64::from(p.y) / self.scale),
            CoordSpace::Physical => (f64::from(p.x), f64::from(p.y)),
        }
    }

    /// The work area's logical size.
    fn work_size(&self) -> LogicalSize<f64> {
        self.work_area_size.to_logical(self.scale)
    }

    /// The monitor's whole rectangle in the space's desktop coordinates.
    fn bounds(&self, space: CoordSpace) -> (f64, f64, f64, f64) {
        let (x, y) = (f64::from(self.position.x), f64::from(self.position.y));
        let (w, h) = (f64::from(self.size.width), f64::from(self.size.height));
        match space {
            CoordSpace::Points => (
                x / self.scale,
                y / self.scale,
                w / self.scale,
                h / self.scale,
            ),
            CoordSpace::Physical => (x, y, w, h),
        }
    }
}

/// The coordinates the platform's window setters take and its window events report: points on
/// macOS, physical pixels elsewhere.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoordSpace {
    Points,
    Physical,
}

impl CoordSpace {
    /// This build's space. A runtime read, not a `#[cfg]`, so every arm compiles and is tested
    /// on every OS; the only `consts::OS` read in `windows/`.
    pub fn native() -> CoordSpace {
        if std::env::consts::OS == "macos" {
            CoordSpace::Points
        } else {
            CoordSpace::Physical
        }
    }
}

/// Where a window with no saved placement goes.
#[derive(Debug, Clone, PartialEq)]
pub enum Anchor {
    /// Centred on this monitor (a new window's source monitor), at a share of its work area;
    /// the primary monitor when the key is not present.
    Monitor(Option<MonitorKey>),
    /// `main` with no saved place: its default size where the OS puts a new window.
    MainDefault,
}

/// Why [`place`] rescued a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RescueReason {
    /// Its monitor matches by name only: a resolution or arrangement change, or the other of
    /// two identical monitors. The display is not gone.
    NameOnly,
    /// No monitor matches its name, or none is attached.
    DisplayGone,
}

/// What [`place`] decided. `position` is logical and relative to `monitor`'s work area; `None`
/// leaves the position to the OS. `home` is recorded as the window's placement only when
/// `record` is true.
#[derive(Debug, Clone, PartialEq)]
pub struct Placed {
    pub position: Option<LogicalPosition<f64>>,
    pub size: LogicalSize<f64>,
    pub maximized: bool,
    pub rescued: bool,
    /// Why it is rescued; `None` when it is not.
    pub rescue_reason: Option<RescueReason>,
    pub record: bool,
    pub monitor: Option<MonitorInfo>,
    pub home: Option<Placement>,
}

impl Placed {
    /// The key of the monitor the window is placed on; `None` when the OS places it.
    pub fn monitor_key(&self) -> Option<MonitorKey> {
        Option::as_ref(&self.monitor).map(MonitorInfo::key)
    }
}

/// The primary monitor: the one at the desktop's origin, else the first listed.
fn primary(monitors: &[MonitorInfo]) -> Option<&MonitorInfo> {
    Iterator::find(&mut <[_]>::iter(monitors), |m| {
        m.position == PhysicalPosition::new(0, 0)
    })
    .or_else(|| <[MonitorInfo]>::first(monitors))
}

fn distance(a: PhysicalPosition<i32>, b: PhysicalPosition<i32>) -> f64 {
    let dx = f64::from(a.x) - f64::from(b.x);
    let dy = f64::from(a.y) - f64::from(b.y);
    (dx * dx + dy * dy).sqrt()
}

/// The monitor a saved key matches, and whether the match was the full key. A `None` name
/// matches only inside the full key; position alone never matches.
fn match_monitor<'m>(
    key: &MonitorKey,
    monitors: &'m [MonitorInfo],
) -> Option<(&'m MonitorInfo, bool)> {
    if let Some(full) = Iterator::find(&mut <[_]>::iter(monitors), |m| &MonitorInfo::key(m) == key)
    {
        return Some((full, true));
    }
    let name = key.name.as_ref()?;
    let same_name = <[_]>::iter(monitors).filter(|m| m.name.as_ref() == Some(name));
    let nearest = Iterator::min_by(same_name, |a, b| {
        f64::total_cmp(
            &distance(a.position, key.position),
            &distance(b.position, key.position),
        )
    })?;
    Some((nearest, false))
}

/// Centres a window of `size` (inner, logical) in `monitor`'s work area.
fn centred(monitor: &MonitorInfo, size: LogicalSize<f64>) -> LogicalPosition<f64> {
    let work = MonitorInfo::work_size(monitor);
    LogicalPosition::new(
        ((work.width - size.width) / 2.0).floor(),
        ((work.height - size.height - TITLE_BAR) / 2.0).floor(),
    )
}

/// The fit: shrinks the window to the work area, then slides its outer rectangle inside it. A
/// work area smaller than the title bar pins the window to its top-left.
fn fit(
    monitor: &MonitorInfo,
    position: LogicalPosition<f64>,
    size: LogicalSize<f64>,
) -> (LogicalPosition<f64>, LogicalSize<f64>) {
    let work = MonitorInfo::work_size(monitor);
    let width = f64::min(size.width, work.width);
    let height = f64::min(size.height, f64::max(work.height - TITLE_BAR, 0.0));
    let x = f64::clamp(position.x, 0.0, f64::max(work.width - width, 0.0));
    let y = f64::clamp(position.y, 0.0, f64::max(work.height - height - TITLE_BAR, 0.0));
    (LogicalPosition::new(x, y), LogicalSize::new(width, height))
}

/// Whether a saved placement can be placed: a finite position and a positive, finite size.
fn readable(saved: &Placement) -> bool {
    Iterator::all(&mut <[f64]>::iter(&[saved.x, saved.y]), |v| f64::is_finite(*v))
        && Iterator::all(&mut <[f64]>::iter(&[saved.width, saved.height]), |v| {
            f64::is_finite(*v) && *v > 0.0
        })
}

/// The only code that computes a window's bounds. `saved` is the window's saved placement,
/// `anchor` where it goes without one, `monitors` the monitors now attached. A saved placement
/// that is not [`readable`] is placed as none.
pub fn place(
    saved: Option<&Placement>,
    anchor: Anchor,
    monitors: &[MonitorInfo],
    _space: CoordSpace,
) -> Placed {
    let saved = Option::filter(saved, |s| readable(s));
    if <[MonitorInfo]>::is_empty(monitors) {
        let size = match (saved, &anchor) {
            (None, Anchor::MainDefault) => MAIN_DEFAULT,
            _ => NO_MONITOR_DEFAULT,
        };
        let rescued = saved.is_some() || anchor != Anchor::MainDefault;
        return Placed {
            position: None,
            size,
            maximized: false,
            rescued,
            rescue_reason: rescued.then_some(RescueReason::DisplayGone),
            record: false,
            monitor: None,
            // Kept, so the window goes home once monitors arrive.
            home: Option::map(saved, Placement::clone),
        };
    }
    let Some(saved) = saved else {
        return place_new(anchor, monitors);
    };
    let size = LogicalSize::new(saved.width, saved.height);
    let (monitor, wanted, rescue_reason) = match match_monitor(&saved.monitor_key, monitors) {
        Some((m, full)) => (
            m,
            LogicalPosition::new(saved.x, saved.y),
            (!full).then_some(RescueReason::NameOnly),
        ),
        None => {
            // Non-empty, so a primary exists.
            let Some(m) = primary(monitors) else {
                unreachable!("a non-empty monitor list has a primary")
            };
            let (_, fitted) = fit(m, LogicalPosition::new(0.0, 0.0), size);
            (m, centred(m, fitted), Some(RescueReason::DisplayGone))
        }
    };
    let rescued = rescue_reason.is_some();
    let (position, fitted) = fit(monitor, wanted, size);
    let unchanged = position == wanted && fitted == size;
    Placed {
        position: Some(position),
        size: fitted,
        maximized: saved.maximized,
        rescued,
        rescue_reason,
        record: unchanged && !rescued,
        monitor: Some(monitor.clone()),
        home: Some(saved.clone()),
    }
}

/// A window with no saved placement on a non-empty monitor list.
fn place_new(anchor: Anchor, monitors: &[MonitorInfo]) -> Placed {
    let key = match anchor {
        Anchor::MainDefault => {
            return Placed {
                position: None,
                size: MAIN_DEFAULT,
                maximized: false,
                rescued: false,
                rescue_reason: None,
                record: false,
                monitor: None,
                home: None,
            }
        }
        Anchor::Monitor(key) => key,
    };
    let found = key
        .as_ref()
        .and_then(|k| Iterator::find(&mut <[_]>::iter(monitors), |m| &MonitorInfo::key(m) == k));
    let Some(monitor) = found.or_else(|| primary(monitors)) else {
        unreachable!("a non-empty monitor list has a primary")
    };
    let work = MonitorInfo::work_size(monitor);
    let size = LogicalSize::new(
        f64::max(
            (work.width * NEW_WINDOW_SHARE).round(),
            NEW_WINDOW_MIN.width,
        ),
        f64::max(
            (work.height * NEW_WINDOW_SHARE).round(),
            NEW_WINDOW_MIN.height,
        ),
    );
    let (position, size) = fit(monitor, centred(monitor, size), size);
    Placed {
        position: Some(position),
        size,
        maximized: false,
        rescued: false,
        rescue_reason: None,
        record: false,
        monitor: Some(monitor.clone()),
        home: None,
    }
}

/// The values [`apply_placement`] passes to the setters: the outer position (when the OS is
/// not left to place the window) and the inner size, in the units `space` takes.
pub fn native_bounds(placed: &Placed, space: CoordSpace) -> (Option<Position>, Size) {
    let scale = placed.monitor.as_ref().map_or(1.0, |m| m.scale);
    let position = Option::zip(placed.position, placed.monitor.as_ref()).map(|(p, m)| {
        let (ox, oy) = MonitorInfo::work_origin(m, space);
        match space {
            CoordSpace::Points => Position::Logical(LogicalPosition::new(ox + p.x, oy + p.y)),
            CoordSpace::Physical => Position::Physical(PhysicalPosition::new(
                (ox + p.x * scale).round() as i32,
                (oy + p.y * scale).round() as i32,
            )),
        }
    });
    let size = match space {
        CoordSpace::Points => Size::Logical(placed.size),
        CoordSpace::Physical => Size::Physical(placed.size.to_physical(scale)),
    };
    (position, size)
}

/// The monitor a window reported at `(x, y, w, h)` (desktop coordinates in `space`) is on: the
/// one containing its centre, else the nearest.
fn monitor_of(
    monitors: &[MonitorInfo],
    space: CoordSpace,
    rect: (f64, f64, f64, f64),
) -> Option<&MonitorInfo> {
    let (cx, cy) = (rect.0 + rect.2 / 2.0, rect.1 + rect.3 / 2.0);
    let gap = |m: &MonitorInfo| {
        let (x, y, w, h) = MonitorInfo::bounds(m, space);
        let dx = f64::max(f64::max(x - cx, cx - (x + w)), 0.0);
        let dy = f64::max(f64::max(y - cy, cy - (y + h)), 0.0);
        dx * dx + dy * dy
    };
    Iterator::min_by(<[_]>::iter(monitors), |a, b| {
        f64::total_cmp(&gap(*a), &gap(*b))
    })
}

/// The one reverse conversion: what a window reported (`outer` position, `inner` size, both
/// physical as tao gives them, and the window's own scale) as a [`Placement`] on the monitor it
/// is on. `None` with no monitor known.
pub fn to_placement(
    outer: PhysicalPosition<i32>,
    inner: PhysicalSize<u32>,
    window_scale: f64,
    space: CoordSpace,
    monitors: &[MonitorInfo],
) -> Option<Placement> {
    let size: LogicalSize<f64> = inner.to_logical(window_scale);
    let (gx, gy) = match space {
        // tao reports a macOS position as points × the window's backing scale.
        CoordSpace::Points => (
            f64::from(outer.x) / window_scale,
            f64::from(outer.y) / window_scale,
        ),
        CoordSpace::Physical => (f64::from(outer.x), f64::from(outer.y)),
    };
    let extent = match space {
        CoordSpace::Points => (size.width, size.height + TITLE_BAR),
        CoordSpace::Physical => (
            f64::from(inner.width),
            f64::from(inner.height) + TITLE_BAR * window_scale,
        ),
    };
    let monitor = monitor_of(monitors, space, (gx, gy, extent.0, extent.1))?;
    let (ox, oy) = MonitorInfo::work_origin(monitor, space);
    let per = match space {
        CoordSpace::Points => 1.0,
        CoordSpace::Physical => monitor.scale,
    };
    Some(Placement {
        monitor_key: MonitorInfo::key(monitor),
        x: ((gx - ox) / per).round(),
        y: ((gy - oy) / per).round(),
        width: size.width.round(),
        height: size.height.round(),
        maximized: false,
        extras: <Extras as Default>::default(),
    })
}

/// Why an event is not the person's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkipReason {
    /// Inside the settle window of a move made by code: its own events.
    Settling,
    /// Every move made by code to a window not yet shown applies while hidden.
    Hidden,
    /// Windows reports a minimized window at -32000.
    Minimized,
    /// Its frame is the screen.
    FullScreen,
    /// The registry does not track its label, so nothing was read and nothing is recorded.
    Untracked,
}

/// Whose a window event is, from the state the hook read before taking the registry lock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Classified {
    Skip(SkipReason),
    /// The person's. When `maximized`, the normal bounds already saved are kept.
    Person { maximized: bool },
    /// The OS moved the window off a monitor that is gone or matches by name only: nothing is
    /// written, and the monitor step runs.
    OsRelocation,
}

/// Whether a window's **tracked monitor** has a full-key match on `monitors`: the monitor it
/// was rescued onto when rescued (a `NoMonitor` rescue has none listed), else its home's. `None`
/// for a window with neither. Not the monitor the window is on now.
pub fn tracked_listed(
    home: Option<&Placement>,
    rescued_on: Option<&RescuedOn>,
    monitors: &[MonitorInfo],
) -> Option<bool> {
    let listed = |key: &MonitorKey| {
        Iterator::any(&mut <[MonitorInfo]>::iter(monitors), |m| {
            &MonitorInfo::key(m) == key
        })
    };
    match (rescued_on, home) {
        (Some(RescuedOn::On(key)), _) => Some(listed(key)),
        (Some(RescuedOn::NoMonitor), _) => Some(false),
        (None, Some(home)) => Some(listed(&home.monitor_key)),
        (None, None) => None,
    }
}

/// Whose a `Moved`, `Resized` or `ScaleFactorChanged` is. `state` and `maximized` are read
/// before the registry lock; `settling` (inside the last apply's settle window) and
/// `tracked_listed` ([`tracked_listed`]) under it.
pub fn classify(
    state: WindowState,
    maximized: bool,
    settling: bool,
    tracked_listed: Option<bool>,
) -> Classified {
    if !state.visible {
        Classified::Skip(SkipReason::Hidden)
    } else if state.minimized {
        Classified::Skip(SkipReason::Minimized)
    } else if state.fullscreen {
        Classified::Skip(SkipReason::FullScreen)
    } else if settling {
        Classified::Skip(SkipReason::Settling)
    } else if tracked_listed == Some(false) {
        Classified::OsRelocation
    } else {
        Classified::Person { maximized }
    }
}

/// A window event as the monitor check reads it: the hook's one `match` maps tauri's
/// `WindowEvent` to it (`ScaleFactorChanged` cannot be built in a test).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowEventKind {
    Moved,
    Resized,
    ScaleFactorChanged,
    Focused(bool),
    Other,
}

/// Whether the hook runs the monitor step after an event, given how it classified it (`None`
/// for an event it does not classify). An event classified `Skip` never runs it, so a move made
/// by code never re-runs the step.
pub fn monitor_check_trigger(kind: WindowEventKind, class: Option<Classified>) -> bool {
    match (kind, class) {
        (
            WindowEventKind::Moved | WindowEventKind::ScaleFactorChanged,
            Some(Classified::Person { .. } | Classified::OsRelocation),
        ) => true,
        (WindowEventKind::Resized, Some(Classified::OsRelocation)) => true,
        (WindowEventKind::Focused(focused), _) => focused,
        _ => false,
    }
}

/// What the hook read of a window before taking the registry lock.
struct Reading {
    state: WindowState,
    maximized: bool,
    monitors: Vec<MonitorInfo>,
    read: Option<Placement>,
}

/// One geometry event of `label`: a label the registry does not track is `Skip(Untracked)` before
/// `reader` runs, so its getters and the monitor read are never made. Otherwise `reader` runs
/// with the lock released, then the event is classified and recorded under it
/// ([`persist::window_moved`]). Returns the class and whether the caller arms the debounce.
fn classify_window_event(
    registry: &WindowRegistry,
    label: &str,
    reader: impl FnOnce() -> Reading,
) -> (Classified, bool) {
    if !Locked::has_window(&WindowRegistry::locked(registry), label) {
        return (Classified::Skip(SkipReason::Untracked), false);
    }
    let reading = reader();
    let seen = persist::Seen {
        state: reading.state,
        maximized: reading.maximized,
        monitors: &reading.monitors,
        read: reading.read,
    };
    persist::window_moved(
        &mut WindowRegistry::locked(registry),
        label,
        seen,
        Instant::now(),
    )
}

/// The window-event hook's part for `Moved`, `Resized` and `ScaleFactorChanged`, on the main
/// thread, where the getters are direct calls: a window the registry does not track is skipped
/// first. Otherwise it reads the window's state and the monitors before taking the registry
/// lock, then classifies and records under it ([`classify_window_event`]). The reads stay at the
/// event because the state and the settle window they are judged against are the event's own: a
/// later [`persist::flush_geometry`] could not take them. Returns how the event was classified.
pub fn window_geometry_event<R: Runtime>(
    window: &tauri::Window<R>,
    kind: WindowEventKind,
) -> Classified {
    let app = tauri::Manager::app_handle(window).clone();
    let registry = tauri::Manager::state::<WindowRegistry>(&app);
    let (class, arm) = classify_window_event(&registry, tauri::Window::label(window), || {
        let state = WindowState {
            visible: tauri::Window::is_visible(window).unwrap_or(false),
            minimized: tauri::Window::is_minimized(window).unwrap_or(true),
            fullscreen: tauri::Window::is_fullscreen(window).unwrap_or(false),
        };
        let maximized = tauri::Window::is_maximized(window).unwrap_or(false);
        let monitors = read_monitors(&app);
        let read = match (
            tauri::Window::outer_position(window),
            tauri::Window::inner_size(window),
            tauri::Window::scale_factor(window),
        ) {
            (Ok(outer), Ok(inner), Ok(scale)) => {
                to_placement(outer, inner, scale, CoordSpace::native(), &monitors)
            }
            _ => None,
        };
        Reading {
            state,
            maximized,
            monitors,
            read,
        }
    });
    if arm {
        MonitorHost::arm_geometry_flush(&app);
    }
    if class == Classified::OsRelocation {
        log::info!(
            target: "windows",
            "{} {kind:?} at {}: the OS moved it, main thread {}",
            tauri::Window::label(window),
            clock(),
            super::placement_macos::on_main_thread()
        );
    }
    class
}

/// Info only when the step moves something: most triggers (a drag's moves, each focus)
/// change nothing, and log at debug.
fn step_level(changes: &[PlacementChange]) -> log::Level {
    if <[PlacementChange]>::is_empty(changes) {
        log::Level::Debug
    } else {
        log::Level::Info
    }
}

/// The local time to the millisecond, for the monitor step's log lines: a recorded run reads
/// their order and gaps from it.
fn clock() -> String {
    format!(
        "{}",
        chrono::DateTime::format(&chrono::Local::now(), "%H:%M:%S%.3f")
    )
}

/// Placement's plain copy of tauri's `Monitor`.
fn monitor_info(m: &tauri::window::Monitor) -> MonitorInfo {
    let work = tauri::window::Monitor::work_area(m);
    MonitorInfo {
        name: Option::<&String>::cloned(tauri::window::Monitor::name(m)),
        size: *tauri::window::Monitor::size(m),
        position: *tauri::window::Monitor::position(m),
        work_area_position: work.position,
        work_area_size: work.size,
        scale: tauri::window::Monitor::scale_factor(m),
    }
}

/// The monitor `label`'s window is on, as a new window's anchor. `None` when the window or its
/// monitor is unknown.
pub fn window_monitor<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) -> Option<MonitorKey> {
    let window = tauri::Manager::get_webview_window(app, label)?;
    match tauri::WebviewWindow::current_monitor(&window) {
        Ok(Some(monitor)) => Some(MonitorInfo::key(&monitor_info(&monitor))),
        Ok(None) => None,
        Err(e) => {
            log::warn!(target: "windows", "monitor of {label} not read: {e}");
            None
        }
    }
}

/// The one way a satellite's window is built (`MoveHost::create_window` on the app): hidden, at
/// Tauri's default size with no size or position on the builder, then placed by
/// [`apply_tracked`], then shown from the main queue after the last setter, so the hook skips
/// its events while it is hidden.
pub fn create_satellite_window<R: Runtime>(
    app: &tauri::AppHandle<R>,
    label: &str,
    placed: &Placed,
) -> Result<(), String> {
    create_titled_satellite_window(app, label, placed, None)
}

/// [`create_satellite_window`] with its native title set at creation, so the window list names
/// it before its webview has loaded.
pub fn create_titled_satellite_window<R: Runtime>(
    app: &tauri::AppHandle<R>,
    label: &str,
    placed: &Placed,
    title: Option<&str>,
) -> Result<(), String> {
    let url = tauri::WebviewUrl::App(format!("index.html?window={label}").into());
    let mut builder = tauri::WebviewWindowBuilder::new(app, label, url);
    if let Some(title) = title {
        builder = tauri::WebviewWindowBuilder::title(builder, title);
    }
    let window =
        tauri::WebviewWindowBuilder::build(tauri::WebviewWindowBuilder::visible(builder, false))
            .map_err(|e| e.to_string())?;
    let registry = tauri::Manager::state::<WindowRegistry>(app);
    apply_tracked(app, &registry, label, placed, Instant::now());
    let shown = window.clone();
    let label = label.to_owned();
    tauri::AppHandle::run_on_main_thread(app, move || {
        if let Err(e) = super::shown::show(&shown) {
            log::warn!(target: "windows", "{label} not shown: {e}");
        }
    })
    .map_err(|e| e.to_string())
}

/// `main`'s place at launch, in `.setup()` before its webview can show it: its saved
/// placement, or `MainDefault` (1024 × 768 where the OS puts it) without one. Tiles on or off.
pub fn main_placed(
    saved: Option<&Placement>,
    monitors: &[MonitorInfo],
    space: CoordSpace,
) -> Placed {
    place(saved, Anchor::MainDefault, monitors, space)
}

/// Places `main` at launch ([`main_placed`]), with the placement boot loaded, outside the lock.
pub fn place_main<R: Runtime>(app: &tauri::AppHandle<R>, registry: &WindowRegistry) {
    let Some(main) = super::label::main_window(app) else {
        return;
    };
    let saved = Locked::placement_of(&WindowRegistry::locked(registry), MAIN_LABEL);
    let placed = main_placed(saved.as_ref(), &read_monitors(app), CoordSpace::native());
    apply_tracked(
        app,
        registry,
        tauri::WebviewWindow::label(&main),
        &placed,
        Instant::now(),
    );
}

/// Every attached monitor: the one `available_monitors()` call, read through `main`'s window
/// (the app's own call is not implemented on tauri's mock runtime). None without `main`.
pub fn read_monitors<R: Runtime>(app: &tauri::AppHandle<R>) -> Vec<MonitorInfo> {
    let Some(main) = super::label::main_window(app) else {
        return Vec::new();
    };
    match tauri::WebviewWindow::available_monitors(&main) {
        Ok(monitors) => Iterator::collect(<[_]>::iter(&monitors).map(monitor_info)),
        Err(e) => {
            log::warn!(target: "windows", "monitors not read: {e}");
            Vec::new()
        }
    }
}

/// The only code that moves or sizes a window: position, size, then position again (macOS keeps
/// the bottom-left origin on a size change), then maximize. Never reads the window back; the
/// home it records is [`apply_tracked`]'s.
pub fn apply_placement<R: Runtime>(
    window: &tauri::WebviewWindow<R>,
    placed: &Placed,
    space: CoordSpace,
) {
    let label = tauri::WebviewWindow::label(window);
    let (position, size) = native_bounds(placed, space);
    let set_position = |p: &Position| {
        if let Err(e) = tauri::WebviewWindow::set_position(window, p.clone()) {
            log::warn!(target: "windows", "{label} not positioned: {e}");
        }
    };
    if let Some(p) = &position {
        set_position(p);
    }
    if let Err(e) = tauri::WebviewWindow::set_size(window, size) {
        log::warn!(target: "windows", "{label} not sized: {e}");
    }
    if let Some(p) = &position {
        set_position(p);
    }
    if placed.maximized {
        if let Err(e) = tauri::WebviewWindow::maximize(window) {
            log::warn!(target: "windows", "{label} not maximized: {e}");
        }
    }
}

// ── Monitors that come and go ────────────────────────────────────────────────────────────────

/// How long after a person's move of a window at home its old home is held: a monitor gone
/// within it reverts the move as the OS's (inclusive).
pub const PREVIOUS_HOME_HOLD: Duration = Duration::from_secs(1);

/// The monitor a rescued window was moved onto, in memory only. `NoMonitor` is a rescue onto
/// an empty monitor list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RescuedOn {
    On(MonitorKey),
    NoMonitor,
}

/// What a window looks like to the OS now, read before the registry lock is taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WindowState {
    pub visible: bool,
    pub minimized: bool,
    pub fullscreen: bool,
}

/// One window as the step reads it: its home, its live rescue state and how it is shown.
#[derive(Debug, Clone, PartialEq)]
pub struct StepWindow {
    pub label: String,
    pub home: Option<Placement>,
    pub rescued_on: Option<RescuedOn>,
    pub previous_home: Option<(Placement, Instant)>,
    pub state: WindowState,
}

/// What the step decided for one window. A `RevertHome` always comes before its window's
/// `Rescue`.
#[derive(Debug, Clone, PartialEq)]
pub enum PlacementChange {
    /// The home a person's move replaced less than [`PREVIOUS_HOME_HOLD`] ago is home again:
    /// the move was the OS's, before the monitor list changed.
    RevertHome { label: String, placement: Placement },
    /// Off its home monitor, onto where `placed` puts it, with home kept.
    Rescue { label: String, placed: Placed },
    /// Home's monitor matches on its full key again.
    Return { label: String, placed: Placed },
}

/// Whether `previous_home`, set at `at`, is still held at `now`.
pub fn previous_home_held(at: Instant, now: Instant) -> bool {
    Instant::saturating_duration_since(&now, at) <= PREVIOUS_HOME_HOLD
}

/// The one step that decides each window's rescue or return on a new monitor list. Pure: for
/// each shown window with a home, `place(Some(home), ..)` on `monitors`. An empty list changes
/// nothing until a non-empty one arrives.
pub fn on_monitors_changed(
    windows: &[StepWindow],
    monitors: &[MonitorInfo],
    now: Instant,
) -> Vec<PlacementChange> {
    let mut changes = Vec::new();
    if <[MonitorInfo]>::is_empty(monitors) {
        return changes;
    }
    let space = CoordSpace::native();
    for window in windows {
        let WindowState {
            visible,
            minimized,
            fullscreen,
        } = window.state;
        if !visible || minimized || fullscreen {
            continue;
        }
        let label = Clone::clone(&window.label);
        // The before order: the OS moved the window, and the hook saved it as the person's,
        // before the list changed. Its old home's monitor is gone or matches by name only.
        let reverted = window.previous_home.as_ref().and_then(|(previous, at)| {
            let held = previous_home_held(*at, now);
            let gone = held && place(Some(previous), Anchor::MainDefault, monitors, space).rescued;
            gone.then(|| Clone::clone(previous))
        });
        if let Some(previous) = &reverted {
            Vec::push(
                &mut changes,
                PlacementChange::RevertHome {
                    label: Clone::clone(&label),
                    placement: Clone::clone(previous),
                },
            );
        }
        let Some(home) = Option::as_ref(&reverted).or(Option::as_ref(&window.home)) else {
            continue;
        };
        let placed = place(Some(home), Anchor::MainDefault, monitors, space);
        if placed.rescued {
            let target = Placed::monitor_key(&placed).map(RescuedOn::On);
            if reverted.is_none() && target.is_some() && window.rescued_on == target {
                continue;
            }
            Vec::push(&mut changes, PlacementChange::Rescue { label, placed });
        } else if window.rescued_on.is_some() {
            Vec::push(&mut changes, PlacementChange::Return { label, placed });
        }
    }
    changes
}

/// What the monitor step reads and moves windows through. On the app: [`read_monitors`], the
/// window's own getters and [`apply_placement`].
pub trait MonitorHost: WindowHost {
    fn monitors(&self) -> Vec<MonitorInfo>;
    /// `label`'s state now; a window that is not there reads as hidden.
    fn window_state(&self, label: &str) -> WindowState;
    fn apply(&self, label: &str, placed: &Placed);
    /// Arms the geometry debounce's timer: [`persist::GEOMETRY_DEBOUNCE_MS`], then
    /// [`persist::flush_geometry`].
    fn arm_geometry_flush(&self);
}

impl<R: Runtime> MonitorHost for tauri::AppHandle<R> {
    fn monitors(&self) -> Vec<MonitorInfo> {
        read_monitors(self)
    }

    fn window_state(&self, label: &str) -> WindowState {
        let Some(window) = tauri::Manager::get_webview_window(self, label) else {
            return <WindowState as Default>::default();
        };
        WindowState {
            visible: tauri::WebviewWindow::is_visible(&window).unwrap_or(false),
            minimized: tauri::WebviewWindow::is_minimized(&window).unwrap_or(true),
            fullscreen: tauri::WebviewWindow::is_fullscreen(&window).unwrap_or(false),
        }
    }

    fn apply(&self, label: &str, placed: &Placed) {
        match tauri::Manager::get_webview_window(self, label) {
            Some(window) => apply_placement(&window, placed, CoordSpace::native()),
            None => log::warn!(target: "windows", "{label} not placed: no window"),
        }
    }

    fn arm_geometry_flush(&self) {
        let app = tauri::AppHandle::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(persist::GEOMETRY_DEBOUNCE_MS)).await;
            persist::flush_geometry(&tauri::Manager::state::<WindowRegistry>(&app));
        });
    }
}

/// How long a window's events after an apply are the apply's own.
pub const SETTLE: Duration = Duration::from_millis(500);

/// Every rescue, return and restore applies through here, over [`apply_placement`]: opens the
/// window's settle window, applies, records home when `placed.record` says so, and sets the
/// window's rescue state, so neither a rescue, a return nor its own events become home. A
/// window rescued onto a monitor because its display is gone hears so once (held until it is
/// ready); a return drops a notice still held.
pub fn apply_tracked(
    host: &impl MonitorHost,
    registry: &WindowRegistry,
    label: &str,
    placed: &Placed,
    now: Instant,
) {
    Locked::settle(&mut WindowRegistry::locked(registry), label, now + SETTLE);
    MonitorHost::apply(host, label, placed);
    let mut locked = WindowRegistry::locked(registry);
    if let (true, Some(home)) = (placed.record, &placed.home) {
        Locked::set_placement(&mut locked, label, Clone::clone(home));
    }
    // A window with no home is not tracked: the person's first move gives it one.
    let rescued_on = (placed.rescued && placed.home.is_some())
        .then(|| Placed::monitor_key(placed).map_or(RescuedOn::NoMonitor, RescuedOn::On));
    let onto = matches!(rescued_on, Some(RescuedOn::On(_)));
    let home = Option::is_none(&rescued_on);
    let was = Locked::set_rescued_on(&mut locked, label, rescued_on);
    let announce = onto
        && matches!(was, None | Some(RescuedOn::NoMonitor))
        && placed.rescue_reason == Some(RescueReason::DisplayGone);
    let send = if announce {
        Locked::notice(&mut locked, label, Some(RescueReason::DisplayGone))
    } else if home {
        Locked::notice(&mut locked, label, None)
    } else {
        None
    };
    drop(locked);
    if let Some(reason) = send {
        WindowHost::emit_rescued(host, label, reason);
    }
}

/// The only runner of [`on_monitors_changed`], called by the window-event hook and the macOS
/// screen observer on the main thread. Reads the monitors and every window's state before
/// taking the registry lock, then the homes and rescue state under it, and applies the changes
/// in order after releasing it: each `RevertHome` before its window's `Rescue`.
pub fn run_monitor_step(host: &impl MonitorHost, registry: &WindowRegistry, now: Instant) {
    let monitors = MonitorHost::monitors(host);
    let labels = Locked::window_labels(&WindowRegistry::locked(registry));
    let states: Vec<(String, WindowState)> = Iterator::collect(
        <Vec<String> as IntoIterator>::into_iter(labels).map(|label| {
            let state = MonitorHost::window_state(host, &label);
            (label, state)
        }),
    );
    let changes = {
        let mut locked = WindowRegistry::locked(registry);
        let windows: Vec<StepWindow> = Iterator::collect(
            <Vec<(String, WindowState)> as IntoIterator>::into_iter(states)
                .filter_map(|(label, state)| Locked::step_window(&mut locked, &label, state, now)),
        );
        on_monitors_changed(&windows, &monitors, now)
    };
    log::log!(
        target: "windows",
        step_level(&changes),
        "monitor step at {}: {} monitors, {} changes, main thread {}",
        clock(),
        <[MonitorInfo]>::len(&monitors),
        Vec::len(&changes),
        super::placement_macos::on_main_thread()
    );
    for change in changes {
        match change {
            PlacementChange::RevertHome { label, placement } => {
                let mut locked = WindowRegistry::locked(registry);
                let age = Option::map(Locked::previous_home_of(&locked, &label), |(_, at)| {
                    Instant::saturating_duration_since(&now, at)
                });
                let arm = Locked::revert_home(&mut locked, &label, placement);
                drop(locked);
                log::info!(
                    target: "windows",
                    "{label} at {}: home reverted, previous home {} ms old",
                    clock(),
                    Option::map_or(age, 0, |age| Duration::as_millis(&age))
                );
                if arm {
                    MonitorHost::arm_geometry_flush(host);
                }
            }
            PlacementChange::Rescue { label, placed }
            | PlacementChange::Return { label, placed } => {
                apply_tracked(host, registry, &label, &placed, now);
            }
        }
    }
}

/// The queue a screen observer's block runs on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ObserverQueue {
    /// The main thread's queue, where the step's applies and their settle window run.
    Main,
}

/// What a screen observer runs on each screen-parameter change.
pub type ScreenBlock = Box<dyn Fn() + Send + Sync + 'static>;

/// Registers a block for the OS's screen-parameter changes: `NSNotificationCenter` on macOS
/// (`placement_macos.rs`), nothing elsewhere, a recorder in tests.
pub trait ObserverHost {
    fn observe_screens(&self, queue: ObserverQueue, block: ScreenBlock);
}

/// Set by the first [`register_screen_observer`] of the app's life.
pub static SCREEN_OBSERVER: std::sync::Once = std::sync::Once::new();

/// Registers `run` once on the main queue, however often it is called.
pub fn register_screen_observer(
    host: &impl ObserverHost,
    once: &std::sync::Once,
    run: ScreenBlock,
) {
    std::sync::Once::call_once(once, || {
        ObserverHost::observe_screens(host, ObserverQueue::Main, run)
    });
}

/// `.setup()`'s registration: each screen-parameter change runs [`run_monitor_step`].
pub fn observe_screens<R: Runtime>(host: &impl ObserverHost, app: &tauri::AppHandle<R>) {
    let app = tauri::AppHandle::clone(app);
    let run: ScreenBlock = Box::new(move || {
        log::info!(
            target: "windows",
            "screen parameters changed at {}, main thread {}",
            clock(),
            super::placement_macos::on_main_thread()
        );
        let registry = tauri::Manager::state::<WindowRegistry>(&app);
        run_monitor_step(&app, &registry, Instant::now());
    });
    register_screen_observer(host, &SCREEN_OBSERVER, run);
}

#[cfg(test)]
pub(crate) mod fixtures {
    use super::*;

    pub fn monitor(
        name: Option<&str>,
        position: (i32, i32),
        size: (u32, u32),
        work: ((i32, i32), (u32, u32)),
        scale: f64,
    ) -> MonitorInfo {
        MonitorInfo {
            name: name.map(str::to_owned),
            size: PhysicalSize::new(size.0, size.1),
            position: PhysicalPosition::new(position.0, position.1),
            work_area_position: PhysicalPosition::new(work.0 .0, work.0 .1),
            work_area_size: PhysicalSize::new(work.1 .0, work.1 .1),
            scale,
        }
    }

    /// "Built-in", scale 2, primary: 1440 × 900 points, a 25 pt menu bar, so a 1440 × 875 work area.
    pub fn a() -> MonitorInfo {
        monitor(
            Some("Built-in"),
            (0, 0),
            (2880, 1800),
            ((0, 50), (2880, 1750)),
            2.0,
        )
    }

    /// "DELL", scale 1, to the right of `A`: 1920 × 1080 with the whole screen as work area.
    pub fn b() -> MonitorInfo {
        monitor(
            Some("DELL"),
            (1440, 0),
            (1920, 1080),
            ((1440, 0), (1920, 1080)),
            1.0,
        )
    }

    pub fn saved(
        on: &MonitorInfo,
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        maximized: bool,
    ) -> Placement {
        Placement {
            monitor_key: MonitorInfo::key(on),
            x,
            y,
            width,
            height,
            maximized,
            extras: Extras::default(),
        }
    }

    pub const SHOWN: WindowState = WindowState {
        visible: true,
        minimized: false,
        fullscreen: false,
    };

    /// A home on `b`.
    pub fn on_b() -> Placement {
        saved(&b(), 100.0, 50.0, 1000.0, 700.0, false)
    }

    /// A home on `a`, `x` points in.
    pub fn on_a(x: f64) -> Placement {
        saved(&a(), x, 20.0, 800.0, 600.0, false)
    }

    /// "LG", left of `a`.
    pub fn c() -> MonitorInfo {
        monitor(
            Some("LG"),
            (-1920, 0),
            (1920, 1080),
            ((-1920, 0), (1920, 1080)),
            1.0,
        )
    }

    /// `b` at a new resolution: its name and origin, a new size.
    pub fn b_resized() -> MonitorInfo {
        monitor(
            Some("DELL"),
            (1440, 0),
            (2560, 1440),
            ((1440, 0), (2560, 1440)),
            1.0,
        )
    }

    /// A second "DELL", left of `a`: `b`'s name on another monitor.
    pub fn b_twin() -> MonitorInfo {
        monitor(
            Some("DELL"),
            (-1920, 0),
            (1920, 1080),
            ((-1920, 0), (1920, 1080)),
            1.0,
        )
    }

    pub fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }
}

#[cfg(test)]
mod place {
    use super::fixtures::*;
    use super::*;

    const P: CoordSpace = CoordSpace::Points;

    fn at(x: f64, y: f64) -> Option<LogicalPosition<f64>> {
        Some(LogicalPosition::new(x, y))
    }

    #[test]
    fn same_monitor() {
        let home = saved(&b(), 100.0, 50.0, 1000.0, 700.0, false);
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), b()], P);
        assert_eq!(placed.position, at(100.0, 50.0));
        assert_eq!(placed.size, LogicalSize::new(1000.0, 700.0));
        assert!(!placed.rescued);
        assert!(placed.record);
        assert_eq!(placed.monitor, Some(b()));
        assert_eq!(placed.home, Some(home));
    }

    #[test]
    fn resolution_changed_is_a_name_match_rescued_with_home_kept() {
        // A saved window larger than the new work area: the fit shrinks and slides it.
        let home = saved(&b(), 100.0, 50.0, 1800.0, 1000.0, false);
        let smaller = monitor(
            Some("DELL"),
            (1440, 0),
            (1280, 720),
            ((1440, 0), (1280, 720)),
            1.0,
        );
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), smaller.clone()], P);
        assert_eq!(placed.position, at(0.0, 0.0));
        assert_eq!(placed.size, LogicalSize::new(1280.0, 692.0));
        assert!(placed.rescued);
        assert!(!placed.record);
        assert_eq!(placed.monitor, Some(smaller));
        assert_eq!(placed.home, Some(home), "home is kept");
    }

    #[test]
    fn title_bar_off_screen_is_clamped_not_rescued() {
        let home = saved(&b(), 1900.0, 1070.0, 400.0, 300.0, false);
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), b()], P);
        assert_eq!(placed.position, at(1520.0, 752.0));
        assert_eq!(placed.size, LogicalSize::new(400.0, 300.0));
        assert!(!placed.rescued);
        assert!(!placed.record);

        let minimized = saved(&b(), -32000.0, -32000.0, 400.0, 300.0, false);
        let placed = place(Some(&minimized), Anchor::MainDefault, &[a(), b()], P);
        assert_eq!(placed.position, at(0.0, 0.0));
        assert!(!placed.rescued);
        assert!(!placed.record);
    }

    #[test]
    fn monitor_missing_is_centred_on_the_primary() {
        let gone = monitor(
            Some("LG"),
            (1440, 0),
            (2560, 1440),
            ((1440, 0), (2560, 1440)),
            1.0,
        );
        let home = saved(&gone, 10.0, 10.0, 1000.0, 700.0, false);
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), b()], P);
        assert_eq!(placed.position, at(220.0, 73.0));
        assert_eq!(placed.size, LogicalSize::new(1000.0, 700.0));
        assert!(placed.rescued);
        assert!(!placed.record);
        assert_eq!(placed.monitor, Some(a()));
        assert_eq!(placed.home, Some(home));
    }

    #[test]
    fn name_absent_but_a_monitor_at_its_position_is_rescued() {
        let gone = monitor(
            Some("LG"),
            (1440, 0),
            (1920, 1080),
            ((1440, 0), (1920, 1080)),
            1.0,
        );
        let home = saved(&gone, 100.0, 50.0, 1000.0, 700.0, false);
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), b()], P);
        assert!(placed.rescued);
        assert_eq!(placed.monitor, Some(a()), "position alone never matches");
        assert_eq!(placed.position, at(220.0, 73.0));
        assert_eq!(placed.home, Some(home));
    }

    #[test]
    fn unnamed_saved_monitor_never_matches_another_unnamed_one() {
        let unnamed_then = monitor(
            None,
            (1440, 0),
            (1920, 1080),
            ((1440, 0), (1920, 1080)),
            1.0,
        );
        let unnamed_now = monitor(
            None,
            (-1920, 0),
            (1920, 1080),
            ((-1920, 0), (1920, 1080)),
            1.0,
        );
        let home = saved(&unnamed_then, 100.0, 50.0, 1000.0, 700.0, false);
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), unnamed_now], P);
        assert!(placed.rescued);
        assert_eq!(placed.monitor, Some(a()));
        assert_eq!(placed.position, at(220.0, 73.0));
    }

    #[test]
    fn unnamed_monitor_matches_on_its_full_key() {
        let unnamed = monitor(
            None,
            (1440, 0),
            (1920, 1080),
            ((1440, 0), (1920, 1080)),
            1.0,
        );
        let home = saved(&unnamed, 100.0, 50.0, 1000.0, 700.0, false);
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), unnamed.clone()], P);
        assert!(!placed.rescued);
        assert!(placed.record);
        assert_eq!(placed.monitor, Some(unnamed));
    }

    #[test]
    fn two_monitors_with_one_name_nearest_wins() {
        let home = saved(&b(), 100.0, 50.0, 1000.0, 700.0, false);
        let near = monitor(
            Some("DELL"),
            (1440, 100),
            (1920, 1080),
            ((1440, 100), (1920, 1080)),
            1.0,
        );
        let far = monitor(
            Some("DELL"),
            (3360, 0),
            (1920, 1080),
            ((3360, 0), (1920, 1080)),
            1.0,
        );
        let placed = place(
            Some(&home),
            Anchor::MainDefault,
            &[a(), far, near.clone()],
            P,
        );
        assert_eq!(placed.monitor, Some(near));
        assert!(placed.rescued, "a name-alone match is a rescue");
        assert_eq!(placed.position, at(100.0, 50.0));
        assert_eq!(placed.home, Some(home));
    }

    #[test]
    fn name_alone_onto_the_other_of_two_identical_monitors_is_a_rescue() {
        // The saved DELL is gone; an identical DELL sits elsewhere.
        let home = saved(&b(), 100.0, 50.0, 1000.0, 700.0, false);
        let twin = monitor(
            Some("DELL"),
            (-1920, 0),
            (1920, 1080),
            ((-1920, 0), (1920, 1080)),
            1.0,
        );
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), twin.clone()], P);
        assert_eq!(placed.monitor, Some(twin));
        assert!(placed.rescued);
        assert!(!placed.record);
    }

    #[test]
    fn a_work_area_under_the_title_bar_does_not_panic() {
        let flat = monitor(Some("Flat"), (0, 0), (0, 0), ((0, 0), (0, 0)), 1.0);
        let home = saved(&flat, 100.0, 50.0, 1000.0, 700.0, false);
        let placed = place(Some(&home), Anchor::MainDefault, &[flat.clone()], P);
        assert_eq!(placed.position, at(0.0, 0.0));
        assert_eq!(placed.size, LogicalSize::new(0.0, 0.0));
        let placed = place(None, Anchor::Monitor(None), &[flat], P);
        assert_eq!(placed.position, at(0.0, 0.0));
    }

    #[test]
    fn a_zero_or_non_finite_saved_size_is_placed_as_new() {
        let fresh = place(
            None,
            Anchor::Monitor(Some(MonitorInfo::key(&b()))),
            &[a(), b()],
            P,
        );
        for (width, height) in [(0.0, 700.0), (1000.0, -5.0), (f64::NAN, 700.0)] {
            let home = saved(&b(), 100.0, 50.0, width, height, false);
            let anchor = Anchor::Monitor(Some(MonitorInfo::key(&b())));
            let placed = place(Some(&home), anchor, &[a(), b()], P);
            assert_eq!(placed.position, fresh.position, "{width} x {height}");
            assert_eq!(placed.size, fresh.size, "{width} x {height}");
            assert_eq!(placed.home, None);
            assert!(!placed.record);
        }
    }

    #[test]
    fn empty_list_gives_the_default_bounds() {
        let home = saved(&b(), 100.0, 50.0, 1000.0, 700.0, false);
        let placed = place(Some(&home), Anchor::MainDefault, &[], P);
        assert_eq!(placed.position, None);
        assert_eq!(placed.size, LogicalSize::new(800.0, 600.0));
        assert!(placed.rescued);
        assert!(!placed.record);
    }

    #[test]
    fn new_window_next_to_its_source() {
        let placed = place(
            None,
            Anchor::Monitor(Some(MonitorInfo::key(&b()))),
            &[a(), b()],
            P,
        );
        assert_eq!(placed.position, at(384.0, 202.0));
        assert_eq!(placed.size, LogicalSize::new(1152.0, 648.0));
        assert!(!placed.rescued);
        assert!(!placed.record);
        assert_eq!(placed.monitor, Some(b()));
    }

    #[test]
    fn new_window_is_at_least_640_by_480() {
        let small = monitor(Some("Small"), (0, 0), (800, 700), ((0, 0), (800, 700)), 1.0);
        let placed = place(None, Anchor::Monitor(None), &[small], P);
        assert_eq!(placed.size, LogicalSize::new(640.0, 480.0));
    }

    #[test]
    fn main_default_leaves_the_position_to_the_os_and_records_nothing() {
        let placed = place(None, Anchor::MainDefault, &[a(), b()], P);
        assert_eq!(placed.position, None);
        assert_eq!(placed.size, LogicalSize::new(1024.0, 768.0));
        assert!(!placed.rescued);
        assert!(!placed.record);
        assert_eq!(placed.home, None);
    }

    #[test]
    fn maximized_is_carried() {
        let home = saved(&b(), 100.0, 50.0, 1000.0, 700.0, true);
        let placed = place(Some(&home), Anchor::MainDefault, &[a(), b()], P);
        assert!(placed.maximized);
        assert!(placed.record);
    }

    /// What tao reports for a window set to `(position, size)` with `window_scale`.
    fn reported(
        position: Position,
        size: Size,
        window_scale: f64,
    ) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
        (
            position.to_physical(window_scale),
            size.to_physical(window_scale),
        )
    }

    #[test]
    fn round_trip_in_points_on_mixed_scales() {
        for (on, scale) in [(b(), 1.0), (a(), 2.0)] {
            let home = saved(&on, 120.0, 40.0, 900.0, 600.0, false);
            let placed = place(Some(&home), Anchor::MainDefault, &[a(), b()], P);
            let (position, size) = native_bounds(&placed, P);
            let Some(position) = position else {
                panic!("a saved placement has a position")
            };
            let (outer, inner) = reported(position, size, scale);
            let back = to_placement(outer, inner, scale, P, &[a(), b()]);
            assert_eq!(back, Some(home));
        }
    }

    #[test]
    fn round_trip_in_physical() {
        let left = monitor(
            Some("Left"),
            (0, 0),
            (3840, 2160),
            ((0, 0), (3840, 2100)),
            2.0,
        );
        let right = monitor(
            Some("Right"),
            (3840, 0),
            (1920, 1080),
            ((3840, 0), (1920, 1040)),
            1.0,
        );
        let monitors = [left.clone(), right.clone()];
        for on in [left, right] {
            let scale = on.scale;
            let home = saved(&on, 120.0, 40.0, 900.0, 600.0, false);
            let placed = place(
                Some(&home),
                Anchor::MainDefault,
                &monitors,
                CoordSpace::Physical,
            );
            let (position, size) = native_bounds(&placed, CoordSpace::Physical);
            let Some(position) = position else {
                panic!("a saved placement has a position")
            };
            let (outer, inner) = reported(position, size, scale);
            let back = to_placement(outer, inner, scale, CoordSpace::Physical, &monitors);
            assert_eq!(back, Some(home));
        }
    }

    #[test]
    fn no_monitor_reads_as_no_placement() {
        let back = to_placement(
            PhysicalPosition::new(0, 0),
            PhysicalSize::new(800, 600),
            1.0,
            P,
            &[],
        );
        assert_eq!(back, None);
    }

    #[test]
    fn main_default_with_no_monitors_keeps_its_size() {
        let placed = place(None, Anchor::MainDefault, &[], P);
        assert_eq!(placed.position, None);
        assert_eq!(placed.size, MAIN_DEFAULT);
        assert!(!placed.rescued);
        assert!(!placed.record);
    }

    #[test]
    fn coord_space_native() {
        let expected = if std::env::consts::OS == "macos" {
            CoordSpace::Points
        } else {
            CoordSpace::Physical
        };
        assert_eq!(CoordSpace::native(), expected);
    }
}

/// A [`MonitorHost`] over fixture monitor lists and window states. Records every effect in
/// order, and fails any read or apply made while the registry's lock is held.
#[cfg(test)]
pub(crate) mod fake_host {
    use super::*;
    use crate::windows::registry::WindowSlice;
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    use super::fixtures::SHOWN;

    #[derive(Debug, Clone, PartialEq)]
    pub enum Effect {
        Applied(String, Box<Placed>),
        Slice(String),
        Armed,
        Rescued(String, RescueReason),
    }

    pub struct FakeMonitorHost<'r> {
        registry: &'r WindowRegistry,
        monitors: RefCell<Vec<MonitorInfo>>,
        states: RefCell<BTreeMap<String, WindowState>>,
        pub effects: RefCell<Vec<Effect>>,
    }

    impl<'r> FakeMonitorHost<'r> {
        pub fn new(registry: &'r WindowRegistry, monitors: &[MonitorInfo]) -> Self {
            Self {
                registry,
                monitors: RefCell::new(monitors.to_vec()),
                states: RefCell::default(),
                effects: RefCell::default(),
            }
        }

        pub fn set_monitors(&self, monitors: &[MonitorInfo]) {
            *self.monitors.borrow_mut() = monitors.to_vec();
        }

        /// A window with no state set is shown.
        pub fn set_state(&self, label: &str, state: WindowState) {
            self.states.borrow_mut().insert(label.to_owned(), state);
        }

        /// Every apply, in order, and clears the record.
        pub fn take_applied(&self) -> Vec<(String, Placed)> {
            let effects = std::mem::take(&mut *self.effects.borrow_mut());
            effects
                .into_iter()
                .filter_map(|e| match e {
                    Effect::Applied(label, placed) => Some((label, *placed)),
                    _ => None,
                })
                .collect()
        }

        fn unlocked(&self, what: &str) {
            assert!(!self.registry.is_locked(), "{what} under the registry lock");
        }
    }

    impl WindowHost for FakeMonitorHost<'_> {
        fn send_slice(&self, slice: &WindowSlice) {
            self.effects
                .borrow_mut()
                .push(Effect::Slice(slice.label.clone()));
        }

        fn focus(&self, _: &str) {}

        fn emit_rescued(&self, label: &str, reason: RescueReason) {
            self.effects
                .borrow_mut()
                .push(Effect::Rescued(label.to_owned(), reason));
        }
    }

    impl MonitorHost for FakeMonitorHost<'_> {
        fn monitors(&self) -> Vec<MonitorInfo> {
            self.unlocked("monitors read");
            self.monitors.borrow().clone()
        }

        fn window_state(&self, label: &str) -> WindowState {
            self.unlocked("window state read");
            self.states.borrow().get(label).copied().unwrap_or(SHOWN)
        }

        fn apply(&self, label: &str, placed: &Placed) {
            self.unlocked("apply");
            self.effects
                .borrow_mut()
                .push(Effect::Applied(label.to_owned(), Box::new(placed.clone())));
        }

        fn arm_geometry_flush(&self) {
            self.effects.borrow_mut().push(Effect::Armed);
        }
    }
}

#[cfg(test)]
mod live {
    use super::fake_host::*;
    use super::fixtures::*;
    use super::*;

    /// `main` and `sat-1`, both at home on `b`.
    fn at_home(reg: &WindowRegistry, host: &FakeMonitorHost<'_>) {
        reg.add_satellite(host, "sat-1").unwrap();
        let mut locked = reg.locked();
        for label in [MAIN_LABEL, "sat-1"] {
            assert!(Locked::set_placement(&mut locked, label, on_b()));
        }
    }

    #[test]
    fn a_disconnect_rescues_main_and_a_satellite_outside_the_lock() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a(), b()]);
        at_home(&reg, &host);
        host.take_applied();
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, Instant::now());
        let applied = host.take_applied();
        let labels: Vec<&str> = applied.iter().map(|(l, _)| l.as_str()).collect();
        assert_eq!(labels, [MAIN_LABEL, "sat-1"]);
        for (_, placed) in &applied {
            assert_eq!(placed.monitor, Some(a()));
            assert!(placed.rescued);
        }
        assert_eq!(Locked::placement_of(&reg.locked(), "sat-1"), Some(on_b()));
    }

    /// `sat-1` alone, at home on `b`; `main` has no home.
    fn sat_at_home<'r>(reg: &'r WindowRegistry, monitors: &[MonitorInfo]) -> FakeMonitorHost<'r> {
        let host = FakeMonitorHost::new(reg, monitors);
        reg.add_satellite(&host, "sat-1").unwrap();
        assert!(Locked::set_placement(&mut reg.locked(), "sat-1", on_b()));
        host.effects.borrow_mut().clear();
        host
    }

    /// The hook's branch for a geometry event that reports `read` (maximized when `read` is),
    /// then the step when the trigger says so.
    fn event(
        host: &FakeMonitorHost<'_>,
        reg: &WindowRegistry,
        kind: WindowEventKind,
        read: Placement,
        now: Instant,
    ) -> Classified {
        let maximized = read.maximized;
        event_as(host, reg, kind, read, maximized, now)
    }

    /// [`event`] with the window's maximized state apart from `read`, as the hook has it:
    /// `read` comes from `to_placement`, which never sets `maximized`.
    fn event_as(
        host: &FakeMonitorHost<'_>,
        reg: &WindowRegistry,
        kind: WindowEventKind,
        read: Placement,
        maximized: bool,
        now: Instant,
    ) -> Classified {
        let monitors = MonitorHost::monitors(host);
        let seen = persist::Seen {
            state: MonitorHost::window_state(host, "sat-1"),
            maximized,
            monitors: &monitors,
            read: Some(read),
        };
        let (class, _) = persist::window_moved(&mut reg.locked(), "sat-1", seen, now);
        if monitor_check_trigger(kind, Some(class)) {
            run_monitor_step(host, reg, now);
        }
        class
    }

    fn focused(host: &FakeMonitorHost<'_>, reg: &WindowRegistry, now: Instant) {
        if monitor_check_trigger(WindowEventKind::Focused(true), None) {
            run_monitor_step(host, reg, now);
        }
    }

    fn home(reg: &WindowRegistry) -> Option<Placement> {
        Locked::placement_of(&reg.locked(), "sat-1")
    }

    fn rescued_on(reg: &WindowRegistry) -> Option<RescuedOn> {
        Locked::rescued_on_of(&reg.locked(), "sat-1")
    }

    fn on(m: &MonitorInfo) -> Option<RescuedOn> {
        Some(RescuedOn::On(MonitorInfo::key(m)))
    }

    /// Every apply's label, monitor and kind (`true` for a rescue).
    fn applied(host: &FakeMonitorHost<'_>) -> Vec<(String, Option<MonitorInfo>, bool)> {
        host.take_applied()
            .into_iter()
            .map(|(label, placed)| (label, placed.monitor, placed.rescued))
            .collect()
    }

    fn sat(m: MonitorInfo, rescued: bool) -> (String, Option<MonitorInfo>, bool) {
        ("sat-1".to_owned(), Some(m), rescued)
    }

    // ── AC 2 ──

    #[test]
    fn disconnect_then_reconnect_goes_home() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a(), b()]);
        at_home(&reg, &host);
        host.take_applied();
        let t0 = Instant::now();
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0);
        assert_eq!(host.take_applied().len(), 2);
        assert_eq!(Locked::rescued_on_of(&reg.locked(), MAIN_LABEL), on(&a()));
        host.set_monitors(&[a(), b()]);
        run_monitor_step(&host, &reg, t0 + ms(2000));
        let back = host.take_applied();
        let labels: Vec<&str> = back.iter().map(|(l, _)| l.as_str()).collect();
        assert_eq!(labels, [MAIN_LABEL, "sat-1"]);
        for (label, placed) in &back {
            assert!(!placed.rescued);
            assert_eq!(placed.monitor, Some(b()));
            assert_eq!(Locked::placement_of(&reg.locked(), label), Some(on_b()));
            assert_eq!(Locked::rescued_on_of(&reg.locked(), label), None);
        }
    }

    #[test]
    fn a_boot_rescue_goes_home_when_its_monitor_returns() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let t0 = Instant::now();
        let restored = place(
            Some(&on_b()),
            Anchor::MainDefault,
            &[a()],
            CoordSpace::Points,
        );
        apply_tracked(&host, &reg, "sat-1", &restored, t0);
        assert_eq!(rescued_on(&reg), on(&a()));
        host.set_monitors(&[a(), b()]);
        run_monitor_step(&host, &reg, t0 + ms(3000));
        assert_eq!(applied(&host), [sat(a(), true), sat(b(), false)]);
        assert_eq!(home(&reg), Some(on_b()));
        assert_eq!(rescued_on(&reg), None);
    }

    #[test]
    fn a_boot_on_an_empty_list_goes_home_when_monitors_arrive() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[]);
        let t0 = Instant::now();
        let restored = place(Some(&on_b()), Anchor::MainDefault, &[], CoordSpace::Points);
        apply_tracked(&host, &reg, "sat-1", &restored, t0);
        assert_eq!(rescued_on(&reg), Some(RescuedOn::NoMonitor));
        host.take_applied();
        host.set_monitors(&[a(), b()]);
        run_monitor_step(&host, &reg, t0 + ms(3000));
        assert_eq!(applied(&host), [sat(b(), false)]);
        assert_eq!(rescued_on(&reg), None);
    }

    #[test]
    fn a_new_resolution_or_the_other_twin_rescues_with_home_kept() {
        for other in [b_resized(), b_twin()] {
            let reg = WindowRegistry::new();
            let host = sat_at_home(&reg, &[a(), MonitorInfo::clone(&other)]);
            run_monitor_step(&host, &reg, Instant::now());
            assert_eq!(applied(&host), [sat(MonitorInfo::clone(&other), true)]);
            assert_eq!(home(&reg), Some(on_b()));
            assert_eq!(rescued_on(&reg), on(&other));
        }
    }

    #[test]
    fn a_rescued_window_is_not_applied_again_and_is_rescued_again_when_its_monitor_goes() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a(), c()]);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        assert_eq!(applied(&host), [sat(a(), true)]);
        run_monitor_step(&host, &reg, t0 + ms(1000));
        assert_eq!(applied(&host), []);
        host.set_monitors(&[c()]);
        run_monitor_step(&host, &reg, t0 + ms(2000));
        assert_eq!(applied(&host), [sat(c(), true)]);
        assert_eq!(home(&reg), Some(on_b()));
        assert_eq!(rescued_on(&reg), on(&c()));
    }

    #[test]
    fn a_window_with_no_home_is_skipped() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a()]);
        reg.add_satellite(&host, "sat-1").unwrap();
        run_monitor_step(&host, &reg, Instant::now());
        assert_eq!(host.take_applied(), []);
    }

    #[test]
    fn a_minimized_window_keeps_home_and_is_rescued_at_its_focus() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let minimized = WindowState {
            minimized: true,
            ..SHOWN
        };
        host.set_state("sat-1", minimized);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        assert_eq!(applied(&host), []);
        assert_eq!(home(&reg), Some(on_b()));
        host.set_state("sat-1", SHOWN);
        focused(&host, &reg, t0 + ms(5000));
        assert_eq!(applied(&host), [sat(a(), true)]);
    }

    #[test]
    fn a_full_screen_window_is_skipped_and_keeps_home() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let fullscreen = WindowState {
            fullscreen: true,
            ..SHOWN
        };
        host.set_state("sat-1", fullscreen);
        run_monitor_step(&host, &reg, Instant::now());
        assert_eq!(applied(&host), []);
        assert_eq!(home(&reg), Some(on_b()));
        assert_eq!(rescued_on(&reg), None);
    }

    #[test]
    fn a_maximized_window_is_rescued_and_returns_maximized() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let maximized = saved(&b(), 100.0, 50.0, 1000.0, 700.0, true);
        assert!(Locked::set_placement(
            &mut reg.locked(),
            "sat-1",
            Placement::clone(&maximized)
        ));
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        host.set_monitors(&[a(), b()]);
        run_monitor_step(&host, &reg, t0 + ms(2000));
        let both = host.take_applied();
        assert_eq!(both.len(), 2);
        assert!(both.iter().all(|(_, placed)| placed.maximized));
        assert_eq!(home(&reg), Some(maximized));
    }

    #[test]
    fn unplug_and_replug_inside_one_settle_window_ends_home() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        host.set_monitors(&[a(), b()]);
        run_monitor_step(&host, &reg, t0 + ms(100));
        assert_eq!(applied(&host), [sat(a(), true), sat(b(), false)]);
        assert_eq!(home(&reg), Some(on_b()));
        assert_eq!(rescued_on(&reg), None);
    }

    #[test]
    fn an_empty_list_mid_change_changes_nothing() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[]);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        assert_eq!(applied(&host), []);
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0 + ms(100));
        assert_eq!(applied(&host), [sat(a(), true)]);
    }

    #[test]
    fn a_1x_to_2x_rescue_keeps_home_s_logical_size_at_the_target_s_scale() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        run_monitor_step(&host, &reg, Instant::now());
        let [(_, placed)] = <[_; 1]>::try_from(host.take_applied()).unwrap();
        assert_eq!(placed.monitor, Some(a()));
        assert_eq!(placed.size, LogicalSize::new(1000.0, 700.0));
        let (_, size) = native_bounds(&placed, CoordSpace::Physical);
        assert_eq!(size, Size::Physical(PhysicalSize::new(2000, 1400)));
    }

    #[test]
    fn a_rescue_and_a_return_bump_no_version_and_send_no_slice() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let version =
            |reg: &WindowRegistry| Locked::slice_of(&reg.locked(), "sat-1").unwrap().version;
        let before = version(&reg);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        host.set_monitors(&[a(), b()]);
        run_monitor_step(&host, &reg, t0 + ms(2000));
        assert_eq!(version(&reg), before);
        assert!(!host
            .effects
            .borrow()
            .iter()
            .any(|e| matches!(e, Effect::Slice(_))));
    }

    // ── AC 3 ──

    #[test]
    fn a_rescue_s_own_events_keep_home() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        host.take_applied();
        for kind in [
            WindowEventKind::Moved,
            WindowEventKind::Resized,
            WindowEventKind::ScaleFactorChanged,
        ] {
            let class = event(&host, &reg, kind, on_a(220.0), t0 + ms(100));
            assert_eq!(class, Classified::Skip(SkipReason::Settling));
        }
        assert_eq!(home(&reg), Some(on_b()));
        assert_eq!(applied(&host), []);
    }

    #[test]
    fn a_boot_rescue_s_own_events_keep_home() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let t0 = Instant::now();
        let restored = place(
            Some(&on_b()),
            Anchor::MainDefault,
            &[a()],
            CoordSpace::Points,
        );
        apply_tracked(&host, &reg, "sat-1", &restored, t0);
        let class = event(
            &host,
            &reg,
            WindowEventKind::Moved,
            on_a(220.0),
            t0 + ms(300),
        );
        assert_eq!(class, Classified::Skip(SkipReason::Settling));
        assert_eq!(home(&reg), Some(on_b()));
    }

    #[test]
    fn the_os_s_move_after_the_list_changed_keeps_home_and_rescues() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let class = event(
            &host,
            &reg,
            WindowEventKind::Moved,
            on_a(10.0),
            Instant::now(),
        );
        assert_eq!(class, Classified::OsRelocation);
        assert_eq!(applied(&host), [sat(a(), true)]);
        assert_eq!(home(&reg), Some(on_b()));
    }

    #[test]
    fn the_os_s_move_before_the_notification_is_reverted_before_the_rescue() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a(), b()]);
        let t0 = Instant::now();
        let class = event(&host, &reg, WindowEventKind::Moved, on_a(10.0), t0);
        assert_eq!(class, Classified::Person { maximized: false });
        assert_eq!(home(&reg), Some(on_a(10.0)));
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0 + ms(500));
        let [(_, placed)] = <[_; 1]>::try_from(host.take_applied()).unwrap();
        assert!(placed.rescued);
        assert_eq!(placed.home, Some(on_b()), "the revert came first");
        assert_eq!(home(&reg), Some(on_b()));
        assert_eq!(
            Locked::previous_home_of(&reg.locked(), "sat-1"),
            None,
            "used up"
        );
    }

    #[test]
    fn a_rescued_window_the_person_maximizes_stays_put_with_one_notice() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a(), b()]);
        reg.ready(&host, "sat-1").unwrap();
        let t0 = Instant::now();
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0);
        assert_eq!(rescued_on(&reg), on(&a()));
        let read = saved(&a(), 0.0, 25.0, 1440.0, 875.0, false);
        let zoomed = Placement {
            maximized: true,
            ..Placement::clone(&read)
        };
        let class = event_as(
            &host,
            &reg,
            WindowEventKind::Resized,
            Placement::clone(&read),
            true,
            t0 + ms(2000),
        );
        assert_eq!(class, Classified::Person { maximized: true });
        assert_eq!(
            home(&reg),
            Some(Placement::clone(&zoomed)),
            "its home is on the rescue monitor, maximized"
        );
        assert_eq!(rescued_on(&reg), None);
        let class = event_as(
            &host,
            &reg,
            WindowEventKind::Resized,
            read,
            true,
            t0 + ms(2100),
        );
        assert_eq!(
            class,
            Classified::Person { maximized: true },
            "not the OS's"
        );
        focused(&host, &reg, t0 + ms(2200));
        let effects = std::mem::take(&mut *host.effects.borrow_mut());
        let applies = effects
            .iter()
            .filter(|e| matches!(e, Effect::Applied(..)))
            .count();
        let notices = effects
            .iter()
            .filter(|e| matches!(e, Effect::Rescued(..)))
            .count();
        assert_eq!((applies, notices), (1, 1), "{effects:?}");
        assert_eq!(home(&reg), Some(zoomed));
    }

    #[test]
    fn a_rescued_window_maximized_at_home_keeps_its_home_and_its_rescue() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a(), b()]);
        reg.ready(&host, "sat-1").unwrap();
        let maximized_home = Placement {
            maximized: true,
            ..on_b()
        };
        assert!(Locked::set_placement(
            &mut reg.locked(),
            "sat-1",
            Placement::clone(&maximized_home)
        ));
        let t0 = Instant::now();
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0);
        assert_eq!(rescued_on(&reg), on(&a()));
        let read = saved(&a(), 0.0, 25.0, 1440.0, 875.0, false);
        let class = event_as(
            &host,
            &reg,
            WindowEventKind::Resized,
            read,
            true,
            t0 + ms(2000),
        );
        assert_eq!(class, Classified::Person { maximized: true });
        assert_eq!(home(&reg), Some(maximized_home), "its home is untouched");
        assert_eq!(rescued_on(&reg), on(&a()), "still rescued");
    }

    #[test]
    fn a_move_and_a_scale_change_before_the_notification_keep_the_first_home() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a(), b()]);
        let t0 = Instant::now();
        event(&host, &reg, WindowEventKind::Moved, on_a(10.0), t0);
        event(
            &host,
            &reg,
            WindowEventKind::ScaleFactorChanged,
            on_a(20.0),
            t0 + ms(200),
        );
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0 + ms(500));
        assert_eq!(home(&reg), Some(on_b()));
    }

    #[test]
    fn the_before_rule_holds_at_exactly_one_second_and_not_after() {
        for (after, home_after) in [(1000, on_b()), (1100, on_a(10.0))] {
            let reg = WindowRegistry::new();
            let host = sat_at_home(&reg, &[a(), b()]);
            let t0 = Instant::now();
            event(&host, &reg, WindowEventKind::Moved, on_a(10.0), t0);
            host.set_monitors(&[a()]);
            run_monitor_step(&host, &reg, t0 + ms(after));
            assert_eq!(home(&reg), Some(home_after), "{after} ms");
        }
    }

    #[test]
    fn a_person_s_move_of_a_rescued_window_is_home_at_once_and_not_reverted() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        let class = event(
            &host,
            &reg,
            WindowEventKind::Moved,
            on_a(50.0),
            t0 + ms(600),
        );
        assert_eq!(class, Classified::Person { maximized: false });
        focused(&host, &reg, t0 + ms(800));
        assert_eq!(home(&reg), Some(on_a(50.0)));
        assert_eq!(rescued_on(&reg), None);
    }

    #[test]
    fn a_drag_0_8_s_after_a_revert_stays() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a(), b()]);
        let t0 = Instant::now();
        event(&host, &reg, WindowEventKind::Moved, on_a(10.0), t0);
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0 + ms(500));
        assert_eq!(home(&reg), Some(on_b()));
        let class = event(
            &host,
            &reg,
            WindowEventKind::Moved,
            on_a(70.0),
            t0 + ms(1300),
        );
        assert_eq!(class, Classified::Person { maximized: false });
        run_monitor_step(&host, &reg, t0 + ms(1400));
        assert_eq!(home(&reg), Some(on_a(70.0)));
    }

    #[test]
    fn a_rescued_window_s_focus_keeps_its_rescue_and_home() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        host.take_applied();
        focused(&host, &reg, t0 + ms(2000));
        assert_eq!(applied(&host), []);
        assert_eq!(rescued_on(&reg), on(&a()));
        assert_eq!(home(&reg), Some(on_b()));
    }

    #[test]
    fn a_homeless_main_s_move_writes_main_placement() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a()]);
        let seen = persist::Seen {
            state: SHOWN,
            maximized: false,
            monitors: &[a()],
            read: Some(on_a(5.0)),
        };
        let (class, _) = persist::window_moved(&mut reg.locked(), MAIN_LABEL, seen, Instant::now());
        assert!(monitor_check_trigger(WindowEventKind::Moved, Some(class)));
        run_monitor_step(&host, &reg, Instant::now());
        assert_eq!(
            Locked::placement_of(&reg.locked(), MAIN_LABEL),
            Some(on_a(5.0))
        );
        assert_eq!(host.take_applied(), []);
    }

    #[test]
    fn a_person_s_move_2_s_after_a_rescue_is_home_and_stays_when_the_monitor_returns() {
        let reg = WindowRegistry::new();
        let host = sat_at_home(&reg, &[a()]);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        event(
            &host,
            &reg,
            WindowEventKind::Moved,
            on_a(80.0),
            t0 + ms(2000),
        );
        host.take_applied();
        host.set_monitors(&[a(), b()]);
        run_monitor_step(&host, &reg, t0 + ms(4000));
        assert_eq!(applied(&host), []);
        assert_eq!(home(&reg), Some(on_a(80.0)));
    }

    #[test]
    fn a_hidden_window_is_read_and_skipped() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a()]);
        at_home(&reg, &host);
        host.take_applied();
        host.set_state("sat-1", WindowState::default());
        run_monitor_step(&host, &reg, Instant::now());
        let applied = host.take_applied();
        assert_eq!(applied.len(), 1);
        assert_eq!(applied[0].0, MAIN_LABEL);
    }
}

#[cfg(test)]
mod step {
    use super::fixtures::*;
    use super::*;

    fn window(home: Option<Placement>, rescued_on: Option<RescuedOn>) -> StepWindow {
        StepWindow {
            label: "sat-1".to_owned(),
            home,
            rescued_on,
            previous_home: None,
            state: SHOWN,
        }
    }

    #[test]
    fn the_step_logs_at_info_only_when_it_changes_something() {
        assert_eq!(step_level(&[]), log::Level::Debug);
        let changes = on_monitors_changed(&[window(Some(on_b()), None)], &[a()], Instant::now());
        assert_eq!(step_level(&changes), log::Level::Info);
    }

    #[test]
    fn the_log_clock_reads_to_the_millisecond() {
        let clock = clock();
        let digits = |r: std::ops::Range<usize>| clock[r].bytes().all(|b| b.is_ascii_digit());
        assert_eq!(clock.len(), 12, "{clock}");
        assert!(
            digits(0..2) && digits(3..5) && digits(6..8) && digits(9..12),
            "{clock}"
        );
        assert_eq!((&clock[2..3], &clock[5..6], &clock[8..9]), (":", ":", "."));
    }

    #[test]
    fn a_window_whose_monitor_is_gone_is_rescued_with_home_kept() {
        let changes = on_monitors_changed(&[window(Some(on_b()), None)], &[a()], Instant::now());
        let [PlacementChange::Rescue { label, placed }] = changes.as_slice() else {
            panic!("{changes:?}")
        };
        assert_eq!(label, "sat-1");
        assert_eq!(placed.monitor, Some(a()));
        assert_eq!(placed.home, Some(on_b()));
    }

    #[test]
    fn a_window_at_home_changes_nothing() {
        let w = window(Some(on_b()), None);
        assert_eq!(on_monitors_changed(&[w], &[a(), b()], Instant::now()), []);
    }

    #[test]
    fn a_rescued_window_whose_monitor_matches_again_returns() {
        let w = window(Some(on_b()), Some(RescuedOn::On(MonitorInfo::key(&a()))));
        let changes = on_monitors_changed(&[w], &[a(), b()], Instant::now());
        let [PlacementChange::Return { placed, .. }] = changes.as_slice() else {
            panic!("{changes:?}")
        };
        assert_eq!(placed.monitor, Some(b()));
        assert!(placed.record);
    }

    #[test]
    fn a_window_already_rescued_onto_the_target_is_not_applied_again() {
        let w = window(Some(on_b()), Some(RescuedOn::On(MonitorInfo::key(&a()))));
        assert_eq!(on_monitors_changed(&[w], &[a()], Instant::now()), []);
    }

    #[test]
    fn a_no_monitor_rescue_is_rescued_onto_a_monitor_or_returns() {
        let w = window(Some(on_b()), Some(RescuedOn::NoMonitor));
        let changes = on_monitors_changed(std::slice::from_ref(&w), &[a()], Instant::now());
        assert!(matches!(
            changes.as_slice(),
            [PlacementChange::Rescue { .. }]
        ));
        let changes = on_monitors_changed(&[w], &[a(), b()], Instant::now());
        assert!(matches!(
            changes.as_slice(),
            [PlacementChange::Return { .. }]
        ));
    }

    #[test]
    fn skipped_windows_and_an_empty_list_change_nothing() {
        let now = Instant::now();
        assert_eq!(on_monitors_changed(&[window(None, None)], &[a()], now), []);
        assert_eq!(
            on_monitors_changed(&[window(Some(on_b()), None)], &[], now),
            []
        );
        for state in [
            WindowState::default(),
            WindowState {
                minimized: true,
                ..SHOWN
            },
            WindowState {
                fullscreen: true,
                ..SHOWN
            },
        ] {
            let w = StepWindow {
                state,
                ..window(Some(on_b()), None)
            };
            assert_eq!(on_monitors_changed(&[w], &[a()], now), [], "{state:?}");
        }
    }

    #[test]
    fn a_name_only_match_is_a_rescue_on_that_monitor() {
        let changes = on_monitors_changed(
            &[window(Some(on_b()), None)],
            &[a(), b_resized()],
            Instant::now(),
        );
        let [PlacementChange::Rescue { placed, .. }] = changes.as_slice() else {
            panic!("{changes:?}")
        };
        assert_eq!(placed.monitor, Some(b_resized()));
        assert_eq!(placed.home, Some(on_b()));
    }

    #[test]
    fn a_maximized_home_is_rescued_maximized() {
        let home = saved(&b(), 100.0, 50.0, 1000.0, 700.0, true);
        let changes = on_monitors_changed(&[window(Some(home), None)], &[a()], Instant::now());
        let [PlacementChange::Rescue { placed, .. }] = changes.as_slice() else {
            panic!("{changes:?}")
        };
        assert!(placed.maximized);
    }

    #[test]
    fn a_held_previous_home_on_a_gone_monitor_is_reverted_before_the_rescue() {
        let at = Instant::now();
        let moved_to_a = saved(&a(), 10.0, 10.0, 1000.0, 700.0, false);
        for (after, reverts) in [
            (Duration::from_millis(500), true),
            (Duration::from_secs(1), true),
            (Duration::from_millis(1100), false),
        ] {
            let w = StepWindow {
                previous_home: Some((on_b(), at)),
                ..window(Some(Placement::clone(&moved_to_a)), None)
            };
            let changes = on_monitors_changed(&[w], &[a()], at + after);
            if reverts {
                let [PlacementChange::RevertHome { placement, .. }, PlacementChange::Rescue { placed, .. }] =
                    changes.as_slice()
                else {
                    panic!("{after:?}: {changes:?}")
                };
                assert_eq!(placement, &on_b());
                assert_eq!(placed.home, Some(on_b()));
            } else {
                assert_eq!(changes, [], "{after:?}: the move was the person's");
            }
        }
    }

    #[test]
    fn a_held_previous_home_whose_monitor_is_still_there_is_kept() {
        let at = Instant::now();
        let w = StepWindow {
            previous_home: Some((on_b(), at)),
            ..window(Some(saved(&a(), 10.0, 10.0, 1000.0, 700.0, false)), None)
        };
        assert_eq!(on_monitors_changed(&[w], &[a(), b()], at), []);
    }
}

#[cfg(test)]
mod observer {
    use super::*;
    use std::cell::RefCell;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Once};

    #[derive(Default)]
    struct FakeObserverHost {
        registered: RefCell<Vec<(ObserverQueue, ScreenBlock)>>,
    }

    impl ObserverHost for FakeObserverHost {
        fn observe_screens(&self, queue: ObserverQueue, block: ScreenBlock) {
            self.registered.borrow_mut().push((queue, block));
        }
    }

    fn counting(runs: &Arc<AtomicUsize>) -> ScreenBlock {
        let runs = Arc::clone(runs);
        Box::new(move || {
            runs.fetch_add(1, Ordering::SeqCst);
        })
    }

    #[test]
    fn registration_runs_once_however_often_setup_calls_it() {
        let host = FakeObserverHost::default();
        let once = Once::new();
        let runs = Arc::new(AtomicUsize::new(0));
        for _ in 0..3 {
            register_screen_observer(&host, &once, counting(&runs));
        }
        assert_eq!(host.registered.borrow().len(), 1);
    }

    #[test]
    fn the_block_is_captured_on_the_main_queue() {
        let host = FakeObserverHost::default();
        let runs = Arc::new(AtomicUsize::new(0));
        register_screen_observer(&host, &Once::new(), counting(&runs));
        let registered = host.registered.borrow();
        let [(queue, _)] = registered.as_slice() else {
            panic!("one registration");
        };
        assert_eq!(*queue, ObserverQueue::Main);
        assert_eq!(
            runs.load(Ordering::SeqCst),
            0,
            "nothing runs at registration"
        );
    }

    #[test]
    fn each_notification_runs_the_step_once() {
        let host = FakeObserverHost::default();
        let runs = Arc::new(AtomicUsize::new(0));
        register_screen_observer(&host, &Once::new(), counting(&runs));
        let registered = host.registered.borrow();
        let (_, block) = &registered[0];
        block();
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        block();
        assert_eq!(runs.load(Ordering::SeqCst), 2);
    }
}

#[cfg(test)]
mod notice {
    use super::fake_host::*;
    use super::fixtures::*;
    use super::*;
    use crate::windows::registry::{WindowHost, RESCUED_EVENT};
    use std::sync::{Arc, Mutex};
    use tauri::Listener;

    /// `sat-1`, ready and at home on `b`.
    fn ready_at_home<'r>(reg: &'r WindowRegistry, monitors: &[MonitorInfo]) -> FakeMonitorHost<'r> {
        let host = FakeMonitorHost::new(reg, monitors);
        reg.add_satellite(&host, "sat-1").unwrap();
        reg.ready(&host, "sat-1").unwrap();
        assert!(Locked::set_placement(&mut reg.locked(), "sat-1", on_b()));
        host.effects.borrow_mut().clear();
        host
    }

    fn notices(host: &FakeMonitorHost<'_>) -> Vec<(String, RescueReason)> {
        let effects = std::mem::take(&mut *host.effects.borrow_mut());
        Iterator::collect(effects.into_iter().filter_map(|e| match e {
            Effect::Rescued(label, reason) => Some((label, reason)),
            _ => None,
        }))
    }

    fn gone() -> Vec<(String, RescueReason)> {
        vec![("sat-1".to_owned(), RescueReason::DisplayGone)]
    }

    #[test]
    fn a_rescue_tells_the_window_once_and_a_re_rescue_or_return_says_nothing() {
        let reg = WindowRegistry::new();
        let c = c();
        let host = ready_at_home(&reg, &[a(), MonitorInfo::clone(&c)]);
        let t0 = Instant::now();
        run_monitor_step(&host, &reg, t0);
        assert_eq!(notices(&host), gone());
        host.set_monitors(&[MonitorInfo::clone(&c)]);
        run_monitor_step(&host, &reg, t0 + ms(1000));
        assert_eq!(notices(&host), [], "a rescue while rescued");
        host.set_monitors(&[c, b()]);
        run_monitor_step(&host, &reg, t0 + ms(2000));
        assert_eq!(notices(&host), [], "a return");
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0 + ms(3000));
        assert_eq!(notices(&host), gone(), "again after it went home");
    }

    #[test]
    fn a_name_only_rescue_says_nothing() {
        let reg = WindowRegistry::new();
        let host = ready_at_home(&reg, &[a(), b_resized()]);
        run_monitor_step(&host, &reg, Instant::now());
        assert_eq!(host.take_applied().len(), 1);
        assert_eq!(notices(&host), []);
    }

    #[test]
    fn no_monitor_says_nothing_until_a_monitor_arrives() {
        let reg = WindowRegistry::new();
        let host = ready_at_home(&reg, &[]);
        let t0 = Instant::now();
        let restored = place(Some(&on_b()), Anchor::MainDefault, &[], CoordSpace::Points);
        apply_tracked(&host, &reg, "sat-1", &restored, t0);
        assert_eq!(notices(&host), []);
        host.set_monitors(&[a()]);
        run_monitor_step(&host, &reg, t0 + ms(1000));
        assert_eq!(notices(&host), gone());
        run_monitor_step(&host, &reg, t0 + ms(2000));
        assert_eq!(notices(&host), []);
    }

    #[test]
    fn a_window_that_is_not_ready_holds_its_notice_until_ready() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a()]);
        reg.add_satellite(&host, "sat-1").unwrap();
        assert!(Locked::set_placement(&mut reg.locked(), "sat-1", on_b()));
        let restored = place(
            Some(&on_b()),
            Anchor::MainDefault,
            &[a()],
            CoordSpace::Points,
        );
        apply_tracked(&host, &reg, "sat-1", &restored, Instant::now());
        assert_eq!(notices(&host), [], "held while pending");
        reg.ready(&host, "sat-1").unwrap();
        assert_eq!(notices(&host), gone());
        reg.ready(&host, "sat-1").unwrap();
        assert_eq!(notices(&host), [], "sent once");
    }

    #[test]
    fn main_holds_its_boot_notice_until_its_first_ready() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a()]);
        assert!(Locked::set_placement(&mut reg.locked(), MAIN_LABEL, on_b()));
        let restored = place(
            Some(&on_b()),
            Anchor::MainDefault,
            &[a()],
            CoordSpace::Points,
        );
        apply_tracked(&host, &reg, MAIN_LABEL, &restored, Instant::now());
        assert_eq!(notices(&host), []);
        reg.ready(&host, MAIN_LABEL).unwrap();
        assert_eq!(
            notices(&host),
            [(MAIN_LABEL.to_owned(), RescueReason::DisplayGone)]
        );
    }

    #[test]
    fn a_return_before_ready_drops_the_held_notice() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a()]);
        reg.add_satellite(&host, "sat-1").unwrap();
        assert!(Locked::set_placement(&mut reg.locked(), "sat-1", on_b()));
        let t0 = Instant::now();
        let restored = place(
            Some(&on_b()),
            Anchor::MainDefault,
            &[a()],
            CoordSpace::Points,
        );
        apply_tracked(&host, &reg, "sat-1", &restored, t0);
        host.set_monitors(&[a(), b()]);
        run_monitor_step(&host, &reg, t0 + ms(1000));
        reg.ready(&host, "sat-1").unwrap();
        assert_eq!(notices(&host), []);
    }

    #[test]
    fn the_notice_reaches_only_the_rescued_window_with_the_reason_alone() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let seen: Arc<Mutex<Vec<(String, serde_json::Value)>>> = Arc::default();
        for label in [MAIN_LABEL, "sat-1"] {
            let window =
                tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::default())
                    .build()
                    .unwrap();
            let seen = Arc::clone(&seen);
            let me = label.to_owned();
            Listener::listen(&window, RESCUED_EVENT, move |event| {
                let payload = serde_json::from_str(event.payload()).unwrap();
                seen.lock().unwrap().push((me.clone(), payload));
            });
        }
        WindowHost::emit_rescued(app.handle(), "sat-1", RescueReason::DisplayGone);
        assert_eq!(
            *seen.lock().unwrap(),
            [(
                "sat-1".to_owned(),
                serde_json::json!({ "reason": "displayGone" })
            )]
        );
    }
}

#[cfg(test)]
mod untracked {
    use super::fake_host::*;
    use super::fixtures::*;
    use super::*;
    use std::cell::Cell;

    fn reading() -> Reading {
        Reading {
            state: WindowState {
                visible: true,
                minimized: false,
                fullscreen: false,
            },
            maximized: false,
            monitors: vec![a()],
            read: None,
        }
    }

    #[test]
    fn an_untracked_label_reads_nothing_and_a_tracked_one_reads_once() {
        let reg = WindowRegistry::new();
        let host = FakeMonitorHost::new(&reg, &[a()]);
        reg.add_satellite(&host, "sat-1").unwrap();
        let reads = Cell::new(0);
        let read = || {
            reads.set(reads.get() + 1);
            reading()
        };
        let (class, arm) = classify_window_event(&reg, "stray", read);
        assert_eq!(class, Classified::Skip(SkipReason::Untracked));
        assert!(!arm);
        assert_eq!(reads.get(), 0, "an untracked label was read");
        let (class, _) = classify_window_event(&reg, "sat-1", read);
        assert_eq!(class, Classified::Person { maximized: false });
        assert_eq!(reads.get(), 1);
    }

    #[test]
    fn an_untracked_event_does_not_run_the_monitor_step() {
        let class = Some(Classified::Skip(SkipReason::Untracked));
        assert!(!monitor_check_trigger(WindowEventKind::Moved, class));
        assert!(!monitor_check_trigger(WindowEventKind::Resized, class));
        assert!(!monitor_check_trigger(
            WindowEventKind::ScaleFactorChanged,
            class
        ));
    }
}

#[cfg(test)]
mod trigger {
    use super::*;

    const PERSON: Classified = Classified::Person { maximized: false };

    #[test]
    fn the_step_runs_for_these_events() {
        for (kind, class) in [
            (WindowEventKind::Moved, Some(PERSON)),
            (WindowEventKind::Moved, Some(Classified::OsRelocation)),
            (WindowEventKind::ScaleFactorChanged, Some(PERSON)),
            (
                WindowEventKind::ScaleFactorChanged,
                Some(Classified::OsRelocation),
            ),
            (WindowEventKind::Resized, Some(Classified::OsRelocation)),
            (WindowEventKind::Focused(true), None),
        ] {
            assert!(monitor_check_trigger(kind, class), "{kind:?} {class:?}");
        }
    }

    #[test]
    fn and_not_for_these() {
        for (kind, class) in [
            (
                WindowEventKind::Moved,
                Some(Classified::Skip(SkipReason::Settling)),
            ),
            (
                WindowEventKind::Moved,
                Some(Classified::Skip(SkipReason::Minimized)),
            ),
            (WindowEventKind::Resized, Some(PERSON)),
            (WindowEventKind::Focused(false), None),
            (WindowEventKind::Other, None),
        ] {
            assert!(!monitor_check_trigger(kind, class), "{kind:?} {class:?}");
        }
    }

    /// The hook maps tauri's event in one `match` in `lib.rs`, and classifies only the three
    /// geometry kinds.
    #[test]
    fn the_hook_maps_the_event_in_one_match() {
        let lib = include_str!("../lib.rs");
        assert_eq!(lib.matches("fn window_event_kind(").count(), 1);
        assert_eq!(lib.matches("window_event_kind(event)").count(), 1);
        assert_eq!(lib.matches("monitor_check_trigger(").count(), 1);
    }
}

#[cfg(test)]
mod main_boot {
    use super::fixtures::*;
    use super::*;

    const P: CoordSpace = CoordSpace::Points;

    #[test]
    fn main_is_placed_with_its_saved_placement() {
        let home = saved(&b(), 100.0, 50.0, 1000.0, 700.0, false);
        let placed = main_placed(Some(&home), &[a(), b()], P);
        assert_eq!(placed.position, Some(LogicalPosition::new(100.0, 50.0)));
        assert_eq!(placed.size, LogicalSize::new(1000.0, 700.0));
        assert_eq!(placed.monitor, Some(b()));
        assert!(placed.record);
        assert_eq!(placed.home, Some(home));
    }

    #[test]
    fn without_a_saved_placement_main_keeps_today_s_default_and_records_nothing() {
        let placed = main_placed(None, &[a(), b()], P);
        assert_eq!(placed.position, None, "the OS places it");
        assert_eq!(placed.size, MAIN_DEFAULT);
        assert!(
            !placed.record,
            "a first run with no move writes no mainPlacement"
        );
        let none = main_placed(None, &[], P);
        assert_eq!(none.size, MAIN_DEFAULT);
        assert!(!none.record);
    }

    #[test]
    fn main_on_a_missing_monitor_is_rescued_and_its_home_kept() {
        let gone = monitor(
            Some("Gone"),
            (5000, 0),
            (1920, 1080),
            ((5000, 0), (1920, 1080)),
            1.0,
        );
        let home = saved(&gone, 100.0, 50.0, 1000.0, 700.0, false);
        let placed = main_placed(Some(&home), &[a(), b()], P);
        assert!(placed.rescued);
        assert!(!placed.record, "the saved home stays as it was");
        assert_eq!(placed.monitor, Some(a()));
    }

    /// tauri's mock runtime records no window calls, so the order is read from the setup itself:
    /// `main` is created hidden, and `.setup()` places it right after boot loads its placement,
    /// before the frontend can show it (after `report_main_state_applied`).
    #[test]
    fn main_is_placed_in_setup_after_boot_while_still_hidden() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        let main = &conf["app"]["windows"][0];
        assert!(main.get("label").is_none() || main["label"] == MAIN_LABEL);
        assert_eq!(main["visible"], false, "main starts hidden");
        let lib = include_str!("../lib.rs");
        let setup = lib.find(".setup(move |app|").expect(".setup(");
        let boot = lib.find("windows::persist::boot(&handle").expect("boot");
        let place = lib.find("windows::placement::place_main(&handle").expect("place_main");
        assert!(setup < boot && boot < place, "placed in setup, after boot");
        let between = &lib[boot..place];
        assert!(!between.contains(".show("), "nothing shows main before it is placed");
    }
}
