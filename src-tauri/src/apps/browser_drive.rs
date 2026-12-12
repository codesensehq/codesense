// SPDX-License-Identifier: MIT
//! An agent driving a Browser tile (`browser:<id>`): the same `tile_read` and `tile_act` it uses on
//! every tile, served by the engine over the browser's in-process DevTools protocol rather than by
//! a script in the page, so the site can neither see nor spoof it.
//!
//! - **Read:** the page's accessibility tree (`Accessibility.getFullAXTree`) becomes the tile
//!   driver's elements, each with a ref (`e1`, `e2`, ...) that names the node's backend DOM id, plus
//!   the page's URL and title. Every element is the page's own text: `untrusted`. A password
//!   field's value is never read.
//! - **Act:** `click`, `type` (paced per character, as a person types), `press`, `scroll`, `hover`
//!   and `show` by ref, and `navigate {url}`, `back` and `forward`. Each targeted op reports the
//!   target's box first, so the agent's pointer glides there before anything happens. An act that
//!   starts a new page (a link, Enter, navigate) waits for it to load before it reads the page.
//! - **The person comes first:** their click, key or scroll in the page, or Take over, sets the
//!   tile's yield flag; the op in flight stops at its next step with `yielded`, keeping what it
//!   typed.
//!
//! The DevTools transport is [`Cdp`]: the engine's browser (`crate::browser::cdp`, macOS builds with
//! the browser engine) or a test double.
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};

/// Most elements one snapshot holds, and most characters of a name or value (as the tile driver).
pub(crate) const MAX_NODES: usize = 400;
pub(crate) const MAX_TEXT: usize = 100;
/// The pause between typed characters at the person-watchable pace.
pub(crate) const TYPE_PACE: Duration = Duration::from_millis(45);
/// The longest an act waits for the agent's cursor to reach its target (as the web driver does).
pub(crate) const ARRIVE_CAP: Duration = Duration::from_millis(1_400);
/// Shown on a password field instead of its value.
pub(crate) const REDACTED: &str = "[redacted]";

/// Whether `tile` names a Browser tab: the engine's own rule for its keys.
pub(crate) fn is_browser_tile(tile: &str) -> bool {
    crate::browser::is_browser_key(tile)
}

/// One browser's DevTools protocol: send a method, get its result.
#[async_trait::async_trait]
pub(crate) trait Cdp: Send + Sync {
    async fn call(&self, method: &str, params: Value) -> Result<Value, String>;
    /// The page's URL and title as the engine already knows them, when it does.
    fn page(&self) -> Option<(String, String)> {
        None
    }
    /// How many pages the tab has started loading, when the engine says; `None` waits for nothing.
    fn navigations(&self) -> Option<u64> {
        None
    }
    /// Whether a page starts after `since` within `within`, woken by the engine.
    async fn wait_navigation(&self, _since: u64, _within: Duration) -> bool {
        false
    }
    /// Waits, up to `within`, until the tab's page has loaded, woken by the engine.
    async fn wait_loaded(&self, _within: Duration) {}
}

/// How long an act that may start a page (a click, Enter) gives it to start: the engine hears a
/// page start within a few milliseconds of the input, so most clicks, which start none, answer
/// after this. A navigate, back or forward always starts one, and is given longer.
pub(crate) const MAY_START_WAIT: Duration = Duration::from_millis(60);
pub(crate) const WILL_START_WAIT: Duration = Duration::from_secs(1);
/// How long a page that started is given to finish loading.
pub(crate) const LOAD_WAIT: Duration = Duration::from_secs(10);

/// Waits until a page the act started (after `since`, the tab's page count before it) has
/// loaded, so the answer reads the new page: woken by the engine, never polled. When no page
/// starts within `start_within`, the act changed the page in place and nothing more is awaited.
async fn settle(cdp: &dyn Cdp, since: Option<u64>, start_within: Duration) -> bool {
    let Some(since) = since else { return false };
    let started = cdp.wait_navigation(since, start_within).await;
    if started {
        cdp.wait_loaded(LOAD_WAIT).await;
    }
    started
}

/// Whether an act can start a new page, so its answer waits for that page: a click, Enter, or
/// text typed with `submit`. Typing alone and other keys change the page in place, and answer at
/// once rather than wait for a load that never starts.
fn may_load(action: &str, op: &Map<String, Value>) -> bool {
    match action {
        "click" => true,
        "type" => op.get("submit") == Some(&json!(true)),
        "press" => op
            .get("key")
            .and_then(Value::as_str)
            .is_some_and(|k| k.rsplit('+').next() == Some("Enter")),
        _ => false,
    }
}

/// The actions only a Browser tab takes, besides the generic ones.
pub(crate) fn is_browser_action(action: &str) -> bool {
    matches!(action, "navigate" | "back" | "forward")
}

/// The engine's per-tile driving state: the refs of each tile's last read, and the flag the
/// person's own input sets. Tauri-managed; in memory only.
#[derive(Default)]
pub struct BrowserDrives {
    tiles: Mutex<HashMap<String, TileState>>,
}

#[derive(Default, Clone)]
struct TileState {
    /// Ref → backend DOM node id, from the last snapshot.
    refs: HashMap<String, i64>,
    /// The last snapshot's elements by backend DOM node id (without their children), to tell
    /// an act's answer what changed.
    seen: HashMap<i64, Value>,
    /// Set by the person's input or Take over; cleared when an op starts.
    yielded: Arc<AtomicBool>,
    /// The person's input in this tab is wired to `yielded`.
    listening: bool,
    /// How many times the agent's cursor has reached a target here, and the wake for a waiter.
    arrivals: Arc<(std::sync::atomic::AtomicU64, tokio::sync::Notify)>,
    /// Held for the length of an op, so one tab runs one op at a time.
    turn: Arc<tokio::sync::Mutex<()>>,
}

impl BrowserDrives {
    fn with<T>(&self, tile: &str, f: impl FnOnce(&mut TileState) -> T) -> T {
        let mut tiles = self.tiles.lock().unwrap_or_else(|p| p.into_inner());
        f(tiles.entry(tile.to_string()).or_default())
    }

    /// Runs `f` on the tab's state only if an op made it: an event that lands after the tab closed
    /// (a late cursor arrival, a take-over) has nothing to stop and must not bring it back.
    fn with_existing(&self, tile: &str, f: impl FnOnce(&TileState)) {
        if let Some(t) = self
            .tiles
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(tile)
        {
            f(t);
        }
    }

    /// How many tabs have driving state.
    #[cfg(test)]
    pub(crate) fn tabs(&self) -> usize {
        self.tiles.lock().unwrap().len()
    }

    fn remember(&self, tile: &str, snap: &Snapshot) {
        let seen = seen_of(&snap.elements, &snap.refs);
        self.with(tile, |t| {
            t.refs = snap.refs.clone();
            t.seen = seen;
        });
    }

    fn seen(&self, tile: &str) -> HashMap<i64, Value> {
        self.with(tile, |t| t.seen.clone())
    }

    fn node_of(&self, tile: &str, r: &str) -> Option<i64> {
        self.with(tile, |t| t.refs.get(r).copied())
    }

    /// Waits for the tab's turn: an op holds it from start to answer, so two ops on one tab (an
    /// agent's parallel calls, or two agents) never interleave their input or their refs.
    pub(crate) async fn turn(&self, tile: &str) -> tokio::sync::OwnedMutexGuard<()> {
        self.with(tile, |t| t.turn.clone()).lock_owned().await
    }

    /// The person took the tile back: the op in flight stops at its next step.
    pub(crate) fn take_over(&self, tile: &str) {
        self.with_existing(tile, |t| t.yielded.store(true, Ordering::SeqCst));
    }

    /// The tab closed: its refs, its yield flag and its person-input wiring go with it, so a tab
    /// opened again under the same key (an Undo) is wired afresh.
    pub(crate) fn forget(&self, tile: &str) {
        self.tiles
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(tile);
    }

    /// The agent's cursor reached its target over `tile`.
    pub(crate) fn arrived(&self, tile: &str) {
        self.with_existing(tile, |t| {
            t.arrivals.0.fetch_add(1, Ordering::SeqCst);
            t.arrivals.1.notify_waiters();
        });
    }

    /// Waits until the cursor reaches the target it was sent to after `since` arrivals, up to `cap`:
    /// the action lands once the person sees the cursor there, never before. A cursor nobody draws
    /// never reports, so the cap ends the wait.
    async fn wait_arrival(&self, tile: &str, since: u64, cap: Duration) {
        if cap.is_zero() {
            return;
        }
        let arrivals = self.with(tile, |t| t.arrivals.clone());
        let deadline = tokio::time::Instant::now() + cap;
        loop {
            let notified = arrivals.1.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if arrivals.0.load(Ordering::SeqCst) > since {
                return;
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                return;
            }
        }
    }

    fn arrivals_now(&self, tile: &str) -> u64 {
        self.with(tile, |t| t.arrivals.0.load(Ordering::SeqCst))
    }

    fn start_op(&self, tile: &str) -> Arc<AtomicBool> {
        self.with(tile, |t| {
            t.yielded.store(false, Ordering::SeqCst);
            t.yielded.clone()
        })
    }
}

// ---------------------------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------------------------

/// Roles kept as nodes: interactive controls, landmarks, headings, and list, table and tree
/// structure (as the tile driver keeps them).
const KEPT_ROLES: &[&str] = &[
    "button",
    "link",
    "textbox",
    "searchbox",
    "combobox",
    "checkbox",
    "radio",
    "switch",
    "slider",
    "spinbutton",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "tab",
    "treeitem",
    "listbox",
    "menu",
    "menubar",
    "tablist",
    "tree",
    "grid",
    "table",
    "row",
    "cell",
    "gridcell",
    "columnheader",
    "rowheader",
    "list",
    "listitem",
    "heading",
    "banner",
    "navigation",
    "main",
    "contentinfo",
    "complementary",
    "search",
    "form",
    "region",
    "dialog",
    "alertdialog",
    "alert",
    "status",
    "img",
    "image",
    "paragraph",
];
/// The states copied from an accessibility node's properties.
const STATES: &[&str] = &[
    "checked", "pressed", "expanded", "selected", "disabled", "focused", "level",
];

fn cap(text: &str) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= MAX_TEXT {
        return collapsed;
    }
    let mut out: String = collapsed.chars().take(MAX_TEXT - 1).collect();
    out.push('…');
    out
}

fn ax_value(node: &Value, key: &str) -> Option<String> {
    let v = &node[key]["value"];
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn role_of(node: &Value) -> String {
    let role = ax_value(node, "role").unwrap_or_default();
    match &*role {
        "RootWebArea" | "WebArea" => "document".into(),
        "StaticText" | "InlineTextBox" => "text".into(),
        "image" => "img".into(),
        other => other.to_ascii_lowercase(),
    }
}

/// A page's accessibility tree as the tile driver's elements, and each ref's backend DOM node.
pub(crate) struct Snapshot {
    pub(crate) elements: Vec<Value>,
    pub(crate) refs: HashMap<String, i64>,
    pub(crate) truncated: bool,
}

/// The elements of `ax` (`Accessibility.getFullAXTree`'s `nodes`): kept roles become nodes with a
/// ref, the rest lend their children (and, for text, their words) to the nearest node above.
pub(crate) fn snapshot(ax: &Value) -> Snapshot {
    let nodes = ax["nodes"].as_array().cloned().unwrap_or_default();
    let by_id: HashMap<String, &Value> = nodes
        .iter()
        .filter_map(|n| n["nodeId"].as_str().map(|id| (id.to_string(), n)))
        .collect();
    let root = Iterator::find(&mut nodes.iter(), |n| n["parentId"].is_null());
    let mut out = Snapshot {
        elements: Vec::new(),
        refs: HashMap::new(),
        truncated: false,
    };
    let mut count = 0usize;
    fn visit(
        node: &Value,
        by_id: &HashMap<String, &Value>,
        into: &mut Vec<Value>,
        text: &mut Vec<String>,
        out: &mut Snapshot,
        count: &mut usize,
    ) {
        if out.truncated || node["ignored"] == true {
            // An ignored node's children may still be content.
            if !out.truncated {
                for child in node["childIds"].as_array().into_iter().flatten() {
                    if let Some(c) = child.as_str().and_then(|id| by_id.get(id)) {
                        visit(c, by_id, into, text, out, count);
                    }
                }
            }
            return;
        }
        let role = role_of(node);
        if role == "text" {
            if let Some(words) = ax_value(node, "name").filter(|w| !str::is_empty(str::trim(w))) {
                text.push(words);
            }
            return;
        }
        let kept = KEPT_ROLES.contains(&&*role);
        if !kept {
            for child in node["childIds"].as_array().into_iter().flatten() {
                if let Some(c) = child.as_str().and_then(|id| by_id.get(id)) {
                    visit(c, by_id, into, text, out, count);
                }
            }
            return;
        }
        if *count >= MAX_NODES {
            out.truncated = true;
            return;
        }
        *count += 1;
        let r = format!("e{count}");
        if let Some(backend) = node["backendDOMNodeId"].as_i64() {
            out.refs.insert(r.clone(), backend);
        }
        let mut element = Map::new();
        element.insert("ref".into(), json!(r));
        element.insert("role".into(), json!(role));
        let name = ax_value(node, "name").filter(|n| !str::is_empty(str::trim(n)));
        if let Some(name) = &name {
            element.insert("name".into(), json!(cap(name)));
        }
        let mut password = false;
        for prop in node["properties"].as_array().into_iter().flatten() {
            let key = prop["name"].as_str().unwrap_or_default();
            if STATES.contains(&key) {
                let v = &prop["value"]["value"];
                match (key, v) {
                    ("level", Value::Number(_)) => {
                        element.insert("level".into(), v.clone());
                    }
                    (_, Value::Bool(true)) => {
                        element.insert(key.into(), json!(true));
                    }
                    (_, Value::String(s)) if s == "mixed" || s == "true" => {
                        element.insert(
                            key.into(),
                            if s == "mixed" {
                                json!("mixed")
                            } else {
                                json!(true)
                            },
                        );
                    }
                    _ => {}
                }
            }
            if key == "protected" && prop["value"]["value"] == true {
                password = true;
            }
        }
        if let Some(value) = ax_value(node, "value").filter(|v| !str::is_empty(v)) {
            element.insert(
                "value".into(),
                json!(if password {
                    REDACTED.to_string()
                } else {
                    cap(&value)
                }),
            );
        }
        element.insert("untrusted".into(), json!(true));
        let mut children = Vec::new();
        let mut words = Vec::new();
        for child in node["childIds"].as_array().into_iter().flatten() {
            if let Some(c) = child.as_str().and_then(|id| by_id.get(id)) {
                visit(c, by_id, &mut children, &mut words, out, count);
            }
        }
        let own = words.join(" ");
        if name.is_none() && !str::is_empty(str::trim(&own)) {
            element.insert("text".into(), json!(cap(&own)));
        }
        if !Vec::is_empty(&children) {
            element.insert("children".into(), json!(children));
        }
        into.push(Value::Object(element));
    }
    if let Some(root) = root {
        let mut text = Vec::new();
        let mut elements = Vec::new();
        visit(root, &by_id, &mut elements, &mut text, &mut out, &mut count);
        out.elements = elements;
    }
    out
}

// ---------------------------------------------------------------------------------------------
// Geometry and keys
// ---------------------------------------------------------------------------------------------

/// A box in the page's CSS pixels, relative to the tile.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Rect {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) w: f64,
    pub(crate) h: f64,
}

impl Rect {
    pub(crate) fn center(&self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }
    pub(crate) fn json(&self) -> Value {
        json!({"x": self.x, "y": self.y, "w": self.w, "h": self.h})
    }
}

/// The border box of `DOM.getBoxModel`'s answer.
pub(crate) fn rect_of_box(model: &Value) -> Option<Rect> {
    let quad: Vec<f64> = model["model"]["border"]
        .as_array()?
        .iter()
        .filter_map(Value::as_f64)
        .collect();
    if quad.len() != 8 {
        return None;
    }
    let xs = [quad[0], quad[2], quad[4], quad[6]];
    let ys = [quad[1], quad[3], quad[5], quad[7]];
    let min = |v: [f64; 4]| v.iter().copied().fold(f64::INFINITY, f64::min);
    let max = |v: [f64; 4]| v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    Some(Rect {
        x: min(xs),
        y: min(ys),
        w: max(xs) - min(xs),
        h: max(ys) - min(ys),
    })
}

/// One key as `Input.dispatchKeyEvent` takes it: `key`, `code`, the Windows virtual key code, and
/// the modifier bits (1 Alt, 2 Ctrl, 4 Meta, 8 Shift).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Key {
    pub(crate) key: String,
    pub(crate) code: String,
    pub(crate) vk: i64,
    pub(crate) modifiers: i64,
    pub(crate) text: Option<String>,
    /// The editing commands the key runs. On macOS a synthesized key event isn't interpreted by
    /// the text system, so a key that edits or moves the caret (Backspace, an arrow, select all)
    /// does nothing in a field unless its command comes with it.
    pub(crate) commands: Vec<&'static str>,
}

/// The editing command of a key that edits or moves the caret, with Shift extending the
/// selection; none for keys that type or act (Enter, Tab, Escape, letters).
fn commands_of(key: &str, modifiers: i64) -> Vec<&'static str> {
    let shift = modifiers & 8 != 0;
    let command = match (key, modifiers & !8) {
        ("Backspace", 0) => "deleteBackward",
        ("Delete", 0) => "deleteForward",
        ("ArrowUp", 0) => {
            if shift {
                "moveUpAndModifySelection"
            } else {
                "moveUp"
            }
        }
        ("ArrowDown", 0) => {
            if shift {
                "moveDownAndModifySelection"
            } else {
                "moveDown"
            }
        }
        ("ArrowLeft", 0) => {
            if shift {
                "moveLeftAndModifySelection"
            } else {
                "moveLeft"
            }
        }
        ("ArrowRight", 0) => {
            if shift {
                "moveRightAndModifySelection"
            } else {
                "moveRight"
            }
        }
        ("Home", 0) => "scrollToBeginningOfDocument",
        ("End", 0) => "scrollToEndOfDocument",
        ("PageUp", 0) => "scrollPageUp",
        ("PageDown", 0) => "scrollPageDown",
        ("a", 4) if !shift => "selectAll",
        _ => return Vec::new(),
    };
    vec![command]
}

/// `press`'s key (like `Enter`, `ArrowDown`, `Shift+Tab`, `a`), or why it isn't one.
pub(crate) fn key_of(spec: &str) -> Result<Key, String> {
    let mut modifiers = 0;
    let parts: Vec<&str> = spec.split('+').map(str::trim).collect();
    let (last, mods) = parts.split_last().ok_or("press needs a key")?;
    for m in mods {
        modifiers |= match &*m.to_ascii_lowercase() {
            "alt" | "option" => 1,
            "ctrl" | "control" => 2,
            "meta" | "cmd" | "command" => 4,
            "shift" => 8,
            other => return Err(format!("press: unknown modifier {other}")),
        };
    }
    let named = |key: &str, code: &str, vk: i64, text: Option<&str>| Key {
        key: key.into(),
        code: code.into(),
        vk,
        modifiers,
        text: text.map(str::to_string),
        commands: commands_of(key, modifiers),
    };
    Ok(match *last {
        "Enter" => named("Enter", "Enter", 13, Some("\r")),
        "Tab" => named("Tab", "Tab", 9, None),
        "Escape" | "Esc" => named("Escape", "Escape", 27, None),
        "Backspace" => named("Backspace", "Backspace", 8, None),
        "Delete" => named("Delete", "Delete", 46, None),
        "Space" | " " => named(" ", "Space", 32, Some(" ")),
        "ArrowUp" => named("ArrowUp", "ArrowUp", 38, None),
        "ArrowDown" => named("ArrowDown", "ArrowDown", 40, None),
        "ArrowLeft" => named("ArrowLeft", "ArrowLeft", 37, None),
        "ArrowRight" => named("ArrowRight", "ArrowRight", 39, None),
        "Home" => named("Home", "Home", 36, None),
        "End" => named("End", "End", 35, None),
        "PageUp" => named("PageUp", "PageUp", 33, None),
        "PageDown" => named("PageDown", "PageDown", 34, None),
        one if one.chars().count() == 1 => {
            let c = one.chars().next().unwrap_or(' ');
            let upper = c.to_ascii_uppercase();
            let code = if c.is_ascii_alphabetic() {
                format!("Key{upper}")
            } else if c.is_ascii_digit() {
                format!("Digit{c}")
            } else {
                String::new()
            };
            let vk = if c.is_ascii_alphanumeric() {
                upper as i64
            } else {
                0
            };
            // With Ctrl or Meta held it is a shortcut, which types nothing.
            let text = (modifiers & 6 == 0).then(|| one.to_string());
            Key {
                key: one.into(),
                code,
                vk,
                modifiers,
                text,
                commands: commands_of(one, modifiers),
            }
        }
        other => return Err(format!("press: {other} is not a key this browser takes")),
    })
}

/// `navigate`'s URL, or why the agent may not open it. Only web pages: never the engine's own
/// pages, files or this Mac's servers.
pub(crate) fn navigable(url: &str) -> Result<String, String> {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    let host_start = if lower.starts_with("https://") {
        8
    } else if lower.starts_with("http://") {
        7
    } else {
        return Err("navigate: only http and https pages".into());
    };
    let host = lower[host_start..]
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .rsplit('@')
        .next()
        .unwrap_or_default();
    let host = host
        .strip_prefix('[')
        .map_or(host, |h| h.split(']').next().unwrap_or(h));
    let host = host.split(':').next().unwrap_or_default();
    if str::is_empty(host) {
        return Err("navigate: the URL names no site".into());
    }
    let local = host == "localhost"
        || host.ends_with(".localhost")
        || host == "0.0.0.0"
        || host == "::1"
        || host.starts_with("127.");
    if local {
        return Err("navigate: this Mac's own servers are not for agents".into());
    }
    Ok(url.to_string())
}

// ---------------------------------------------------------------------------------------------
// Read and act
// ---------------------------------------------------------------------------------------------

/// `tile_read` on a Browser tab: its elements, URL and title.
pub(crate) async fn read(
    cdp: &dyn Cdp,
    drives: &BrowserDrives,
    tile: &str,
) -> Result<Value, String> {
    let ax = cdp.call("Accessibility.getFullAXTree", json!({})).await?;
    let snap = snapshot(&ax);
    drives.remember(tile, &snap);
    let (url, title) = location(cdp).await;
    let mut out = json!({
        "tile": tile,
        "browser": true,
        "url": url,
        "title": title,
        "untrusted": true,
        "elements": snap.elements,
    });
    if snap.truncated {
        out["elementsTruncated"] = json!(true);
    }
    Ok(out)
}

async fn location(cdp: &dyn Cdp) -> (Value, Value) {
    if let Some((url, title)) = cdp.page() {
        return (json!(url), json!(cap(&title)));
    }
    match cdp.call("Page.getNavigationHistory", json!({})).await {
        Ok(history) => {
            let i = history["currentIndex"].as_u64().unwrap_or(0) as usize;
            let entry = &history["entries"][i];
            (
                entry["url"].clone(),
                json!(cap(entry["title"].as_str().unwrap_or_default())),
            )
        }
        Err(_) => (Value::Null, Value::Null),
    }
}

/// Where the agent is, for its pointer: called with the target's box before the op touches it.
pub(crate) type OnStep<'a> = &'a (dyn Fn(Rect) + Send + Sync);

/// A ref whose element has no box on the page now.
fn no_box() -> Value {
    json!({
        "status": "stale",
        "reason": "no-box",
        "message": "that element isn't on the page now (hidden, closed or replaced): read the tab again",
    })
}

fn yielded(typed: Option<&str>) -> Value {
    let mut v = json!({
        "status": "yielded",
        "reason": "person-input",
        "message": "the person took the tab back; nothing more was done. Read it again before you go on",
    });
    if let Some(typed) = typed {
        v["typed"] = json!(typed);
    }
    v
}

async fn mouse(cdp: &dyn Cdp, kind: &str, x: f64, y: f64, extra: Value) -> Result<(), String> {
    let mut params = json!({"type": kind, "x": x, "y": y});
    if let (Some(p), Some(e)) = (params.as_object_mut(), extra.as_object()) {
        p.extend(e.clone());
    }
    cdp.call("Input.dispatchMouseEvent", params)
        .await
        .map(|_| ())
}

async fn key_event(cdp: &dyn Cdp, key: &Key) -> Result<(), String> {
    let mut down = json!({
        "type": if key.text.is_some() { "keyDown" } else { "rawKeyDown" },
        "key": key.key,
        "code": key.code,
        "windowsVirtualKeyCode": key.vk,
        "modifiers": key.modifiers,
    });
    if let Some(text) = &key.text {
        down["text"] = json!(text);
        down["unmodifiedText"] = json!(text);
    }
    if !<[_]>::is_empty(&key.commands) {
        down["commands"] = json!(key.commands);
    }
    cdp.call("Input.dispatchKeyEvent", down).await?;
    cdp.call(
        "Input.dispatchKeyEvent",
        json!({"type": "keyUp", "key": key.key, "code": key.code,
               "windowsVirtualKeyCode": key.vk, "modifiers": key.modifiers}),
    )
    .await
    .map(|_| ())
}

/// The target's box, brought into view first.
async fn target_rect(cdp: &dyn Cdp, node: i64) -> Result<Rect, String> {
    let _ = cdp
        .call("DOM.scrollIntoViewIfNeeded", json!({"backendNodeId": node}))
        .await;
    let model = cdp
        .call("DOM.getBoxModel", json!({"backendNodeId": node}))
        .await?;
    rect_of_box(&model).ok_or_else(|| "the target has no box on the page".into())
}

/// `tile_act` on a Browser tab. `op` is `crate::apps::drive::generic_op`'s (or `navigate`'s
/// `{kind, action, url}`). Answers as the tile driver does: `ok` with the target and the elements
/// after the act, `stale` for a ref the last read doesn't know, `yielded` when the person took the
/// tab back.
pub(crate) async fn act(
    cdp: &dyn Cdp,
    drives: &BrowserDrives,
    tile: &str,
    op: &Map<String, Value>,
    pace: Duration,
    arrive_cap: Duration,
    on_step: OnStep<'_>,
) -> Result<Value, String> {
    let action = op.get("action").and_then(Value::as_str).unwrap_or_default();
    let stop = drives.start_op(tile);
    // The tab's page count before anything is sent, so a page the act starts is seen.
    let since = cdp.navigations();
    let text = |k: &str| op.get(k).and_then(Value::as_str);
    if is_browser_action(action) {
        match action {
            "navigate" => {
                let url = navigable(text("url").unwrap_or_default())?;
                crate::browser::sent_somewhere(tile);
                cdp.call("Page.navigate", json!({"url": url})).await?;
            }
            way => step_history(cdp, if way == "back" { -1 } else { 1 }).await?,
        }
        settle(cdp, since, WILL_START_WAIT).await;
        let read = read(cdp, drives, tile).await?;
        return Ok(json!({
            "status": "ok",
            "url": read["url"],
            "title": read["title"],
            "elements": read["elements"],
        }));
    }
    let target = match text("ref") {
        Some(r) => match drives.node_of(tile, r) {
            Some(node) => Some((r.to_string(), node)),
            None => return Ok(json!({"status": "stale", "message": "stale: re-read"})),
        },
        None => None,
    };
    let rect = match &target {
        Some((_, node)) => match target_rect(cdp, *node).await {
            Ok(rect) => Some(rect),
            // Hidden, closed or replaced since the read: the agent reads again, as for a stale ref.
            Err(_) => return Ok(no_box()),
        },
        None => None,
    };
    if let Some(rect) = rect {
        // The cursor goes to the target first; the act waits for it to arrive.
        let since = drives.arrivals_now(tile);
        on_step(rect);
        drives.wait_arrival(tile, since, arrive_cap).await;
    }
    if stop.load(Ordering::SeqCst) {
        return Ok(yielded(None));
    }
    let mut typed = None;
    match action {
        "click" | "hover" => {
            let (x, y) = rect.map(|r| r.center()).ok_or("needs a ref")?;
            mouse(cdp, "mouseMoved", x, y, json!({})).await?;
            if action == "click" {
                let press = json!({"button": "left", "clickCount": 1});
                mouse(cdp, "mousePressed", x, y, press.clone()).await?;
                mouse(cdp, "mouseReleased", x, y, press).await?;
            }
        }
        "show" => {}
        "type" => {
            let (_, node) = target.as_ref().ok_or("type needs a ref")?;
            cdp.call("DOM.focus", json!({"backendNodeId": node}))
                .await?;
            if op.get("append") != Some(&json!(true)) {
                // Clear what the field holds, input or contenteditable: select all, then delete,
                // each with its editing command.
                key_event(cdp, &key_of("Meta+a")?).await?;
                key_event(cdp, &key_of("Backspace")?).await?;
            }
            let value = text("text").unwrap_or_default();
            let instant = text("pace") == Some("instant");
            let mut done = String::new();
            for c in value.chars() {
                if stop.load(Ordering::SeqCst) {
                    return Ok(yielded(Some(&done)));
                }
                let one = c.to_string();
                cdp.call(
                    "Input.dispatchKeyEvent",
                    json!({"type": "keyDown", "key": one, "text": one, "unmodifiedText": one}),
                )
                .await?;
                cdp.call(
                    "Input.dispatchKeyEvent",
                    json!({"type": "keyUp", "key": one}),
                )
                .await?;
                done.push(c);
                if !instant && !pace.is_zero() {
                    tokio::time::sleep(pace).await;
                }
            }
            if op.get("submit") == Some(&json!(true)) {
                if stop.load(Ordering::SeqCst) {
                    return Ok(yielded(Some(&done)));
                }
                key_event(cdp, &key_of("Enter")?).await?;
            }
            typed = Some(done);
        }
        "press" => {
            if let Some((_, node)) = &target {
                cdp.call("DOM.focus", json!({"backendNodeId": node}))
                    .await?;
            }
            key_event(cdp, &key_of(text("key").unwrap_or_default())?).await?;
        }
        "scroll" => {
            if target.is_none() {
                let metrics = cdp.call("Page.getLayoutMetrics", json!({})).await?;
                let view = &metrics["cssVisualViewport"];
                let w = view["clientWidth"].as_f64().unwrap_or(800.0);
                let h = view["clientHeight"].as_f64().unwrap_or(600.0);
                let down = text("direction") != Some("up");
                mouse(
                    cdp,
                    "mouseWheel",
                    w / 2.0,
                    h / 2.0,
                    json!({"deltaX": 0, "deltaY": if down { h * 0.8 } else { -h * 0.8 }}),
                )
                .await?;
            }
        }
        "select" => {
            return Err("select: use click on the option in a Browser tab".into());
        }
        other => return Err(format!("{other} is not an action a Browser tab takes")),
    }
    // A link, a button or Enter may have started a new page: read that one, not the old.
    let loaded = may_load(action, op) && settle(cdp, since, MAY_START_WAIT).await;
    let before = drives.seen(tile);
    let mut answer = json!({"status": "ok"});
    if let Some((r, _)) = &target {
        answer["target"] = json!({"ref": r, "rect": rect.map(|r| r.json())});
    }
    if let Some(typed) = typed {
        answer["typed"] = json!(typed);
    }
    if let Ok(after) = read(cdp, drives, tile).await {
        // A new page is answered whole, as is a tab with no earlier read to compare with; an act
        // on the same page answers what it changed.
        let same_page = !loaded && !std::collections::HashMap::is_empty(&before);
        match same_page
            .then(|| changes(&before, &drives.seen(tile)))
            .flatten()
        {
            Some(changed) => {
                answer["changes"] = changed;
                answer["elementsOmitted"] = json!(true);
                answer["message"] = json!(
                    "the same page: changes lists what this act changed; tile_read reads it whole"
                );
            }
            None => answer["elements"] = after["elements"].clone(),
        }
        if let (Some((r, _)), Some(t)) = (&target, answer.get_mut("target")) {
            if let Some(found) = find_ref(&after["elements"], r) {
                t["role"] = found["role"].clone();
                t["name"] = found["name"].clone();
            }
        }
    }
    Ok(answer)
}

/// How long an op past its time is given to reach its next step.
const FINISH_STEP: Duration = Duration::from_secs(1);

/// Runs `op` on `tile` until `deadline`. At the deadline the op is told to stop, as a take-over
/// tells it, and given a moment to reach its next step: a key or button that went down comes up,
/// never left held in the page by an op cut between the two. `None` when it did not answer in time.
pub(crate) async fn until<T>(
    drives: &BrowserDrives,
    tile: &str,
    deadline: tokio::time::Instant,
    op: impl std::future::Future<Output = T>,
) -> Option<T> {
    tokio::pin!(op);
    if let Ok(answer) = tokio::time::timeout_at(deadline, &mut op).await {
        return Some(answer);
    }
    drives.take_over(tile);
    let _ = tokio::time::timeout(FINISH_STEP, &mut op).await;
    None
}

/// Goes `by` entries back (-1) or forward (1) in the tab's history, or says there is none.
async fn step_history(cdp: &dyn Cdp, by: i64) -> Result<(), String> {
    let history = cdp.call("Page.getNavigationHistory", json!({})).await?;
    let at = history["currentIndex"].as_i64().unwrap_or(0) + by;
    let entry = Result::ok(usize::try_from(at))
        .and_then(|i| history["entries"].get(i))
        .and_then(|e| e["id"].as_i64())
        .ok_or(if by < 0 {
            "back: this tab has no earlier page"
        } else {
            "forward: this tab has no later page"
        })?;
    cdp.call("Page.navigateToHistoryEntry", json!({"entryId": entry}))
        .await
        .map(|_| ())
}

/// Most changed elements an act's answer lists before it answers with the whole page instead.
const MAX_CHANGES: usize = 60;

/// Each element of a snapshot, without its children, by its backend DOM node id.
fn seen_of(elements: &[Value], refs: &HashMap<String, i64>) -> HashMap<i64, Value> {
    let mut seen = HashMap::new();
    fn walk(elements: &[Value], refs: &HashMap<String, i64>, seen: &mut HashMap<i64, Value>) {
        for e in elements {
            let node = match &e["ref"] {
                Value::String(r) => refs.get(r),
                _ => None,
            };
            if let (Some(node), Some(map)) = (node, e.as_object()) {
                let mut flat = map.clone();
                flat.remove("children");
                seen.insert(*node, Value::Object(flat));
            }
            if let Some(children) = e["children"].as_array() {
                walk(children, refs, seen);
            }
        }
    }
    walk(elements, refs, &mut seen);
    seen
}

/// What changed between two reads of the same page, by DOM node: elements that appeared or
/// changed (with their new refs), and those that went (by role and name, their refs being
/// gone). `None` when it is more than [`MAX_CHANGES`], so the answer is the whole page.
fn changes(before: &HashMap<i64, Value>, after: &HashMap<i64, Value>) -> Option<Value> {
    let same = |a: &Value, b: &Value| {
        let strip = |v: &Value| {
            let mut v = v.clone();
            if let Some(m) = v.as_object_mut() {
                m.remove("ref");
            }
            v
        };
        strip(a) == strip(b)
    };
    let mut added = Vec::new();
    let mut changed = Vec::new();
    for (node, now) in after {
        match before.get(node) {
            None => added.push(now.clone()),
            Some(was) if !same(was, now) => changed.push(now.clone()),
            Some(_) => {}
        }
    }
    let removed: Vec<Value> = before
        .iter()
        .filter(|(node, _)| !after.contains_key(node))
        .map(|(_, was)| json!({"role": was["role"], "name": was["name"]}))
        .collect();
    if added.len() + changed.len() + removed.len() > MAX_CHANGES {
        return None;
    }
    let by_ref = |v: &mut Vec<Value>| {
        v.sort_by_key(|e| match &e["ref"] {
            Value::String(r) => Result::ok(str::parse::<u32>(&r[1..])).unwrap_or(u32::MAX),
            _ => u32::MAX,
        })
    };
    by_ref(&mut added);
    by_ref(&mut changed);
    Some(json!({"added": added, "changed": changed, "removed": removed}))
}

fn find_ref<'a>(elements: &'a Value, r: &str) -> Option<&'a Value> {
    for e in elements.as_array()? {
        if e["ref"] == r {
            return Some(e);
        }
        if let Some(found) = find_ref(&e["children"], r) {
            return Some(found);
        }
    }
    None
}

/// A Browser-only action's op: `navigate` `{url}`, or `back` and `forward` with no args; or why
/// its args don't fit.
pub(crate) fn browser_action_op(action: &str, args: &Value) -> Result<Map<String, Value>, String> {
    let mut op = Map::new();
    op.insert("kind".into(), json!("act"));
    op.insert("action".into(), json!(action));
    let given = args
        .as_object()
        .map(|a| a.keys().cloned().collect::<Vec<_>>())
        .unwrap_or_default();
    if action != "navigate" {
        return match given.first() {
            Some(extra) => Err(format!("{action} takes no arguments, not {extra}")),
            None => Ok(op),
        };
    }
    if let Some(extra) = Iterator::find(&mut given.iter(), |k| *k != "url") {
        return Err(format!("navigate takes no argument {extra}; it takes url"));
    }
    let url = navigable(args["url"].as_str().unwrap_or_default())?;
    op.insert("url".into(), json!(url));
    Ok(op)
}

/// The DevTools protocol of the Browser tab `key`, through the engine's `BrowserRegistry`.
pub(crate) fn engine_cdp(app: &tauri::AppHandle, key: &str) -> Option<Box<dyn Cdp>> {
    use tauri::Manager;
    app.try_state::<crate::browser::BrowserRegistry>()?;
    Some(Box::new(RegistryCdp {
        app: app.clone(),
        key: key.to_string(),
    }))
}

struct RegistryCdp {
    app: tauri::AppHandle,
    key: String,
}

#[async_trait::async_trait]
impl Cdp for RegistryCdp {
    async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        use tauri::Manager;
        let registry = self
            .app
            .try_state::<crate::browser::BrowserRegistry>()
            .ok_or("the browser engine is not running")?;
        registry
            .cdp(&self.key, method, params)
            .await
            .map_err(|e| next_step(&e))
    }

    fn page(&self) -> Option<(String, String)> {
        use tauri::Manager;
        let registry = self.app.try_state::<crate::browser::BrowserRegistry>()?;
        registry.page(&self.key).map(|p| (p.url, p.title))
    }

    fn navigations(&self) -> Option<u64> {
        use tauri::Manager;
        self.app
            .try_state::<crate::browser::BrowserRegistry>()?
            .navigations(&self.key)
    }

    async fn wait_navigation(&self, since: u64, within: Duration) -> bool {
        use tauri::Manager;
        match self.app.try_state::<crate::browser::BrowserRegistry>() {
            Some(registry) => registry.wait_navigation(&self.key, since, within).await,
            None => false,
        }
    }

    async fn wait_loaded(&self, within: Duration) {
        use tauri::Manager;
        if let Some(registry) = self.app.try_state::<crate::browser::BrowserRegistry>() {
            registry.wait_loaded(&self.key, within).await;
        }
    }
}

/// What an agent can do about an engine error: reopen a closed tab, or read again.
fn next_step(error: &crate::browser::BrowserError) -> String {
    use crate::browser::BrowserError;
    match error {
        BrowserError::NoSuchTile => {
            "this Browser tab is closed: open it again with tile_open, then read it".into()
        }
        BrowserError::NotLoaded => {
            "the Browser tab's page hasn't loaded yet: read the tab again in a moment".into()
        }
        BrowserError::Timeout => "the page didn't answer in time: read the tab again".into(),
        BrowserError::Cdp(_) => error.to_string(),
    }
}

/// Makes the person's own click, key or scroll in the tab `key` take it back from an agent: once
/// per tab, the first time an agent reads or drives it.
pub(crate) fn listen_for_person(app: &tauri::AppHandle, drives: &Arc<BrowserDrives>, key: &str) {
    use tauri::Manager;
    if !drives.with(key, |t| !std::mem::replace(&mut t.listening, true)) {
        return;
    }
    if let Some(registry) = app.try_state::<crate::browser::BrowserRegistry>() {
        let drives = drives.clone();
        registry.on_person_input(key, move |tile| drives.take_over(tile));
    }
}
