// SPDX-License-Identifier: MIT
//! The browser engine (CEF) inside the app, on the main thread.
//!
//! - **At launch** ([`prepare`]): the shared `NSApplication` becomes a class that speaks CEF's
//!   `CrAppProtocol`/`CefAppProtocol` (tao then reuses that instance), and the framework loads
//!   from the bundle's `Contents/Frameworks`, before the app starts any thread.
//! - **On the first Browser tab** ([`open`]): CEF starts on an external message pump driven from
//!   our event loop, and a local event monitor watches for the person's own input in a page.
//! - **Each tab** is one Alloy-style browser created as a child view of its window's content view,
//!   with a click-through overlay view above it on the same rect, and an in-process DevTools
//!   observer: no debugging port.
//!
//! A tab dragged to another window moves its two views there (`reparent`). A closed tab is hidden
//! at once and destroyed after a grace ([`release`], then [`close`]). The helpers run sandboxed.
//! The engine keeps the person's profile across restarts (`super::profile`): logins, cookies and
//! the cache.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::c_void;
use std::os::raw::c_int;
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

// The handler macros name cef's traits unqualified, so they come in with everything else.
use cef::library_loader::LibraryLoader;
use cef::*;
use cef::application_mac::{CefAppProtocol, CrAppControlProtocol, CrAppProtocol};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObjectProtocol};
use objc2::{define_class, msg_send, ClassType, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSApp, NSApplication, NSAutoresizingMaskOptions, NSEvent, NSEventMask, NSEventModifierFlags,
    NSEventType, NSResponder, NSView, NSWindowOrderingMode, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::oneshot;

use super::{
    cdp_answered, favicon, forget, person_input, popup_event, popup_of, set_tab, update_state,
    EngineStatus, ENGINE_MISSING, POPUP_EVENT,
};

/// The helper app CEF starts its subprocesses from; the GPU, renderer, plugin and alerts helpers
/// are named after it with " (GPU)" and so on.
pub const HELPER_NAME: &str = "CodeSense Helper";
const FRAMEWORK: &str = "Chromium Embedded Framework.framework";
/// A new page's size until its tab places it: a laptop window's page, so a page an agent drives
/// before its tab shows lays out as a person would see it.
const INITIAL_SIZE: (i32, i32) = (1280, 800);
/// How often the engine's work runs while the last pages close, at quit (the running engine's
/// work is scheduled: `schedule_work`).
const PUMP_EVERY: Duration = Duration::from_millis(10);

/// The shared `NSApplication` is ours: set once, before the event loop.
static APP_CLASS: AtomicBool = AtomicBool::new(false);
/// The framework loaded at launch ([`prepare`]).
static LOADED: AtomicBool = AtomicBool::new(false);
/// The engine started (and so must shut down).
static STARTED: AtomicBool = AtomicBool::new(false);
/// The app is quitting: the pump stops.
static STOPPING: AtomicBool = AtomicBool::new(false);
static APP: OnceLock<AppHandle> = OnceLock::new();
/// Why the engine can't start, once a start failed: it isn't tried again.
static FAILED: Mutex<Option<String>> = Mutex::new(None);
/// A start is asked for and hasn't run yet ([`started`]).
static START_PENDING: AtomicBool = AtomicBool::new(false);
/// Who waits for the start, answered when it has run.
static START_WAITERS: Mutex<Vec<oneshot::Sender<Result<(), String>>>> = Mutex::new(Vec::new());
/// The subtype of the application-defined event that runs the start (`sendEvent:`).
const START_EVENT: i16 = 0x5EF;
/// How often the start event is posted again until the start has run, and how many times at most
/// for one ask (10 s): a later tab asks again.
const START_RETRY: Duration = Duration::from_millis(250);
const START_TRIES: u32 = 40;
/// How long a tab waits for the start before saying so (the start itself keeps trying).
const START_WAIT: Duration = Duration::from_secs(15);

thread_local! {
    static TABS: RefCell<HashMap<String, Tab>> = RefCell::new(HashMap::new());
}

/// Runs `f` on this thread's tabs, through a `LocalKey::with` the X1 census can resolve.
fn with_tabs<R>(f: impl FnOnce(&RefCell<HashMap<String, Tab>>) -> R) -> R {
    std::thread::LocalKey::with(&TABS, f)
}

/// One Browser tab's views, on the main thread.
struct Tab {
    browser: Browser,
    cef_view: Retained<NSView>,
    overlay: Retained<OverlayView>,
    content: Retained<NSView>,
    frame: NSRect,
    shown: bool,
    /// The page is fullscreen: its views cover the window ([`cover`]).
    fullscreen: bool,
    /// The window went fullscreen for the page, so it leaves fullscreen with it.
    window_fullscreen: bool,
    /// Closed, waiting out the grace before it is destroyed.
    released: bool,
    _devtools: Option<Registration>,
}

// ---- The application class CEF needs ----------------------------------------------------------

pub struct BrowserApplicationIvars {
    handling_send_event: Cell<Bool>,
}

define_class!(
    #[unsafe(super(NSApplication))]
    #[name = "CodeSenseBrowserApplication"]
    #[ivars = BrowserApplicationIvars]
    pub struct BrowserApplication;

    impl BrowserApplication {
        #[unsafe(method(sendEvent:))]
        unsafe fn send_event(&self, event: &NSEvent) {
            if event.r#type() == NSEventType::ApplicationDefined && event.subtype().0 == START_EVENT {
                on_start_event();
                return;
            }
            let was = self.ivars().handling_send_event.get();
            self.ivars().handling_send_event.set(Bool::YES);
            let _: () = msg_send![super(self), sendEvent: event];
            self.ivars().handling_send_event.set(was);
        }
    }

    unsafe impl CrAppControlProtocol for BrowserApplication {
        #[unsafe(method(setHandlingSendEvent:))]
        unsafe fn _set_handling_send_event(&self, handling: Bool) {
            self.ivars().handling_send_event.set(handling);
        }
    }

    unsafe impl CrAppProtocol for BrowserApplication {
        #[unsafe(method(isHandlingSendEvent))]
        unsafe fn _is_handling_send_event(&self) -> Bool {
            self.ivars().handling_send_event.get()
        }
    }

    unsafe impl CefAppProtocol for BrowserApplication {}
);

/// Readies the engine at launch, before the app starts any thread: the framework loads, then the
/// shared application becomes a [`BrowserApplication`] (before anything creates `NSApp`). The load
/// comes first because making the shared application starts AppKit's own threads.
pub fn prepare() {
    let Some(mtm) = MainThreadMarker::new() else { return };
    load_framework();
    let _app: Retained<AnyObject> =
        unsafe { msg_send![BrowserApplication::class(), sharedApplication] };
    APP_CLASS.store(NSApp(mtm).isKindOfClass(BrowserApplication::class()), Ordering::SeqCst);
}

/// Loads the framework for the app's life. It swaps `malloc` as it loads: a block another thread
/// allocated before the load and frees after it traps inside the framework. So it loads only while
/// this is the one thread; with another already running, the Browser tab says why instead of the
/// app crashing.
fn load_framework() {
    if files_missing() {
        return;
    }
    if let Some(threads) = codesense_platform::process::own_thread_count().filter(|n| *n > 1) {
        *FAILED.lock().unwrap() = Some(format!(
            "The browser engine didn't load: {threads} threads were already running at launch."
        ));
        return;
    }
    let Ok(exe) = std::env::current_exe() else { return };
    let loader = LibraryLoader::new(&exe, false);
    if loader.load() {
        // Loaded for the app's life: dropping the loader unloads the framework.
        std::mem::forget(loader);
        let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
        LOADED.store(true, Ordering::SeqCst);
    }
}

// ---- The overlay ------------------------------------------------------------------------------

define_class!(
    /// A view over a tab's page that draws but never takes a click: its `hitTest:` is nil, so
    /// every click lands on the page under it. Agents draw their pointer in it.
    #[unsafe(super(NSView))]
    #[name = "CodeSenseBrowserOverlay"]
    #[thread_kind = MainThreadOnly]
    pub struct OverlayView;

    impl OverlayView {
        #[unsafe(method(hitTest:))]
        fn hit_test(&self, _point: NSPoint) -> *mut NSView {
            std::ptr::null_mut()
        }
    }
);

impl OverlayView {
    fn new(mtm: MainThreadMarker, frame: NSRect) -> Retained<Self> {
        let this: Retained<Self> = unsafe { msg_send![Self::alloc(mtm), initWithFrame: frame] };
        this.setWantsLayer(true);
        this
    }
}

/// A tab's overlay, for an agent to draw in. Main thread only.
#[allow(dead_code)]
pub struct OverlayHandle {
    /// The view, layer-backed: draw with sublayers of its `layer()`, or add subviews.
    pub view: Retained<NSView>,
    /// Its frame in its window's content view, the same as the page's.
    pub frame: NSRect,
}

/// The overlay over `key`'s page.
#[allow(dead_code)]
pub fn overlay(key: &str) -> Option<OverlayHandle> {
    MainThreadMarker::new()?;
    with_tabs(|tabs| {
        tabs.borrow().get(key).map(|tab| OverlayHandle {
            view: Retained::into_super(tab.overlay.clone()),
            frame: tab.frame,
        })
    })
}

// ---- Starting the engine ----------------------------------------------------------------------

/// The bundle's `Contents/`, from the app's executable in `Contents/MacOS/`.
fn contents_dir() -> Option<PathBuf> {
    let exe = Result::ok(std::env::current_exe())?;
    Some(exe.parent()?.parent()?.to_path_buf())
}

fn helper_exe(contents: &Path) -> PathBuf {
    contents
        .join("Frameworks")
        .join(format!("{HELPER_NAME}.app"))
        .join("Contents/MacOS")
        .join(HELPER_NAME)
}

/// Why the engine can't run in this app, or `None` when it can.
fn missing() -> Option<String> {
    (!APP_CLASS.load(Ordering::SeqCst) || files_missing()).then(|| ENGINE_MISSING.into())
}

/// Whether this bundle lacks the framework or its helper (outside a bundle, nothing is missing).
fn files_missing() -> bool {
    contents_dir().is_some_and(|contents| {
        !(contents.join("Frameworks").join(FRAMEWORK).is_dir() && helper_exe(&contents).is_file())
    })
}

pub fn status() -> EngineStatus {
    let reason = failed().or_else(missing);
    EngineStatus { available: reason.is_none(), reason }
}

fn failed() -> Option<String> {
    FAILED.lock().unwrap().clone()
}

// ---- The one start --------------------------------------------------------------------------
//
// CEF must not initialize inside a run loop's callout (a timer, a source, a modal loop): its
// message pump adds run-loop observers as it starts, which then see that loop's exit without its
// entry, and Chromium's pump CHECKs, crashing the app. A main-thread closure can run inside a
// callout, so the start is posted as an application-defined event instead, and runs from
// `sendEvent:` when no run loop is running on the main thread (`[NSApp run]` between events).

/// Waits until the engine has started, asking for the start the first time. A failure is kept, so
/// every later tab says the same. Gives up waiting after [`START_WAIT`] (a modal dialog holds the
/// main thread's run loop); the start keeps trying, so the next tab finds it done.
pub async fn started(app: &AppHandle) -> Result<(), String> {
    if STARTED.load(Ordering::SeqCst) {
        return Ok(());
    }
    if let Some(why) = failed() {
        return Err(why);
    }
    let (tx, rx) = oneshot::channel();
    START_WAITERS.lock().unwrap().push(tx);
    let _ = APP.set(app.clone());
    if !START_PENDING.swap(true, Ordering::SeqCst) {
        let _ = std::thread::Builder::name(std::thread::Builder::new(), "browser-engine-start".into()).spawn(|| {
            let started = || !START_PENDING.load(Ordering::SeqCst);
            if !super::post_until(started, post_start_event, START_TRIES, START_RETRY) {
                // Not started in time: the ask ends, so the next tab's starts a new one.
                START_PENDING.store(false, Ordering::SeqCst);
            }
        });
    }
    match tokio::time::timeout(START_WAIT, rx).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("The browser engine didn't start.".into()),
        Err(_) => Err("The browser is still starting. Close any open dialog in CodeSense, then try again.".into()),
    }
}

/// Posts the start event to the app, behind the events already queued (the person's keys stay in
/// order). Safe from any thread.
fn post_start_event() {
    let event = NSEvent::otherEventWithType_location_modifierFlags_timestamp_windowNumber_context_subtype_data1_data2(
        NSEventType::ApplicationDefined,
        NSPoint::new(0.0, 0.0),
        NSEventModifierFlags::empty(),
        0.0,
        0,
        None,
        START_EVENT,
        0,
        0,
    );
    if let Some(event) = event {
        let app: Retained<AnyObject> = unsafe { msg_send![NSApplication::class(), sharedApplication] };
        let _: () = unsafe { msg_send![&*app, postEvent: &*event, atStart: false] };
    }
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFRunLoopCommonModes: *const c_void;
    fn CFRunLoopGetMain() -> *mut c_void;
    fn CFRunLoopCopyCurrentMode(run_loop: *mut c_void) -> *const c_void;
    fn CFRelease(object: *const c_void);
    fn CFAbsoluteTimeGetCurrent() -> f64;
    fn CFRunLoopTimerCreate(
        allocator: *const c_void,
        fire_date: f64,
        interval: f64,
        flags: u64,
        order: isize,
        callout: extern "C" fn(*mut c_void, *mut c_void),
        context: *mut c_void,
    ) -> *mut c_void;
    fn CFRunLoopAddTimer(run_loop: *mut c_void, timer: *mut c_void, mode: *const c_void);
    fn CFRunLoopTimerSetNextFireDate(timer: *mut c_void, fire_date: f64);
    fn CFRunLoopWakeUp(run_loop: *mut c_void);
}

/// Whether a run loop is running on the main thread (this is inside its callout).
fn in_run_loop() -> bool {
    unsafe {
        let mode = CFRunLoopCopyCurrentMode(CFRunLoopGetMain());
        if mode.is_null() {
            return false;
        }
        CFRelease(mode);
        true
    }
}

/// The start event arrived (main thread): starts the engine unless a run loop is running, in
/// which case a later event does. Answers everyone waiting.
fn on_start_event() {
    if !START_PENDING.load(Ordering::SeqCst) || in_run_loop() {
        return;
    }
    START_PENDING.store(false, Ordering::SeqCst);
    let result = if STARTED.load(Ordering::SeqCst) {
        Ok(())
    } else if let Some(why) = failed() {
        Err(why)
    } else {
        match APP.get().map(|app| (app, super::profile::root_for(app))) {
            None => Err("the app isn't ready".into()),
            // No local profile chosen yet, so no profile to open: not kept, the next tab tries again.
            Some((_, Err(why))) => Err(why),
            Some((app, Ok(root))) => {
                super::mark(super::OpenMark::StartRan);
                let result = start(app, &root);
                match &result {
                    Ok(()) => super::mark(super::OpenMark::EngineUp),
                    Err(why) => {
                        log::warn!(target: "browser", "the browser engine didn't start: {why}");
                        *FAILED.lock().unwrap() = Some(why.clone());
                    }
                }
                result
            }
        }
    };
    for waiter in Vec::drain(&mut *START_WAITERS.lock().unwrap(), ..) {
        let _ = waiter.send(result.clone());
    }
}

fn start(app: &AppHandle, root: &Path) -> Result<(), String> {
    if let Some(why) = missing() {
        return Err(why);
    }
    if !LOADED.load(Ordering::SeqCst) {
        return Err("The browser engine is in this build but didn't load.".into());
    }
    let contents = contents_dir().ok_or(ENGINE_MISSING)?;

    // The engine's log stays in the app's cache folder; the profile is the person's own.
    let logs = Manager::path(app)
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("browser-engine");
    std::fs::create_dir_all(&logs).map_err(|e| e.to_string())?;
    // The engine rewrites its log at each start: the last one is kept, so a crash leaves its log.
    let log = logs.join("engine.log");
    let _ = std::fs::rename(&log, logs.join("engine.previous.log"));
    let profile = super::profile::prepare(root)?;
    let settings = Settings {
        // The helpers enter CEF's sandbox first thing (`codesense-browser-helper`).
        no_sandbox: 0,
        external_message_pump: 1,
        // The profile is kept: logins, cookies and the cache survive a relaunch.
        root_cache_path: CefString::from(root.to_string_lossy().as_ref()),
        cache_path: CefString::from(profile.to_string_lossy().as_ref()),
        persist_session_cookies: 1,
        log_file: CefString::from(log.to_string_lossy().as_ref()),
        log_severity: LogSeverity::INFO,
        browser_subprocess_path: CefString::from(helper_exe(&contents).to_string_lossy().as_ref()),
        ..Default::default()
    };
    // A mock keychain stores the profile's cookies under a fixed key: never.
    if let Some(arg) = Iterator::find(&mut std::env::args(), |a| is_mock_keychain_switch(a)) {
        return Err(format!("The browser engine won't start with {arg}: cookies need the Keychain."));
    }
    let args = cef::args::Args::new();
    // The engine asks for its work as it starts: the pump is ready first.
    make_pump();
    let mut engine_app = EngineApp::new();
    if initialize(Some(args.as_main_args()), Some(&settings), Some(&mut engine_app), std::ptr::null_mut()) != 1 {
        return Err("The browser engine didn't start.".into());
    }
    let _ = APP.set(app.clone());
    STARTED.store(true, Ordering::SeqCst);
    watch_keychain(app);
    schedule_work(0);
    watch_person_input();
    log::info!(target: "browser", "the browser engine started");
    Ok(())
}

/// Whether a command-line argument is a mock-keychain switch (`--use-mock-keychain` and the like),
/// which would store the profile's cookies under a fixed key instead of the person's Keychain.
pub(crate) fn is_mock_keychain_switch(arg: &str) -> bool {
    let arg = arg.to_ascii_lowercase();
    arg.starts_with("--") && arg.contains("mock") && arg.contains("keychain")
}

wrap_completion_callback! {
    struct KeychainAnswered;
    impl CompletionCallback {
        fn on_complete(&self) {
            with_app(|app| super::set_keychain_wait(app, false));
            log::info!(target: "browser", "the profile's cookie store is open");
        }
    }
}

/// The profile's cookies are encrypted with a key macOS keeps in the Keychain: until the person
/// answers its prompt (which may be behind other windows), the cookie store doesn't open and no
/// web page loads. A flush of the store completes only once the store has opened, so the wait is
/// marked from the engine's start until then: the engine's own signal, not a timer.
fn watch_keychain(app: &AppHandle) {
    let Some(manager) = cookie_manager_get_global_manager(None) else { return };
    super::set_keychain_wait(app, true);
    let mut answered = KeychainAnswered::new();
    if manager.flush_store(Some(&mut answered)) == 0 {
        // No store to wait on (never for a kept profile): nothing waits.
        super::set_keychain_wait(app, false);
    }
}

/// Runs `f` on the profile's cookie store, when the engine runs.
fn with_cookies(f: impl FnOnce(&CookieManager)) {
    if !STARTED.load(Ordering::SeqCst) {
        return;
    }
    if let Some(manager) = cookie_manager_get_global_manager(None) {
        f(&manager);
    }
}

/// Writes the profile's cookies to disk now (in the background).
fn flush_cookies() {
    with_cookies(|manager| {
        manager.flush_store(None);
    });
}

/// Deletes every cookie in the profile (main thread).
pub fn clear_cookies() {
    with_cookies(|manager| {
        manager.delete_cookies(None, None, None);
    });
}

// ---- The engine's work ------------------------------------------------------------------------
//
// The engine says when it next has work (`OnScheduleMessagePumpWork`), and one timer on the main
// run loop runs it then: no fixed poll, and nothing posted to the event loop between the person's
// events. A heartbeat (`heartbeat`) keeps it moving between asks, as CEF requires: about 30 a
// second while a Browser tab exists, once a second without one.

/// The pump's timer on the main run loop (a `CFRunLoopTimerRef`), once the engine starts.
static PUMP_TIMER: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
/// Inside the engine's work: a schedule asked for meanwhile runs after it, never inside it.
static IN_WORK: AtomicBool = AtomicBool::new(false);
/// The soonest delay (ms) the engine asked for during its work, `i64::MAX` for none.
static ASKED_DURING_WORK: std::sync::atomic::AtomicI64 =
    std::sync::atomic::AtomicI64::new(i64::MAX);

wrap_browser_process_handler! {
    struct PumpScheduler;
    impl BrowserProcessHandler {
        /// The engine has work in `delay_ms` (0 or less: now). Any thread.
        fn on_schedule_message_pump_work(&self, delay_ms: i64) {
            if IN_WORK.load(Ordering::SeqCst) {
                ASKED_DURING_WORK.fetch_min(delay_ms, Ordering::SeqCst);
            }
            schedule_work(delay_ms);
        }
    }
}

wrap_app! {
    struct EngineApp;
    impl App {
        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(PumpScheduler::new())
        }
    }
}

/// Makes the pump's timer on the main run loop, in every mode (it runs during a menu's or a
/// drag's tracking too). It fires only when scheduled. Main thread, once.
fn make_pump() {
    if PUMP_TIMER.load(Ordering::SeqCst) != 0 {
        return;
    }
    unsafe {
        // Far in the future, repeating at a huge interval: never fires until scheduled, and stays
        // valid to schedule again after it fires.
        let timer = CFRunLoopTimerCreate(std::ptr::null(), f64::MAX / 4.0, 1.0e10, 0, 0, pump_fired, std::ptr::null_mut());
        CFRunLoopAddTimer(CFRunLoopGetMain(), timer, kCFRunLoopCommonModes);
        PUMP_TIMER.store(timer as usize, Ordering::SeqCst);
    }
}

/// Runs the engine's work in `delay_ms`, replacing any run scheduled before. Any thread.
fn schedule_work(delay_ms: i64) {
    let timer = PUMP_TIMER.load(Ordering::SeqCst) as *mut c_void;
    if timer.is_null() || STOPPING.load(Ordering::SeqCst) {
        return;
    }
    let delay = super::work_delay(delay_ms);
    unsafe {
        CFRunLoopTimerSetNextFireDate(timer, CFAbsoluteTimeGetCurrent() + delay.as_secs_f64());
        CFRunLoopWakeUp(CFRunLoopGetMain());
    }
}

/// The pump's timer fired (main thread): the engine's work, then its next run: what it asked for
/// meanwhile, or the heartbeat.
extern "C" fn pump_fired(_timer: *mut c_void, _info: *mut c_void) {
    if STOPPING.load(Ordering::SeqCst) || IN_WORK.swap(true, Ordering::SeqCst) {
        return;
    }
    do_message_loop_work();
    IN_WORK.store(false, Ordering::SeqCst);
    let asked =
        Some(ASKED_DURING_WORK.swap(i64::MAX, Ordering::SeqCst)).filter(|ms| *ms != i64::MAX);
    let has_tabs = with_tabs(|tabs| !HashMap::is_empty(&tabs.borrow()));
    schedule_work(super::next_run(asked, super::heartbeat(has_tabs)).as_millis() as i64);
}

// ---- The person's own input -------------------------------------------------------------------

/// Watches the app's events for a click, scroll or key in a shown page. Events the DevTools
/// protocol sends never pass through here, so this is only ever the person.
fn watch_person_input() {
    let block = block2::RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
        // No Browser tab shown: the event is none of ours, at once (every key the person types).
        // The tabs are only read: when something holding them pumped this event (a nested loop),
        // the event passes through untouched rather than panic inside AppKit, which would abort.
        let shown = with_tabs(|tabs| tabs.try_borrow().is_ok_and(|tabs| tabs.values().any(|tab| tab.shown)));
        if !shown {
            return event.as_ptr();
        }
        let e = unsafe { event.as_ref() };
        if let Some(key) = tab_of_event(e) {
            person_input(&key);
            // A press on the page is a press in its tile: the window focuses the tile, as a press
            // anywhere else in it does (the page keeps the keyboard).
            if e.r#type() != NSEventType::KeyDown && e.r#type() != NSEventType::ScrollWheel {
                super::person_asked_focus(&key);
                with_app(|app| {
                    let _ = app.emit(
                        super::SHORTCUT_EVENT,
                        serde_json::json!({ "key": key, "action": "pressed" }),
                    );
                });
            }
        }
        event.as_ptr()
    });
    let mask = NSEventMask::LeftMouseDown
        | NSEventMask::RightMouseDown
        | NSEventMask::OtherMouseDown
        | NSEventMask::ScrollWheel
        | NSEventMask::KeyDown;
    let monitor = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) };
    // Watched for the app's life.
    std::mem::forget(monitor);
}

/// The tab whose shown page an event is in: under the pointer for a click or scroll, holding the
/// keyboard for a key.
fn tab_of_event(e: &NSEvent) -> Option<String> {
    let window = e.window(MainThreadMarker::new()?)?;
    let is_key = e.r#type() == NSEventType::KeyDown;
    // A key in a window with no shown Browser tab is never one: no walk of its responder.
    let in_window = |tab: &Tab| {
        tab.shown && tab.cef_view.window().as_deref().map(|w| w as *const _) == Some(&*window as *const _)
    };
    if !with_tabs(|tabs| tabs.try_borrow().is_ok_and(|tabs| tabs.values().any(in_window))) {
        return None;
    }
    let first_responder = if is_key { window.firstResponder() } else { None };
    with_tabs(|tabs| {
        Result::ok(tabs.try_borrow())?.iter().find_map(|(key, tab)| {
            if !tab.shown || tab.cef_view.window().as_deref().map(|w| w as *const _) != Some(&*window as *const _) {
                return None;
            }
            let inside = if is_key {
                first_responder.as_ref().is_some_and(|r| responder_in(r, &tab.cef_view))
            } else {
                let at = tab.cef_view.convertPoint_fromView(e.locationInWindow(), None);
                let b = tab.cef_view.bounds();
                at.x >= b.origin.x
                    && at.y >= b.origin.y
                    && at.x < b.origin.x + b.size.width
                    && at.y < b.origin.y + b.size.height
            };
            inside.then(|| key.clone())
        })
    })
}

/// Whether a window's first responder is `view` or inside it.
fn responder_in(responder: &NSResponder, view: &NSView) -> bool {
    responder.isKindOfClass(NSView::class()) && {
        let inner: &NSView = unsafe { &*(responder as *const NSResponder as *const NSView) };
        inner.isDescendantOf(view)
    }
}

/// Whether tab `key`'s page holds its window's keyboard already.
fn holds_keyboard(key: &str) -> bool {
    with_tabs(|tabs| {
        tabs.try_borrow().is_ok_and(|tabs| {
            tabs.get(key).is_some_and(|tab| {
                let window = tab.cef_view.window();
                let responder = window.as_ref().and_then(|w| w.firstResponder());
                responder.is_some_and(|r| responder_in(&r, &tab.cef_view))
            })
        })
    })
}

// ---- The engine's callbacks -------------------------------------------------------------------

fn with_app(f: impl FnOnce(&AppHandle)) {
    if let Some(app) = APP.get() {
        f(app);
    }
}

wrap_display_handler! {
    struct TabDisplay { key: String }
    impl DisplayHandler {
        fn on_address_change(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, url: Option<&CefString>) {
            if frame.as_ref().is_some_and(|f| f.is_main() == 0) {
                return;
            }
            let url = url.map(|u| u.to_string()).unwrap_or_default();
            with_app(|app| update_state(app, &self.key, |s| s.url = url));
        }

        /// A page entered or left fullscreen (a video's fullscreen button, `requestFullscreen`).
        fn on_fullscreen_mode_change(&self, _browser: Option<&mut Browser>, fullscreen: c_int) {
            with_tabs(|tabs| {
                if let Some(tab) = tabs.borrow_mut().get_mut(&self.key) {
                    cover(tab, fullscreen != 0);
                }
            });
        }

        fn on_title_change(&self, _browser: Option<&mut Browser>, title: Option<&CefString>) {
            let title = title.map(|t| t.to_string()).unwrap_or_default();
            with_app(|app| update_state(app, &self.key, |s| s.title = title));
        }

        /// The page named its icons: its host's favicon is fetched and kept (`favicon`).
        fn on_favicon_urlchange(&self, _browser: Option<&mut Browser>, icon_urls: Option<&mut CefStringList>) {
            let urls: Vec<String> = icon_urls.map(|l| l.clone().into_iter().collect()).unwrap_or_default();
            with_app(|app| favicon::page_icons(app, &self.key, urls));
        }
    }
}

wrap_load_handler! {
    struct TabLoad { key: String }
    impl LoadHandler {
        /// A page the main frame finished loading goes in the person's history (an http(s) page
        /// that isn't this machine's; `record_visit_now` decides). A failed load records nothing.
        /// The main frame started a page: whoever drives now is whose visit it is.
        fn on_load_start(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, _transition_type: TransitionType) {
            if frame.as_ref().is_some_and(|f| f.is_main() != 0) {
                super::load_started(&self.key);
            }
        }

        /// A main-frame page that failed stops its spinner (an aborted load is replaced by the next).
        fn on_load_error(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, error_code: Errorcode, _error_text: Option<&CefString>, _failed_url: Option<&CefString>) {
            if frame.is_some_and(|f| f.is_main() != 0) && error_code != Errorcode::ABORTED {
                stop_spinner(&self.key);
            }
        }

        fn on_load_end(&self, _browser: Option<&mut Browser>, frame: Option<&mut Frame>, http_status_code: c_int) {
            let Some(frame) = frame else { return };
            if frame.is_main() == 0 || !(200..400).contains(&http_status_code) {
                return;
            }
            let url = CefString::from(&frame.url()).to_string();
            with_app(|app| record_visit(app, &self.key, url));
        }

        fn on_loading_state_change(&self, _browser: Option<&mut Browser>, is_loading: c_int, can_go_back: c_int, can_go_forward: c_int) {
            // The flip to loading is the earliest sign a page started: before any network.
            if is_loading != 0 {
                super::navigation_started(&self.key);
            } else {
                // A page that finished loading may have just signed the person in: its cookies
                // go to disk now, not at the engine's next timed write, so a quit or a crash
                // right after a login keeps it.
                flush_cookies();
                super::mark(super::OpenMark::PageLoaded);
            }
            let loading = super::loading_now(&self.key, is_loading != 0);
            with_app(|app| {
                update_state(app, &self.key, |s| {
                    s.loading = loading;
                    s.can_back = can_go_back != 0;
                    s.can_forward = can_go_forward != 0;
                })
            });
        }
    }
}

/// Tab `key` is no longer loading: a failed page, or its renderer gone.
fn stop_spinner(key: &str) {
    let loading = super::loading_now(key, false);
    with_app(|app| update_state(app, key, |s| s.loading = loading));
}

wrap_request_handler! {
    struct TabRequests { key: String }
    impl RequestHandler {
        /// The page's renderer crashed or was killed: nothing is loading any more.
        fn on_render_process_terminated(&self, _browser: Option<&mut Browser>, _status: TerminationStatus, _error_code: c_int, _error_string: Option<&CefString>) {
            stop_spinner(&self.key);
        }
    }
}

wrap_life_span_handler! {
    struct TabLifeSpan { key: String }
    impl LifeSpanHandler {
        /// A page that opens a window (`window.open`, a sign-in popup) gets it as a Browser tab of
        /// its own, beside this one, made by the engine so the page keeps it as its
        /// `window.opener`: a sign-in that answers its opener can. The engine never opens a window
        /// of its own; without a view to put the page in, it loads in this tab instead.
        fn on_before_popup(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _popup_id: c_int,
            target_url: Option<&CefString>,
            _target_frame_name: Option<&CefString>,
            _target_disposition: WindowOpenDisposition,
            user_gesture: c_int,
            _popup_features: Option<&PopupFeatures>,
            window_info: Option<&mut WindowInfo>,
            client: Option<&mut Option<Client>>,
            _settings: Option<&mut BrowserSettings>,
            _extra_info: Option<&mut Option<DictionaryValue>>,
            _no_javascript_access: Option<&mut c_int>,
        ) -> c_int {
            // A page may not open what no Browser tab may (files, this Mac's servers…): no popup.
            let target = target_url.map(|url| url.to_string()).unwrap_or_default();
            if super::popup_refused(&target, &super::page_url(&self.key)) {
                return 1;
            }
            let content = with_tabs(|tabs| tabs.borrow().get(&self.key).map(|tab| tab.content.clone()));
            if let (Some(content), Some(window_info), Some(client)) = (content, window_info, client) {
                let popup = popup_of(&self.key);
                // Opened by the person's own click (a "Sign in with" button), the popup is theirs to
                // type in: it may take the keyboard as it loads.
                if user_gesture != 0 {
                    super::person_asked_focus(&popup);
                }
                *window_info = WindowInfo { runtime_style: RuntimeStyle::ALLOY, ..Default::default() }.set_as_child(
                    (Retained::as_ptr(&content) as *mut NSView).cast(),
                    &Rect { x: 0, y: 0, width: INITIAL_SIZE.0, height: INITIAL_SIZE.1 },
                );
                *client = Some(TabClient::new(popup));
                return 0;
            }
            if let (Some(browser), Some(url)) = (browser, target_url) {
                if let Some(frame) = browser.main_frame() {
                    frame.load_url(Some(url));
                }
            }
            1
        }

        /// A popup's page exists: it joins the tabs in its opener's view, and the UI opens its
        /// tab beside its opener.
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            let Some(event) = popup_event(&self.key, false) else { return };
            if with_tabs(|tabs| tabs.borrow().contains_key(&self.key)) {
                return;
            }
            let (Some(browser), Some(mtm)) = (browser, MainThreadMarker::new()) else { return };
            let Some(content) = with_tabs(|tabs| tabs.borrow().get(&event.opener).map(|tab| tab.content.clone())) else {
                return;
            };
            if adopt(mtm, &self.key, browser.clone(), content).is_ok() {
                with_app(|app| {
                    let _ = app.emit(POPUP_EVENT, &event);
                });
            }
        }

        /// The page is a view in our window: closing it must never close the window, so we take
        /// the close and remove the view ourselves. A popup that closes itself (a finished
        /// sign-in) has the UI close its tab and show its opener again.
        fn do_close(&self, _browser: Option<&mut Browser>) -> c_int {
            if let Some(event) = popup_event(&self.key, true) {
                with_app(|app| {
                    let _ = app.emit(POPUP_EVENT, &event);
                });
            }
            1
        }
    }
}

/// Command-key shortcuts the page would otherwise swallow, for the tab's own UI: ⌘Y opens its
/// History, ⌘L puts the cursor in its address field.
const COMMAND_DOWN: u32 = 128;
const ESCAPE: c_int = 0x1B;

wrap_keyboard_handler! {
    struct TabKeys { key: String }
    impl KeyboardHandler {
        fn on_pre_key_event(&self, browser: Option<&mut Browser>, event: Option<&KeyEvent>, _os_event: *mut u8, _is_keyboard_shortcut: Option<&mut c_int>) -> c_int {
            let Some(event) = event else { return 0 };
            // Esc leaves a page's fullscreen, as in a browser.
            if event.type_ == KeyEventType::RAWKEYDOWN && event.windows_key_code == ESCAPE {
                if let Some(host) = browser.and_then(|b| b.host()).filter(|h| h.is_fullscreen() != 0) {
                    host.exit_fullscreen(1);
                    return 1;
                }
            }
            if event.type_ != KeyEventType::RAWKEYDOWN || event.modifiers & COMMAND_DOWN == 0 {
                return 0;
            }
            // ⌘ with ⌥ or ⌃: the window's own shortcuts (tile focus, moves), never the page's.
            if let Some(chord) = super::app_chord(event.modifiers, event.windows_key_code) {
                let key = self.key.clone();
                with_app(|app| {
                    let _ = app.emit(super::SHORTCUT_EVENT, serde_json::json!({ "key": key, "action": "keys", "chord": chord }));
                });
                return 1;
            }
            let action = match event.windows_key_code {
                0x59 => "history",
                0x4C => "address",
                _ => return 0,
            };
            let key = self.key.clone();
            with_app(|app| {
                let _ = app.emit(super::SHORTCUT_EVENT, serde_json::json!({ "key": key, "action": action }));
            });
            1
        }
    }
}

wrap_client! {
    struct TabClient { key: String }
    impl Client {
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {
            Some(TabKeys::new(self.key.clone()))
        }
        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(TabDisplay::new(self.key.clone()))
        }
        fn load_handler(&self) -> Option<LoadHandler> {
            Some(TabLoad::new(self.key.clone()))
        }
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(TabLifeSpan::new(self.key.clone()))
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(TabRequests::new(self.key.clone()))
        }
        fn focus_handler(&self) -> Option<FocusHandler> {
            Some(TabFocus::new(self.key.clone()))
        }
    }
}

wrap_focus_handler! {
    struct TabFocus { key: String }
    impl FocusHandler {
        /// The engine asks to give the page the keyboard (a load, or the system): refused unless
        /// the person asked for it, so a load never takes typing from chat or a terminal.
        fn on_set_focus(&self, _browser: Option<&mut Browser>, _source: FocusSource) -> c_int {
            c_int::from(!super::may_take_focus(&self.key, holds_keyboard(&self.key)))
        }
    }
}

wrap_dev_tools_message_observer! {
    struct TabDevTools;
    impl DevToolsMessageObserver {
        fn on_dev_tools_method_result(&self, _browser: Option<&mut Browser>, message_id: c_int, success: c_int, result: Option<&[u8]>) {
            let text = result.map(|r| String::from_utf8_lossy(r).into_owned()).unwrap_or_default();
            let answer = if success != 0 {
                Ok(serde_json::from_str(&text).unwrap_or(serde_json::Value::Null))
            } else {
                Err(text)
            };
            cdp_answered(message_id, answer);
        }
    }
}

/// Writes one visit to the person's history, off the main thread. Its title is the page's as the
/// engine last named it, and its `by` the agent driving the tab, if one is.
fn record_visit(app: &AppHandle, key: &str, url: String) {
    let title = super::page_title(key);
    // An agent's visit when it drove the tab as the page started loading; the person's otherwise.
    let by = super::loaded_by(key);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(why) =
            crate::records::browser::record_visit_now(&app, &url, &title, by.as_deref()).await
        {
            log::warn!(target: "browser", "a visit wasn't recorded: {why}");
        }
    });
}

// ---- The tab's commands -----------------------------------------------------------------------

/// The window's content view, which holds its page and our views.
fn content_view(window: &WebviewWindow) -> Result<Retained<NSView>, String> {
    let ptr = window.ns_view().map_err(|e| e.to_string())? as *mut NSView;
    unsafe { Retained::retain(ptr) }.ok_or_else(|| "the window has no view".to_string())
}

/// The window's web page's frame in its content view: the tile rects are in its coordinates.
fn page_frame(content: &NSView) -> NSRect {
    Iterator::find(&mut content.subviews().iter(), |view| {
        let class = objc2::runtime::AnyClass::name(view.class()).to_string_lossy();
        class.contains("WebView") && !class.contains("CodeSense")
    })
    .map(|view| view.frame())
    .unwrap_or_else(|| content.bounds())
}

/// CSS rect (x, y, w, h) of the page, in the content view's coordinates.
fn content_frame(content: &NSView, [x, y, w, h]: [f64; 4]) -> NSRect {
    let page = page_frame(content);
    let top = if content.isFlipped() {
        page.origin.y + y
    } else {
        page.origin.y + page.size.height - y - h
    };
    NSRect::new(NSPoint::new(page.origin.x + x, top), NSSize::new(w.max(0.0), h.max(0.0)))
}

/// Moves a tab's two views into `content` (another window's) when they aren't there.
fn reparent(tab: &mut Tab, content: &Retained<NSView>) {
    if Retained::as_ptr(&tab.content) == Retained::as_ptr(content) {
        return;
    }
    tab.cef_view.removeFromSuperview();
    tab.overlay.removeFromSuperview();
    content.addSubview(&tab.cef_view);
    content.addSubview_positioned_relativeTo(&tab.overlay, NSWindowOrderingMode::Above, Some(&tab.cef_view));
    tab.content = content.clone();
}

/// Makes a tab's views cover its window while its page is fullscreen, above the app's own page and
/// other tabs, following the window's size; the window goes fullscreen too unless it already is.
/// Leaving puts the views back on the tab's rect and the window as it was.
fn cover(tab: &mut Tab, on: bool) {
    if tab.fullscreen == on {
        return;
    }
    tab.fullscreen = on;
    let (frame, mask) = if on {
        (
            tab.content.bounds(),
            NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
        )
    } else {
        (tab.frame, NSAutoresizingMaskOptions::ViewNotSizable)
    };
    if on {
        tab.content.addSubview_positioned_relativeTo(&tab.cef_view, NSWindowOrderingMode::Above, None);
        tab.content.addSubview_positioned_relativeTo(&tab.overlay, NSWindowOrderingMode::Above, Some(&tab.cef_view));
    }
    for view in [&*tab.cef_view, &**tab.overlay] {
        view.setAutoresizingMask(mask);
        view.setFrame(frame);
    }
    if let Some(window) = tab.content.window() {
        let is_fullscreen = window.styleMask().contains(NSWindowStyleMask::FullScreen);
        if on && !is_fullscreen {
            window.toggleFullScreen(None);
            tab.window_fullscreen = true;
        } else if !on && tab.window_fullscreen {
            if is_fullscreen {
                window.toggleFullScreen(None);
            }
            tab.window_fullscreen = false;
        }
    }
    if let Some(host) = tab.browser.host() {
        host.was_resized();
    }
}

/// Shows or hides a tab's page and overlay.
fn show(key: &str, tab: &mut Tab, on: bool) {
    if tab.shown == on {
        return;
    }
    tab.cef_view.setHidden(!on);
    tab.overlay.setHidden(!on);
    if let Some(host) = tab.browser.host() {
        host.was_hidden(c_int::from(!on));
        if on {
            host.was_resized();
        }
    }
    tab.shown = on;
    set_tab(key, |t| t.shown = on);
}

pub fn open(window: &WebviewWindow, key: &str, url: &str) -> Result<(), String> {
    if !STARTED.load(Ordering::SeqCst) {
        return Err(failed().unwrap_or_else(|| "The browser engine isn't running.".into()));
    }
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let content = content_view(window)?;
    let reopened = with_tabs(|tabs| {
        let mut tabs = tabs.borrow_mut();
        let Some(tab) = tabs.get_mut(key) else { return false };
        tab.released = false;
        reparent(tab, &content);
        true
    });
    if reopened {
        return Ok(());
    }

    let window_info = WindowInfo { runtime_style: RuntimeStyle::ALLOY, ..Default::default() }
        .set_as_child(
            (Retained::as_ptr(&content) as *mut NSView).cast(),
            &Rect { x: 0, y: 0, width: INITIAL_SIZE.0, height: INITIAL_SIZE.1 },
        );
    let mut client = TabClient::new(key.to_string());
    let start = if str::is_empty(url) { "about:blank" } else { url };
    let browser = browser_host_create_browser_sync(
        Some(&window_info),
        Some(&mut client),
        Some(&CefString::from(start)),
        Some(&BrowserSettings::default()),
        None,
        None,
    )
    .ok_or("The browser engine didn't open a page.")?;
    adopt(mtm, key, browser, content)?;
    if start != "about:blank" {
        super::sent_somewhere(key);
    }
    log::info!(target: "browser", "opened {key}");
    super::mark(super::OpenMark::PageMade);
    Ok(())
}

/// Keeps `browser` as tab `key`'s page in `content`, hidden until placed: its view, the overlay
/// above it and its DevTools channel. The one way a page joins [`TABS`], whether the tab opened it
/// or a page opened it as a popup.
fn adopt(mtm: MainThreadMarker, key: &str, browser: Browser, content: Retained<NSView>) -> Result<(), String> {
    let host = browser.host().ok_or("The browser engine didn't open a page.")?;
    let cef_view: Retained<NSView> = unsafe { Retained::retain(host.window_handle() as *mut NSView) }
        .ok_or("The browser engine opened a page without a view.")?;
    cef_view.setHidden(true);
    host.was_hidden(1);
    let mut observer = TabDevTools::new();
    let devtools = host.add_dev_tools_message_observer(Some(&mut observer));
    let overlay = OverlayView::new(mtm, cef_view.frame());
    overlay.setHidden(true);
    content.addSubview_positioned_relativeTo(&overlay, NSWindowOrderingMode::Above, Some(&cef_view));
    with_tabs(|tabs| {
        tabs.borrow_mut().insert(
            key.to_string(),
            Tab {
                browser,
                cef_view,
                overlay,
                content,
                frame: NSRect::ZERO,
                shown: false,
                fullscreen: false,
                window_fullscreen: false,
                released: false,
                _devtools: devtools,
            },
        )
    });
    set_tab(key, |t| t.created = true);
    // The engine's work runs now, and at a tab's heartbeat from here on.
    schedule_work(0);
    Ok(())
}

pub fn place(window: &WebviewWindow, key: &str, rect: [f64; 4], visible: bool) {
    let Ok(content) = content_view(window) else { return };
    with_tabs(|tabs| {
        let mut tabs = tabs.borrow_mut();
        let Some(tab) = tabs.get_mut(key) else { return };
        if tab.released {
            return;
        }
        reparent(tab, &content);
        let frame = content_frame(&content, rect);
        if tab.fullscreen {
            // Kept for when the page leaves fullscreen; meanwhile it covers the window.
            tab.frame = frame;
            return;
        }
        let moved = frame != tab.frame;
        if moved {
            tab.cef_view.setFrame(frame);
            tab.overlay.setFrame(frame);
            tab.frame = frame;
        }
        let on = visible && frame.size.width >= 1.0 && frame.size.height >= 1.0;
        show(key, tab, on);
        if moved && on {
            if let Some(host) = tab.browser.host() {
                host.was_resized();
            }
        }
    });
}

pub fn navigate(key: &str, url: &str) -> Result<(), String> {
    with_tabs(|tabs| {
        let tabs = tabs.borrow();
        let tab = tabs.get(key).ok_or("no such Browser tab")?;
        let frame = tab.browser.main_frame().ok_or("the page has no frame")?;
        super::sent_somewhere(key);
        frame.load_url(Some(&CefString::from(url)));
        Ok(())
    })
}

pub fn go(key: &str, way: &str) -> Result<(), String> {
    with_tabs(|tabs| {
        let tabs = tabs.borrow();
        let browser = &tabs.get(key).ok_or("no such Browser tab")?.browser;
        if way != "stop" {
            super::sent_somewhere(key);
        }
        match way {
            "back" => browser.go_back(),
            "forward" => browser.go_forward(),
            "reload" => browser.reload(),
            "stop" => browser.stop_load(),
            other => return Err(format!("{other:?} isn't back, forward, reload or stop")),
        }
        Ok(())
    })
}

/// Sends one DevTools message (its `id` set) to the tab's page; the observer hands back the answer.
pub fn send_cdp(key: &str, message: &str) -> Result<(), String> {
    with_tabs(|tabs| {
        let tabs = tabs.borrow();
        let host = tabs.get(key).and_then(|tab| tab.browser.host()).ok_or(ENGINE_MISSING)?;
        if host.send_dev_tools_message(Some(message.as_bytes())) == 1 {
            Ok(())
        } else {
            Err("the page didn't take the message".into())
        }
    })
}

/// The page is on screen, so a picture of it is worth taking.
pub fn snapshot_ready(key: &str) -> bool {
    with_tabs(|tabs| tabs.borrow().get(key).is_some_and(|tab| tab.shown))
}

/// Hides the page until it is placed visible again.
pub fn suspend(key: &str) {
    with_tabs(|tabs| {
        if let Some(tab) = tabs.borrow_mut().get_mut(key) {
            show(key, tab, false);
        }
    });
}

/// The tab closed: hidden now, destroyed by [`close`] unless it opens again first.
pub fn release(key: &str) {
    with_tabs(|tabs| {
        if let Some(tab) = tabs.borrow_mut().get_mut(key) {
            cover(tab, false);
            show(key, tab, false);
            tab.released = true;
        }
    });
}

/// Destroys a released tab's browser and views. A tab opened again since is kept.
pub fn close(key: &str) {
    let tab = with_tabs(|tabs| {
        let mut tabs = tabs.borrow_mut();
        if tabs.get(key).is_some_and(|tab| tab.released) {
            tabs.remove(key)
        } else {
            None
        }
    });
    if let Some(tab) = tab {
        destroy(tab);
        gone(key);
        log::info!(target: "browser", "closed {key}");
    }
}

/// Lets go of everything a destroyed tab held beyond its views: its state, the callbacks agents
/// registered on it, its agents' cursor view and their drive state.
fn gone(key: &str) {
    forget(key);
    super::pointer::forget(key);
    with_app(|app| {
        if let Some(drives) = app.try_state::<std::sync::Arc<crate::apps::browser_drive::BrowserDrives>>() {
            crate::apps::browser_drive::BrowserDrives::forget(&drives, key);
        }
    });
}

fn destroy(tab: Tab) {
    if let Some(host) = tab.browser.host() {
        host.close_browser(1);
    }
    tab.overlay.removeFromSuperview();
    tab.cef_view.removeFromSuperview();
}

/// Closes every page and shuts the engine down, at quit.
pub fn shutdown() {
    // The cookies go to disk first, while the engine still counts as running; the write finishes
    // as the pages close below, before the engine goes.
    flush_cookies();
    if !STARTED.swap(false, Ordering::SeqCst) {
        return;
    }
    STOPPING.store(true, Ordering::SeqCst);
    let tabs: Vec<(String, Tab)> =
        with_tabs(|tabs| HashMap::drain(&mut tabs.borrow_mut()).collect());
    for (key, tab) in tabs {
        destroy(tab);
        gone(&key);
    }
    // Let the pages finish closing before the engine goes.
    for _ in 0..30 {
        do_message_loop_work();
        std::thread::sleep(PUMP_EVERY);
    }
    cef::shutdown();
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Making the shared application starts AppKit's threads, and the framework loads only while
    /// the app has one: so `prepare` loads it first.
    #[test]
    fn the_framework_loads_before_the_shared_application_is_made() {
        let source = include_str!("engine.rs");
        let body = &source[source.find("pub fn prepare() {").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let load = body
            .find("load_framework();")
            .expect("prepare loads the framework");
        let app = body
            .find("sharedApplication")
            .expect("prepare makes the shared application");
        assert!(
            load < app,
            "the framework must load before the shared application is made"
        );
    }

    #[test]
    fn mock_keychain_switches_are_spotted() {
        for switch in ["--use-mock-keychain", "--USE-MOCK-KEYCHAIN=1", "--mock-keychain"] {
            assert!(is_mock_keychain_switch(switch), "{switch}");
        }
        for other in ["--use-keychain", "mock-keychain", "--disable-gpu"] {
            assert!(!is_mock_keychain_switch(other), "{other}");
        }
    }

    #[test]
    fn the_helper_is_in_the_bundles_frameworks() {
        assert_eq!(
            helper_exe(Path::new("/A/CodeSense.app/Contents")),
            PathBuf::from(
                "/A/CodeSense.app/Contents/Frameworks/CodeSense Helper.app/Contents/MacOS/CodeSense Helper"
            )
        );
    }
}
