// SPDX-License-Identifier: MIT
//! A CLI started by hand in a CodeSense tab is a member of its workspace's chat while its
//! MCP connection lasts. It joins when that connection first verifies (or at a waiter arm
//! while the connection is open), keyed only on the tab the connection proved, in the room
//! of the live layout tab running that session. It leaves a short grace after its tab
//! last had a connection, while its tab still runs. Membership is a marker on the tab's
//! entry, apart from the binding and name the tab's own registration set, and is restored
//! from the tab's tags after an app restart, so a join is fresh only once; a restored
//! member whose CLI does not reconnect soon after the restart leaves.
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use codesense_pty_core::layout::{LayoutSnapshot, TabEntry, Tags, WorkspaceDescriptor};
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tokio::time::Instant;

use super::{await_blocking, chat_name_of, chat_room_of, DashboardLaunchState};
use crate::commands::pty_backend::Liveness;
use crate::commands::workspace_chat::WorkspaceChatStore;
use crate::mcp::local_tools::Connections;

/// How long a member's tab may go without an MCP connection before the member leaves: a
/// `/mcp` reconnect inside it is neither a leave nor a join.
pub(crate) const HAND_LEAVE_GRACE: Duration = Duration::from_secs(3);

/// How long a join waits for the launch restore after an app restart, so a launched seat's
/// reconnect is never taken for a hand-started CLI.
pub(crate) const RESTORE_WAIT: Duration = Duration::from_secs(120);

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
            return Some(HandJoin {
                handle,
                workspace: member.workspace,
                name: member.name,
                fresh: false,
            });
        }
        let bound_by_join = entry.chat_workspace_id.is_none();
        let workspace = entry.chat_workspace_id.clone().unwrap_or(room);
        // A mention matches a member's handle as well as its name: neither may be taken.
        let taken: Vec<String> = inner
            .by_handle
            .iter()
            .filter(|(other, e)| {
                **other != handle && chat_room_of(e).as_deref() == Some(&workspace[..])
            })
            .flat_map(|(other, e)| [chat_name_of(other, e).to_lowercase(), other.to_lowercase()])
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

    /// Each session whose tab has a hand member now.
    pub(crate) fn hand_member_sessions(&self) -> Vec<String> {
        self.lock()
            .by_handle
            .values()
            .filter(|entry| matches!(entry.hand_chat, HandChat::Joined(_)))
            .filter_map(|entry| entry.session_id.clone())
            .collect()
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
#[cfg(test)]
pub(crate) fn live_tab_descriptor<'a>(
    snapshot: &'a LayoutSnapshot,
    session: &str,
) -> Option<&'a WorkspaceDescriptor> {
    live_tab(snapshot, session).map(|(descriptor, _)| descriptor)
}

/// The live tab running `session` in `snapshot`, with its workspace's descriptor.
pub(crate) fn live_tab<'a>(
    snapshot: &'a LayoutSnapshot,
    session: &str,
) -> Option<(&'a WorkspaceDescriptor, &'a TabEntry)> {
    snapshot.workspaces.values().find_map(|workspace| {
        let tab = Iterator::find(&mut workspace.tabs.iter(), |tab| {
            codesense_pty_core::domain::PtySessionId::as_str(&tab.session) == session
                && !tab.state.is_exited()
        })?;
        Some((&workspace.descriptor, tab))
    })
}

/// A member's label: its MCP client's, from the closed table; else the CLI the tab's
/// process probe found; else "Agent".
pub(crate) fn hand_member_label(client: Option<&str>, process: Option<&str>) -> &'static str {
    client
        .and_then(codesense_pty_core::agent_cli::client_label)
        .or_else(|| process.and_then(codesense_pty_core::agent_cli::known_label))
        .unwrap_or("Agent")
}

/// What a hand member's join and leave need from the app around the registry.
#[async_trait::async_trait]
pub(crate) trait HandChatHost: Send + Sync {
    fn launch(&self) -> &DashboardLaunchState;
    fn connections(&self) -> Option<Arc<Connections>>;
    /// The launch restore after an app restart settled (or there was none).
    fn restore_settled(&self) -> bool;
    /// The descriptor of the workspace whose live tab runs `session`, when it has a chat,
    /// with the tags that tab records.
    async fn live_tab(&self, session: &str) -> Option<(WorkspaceDescriptor, Tags)>;
    /// The handle `session` is registered under, registering an unregistered tab.
    async fn handle_registering(
        &self,
        session: &str,
        descriptor: &WorkspaceDescriptor,
    ) -> Option<String>;
    /// The CLI the tab's process probe found.
    fn probed_cli(&self, session: &str) -> Option<String>;
    /// Write the tab's tags from the registry, so a restart restores its marker.
    async fn write_tags(&self, session: &str);
    /// Mark the room's backlog told to a fresh member.
    async fn mark_told(&self, joined: &HandJoin, session: &str);
    fn post_joined(&self, handle: &str, session: &str);
    fn post_left(&self, left: &HandLeave);
    async fn liveness(&self, session: &str) -> Liveness<bool>;
    fn spawn(&self, task: Pin<Box<dyn Future<Output = ()> + Send>>);
}

/// [`HandChatHost`] over the running app.
pub(crate) struct AppHandChat(tauri::AppHandle);

impl AppHandChat {
    /// `None` before the launch registry is managed.
    pub(crate) fn of_app(app: &tauri::AppHandle) -> Option<Arc<dyn HandChatHost>> {
        app.try_state::<DashboardLaunchState>()?;
        Some(Arc::new(Self(app.clone())))
    }
}

#[async_trait::async_trait]
impl HandChatHost for AppHandChat {
    fn launch(&self) -> &DashboardLaunchState {
        tauri::State::inner(&self.0.state::<DashboardLaunchState>())
    }

    fn connections(&self) -> Option<Arc<Connections>> {
        Option::map(self.0.try_state::<Arc<Connections>>(), |c| Arc::clone(&c))
    }

    fn restore_settled(&self) -> bool {
        DashboardLaunchState::local_restore_caller_gate_settled(self.launch())
    }

    async fn live_tab(&self, session: &str) -> Option<(WorkspaceDescriptor, Tags)> {
        super::chat_tab_for_session(&self.0, session).await
    }

    async fn handle_registering(
        &self,
        session: &str,
        descriptor: &WorkspaceDescriptor,
    ) -> Option<String> {
        super::chat_handle_for_session(&self.0, self.launch(), session, descriptor).await
    }

    fn probed_cli(&self, session: &str) -> Option<String> {
        Option::and_then(self.0.try_state::<crate::live_hub::LiveHub>(), |hub| {
            crate::live_hub::LiveHub::probed_cli(&hub, session)
        })
    }

    async fn write_tags(&self, session: &str) {
        super::tag_bound_launch(&self.0, session).await;
    }

    async fn mark_told(&self, joined: &HandJoin, session: &str) {
        let (app, workspace, handle, sid) = (
            self.0.clone(),
            joined.workspace.clone(),
            joined.handle.clone(),
            session.to_string(),
        );
        let told = await_blocking("chat.hand_join_told", move || {
            let store = app.state::<WorkspaceChatStore>();
            if !WorkspaceChatStore::is_installed(&store) {
                return Ok(());
            }
            let head = WorkspaceChatStore::head_id(&store, &workspace);
            WorkspaceChatStore::note_told(&store, &workspace, &handle, &sid, head)
                .map_err(|error| format!("{error:?}"))
        })
        .await;
        if let Err(error) = told {
            log::warn!(
                target: "workspace_chat",
                "join backlog not marked told for {session}: {error}"
            );
        }
    }

    fn post_joined(&self, handle: &str, session: &str) {
        super::emit_session_joined_system_message(&self.0, self.launch(), handle, session);
    }

    fn post_left(&self, left: &HandLeave) {
        emit_session_left_system_message(&self.0, left);
    }

    async fn liveness(&self, session: &str) -> Liveness<bool> {
        super::session_liveness(&self.0, session).await
    }

    fn spawn(&self, task: Pin<Box<dyn Future<Output = ()> + Send>>) {
        tauri::async_runtime::spawn(task);
    }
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
    if let Some(host) = AppHandChat::of_app(app) {
        join_hand_chat_with(&host, session, client).await;
    }
}

/// [`join_hand_chat_on_bind`] through `host`.
pub(crate) async fn join_hand_chat_with(
    host: &Arc<dyn HandChatHost>,
    session: &str,
    client: Option<&str>,
) {
    let state = host.launch();
    let restoring = Instant::now() + RESTORE_WAIT;
    while DashboardLaunchState::handle_for_session(state, session).is_none()
        && !host.restore_settled()
        && Instant::now() < restoring
    {
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    // A launched seat: bound, staged but not bound yet, or (its tab's tags say) one the
    // launch restore has not brought back, after it gave up or paused. Joining it would
    // register it as a plain tab and write a hand member's tags over its launch's.
    if state.remote_handle_for_session(session).is_some()
        || state.is_agent_launch(session)
        || state.staged_agent_revision(session).is_some()
    {
        return;
    }
    if !state.is_hand_member(session) {
        let Some((descriptor, tags)) = host.live_tab(session).await else {
            return;
        };
        if super::tags_record_an_agent_launch(&tags) {
            return;
        }
        if host.handle_registering(session, &descriptor).await.is_none() {
            return;
        }
        let process = host.probed_cli(session);
        let label = hand_member_label(client, process.as_deref());
        let Some(joined) = state.join_hand_chat(session, &descriptor, label) else {
            return;
        };
        host.write_tags(session).await;
        if joined.fresh {
            host.mark_told(&joined, session).await;
            host.post_joined(&joined.handle, session);
        }
    }
    // The connection is gone already (it dropped while this join waited, or there never
    // was one): no drop is left to start the member's grace, so start it here.
    if idle_for(&**host, session).is_some() {
        let leave = leave_when_gone(host.clone(), session.to_string(), HAND_LEAVE_GRACE);
        host.spawn(Box::pin(leave));
    }
}

/// After the launch restore: each restored member leaves unless its CLI reconnects within
/// [`RESTORE_WAIT`] of the app starting (a CLI that exited while the app was closed never
/// does).
pub(crate) fn leave_restored_members(host: &Arc<dyn HandChatHost>) {
    for session in host.launch().hand_member_sessions() {
        host.spawn(Box::pin(leave_when_gone(host.clone(), session, RESTORE_WAIT)));
    }
}

/// The longest wait between asks of a tab whose liveness could not be told.
const UNKNOWN_RETRY_MAX: Duration = Duration::from_secs(60);

/// `session`'s hand member leaves, with one left row, once its tab has had no MCP
/// connection for `quiet` while the tab still runs. A connection that comes back first,
/// even while the tab is asked, keeps the member; a tab that exited is
/// `release_for_session`'s; a tab that cannot be told is asked again.
pub(crate) async fn leave_when_gone(host: Arc<dyn HandChatHost>, session: String, quiet: Duration) {
    let mut wait = quiet;
    let mut retry = Duration::from_secs(1);
    loop {
        tokio::time::sleep(wait).await;
        if !host.launch().is_hand_member(&session) {
            return;
        }
        // Connected: its last drop starts the next grace.
        let Some(idle) = idle_for(&*host, &session) else {
            return;
        };
        if idle < quiet {
            wait = quiet - idle;
            continue;
        }
        match host.liveness(&session).await {
            Liveness::Known(true) => {}
            Liveness::Known(false) => return,
            Liveness::Unknown => {
                wait = retry;
                retry = Ord::min(retry * 2, UNKNOWN_RETRY_MAX);
                continue;
            }
        }
        // Checked again under the connections lock: a reconnect during the ask keeps it.
        let Some(connections) = host.connections() else {
            return;
        };
        let left = connections.while_idle_for(&session, quiet, || {
            host.launch().leave_hand_chat(&session)
        });
        if let Some(Some(left)) = left {
            host.write_tags(&session).await;
            host.post_left(&left);
        }
        return;
    }
}

fn idle_for(host: &dyn HandChatHost, session: &str) -> Option<Duration> {
    let connections: Arc<Connections> = host.connections()?;
    Connections::idle_for(&connections, session)
}

/// The row a leaving member's room shows.
pub(crate) fn session_left_text(left: &HandLeave) -> String {
    format!("Session {} left.", left.name)
}

/// Emit `Session <name> left.` into the room the member left. Best-effort.
pub(crate) fn emit_session_left_system_message(app: &tauri::AppHandle, left: &HandLeave) {
    let store = app.state::<WorkspaceChatStore>();
    if !WorkspaceChatStore::is_installed(&store) {
        return;
    }
    let (app_task, workspace) = (app.clone(), left.workspace.clone());
    let text = session_left_text(left);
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
