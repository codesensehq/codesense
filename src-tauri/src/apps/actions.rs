// SPDX-License-Identifier: MIT
//! View actions: an agent asks an open app tile to change what it shows (`tile_act`), and the
//! tile's handler (`codesense.app.onAction`) does it. `design/SV-ARCH` AD-3, CONTROL.
//!
//! Before the tile sees anything, the action must be one the package's manifest declares for
//! that tile and its arguments must fit their declared types ([`check`]). The request then goes
//! to the main window, which hands it to the tile's frame and returns the handler's answer
//! through [`resolve_app_action`]. A view action never reaches the hub or the verb gate: it
//! changes the person's view, nothing upstream.
//!
//! Every admitted action emits a platform **action event** `(tile, target, what, why)`
//! (`design/SV-ARCH` AD-14) as `app:action-event`, once when it starts and once with its
//! outcome. `why` is the agent's own short line from the call, and `by` names the agent that
//! acted (its session and name), as on generic actions and verbs. Apps emit nothing
//! themselves; the Explainer's follow mode and agent presence render these events.
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::sync::oneshot;

use super::manifest::{field_type, FieldDecl, Manifest};

/// How long a tile's handler may take; the page runtime refuses with `timeout` at this point.
pub(crate) const HANDLER_TIMEOUT: Duration = Duration::from_secs(5);
/// The engine's own bound on a delivery, a little past the page's, for a tile that never
/// answers at all.
const DELIVERY_TIMEOUT: Duration = Duration::from_secs(6);

/// A frame's answer: the value it returned (`null` for a declared action), or its refusal.
type Reply = Result<Value, String>;

/// Pending deliveries by request id. Tauri-managed.
#[derive(Default)]
pub(crate) struct ActionRequests {
    pending: Mutex<HashMap<String, oneshot::Sender<Reply>>>,
    seq: AtomicU64,
}

impl ActionRequests {
    fn register(&self) -> (String, oneshot::Receiver<Reply>) {
        let id = format!("app-action-{}", self.seq.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.clone(), tx);
        (id, rx)
    }

    /// The sender for `id`, once: a late or repeated reply finds nothing.
    fn take(&self, id: &str) -> Option<oneshot::Sender<Reply>> {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id)
    }
}

/// The main window's answer for one delivery: `ok` with what the frame returned (a generic
/// action's outcome or a tile's elements; nothing for a declared action), or the tile's refusal.
#[tauri::command]
pub fn resolve_app_action(
    requests: tauri::State<'_, std::sync::Arc<ActionRequests>>,
    request_id: String,
    ok: bool,
    error: Option<String>,
    result: Option<Value>,
) {
    if let Some(tx) = requests.take(&request_id) {
        let reply = if ok {
            Ok(result.unwrap_or(Value::Null))
        } else {
            Err(error.unwrap_or_else(|| "the tile refused the action".into()))
        };
        let _ = tx.send(reply);
    }
}

/// Whether `value` fits an argument declared as `decl`. A missing argument always fits.
pub(crate) fn fits(decl: &FieldDecl, value: &Value) -> bool {
    let allowed = match decl {
        FieldDecl::Full { allowed_values, .. } => allowed_values.as_slice(),
        FieldDecl::Type(_) => &[],
    };
    match (field_type(FieldDecl::kind(decl)).unwrap_or("text"), value) {
        (_, Value::Null) => true,
        ("number", v) => v.is_number(),
        ("boolean", v) => v.is_boolean(),
        ("yes-no", Value::Bool(_)) => true,
        ("yes-no", Value::String(s)) => s == "yes" || s == "no",
        ("list", Value::Array(items)) => Iterator::all(&mut items.iter(), Value::is_string),
        ("choice", Value::String(s)) => {
            <[String]>::is_empty(allowed) || allowed.iter().any(|a| a == s)
        }
        ("text" | "date", Value::String(_)) => true,
        _ => false,
    }
}

/// The arguments to deliver, when `action` is declared for the tile at `file` (relative to the
/// package, like `tiles/inbox.html`) and `args` fit its schema; the refusal otherwise.
pub(crate) fn check(
    manifest: &Manifest,
    file: &str,
    action: &str,
    args: &Value,
) -> Result<Map<String, Value>, String> {
    let tile = Iterator::find(
        &mut manifest.tiles.iter().map(super::manifest::TileEntry::decl),
        |t| t.file == file,
    )
    .ok_or_else(|| format!("apps/{}/app.yaml declares no tile {file}", manifest.app))?;
    let declared = tile
        .actions
        .as_ref()
        .and_then(|actions| actions.get(action))
        .ok_or_else(|| {
            format!("{file} declares no action {action}; app_describe lists the tile's actions")
        })?;
    let args = match args {
        Value::Null => Map::new(),
        Value::Object(map) => map.clone(),
        _ => return Err(format!("{action}: args must be an object")),
    };
    for (name, value) in &args {
        let Some(decl) = declared.args.get(name) else {
            return Err(format!("{action} takes no argument {name}"));
        };
        if !fits(decl, value) {
            return Err(format!(
                "{action}: {name} must be {}",
                FieldDecl::kind(decl)
            ));
        }
    }
    Ok(args)
}

/// The longest `why` an event carries, in characters.
const WHY_MAX: usize = 280;

/// The agent's `why`, as one short line: whitespace runs folded, at most [`WHY_MAX`] characters.
pub(crate) fn why_line(why: Option<&str>) -> Option<String> {
    let line = why?.split_whitespace().collect::<Vec<_>>().join(" ");
    if str::is_empty(&line) {
        return None;
    }
    Some(match line.char_indices().nth(WHY_MAX) {
        Some((cut, _)) => format!("{}…", &line[..cut]),
        None => line,
    })
}

/// One action event: which tile, what it targets, what is done and why, and, once it ended,
/// the outcome. `phase` is `started` or `finished`.
#[allow(clippy::too_many_arguments)]
pub(crate) fn action_event(
    tile: &str,
    app: &str,
    file: &str,
    action: &str,
    args: &Map<String, Value>,
    why: Option<&str>,
    phase: &str,
    outcome: Option<&Result<(), String>>,
    at: u64,
) -> Value {
    let mut event = json!({
        "kind": "view-action",
        "phase": phase,
        "tile": tile,
        "app": app,
        "target": { "file": file, "args": args },
        "what": action,
        "why": why,
        "at": at,
    });
    if let Some(outcome) = outcome {
        event["ok"] = json!(outcome.is_ok());
        if let Err(reason) = outcome {
            event["reason"] = json!(reason);
        }
    }
    event
}

/// Emits an action event to the main window; a missing window loses only the event.
pub(crate) fn emit_action_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: Value) {
    if crate::windows::emit_to_owner(app, "app:action-event", event).is_err() {
        log::debug!(target: "apps", "action event not emitted: no main window");
    }
}

/// Hands `action` to the open tile `frame_id` through the main window and waits for its
/// handler. `Ok` when the handler finished; the tile's or the engine's reason otherwise.
pub(crate) async fn deliver<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    requests: &ActionRequests,
    frame_id: &str,
    action: &str,
    args: Map<String, Value>,
) -> Result<(), String> {
    let payload = json!({ "frameId": frame_id, "action": action, "args": args });
    request(app, requests, payload, DELIVERY_TIMEOUT)
        .await
        .map(|_| ())
}

/// Asks the frame named in `payload` (`frameId`) to drive or read itself (`kind` `drive`, with
/// its `op`), through the main window's tile driver bridge, and waits up to `timeout` for what
/// it returns.
pub(crate) async fn drive<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    requests: &ActionRequests,
    frame_id: &str,
    op: Map<String, Value>,
    timeout: Duration,
) -> Result<Value, String> {
    let payload = json!({ "frameId": frame_id, "kind": "drive", "op": op });
    request(app, requests, payload, timeout).await
}

/// Asks the main window to read or drive the host-rendered tile `key` (`kind` `host`, with its
/// `op`: `describe`, `snapshot` or `act`) and waits up to `timeout` for what it returns.
pub(crate) async fn host<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    requests: &ActionRequests,
    key: &str,
    op: Map<String, Value>,
    timeout: Duration,
) -> Result<Value, String> {
    let payload = json!({ "tile": key, "kind": "host", "op": op });
    request(app, requests, payload, timeout).await
}

/// One request to the main window, by a fresh request id; its reply or the engine's reason.
async fn request<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    requests: &ActionRequests,
    mut payload: Value,
    timeout: Duration,
) -> Result<Value, String> {
    let (request_id, reply) = requests.register();
    payload["requestId"] = json!(request_id);
    if crate::windows::emit_to_owner(app, "app:action-request", payload).is_err() {
        requests.take(&request_id);
        return Err("open the CodeSense main window, then retry".into());
    }
    let answer = tokio::time::timeout(timeout, reply).await;
    requests.take(&request_id);
    match answer {
        Ok(Ok(reply)) => reply,
        Ok(Err(_)) => Err("the tile closed before it answered".into()),
        Err(_) => Err("timeout".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_action_event_names_the_tile_target_what_and_why_and_its_outcome() {
        let args = json!({"query": "unread"}).as_object().unwrap().clone();
        let why = why_line(Some("  the person asked\nfor unread mail "));
        let started = action_event(
            "frame-1",
            "mail",
            "tiles/inbox.html",
            "mail.filter",
            &args,
            why.as_deref(),
            "started",
            None,
            7,
        );
        assert_eq!(
            started,
            json!({"kind": "view-action", "phase": "started", "tile": "frame-1", "app": "mail",
                   "target": {"file": "tiles/inbox.html", "args": {"query": "unread"}},
                   "what": "mail.filter", "why": "the person asked for unread mail", "at": 7})
        );
        let refused = action_event(
            "frame-1",
            "mail",
            "tiles/inbox.html",
            "mail.filter",
            &args,
            None,
            "finished",
            Some(&Err("timeout".into())),
            9,
        );
        assert_eq!(refused["ok"], false);
        assert_eq!(refused["reason"], "timeout");
        assert_eq!(refused["why"], Value::Null);
        let done = action_event(
            "frame-1",
            "mail",
            "tiles/inbox.html",
            "mail.filter",
            &args,
            None,
            "finished",
            Some(&Ok(())),
            9,
        );
        assert_eq!(done["ok"], true);
        assert!(done.get("reason").is_none());
    }

    #[test]
    fn why_is_one_short_line() {
        assert_eq!(why_line(None), None);
        assert_eq!(why_line(Some(" \n ")), None);
        let long = "x".repeat(400);
        let cut = why_line(Some(&long)).unwrap();
        assert_eq!(cut.chars().count(), WHY_MAX + 1);
        assert!(cut.ends_with('…'));
    }

    #[tokio::test]
    async fn a_reply_resolves_its_request_once_and_a_late_one_finds_nothing() {
        let requests = ActionRequests::default();
        let (id, rx) = requests.register();
        let tx = requests.take(&id).unwrap();
        tx.send(Err("nothing to open".into())).unwrap();
        assert_eq!(rx.await.unwrap(), Err("nothing to open".to_string()));
        assert!(requests.take(&id).is_none());
        let (other, _) = requests.register();
        assert_ne!(id, other);
    }

    #[tokio::test]
    async fn a_reply_carries_what_the_frame_returned() {
        let requests = ActionRequests::default();
        let (id, rx) = requests.register();
        requests
            .take(&id)
            .unwrap()
            .send(Ok(json!({"status": "ok", "elements": []})))
            .unwrap();
        assert_eq!(
            rx.await.unwrap(),
            Ok(json!({"status": "ok", "elements": []}))
        );
    }
}
