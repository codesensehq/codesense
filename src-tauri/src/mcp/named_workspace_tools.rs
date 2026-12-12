// SPDX-License-Identifier: MIT
//! Agents drive named workspaces (`ws:<slug>`): `workspace_list`, `workspace_close`,
//! `workspace_delete` and `open_workspace {target:"workspace"}`.
//!
//! The frontend's named-workspace store owns the records (every workspace persists through its
//! own Tauri commands), so these tools never touch `named-workspaces.json` behind it. Each
//! call asks the store through a correlated request: Rust emits
//! [`NAMED_WORKSPACE_REQUEST_EVENT`] with a request id and waits; the viewer answers through
//! [`resolve_named_workspace_request`]. Same insert/take oneshot shape as
//! [`crate::mcp::state::CanvasRenderRegistry`].
//!
//! The delete rule is decided here, not in the viewer: an agent deletes only a workspace it
//! created, and refuses until the user has confirmed when anything runs in it. A close never
//! asks: it keeps the workspace.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

/// The viewer hears one named-workspace request: `{requestId, op, args}`.
pub const NAMED_WORKSPACE_REQUEST_EVENT: &str = "named-workspaces:request";

/// How long a tool waits for the viewer to answer or hold its request. The viewer answers at
/// once, or holds a request whose op asks the person first, so this only bounds a missing window.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// How long a held request waits for the person: long past any answer they give, so a window
/// that went away after it held a request never leaves its tool waiting for good. Under the MCP
/// call's own 15-minute backstop (`mcp::dispatch`), so the agent hears this limit, not that one.
const HELD_LIMIT: Duration = Duration::from_secs(10 * 60);

/// The ops a viewer may hold: the ones that ask the person first (a close a shell confirms) or
/// work past the wait limit (an export that renders). A hold of any other request is no change,
/// so every other op keeps the 20 s bound on a missing window.
const HOLDABLE_OPS: &[&str] = &["tile.close", "file.export"];

/// The viewer's answer to one request: its JSON reply or why it could not.
pub type NamedWorkspaceReply = Result<serde_json::Value, String>;

/// One request waiting on the viewer: where its reply goes, and the signal that the viewer holds
/// it while the person answers.
struct Pending {
    reply: oneshot::Sender<NamedWorkspaceReply>,
    hold: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct NamedWorkspaceRegistry {
    inner: Mutex<HashMap<String, Pending>>,
    seq: AtomicU64,
}

impl NamedWorkspaceRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// A new request for `op`; only a holdable op's request can be held.
    pub fn register(&self, op: &str) -> Registered {
        let id = format!("named-ws-{}", self.seq.fetch_add(1, Ordering::Relaxed));
        let (reply, rx) = oneshot::channel();
        let (hold, held) = oneshot::channel();
        let pending = Pending {
            reply,
            hold: HOLDABLE_OPS.contains(&op).then_some(hold),
        };
        self.lock().insert(id.clone(), pending);
        Registered {
            id,
            reply: rx,
            held,
        }
    }

    /// Forgets `request_id` when the returned guard drops: a request its tool stopped waiting
    /// on (a timeout, a failed emit) leaves nothing behind.
    fn forget_on_drop<'a>(&'a self, request_id: &'a str) -> Forget<'a> {
        Forget {
            registry: self,
            request_id,
        }
    }

    /// Consume-once: a late or duplicate reply finds nothing.
    pub fn take(&self, request_id: &str) -> Option<oneshot::Sender<NamedWorkspaceReply>> {
        self.lock().remove(request_id).map(|pending| pending.reply)
    }

    /// The viewer holds `request_id` while the person answers: its tool waits for that, up to
    /// [`HELD_LIMIT`]. Once only; an unknown, answered or unholdable request is no change.
    pub fn hold(&self, request_id: &str) {
        let hold = self
            .lock()
            .get_mut(request_id)
            .and_then(|pending| pending.hold.take());
        if let Some(hold) = hold {
            let _ = hold.send(());
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Pending>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// One registered request: its id, its reply, and the signal that the viewer holds it.
pub struct Registered {
    pub id: String,
    pub reply: oneshot::Receiver<NamedWorkspaceReply>,
    pub held: oneshot::Receiver<()>,
}

struct Forget<'a> {
    registry: &'a NamedWorkspaceRegistry,
    request_id: &'a str,
}

impl Drop for Forget<'_> {
    fn drop(&mut self) {
        self.registry.take(self.request_id);
    }
}

/// The viewer holds a request while it works on it; a holdable op's tool (a close that asks, an
/// export) then waits for the person's answer.
#[tauri::command]
pub fn hold_named_workspace_request(
    registry: tauri::State<'_, NamedWorkspaceRegistry>,
    request_id: String,
) {
    registry.hold(&request_id);
}

/// The viewer answers a named-workspace request: `result` on success, else `error`.
#[tauri::command]
pub fn resolve_named_workspace_request(
    registry: tauri::State<'_, NamedWorkspaceRegistry>,
    request_id: String,
    result: Option<serde_json::Value>,
    error: Option<String>,
) -> Result<(), String> {
    if let Some(tx) = registry.take(&request_id) {
        let _ = tx.send(match (result, error) {
            (_, Some(error)) => Err(error),
            (Some(result), None) => Ok(result),
            (None, None) => Ok(serde_json::Value::Null),
        });
    }
    Ok(())
}

/// Ask the viewer's named-workspace store to run `op` with `args` and return its reply.
pub(crate) async fn request<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    op: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    use tauri::{Emitter, Manager};
    let registry = app
        .try_state::<NamedWorkspaceRegistry>()
        .ok_or("named workspace bridge not registered")?;
    let Registered { id, reply, held } = registry.register(op);
    let _forget = registry.forget_on_drop(&id);
    let payload = serde_json::json!({ "requestId": id, "op": op, "args": args });
    app.emit(NAMED_WORKSPACE_REQUEST_EVENT, payload)
        .map_err(|error| error.to_string())?;
    match await_reply(reply, held, REQUEST_TIMEOUT, HELD_LIMIT).await {
        Some(Ok(reply)) => reply,
        Some(Err(_)) => Err("the workspace store closed before it answered".into()),
        None => Err("the CodeSense window did not answer; open the app and try again".into()),
    }
}

/// The viewer's reply to a request: within `limit`, or within `held_limit` once the viewer holds
/// it. `None` when the viewer neither answered nor held it in time, or a held one ran out.
async fn await_reply(
    mut rx: oneshot::Receiver<NamedWorkspaceReply>,
    held: oneshot::Receiver<()>,
    limit: Duration,
    held_limit: Duration,
) -> Option<Result<NamedWorkspaceReply, oneshot::error::RecvError>> {
    enum First {
        Replied(Result<NamedWorkspaceReply, oneshot::error::RecvError>),
        Held,
    }
    let first = tokio::time::timeout(limit, async {
        tokio::select! {
            reply = &mut rx => First::Replied(reply),
            Ok(()) = held => First::Held,
        }
    })
    .await
    .ok()?;
    match first {
        First::Replied(reply) => Some(reply),
        First::Held => tokio::time::timeout(held_limit, rx).await.ok(),
    }
}

#[derive(Debug, Default, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceListParams {
    /// Only open (`true`) or only closed (`false`) workspaces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open: Option<bool>,
    /// Only the direct children of this workspace (an id or name); `""` for the top level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// Only workspaces whose name holds this, ignoring case.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    /// The most workspaces one reply holds; the reply's `nextCursor` gets the next page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    /// A reply's `nextCursor`: the workspaces after it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCloseParams {
    /// The workspace's name, as workspace_list shows it (or its `ws:<slug>` id).
    pub name: String,
    /// Close although an agent in it is working now, stopping it. Only after the user has said
    /// yes to this close; without it a workspace with a working agent is refused.
    #[serde(default)]
    pub confirm: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDeleteParams {
    /// The workspace's name, as workspace_list shows it (or its `ws:<slug>` id).
    pub name: String,
    /// Delete although something is running in it. Only after the user has said yes to this
    /// delete; without it a workspace with a terminal, agent or other tile running is refused.
    #[serde(default)]
    pub confirm: Option<bool>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMoveParams {
    /// The workspace to move: an id from `workspace_list` (`ws:<slug>`), a story workspace's
    /// id or story id, or a named workspace's name.
    #[serde(alias = "workspace_id")]
    pub workspace_id: String,
    /// The workspace to put it under, named the same way; `null` or omitted puts it at the top
    /// level of the Workspaces list.
    #[serde(default, alias = "parent_id")]
    pub parent_id: Option<String>,
}

/// The `workspace.move` request: `workspace_id` under `parent_id`, or at the top level.
pub fn move_request(workspace_id: &str, parent_id: Option<&str>) -> serde_json::Value {
    serde_json::json!({
        "workspaceId": workspace_id.trim(),
        "parentId": parent_id.map(str::trim).filter(|p| !p.is_empty()),
    })
}

/// The parts of a store row the delete rule reads.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteTarget {
    pub id: String,
    /// The session (handle or session id) that created it; absent when a person did.
    #[serde(default)]
    pub created_by_session: Option<String>,
    /// The tabs running in it now: terminals, agents and other tiles.
    #[serde(default)]
    pub running: u32,
}

/// What a `workspace_delete` call does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeleteDecision {
    /// Delete it, stopping the agents launched into it.
    Delete,
    /// Refuse: the caller did not create it.
    NotCreator,
    /// Refuse until the user has said yes: something runs in it.
    AskFirst,
}

/// An agent deletes only a workspace it created; with anything running in it, only once the
/// user has confirmed (`confirm`). `callers` are the caller's own names (its handle and session
/// id).
pub fn delete_decision(target: &DeleteTarget, callers: &[&str], confirm: bool) -> DeleteDecision {
    let created_by_caller = target
        .created_by_session
        .as_deref()
        .map(str::trim)
        .is_some_and(|creator| !creator.is_empty() && callers.contains(&creator));
    match (created_by_caller, target.running > 0 && !confirm) {
        (false, _) => DeleteDecision::NotCreator,
        (true, true) => DeleteDecision::AskFirst,
        (true, false) => DeleteDecision::Delete,
    }
}

/// Find `name` (a name, case-insensitively, or a `ws:<slug>` id) among the store's rows.
pub fn find_row<'a>(rows: &'a [serde_json::Value], name: &str) -> Option<&'a serde_json::Value> {
    let name = name.trim();
    rows.iter()
        .find(|row| row["id"].as_str() == Some(name))
        .or_else(|| {
            rows.iter().find(|row| {
                row["name"]
                    .as_str()
                    .is_some_and(|n| n.trim().eq_ignore_ascii_case(name))
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(creator: Option<&str>, running: u32) -> DeleteTarget {
        DeleteTarget {
            id: "ws:scratch".into(),
            created_by_session: creator.map(Into::into),
            running,
        }
    }

    #[test]
    fn the_creator_deletes_an_idle_workspace() {
        let t = target(Some("lead#dev"), 0);
        assert_eq!(
            delete_decision(&t, &["lead#dev", "s-1"], false),
            DeleteDecision::Delete
        );
        // A creator recorded by session id matches too.
        let t = target(Some("s-1"), 0);
        assert_eq!(
            delete_decision(&t, &["lead#dev", "s-1"], false),
            DeleteDecision::Delete
        );
    }

    #[test]
    fn nobody_but_the_creator_deletes_a_workspace() {
        assert_eq!(
            delete_decision(&target(Some("other"), 0), &["me"], false),
            DeleteDecision::NotCreator
        );
        // Confirming does not lend an agent a workspace it did not create.
        assert_eq!(
            delete_decision(&target(Some("other"), 2), &["me"], true),
            DeleteDecision::NotCreator
        );
        // A person-made workspace has no creator session: an agent never deletes it.
        assert_eq!(
            delete_decision(&target(None, 0), &["me"], false),
            DeleteDecision::NotCreator
        );
        assert_eq!(
            delete_decision(&target(Some(" "), 0), &[" "], false),
            DeleteDecision::NotCreator
        );
        // A caller with no names (no session) is nobody's creator.
        assert_eq!(
            delete_decision(&target(Some("me"), 0), &[], false),
            DeleteDecision::NotCreator
        );
    }

    #[test]
    fn something_running_makes_the_creator_ask_first_and_confirm_goes_through() {
        let t = target(Some("me"), 1);
        assert_eq!(
            delete_decision(&t, &["me"], false),
            DeleteDecision::AskFirst
        );
        assert_eq!(delete_decision(&t, &["me"], true), DeleteDecision::Delete);
        // Nothing running: confirm changes nothing.
        assert_eq!(
            delete_decision(&target(Some("me"), 0), &["me"], true),
            DeleteDecision::Delete
        );
    }

    #[test]
    fn a_delete_target_reads_the_stores_wire_row() {
        let row = serde_json::json!({
            "id": "ws:scratch", "name": "Scratch", "open": true, "running": 3,
            "createdBySession": "me", "agents": [],
        });
        let t: DeleteTarget = serde_json::from_value(row).unwrap();
        assert_eq!(t, target(Some("me"), 3));
        // A row from a person has neither field.
        let t: DeleteTarget = serde_json::from_value(serde_json::json!({"id": "ws:a"})).unwrap();
        assert_eq!((t.created_by_session, t.running), (None, 0));
    }

    #[test]
    fn rows_are_found_by_id_or_name() {
        let rows = vec![
            serde_json::json!({"id": "ws:research", "name": "Research"}),
            serde_json::json!({"id": "ws:scratch", "name": "Scratch"}),
        ];
        assert_eq!(find_row(&rows, "ws:scratch").unwrap()["name"], "Scratch");
        assert_eq!(find_row(&rows, " research ").unwrap()["id"], "ws:research");
        assert!(find_row(&rows, "nope").is_none());
    }

    #[test]
    fn close_params_take_a_name_and_an_optional_confirm() {
        let p: WorkspaceCloseParams =
            serde_json::from_value(serde_json::json!({"name": "Scratch"})).unwrap();
        assert_eq!(p.name, "Scratch");
        assert_eq!(p.confirm, None);
        let p: WorkspaceCloseParams =
            serde_json::from_value(serde_json::json!({"name": "Scratch", "confirm": true}))
                .unwrap();
        assert_eq!(p.confirm, Some(true));
    }

    #[test]
    fn delete_params_take_an_optional_confirm() {
        let p: WorkspaceDeleteParams =
            serde_json::from_value(serde_json::json!({"name": "Scratch", "confirm": true}))
                .unwrap();
        assert_eq!((p.name.as_str(), p.confirm), ("Scratch", Some(true)));
        let p: WorkspaceDeleteParams =
            serde_json::from_value(serde_json::json!({"name": "Scratch"})).unwrap();
        assert_eq!(p.confirm, None);
    }

    #[test]
    fn move_params_take_camel_and_snake_case_and_a_null_parent() {
        let p: WorkspaceMoveParams =
            serde_json::from_value(serde_json::json!({"workspaceId": "ws:a", "parentId": "ws:b"}))
                .unwrap();
        assert_eq!(
            (p.workspace_id.as_str(), p.parent_id.as_deref()),
            ("ws:a", Some("ws:b"))
        );
        let p: WorkspaceMoveParams =
            serde_json::from_value(serde_json::json!({"workspace_id": "ws:a", "parent_id": null}))
                .unwrap();
        assert_eq!(p.parent_id, None);
        let p: WorkspaceMoveParams =
            serde_json::from_value(serde_json::json!({"workspaceId": "ws:a"})).unwrap();
        assert_eq!(p.parent_id, None);
        assert!(serde_json::from_value::<WorkspaceMoveParams>(serde_json::json!({})).is_err());
    }

    #[test]
    fn the_move_request_sends_null_for_the_top_level() {
        assert_eq!(
            move_request(" ws:a ", Some("ws:b")),
            serde_json::json!({"workspaceId": "ws:a", "parentId": "ws:b"})
        );
        assert_eq!(
            move_request("ws:a", None)["parentId"],
            serde_json::Value::Null
        );
        assert_eq!(
            move_request("ws:a", Some("  "))["parentId"],
            serde_json::Value::Null
        );
    }

    #[test]
    fn a_reply_reaches_its_request_once() {
        let registry = NamedWorkspaceRegistry::new();
        let Registered { id, mut reply, .. } = registry.register("list");
        registry
            .take(&id)
            .unwrap()
            .send(Ok(serde_json::json!({"ok": true})))
            .unwrap();
        assert!(registry.take(&id).is_none());
        assert_eq!(reply.try_recv().unwrap().unwrap()["ok"], true);
    }

    const LIMIT: Duration = Duration::from_millis(100);

    #[tokio::test(start_paused = true)]
    async fn a_request_nobody_answers_or_holds_fails_at_the_limit() {
        let registry = NamedWorkspaceRegistry::new();
        let Registered { reply, held, .. } = registry.register("tile.close");
        assert!(await_reply(reply, held, LIMIT, LIMIT * 10).await.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_held_request_fails_once_it_waits_past_the_held_limit() {
        // The window held the request, then went away: the tool stops waiting at the held limit.
        let registry = NamedWorkspaceRegistry::new();
        let Registered { id, reply, held } = registry.register("tile.close");
        registry.hold(&id);
        assert!(await_reply(reply, held, LIMIT, LIMIT * 2).await.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_hold_of_an_op_that_never_asks_keeps_the_limit() {
        // Only a close or an export may wait past the limit: a held `list` still fails at it.
        let registry = NamedWorkspaceRegistry::new();
        let Registered { id, reply, held } = registry.register("list");
        registry.hold(&id);
        assert!(await_reply(reply, held, LIMIT, LIMIT * 10).await.is_none());
        assert!(
            registry.take(&id).is_some(),
            "the request itself is still there to answer"
        );
    }

    #[test]
    fn a_request_its_tool_stopped_waiting_on_leaves_nothing_behind() {
        let registry = NamedWorkspaceRegistry::new();
        let Registered { id, .. } = registry.register("list");
        drop(registry.forget_on_drop(&id));
        assert!(registry.take(&id).is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn a_held_request_waits_for_the_person_past_the_limit() {
        let registry = std::sync::Arc::new(NamedWorkspaceRegistry::new());
        let Registered { id, reply, held } = registry.register("tile.close");
        registry.hold(&id);
        registry.hold(&id);
        let answer = std::sync::Arc::clone(&registry);
        tokio::spawn(async move {
            // The person answers the close's question well after the window's limit.
            tokio::time::sleep(LIMIT * 3).await;
            let reply = answer.take(&id).unwrap();
            reply
                .send(Ok(serde_json::json!({"closed": "tab"})))
                .unwrap();
        });
        let reply = await_reply(reply, held, LIMIT, LIMIT * 10)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(reply["closed"], "tab");
    }

    #[tokio::test(start_paused = true)]
    async fn an_answer_within_the_limit_returns_at_once() {
        let registry = NamedWorkspaceRegistry::new();
        let Registered { id, reply, held } = registry.register("tile.close");
        registry
            .take(&id)
            .unwrap()
            .send(Err("unknown tab".into()))
            .unwrap();
        let started = tokio::time::Instant::now();
        let reply = await_reply(reply, held, REQUEST_TIMEOUT, HELD_LIMIT).await;
        assert_eq!(reply.unwrap().unwrap().unwrap_err(), "unknown tab");
        assert_eq!(started.elapsed(), Duration::ZERO);
    }
}
