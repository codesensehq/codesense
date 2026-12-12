// SPDX-License-Identifier: MIT
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use codesense_pty_core::domain::{PtySessionId, ServerId, WorkspaceKey};
use codesense_pty_core::layout::{
    EntryState, LayoutSnapshot, Placement, TabEntry, Tags, ViewerLayout, WorkspaceDescriptor,
    WorkspaceLayout,
};

use super::*;
use crate::commands::dashboard_launch::{
    tags_record_an_agent_launch, LaunchMeta, LaunchRecord, StagedAgentLaunch,
};
use crate::commands::pty_backend::Liveness;
use crate::commands::workspace_chat::commands::notify_workspace_members;
use crate::commands::workspace_chat::{MessageKind, HUMAN};
use crate::mcp::local_tools::Connections;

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
        crate::commands::dashboard_launch::session_joined_text(&state, "s-1"),
        "Session Claude joined."
    );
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
fn a_member_name_skips_another_members_handle() {
    let state = DashboardLaunchState::new(8);
    // A tab registered under a handle that reads like a label, named otherwise.
    state.register("claude", "s-other", Some("codesense"));
    state.set_display_name("claude", "reviewer");
    state.bind_chat_descriptor("claude", "s-other", &story("story-a"));
    hand_tab(&state, "s-1");
    // "@Claude" already wakes the tab registered as `claude`.
    assert_eq!(join(&state, "s-1", "Claude").unwrap().name, "Claude 2");
}

/// The app around the registry, faked: a real [`Connections`], a layout that runs every
/// session in `story-a`, and a record of every effect.
struct FakeHandChat {
    launch: DashboardLaunchState,
    connections: Arc<Connections>,
    settled: std::sync::atomic::AtomicBool,
    calls: std::sync::Mutex<Vec<String>>,
    /// Asked in order; `Known(true)` once it runs out.
    liveness: std::sync::Mutex<std::collections::VecDeque<Liveness<bool>>>,
    /// Runs while the tab is asked, as a reconnect arriving meanwhile would.
    during_ask: std::sync::Mutex<Option<Box<dyn FnOnce() + Send>>>,
    /// What each session's live tab records; none for a tab not listed.
    tab_tags: std::sync::Mutex<BTreeMap<String, Tags>>,
}

impl FakeHandChat {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            launch: DashboardLaunchState::new(8),
            connections: Arc::new(Connections::default()),
            settled: true.into(),
            calls: Default::default(),
            liveness: Default::default(),
            during_ask: Default::default(),
            tab_tags: Default::default(),
        })
    }

    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }

    fn record(&self, call: String) {
        self.calls.lock().unwrap().push(call);
    }

    fn connect(
        &self,
        host: &Arc<dyn HandChatHost>,
        session: &str,
    ) -> crate::mcp::local_tools::Connection {
        self.connections.connect_noting_idle(
            session.into(),
            Arc::new(|_: Vec<PtySessionId>| {}),
            crate::mcp::local_tools::hand_leaver(host.clone()),
        )
    }
}

#[async_trait::async_trait]
impl HandChatHost for FakeHandChat {
    fn launch(&self) -> &DashboardLaunchState {
        &self.launch
    }
    fn connections(&self) -> Option<Arc<Connections>> {
        Some(self.connections.clone())
    }
    fn restore_settled(&self) -> bool {
        self.settled.load(std::sync::atomic::Ordering::SeqCst)
    }
    async fn live_tab(&self, session: &str) -> Option<(WorkspaceDescriptor, Tags)> {
        let tags = self.tab_tags.lock().unwrap().get(session).cloned();
        Some((story("story-a"), tags.unwrap_or_default()))
    }
    async fn handle_registering(
        &self,
        session: &str,
        _descriptor: &WorkspaceDescriptor,
    ) -> Option<String> {
        if self.launch.handle_for_session(session).is_none() {
            hand_tab(&self.launch, session);
        }
        self.launch.handle_for_session(session)
    }
    fn probed_cli(&self, _session: &str) -> Option<String> {
        None
    }
    async fn write_tags(&self, session: &str) {
        let tag = self.launch.with_entry(session, |entry| entry.hand_chat.tag_value());
        self.record(format!("tags {session} {:?}", tag.flatten()));
    }
    async fn mark_told(&self, joined: &HandJoin, session: &str) {
        self.record(format!("told {} {} {session}", joined.workspace, joined.handle));
    }
    fn post_joined(&self, handle: &str, _session: &str) {
        self.record(format!("joined {}", self.launch.chat_name(handle)));
    }
    fn post_left(&self, left: &HandLeave) {
        self.record(format!("{} {}", left.workspace, session_left_text(left)));
    }
    async fn liveness(&self, _session: &str) -> Liveness<bool> {
        if let Some(during) = self.during_ask.lock().unwrap().take() {
            during();
        }
        self.liveness
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(Liveness::Known(true))
    }
    fn spawn(&self, task: Pin<Box<dyn Future<Output = ()> + Send>>) {
        tokio::spawn(task);
    }
}

fn host_of(fake: &Arc<FakeHandChat>) -> Arc<dyn HandChatHost> {
    fake.clone()
}

async fn wait(secs: u64) {
    tokio::time::sleep(Duration::from_secs(secs)).await;
}

const JOINED_TAG: &str = concat!(
    r#"Some("{\"state\":\"joined\",\"workspace\":\"story:story-a\","#,
    r#"\"name\":\"Claude\",\"boundByJoin\":true}")"#
);
const LEFT_TAG: &str = r#"Some("{\"state\":\"left\"}")"#;

#[tokio::test(start_paused = true)]
async fn a_bind_join_tags_the_tab_marks_the_backlog_told_and_announces_once() {
    let fake = FakeHandChat::new();
    let host = host_of(&fake);
    let _connection = fake.connect(&host, "s-1");
    join_hand_chat_with(&host, "s-1", Some("claude-code")).await;
    assert_eq!(
        fake.calls(),
        [
            format!("tags s-1 {JOINED_TAG}"),
            "told story:story-a s-1 s-1".to_string(),
            "joined Claude".to_string(),
        ]
    );
    // A second connection of the same CLI: the same member, nothing written or posted.
    join_hand_chat_with(&host, "s-1", Some("claude-code")).await;
    assert_eq!(fake.calls().len(), 3);
    wait(60).await;
    assert!(fake.launch.is_hand_member("s-1"), "connected: never leaves");
}

#[tokio::test(start_paused = true)]
async fn a_join_waits_for_the_launch_restore_so_a_launched_seat_is_never_joined() {
    let fake = FakeHandChat::new();
    fake.settled.store(false, std::sync::atomic::Ordering::SeqCst);
    let host = host_of(&fake);
    let _connection = fake.connect(&host, "s-dev");
    let join = tokio::spawn({
        let host = host.clone();
        async move { join_hand_chat_with(&host, "s-dev", Some("claude-code")).await }
    });
    wait(5).await;
    assert!(fake.calls().is_empty());
    // The restore brings the launched seat back under its handle.
    launched(&fake.launch, "dev", "story-b", "dev");
    join.await.unwrap();
    assert!(fake.calls().is_empty());
    assert!(!fake.launch.is_hand_member("s-dev"));
    assert_eq!(fake.launch.chat_name("dev"), "dev");
}

/// The tags a seat launched as `handle` records on its tab.
fn launch_tags(handle: &str) -> Tags {
    let state = DashboardLaunchState::new(8);
    launched(&state, handle, "story-a", handle);
    let patch = state.launch_tags_for_session(&format!("s-{handle}")).unwrap();
    patch
        .into_iter()
        .filter_map(|(key, value)| Some((key, value?)))
        .collect()
}

#[test]
fn a_tab_records_an_agent_launch_only_from_a_launched_seats_tags() {
    assert!(tags_record_an_agent_launch(&launch_tags("dev")));
    let state = DashboardLaunchState::new(8);
    hand_tab(&state, "s-1");
    join(&state, "s-1", "Claude").unwrap();
    let hand: Tags = state
        .launch_tags_for_session("s-1")
        .unwrap()
        .into_iter()
        .filter_map(|(key, value)| Some((key, value?)))
        .collect();
    assert!(!tags_record_an_agent_launch(&hand));
    assert!(!tags_record_an_agent_launch(&Tags::default()));
}

#[tokio::test(start_paused = true)]
async fn a_launched_seat_the_restore_gave_up_on_is_not_joined_and_keeps_its_tags() {
    // The restore gave up (or paused) before it brought the seat back, so the gate is
    // open while the registry does not know the session.
    let fake = FakeHandChat::new();
    let tags = launch_tags("dev");
    fake.tab_tags.lock().unwrap().insert("s-dev".into(), tags);
    let host = host_of(&fake);
    let _connection = fake.connect(&host, "s-dev");
    join_hand_chat_with(&host, "s-dev", Some("claude-code")).await;
    assert!(fake.calls().is_empty(), "no tags written, nothing posted");
    assert!(!fake.launch.is_hand_member("s-dev"));
    assert_eq!(fake.launch.handle_for_session("s-dev"), None);
}

#[tokio::test(start_paused = true)]
async fn a_staged_launch_not_bound_yet_is_not_joined() {
    let fake = FakeHandChat::new();
    fake.launch.stage_agent_launch(
        "s-dev",
        StagedAgentLaunch {
            resume: None,
            agent_revision: "r".into(),
            queue_role: None,
            settings: None,
            capture_raw_terminal: false,
            cwd: None,
            binary: None,
            facts: None,
        },
    );
    let host = host_of(&fake);
    let _connection = fake.connect(&host, "s-dev");
    join_hand_chat_with(&host, "s-dev", Some("claude-code")).await;
    assert!(fake.calls().is_empty());
    assert!(!fake.launch.is_hand_member("s-dev"));
    assert_eq!(fake.launch.handle_for_session("s-dev"), None);
}

#[tokio::test(start_paused = true)]
async fn a_member_leaves_once_its_grace_after_the_last_drop_ends() {
    let fake = FakeHandChat::new();
    let host = host_of(&fake);
    let connection = fake.connect(&host, "s-1");
    join_hand_chat_with(&host, "s-1", Some("claude-code")).await;
    drop(connection);
    wait(2).await;
    assert!(fake.launch.is_hand_member("s-1"), "inside the grace");
    wait(2).await;
    assert!(!fake.launch.is_hand_member("s-1"));
    assert_eq!(
        fake.calls()[3..],
        [
            format!("tags s-1 {LEFT_TAG}"),
            "story:story-a Session Claude left.".to_string(),
        ]
    );
    wait(60).await;
    assert_eq!(fake.calls().len(), 5, "one left row");
}

#[tokio::test(start_paused = true)]
async fn a_reconnect_inside_the_grace_keeps_the_member_and_a_stale_timer_leaves_once() {
    let fake = FakeHandChat::new();
    let host = host_of(&fake);
    let connection = fake.connect(&host, "s-1");
    join_hand_chat_with(&host, "s-1", Some("claude-code")).await;
    drop(connection);
    wait(1).await;
    let back = fake.connect(&host, "s-1");
    wait(10).await;
    assert!(fake.launch.is_hand_member("s-1"), "a `/mcp` reconnect is no leave");
    // Two drops a second apart: the first timer finds the tab idle too briefly and waits
    // out the rest of its grace; the member leaves once.
    drop(back);
    let again = fake.connect(&host, "s-1");
    wait(1).await;
    drop(again);
    wait(2).await;
    assert!(fake.launch.is_hand_member("s-1"), "the newest drop's grace still runs");
    wait(2).await;
    assert!(!fake.launch.is_hand_member("s-1"));
    wait(60).await;
    let left: Vec<_> = fake.calls().into_iter().filter(|c| c.ends_with("left.")).collect();
    assert_eq!(left.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_reconnect_while_the_tab_is_asked_keeps_the_member() {
    let fake = FakeHandChat::new();
    let host = host_of(&fake);
    let connection = fake.connect(&host, "s-1");
    join_hand_chat_with(&host, "s-1", Some("claude-code")).await;
    let reconnect = Arc::new(std::sync::Mutex::new(None));
    *fake.during_ask.lock().unwrap() = Some(Box::new({
        let (fake, host, reconnect) = (fake.clone(), host.clone(), reconnect.clone());
        move || *reconnect.lock().unwrap() = Some(fake.connect(&host, "s-1"))
    }));
    drop(connection);
    wait(10).await;
    assert!(reconnect.lock().unwrap().is_some(), "the tab was asked");
    assert!(fake.launch.is_hand_member("s-1"));
    assert_eq!(fake.calls().len(), 3, "no left row");
}

#[tokio::test(start_paused = true)]
async fn a_join_with_no_connection_left_leaves_after_the_grace() {
    // An arm with no connection, or a bind whose connection dropped (and whose grace
    // ended with no member to leave) before the join finished.
    for connected_first in [false, true] {
        let fake = FakeHandChat::new();
        let host = host_of(&fake);
        if connected_first {
            drop(fake.connect(&host, "s-1"));
            wait(10).await;
        }
        join_hand_chat_with(&host, "s-1", None).await;
        assert!(fake.launch.is_hand_member("s-1"));
        wait(4).await;
        assert!(!fake.launch.is_hand_member("s-1"), "connected_first={connected_first}");
        assert!(fake.calls().last().unwrap().ends_with("Session Agent left."));
    }
}

#[tokio::test(start_paused = true)]
async fn a_tab_that_cannot_be_told_is_asked_again_and_an_exited_one_is_not_left() {
    let fake = FakeHandChat::new();
    let host = host_of(&fake);
    fake.liveness
        .lock()
        .unwrap()
        .extend([Liveness::Unknown, Liveness::Unknown]);
    let connection = fake.connect(&host, "s-1");
    join_hand_chat_with(&host, "s-1", Some("claude-code")).await;
    drop(connection);
    wait(4).await;
    assert!(fake.launch.is_hand_member("s-1"), "unknown: no leave yet");
    wait(4).await;
    assert!(!fake.launch.is_hand_member("s-1"), "asked again until known");

    let fake = FakeHandChat::new();
    let host = host_of(&fake);
    fake.liveness.lock().unwrap().push_back(Liveness::Known(false));
    let connection = fake.connect(&host, "s-1");
    join_hand_chat_with(&host, "s-1", Some("claude-code")).await;
    drop(connection);
    wait(60).await;
    assert!(fake.launch.is_hand_member("s-1"), "an exited tab is the release's");
    assert_eq!(fake.calls().len(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_restored_member_leaves_unless_its_cli_reconnects_after_the_restart() {
    let fake = FakeHandChat::new();
    let host = host_of(&fake);
    for session in ["s-gone", "s-back"] {
        hand_tab(&fake.launch, session);
        join(&fake.launch, session, "Claude").unwrap();
    }
    leave_restored_members(&host);
    wait(30).await;
    let _back = fake.connect(&host, "s-back");
    wait(RESTORE_WAIT.as_secs()).await;
    assert!(!fake.launch.is_hand_member("s-gone"));
    assert!(fake.launch.is_hand_member("s-back"));
    assert_eq!(
        fake.calls(),
        [
            format!("tags s-gone {LEFT_TAG}"),
            "story:story-a Session Claude left.".to_string(),
        ]
    );
}
