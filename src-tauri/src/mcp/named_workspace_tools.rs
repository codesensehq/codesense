// SPDX-License-Identifier: MIT
//! Agents drive named workspaces (`ws:<slug>`): `workspace_list`, `workspace_save`,
//! `workspace_close` and `open_workspace {target:"workspace"}`.
//!
//! The frontend's named-workspace store owns the records (saved ones persist through its
//! own Tauri commands), so these tools never touch `named-workspaces.json` behind it. Each
//! call asks the store through a correlated request: Rust emits
//! [`NAMED_WORKSPACE_REQUEST_EVENT`] with a request id and waits; the viewer answers through
//! [`resolve_named_workspace_request`]. Same insert/take oneshot shape as
//! [`crate::mcp::state::CanvasRenderRegistry`].
//!
//! The close rule is decided here, not in the viewer: an agent discards with no
//! prompt only a workspace it created; any other close of an unsaved workspace asks the
//! person.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

/// The viewer hears one named-workspace request: `{requestId, op, args}`.
pub const NAMED_WORKSPACE_REQUEST_EVENT: &str = "named-workspaces:request";

/// How long a tool waits for the viewer's answer. The viewer answers at once (an
/// interactive close answers `asked` before the person picks), so this only bounds a
/// missing window.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

/// The viewer's answer to one request: its JSON reply or why it could not.
pub type NamedWorkspaceReply = Result<serde_json::Value, String>;

#[derive(Default)]
pub struct NamedWorkspaceRegistry {
    inner: Mutex<HashMap<String, oneshot::Sender<NamedWorkspaceReply>>>,
    seq: AtomicU64,
}

impl NamedWorkspaceRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self) -> (String, oneshot::Receiver<NamedWorkspaceReply>) {
        let id = format!("named-ws-{}", self.seq.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = oneshot::channel();
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.clone(), tx);
        (id, rx)
    }

    /// Consume-once: a late or duplicate reply finds nothing.
    pub fn take(&self, request_id: &str) -> Option<oneshot::Sender<NamedWorkspaceReply>> {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(request_id)
    }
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
    let (request_id, rx) = registry.register();
    let payload = serde_json::json!({ "requestId": request_id, "op": op, "args": args });
    if let Err(error) = app.emit(NAMED_WORKSPACE_REQUEST_EVENT, payload) {
        registry.take(&request_id);
        return Err(error.to_string());
    }
    match tokio::time::timeout(REQUEST_TIMEOUT, rx).await {
        Ok(Ok(reply)) => reply,
        Ok(Err(_)) => Err("the workspace store closed before it answered".into()),
        Err(_) => {
            registry.take(&request_id);
            Err("the CodeSense window did not answer; open the app and try again".into())
        }
    }
}

#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceListParams {}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSaveParams {
    /// The workspace's name, as workspace_list shows it (or its `ws:<slug>` id).
    pub name: String,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceCloseParams {
    /// The workspace's name, as workspace_list shows it (or its `ws:<slug>` id).
    pub name: String,
    /// Throw the workspace away with no prompt. Only for a workspace you created.
    #[serde(default)]
    pub discard: Option<bool>,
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

/// The parts of a store row the close rule reads.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseTarget {
    pub id: String,
    #[serde(default)]
    pub saved: bool,
    /// The session (handle or session id) that created it; absent when a person did.
    #[serde(default)]
    pub created_by_session: Option<String>,
}

/// What a `workspace_close` call does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum CloseAction {
    /// Close and throw it away with no prompt, stopping the agents launched into it.
    Discard,
    /// Close a saved workspace; it stays listed.
    Close,
    /// Show the person Save / Discard / Cancel.
    Ask,
}

/// `discard` with no prompt only for the workspace's creator. `callers` are the
/// caller's own names (its handle and session id).
pub fn close_action(target: &CloseTarget, callers: &[&str], discard: bool) -> CloseAction {
    let created_by_caller = target
        .created_by_session
        .as_deref()
        .map(str::trim)
        .is_some_and(|creator| !creator.is_empty() && callers.contains(&creator));
    match (discard, created_by_caller, target.saved) {
        (true, true, _) => CloseAction::Discard,
        (_, _, true) => CloseAction::Close,
        _ => CloseAction::Ask,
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

    fn target(saved: bool, creator: Option<&str>) -> CloseTarget {
        CloseTarget {
            id: "ws:scratch".into(),
            saved,
            created_by_session: creator.map(Into::into),
        }
    }

    #[test]
    fn the_creator_discards_with_no_prompt() {
        let t = target(false, Some("lead#dev"));
        assert_eq!(close_action(&t, &["lead#dev", "s-1"], true), CloseAction::Discard);
        // A creator recorded by session id matches too.
        let t = target(true, Some("s-1"));
        assert_eq!(close_action(&t, &["lead#dev", "s-1"], true), CloseAction::Discard);
    }

    #[test]
    fn anyone_else_discarding_an_unsaved_workspace_asks_the_person() {
        assert_eq!(
            close_action(&target(false, Some("other")), &["me"], true),
            CloseAction::Ask
        );
        // A person-made workspace has no creator session: an agent never discards it.
        assert_eq!(close_action(&target(false, None), &["me"], true), CloseAction::Ask);
        assert_eq!(close_action(&target(false, Some(" ")), &[" "], true), CloseAction::Ask);
    }

    #[test]
    fn a_plain_close_of_a_saved_workspace_just_closes_and_unsaved_asks() {
        assert_eq!(close_action(&target(true, None), &["me"], false), CloseAction::Close);
        assert_eq!(close_action(&target(true, Some("other")), &["me"], true), CloseAction::Close);
        assert_eq!(close_action(&target(false, Some("me")), &["me"], false), CloseAction::Ask);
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
    fn close_params_take_an_optional_discard() {
        let p: WorkspaceCloseParams =
            serde_json::from_value(serde_json::json!({"name": "Scratch", "discard": true}))
                .unwrap();
        assert_eq!((p.name.as_str(), p.discard), ("Scratch", Some(true)));
        let p: WorkspaceCloseParams =
            serde_json::from_value(serde_json::json!({"name": "Scratch"})).unwrap();
        assert_eq!(p.discard, None);
    }

    #[test]
    fn move_params_take_camel_and_snake_case_and_a_null_parent() {
        let p: WorkspaceMoveParams = serde_json::from_value(
            serde_json::json!({"workspaceId": "ws:a", "parentId": "ws:b"}),
        )
        .unwrap();
        assert_eq!((p.workspace_id.as_str(), p.parent_id.as_deref()), ("ws:a", Some("ws:b")));
        let p: WorkspaceMoveParams = serde_json::from_value(
            serde_json::json!({"workspace_id": "ws:a", "parent_id": null}),
        )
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
        assert_eq!(move_request("ws:a", None)["parentId"], serde_json::Value::Null);
        assert_eq!(move_request("ws:a", Some("  "))["parentId"], serde_json::Value::Null);
    }

    #[test]
    fn a_reply_reaches_its_request_once() {
        let registry = NamedWorkspaceRegistry::new();
        let (id, mut rx) = registry.register();
        registry
            .take(&id)
            .unwrap()
            .send(Ok(serde_json::json!({"ok": true})))
            .unwrap();
        assert!(registry.take(&id).is_none());
        assert_eq!(rx.try_recv().unwrap().unwrap()["ok"], true);
    }
}
