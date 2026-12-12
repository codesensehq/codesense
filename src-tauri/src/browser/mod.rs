// SPDX-License-Identifier: MIT
//! The Browser tab: a real web page in a tile, drawn by the browser engine (CEF) as a native view
//! on the tile's rect (D65, D66).
//!
//! - A tab `browser:<id>` opens one browser (`browser_open`). The page body sends its rect once per
//!   animation frame (`browser_place`), and the engine's view and the overlay above it follow it.
//!   A hidden, covered or dragged tab is hidden (`visible: false`): the page shows a snapshot then
//!   (`browser_snapshot`).
//! - The address row drives it (`browser_navigate`, `browser_go`) and reads it back from the
//!   `browser:state` event, so a navigation by an agent shows there too.
//! - Agents reach it through [`BrowserRegistry`]: the in-process DevTools protocol ([`cdp`]), what
//!   the page is ([`page`]), whether it is on screen ([`shown`]), the overlay to draw in
//!   ([`overlay`]) and the person's own input ([`on_person_input`]). There is no debugging port.
//!
//! The engine is compiled only with the `browser-engine` feature on macOS. Without it, or when the
//! engine isn't in the app bundle, every command answers that the engine isn't in this build.
//!
//! [`cdp`]: BrowserRegistry::cdp
//! [`page`]: BrowserRegistry::page
//! [`shown`]: BrowserRegistry::shown
//! [`overlay`]: BrowserRegistry::overlay
//! [`on_person_input`]: BrowserRegistry::on_person_input

#[cfg(all(target_os = "macos", feature = "browser-engine"))]
mod engine;
pub(crate) mod favicon;
/// An agent's cursor over a tab's page, drawn natively in its overlay.
#[cfg(all(target_os = "macos", feature = "browser-engine"))]
pub(crate) mod pointer;
pub(crate) mod profile;

use std::collections::HashMap;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};
use tokio::sync::oneshot;

/// What the UI says when the engine can't run here.
pub const ENGINE_MISSING: &str = "The browser engine isn't in this build.";
/// The event the address row reads.
pub const STATE_EVENT: &str = "browser:state";
/// A page opened a popup as a Browser tab of its own, or that popup closed itself
/// ([`BrowserPopup`]): the UI opens it beside its opener, or closes it and shows the opener.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
pub const POPUP_EVENT: &str = "browser:popup";

/// [`POPUP_EVENT`]'s payload.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserPopup {
    pub key: String,
    pub opener: String,
    pub closed: bool,
}
/// A shortcut pressed in a page (`{key, action}`): action `history` or `address` for the tab's
/// own UI, or `keys` with a `chord` for the window's shortcuts (`app_chord`).
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
pub const SHORTCUT_EVENT: &str = "browser:shortcut";
/// How long after an agent stops a page its op started still counts as its visit.
const DRIVER_GRACE: Duration = Duration::from_secs(5);
/// How long a DevTools call may take.
const CDP_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a closed browser waits before it is destroyed: a tab dragged to another window closes
/// here and opens there, and keeps its page when the open comes within this.
const RELEASE_GRACE: Duration = Duration::from_millis(1500);

/// The page a Browser tab shows.
// The agents' drive target reads it; nothing in this crate does yet.
#[allow(dead_code)]
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub url: String,
    pub title: String,
    pub loading: bool,
}

/// What a DevTools call can fail with.
#[derive(Clone, Debug, PartialEq)]
pub enum BrowserError {
    /// No Browser tab has this key.
    NoSuchTile,
    /// The tab's browser isn't created yet.
    NotLoaded,
    /// The page refused the method: the protocol's own error.
    Cdp(String),
    /// No answer within five seconds.
    Timeout,
}

impl std::fmt::Display for BrowserError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoSuchTile => f.write_str("no Browser tab has this key"),
            Self::NotLoaded => f.write_str("the Browser tab's page isn't loaded yet"),
            Self::Cdp(why) => write!(f, "the page refused: {why}"),
            Self::Timeout => f.write_str("the page didn't answer in time"),
        }
    }
}

/// The address row's state, sent as `browser:state`.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserState {
    pub key: String,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub can_back: bool,
    pub can_forward: bool,
    /// The profile's cookies wait on macOS Keychain access: no web page loads until the person
    /// answers (a prompt that may be behind other windows).
    pub waiting_for_keychain: bool,
}

/// The engine's state for the UI: whether a Browser tab can open here.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub available: bool,
    /// Why not, when it isn't.
    pub reason: Option<String>,
}

type PersonInput = Arc<dyn Fn(&str) + Send + Sync>;

/// One tab's state readable from any thread.
#[derive(Default)]
struct TabState {
    state: BrowserState,
    /// Its browser exists.
    created: bool,
    /// On screen: placed visible and not suspended for a snapshot.
    shown: bool,
    /// The agent driving the page (its role key), until it stops or the person takes over: the
    /// pages that load meanwhile are recorded in history as that agent's.
    driver: Option<String>,
    /// When the driver stops counting: set when the agent says it stopped, so a page its last op
    /// started still loads as its visit (`DRIVER_GRACE`). None while it drives.
    driver_until: Option<std::time::Instant>,
    /// Who the loading page is: the driver when the main frame started loading it.
    loading_by: Option<String>,
    /// How many times the tab started loading a page: an act compares it before and after to learn,
    /// without polling, whether it started one.
    navigations: u64,
    /// Sent somewhere (an address, an agent's navigate, back, forward, reload) and not done
    /// loading yet: its spinner shows even while the page is still blank.
    sent: bool,
    /// Woken on every change to the tab: a page starting, loading flipping, a new title.
    changed: Arc<tokio::sync::Notify>,
    /// The tab whose page opened this one as a popup (`window.open`, a sign-in window): the page
    /// keeps it as `window.opener`, and closing itself, hands the person back to it.
    opener: Option<String>,
}

#[derive(Default)]
struct Shared {
    tabs: Mutex<HashMap<String, TabState>>,
    pending: Mutex<HashMap<i32, oneshot::Sender<Result<Value, String>>>>,
    person_input: Mutex<HashMap<String, Vec<PersonInput>>>,
}

static SHARED: OnceLock<Arc<Shared>> = OnceLock::new();
static NEXT_CDP_ID: AtomicI32 = AtomicI32::new(1);

fn shared() -> &'static Arc<Shared> {
    SHARED.get_or_init(Arc::default)
}

/// The Browser tabs, by tile key (`browser:<id>`). Tauri-managed.
pub struct BrowserRegistry {
    app: AppHandle,
}

// `page`, `shown`, `overlay` and `on_person_input` are the agents' side (the drive target).
#[allow(dead_code)]
impl BrowserRegistry {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }

    /// Calls a DevTools method on the tab's page, in process, and waits for its result (5 s).
    pub(crate) async fn cdp(
        &self,
        key: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, BrowserError> {
        match shared().tabs.lock().unwrap().get(key) {
            None => return Err(BrowserError::NoSuchTile),
            Some(tab) if !tab.created => return Err(BrowserError::NotLoaded),
            Some(_) => {}
        }
        let id = NEXT_CDP_ID.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        shared().pending.lock().unwrap().insert(id, tx);
        let message = serde_json::json!({ "id": id, "method": method, "params": params }).to_string();
        let key = key.to_string();
        let sent = self.app.run_on_main_thread(move || {
            if let Err(why) = send_cdp(&key, &message) {
                cdp_answered(id, Err(why));
            }
        });
        if sent.is_err() {
            shared().pending.lock().unwrap().remove(&id);
            return Err(BrowserError::NotLoaded);
        }
        match tokio::time::timeout(CDP_TIMEOUT, rx).await {
            Ok(Ok(Ok(value))) => Ok(value),
            Ok(Ok(Err(why))) if why == ENGINE_MISSING => Err(BrowserError::NotLoaded),
            Ok(Ok(Err(why))) => Err(BrowserError::Cdp(why)),
            Ok(Err(_)) => Err(BrowserError::NotLoaded),
            Err(_) => {
                shared().pending.lock().unwrap().remove(&id);
                Err(BrowserError::Timeout)
            }
        }
    }

    /// Makes sure tab `key` has a page an agent can drive. A tab an agent opened behind the one
    /// shown hasn't drawn its body yet: its page is made hidden in the main window, at a laptop's
    /// size, and the tab takes it over when it shows.
    pub(crate) async fn ensure_open(&self, key: &str) -> Result<(), BrowserError> {
        if !is_browser_key(key) {
            return Err(BrowserError::NoSuchTile);
        }
        if shared().tabs.lock().unwrap().get(key).is_some_and(|tab| tab.created) {
            return Ok(());
        }
        let window = Iterator::find(&mut self.app.webview_windows().into_iter(), |(label, _)| {
            crate::windows::is_main(label)
        })
        .map(|(_, window)| window)
            .ok_or(BrowserError::NotLoaded)?;
        open_in(&self.app, window, key, String::new())
            .await
            .map_err(|why| if why == ENGINE_MISSING { BrowserError::NotLoaded } else { BrowserError::Cdp(why) })
    }

    /// How many pages tab `key`'s main frame has started loading, or `None` for a key no Browser
    /// tab has. Read it before an act, then `wait_navigation` from it.
    pub(crate) fn navigations(&self, key: &str) -> Option<u64> {
        shared().tabs.lock().unwrap().get(key).map(|tab| tab.navigations)
    }

    /// Whether tab `key` starts a page after `since` (its `navigations` before an act) within
    /// `within`: true as soon as one starts, false when none does in time.
    pub(crate) async fn wait_navigation(&self, key: &str, since: u64, within: Duration) -> bool {
        wait_for(key, within, |tab| tab.navigations > since).await
    }

    /// Whether tab `key`'s page has finished loading within `within`: true as soon as it isn't
    /// loading, false when it still is at the end.
    pub(crate) async fn wait_loaded(&self, key: &str, within: Duration) -> bool {
        wait_for(key, within, |tab| !tab.state.loading).await
    }

    /// Whether tab `key`'s page is loading, or `None` for a key no Browser tab has.
    pub(crate) fn loading(&self, key: &str) -> Option<bool> {
        shared().tabs.lock().unwrap().get(key).map(|tab| tab.state.loading)
    }

    /// The page a tab shows, or `None` for a key no Browser tab has.
    pub fn page(&self, key: &str) -> Option<PageInfo> {
        shared().tabs.lock().unwrap().get(key).map(|tab| PageInfo {
            url: tab.state.url.clone(),
            title: tab.state.title.clone(),
            loading: tab.state.loading,
        })
    }

    /// The tab's page is on screen: false while its tab is hidden, covered, minimised or showing
    /// its snapshot during a drag.
    pub fn shown(&self, key: &str) -> bool {
        shared().tabs.lock().unwrap().get(key).is_some_and(|tab| tab.shown)
    }

    /// Marks the agent driving the tab (`Some(role key)`) or none: while one drives, each page the
    /// tab loads goes in history as that agent's visit (`by`). The person's own click, scroll or key
    /// in the page ends it, as does `None`.
    pub fn set_driver(&self, key: &str, agent: Option<&str>) {
        set_tab(key, |tab| match agent {
            Some(agent) => {
                tab.driver = Some(agent.to_owned());
                tab.driver_until = None;
            }
            // Not cleared at once: the load its last op started usually ends after the op does.
            None if tab.driver.is_some() => {
                tab.driver_until = Some(std::time::Instant::now() + DRIVER_GRACE);
            }
            None => {}
        });
    }

    /// Calls `f` with the key of the tab whenever the person clicks, scrolls or types in its page
    /// themselves. Input sent over the DevTools protocol never calls it.
    pub fn on_person_input(&self, key: &str, f: impl Fn(&str) + Send + Sync + 'static) {
        shared()
            .person_input
            .lock()
            .unwrap()
            .entry(key.to_string())
            .or_default()
            .push(Arc::new(f));
    }

    /// The click-through view over the tab's page, on its rect, to draw the agent's pointer in.
    /// Main thread only: `None` elsewhere, and for a tab with no page.
    #[cfg(all(target_os = "macos", feature = "browser-engine"))]
    pub fn overlay(&self, key: &str) -> Option<OverlayHandle> {
        engine::overlay(key)
    }
}

#[cfg(all(target_os = "macos", feature = "browser-engine"))]
pub use engine::OverlayHandle;

/// A DevTools answer arrived (or sending failed): hand it to the waiting call.
fn cdp_answered(id: i32, result: Result<Value, String>) {
    if let Some(tx) = shared().pending.lock().unwrap().remove(&id) {
        let _ = tx.send(result);
    }
}

/// The person used the page themselves.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn person_input(key: &str) {
    // The person took over: what loads now is theirs.
    set_tab(key, |tab| {
        tab.driver = None;
        tab.driver_until = None;
        tab.loading_by = None;
    });
    let callbacks = shared().person_input.lock().unwrap().get(key).cloned().unwrap_or_default();
    for f in callbacks {
        f(key);
    }
}

/// Records and sends the address row's state.
fn update_state(app: &AppHandle, key: &str, change: impl FnOnce(&mut BrowserState)) {
    let state = {
        let mut tabs = shared().tabs.lock().unwrap();
        let Some(tab) = tabs.get_mut(key) else { return };
        change(&mut tab.state);
        tab.state.waiting_for_keychain = KEYCHAIN_WAIT.load(Ordering::SeqCst);
        tab.changed.notify_waiters();
        tab.state.clone()
    };
    let _ = app.emit(STATE_EVENT, state);
}

/// The profile's cookie store waits on Keychain access (set while the engine starts, cleared when
/// its first load answers): every tab's state says so meanwhile.
static KEYCHAIN_WAIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Records whether the cookie store waits on Keychain access, and tells every tab.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn set_keychain_wait(app: &AppHandle, waiting: bool) {
    if KEYCHAIN_WAIT.swap(waiting, Ordering::SeqCst) == waiting {
        return;
    }
    let keys: Vec<String> = shared().tabs.lock().unwrap().keys().cloned().collect();
    for key in keys {
        update_state(app, &key, |_| {});
    }
}

/// Waits, woken by the tab's changes rather than polling, until `done` holds for tab `key`, or
/// `within` passes. False when it never held, or the tab is gone.
async fn wait_for(key: &str, within: Duration, done: impl Fn(&TabState) -> bool) -> bool {
    let deadline = tokio::time::Instant::now() + within;
    loop {
        let Some(changed) = shared().tabs.lock().unwrap().get(key).map(|t| t.changed.clone()) else {
            return false;
        };
        // Registered before the check, so a change between the check and the wait still wakes it.
        let notified = changed.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        match shared().tabs.lock().unwrap().get(key) {
            None => return false,
            Some(tab) if done(tab) => return true,
            Some(_) => {}
        }
        if tokio::time::timeout_at(deadline, notified).await.is_err() {
            return shared().tabs.lock().unwrap().get(key).is_some_and(&done);
        }
    }
}

#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
/// Starts keeping tab `key`'s state, if it isn't kept yet.
fn track_tab(key: &str) {
    shared().tabs.lock().unwrap().entry(key.to_string()).or_insert_with(|| TabState {
        state: BrowserState { key: key.to_string(), ..Default::default() },
        ..Default::default()
    });
}

/// A new Browser tab's key, as the app names them (`browser:<id>`).
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn new_tab_key() -> String {
    format!("browser:{}", &uuid::Uuid::new_v4().simple().to_string()[..12])
}

/// A page in tab `opener` is opening a popup: the popup's tab key, kept with its opener.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn popup_of(opener: &str) -> String {
    let key = new_tab_key();
    track_tab(&key);
    set_tab(&key, |t| t.opener = Some(opener.to_string()));
    key
}

/// Tab `key`'s popup event, when a page opened it: the UI opens it beside its opener, or
/// (`closed`) closes it and shows the opener.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn popup_event(key: &str, closed: bool) -> Option<BrowserPopup> {
    let opener = shared().tabs.lock().unwrap().get(key)?.opener.clone()?;
    Some(BrowserPopup { key: key.to_string(), opener, closed })
}

fn set_tab(key: &str, change: impl FnOnce(&mut TabState)) {
    if let Some(tab) = shared().tabs.lock().unwrap().get_mut(key) {
        change(tab);
    }
}

/// Whether a tab's spinner shows: while its page loads, but not for a blank tab's own blank page
/// (a new tab loads about:blank, which is nothing to wait for), unless the tab was sent somewhere.
fn shows_loading(is_loading: bool, url: &str, sent: bool) -> bool {
    is_loading && (sent || !(str::is_empty(url) || url == "about:blank"))
}

/// Tab `key` was sent somewhere: its spinner shows from the start, before the address changes.
pub(crate) fn sent_somewhere(key: &str) {
    set_tab(key, |tab| tab.sent = true);
}

/// The tab's loading flipped: whether it shows its spinner now. Done loading, it is no longer
/// on its way anywhere.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn loading_now(key: &str, is_loading: bool) -> bool {
    let mut tabs = shared().tabs.lock().unwrap();
    let Some(tab) = tabs.get_mut(key) else { return false };
    if !is_loading {
        tab.sent = false;
    }
    shows_loading(is_loading, &tab.state.url, tab.sent)
}

/// The agent driving the tab now, if one is (within the grace after it stopped).
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn driver_of(key: &str) -> Option<String> {
    let tabs = shared().tabs.lock().unwrap();
    let tab = tabs.get(key)?;
    match tab.driver_until {
        Some(until) if std::time::Instant::now() >= until => None,
        _ => tab.driver.clone(),
    }
}

/// The main frame started loading a page: it is the driver's visit, if an agent drives.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn load_started(key: &str) {
    let by = driver_of(key);
    set_tab(key, |tab| tab.loading_by = by);
}

/// The tab started loading a page (its loading flipped on, before any network): an act waiting
/// to learn whether it started one is woken now.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn navigation_started(key: &str) {
    set_tab(key, |tab| {
        if !tab.state.loading {
            tab.navigations += 1;
            tab.changed.notify_waiters();
        }
    });
}

/// Who the page that just loaded is: the agent driving when it started loading, else the person.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn loaded_by(key: &str) -> Option<String> {
    let mut tabs = shared().tabs.lock().unwrap();
    tabs.get_mut(key).and_then(|tab| tab.loading_by.take())
}

/// The title the engine last gave the tab's page, empty when none.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn page_title(key: &str) -> String {
    shared().tabs.lock().unwrap().get(key).map(|t| t.state.title.clone()).unwrap_or_default()
}

/// A Browser tab's key: `browser:` and a local id.
pub fn is_browser_key(key: &str) -> bool {
    // The leaf-id grammar's local id: letters, digits, `.`, `_` and `-`, not only dots.
    key.strip_prefix("browser:").is_some_and(|id| {
        (1..=128).contains(&id.len())
            && Iterator::any(&mut str::bytes(id), |b| b != b'.')
            && Iterator::all(&mut str::bytes(id), |b| {
                b.is_ascii_alphanumeric() || b"._-".contains(&b)
            })
    })
}

fn check_key(key: &str) -> Result<(), String> {
    if is_browser_key(key) {
        Ok(())
    } else {
        Err(format!("{key:?} is not a Browser tab"))
    }
}

/// Runs `f` on the main thread and waits for its answer.
async fn on_main<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())
}

// The engine's side of each command. Without it, every one answers `ENGINE_MISSING`.

#[cfg(all(target_os = "macos", feature = "browser-engine"))]
use engine::{
    clear_cookies, close, go, navigate, open, place, release, send_cdp, snapshot_ready, started,
    status, suspend,
};

#[cfg(not(all(target_os = "macos", feature = "browser-engine")))]
mod no_engine {
    use super::*;

    pub fn status() -> EngineStatus {
        EngineStatus { available: false, reason: Some(ENGINE_MISSING.into()) }
    }
    pub async fn started(_: &AppHandle) -> Result<(), String> {
        Err(ENGINE_MISSING.into())
    }
    pub fn open(_: &WebviewWindow, _: &str, _: &str) -> Result<(), String> {
        Err(ENGINE_MISSING.into())
    }
    pub fn place(_: &WebviewWindow, _: &str, _: [f64; 4], _: bool) {}
    pub fn navigate(_: &str, _: &str) -> Result<(), String> {
        Err(ENGINE_MISSING.into())
    }
    pub fn go(_: &str, _: &str) -> Result<(), String> {
        Err(ENGINE_MISSING.into())
    }
    pub fn suspend(_: &str) {}
    pub fn release(_: &str) {}
    pub fn snapshot_ready(_: &str) -> bool {
        false
    }
    pub fn close(_: &str) {}
    pub fn send_cdp(_: &str, _: &str) -> Result<(), String> {
        Err(ENGINE_MISSING.into())
    }
    pub fn clear_cookies() {}
}
#[cfg(not(all(target_os = "macos", feature = "browser-engine")))]
use no_engine::{
    clear_cookies, close, go, navigate, open, place, release, send_cdp, snapshot_ready, started,
    status, suspend,
};

/// Whether a Browser tab can open in this build.
#[tauri::command]
pub fn browser_engine_status() -> EngineStatus {
    status()
}

/// Opens the tab's browser in the calling window, on `url` (none: a blank page the start page
/// covers). A tab that already has one keeps it, and moves it here if it's in another window.
#[tauri::command]
pub async fn browser_open(
    app: AppHandle,
    window: WebviewWindow,
    key: String,
    url: Option<String>,
) -> Result<(), String> {
    // A refused address (one a tab kept from before this check) opens a blank page, not none.
    let url = url
        .filter(|url| address_refusal(url, Asker::Person).is_none())
        .unwrap_or_default();
    open_in(&app, window, &key, url).await
}

/// Opens tab `key`'s page in `window` (or keeps the one it has, moved there), on `url` when it is
/// new: the one way a page is made, for the tab's body and for an agent.
async fn open_in(app: &AppHandle, window: WebviewWindow, key: &str, url: String) -> Result<(), String> {
    check_key(key)?;
    track_tab(key);
    let owned = key.to_string();
    mark_asked(true);
    let asked = std::time::Instant::now();
    started(app).await?;
    on_main(app, move || open(&window, &owned, &url)).await??;
    // One line per tab the person opens: how long each one (not only the first) took to get a page.
    log::info!(target: "browser", "{key}'s page is up {} ms after it was asked for", asked.elapsed().as_millis());
    // Say where the page is now: a tab that shows a page an agent already drove fills its address
    // row from this, not from events sent before it listened.
    update_state(app, key, |_| {});
    Ok(())
}

/// Puts the tab's page on CSS rect (x, y, w, h) of the calling window's page, shown or hidden.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_place(
    app: AppHandle,
    window: WebviewWindow,
    key: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    visible: bool,
) -> Result<(), String> {
    check_key(&key)?;
    app.run_on_main_thread(move || place(&window, &key, [x, y, w, h], visible))
        .map_err(|e| e.to_string())
}

/// Loads `url` in the tab: the person went to an address (an agent navigates through the DevTools
/// protocol), so the page may take the keyboard as it loads.
#[tauri::command]
pub async fn browser_navigate(app: AppHandle, key: String, url: String) -> Result<(), String> {
    check_key(&key)?;
    if address_refusal(&url, Asker::Person).is_some() {
        return Err(REFUSED_ADDRESS.into());
    }
    person_asked_focus(&key);
    on_main(&app, move || navigate(&key, &url)).await?
}

/// Back, forward, reload or stop: `way` is one of those words.
#[tauri::command]
pub async fn browser_go(app: AppHandle, key: String, way: String) -> Result<(), String> {
    check_key(&key)?;
    on_main(&app, move || go(&key, &way)).await?
}

/// A picture of the tab's page as a JPEG data URL, then the page is hidden until it is placed
/// visible again: the tab shows the picture while it is dragged, or while something of the app's
/// own is drawn over it. `None` when the page can't be pictured (no page yet).
#[tauri::command]
pub async fn browser_snapshot(
    app: AppHandle,
    registry: tauri::State<'_, BrowserRegistry>,
    key: String,
) -> Result<Option<String>, String> {
    check_key(&key)?;
    let ready = {
        let k = key.clone();
        on_main(&app, move || snapshot_ready(&k)).await?
    };
    let picture = if ready {
        Result::ok(
            registry
                .cdp(&key, "Page.captureScreenshot", serde_json::json!({ "format": "jpeg", "quality": 70 }))
                .await,
        )
        .and_then(|r| r["data"].as_str().map(|d| format!("data:image/jpeg;base64,{d}")))
    } else {
        None
    };
    on_main(&app, move || suspend(&key)).await?;
    Ok(picture)
}

/// The tab closed: its browser is destroyed, unless it opens again (in any window) within a
/// moment, as a tab dragged to another window does.
#[tauri::command]
pub async fn browser_close(app: AppHandle, key: String) -> Result<(), String> {
    check_key(&key)?;
    let closing = key.clone();
    let later = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(RELEASE_GRACE).await;
        let _ = later.run_on_main_thread(move || close(&closing));
    });
    // Hidden at once: the grace is for the page, not for the view.
    app.run_on_main_thread(move || release(&key)).map_err(|e| e.to_string())
}

/// Clear browsing data (All time): cookies and site data, and/or cached images and files. What
/// the running engine can clear goes at once (cookies, the HTTP cache, the storage of `origins`:
/// the open tabs' and the history's); what only the profile's files hold is cleared at the next
/// start ([`profile::owe`]). Bookmarks and history are not touched here.
#[tauri::command]
pub async fn browser_clear_data(
    app: AppHandle,
    registry: tauri::State<'_, BrowserRegistry>,
    cookies: bool,
    cache: bool,
    origins: Vec<String>,
) -> Result<(), String> {
    let kinds = profile::ClearKinds { cookies, cache };
    if !cookies && !cache {
        return Ok(());
    }
    let root = profile::root_for(&app)?;
    profile::owe(&root, kinds)?;
    // The kept icons name the sites visited: either choice clears them, in every window too.
    favicon::clear(&app, &root);
    if !status().available {
        return Ok(());
    }
    if cookies {
        let _ = on_main(&app, clear_cookies).await;
    }
    // A live tab carries the CDP calls; with none open, the next start clears the files.
    let tab = shared().tabs.lock().unwrap().keys().next().cloned();
    if let Some(tab) = tab {
        if cache {
            let _ = registry.cdp(&tab, "Network.clearBrowserCache", serde_json::json!({})).await;
        }
        if cookies {
            for origin in origins.iter().filter(|o| o.starts_with("https://") || o.starts_with("http://")) {
                let _ = registry
                    .cdp(
                        &tab,
                        "Storage.clearDataForOrigin",
                        serde_json::json!({ "origin": origin, "storageTypes": "all" }),
                    )
                    .await;
            }
        }
    }
    Ok(())
}

/// Forgets a destroyed tab: its state, and the callbacks an agent registered on it.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
/// Posts with `post` every `every` until `started` holds, at most `tries` times; whether it started.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn post_until(started: impl Fn() -> bool, mut post: impl FnMut(), tries: u32, every: Duration) -> bool {
    for _ in 0..tries {
        if started() {
            return true;
        }
        post();
        std::thread::sleep(every);
    }
    started()
}

/// Who asks for an address in a Browser tab. Only the person may open this Mac's own servers (a
/// local dev server); an agent or a page may not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Asker {
    Person,
    Agent,
    Page,
}

/// Why an address can't open in a Browser tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    /// Not a web page: a file, data, script, the engine's or the app's own pages.
    NotWeb,
    /// Not a valid address at all.
    Invalid,
    /// One of this Mac's own servers, for an agent or a page.
    ThisMac,
}

impl Refusal {
    /// Why, as an agent's navigate reads it.
    pub(crate) fn for_agent(self) -> &'static str {
        match self {
            Self::NotWeb => "navigate: only http and https pages",
            Self::Invalid => "navigate: that isn't a valid web address",
            Self::ThisMac => "navigate: this Mac's own servers are not for agents",
        }
    }
}

/// What the person sees when an address is refused.
pub(crate) const REFUSED_ADDRESS: &str = "This address can't open in the Browser.";

/// Why `url` can't open in a Browser tab when `asker` asks, or `None` when it can. The one check
/// for the ways a page is asked to open: the person's address row, an agent's navigate and a
/// page's popup ([`popup_refused`]).
pub(crate) fn address_refusal(url: &str, asker: Asker) -> Option<Refusal> {
    let url = url.trim();
    if str::is_empty(url) {
        // A popup before its page sets an address; an agent always names one.
        return (asker == Asker::Agent).then_some(Refusal::NotWeb);
    }
    let Ok(parsed) = str::parse::<url::Url>(url) else {
        return Some(Refusal::Invalid);
    };
    match parsed.scheme() {
        "http" | "https" => {
            (is_this_mac(&parsed) && asker != Asker::Person).then_some(Refusal::ThisMac)
        }
        // A new tab's blank page, or a popup's its page fills in: never an agent's.
        "about" if matches!(parsed.path(), "blank" | "srcdoc") && asker != Asker::Agent => None,
        _ => Some(Refusal::NotWeb),
    }
}

#[cfg_attr(
    not(all(target_os = "macos", feature = "browser-engine")),
    allow(dead_code)
)]
/// Whether a page on `opener` may not open `target` in a popup. A page on this Mac's own server
/// (the person's dev server) may open its own pages; no other page may.
pub(crate) fn popup_refused(target: &str, opener: &str) -> bool {
    match address_refusal(target, Asker::Page) {
        None => false,
        Some(Refusal::ThisMac) => {
            !str::parse::<url::Url>(opener).is_ok_and(|opener| is_this_mac(&opener))
        }
        Some(_) => true,
    }
}

/// Where tab `key`'s page is now, as the engine last said.
#[cfg_attr(
    not(all(target_os = "macos", feature = "browser-engine")),
    allow(dead_code)
)]
fn page_url(key: &str) -> String {
    shared()
        .tabs
        .lock()
        .unwrap()
        .get(key)
        .map(|tab| tab.state.url.clone())
        .unwrap_or_default()
}

/// Whether `url` names one of this Mac's own servers: `localhost` (and its subdomains), a
/// loopback address in any spelling, or the unspecified address.
pub(crate) fn is_this_mac(url: &url::Url) -> bool {
    let v4 = |ip: std::net::Ipv4Addr| ip.is_loopback() || ip.is_unspecified();
    match url.host() {
        Some(url::Host::Domain(name)) => {
            // `localhost.` is the same host, spelled in full.
            let name = name.trim_end_matches('.');
            name == "localhost" || name.ends_with(".localhost")
        }
        Some(url::Host::Ipv4(ip)) => v4(ip),
        Some(url::Host::Ipv6(ip)) => {
            ip.is_loopback() || ip.is_unspecified() || ip.to_ipv4_mapped().is_some_and(v4)
        }
        None => false,
    }
}

/// When to run the engine's work it asked for in `delay_ms`: now for 0 or less, at most a second
/// on.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn work_delay(delay_ms: i64) -> Duration {
    Duration::from_millis(delay_ms.clamp(0, 1_000) as u64)
}

/// The engine's heartbeat between the work it asks for. Its asks alone don't cover all its work
/// (CEF's `CefDoMessageLoopWork` contract), so it never stops while the engine runs: about 30 a
/// second while a Browser tab exists, as CEF recommends, and once a second without one. With none,
/// one missed ask starved the engine for good, and a tab opened later never loaded.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
fn heartbeat(has_tabs: bool) -> Duration {
    if has_tabs {
        Duration::from_millis(1_000 / 30)
    } else {
        Duration::from_secs(1)
    }
}

/// When the engine's work runs next, after a run: at the heartbeat, or sooner when the engine
/// asked during the run (an ask then is kept, not replaced by the heartbeat).
#[cfg_attr(
    not(all(target_os = "macos", feature = "browser-engine")),
    allow(dead_code)
)]
fn next_run(asked_during_work: Option<i64>, beat: Duration) -> Duration {
    asked_during_work.map_or(beat, |delay_ms| work_delay(delay_ms).min(beat))
}

/// A key pressed in a page, as the window's shortcuts read a `keydown`.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Chord {
    key: String,
    code: String,
    meta_key: bool,
    alt_key: bool,
    ctrl_key: bool,
    shift_key: bool,
}

/// CEF's key modifier flags (`cef_event_flags_t`).
const KEY_SHIFT: u32 = 1 << 1;
const KEY_CONTROL: u32 = 1 << 2;
const KEY_ALT: u32 = 1 << 3;
const KEY_COMMAND: u32 = 1 << 7;

/// The app's own chord in a key pressed in a page: ⌘ with ⌥ or ⌃ (tile focus, moves and spans
/// by arrow, tab jumps by number), which no web page owns. It goes to the window's shortcuts, not
/// the page, which would drop it with a beep. `None` for any other key: the page keeps it, and
/// plain ⌘ keys reach the menu as before.
#[cfg_attr(not(all(target_os = "macos", feature = "browser-engine")), allow(dead_code))]
pub(crate) fn app_chord(modifiers: u32, windows_key_code: i32) -> Option<Chord> {
    if modifiers & KEY_COMMAND == 0 || modifiers & (KEY_ALT | KEY_CONTROL) == 0 {
        return None;
    }
    let (key, code) = match windows_key_code {
        0x25 => ("ArrowLeft".to_string(), "ArrowLeft".to_string()),
        0x26 => ("ArrowUp".to_string(), "ArrowUp".to_string()),
        0x27 => ("ArrowRight".to_string(), "ArrowRight".to_string()),
        0x28 => ("ArrowDown".to_string(), "ArrowDown".to_string()),
        0x30..=0x39 => {
            let digit = char::from(windows_key_code as u8);
            (digit.to_string(), format!("Digit{digit}"))
        }
        0x41..=0x5A => {
            let letter = char::from(windows_key_code as u8);
            (letter.to_ascii_lowercase().to_string(), format!("Key{letter}"))
        }
        0xDB => ("[".to_string(), "BracketLeft".to_string()),
        0xDD => ("]".to_string(), "BracketRight".to_string()),
        0xDC => ("\\".to_string(), "Backslash".to_string()),
        _ => return None,
    };
    Some(Chord {
        key,
        code,
        meta_key: true,
        alt_key: modifiers & KEY_ALT != 0,
        ctrl_key: modifiers & KEY_CONTROL != 0,
        shift_key: modifiers & KEY_SHIFT != 0,
    })
}

/// The tab the person last asked to hold the keyboard, and when: a press in its page, or an
/// address they went to in it.
static FOCUS_ASKED: Mutex<Option<(String, std::time::Instant)>> = Mutex::new(None);
/// How long that ask holds: long enough for the page an address opens to start loading.
const FOCUS_ASK_KEPT: Duration = Duration::from_secs(3);

/// The person asked tab `key`'s page to hold the keyboard.
pub(crate) fn person_asked_focus(key: &str) {
    *FOCUS_ASKED.lock().unwrap() = Some((key.to_string(), std::time::Instant::now()));
}

/// Whether tab `key`'s page may take the keyboard when the engine asks (a load, or the system).
#[cfg_attr(
    not(all(target_os = "macos", feature = "browser-engine")),
    allow(dead_code)
)]
pub(crate) fn may_take_focus(key: &str, holds_keyboard: bool) -> bool {
    let asked = FOCUS_ASKED.lock().unwrap().clone();
    focus_allowed(
        asked.as_ref().map(|(k, at)| (k.as_str(), *at)),
        key,
        std::time::Instant::now(),
        holds_keyboard,
    )
}

/// A page takes the keyboard only when the person just asked for it (a press in it, an address
/// they went to) or it holds the keyboard already: a page that loads, an agent's navigation among
/// them, never takes typing from chat or a terminal.
fn focus_allowed(
    asked: Option<(&str, std::time::Instant)>,
    key: &str,
    now: std::time::Instant,
    holds_keyboard: bool,
) -> bool {
    holds_keyboard
        || asked.is_some_and(|(asked, at)| {
            asked == key && now.saturating_duration_since(at) <= FOCUS_ASK_KEPT
        })
}

fn forget(key: &str) {
    shared().tabs.lock().unwrap().remove(key);
    shared().person_input.lock().unwrap().remove(key);
}

/// The stages of the run's first Browser tab, each logged once at INFO with the time since it was
/// asked for, so a slow first tab says which stage took the time. The engine's stages count from
/// the first ask of the run (a tab or the pre-warm), the page's from the first tab's.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum OpenMark {
    StartRan,
    EngineUp,
    PageMade,
    PageLoaded,
}

/// The run's first ask for the engine, and by whom; the first tab's ask.
static ENGINE_ASKED: OnceLock<(std::time::Instant, &'static str)> = OnceLock::new();
static TAB_ASKED: OnceLock<std::time::Instant> = OnceLock::new();
/// The marks already logged this run.
static MARKED: Mutex<Vec<OpenMark>> = Mutex::new(Vec::new());

/// The engine was asked to start, by a tab or ahead of one.
fn mark_asked(by_tab: bool) {
    let by = if by_tab {
        "for a tab"
    } else {
        "ahead of a tab"
    };
    if ENGINE_ASKED.set((std::time::Instant::now(), by)).is_ok() {
        log::info!(target: "browser", "the browser engine was asked to start ({by})");
    }
    if by_tab {
        let _ = TAB_ASKED.set(std::time::Instant::now());
    }
}

/// Logs `stage` the first time it happens this run.
#[cfg_attr(
    not(all(target_os = "macos", feature = "browser-engine")),
    allow(dead_code)
)]
pub(crate) fn mark(stage: OpenMark) {
    let (asked, says) = match stage {
        OpenMark::StartRan => (ENGINE_ASKED.get().map(|a| a.0), "the engine's start ran"),
        OpenMark::EngineUp => (ENGINE_ASKED.get().map(|a| a.0), "the engine is up"),
        OpenMark::PageMade => (TAB_ASKED.get().copied(), "the first tab's page was made"),
        OpenMark::PageLoaded => (TAB_ASKED.get().copied(), "the first tab's page loaded"),
    };
    let Some(asked) = asked else { return };
    if first_mark(&MARKED, stage) {
        let by = ENGINE_ASKED.get().map_or("", |a| a.1);
        log::info!(target: "browser", "{says} {} ms after it was asked for ({by})", asked.elapsed().as_millis());
    }
}

/// Whether `stage` is marked for the first time (and so is now).
fn first_mark(marked: &Mutex<Vec<OpenMark>>, stage: OpenMark) -> bool {
    let mut marked = marked.lock().unwrap();
    if marked.contains(&stage) {
        return false;
    }
    marked.push(stage);
    true
}

/// Starts the engine ahead of a first Browser tab, so that tab shows its page at once instead of
/// waiting for the engine. The main window asks once it is up. Only for a profile that has used the
/// Browser, and not in Low Power Mode or under memory pressure: the engine's processes cost memory
/// that only Browser users should pay.
#[tauri::command]
pub async fn browser_prewarm(app: AppHandle) {
    let used =
        profile::root_for(&app).is_ok_and(|root| std::path::Path::exists(&profile::profile(&root)));
    if !status().available || !worth_prewarming(used, low_power_mode(), memory_pressed()) {
        return;
    }
    mark_asked(false);
    if let Err(why) = started(&app).await {
        log::info!(target: "browser", "the browser engine didn't start ahead of a tab: {why}");
    }
}

/// Whether to start the engine ahead of a tab.
fn worth_prewarming(used_before: bool, low_power: bool, memory_pressed: bool) -> bool {
    used_before && !low_power && !memory_pressed
}

/// Whether Low Power Mode is on.
fn low_power_mode() -> bool {
    #[cfg(target_os = "macos")]
    return objc2_foundation::NSProcessInfo::processInfo().isLowPowerModeEnabled();
    #[cfg(not(target_os = "macos"))]
    false
}

/// Whether the system reports memory pressure (its warning or critical level).
fn memory_pressed() -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut level: libc::c_int = 0;
        let mut size = std::mem::size_of::<libc::c_int>();
        // SAFETY: a valid name, and an out pointer and size for one c_int.
        let read = unsafe {
            libc::sysctlbyname(
                c"kern.memorystatus_vm_pressure_level".as_ptr(),
                (&mut level as *mut libc::c_int).cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        return read == 0 && level > 1;
    }
    #[cfg(not(target_os = "macos"))]
    false
}

/// Readies the engine before the app starts any thread (`main`). A no-op without the engine.
pub fn prepare() {
    #[cfg(all(target_os = "macos", feature = "browser-engine"))]
    engine::prepare();
}

/// Shuts the engine down at exit, when it ran.
pub fn shutdown() {
    #[cfg(all(target_os = "macos", feature = "browser-engine"))]
    engine::shutdown();
}

#[cfg(test)]
mod tests {
    /// Every way a page opens refuses the same addresses; only the person may open this Mac's
    /// own servers.
    #[test]
    fn one_check_refuses_the_same_addresses_for_everyone() {
        use super::{address_refusal, Asker, Refusal};
        for url in [
            "file:///etc/hosts",
            "data:text/html,<b>x</b>",
            "javascript:alert(1)",
            "tauri://localhost",
            "chrome://settings",
            "about:settings",
        ] {
            for asker in [Asker::Person, Asker::Agent, Asker::Page] {
                assert_eq!(
                    address_refusal(url, asker),
                    Some(Refusal::NotWeb),
                    "{url} {asker:?}"
                );
            }
        }
        for url in [
            "http://localhost:3000",
            "http://127.0.0.1/",
            "https://f-abc.localhost/x",
            "http://[::1]:80/",
            "https://user@localhost/",
            "http://0.0.0.0:8080",
            "http://127.1/",
            "http://0x7f000001/",
            "http://[::ffff:127.0.0.1]/",
            "http://localhost.:1420/",
        ] {
            assert_eq!(
                address_refusal(url, Asker::Person),
                None,
                "{url}: the person's dev server"
            );
            assert_eq!(
                address_refusal(url, Asker::Agent),
                Some(Refusal::ThisMac),
                "{url}"
            );
            assert_eq!(
                address_refusal(url, Asker::Page),
                Some(Refusal::ThisMac),
                "{url}"
            );
        }
        for asker in [Asker::Person, Asker::Agent, Asker::Page] {
            assert_eq!(address_refusal("https://example.com/a?b#c", asker), None);
            assert_eq!(address_refusal("https://", asker), Some(Refusal::Invalid));
        }
        assert_eq!(
            address_refusal("about:blank", Asker::Person),
            None,
            "a new tab"
        );
        assert_eq!(address_refusal("about:blank", Asker::Page), None);
        assert_eq!(
            address_refusal("", Asker::Page),
            None,
            "a popup its page fills in"
        );
        assert_eq!(
            address_refusal("about:blank", Asker::Agent),
            Some(Refusal::NotWeb)
        );
        for blank in ["about:blank#popup", "about:blank?x", "about:srcdoc"] {
            assert_eq!(address_refusal(blank, Asker::Page), None, "{blank}");
        }
        assert_eq!(address_refusal("", Asker::Agent), Some(Refusal::NotWeb));
        assert_eq!(
            address_refusal("https://exa mple.com", Asker::Agent),
            Some(Refusal::Invalid)
        );
    }

    /// A page may not open this Mac's servers in a popup, unless it is on one itself (the
    /// person's dev server opening its own sign-in page).
    #[test]
    fn a_popup_to_this_mac_opens_only_from_this_mac() {
        use super::popup_refused;
        let local = "http://localhost:3000/auth";
        assert!(popup_refused(local, "https://example.com/"));
        assert!(!popup_refused(local, "http://localhost:3000/"));
        assert!(!popup_refused(
            "https://accounts.example.com/",
            "https://example.com/"
        ));
        assert!(popup_refused("file:///etc/hosts", "http://localhost:3000/"));
        assert!(
            !popup_refused("", "https://example.com/"),
            "a popup its page fills in"
        );
    }

    #[test]
    fn a_popup_tab_keeps_its_opener_until_it_is_gone() {
        use super::{forget, popup_event, popup_of, track_tab, BrowserPopup};
        let popup = popup_of("browser:site");
        assert!(popup.starts_with("browser:") && popup != "browser:site");
        let opened = popup_event(&popup, false);
        assert_eq!(
            opened,
            Some(BrowserPopup { key: popup.clone(), opener: "browser:site".into(), closed: false })
        );
        assert!(popup_event(&popup, true).unwrap().closed);
        // A tab the person opened is no popup; a popup's tab, once gone, routes nowhere.
        track_tab("browser:plain");
        assert_eq!(popup_event("browser:plain", false), None);
        forget(&popup);
        assert_eq!(popup_event(&popup, true), None);
    }

    #[test]
    fn a_page_takes_the_keyboard_only_when_the_person_asked() {
        use super::{focus_allowed, FOCUS_ASK_KEPT};
        use std::time::{Duration, Instant};
        let now = Instant::now();
        let just = Some(("browser:a", now));
        assert!(focus_allowed(just, "browser:a", now, false), "a press or an address in it");
        assert!(
            !focus_allowed(None, "browser:a", now, false),
            "a load nobody asked for (an agent's navigation): chat keeps the keyboard"
        );
        assert!(
            !focus_allowed(just, "browser:b", now, false),
            "the ask was for another tab"
        );
        assert!(
            !focus_allowed(
                just,
                "browser:a",
                now + FOCUS_ASK_KEPT + Duration::from_millis(1),
                false
            ),
            "an old ask is spent"
        );
        assert!(
            focus_allowed(None, "browser:a", now, true),
            "a page that holds the keyboard keeps it"
        );
    }

    #[test]
    fn each_first_tab_mark_is_logged_once_a_run() {
        use super::{first_mark, OpenMark};
        let marked = std::sync::Mutex::new(Vec::new());
        assert!(first_mark(&marked, OpenMark::StartRan));
        assert!(
            first_mark(&marked, OpenMark::PageLoaded),
            "marks are independent"
        );
        assert!(
            !first_mark(&marked, OpenMark::StartRan),
            "a second start says nothing"
        );
        assert!(
            !first_mark(&marked, OpenMark::PageLoaded),
            "every later page load says nothing"
        );
        assert!(first_mark(&marked, OpenMark::EngineUp));
    }

    #[test]
    fn the_engine_starts_ahead_only_for_a_browser_user_with_room() {
        use super::worth_prewarming;
        assert!(worth_prewarming(true, false, false));
        assert!(
            !worth_prewarming(false, false, false),
            "never used the Browser: nothing to pay for"
        );
        assert!(!worth_prewarming(true, true, false), "Low Power Mode");
        assert!(!worth_prewarming(true, false, true), "memory pressure");
    }

    #[test]
    fn the_start_is_posted_until_it_runs_and_never_forever() {
        use std::cell::Cell;
        use std::time::Duration;
        // Started on the third post: three posts, then it stops.
        let posts = Cell::new(0);
        let started = super::post_until(|| posts.get() >= 3, || posts.set(posts.get() + 1), 40, Duration::ZERO);
        assert!(started);
        assert_eq!(posts.get(), 3);
        // Never started: at most `tries` posts, then it gives up.
        let posts = Cell::new(0);
        assert!(!super::post_until(|| false, || posts.set(posts.get() + 1), 40, Duration::ZERO));
        assert_eq!(posts.get(), 40);
    }

    #[test]
    fn the_pump_runs_when_the_engine_asks() {
        use std::time::Duration;
        assert_eq!(super::work_delay(0), Duration::ZERO);
        assert_eq!(super::work_delay(-5), Duration::ZERO, "now");
        assert_eq!(super::work_delay(16), Duration::from_millis(16));
        assert_eq!(super::work_delay(60_000), Duration::from_secs(1), "never far off");
        assert_eq!(super::heartbeat(true), Duration::from_millis(33));
    }

    /// The engine's asks don't cover all its work, so its pump never stops: with no Browser tab
    /// (the engine started early, every tab closed) the next run is still at most a second off.
    #[test]
    fn the_pump_keeps_beating_without_a_tab() {
        use std::time::Duration;
        assert_eq!(super::heartbeat(false), Duration::from_secs(1));
        assert_eq!(
            super::next_run(None, super::heartbeat(false)),
            Duration::from_secs(1)
        );
    }

    /// An ask made while the engine works runs after it, never later than it asked.
    #[test]
    fn an_ask_during_the_work_is_kept() {
        use std::time::Duration;
        let beat = super::heartbeat(true);
        assert_eq!(
            super::next_run(Some(0), beat),
            Duration::ZERO,
            "now stays now"
        );
        assert_eq!(super::next_run(Some(5), beat), Duration::from_millis(5));
        assert_eq!(
            super::next_run(Some(500), beat),
            beat,
            "never later than the heartbeat"
        );
        assert_eq!(super::next_run(None, beat), beat);
    }

    #[test]
    fn the_apps_own_chords_leave_the_page_and_every_other_key_stays() {
        use super::{app_chord, KEY_ALT, KEY_COMMAND, KEY_CONTROL, KEY_SHIFT};
        let left = app_chord(KEY_COMMAND | KEY_ALT, 0x25).expect("⌥⌘←: tile focus");
        assert_eq!((left.key.as_str(), left.code.as_str()), ("ArrowLeft", "ArrowLeft"));
        assert!(left.meta_key && left.alt_key && !left.ctrl_key && !left.shift_key);
        let moved = app_chord(KEY_COMMAND | KEY_ALT | KEY_CONTROL, 0x27).expect("⌃⌥⌘→: group move");
        assert!(moved.ctrl_key && moved.alt_key);
        let tab = app_chord(KEY_COMMAND | KEY_ALT | KEY_SHIFT, 0x26).expect("⌥⇧⌘↑: tab move");
        assert!(tab.shift_key);
        let jump = app_chord(KEY_COMMAND | KEY_ALT, 0x33).expect("⌥⌘3");
        assert_eq!((jump.key.as_str(), jump.code.as_str()), ("3", "Digit3"));
        // The page keeps everything else: plain ⌘ (the menu's, as ⌘K), ⌥ alone, bare keys.
        assert_eq!(app_chord(KEY_COMMAND, 0x4B), None);
        assert_eq!(app_chord(KEY_ALT, 0x25), None);
        assert_eq!(app_chord(0, 0x41), None);
        assert_eq!(app_chord(KEY_COMMAND | KEY_ALT, 0x70), None, "an unmapped key stays");
    }

    #[test]
    fn a_blank_tab_shows_no_spinner_unless_it_was_sent_somewhere() {
        use super::shows_loading;
        assert!(!shows_loading(true, "about:blank", false), "a new tab's own blank page");
        assert!(!shows_loading(true, "", false));
        assert!(shows_loading(true, "about:blank", true), "a blank tab on its way to a page");
        assert!(shows_loading(true, "https://example.com/", false), "a page loading");
        assert!(!shows_loading(false, "https://example.com/", true), "done: never a spinner");
    }

    use super::*;

    #[test]
    fn a_browser_key_is_browser_and_a_local_id() {
        assert!(is_browser_key("browser:k3x9q2"));
        assert!(is_browser_key("browser:a-b_C9"));
        for key in ["browser:", "browser:a/b", "browser:a b", "notes:x", "browser:a:b", "browser:.."] {
            assert!(!is_browser_key(key), "{key}");
        }
        assert!(!is_browser_key(&format!("browser:{}", "a".repeat(129))));
    }

    #[test]
    fn a_cdp_answer_reaches_its_call_once() {
        let (tx, mut rx) = oneshot::channel();
        shared().pending.lock().unwrap().insert(-7, tx);
        cdp_answered(-7, Ok(serde_json::json!({ "ok": 1 })));
        cdp_answered(-7, Err("late".into()));
        assert_eq!(rx.try_recv().unwrap(), Ok(serde_json::json!({ "ok": 1 })));
    }

    #[test]
    fn person_input_calls_only_that_tabs_callbacks() {
        let hits = Arc::new(Mutex::new(Vec::new()));
        let seen = hits.clone();
        shared()
            .person_input
            .lock()
            .unwrap()
            .entry("browser:t1".into())
            .or_default()
            .push(Arc::new(move |k: &str| seen.lock().unwrap().push(k.to_string())));
        person_input("browser:t2");
        person_input("browser:t1");
        assert_eq!(*hits.lock().unwrap(), vec!["browser:t1".to_string()]);
        forget("browser:t1");
        person_input("browser:t1");
        assert_eq!(hits.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn waits_wake_on_a_page_starting_and_on_loading_ending() {
        let key = "browser:w1";
        shared().tabs.lock().unwrap().insert(key.into(), TabState::default());
        let since = shared().tabs.lock().unwrap()[key].navigations;
        // Nothing starts: the wait ends at its limit, false.
        assert!(!wait_for(key, Duration::from_millis(30), |t| t.navigations > since).await);
        // A page starts a moment later: the wait wakes for it, well before its limit.
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(10)).await;
            navigation_started(key);
        });
        let started = std::time::Instant::now();
        assert!(wait_for(key, Duration::from_secs(5), |t| t.navigations > since).await);
        assert!(started.elapsed() < Duration::from_secs(1));
        // Loading flips off: the load wait wakes too.
        set_tab(key, |t| t.state.loading = true);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(10)).await;
            set_tab(key, |t| {
                t.state.loading = false;
                t.changed.notify_waiters();
            });
        });
        assert!(wait_for(key, Duration::from_secs(5), |t| !t.state.loading).await);
        forget(key);
        assert!(!wait_for(key, Duration::from_millis(10), |_| true).await, "a gone tab");
    }

    #[test]
    fn a_driver_holds_until_the_person_takes_over() {
        shared().tabs.lock().unwrap().insert("browser:d1".into(), TabState::default());
        set_tab("browser:d1", |tab| tab.driver = Some("scout".into()));
        assert_eq!(driver_of("browser:d1").as_deref(), Some("scout"));
        load_started("browser:d1");
        person_input("browser:d1");
        assert_eq!(driver_of("browser:d1"), None);
        assert_eq!(loaded_by("browser:d1"), None);
        forget("browser:d1");
    }

    #[test]
    fn a_page_an_agent_started_loading_is_its_visit_after_it_stops() {
        let registry_key = "browser:d2";
        shared().tabs.lock().unwrap().insert(registry_key.into(), TabState::default());
        set_tab(registry_key, |tab| tab.driver = Some("scout".into()));
        load_started(registry_key);
        // The op ends before the page does: the grace keeps it the agent's.
        set_tab(registry_key, |tab| tab.driver_until = Some(std::time::Instant::now() + DRIVER_GRACE));
        assert_eq!(loaded_by(registry_key).as_deref(), Some("scout"));
        assert_eq!(loaded_by(registry_key), None, "taken once");
        // After the grace, a new load is the person's.
        set_tab(registry_key, |tab| tab.driver_until = Some(std::time::Instant::now()));
        load_started(registry_key);
        assert_eq!(loaded_by(registry_key), None);
        forget(registry_key);
    }
}
