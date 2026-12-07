// SPDX-License-Identifier: MIT
//! The app side of chat as a role: reading a session's holds from the repo's role
//! store, writing the thread lines a take or a lapse earns, and delivering an
//! `@role` mention to the role's mailbox.

use tauri::{AppHandle, Manager};

use super::model::{MessageKind, RoleHolder, WorkspaceChatMessage};
use super::roles::{pick, NotHeld, RoleHold, RoleVoice};
use super::store::WorkspaceChatStore;
use crate::commands::agent_inbox::{handle_team, AppInboxHost};
use crate::commands::dashboard_launch::{DashboardLaunchState, LaunchTeam};
use crate::weft::repo_roles::{SessionHold, ThreadLine};

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

/// A hold with the role's record read for its name, scope and persona.
pub(crate) fn hold_of(
    hold: &SessionHold,
    record: Option<&crate::queue_roles::RoleConfig>,
) -> RoleHold {
    RoleHold {
        role: hold.role.clone(),
        lease: hold.lease,
        scope: record
            .map(|r| r.scope_or_global().to_string())
            .unwrap_or_else(|| "global".into()),
        name: record
            .map(|r| r.name.clone())
            .unwrap_or_else(|| crate::queue_roles::prettify(&hold.role)),
        persona: record.and_then(|r| r.persona.clone()),
        former_sessions: hold.former_sessions.clone(),
    }
}

/// Read the roles `session` holds from the repo's role store, tell the chat store and
/// return them. A failure leaves what the store knew and returns it.
pub(crate) async fn load_holds(app: &AppHandle, session: &str, handle: &str) -> Vec<RoleHold> {
    let store = app.state::<WorkspaceChatStore>();
    let host = AppInboxHost::port(app.clone());
    let Some(team) = handle_team(&*host, handle).await else {
        return store.role_holds(session);
    };
    let read = async {
        let paths = crate::commands::role_inbox::role_store_paths(&*host, &team).await?;
        let owned = session.to_string();
        crate::commands::role_inbox::with_repo_roles("chat_role_holds", paths, move |roles| {
            roles.holds_of_session(&owned, now_secs())
        })
        .await
    };
    let holds = match read.await {
        Ok(holds) => holds,
        Err(error) => {
            log::warn!(target: "workspace_chat", "role holds of {session}: {error}");
            return store.role_holds(session);
        }
    };
    let mut out = Vec::new();
    for hold in &holds {
        let local = hold.role.rsplit('/').next().unwrap_or(&hold.role);
        let record = crate::commands::roles::role_get_for(app, &team.org, &team.team, local)
            .await
            .ok()
            .flatten();
        out.push(hold_of(hold, record.as_ref()));
    }
    store.set_role_holds(session, out.clone());
    out
}

/// The voice a post of `session`'s speaks in, of the roles it holds. `from_name` is what
/// the post shows: the role's name, and the persona's after it.
pub(crate) fn voice_of(
    holds: &[RoleHold],
    workspace: &str,
    as_role: Option<&str>,
    session_name: &str,
    build: Option<String>,
) -> Result<Option<(RoleVoice, String)>, NotHeld> {
    Ok(pick(holds, workspace, as_role)?.map(|hold| {
        let voice = RoleVoice {
            role: hold.role.clone(),
            holder: RoleHolder {
                session: session_name.to_string(),
                build,
                avatar: hold.persona.as_ref().and_then(|p| p.avatar.clone()),
            },
        };
        (voice, hold.shown_name())
    }))
}

/// Write the thread lines `lines` earned for the role shown as `name` to their chats.
pub(crate) async fn write_lines(app: &AppHandle, name: &str, lines: Vec<ThreadLine>) {
    for line in lines {
        let Some(workspace) = line.workspace.as_deref() else {
            continue;
        };
        let _ = super::commands::emit_system_message(app, workspace, line.text(name)).await;
    }
}

/// `(id, name)` of the roles in `team`'s repo and those some session is known to hold.
pub(crate) async fn role_names(app: &AppHandle, team: Option<&LaunchTeam>) -> Vec<(String, String)> {
    let mut roles: Vec<(String, String)> = match team {
        Some(team) => crate::commands::roles::roles_list_for(
            app.clone(),
            format!("{}:{}", team.org, team.team),
            Default::default(),
        )
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|r| (r.id, r.name))
        .collect(),
        None => Vec::new(),
    };
    roles.extend(app.state::<WorkspaceChatStore>().held_role_names());
    roles.sort();
    roles.dedup();
    roles
}

/// Deliver each role `message` @mentions to the role's mailbox, pointing at the message,
/// so the role's holder is woken through the inbox. With no holder the mail waits for the
/// next one. A person's post and an agent's both deliver; a lifecycle row never does.
pub(crate) async fn enqueue_role_mentions(
    app: &AppHandle,
    message: &WorkspaceChatMessage,
    team: Option<LaunchTeam>,
) {
    if message.kind == MessageKind::System {
        return;
    }
    let host = AppInboxHost::port(app.clone());
    let team = match team {
        Some(team) => team,
        None => match host.active_team().await {
            Ok(team) => team,
            Err(_) => return,
        },
    };
    let roles = role_names(app, Some(&team)).await;
    let launch = app.state::<DashboardLaunchState>();
    let members = launch.chat_members(&message.workspace_id);
    let named: Vec<String> = super::mention::resolve(&message.text, &roles, &members)
        .roles
        .into_iter()
        .map(str::to_string)
        .collect();
    for role in named {
        let Ok(path) = host.team_store(&team).await else {
            return;
        };
        let Ok((to_team, path, local)) =
            crate::commands::role_inbox::route_send(team.clone(), path, role.clone()).await
        else {
            continue;
        };
        let send = mention_send(message, &local, &role);
        let sender = message.from.clone();
        let sent = crate::commands::role_inbox::send_role_and_notify(path, send, |role, id| {
            host.inbox_event(crate::live_hub::inbox_events::InboxEvent::new(
                crate::live_hub::inbox_events::InboxChange::Stored,
                &to_team,
                [id],
            ));
            host.role_message_queued(&to_team, role, id, &sender);
        })
        .await;
        if let Err(error) = sent {
            log::warn!(target: "workspace_chat", "role mention of {role}: {error}");
        }
    }
    crate::commands::agent_read_model::agent_state_changed(app);
}

/// The mail that delivers `message` to `local`, the role as its store knows it; `role` is
/// the name the post used. The request id makes a re-delivery of one post a no-op.
pub(crate) fn mention_send(
    message: &WorkspaceChatMessage,
    local: &str,
    role: &str,
) -> crate::commands::role_inbox::RoleSend {
    crate::commands::role_inbox::RoleSend {
        sender: message.from.clone(),
        role: local.to_string(),
        text: pointer_text(message),
        request_id: Some(format!(
            "chat-mention:{}:{}:{}",
            message.workspace_id, message.message_id, role
        )),
        attach_file: None,
        on_click: None,
        content_type: None,
        reply_to: None,
        summary: Some(format!("{} in chat", message.from_name)),
        story_id: message
            .workspace_id
            .strip_prefix("story:")
            .map(str::to_string),
    }
}

/// The role mail's text: the chat message it points at, then the message itself.
pub(crate) fn pointer_text(message: &WorkspaceChatMessage) -> String {
    format!(
        "Chat message {} in {} from {}:\n\n{}\n\nRead the chat with workspace_chat_read; answer there with workspace_chat_send.",
        message.message_id, message.workspace_id, message.from_name, message.text
    )
}

/// Settle the repo's role events and write the "went quiet" lines the sweep found, then
/// drop the chat store's holds the repo no longer has. Run on each renewer tick.
pub(crate) async fn sweep(app: &AppHandle, repo_store: std::path::PathBuf) {
    let swept = crate::commands::await_blocking("chat_role_sweep", move || {
        // RI-2-ALLOW: inside await_blocking closure, off the async runtime.
        let store = crate::weft::WeftStore::open(repo_store)
            .map_err(|e| format!("open role store: {e}"))?;
        let roles = crate::weft::repo_roles::RepoRoles::new(store, "", Vec::new());
        let now = now_secs();
        let lines = roles.sweep(now).map_err(|e| e.to_string())?;
        Ok((lines, roles.live_holds(now).map_err(|e| e.to_string())?))
    })
    .await;
    let Ok((lines, live)) = swept else {
        return;
    };
    app.state::<WorkspaceChatStore>()
        .retain_role_holds(&live.into_iter().collect());
    for (role, line) in lines {
        write_lines(app, &crate::queue_roles::prettify(&role), vec![line]).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::weft::WeftStore;

    fn message() -> WorkspaceChatMessage {
        serde_json::from_value(serde_json::json!({
            "messageId": 7,
            "workspaceId": "story:s1",
            "from": "human",
            "fromName": "You",
            "text": "@coordinator status?",
            "kind": "chat",
            "createdAtMs": 1
        }))
        .unwrap()
    }

    #[test]
    fn a_role_mention_is_mail_that_points_at_the_message() {
        let dir = tempfile::tempdir().unwrap();
        let store = WeftStore::open(dir.path().join("team.sqlite3")).unwrap();
        let message = message();
        let send = mention_send(&message, "coordinator", "coordinator");
        assert_eq!(send.story_id.as_deref(), Some("s1"));
        assert!(send.text.contains("Chat message 7 in story:s1"));
        assert!(send.text.contains("@coordinator status?"));

        let first = crate::commands::role_inbox::commit_role_send(&store, &send, 100).unwrap();
        assert_eq!(first["status"], "sent");
        // The same post delivered twice is one piece of mail.
        let again = crate::commands::role_inbox::commit_role_send(&store, &send, 101).unwrap();
        assert_eq!(again["messageId"], first["messageId"]);
        let pending = crate::weft::role_inbox::role_snapshot(&store.conn().unwrap(), "coordinator")
            .unwrap()
            .0;
        assert_eq!(pending, 1);
    }
}
