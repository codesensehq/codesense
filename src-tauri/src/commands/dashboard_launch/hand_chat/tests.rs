// SPDX-License-Identifier: MIT
use std::collections::BTreeMap;

use codesense_pty_core::domain::{PtySessionId, ServerId, WorkspaceKey};
use codesense_pty_core::layout::{
    EntryState, LayoutSnapshot, Placement, TabEntry, ViewerLayout, WorkspaceDescriptor,
    WorkspaceLayout,
};

use super::*;
use crate::commands::dashboard_launch::{LaunchMeta, LaunchRecord};
use crate::commands::pty_backend::Liveness;
use crate::commands::workspace_chat::commands::notify_workspace_members;
use crate::commands::workspace_chat::{MessageKind, HUMAN};

const ROOM: &str = "story:story-a";

fn story(id: &str) -> WorkspaceDescriptor {
    WorkspaceDescriptor {
        display_name: id.into(),
        kind: "story".into(),
        story_id: Some(id.into()),
        ..Default::default()
    }
}

fn root() -> WorkspaceDescriptor {
    WorkspaceDescriptor {
        display_name: "home".into(),
        kind: "root".into(),
        ..Default::default()
    }
}

/// A terminal the person opened and typed a CLI into, registered under its own session
/// the way the join registers an unregistered tab.
fn hand_tab(state: &DashboardLaunchState, session: &str) {
    state.register(session, session, None);
}

/// A seat CodeSense launched into `story`, under `name`.
fn launched(state: &DashboardLaunchState, handle: &str, story: &str, name: &str) {
    state
        .begin_with_provenance(
            handle,
            None,
            LaunchRecord {
                meta: LaunchMeta {
                    story: Some(story.into()),
                    ..Default::default()
                },
                ..Default::default()
            },
        )
        .unwrap();
    state.bind(handle, &format!("s-{handle}"), None).unwrap();
    state.set_display_name(handle, name);
}

fn join(state: &DashboardLaunchState, session: &str, label: &str) -> Option<HandJoin> {
    state.join_hand_chat(session, &story("story-a"), label)
}

fn recipients(state: &DashboardLaunchState, workspace: &str) -> Vec<String> {
    let mut handles = state.chat_recipients(workspace, None);
    handles.sort();
    handles
}

#[test]
fn a_hand_cli_joins_its_tabs_workspace_at_bind_and_is_named_once() {
    let state = DashboardLaunchState::new(8);
    hand_tab(&state, "s-1");
    assert!(recipients(&state, ROOM).is_empty());
    // Nothing about an inbox or a waiter: the bind alone makes it a member.
    let joined = join(&state, "s-1", "Claude").unwrap();
    assert_eq!(
        joined,
        HandJoin {
            handle: "s-1".into(),
            workspace: ROOM.into(),
            name: "Claude".into(),
            fresh: true,
        }
    );
    assert_eq!(recipients(&state, ROOM), ["s-1"]);
    // `workspace_chat_send` and `_read` resolve the caller's room through this.
    assert_eq!(state.workspace_for_session("s-1").as_deref(), Some(ROOM));
    assert_eq!(state.chat_name("s-1"), "Claude");
    assert_eq!(
        state.chat_members(ROOM),
        [("s-1".to_string(), "Claude".to_string())]
    );
    // A re-arm, a `/mcp` reconnect: the same member, so no second joined row.
    let again = join(&state, "s-1", "Codex").unwrap();
    assert!(!again.fresh);
    assert_eq!(again.name, "Claude");
}

#[test]
fn a_root_workspace_or_an_unknown_session_joins_nothing() {
    let state = DashboardLaunchState::new(8);
    hand_tab(&state, "s-1");
    assert_eq!(state.join_hand_chat("s-1", &root(), "Claude"), None);
    assert_eq!(state.workspace_for_session("s-1"), None);
    assert_eq!(state.chat_name("s-1"), "s-1");
    assert_eq!(join(&state, "s-unknown", "Claude"), None);
    assert!(recipients(&state, ROOM).is_empty());
}

fn tab(session: &str, state: EntryState) -> TabEntry {
    TabEntry {
        session: PtySessionId::new(session),
        name: session.into(),
        role: None,
        placement: Placement::Tab,
        state,
        tags: Default::default(),
    }
}

fn layout(workspaces: Vec<(WorkspaceDescriptor, Vec<TabEntry>)>) -> LayoutSnapshot {
    LayoutSnapshot {
        schema: 1,
        server_id: ServerId::new("s"),
        server_name: "s".into(),
        epoch: "e".into(),
        rev: 1,
        workspaces: workspaces
            .into_iter()
            .enumerate()
            .map(|(i, (descriptor, tabs))| {
                (
                    WorkspaceKey::new(format!("acme:backend|ws-{i}")),
                    WorkspaceLayout {
                        descriptor,
                        tabs,
                        ..WorkspaceLayout::default()
                    },
                )
            })
            .collect::<BTreeMap<_, _>>(),
        viewer: ViewerLayout::default(),
    }
}

#[test]
fn the_room_is_the_workspace_of_the_live_tab_running_the_session() {
    let exited = EntryState::Exited {
        exit_code: Some(0),
        signal: None,
    };
    let snapshot = layout(vec![
        (story("story-a"), vec![tab("s-a", EntryState::Live)]),
        (story("story-b"), vec![tab("s-gone", exited)]),
        (root(), vec![tab("s-home", EntryState::Live)]),
    ]);
    assert_eq!(
        live_tab_descriptor(&snapshot, "s-a"),
        Some(&story("story-a"))
    );
    // An exited tab is no room.
    assert_eq!(live_tab_descriptor(&snapshot, "s-gone"), None);
    // A root tab has a descriptor, but no chat: its join joins nothing.
    let home = live_tab_descriptor(&snapshot, "s-home").unwrap();
    let state = DashboardLaunchState::new(8);
    hand_tab(&state, "s-home");
    assert_eq!(state.join_hand_chat("s-home", home, "Claude"), None);
    assert_eq!(live_tab_descriptor(&snapshot, "s-elsewhere"), None);
}

#[test]
fn pre_bound_tabs_get_the_member_name_and_keep_their_own_binding_and_name() {
    // A nav-registered main session (handle = story id) and an `open_terminal_tab` tab
    // (minted name), both bound to the room when they opened.
    for (handle, session, own_name) in [
        ("story-a", "s-main", "story-a"),
        ("bright-otter", "s-tab", "bright-otter"),
    ] {
        let state = DashboardLaunchState::new(8);
        state.register(handle, session, Some("codesense"));
        state.set_display_name(handle, own_name);
        state.bind_chat_descriptor(handle, session, &story("story-a"));
        let joined = join(&state, session, "Claude").unwrap();
        assert_eq!((joined.handle.as_str(), joined.fresh), (handle, true));
        assert_eq!(joined.name, "Claude");
        assert_eq!(state.chat_name(handle), "Claude");
        assert_eq!(state.display_name(handle).as_deref(), Some(own_name));

        let left = state.leave_hand_chat(session).unwrap();
        assert_eq!(left.name, "Claude");
        assert_eq!(
            recipients(&state, ROOM),
            [handle],
            "the tab keeps its binding"
        );
        assert_eq!(state.chat_name(handle), own_name);
        assert_eq!(state.display_name(handle).as_deref(), Some(own_name));
        // A CLI started again in the tab joins fresh.
        assert!(join(&state, session, "Claude").unwrap().fresh);
    }
}

#[test]
fn a_second_member_of_a_label_takes_the_lowest_free_number_and_keeps_it() {
    let state = DashboardLaunchState::new(8);
    for session in ["s-1", "s-2", "s-3"] {
        hand_tab(&state, session);
    }
    assert_eq!(join(&state, "s-1", "Claude").unwrap().name, "Claude");
    assert_eq!(join(&state, "s-2", "Claude").unwrap().name, "Claude 2");
    state.leave_hand_chat("s-1").unwrap();
    assert_eq!(state.chat_name("s-2"), "Claude 2", "no renumber on a leave");
    assert_eq!(join(&state, "s-3", "Claude").unwrap().name, "Claude");
}

#[test]
fn a_member_name_skips_any_name_the_room_already_uses() {
    let state = DashboardLaunchState::new(8);
    launched(&state, "lead", "story-a", "claude");
    launched(&state, "reviewer", "story-a", "Claude 2");
    launched(&state, "elsewhere", "story-b", "Claude 3");
    hand_tab(&state, "s-1");
    assert_eq!(join(&state, "s-1", "Claude").unwrap().name, "Claude 3");
    hand_tab(&state, "s-2");
    assert_eq!(join(&state, "s-2", "Codex").unwrap().name, "Codex");
}

#[test]
fn a_launched_seats_bind_is_not_renamed_rebound_or_announced() {
    let state = DashboardLaunchState::new(8);
    launched(&state, "dev", "story-b", "dev");
    assert_eq!(join(&state, "s-dev", "Claude"), None);
    assert_eq!(state.chat_name("dev"), "dev");
    assert_eq!(
        state.workspace_for_session("s-dev").as_deref(),
        Some("story:story-b")
    );
    assert!(recipients(&state, ROOM).is_empty());
    assert_eq!(state.leave_hand_chat("s-dev"), None);
    assert_eq!(recipients(&state, "story:story-b"), ["dev"]);
}

#[test]
fn a_leave_takes_a_join_bound_tab_out_of_the_room_for_good() {
    let state = DashboardLaunchState::new(8);
    hand_tab(&state, "s-1");
    join(&state, "s-1", "Claude").unwrap();
    assert_eq!(
        state.leave_hand_chat("s-1"),
        Some(HandLeave {
            handle: "s-1".into(),
            workspace: ROOM.into(),
            name: "Claude".into(),
        })
    );
    assert!(recipients(&state, ROOM).is_empty());
    assert_eq!(state.workspace_for_session("s-1"), None);
    assert_eq!(state.leave_hand_chat("s-1"), None, "one left row");
    // Neither fallback brings the plain shell back: not a story, not a folder the
    // context tools stamped while the CLI ran.
    {
        let mut inner = state.lock();
        let entry = inner.by_handle.get_mut("s-1").unwrap();
        entry.meta.story = Some("story-a".into());
        entry.worktree_dir = Some("/work/a".into());
    }
    assert!(recipients(&state, ROOM).is_empty());
    assert!(recipients(&state, "generic:/work/a").is_empty());
    assert_eq!(state.workspace_for_session("s-1"), None);
    // A CLI started again in the tab is a fresh member.
    let again = join(&state, "s-1", "Claude").unwrap();
    assert!(again.fresh);
    assert_eq!(recipients(&state, ROOM), ["s-1"]);
}

#[test]
fn a_person_post_and_a_mention_tell_a_hand_member() {
    let state = DashboardLaunchState::new(8);
    launched(&state, "lead", "story-a", "lead");
    hand_tab(&state, "s-1");
    hand_tab(&state, "s-2");
    join(&state, "s-1", "Claude").unwrap();
    join(&state, "s-2", "Claude").unwrap();
    let told = |from: &str, text: &str| {
        let mut told = Vec::new();
        notify_workspace_members(&state, ROOM, MessageKind::Chat, from, text, |h| {
            told.push(h.to_string())
        });
        told.sort();
        told
    };
    assert_eq!(told(HUMAN, "standup?"), ["lead", "s-1", "s-2"]);
    assert_eq!(told("lead", "@Claude 2 please review"), ["s-2"]);
    assert_eq!(told("lead", "@claude please review"), ["s-1"]);
    assert!(told("s-1", "done").is_empty());
}

#[test]
fn a_member_label_comes_from_the_closed_table_then_the_process_then_agent() {
    assert_eq!(hand_member_label(Some("claude-code"), None), "Claude");
    assert_eq!(hand_member_label(Some("codex-mcp-client"), None), "Codex");
    assert_eq!(hand_member_label(None, Some("codex")), "Codex");
    assert_eq!(hand_member_label(None, None), "Agent");
    // Raw client text is never a name.
    for spoof in [
        "System",
        "the-person",
        "Claude 2",
        "Claude\u{7}",
        "claude-code\n",
    ] {
        assert_eq!(
            hand_member_label(Some(spoof), Some("gemini")),
            "Gemini",
            "{spoof:?}"
        );
        assert_eq!(hand_member_label(Some(spoof), None), "Agent", "{spoof:?}");
        assert_eq!(
            hand_member_label(Some(spoof), Some("not-an-agent")),
            "Agent",
            "{spoof:?}"
        );
    }
}

#[test]
fn a_member_leaves_only_after_its_grace_settled_while_its_tab_still_runs() {
    assert!(leaves_after_grace(true, Liveness::Known(true)));
    // It reconnected inside the grace, or a newer drop owns the leave.
    assert!(!leaves_after_grace(false, Liveness::Known(true)));
    // The tab exited: `release_for_session` owns that.
    assert!(!leaves_after_grace(true, Liveness::Known(false)));
    assert!(!leaves_after_grace(true, Liveness::Unknown));
}
