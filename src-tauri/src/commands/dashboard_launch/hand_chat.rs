// SPDX-License-Identifier: MIT
//! A CLI started by hand in a CodeSense tab is a member of its workspace's chat while its
//! MCP connection lasts. It joins when that connection first verifies (or at its first
//! waiter arm, whichever comes first), keyed only on the tab the connection proved, in the
//! room of the live layout tab running that session. It leaves a short grace after its
//! last connection drops, while its tab still runs. Membership is a marker on the tab's
//! entry, apart from the binding and name the tab's own registration set, and is restored
//! from the tab's tags after an app restart, so a join is fresh only once.
use std::time::{Duration, Instant};

use codesense_pty_core::layout::{LayoutSnapshot, WorkspaceDescriptor};
use serde::{Deserialize, Serialize};
use tauri::Manager;

use super::{await_blocking, chat_name_of, chat_workspace_for_entry, DashboardLaunchState};
use crate::commands::pty_backend::Liveness;
use crate::commands::workspace_chat::WorkspaceChatStore;

/// How long a member's tab may go without an MCP connection before the member leaves: a
/// `/mcp` reconnect inside it is neither a leave nor a join.
pub(crate) const HAND_LEAVE_GRACE: Duration = Duration::from_secs(3);

/// How long a join waits for the launch restore after an app restart, so a launched seat's
/// reconnect is never taken for a hand-started CLI.
const RESTORE_WAIT: Duration = Duration::from_secs(120);

/// A tab's hand-chat state.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub(crate) enum HandChat {
    /// No CLI started by hand is a member from this tab.
    #[default]
    None,
    Joined(HandMember),
    /// The last member left a tab its join had bound: the tab is in no workspace's chat,
    /// whatever story or folder it is otherwise known by, until a CLI joins again.
    Left,
}

impl HandChat {
    /// The value of the tab tag that records this state; `None` removes the tag.
    pub(crate) fn tag_value(&self) -> Option<String> {
        match self {
            HandChat::None => None,
            state => Result::ok(serde_json::to_string(state)),
        }
    }

    pub(crate) fn from_tag(value: Option<&str>) -> Self {
        value
            .and_then(|value| Result::ok(serde_json::from_str(value)))
            .unwrap_or_default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HandMember {
    pub workspace: String,
    /// The member's chat name, kept for the session's life.
    pub name: String,
    /// The join made the tab's chat binding, so the leave clears it.
    pub bound_by_join: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HandJoin {
    pub handle: String,
    pub workspace: String,
    pub name: String,
    /// The tab had no member: announce the join.
    pub fresh: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HandLeave {
    pub handle: String,
    pub workspace: String,
    pub name: String,
}

impl DashboardLaunchState {
    /// Make the CLI started by hand in `session`'s tab a member of the chat of the workspace
    /// `descriptor` names (the live layout tab's, never a caller's), named `label` or its
    /// lowest free number in that room. A member already there keeps its name and is not
    /// fresh. `None` for a launched seat, an unregistered session or a workspace with no
    /// chat. A tab bound before the CLI started keeps its binding.
    pub(crate) fn join_hand_chat(
        &self,
        session: &str,
        descriptor: &WorkspaceDescriptor,
        label: &str,
    ) -> Option<HandJoin> {
        let room = crate::commands::workspace_chat::resolve::descriptor_workspace_id(descriptor)?;
        let mut inner = self.lock();
        let handle = inner.by_session.get(session)?.clone();
        let entry = inner.by_handle.get_mut(&handle)?;
        if entry.names_an_agent()
            || entry.remote_shell.is_some()
            || entry.session_id.as_deref() != Some(session)
        {
            return None;
        }
        if let HandChat::Joined(member) = &entry.hand_chat {
            let member = member.clone();
            // Restored after a restart without its binding: the member's own room.
            if member.bound_by_join && entry.chat_workspace_id.is_none() {
                entry.chat_workspace_id = Some(member.workspace.clone());
            }
            return Some(HandJoin {
                handle,
                workspace: member.workspace,
                name: member.name,
                fresh: false,
            });
        }
        let bound_by_join = entry.chat_workspace_id.is_none();
        let workspace = entry.chat_workspace_id.clone().unwrap_or(room);
        let taken: Vec<String> = inner
            .by_handle
            .iter()
            .filter(|(other, e)| {
                **other != handle && (e.session_id.is_some() || e.remote_shell.is_some())
            })
            .filter(|(_, e)| chat_workspace_for_entry(e).as_deref() == Some(&workspace[..]))
            .map(|(other, e)| chat_name_of(other, e).to_lowercase())
            .collect();
        let name = lowest_free_name(label, &taken);
        let entry = inner.by_handle.get_mut(&handle)?;
        if bound_by_join {
            entry.chat_workspace_id = Some(workspace.clone());
        }
        entry.hand_chat = HandChat::Joined(HandMember {
            workspace: workspace.clone(),
            name: name.clone(),
            bound_by_join,
        });
        Some(HandJoin {
            handle,
            workspace,
            name,
            fresh: true,
        })
    }

    /// End the hand member in `session`'s tab. A tab its join bound leaves the room; one
    /// bound before keeps its binding and name. `None` when the tab has no member, and
    /// always for a launched seat.
    pub(crate) fn leave_hand_chat(&self, session: &str) -> Option<HandLeave> {
        let mut inner = self.lock();
        let handle = inner.by_session.get(session)?.clone();
        let entry = inner.by_handle.get_mut(&handle)?;
        if entry.names_an_agent() {
            return None;
        }
        let member = match &entry.hand_chat {
            HandChat::Joined(member) => member.clone(),
            _ => return None,
        };
        entry.hand_chat = if member.bound_by_join {
            entry.chat_workspace_id = None;
            HandChat::Left
        } else {
            HandChat::None
        };
        Some(HandLeave {
            handle,
            workspace: member.workspace,
            name: member.name,
        })
    }

    /// Whether `session`'s tab has a hand member now.
    pub(crate) fn is_hand_member(&self, session: &str) -> bool {
        self.with_entry(session, |entry| {
            matches!(entry.hand_chat, HandChat::Joined(_))
        })
        .unwrap_or(false)
    }

    /// The name `handle`'s chat rows show: its hand member's, else its own display name,
    /// else the handle.
    pub(crate) fn chat_name(&self, handle: &str) -> String {
        self.lock()
            .by_handle
            .get(handle)
            .map(|entry| chat_name_of(handle, entry))
            .unwrap_or_else(|| handle.to_string())
    }
}

/// `label`, or `"label N"` for the lowest N from 2 no member of the room uses (`taken`,
/// lowercased): a name is matched case-insensitively, as a mention is.
fn lowest_free_name(label: &str, taken: &[String]) -> String {
    let mut names = std::iter::once(label.to_string()).chain((2..).map(|n| format!("{label} {n}")));
    Iterator::find(&mut names, |name| !taken.contains(&name.to_lowercase()))
        .unwrap_or_else(|| label.to_string())
}

/// The descriptor of the workspace whose live tab runs `session` in `snapshot`.
pub(crate) fn live_tab_descriptor<'a>(
    snapshot: &'a LayoutSnapshot,
    session: &str,
) -> Option<&'a WorkspaceDescriptor> {
    Iterator::find(&mut snapshot.workspaces.values(), |workspace| {
        workspace.tabs.iter().any(|tab| {
            codesense_pty_core::domain::PtySessionId::as_str(&tab.session) == session
                && !tab.state.is_exited()
        })
    })
    .map(|workspace| &workspace.descriptor)
}

/// A member's label: its MCP client's, from the closed table; else the CLI the tab's
/// process probe found; else "Agent".
pub(crate) fn hand_member_label(client: Option<&str>, process: Option<&str>) -> &'static str {
    client
        .and_then(codesense_pty_core::agent_cli::client_label)
        .or_else(|| process.and_then(codesense_pty_core::agent_cli::known_label))
        .unwrap_or("Agent")
}

/// Whether a member leaves at the end of its grace: no connection came back since the
/// drop (`settled`) and its tab still runs. A tab that exited is `release_for_session`'s.
pub(crate) fn leaves_after_grace(settled: bool, tab: Liveness<bool>) -> bool {
    settled && matches!(tab, Liveness::Known(true))
}

/// Join the CLI started by hand in `session`'s tab to its workspace's chat (see the module
/// doc). `client` is its connection's `clientInfo.name`; `None` from a waiter arm. A fresh
/// join is announced with a joined row and marks the room's backlog told, so a CLI started
/// again in a tab does not inherit the last one's unannounced posts.
pub(crate) async fn join_hand_chat_on_bind(
    app: &tauri::AppHandle,
    session: &str,
    client: Option<&str>,
) {
    let Some(state) = app.try_state::<DashboardLaunchState>() else {
        return;
    };
    let restoring = Instant::now() + RESTORE_WAIT;
    while DashboardLaunchState::handle_for_session(&state, session).is_none()
        && !state.local_restore_caller_gate_settled()
        && Instant::now() < restoring
    {
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    if state.remote_handle_for_session(session).is_some()
        || state.is_agent_launch(session)
        || state.is_hand_member(session)
    {
        return;
    }
    let Some(descriptor) = super::chat_descriptor_for_session(app, session).await else {
        return;
    };
    if super::chat_handle_for_session(app, &state, session, &descriptor)
        .await
        .is_none()
    {
        return;
    }
    let process = app
        .try_state::<crate::live_hub::LiveHub>()
        .and_then(|hub| hub.probed_cli(session));
    let label = hand_member_label(client, process.as_deref());
    let Some(joined) = state.join_hand_chat(session, &descriptor, label) else {
        return;
    };
    super::tag_bound_launch(app, session).await;
    if !joined.fresh {
        return;
    }
    let (store_app, workspace, handle, sid) = (
        app.clone(),
        joined.workspace.clone(),
        joined.handle.clone(),
        session.to_string(),
    );
    let told = await_blocking("chat.hand_join_told", move || {
        let store = store_app.state::<WorkspaceChatStore>();
        if !WorkspaceChatStore::is_installed(&store) {
            return Ok(());
        }
        let head = store.head_id(&workspace);
        store
            .note_told(&workspace, &handle, &sid, head)
            .map_err(|error| format!("{error:?}"))
    })
    .await;
    if let Err(error) = told {
        log::warn!(target: "workspace_chat", "join backlog not marked told for {session}: {error}");
    }
    super::emit_session_joined_system_message(app, &state, &joined.handle, session);
}

/// At the end of the grace after `session`'s last MCP connection dropped: its hand member
/// leaves when `settled` (no connection came back) and its tab still runs, with one left
/// row.
pub(crate) async fn leave_hand_chat_on_exit(app: &tauri::AppHandle, session: &str, settled: bool) {
    let Some(state) = app.try_state::<DashboardLaunchState>() else {
        return;
    };
    if !settled || !state.is_hand_member(session) {
        return;
    }
    let tab = super::session_liveness(app, session).await;
    if !leaves_after_grace(settled, tab) {
        return;
    }
    let Some(left) = state.leave_hand_chat(session) else {
        return;
    };
    super::tag_bound_launch(app, session).await;
    emit_session_left_system_message(app, &left);
}

/// Emit `Session <name> left.` into the room the member left. Best-effort.
pub(crate) fn emit_session_left_system_message(app: &tauri::AppHandle, left: &HandLeave) {
    let store = app.state::<WorkspaceChatStore>();
    if !WorkspaceChatStore::is_installed(&store) {
        return;
    }
    let (app_task, workspace) = (app.clone(), left.workspace.clone());
    let text = format!("Session {} left.", left.name);
    tauri::async_runtime::spawn(async move {
        if let Err(e) =
            crate::commands::workspace_chat::emit_system_message(&app_task, &workspace, text).await
        {
            log::warn!(
                target: "workspace_chat",
                "could not emit session_left for {workspace}: {e}"
            );
        }
    });
}

#[cfg(test)]
mod tests;
