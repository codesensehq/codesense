// SPDX-License-Identifier: MIT
use std::path::PathBuf;
use std::sync::Mutex;

use super::*;
use crate::commands::agent_inbox::{KnownSession, KnownSessions};
use crate::mcp::session_list::SessionState;
use crate::session_usage::agent_record::ThreadSession;
use crate::weft::inbox;
use crate::weft::role_state::RoleDeliveryState;

const ORG: &str = "acme";

/// Two sessions in team `default` (also the active team): H1 (session S1, "Manager")
/// runs saved Agent `acme/default/reviewer`; H2 (session S2, "Sprint 1") runs nothing.
/// Team `alias` resolves to `default`'s store; team `broken`'s store is a directory,
/// which cannot be opened.
struct FakeHost {
    dir: tempfile::TempDir,
    changed: Mutex<u32>,
    events: Mutex<Vec<crate::live_hub::inbox_events::InboxEvent>>,
    /// Every `(team, role, message id)` queued for a role, in order.
    queued: Mutex<Vec<(String, String, i64)>>,
    /// When set, listing the synced teams fails.
    synced_fails: std::sync::atomic::AtomicBool,
    /// When set, resolving the active team fails.
    active_fails: std::sync::atomic::AtomicBool,
    /// When set, the synced teams listed instead of the usual three.
    synced_only: Mutex<Option<Vec<&'static str>>>,
    remote: super::super::dashboard_launch::DashboardLaunchState,
    remote_online: std::sync::atomic::AtomicBool,
    projected: Mutex<Option<InboxView>>,
    /// How many times a read asked for the projected inbox view.
    projected_reads: std::sync::atomic::AtomicU32,
    /// How many times a read resolved a team's store: a read of its rows goes through it.
    store_reads: std::sync::atomic::AtomicU32,
    /// When set, the count the host's projection answers for `needs_you_count`.
    needs_you: Mutex<Option<u32>>,
    role_dirs: Mutex<std::collections::HashMap<String, PathBuf>>,
    /// The saved agent and story each handle was launched with (`launch_thread`).
    threads: Mutex<std::collections::HashMap<String, (String, Option<String>)>>,
    /// What the usage store recorded per thread (`thread_sessions`), keyed `agent|story`.
    recorded: Mutex<std::collections::HashMap<String, Vec<ThreadSession>>>,
    /// Listed sessions' `(running, ended)` in place of running and not ended.
    states: Mutex<std::collections::HashMap<String, (bool, bool)>>,
}

impl FakeHost {
    fn new() -> Arc<Self> {
        Arc::new(FakeHost {
            dir: tempfile::tempdir().unwrap(),
            projected: Mutex::default(),
            projected_reads: Default::default(),
            store_reads: Default::default(),
            needs_you: Mutex::default(),
            role_dirs: Mutex::default(),
            threads: Mutex::default(),
            recorded: Mutex::default(),
            states: Mutex::default(),
            changed: Mutex::default(),
            events: Mutex::default(),
            queued: Mutex::default(),
            synced_fails: Default::default(),
            active_fails: Default::default(),
            synced_only: Mutex::default(),
            remote: super::super::dashboard_launch::DashboardLaunchState::new(4),
            remote_online: std::sync::atomic::AtomicBool::new(true),
        })
    }

    fn store(&self, team: &str) -> WeftStore {
        WeftStore::open(self.path(team)).unwrap()
    }

    fn path(&self, team: &str) -> PathBuf {
        self.dir.path().join(team).join("weft.sqlite3")
    }
}

#[async_trait::async_trait]
impl InboxHost for FakeHost {
    fn needs_you_count(&self, team: &LaunchTeam) -> Option<Result<u32, String>> {
        (team.team == "default")
            .then(|| *self.needs_you.lock().unwrap())
            .flatten()
            .map(Ok)
    }
    fn projected_inbox(&self, team: &LaunchTeam) -> Option<Result<InboxView, String>> {
        self.projected_reads
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if team.team != "default" {
            return None;
        }
        self.projected.lock().unwrap().clone().map(Ok)
    }
    async fn role_configs(
        &self,
        team: &LaunchTeam,
    ) -> Result<Vec<crate::queue_roles::RoleConfig>, String> {
        self.role_configs_for(team, &Default::default()).await
    }

    async fn role_configs_for(
        &self,
        team: &LaunchTeam,
        scope: &crate::context_repo::caller_scope::CallerScope,
    ) -> Result<Vec<crate::queue_roles::RoleConfig>, String> {
        let dir = self
            .role_dirs
            .lock()
            .unwrap()
            .get(&team.team)
            .cloned()
            .unwrap_or_else(|| self.dir.path().join(&team.team));
        crate::queue_roles::list_for(&dir, scope)
    }

    async fn team_store(&self, team: &LaunchTeam) -> Result<PathBuf, String> {
        self.store_reads
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if team.org != ORG {
            return Err(format!("unknown team {}:{}", team.org, team.team));
        }
        match team.team.as_str() {
            "default" | "design" => Ok(self.path(&team.team)),
            "alias" => Ok(self.path("default")),
            "broken" => {
                let path = self.path("broken");
                std::fs::create_dir_all(&path).unwrap();
                Ok(path)
            }
            _ => Err(format!("unknown team {}:{}", team.org, team.team)),
        }
    }
    async fn active_team(&self) -> Result<LaunchTeam, String> {
        if self.active_fails.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("no active team".into());
        }
        Ok(team("default"))
    }
    fn launch_team(&self, handle: &str) -> Option<LaunchTeam> {
        if let Some(team) = self.remote.launch_team(handle) {
            return Some(team);
        }
        match handle {
            "H1" | "H2" => Some(team("default")),
            "H3" => Some(team("design")),
            // A session launched in another org than the active one.
            "H9" => Some(LaunchTeam {
                org: "beta".into(),
                team: "default".into(),
            }),
            _ => None,
        }
    }
    fn handle_for_session(&self, session_id: &str) -> Option<String> {
        match session_id {
            "S1" => Some("H1".into()),
            "S2" => Some("H2".into()),
            "S3" => Some("H3".into()),
            "S9" => Some("H9".into()),
            _ => self.remote.remote_handle_for_session(session_id),
        }
    }
    fn has_handle(&self, handle: &str) -> bool {
        matches!(handle, "H1" | "H2" | "H3") || self.remote.remote_shell_by_handle(handle).is_some()
    }
    fn display_name(&self, handle: &str) -> Option<String> {
        match handle {
            "H1" => Some("Manager".into()),
            "H2" => Some("Sprint 1".into()),
            _ => None,
        }
    }
    fn inbox_changed(&self, _changes: &[(LaunchTeam, Vec<i64>)]) {
        *self.changed.lock().unwrap() += 1;
    }
    fn inbox_event(&self, event: crate::live_hub::inbox_events::InboxEvent) {
        self.events.lock().unwrap().push(event);
        self.inbox_changed(&[]);
    }
    fn role_message_queued(&self, team: &LaunchTeam, role: &str, message_id: i64, _sender: &str) {
        self.queued
            .lock()
            .unwrap()
            .push((team.team.clone(), role.to_string(), message_id));
    }
    async fn synced_teams(&self) -> Result<Vec<LaunchTeam>, String> {
        if self.synced_fails.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("contexts unreadable".into());
        }
        if let Some(only) = self.synced_only.lock().unwrap().clone() {
            return Ok(only.into_iter().map(team).collect());
        }
        // `missing` is synced but its inbox was never written: it is skipped, not created.
        Ok(vec![team("default"), team("design"), team("missing")])
    }
    async fn launch_thread(&self, handle: &str) -> Option<(String, Option<String>)> {
        self.threads.lock().unwrap().get(handle).cloned()
    }
    async fn thread_sessions(
        &self,
        thread: &crate::weft::pins::ThreadKey,
    ) -> Result<Vec<ThreadSession>, String> {
        let key = format!("{}|{}", thread.agent_id, thread.story_id);
        Ok(self.recorded.lock().unwrap().get(&key).cloned().unwrap_or_default())
    }
    async fn sessions(&self) -> Result<KnownSessions, String> {
        let states = self.states.lock().unwrap().clone();
        let session = |handle: &str, session: &str, name: &str| {
            let (running, ended) = states.get(handle).copied().unwrap_or((true, false));
            KnownSession {
                handle: handle.into(),
                session: Some(session.into()),
                name: name.into(),
                running,
                ended,
            }
        };
        let mut sessions = vec![
            session("H1", "S1", "Manager"),
            session("H2", "S2", "Sprint 1"),
            session("H3", "S3", "H3"),
        ];
        sessions.extend(
            self.remote
                .remote_shells_on_machine("test-box")
                .into_iter()
                .map(|record| KnownSession {
                    handle: record.handle,
                    session: Some(record.target.session.as_str().to_string()),
                    name: "Remote worker".into(),
                    running: self.remote_online.load(std::sync::atomic::Ordering::SeqCst),
                    ended: false,
                }),
        );
        Ok(KnownSessions::new(sessions))
    }
}

fn team(name: &str) -> LaunchTeam {
    LaunchTeam {
        org: ORG.into(),
        team: name.into(),
    }
}

const REVIEWER: &str = "acme/default/reviewer";

fn row(handle: &str, name: &str, agent: Option<&str>) -> SessionListRow {
    SessionListRow {
        id: handle.to_string(),
        team: None,
        queue_role: None,
        role_join_error: None,
        chat_workspace_id: None,
        group_unread: 0,
        group_read_id: 0,
        handle: handle.into(),
        display_name: name.into(),
        state: SessionState::Idle,
        launched_by: None,
        story: None,
        workspace: None,
        role: None,
        avatar: None,
        persona: None,
        agent: agent.map(String::from),
        machine_id: None,
        workspace_handle: None,
        machine: Some("This Mac".into()),
        unread: Some(0),
        oldest_unread_at: None,
        mail_notice: None,
        notified_at: None,
        subagents: 0,
        inbox_waiter: Default::default(),
        held: None,
        progress: None,
        launch_telemetry: None,
        release_qualified: None,
        release_note: None,
        deadline_at_ms: None,
        expiring: false,
        session: None,
        failed: false,
        crashed: false,
    }
}

fn listed() -> Vec<SessionListRow> {
    vec![
        row("H1", "Manager", Some(REVIEWER)),
        row("H2", "Sprint 1", None),
    ]
}

fn insert(store: &WeftStore, from: &str, to: &str, text: &str, reply: Option<i64>) -> i64 {
    inbox::inbox_insert(store, from, to, text, reply, None, None, None, None).unwrap()
}

fn ids(view: &InboxView) -> Vec<i64> {
    view.messages.iter().map(|m| m.message_id).collect()
}

#[tokio::test]
async fn listing_the_inbox_marks_nothing_read() {
    let host = FakeHost::new();
    let store = host.store("default");
    let to_human = insert(&store, "H1", HUMAN, "need you", None);
    let to_h2 = insert(&store, "H1", "H2", "hi sprint", None);
    let default = team("default");

    for _ in 0..2 {
        let all = inbox(
            &*host,
            &default,
            &InboxQuery {
                scope: Some(InboxScope::All),
                ..Default::default()
            },
            &listed(),
        )
        .await
        .unwrap();
        assert_eq!(ids(&all), vec![to_h2, to_human]);
        assert!(all.messages.iter().all(|m| m.unread));
        assert_eq!(all.human_unread, 1);
    }
    // The session's own unread mail is still there for read_messages to drain.
    assert_eq!(inbox::inbox_unread(&store, "H2").unwrap().count, 1);
    assert_eq!(
        *host.changed.lock().unwrap(),
        0,
        "a read announces no change"
    );
}

#[tokio::test]
async fn the_inbox_filters_by_scope_agent_session_and_role() {
    let host = FakeHost::new();
    let store = host.store("default");
    let to_human = insert(&store, "H1", HUMAN, "from the reviewer", None);
    let to_h2 = insert(&store, HUMAN, "H2", "for sprint 1", None);
    let (to_role, _) = crate::weft::role_inbox::send_role_message_commit(
        &store,
        HUMAN,
        REVIEWER,
        "please review",
        None,
        None,
        None,
        "",
        1,
        None,
        None,
        None,
    )
    .unwrap();
    let to_foreman = insert(&store, "H2", "foreman", "status", None);
    let reply = insert(&store, "H1", HUMAN, "on it", Some(to_role));
    let default = team("default");
    let list = |query: InboxQuery| {
        let host = host.clone();
        let default = default.clone();
        async move { inbox(&*host, &default, &query, &listed()).await.unwrap() }
    };

    // No filter: the human's inbox.
    assert_eq!(
        ids(&list(InboxQuery::default()).await),
        vec![reply, to_human]
    );
    // to-agents: everything not to the human.
    let agents = list(InboxQuery {
        scope: Some(InboxScope::ToAgents),
        ..Default::default()
    })
    .await;
    assert_eq!(ids(&agents), vec![to_foreman, to_role, to_h2]);
    // An agent: its role inbox, its running instance H1, and replies under them; the
    // default scope widens to all.
    let reviewer = list(InboxQuery {
        agent_id: Some(REVIEWER.into()),
        ..Default::default()
    })
    .await;
    assert_eq!(ids(&reviewer), vec![reply, to_role, to_human]);
    // A session, by its session id.
    let h2 = list(InboxQuery {
        session_id: Some("S2".into()),
        ..Default::default()
    })
    .await;
    assert_eq!(ids(&h2), vec![to_foreman, to_h2]);
    // A session no launch handle maps (a hand-opened tab, by its session id) and a
    // remote tab's handle: both directions are listed under the id itself.
    for unmapped in ["shell-hand-1", "remote-tab-xyz"] {
        let sent = insert(&store, unmapped, HUMAN, "from the tab", None);
        let received = insert(&store, HUMAN, unmapped, "to the tab", None);
        let view = list(InboxQuery {
            session_id: Some(unmapped.into()),
            ..Default::default()
        })
        .await;
        assert_eq!(ids(&view), vec![received, sent], "{unmapped}");
    }
    // A role.
    let foreman = list(InboxQuery {
        role: Some("foreman".into()),
        ..Default::default()
    })
    .await;
    assert_eq!(ids(&foreman), vec![to_foreman]);
    // The Reply-To spelling of a role reads the same queue.
    let prefixed = list(InboxQuery {
        role: Some(" role:foreman ".into()),
        ..Default::default()
    })
    .await;
    assert_eq!(ids(&prefixed), vec![to_foreman]);
    // A role that is only the prefix names no queue: nothing, not every message.
    for empty in ["role:", " role: "] {
        let view = list(InboxQuery {
            role: Some(empty.into()),
            ..Default::default()
        })
        .await;
        assert_eq!(ids(&view), Vec::<i64>::new(), "{empty:?}");
    }
    // The role message carries its delivery; a limit keeps the newest.
    let newest = list(InboxQuery {
        agent_id: Some(REVIEWER.into()),
        limit: Some(2),
        ..Default::default()
    })
    .await;
    assert_eq!(ids(&newest), vec![reply, to_role]);
    let queued = newest.messages[1].delivery.as_ref().unwrap();
    assert_eq!(queued.state, inbox::InboxDeliveryState::Queued);
}

#[tokio::test]
async fn role_state_names_the_role_its_instances_and_senders() {
    let host = FakeHost::new();
    let store = host.store("default");
    crate::weft::role_inbox::send_role_message_commit(
        &store,
        "H2",
        REVIEWER,
        "look at this",
        None,
        None,
        None,
        "",
        1,
        None,
        None,
        None,
    )
    .unwrap();
    let now = chrono::Utc::now().timestamp();
    let reg = crate::weft::role_inbox::register_role(&store, REVIEWER, "S1", now).unwrap();
    crate::weft::role_inbox::claim_role_messages(&store, REVIEWER, "S1", reg.generation, 1, now)
        .unwrap();

    let names = Names::from_sessions(&listed());
    crate::queue_roles::save(
        &host.dir.path().join("default"),
        crate::queue_roles::RoleConfig {
            id: REVIEWER.into(),
            name: "Reviewer".into(),
            icon: None,
            default_handler: None,
            scope: None,
            created_at: None,
            note: None,
            takers: None,
            persona: None,
        },
    )
    .unwrap();
    let view = roles(&*host, &team("default"), None, None, &names)
        .await
        .unwrap();
    assert_eq!(view.roles.len(), 1);
    let q = &view.roles[0];
    assert_eq!(q.role, REVIEWER);
    assert_eq!(q.role_name.as_deref(), Some("Reviewer"));
    assert_eq!(q.registrations[0].instance_name.as_deref(), Some("Manager"));
    assert!(q.registrations[0].live);
    let d = &q.deliveries[0];
    assert_eq!(d.state, RoleDeliveryState::Claimed);
    assert_eq!(d.from_name.as_deref(), Some("Sprint 1"));
    assert_eq!(d.claim_owner.as_deref(), Some("S1"));
    assert_eq!(d.claim_owner_name.as_deref(), Some("Manager"));
    assert_eq!(q.counts.claimed, 1);

    // The serialized shape is what the bridge and the MCP tool both return.
    let json = serde_json::to_value(&view).unwrap();
    let role = &json["roles"][0];
    assert_eq!(role["roleName"], "Reviewer");
    assert_eq!(role["registrations"][0]["instanceName"], "Manager");
    assert_eq!(role["deliveries"][0]["state"], "claimed");
    assert!(role["deliveries"][0]["claimExpiresAtMs"].is_i64());
}

#[tokio::test]
async fn a_human_send_echoes_its_client_id_on_the_send_and_the_re_read() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let default = team("default");
    let send = |to: &'static str, text: &'static str, id: Option<&'static str>| {
        let (port, default) = (port.clone(), default.clone());
        async move {
            send_as_human_keyed(
                &port, &default, to, text, None, None, None, None, None, None, None, id,
            )
            .await
            .unwrap()
        }
    };

    let named = send("S2", "hello", Some(" c-1 ")).await;
    let HumanSendResult::Sent { message_id, .. } = named else {
        panic!("expected a send, got {named:?}");
    };
    let unnamed = send("S2", "again", None).await;
    let HumanSendResult::Sent {
        message_id: unnamed_id,
        ..
    } = unnamed
    else {
        panic!("expected a send, got {unnamed:?}");
    };

    // The re-read names the first message by its id, and the second by none.
    let view = session_inbox(&*host, "H2").await.unwrap();
    let id_of = |m: i64| {
        view.messages
            .iter()
            .find(|row| row.id == m)
            .unwrap()
            .client_id
            .clone()
    };
    assert_eq!(id_of(message_id).as_deref(), Some("c-1"));
    assert_eq!(id_of(unnamed_id), None);
    let json = serde_json::to_value(&view.messages).unwrap();
    assert!(json
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["id"] == message_id && m["clientId"] == "c-1"));
    assert!(json
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["id"] == unnamed_id && m.get("clientId").is_none()));

    // A repeat under the same id and text replays the first message: a retry cannot double.
    let replay = send("S2", "hello", Some("c-1")).await;
    assert_eq!(replay, HumanSendResult::Sent { message_id, delivery_id: None });

    // A role queue stores and replays under the id too.
    let role = send(REVIEWER, "review please", Some("c-2")).await;
    let HumanSendResult::Sent {
        message_id: role_id,
        delivery_id: Some(delivery),
    } = role
    else {
        panic!("expected a role send, got {role:?}");
    };
    let again = send(REVIEWER, "review please", Some("c-2")).await;
    assert_eq!(
        again,
        HumanSendResult::Sent {
            message_id: role_id,
            delivery_id: Some(delivery)
        }
    );
    let ids = crate::weft::inbox::human_client_ids(&host.store("default")).unwrap();
    assert_eq!(ids.get(&role_id).map(String::as_str), Some("c-2"));

    // The app's reply carries the echo beside the result's own fields, only for a stored send.
    let reply = serde_json::to_value(HumanSendReply::new(named, Some("c-1".into()))).unwrap();
    assert_eq!(reply["status"], "sent");
    assert_eq!(reply["messageId"], message_id);
    assert_eq!(reply["clientId"], "c-1");
    let bare = serde_json::to_value(HumanSendReply::new(unnamed, None)).unwrap();
    assert!(bare.get("clientId").is_none());
    let refused = HumanSendResult::Invalid {
        message: "no".into(),
    };
    let refused = serde_json::to_value(HumanSendReply::new(refused, Some("c-3".into()))).unwrap();
    assert!(refused.get("clientId").is_none());
}

#[tokio::test]
async fn the_human_sends_to_a_session_or_to_a_role() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let default = team("default");

    // A stale selected team must fail before delivery, even to a live session.
    for to in ["@S2", REVIEWER] {
        let error = send_as_human(
            &port,
            &team("removed"),
            to,
            "hello",
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(error, "unknown team acme:removed");
        assert!(!host.path("default").exists());
        assert!(!host.path("removed").exists());
        assert_eq!(*host.changed.lock().unwrap(), 0);
        assert!(host.queued.lock().unwrap().is_empty());
    }

    // A session handle (or its session id): plain mail to that session, no delivery.
    let to_session = send_as_human(
        &port,
        &default,
        "S2",
        "hello",
        Some(MessageContentType::Html),
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let HumanSendResult::Sent {
        message_id,
        delivery_id: None,
    } = to_session
    else {
        panic!("expected a plain send, got {to_session:?}");
    };
    let stored = inbox::inbox_get(&host.store("default"), message_id)
        .unwrap()
        .unwrap();
    assert_eq!((stored.from.as_str(), stored.to.as_str()), (HUMAN, "H2"));
    assert_eq!(stored.content_type, Some(MessageContentType::Html));

    // Anything else is a role: queued as a pending delivery in the named team.
    let to_role = send_as_human(
        &port,
        &default,
        REVIEWER,
        "review please",
        None,
        Some(MessageOnClick::ShowMessage),
        Some(" docs/plan.md ".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let HumanSendResult::Sent {
        delivery_id: Some(_),
        message_id,
    } = to_role
    else {
        panic!("expected a role delivery, got {to_role:?}");
    };
    let stored = inbox::inbox_get(&host.store("default"), message_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.from, HUMAN);
    assert_eq!(stored.primary_file.as_deref(), Some("docs/plan.md"));
    let queues =
        crate::weft::role_state::role_state_read(&host.store("default"), Some(REVIEWER), 0, 5)
            .unwrap();
    assert_eq!(queues[0].counts.pending, 1);
    // The watchers of role queues hear of it; a plain send to a session is not queued.
    assert_eq!(
        *host.queued.lock().unwrap(),
        vec![("default".to_string(), REVIEWER.to_string(), message_id)]
    );

    // A summary rides along to a role and shows in the read model.
    let summarized = send_as_human(
        &port,
        &default,
        REVIEWER,
        "<h1>Plan</h1>",
        Some(MessageContentType::Html),
        None,
        None,
        None,
        None,
        Some("Review the plan"),
    )
    .await
    .unwrap();
    let HumanSendResult::Sent {
        delivery_id: Some(_),
        message_id,
    } = summarized
    else {
        panic!("expected a role delivery, got {summarized:?}");
    };
    let stored = inbox::inbox_get(&host.store("default"), message_id)
        .unwrap()
        .unwrap();
    assert_eq!(stored.summary.as_deref(), Some("Review the plan"));
    let view = inbox(
        &*host,
        &default,
        &InboxQuery {
            role: Some(REVIEWER.into()),
            ..Default::default()
        },
        &listed(),
    )
    .await
    .unwrap();
    let row = view
        .messages
        .iter()
        .find(|m| m.message_id == message_id)
        .unwrap();
    assert_eq!(row.summary.as_deref(), Some("Review the plan"));

    // Blank text and no recipient are refused, never stored.
    for (to, text) in [(REVIEWER, "  "), ("H1", ""), ("  ", "hi")] {
        let refused = send_as_human(
            &port, &default, to, text, None, None, None, None, None, None,
        )
        .await
        .unwrap();
        assert!(
            matches!(refused, HumanSendResult::Invalid { .. }),
            "{to:?}/{text:?} → {refused:?}"
        );
    }
}

#[tokio::test]
async fn the_humans_send_carries_a_reply_to_and_the_read_model_shows_it() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let default = team("default");
    // To a session, replies to the role queue; to a role, replies to a running session.
    let mut sent = Vec::new();
    for (to, reply_to) in [("H2", "role:manager"), (REVIEWER, "S1")] {
        let result = send_as_human(
            &port,
            &default,
            to,
            "brief",
            None,
            None,
            None,
            None,
            Some(reply_to),
            None,
        )
        .await
        .unwrap();
        let HumanSendResult::Sent { message_id, .. } = result else {
            panic!("expected sent, got {result:?}");
        };
        sent.push(message_id);
    }
    let view = inbox(
        &*host,
        &default,
        &InboxQuery {
            scope: Some(InboxScope::All),
            ..Default::default()
        },
        &listed(),
    )
    .await
    .unwrap();
    let row = |id: i64| view.messages.iter().find(|m| m.message_id == id).unwrap();
    assert_eq!(row(sent[0]).reply_to.as_deref(), Some("role:manager"));
    assert_eq!(row(sent[1]).reply_to.as_deref(), Some("H1"));
    assert_eq!(row(sent[1]).reply_to_name.as_deref(), Some("Manager"));
    let wire = serde_json::to_value(&view).unwrap();
    assert!(wire["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["replyTo"] == "role:manager"));

    // A replyTo nobody runs is refused, never stored.
    let refused = send_as_human(
        &port,
        &default,
        "H2",
        "x",
        None,
        None,
        None,
        None,
        Some("ghost"),
        None,
    )
    .await
    .unwrap();
    assert!(
        matches!(refused, HumanSendResult::Invalid { .. }),
        "{refused:?}"
    );
}

#[tokio::test]
async fn a_read_acts_on_the_named_team_then_the_sessions_then_the_active_one() {
    let host = FakeHost::new();
    let named = resolve_team(
        &*host,
        Some(InboxTeam {
            org: ORG.into(),
            team: "design".into(),
        }),
        Some("S1"),
    )
    .await
    .unwrap();
    assert_eq!(named, team("design"));
    assert_eq!(
        resolve_team(&*host, None, Some("S3")).await.unwrap(),
        team("design")
    );
    assert_eq!(
        resolve_team(&*host, None, Some("H3")).await.unwrap(),
        team("design")
    );
    assert_eq!(
        resolve_team(&*host, None, Some("unknown")).await.unwrap(),
        team("default")
    );
    assert_eq!(
        resolve_team(&*host, None, None).await.unwrap(),
        team("default")
    );
}

#[test]
fn a_context_repo_call_acts_on_the_callers_org_not_the_one_on_screen() {
    let host = FakeHost::new();
    // The app shows `acme`; the agent in session S9 works in `beta`.
    assert_eq!(
        caller_org(&*host, None, Some("S9"), None, None).unwrap(),
        Some("beta".to_string())
    );
    assert_eq!(
        caller_org(&*host, None, None, Some("S9"), None).unwrap(),
        Some("beta".to_string())
    );
    // A named org wins; a remote tab's own org applies when nothing else names one.
    assert_eq!(
        caller_org(&*host, Some("gamma"), Some("S9"), None, None).unwrap(),
        Some("gamma".to_string())
    );
    assert_eq!(
        caller_org(&*host, None, None, Some("unknown"), Some("beta")).unwrap(),
        Some("beta".to_string())
    );
    // A session named but unknown is refused rather than written to the org on screen.
    assert!(caller_org(&*host, None, Some("nope"), None, None).is_err());
    // Nothing names an org: the active one applies.
    assert_eq!(
        caller_org(&*host, None, Some("  "), None, None).unwrap(),
        None
    );
}

#[test]
fn an_inbox_query_takes_both_spellings() {
    let camel: InboxQuery = serde_json::from_value(serde_json::json!({
        "scope": "to-agents", "agentId": "a", "sessionId": "s", "role": "r", "limit": 3
    }))
    .unwrap();
    let snake: InboxQuery = serde_json::from_value(serde_json::json!({
        "agent_id": "a", "session_id": "s"
    }))
    .unwrap();
    assert!(matches!(camel.scope, Some(InboxScope::ToAgents)));
    assert_eq!(camel.agent_id.as_deref(), Some("a"));
    assert_eq!(camel.limit, Some(3));
    assert_eq!(snake.agent_id.as_deref(), Some("a"));
    assert_eq!(snake.session_id.as_deref(), Some("s"));
}

#[test]
fn instances_are_the_sessions_running_the_agent() {
    let found = instances_of(&listed(), REVIEWER);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].handle, "H1");
    assert!(instances_of(&listed(), "builtin/claude").is_empty());
}

#[tokio::test]
async fn a_hash_names_a_role_and_an_at_names_a_session() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let default = team("default");
    let store = host.store("default");
    let asked = insert(&store, "H1", HUMAN, "which way?", None);

    // `#H2` is the role queue named H2, even though a session answers to that name.
    let to_role = send_as_human(
        &port,
        &default,
        "#reviewer",
        "left",
        None,
        None,
        None,
        Some(asked),
        None,
        None,
    )
    .await
    .unwrap();
    let HumanSendResult::Sent {
        message_id: role_msg,
        delivery_id: Some(_),
    } = to_role
    else {
        panic!("expected a role delivery, got {to_role:?}");
    };
    let stored = inbox::inbox_get(&store, role_msg).unwrap().unwrap();
    assert_eq!(stored.to, "reviewer");
    assert_eq!(stored.in_reply_to, Some(asked));
    assert_eq!(
        stored.in_reply_to_team,
        Some(inbox::InboxReplyTeam {
            org: ORG.into(),
            team: "default".into()
        })
    );
    // Answering marks the question read for the human.
    assert!(inbox::inbox_get(&store, asked)
        .unwrap()
        .unwrap()
        .read_at_ms
        .is_some());

    // Only the reviewer queue holds it: no foreman (or any other) delivery.
    let queues = crate::weft::role_state::role_state_read(&store, None, 0, 5).unwrap();
    assert_eq!(
        queues.iter().map(|q| q.role.as_str()).collect::<Vec<_>>(),
        vec!["reviewer"]
    );

    let to_h2 = send_as_human(
        &port,
        &default,
        "#H2",
        "role, not session",
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert!(matches!(
        to_h2,
        HumanSendResult::Sent {
            delivery_id: Some(_),
            ..
        }
    ));

    // `@S2` is the session, never a role.
    let to_session = send_as_human(
        &port, &default, "@S2", "hi", None, None, None, None, None, None,
    )
    .await
    .unwrap();
    let HumanSendResult::Sent {
        message_id,
        delivery_id: None,
    } = to_session
    else {
        panic!("expected a plain send, got {to_session:?}");
    };
    assert_eq!(
        inbox::inbox_get(&store, message_id).unwrap().unwrap().to,
        "H2"
    );
    // An `@` naming nobody is refused rather than queued for a role.
    let nobody = send_as_human(
        &port, &default, "@ghost", "hi", None, None, None, None, None, None,
    )
    .await
    .unwrap();
    assert!(matches!(nobody, HumanSendResult::Invalid { .. }));

    // `#role:x` and a bare `role:x` (the Reply-To spelling) name the role `x`.
    for to in ["#role:reviewer", "role:reviewer"] {
        let sent = send_as_human(
            &port, &default, to, "spelled", None, None, None, None, None, None,
        )
        .await
        .unwrap();
        let HumanSendResult::Sent {
            message_id,
            delivery_id: Some(_),
        } = sent
        else {
            panic!("expected a role delivery for {to}, got {sent:?}");
        };
        assert_eq!(
            inbox::inbox_get(&store, message_id).unwrap().unwrap().to,
            "reviewer"
        );
    }
    // `#human` is not a role queue: the human's own send would come back as its mail.
    for spelled in ["#human", "#Human", "role:HUMAN"] {
        let to_human = send_as_human(
            &port, &default, spelled, "me", None, None, None, None, None, None,
        )
        .await
        .unwrap();
        assert!(
            matches!(to_human, HumanSendResult::Invalid { .. }),
            "{spelled}"
        );
    }
}

#[tokio::test]
async fn a_session_inbox_has_what_it_sent_received_and_its_roles_hold() {
    use crate::weft::role_inbox::{claim_role_messages, register_role, send_role_message_commit};
    let host = FakeHost::new();
    let default = host.store("default");
    let design = host.store("design");
    let now = chrono::Utc::now().timestamp();

    let sent = insert(&default, "H1", HUMAN, "status: green", None);
    let received = insert(&default, HUMAN, "H1", "thanks", Some(sent));
    let typed = inbox::inbox_insert_terminal(&default, "H2", "H1", "run the tests").unwrap();
    let unrelated = insert(&default, "H2", HUMAN, "not about H1", None);
    // Mail for H1 that lives in another team's inbox.
    let elsewhere = insert(&design, "H3", "H1", "from design", None);
    // H1 holds the reviewer role in design: its queue is part of H1's conversation,
    // and reading the conversation claims nothing.
    register_role(&design, "reviewer", "S1", now).unwrap();
    let (queued, _) = send_role_message_commit(
        &design,
        HUMAN,
        "reviewer",
        "review #4",
        None,
        None,
        None,
        "",
        now,
        None,
        None,
        None,
    )
    .unwrap();
    let (other_role, _) = send_role_message_commit(
        &design, HUMAN, "qa", "qa only", None, None, None, "", now, None, None, None,
    )
    .unwrap();

    // Asked by its tab session id, answered for its handle.
    let view = session_inbox(&*host, "S1").await.unwrap();
    assert_eq!(view.handle, "H1");
    assert_eq!(view.roles, vec!["reviewer".to_string()]);
    // Ids are only unique within one team's inbox.
    let got: Vec<(String, i64)> = view
        .messages
        .iter()
        .map(|m| (m.team.team.clone(), m.id))
        .collect();
    let at = |t: &str, id: i64| (t.to_string(), id);
    for key in [
        at("default", sent),
        at("default", received),
        at("default", typed),
        at("design", elsewhere),
        at("design", queued),
    ] {
        assert!(got.contains(&key), "message {key:?} missing from {got:?}");
    }
    assert!(!got.contains(&at("default", unrelated)));
    assert!(!got.contains(&at("design", other_role)));
    assert_eq!(got.len(), 5);
    assert!(
        view.messages
            .windows(2)
            .all(|w| w[0].created_at_ms <= w[1].created_at_ms),
        "oldest first"
    );

    let by = |t: &str, id: i64| {
        view.messages
            .iter()
            .find(|m| m.team.team == t && m.id == id)
            .unwrap()
    };
    let m = by("default", sent);
    assert_eq!((m.from.as_str(), m.from_name.as_str()), ("H1", "Manager"));
    assert_eq!(
        (m.to.as_deref(), m.to_name.as_deref()),
        (Some(HUMAN), Some(HUMAN))
    );
    assert_eq!(m.team.team, "default");
    assert!(m.unread && m.via.is_none() && m.delivery.is_none());
    let m = by("default", typed);
    assert_eq!(m.via.as_deref(), Some("terminal"));
    assert!(!m.unread, "typed text is already in front of its recipient");
    assert_eq!(by("design", elsewhere).from, "H3");
    let m = by("design", queued);
    assert_eq!(
        (m.to.as_deref(), m.to_role.as_deref()),
        (None, Some("reviewer"))
    );
    assert!(m.unread);
    assert_eq!(
        m.delivery,
        Some(ConversationDelivery {
            state: ConversationDeliveryState::Pending,
            claimed_by: None
        })
    );
    let reg = register_role(&design, "reviewer", "S1", now + 1).unwrap();
    assert_eq!(reg.pending_count, 1, "listing claimed nothing");

    // Once H1 claims it (as its tab session S1), the queue row shows who holds it, by
    // handle, and is no longer unread.
    claim_role_messages(&design, "reviewer", "S1", reg.generation, 5, now + 1).unwrap();
    let view = session_inbox(&*host, "H1").await.unwrap();
    let m = view
        .messages
        .iter()
        .find(|m| m.team.team == "design" && m.id == queued)
        .unwrap();
    assert!(!m.unread);
    assert_eq!(
        m.delivery,
        Some(ConversationDelivery {
            state: ConversationDeliveryState::Claimed,
            claimed_by: Some("H1".into())
        })
    );

    // The wire shape the inbox rail reads.
    let json = serde_json::to_value(&view).unwrap();
    let row = json["messages"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == queued && m["team"]["team"] == "design")
        .unwrap()
        .clone();
    for key in [
        "id",
        "team",
        "from",
        "fromName",
        "to",
        "toName",
        "toRole",
        "text",
        "contentType",
        "createdAtMs",
        "inReplyTo",
        "via",
        "unread",
        "delivery",
    ] {
        assert!(row.get(key).is_some(), "missing {key}");
    }
    assert_eq!(
        row["team"],
        serde_json::json!({"org": ORG, "team": "design"})
    );
    assert_eq!(
        row["delivery"],
        serde_json::json!({"state": "claimed", "claimedBy": "H1"})
    );
    assert!(row["to"].is_null() && row["via"].is_null());
    assert!(
        !host.path("missing").exists(),
        "a team never written is not created"
    );
}

#[tokio::test]
async fn a_session_inbox_carries_each_messages_reply_to_and_summary() {
    let host = FakeHost::new();
    let asked = inbox::inbox_insert_with_reply_to(
        &host.store("default"),
        "H1",
        HUMAN,
        "<h1>Which branch?</h1>",
        None,
        None,
        None,
        None,
        Some(MessageContentType::Html),
        Some("role:manager"),
        Some("Which branch?"),
        None,
    )
    .unwrap();
    let view = session_inbox(&*host, "H1").await.unwrap();
    let m = view.messages.iter().find(|m| m.id == asked).unwrap();
    assert_eq!(m.reply_to.as_deref(), Some("role:manager"));
    assert_eq!(m.summary.as_deref(), Some("Which branch?"));
    let wire = serde_json::to_value(m).unwrap();
    assert_eq!(wire["replyTo"], "role:manager");
    assert_eq!(wire["summary"], "Which branch?");
    // A plain message carries neither, as nulls on the wire.
    let plain = insert(&host.store("default"), "H1", HUMAN, "hi", None);
    let view = session_inbox(&*host, "H1").await.unwrap();
    let wire = serde_json::to_value(view.messages.iter().find(|m| m.id == plain).unwrap()).unwrap();
    assert!(wire["replyTo"].is_null() && wire["summary"].is_null());
}

#[tokio::test]
async fn a_hand_started_tab_has_an_empty_inbox_not_an_error() {
    let host = FakeHost::new();
    insert(&host.store("default"), "H1", "H2", "hi", None);
    let view = session_inbox(&*host, "tab-by-hand").await.unwrap();
    assert_eq!(view.handle, "tab-by-hand");
    assert!(view.roles.is_empty() && view.messages.is_empty());
}

#[tokio::test]
async fn the_rollup_covers_every_team_and_each_role_queue() {
    use crate::weft::role_inbox::{register_role, send_role_message_commit};
    let host = FakeHost::new();
    let default = host.store("default");
    let design = host.store("design");
    let now = chrono::Utc::now().timestamp();
    let a = insert(&default, "H1", HUMAN, "one", None);
    let click = MessageOnClick::GotoAgent {
        agent_id: "reviewer".into(),
    };
    let b = inbox::inbox_insert(
        &design,
        "H3",
        HUMAN,
        "two",
        None,
        None,
        Some("docs/review.md"),
        Some(&click),
        None,
    )
    .unwrap();
    register_role(&design, "reviewer", "S1", now).unwrap();
    for text in ["r1", "r2"] {
        send_role_message_commit(
            &design, HUMAN, "reviewer", text, None, None, None, "", now, None, None, None,
        )
        .unwrap();
    }
    send_role_message_commit(
        &default,
        "H1",
        "architect",
        "plan?",
        None,
        None,
        None,
        "",
        now,
        None,
        None,
        None,
    )
    .unwrap();

    let rollup = inbox_rollup(&*host).await.unwrap();
    let keys: Vec<(&str, i64)> = rollup
        .messages
        .iter()
        .map(|m| (m.team.team.as_str(), m.id))
        .collect();
    assert!(keys.contains(&("default", a)) && keys.contains(&("design", b)));
    assert_eq!(rollup.messages.len(), 5);
    let attached = rollup
        .messages
        .iter()
        .find(|m| m.team.team == "design" && m.id == b)
        .unwrap();
    assert_eq!(attached.primary_file.as_deref(), Some("docs/review.md"));
    assert_eq!(attached.on_click.as_ref(), Some(&click));
    let wire = serde_json::to_value(attached).unwrap();
    assert_eq!(wire["primaryFile"], "docs/review.md");
    assert_eq!(
        wire["onClick"],
        serde_json::json!({ "type": "goto-agent", "agent_id": "reviewer" })
    );
    let plain = rollup
        .messages
        .iter()
        .find(|m| m.team.team == "default" && m.id == a)
        .unwrap();
    let wire = serde_json::to_value(plain).unwrap();
    assert!(wire.get("primaryFile").is_none() && wire.get("onClick").is_none());
    assert_eq!(
        rollup.roles,
        vec![
            RollupRole {
                role: "architect".into(),
                team: Some(team("default")),
                holder_count: 0,
                holder: None,
                pending: 1,
                note: "no live holder · 1 queued".into(),
            },
            RollupRole {
                role: "reviewer".into(),
                team: Some(team("design")),
                holder_count: 1,
                holder: Some("H1".into()),
                pending: 2,
                note: "held by Manager · 2 queued until it claims".into(),
            },
        ]
    );
}

#[tokio::test]
async fn unreadable_synced_teams_fall_back_to_the_active_team() {
    let host = FakeHost::new();
    let default = host.store("default");
    let design = host.store("design");
    let here = insert(&default, HUMAN, "H1", "in the active team", None);
    insert(&design, HUMAN, "H1", "in another team", None);
    host.synced_fails
        .store(true, std::sync::atomic::Ordering::SeqCst);

    let view = session_inbox(&*host, "H1").await.unwrap();
    let got: Vec<(String, i64)> = view
        .messages
        .iter()
        .map(|m| (m.team.team.clone(), m.id))
        .collect();
    assert_eq!(got, vec![("default".to_string(), here)]);
}

#[tokio::test]
async fn inbox_rollup_exposes_archive_writes_without_losing_conversation_history() {
    let host = FakeHost::new();
    let store = host.store("default");
    let id = insert(&store, "H1", HUMAN, "report", None);
    let team = LaunchTeam {
        org: ORG.into(),
        team: "default".into(),
    };
    assert_eq!(
        crate::commands::agent_inbox::mark_archived_many_by_human(&*host, &team, vec![id])
            .await
            .unwrap(),
        1
    );
    let dto = inbox_rollup(&*host).await.unwrap();
    let message = dto
        .messages
        .iter()
        .find(|m| m.id == id && m.team.team == "default")
        .unwrap();
    assert!(message.archived_at_ms.is_some());
    assert!(!message.unread);
    let json = serde_json::to_value(message).unwrap();
    assert!(json["archivedAtMs"].is_i64());
    assert_eq!(*host.changed.lock().unwrap(), 1);
}

#[tokio::test]
async fn with_no_team_resolvable_the_inbox_read_fails_rather_than_reads_empty() {
    let host = FakeHost::new();
    let design = host.store("design");
    let mine = insert(&design, HUMAN, "H3", "to the design session", None);
    host.synced_fails
        .store(true, std::sync::atomic::Ordering::SeqCst);
    host.active_fails
        .store(true, std::sync::atomic::Ordering::SeqCst);

    let err = inbox_rollup(&*host).await.unwrap_err();
    assert!(err.contains("contexts unreadable"), "{err}");
    assert!(err.contains("no active team"), "{err}");
    // A session still reads its own launch team's inbox.
    let view = session_inbox(&*host, "H3").await.unwrap();
    let got: Vec<i64> = view.messages.iter().map(|m| m.id).collect();
    assert_eq!(got, vec![mine]);
    assert!(session_inbox(&*host, "H1").await.is_ok());
}

#[tokio::test]
async fn two_teams_resolving_to_one_store_list_its_rows_once() {
    let host = FakeHost::new();
    let mine = insert(&host.store("default"), HUMAN, "H1", "once", None);
    *host.synced_only.lock().unwrap() = Some(vec!["default", "alias"]);

    let view = session_inbox(&*host, "H1").await.unwrap();
    let got: Vec<i64> = view.messages.iter().map(|m| m.id).collect();
    assert_eq!(got, vec![mine]);
    let rollup = inbox_rollup(&*host).await.unwrap();
    let got: Vec<i64> = rollup.messages.iter().map(|m| m.id).collect();
    assert_eq!(got, vec![mine]);
}

#[tokio::test]
async fn a_session_reads_its_own_team_even_when_the_synced_list_omits_it() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    *host.synced_only.lock().unwrap() = Some(vec!["default"]);
    let SendResult::Sent { message_id, .. } = super::super::agent_inbox::send_message(
        &port,
        Some("S1"),
        "S3",
        "launch team",
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap() else {
        panic!("send");
    };
    let view = session_inbox(&*host, "S3").await.unwrap();
    assert_eq!(view.handle, "H3");
    assert_eq!(view.messages.len(), 1);
    assert_eq!(view.messages[0].id, message_id);
    assert_eq!(view.messages[0].team.team, "design");
    assert!(view.messages[0].unread);
    let tool_view = inbox(
        &*host,
        &team("design"),
        &InboxQuery {
            session_id: Some("S3".into()),
            ..Default::default()
        },
        &[],
    )
    .await
    .unwrap();
    assert_eq!(tool_view.messages.len(), view.messages.len());
    let rollup = inbox_rollup(&*host).await.unwrap();
    assert!(
        rollup.messages.is_empty(),
        "rollups keep the synced-team rule"
    );
}

#[tokio::test]
async fn when_every_team_store_fails_the_read_fails_rather_than_reads_empty() {
    let host = FakeHost::new();
    *host.synced_only.lock().unwrap() = Some(vec!["broken"]);
    let err = session_inbox(&*host, "H1").await.unwrap_err();
    assert!(err.contains("open inbox store"), "{err}");
    let err = inbox_rollup(&*host).await.unwrap_err();
    assert!(err.contains("open inbox store"), "{err}");

    // One failing team among readable ones is skipped.
    let mine = insert(&host.store("default"), HUMAN, "H1", "readable", None);
    *host.synced_only.lock().unwrap() = Some(vec!["broken", "default"]);
    let view = session_inbox(&*host, "H1").await.unwrap();
    let got: Vec<i64> = view.messages.iter().map(|m| m.id).collect();
    assert_eq!(got, vec![mine]);
    let rollup = inbox_rollup(&*host).await.unwrap();
    let got: Vec<i64> = rollup.messages.iter().map(|m| m.id).collect();
    assert_eq!(got, vec![mine]);
}

#[tokio::test]
async fn human_is_not_a_session_inbox() {
    let host = FakeHost::new();
    insert(&host.store("default"), "H1", HUMAN, "to the human", None);
    for handle in ["human", "Human", " HUMAN "] {
        let err = session_inbox(&*host, handle).await.unwrap_err();
        assert!(err.contains("human is not a session"), "{handle}: {err}");
    }
}

#[tokio::test]
async fn a_human_session_or_agent_filter_names_nothing_and_matches_nothing() {
    let host = FakeHost::new();
    let default = team("default");
    insert(&host.store("default"), "H1", HUMAN, "to the human", None);
    insert(&host.store("default"), HUMAN, "H1", "from the human", None);
    for who in ["human", "Human", " HUMAN "] {
        for query in [
            InboxQuery {
                session_id: Some(who.into()),
                ..Default::default()
            },
            InboxQuery {
                agent_id: Some(who.into()),
                ..Default::default()
            },
        ] {
            let view = inbox(&*host, &default, &query, &listed()).await.unwrap();
            assert!(view.messages.is_empty(), "{who}: {:?}", view.messages);
        }
    }
    // Beside a real filter, `human` is skipped and the real one still matches.
    let view = inbox(
        &*host,
        &default,
        &InboxQuery {
            session_id: Some("human".into()),
            role: Some("nobody-yet".into()),
            agent_id: Some(REVIEWER.into()),
            ..Default::default()
        },
        &listed(),
    )
    .await
    .unwrap();
    assert_eq!(view.messages.len(), 2, "{:?}", view.messages);
}

#[tokio::test]
async fn an_at_human_in_any_case_is_the_human() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let default = team("default");
    for to in ["@human", "@Human", "@HUMAN", " @ Human "] {
        let sent = send_as_human(
            &port,
            &default,
            to,
            "note to self",
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        let HumanSendResult::Sent {
            message_id,
            delivery_id: None,
        } = sent
        else {
            panic!("{to}: expected plain mail to the human, got {sent:?}");
        };
        let stored = inbox::inbox_get(&host.store("default"), message_id)
            .unwrap()
            .unwrap();
        assert_eq!(stored.to, HUMAN, "{to}");
    }
}

#[tokio::test]
async fn a_human_role_filter_names_nothing_and_matches_nothing() {
    let host = FakeHost::new();
    let default = team("default");
    insert(&host.store("default"), "H1", HUMAN, "to the human", None);
    insert(&host.store("default"), HUMAN, "H1", "from the human", None);
    for role in ["human", "Human", "role:human", " role:HUMAN "] {
        let view = inbox(
            &*host,
            &default,
            &InboxQuery {
                role: Some(role.into()),
                ..Default::default()
            },
            &listed(),
        )
        .await
        .unwrap();
        assert!(view.messages.is_empty(), "{role}: {:?}", view.messages);
    }
}

#[tokio::test]
async fn a_bare_human_in_any_case_is_the_human_not_a_role() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let default = team("default");
    for to in ["human", "Human", " HUMAN "] {
        let sent = send_as_human(
            &port,
            &default,
            to,
            "note to self",
            None,
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        let HumanSendResult::Sent {
            message_id,
            delivery_id: None,
        } = sent
        else {
            panic!("{to}: expected plain mail to the human, got {sent:?}");
        };
        let stored = inbox::inbox_get(&host.store("default"), message_id)
            .unwrap()
            .unwrap();
        assert_eq!(stored.to, HUMAN, "{to}");
    }
    assert!(host.queued.lock().unwrap().is_empty());
}

#[tokio::test]
async fn the_humans_reply_to_a_session_records_what_it_answers() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let default = team("default");
    let asked = insert(&host.store("default"), "H2", HUMAN, "which branch?", None);
    let sent = send_as_human(
        &port,
        &default,
        "S2",
        "main",
        None,
        None,
        None,
        Some(asked),
        None,
        None,
    )
    .await
    .unwrap();
    let HumanSendResult::Sent { message_id, .. } = sent else {
        panic!("expected a send, got {sent:?}");
    };
    let stored = inbox::inbox_get(&host.store("default"), message_id)
        .unwrap()
        .unwrap();
    assert_eq!((stored.from.as_str(), stored.to.as_str()), (HUMAN, "H2"));
    assert_eq!(stored.in_reply_to, Some(asked));
    let reply_team = stored.in_reply_to_team.expect("in_reply_to_team");
    assert_eq!(
        (reply_team.org.as_str(), reply_team.team.as_str()),
        (ORG, "default")
    );
}

#[tokio::test]
async fn an_instance_registered_under_a_session_shows_as_that_session() {
    use crate::weft::role_inbox::{
        claim_role_messages, register_role_as, send_role_message_commit, RegisterOptions,
    };
    let host = FakeHost::new();
    let design = host.store("design");
    let now = chrono::Utc::now().timestamp();
    // A custom instance id, kept alive by session S1 (handle H1).
    let options = RegisterOptions {
        session_id: Some("S1".into()),
        ..RegisterOptions::default()
    };
    let reg = register_role_as(&design, "reviewer", "worker-7", &options, now).unwrap();
    let (queued, _) = send_role_message_commit(
        &design, HUMAN, "reviewer", "review", None, None, None, "", now, None, None, None,
    )
    .unwrap();
    claim_role_messages(&design, "reviewer", "worker-7", reg.generation, 5, now).unwrap();

    let rollup = inbox_rollup(&*host).await.unwrap();
    let role = rollup.roles.iter().find(|r| r.role == "reviewer").unwrap();
    assert_eq!(role.holder.as_deref(), Some("H1"));
    let m = rollup
        .messages
        .iter()
        .find(|m| m.team.team == "design" && m.id == queued)
        .unwrap();
    assert_eq!(
        m.delivery,
        Some(ConversationDelivery {
            state: ConversationDeliveryState::Claimed,
            claimed_by: Some("H1".into())
        })
    );
}

/// SW-AGR-18: a message to the human with the given kind and Reply-To.
fn insert_kind(
    store: &WeftStore,
    text: &str,
    kind: Option<inbox::MessageKind>,
    reply_to: Option<&str>,
) -> i64 {
    inbox::inbox_insert_with_reply_to(
        store, "H1", HUMAN, text, None, None, None, None, None, reply_to, None, kind,
    )
    .unwrap()
}

#[tokio::test]
async fn inbox_rows_carry_the_effective_kind_and_filter_by_it_before_the_limit() {
    use inbox::MessageKind::{NeedsYou, Update};
    let host = FakeHost::new();
    let store = host.store("default");
    let asked = insert_kind(&store, "decide?", Some(NeedsYou), None);
    let routed = insert_kind(&store, "which branch?", None, Some("role:manager"));
    let report = insert_kind(&store, "merged", None, None);
    let told = insert_kind(&store, "done", Some(Update), None);
    let list = |kind| {
        let host = host.clone();
        async move {
            inbox(
                &*host,
                &team("default"),
                &InboxQuery {
                    kind,
                    limit: Some(2),
                    ..Default::default()
                },
                &[],
            )
            .await
            .unwrap()
        }
    };
    let all = list(None).await;
    assert_eq!(ids(&all), vec![told, report]);
    assert_eq!(
        all.messages.iter().map(|m| m.kind).collect::<Vec<_>>(),
        vec![Update, Update]
    );
    let wire = serde_json::to_value(&all.messages[0]).unwrap();
    assert_eq!(wire["kind"], "update");
    // The filter runs before the limit: both needs-you rows, though they are older.
    assert_eq!(ids(&list(Some(NeedsYou)).await), vec![routed, asked]);
    assert_eq!(ids(&list(Some(Update)).await), vec![told, report]);
    // humanUnread keeps counting every unread message to the human.
    assert_eq!(all.human_unread, 4);
}

#[tokio::test]
async fn the_rollup_carries_both_mail_kinds_without_agent_progress_notes() {
    use inbox::MessageKind::{NeedsYou, Update};
    let host = FakeHost::new();
    let default = host.store("default");
    let design = host.store("design");
    let asked = insert_kind(&default, "decide?", Some(NeedsYou), None);
    let report = insert_kind(&design, "merged", None, None);
    crate::weft::agent_updates::agent_updates_insert(&default, "S1", "Manager", "agent", "on it")
        .unwrap();
    crate::weft::agent_updates::agent_updates_insert(&design, "S7", "", "", "tests green").unwrap();

    let rollup = inbox_rollup(&*host).await.unwrap();
    // Ids are unique only within one team's inbox.
    let kind_of = |team: &str, id| {
        rollup
            .messages
            .iter()
            .find(|m| m.team.team == team && m.id == id)
            .unwrap()
            .kind
    };
    assert_eq!(
        (kind_of("default", asked), kind_of("design", report)),
        (NeedsYou, Update)
    );
    let wire = serde_json::to_value(&rollup).unwrap();
    assert_eq!(
        wire["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| m["kind"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["needs-you", "update"]
    );
    assert!(wire.get("updates").is_none());
    // Notes remain accessible to dashboards through the independent updates read model.
    let default_notes = updates(&*host, &team("default"), None).await.unwrap();
    assert_eq!(default_notes.updates.len(), 1);
    let design_notes = updates(&*host, &team("design"), None).await.unwrap();
    assert_eq!(design_notes.updates.len(), 1);
}

/// SW-AGR-18: a manager's digest (`replyTo: "role:manager"` from the manager role's
/// holder, known here by its tab session) is an update; the same Reply-To from a
/// worker is a question for the human.
#[tokio::test]
async fn a_reply_to_the_senders_own_role_reads_as_an_update() {
    use crate::weft::role_inbox::register_role;
    use inbox::MessageKind::{NeedsYou, Update};
    let host = FakeHost::new();
    let store = host.store("default");
    let now = chrono::Utc::now().timestamp();
    // H1 runs under tab session S1, which holds `manager`.
    register_role(&store, "manager", "S1", now).unwrap();
    let digest = inbox::inbox_insert_with_reply_to(
        &store,
        "H1",
        HUMAN,
        "3 merged",
        None,
        None,
        None,
        None,
        None,
        Some("role:manager"),
        None,
        None,
    )
    .unwrap();
    let question = inbox::inbox_insert_with_reply_to(
        &store,
        "H2",
        HUMAN,
        "which branch?",
        None,
        None,
        None,
        None,
        None,
        Some("role:manager"),
        None,
        None,
    )
    .unwrap();
    let rollup = inbox_rollup(&*host).await.unwrap();
    let kind = |id| {
        rollup
            .messages
            .iter()
            .find(|m| m.team.team == "default" && m.id == id)
            .unwrap()
            .kind
    };
    assert_eq!((kind(digest), kind(question)), (Update, NeedsYou));
    let view = inbox(&*host, &team("default"), &InboxQuery::default(), &[])
        .await
        .unwrap();
    let row = |id| {
        view.messages
            .iter()
            .find(|m| m.message_id == id)
            .unwrap()
            .kind
    };
    assert_eq!((row(digest), row(question)), (Update, NeedsYou));
    let session = session_inbox(&*host, "H1").await.unwrap();
    assert_eq!(
        session
            .messages
            .iter()
            .find(|m| m.id == digest)
            .unwrap()
            .kind,
        Update
    );
}

#[tokio::test]
async fn a_human_reply_requires_a_message_in_its_team() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let result = send_as_human(
        &port,
        &team("default"),
        "S2",
        "reply",
        None,
        None,
        None,
        Some(99999),
        None,
        None,
    )
    .await
    .unwrap();
    assert!(
        matches!(result, HumanSendResult::Invalid { message } if message == "Not sent: no such message to reply to.")
    );
    assert!(inbox::inbox_get(&host.store("default"), 1)
        .unwrap()
        .is_none());
    assert!(host.queued.lock().unwrap().is_empty());
    let asked = insert(&host.store("default"), "H1", "H2", "agent mail", None);
    let sent = send_as_human(
        &port,
        &team("default"),
        "S2",
        "reply",
        None,
        None,
        None,
        Some(asked),
        None,
        None,
    )
    .await
    .unwrap();
    assert!(matches!(sent, HumanSendResult::Sent { .. }));
    assert!(inbox::inbox_get(&host.store("default"), asked)
        .unwrap()
        .unwrap()
        .read_at_ms
        .is_none());
}

#[tokio::test]
async fn a_remote_session_reads_the_same_sent_and_replied_history_when_its_machine_goes_offline() {
    let host = FakeHost::new();
    let record = serde_json::from_value(serde_json::json!({
        "handle": "work#remote", "owner_id": 41, "request_id": uuid::Uuid::new_v4(),
        "machine_id": "test-box", "team_key": "acme:default", "workspace_id": "work",
        "workspace": "acme:default|work", "cwd": "/home/dev", "name": "Remote worker", "launch": "codex", "hooks": true,
        "target": {"member": {"machineId": "test-box", "slot": "remote"}, "admissionRevision": "1",
            "namespace": {"serverId": "s", "epoch": "e", "generation": "1"}, "session": "remote-S4"}
    })).unwrap();
    host.remote.reserve_remote_shell(record).unwrap();
    let port: Arc<dyn InboxHost> = host.clone();
    let SendResult::Sent { message_id, .. } = super::super::agent_inbox::send_message(
        &port,
        Some("S1"),
        "remote-S4",
        "remote question",
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap() else {
        panic!("send");
    };
    let received = super::super::agent_inbox::tests::read_messages(&*port, Some("remote-S4"))
        .await
        .unwrap();
    assert_eq!(received[0].message_id, message_id);
    let SendResult::Sent {
        message_id: reply_id,
        ..
    } = super::super::agent_inbox::reply(
        &port,
        Some("remote-S4"),
        message_id,
        "remote answer",
        None,
    )
    .await
    .unwrap()
    else {
        panic!("reply");
    };
    for entry in ["remote-S4", "work#remote", "S1"] {
        let view = session_inbox(&*host, entry).await.unwrap();
        let got: Vec<_> = view
            .messages
            .iter()
            .map(|m| (m.id, m.text.as_str()))
            .collect();
        assert_eq!(
            got,
            vec![(message_id, "remote question"), (reply_id, "remote answer")]
        );
        assert_eq!(view.messages[0].to.as_deref(), Some("work#remote"));
        assert!(!view.messages[0].unread);
        assert_eq!(view.messages[1].from, "work#remote");
        assert_eq!(view.messages[1].in_reply_to, Some(message_id));
    }
    host.remote_online
        .store(false, std::sync::atomic::Ordering::SeqCst);
    let offline = session_inbox(&*host, "remote-S4").await.unwrap();
    assert_eq!(offline.handle, "work#remote");
    assert_eq!(offline.messages.len(), 2);
}

#[tokio::test]
async fn the_rollup_counts_shared_live_registrations_and_retains_queue_identity() {
    use crate::weft::role_inbox::{register_role_as, RegisterOptions};
    let host = FakeHost::new();
    let now = chrono::Utc::now().timestamp();
    for id in ["S1", "S2"] {
        register_role_as(
            &host.store("design"),
            "reviewer",
            id,
            &RegisterOptions {
                session_id: Some(id.into()),
                exclusive: false,
                ..Default::default()
            },
            now,
        )
        .unwrap();
    }
    let role = inbox_rollup(&*host)
        .await
        .unwrap()
        .roles
        .into_iter()
        .find(|r| r.role == "reviewer")
        .unwrap();
    assert_eq!(role.team, Some(team("design")));
    assert_eq!(role.holder_count, 2);
    let wire = serde_json::to_value(role).unwrap();
    assert_eq!(wire["holderCount"], 2);
    assert_eq!(wire["team"]["team"], "design");
    register_role_as(
        &host.store("default"),
        "reviewer",
        "S3",
        &RegisterOptions {
            exclusive: false,
            ..Default::default()
        },
        now,
    )
    .unwrap();
    let combined = inbox_rollup(&*host)
        .await
        .unwrap()
        .roles
        .into_iter()
        .find(|r| r.role == "reviewer")
        .unwrap();
    assert_eq!(combined.holder_count, 3);
    assert!(combined.team.is_none());
}

#[tokio::test]
async fn the_rollup_includes_a_configured_empty_queue_before_its_store_or_first_message_exists() {
    let host = FakeHost::new();
    insert(
        &host.store("default"),
        "H1",
        HUMAN,
        "an existing conversation",
        None,
    );
    crate::queue_roles::save(
        &host.dir.path().join("design"),
        crate::queue_roles::RoleConfig {
            id: "fresh".into(),
            name: "Fresh verification".into(),
            icon: Some("builtin-chess:rook".into()),
            default_handler: None,
            scope: None,
            created_at: None,
            note: None,
            takers: None,
            persona: None,
        },
    )
    .unwrap();
    assert!(!host.path("design").exists());
    let rollup = inbox_rollup(&*host).await.unwrap();
    let queue = rollup.roles.iter().find(|r| r.role == "fresh").unwrap();
    assert_eq!(queue.team, Some(team("design")));
    assert_eq!(queue.holder_count, 0);
    assert_eq!(queue.pending, 0);
    assert!(queue.holder.is_none());
    assert!(
        !host.path("design").exists(),
        "reading configured targets leaves an unwritten inbox unopened"
    );
    assert_eq!(rollup.messages.len(), 1);
}

#[tokio::test]
async fn baseline_catalog_counts_self_mail_while_native_chrome_excludes_it() {
    let host = FakeHost::new();
    insert(&host.store("default"), HUMAN, HUMAN, "note to self", None);
    insert(&host.store("default"), "H1", HUMAN, "update", None);
    let view = inbox(&*host, &team("default"), &InboxQuery::default(), &listed())
        .await
        .unwrap();
    // Preserve the baseline disagreement: the ledger includes self-mail; chrome excludes it.
    assert_eq!(
        inbox::inbox_unread(&host.store("default"), HUMAN)
            .unwrap()
            .count,
        2
    );
    assert_eq!(
        view.messages
            .iter()
            .filter(|m| m.unread && m.from != HUMAN)
            .count(),
        1
    );
}

#[test]
fn baseline_session_unread_includes_deliverable_self_mail() {
    let host = FakeHost::new();
    insert(&host.store("default"), "H1", "H1", "note to myself", None);
    assert_eq!(
        inbox::inbox_unread(&host.store("default"), "H1")
            .unwrap()
            .count,
        1
    );
    assert_eq!(
        inbox::inbox_take_unread(&host.store("default"), "H1")
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test]
async fn inbox_writes_emit_team_and_message_identity() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let HumanSendResult::Sent { message_id, .. } = send_as_human(
        &port,
        &team("default"),
        "human",
        "self note",
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap() else {
        panic!("send")
    };
    super::super::agent_inbox::mark_read_by_human(&*host, &team("default"), message_id)
        .await
        .unwrap();
    let events = host.events.lock().unwrap();
    assert_eq!(events.len(), 2);
    assert!(matches!(
        events[0].kind,
        crate::live_hub::inbox_events::InboxChange::Stored
    ));
    assert!(matches!(
        events[1].kind,
        crate::live_hub::inbox_events::InboxChange::Read
    ));
    for event in events.iter() {
        assert_eq!(event.team, team("default"));
        assert_eq!(event.message_ids, vec![message_id]);
    }
}

#[tokio::test]
async fn typed_write_read_and_archive_reach_the_shared_inbox_projection() {
    use crate::live_hub::{
        inbox::{read_batch, InboxProjection},
        projection::TopicRegistry,
    };
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let team = team("default");
    let mut projection = InboxProjection::default();
    let mut registry = TopicRegistry::default();
    let human = super::super::agent_inbox::note_to_human(&port, None, "review ready", "ready")
        .await
        .unwrap();
    let HumanSendResult::Sent { .. } = send_as_human(
        &port,
        &team,
        "H1",
        "please review",
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap() else {
        panic!("send")
    };
    let mut listed = vec![row("H1", "Manager", None)];
    listed[0].team = Some(team.clone());
    listed[0].session = Some("S1".into());
    let sessions = KnownSessions::new(listed.iter().map(KnownSession::from).collect());
    for step in 0..3 {
        if step == 1 {
            super::super::agent_inbox::mark_read_by_human(&*host, &team, human)
                .await
                .unwrap();
            super::super::agent_inbox::tests::read_messages(&*host, Some("S1"))
                .await
                .unwrap();
        }
        if step == 2 {
            super::super::agent_inbox::mark_archived_many_by_human(&*host, &team, vec![human])
                .await
                .unwrap();
        }
        let events = std::mem::take(&mut *host.events.lock().unwrap());
        assert!(!events.is_empty());
        assert!(events.iter().all(|event| event.team == team));
        let ids = events
            .into_iter()
            .flat_map(|event| event.message_ids)
            .collect::<Vec<_>>();
        let batch = read_batch(host.path("default"), step == 0, ids.clone())
            .await
            .unwrap();
        let (mut changed, removed) = projection.apply_batch(&*host, &sessions, &team, batch, &ids);
        projection.fill_session_fields(&listed);
        changed.extend(projection.count_rows());
        let sent = registry.patch("inbox", changed, removed, None).unwrap();
        if step == 0 {
            registry
                .subscribe_window("native-and-html", "inbox", "all", None, None)
                .unwrap();
        } else {
            assert_eq!(sent.len(), 1);
        }
        let summary = projection.counts(&team);
        assert_eq!(summary["humanUnread"], if step == 0 { 1 } else { 0 });
        assert_eq!(
            summary["sessions"]["H1"]["unread"],
            if step == 0 { 1 } else { 0 }
        );
        let mut native = listed.clone();
        projection.join(&mut native);
        assert_eq!(native[0].unread, Some(if step == 0 { 1 } else { 0 }));
        let bridge = &projection.bridge_rows["team:acme/default"][&human];
        assert_eq!(bridge.unread, step == 0);
        assert_eq!(bridge.archived_at_ms.is_some(), step == 2);
    }
    // Session changes update cached names and ended reply affordances without SQL reads.
    listed[0].display_name = "Renamed".into();
    listed[0].state = SessionState::Exited;
    assert!(!projection.refresh_sessions(&*host, &listed).is_empty());
}

#[tokio::test]
async fn role_registration_and_zero_claim_release_reproject_inferred_kind() {
    use crate::live_hub::inbox::{read_batch, InboxProjection};
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let team = team("default");
    let store = host.store("default");
    let super::super::agent_inbox::SendResult::Sent { message_id: id, .. } =
        super::super::agent_inbox::send_message(
            &port,
            Some("S1"),
            HUMAN,
            "please decide",
            None,
            None,
            None,
            Some("role:reviewer"),
            None,
        )
        .await
        .unwrap()
    else {
        panic!("send")
    };
    let sessions = KnownSessions::new(vec![KnownSession {
        handle: "H1".into(),
        session: Some("S1".into()),
        name: "Manager".into(),
        running: true,
        ended: false,
    }]);
    let mut projection = InboxProjection::default();
    let batch = read_batch(host.path("default"), true, vec![])
        .await
        .unwrap();
    projection.apply_batch(&*host, &sessions, &team, batch, &[]);
    assert_eq!(projection.counts(&team)["needsYouBySender"]["H1"], 1);
    let registration = crate::weft::role_inbox::register_role(
        &store,
        "reviewer",
        "S1",
        chrono::Utc::now().timestamp(),
    )
    .unwrap();
    super::super::agent_inbox::role_delivery_changed(&*host, &team, None, Some("reviewer"))
        .await
        .unwrap();
    let ids = host
        .events
        .lock()
        .unwrap()
        .last()
        .unwrap()
        .message_ids
        .clone();
    let batch = read_batch(host.path("default"), false, ids.clone())
        .await
        .unwrap();
    projection.apply_batch(&*host, &sessions, &team, batch, &ids);
    // A sender with nothing waiting drops out of the count.
    assert_eq!(projection.counts(&team)["needsYouBySender"].get("H1"), None);
    assert_eq!(
        projection.bridge_rows["team:acme/default"][&id].kind,
        inbox::MessageKind::Update
    );
    host.events.lock().unwrap().clear();
    let released = super::super::role_inbox::release_registration(
        &*host,
        &team,
        "reviewer".into(),
        "S1".into(),
        registration.generation,
    )
    .await
    .unwrap();
    assert_eq!(released, 0, "the registration held no delivery claims");
    let events = std::mem::take(&mut *host.events.lock().unwrap());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].team, team);
    let ids = events
        .into_iter()
        .flat_map(|event| event.message_ids)
        .collect::<Vec<_>>();
    let batch = read_batch(host.path("default"), false, ids.clone())
        .await
        .unwrap();
    projection.apply_batch(&*host, &sessions, &team, batch, &ids);
    assert_eq!(projection.counts(&team)["needsYouBySender"]["H1"], 1);
    assert_eq!(
        projection.bridge_rows["team:acme/default"][&id].kind,
        inbox::MessageKind::NeedsYou
    );
}

#[tokio::test]
async fn full_history_summary_and_pages_cover_older_unread_mail() {
    let host = FakeHost::new();
    let store = host.store("default");
    for n in 0..600 {
        let sender = if n == 49 { "old-worker" } else { "H1" };
        let id = inbox::inbox_insert(
            &store, sender, HUMAN, "history", None, None, None, None, None,
        )
        .unwrap();
        if n != 49 {
            inbox::inbox_mark_read(&store, id, HUMAN).unwrap();
        }
    }
    let mut projection = crate::live_hub::inbox::InboxProjection::default();
    let batch = crate::live_hub::inbox::read_batch(host.path("default"), true, vec![])
        .await
        .unwrap();
    projection.apply_batch(
        &*host,
        &host.sessions().await.unwrap(),
        &team("default"),
        batch,
        &[],
    );
    // 600 messages to the human: the production window holds the newest 500 of them.
    let windowed = projection.view_parts(&team("default")).build();
    assert!(windowed.truncated);
    assert_eq!(windowed.messages.len(), 500);
    *host.projected.lock().unwrap() = Some(windowed);
    let view = super::inbox(&*host, &team("default"), &InboxQuery::default(), &[])
        .await
        .unwrap();
    assert_eq!(view.messages.len(), 500);
    assert_eq!(
        view.conversations
            .iter()
            .find(|c| c.with == "old-worker")
            .unwrap()
            .unread,
        1
    );
    let rollup = inbox_rollup(&*host).await.unwrap();
    assert_eq!(
        rollup
            .conversations
            .iter()
            .find(|c| c.with == "old-worker")
            .unwrap()
            .unread,
        1
    );
    let mut before = None;
    let mut ids = Vec::new();
    loop {
        let page = super::inbox(
            &*host,
            &team("default"),
            &InboxQuery {
                conversation: Some("H1".into()),
                before,
                limit: Some(50),
                ..Default::default()
            },
            &[],
        )
        .await
        .unwrap();
        assert!(page.messages.len() <= 50);
        assert!(page.messages.iter().all(|m| m.conversation == "H1"));
        ids.extend(page.messages.iter().map(|m| m.message_id));
        before = page.messages.last().map(|m| m.message_id);
        if !page.has_more {
            break;
        }
    }
    assert_eq!(ids.len(), 599);
    assert!(ids.windows(2).all(|w| w[0] > w[1]));
    *host.projected.lock().unwrap() = None;
    let fallback = super::inbox(
        &*host,
        &team("default"),
        &InboxQuery {
            conversation: Some("old-worker".into()),
            limit: Some(50),
            ..Default::default()
        },
        &[],
    )
    .await
    .unwrap();
    assert_eq!(fallback.messages.len(), 1);
    assert!(!fallback.has_more);
    assert_eq!(
        fallback
            .conversations
            .iter()
            .find(|c| c.with == "old-worker")
            .unwrap()
            .unread,
        1
    );
}

#[test]
fn conversation_keys_follow_full_team_roots_and_break_cycles_stably() {
    let host = FakeHost::new();
    let store = host.store("default");
    let a = insert(&store, HUMAN, "H1", "human root", None);
    let b = insert(&store, "H1", HUMAN, "reply", Some(a));
    let c = insert(&store, "H2", HUMAN, "agent root", None);
    let d = insert(&store, HUMAN, "H2", "reply", Some(c));
    let mut rows: std::collections::BTreeMap<_, _> = inbox::inbox_page(&store, None, 200)
        .unwrap()
        .into_iter()
        .map(|m| (m.id, m))
        .collect();
    assert_eq!(conversation_key(&rows[&a], &rows), "H1");
    assert_eq!(conversation_key(&rows[&b], &rows), "H1");
    assert_eq!(conversation_key(&rows[&c], &rows), "H2");
    assert_eq!(conversation_key(&rows[&d], &rows), "H2");
    rows.get_mut(&a).unwrap().role = Some("reviewer".into());
    assert_eq!(conversation_key(&rows[&b], &rows), "#reviewer");
    rows.get_mut(&a).unwrap().in_reply_to = Some(b);
    assert_eq!(
        conversation_key(&rows[&a], &rows),
        conversation_key(&rows[&b], &rows)
    );
}

#[tokio::test]
async fn projected_rollup_uses_the_same_message_presentation_as_the_store() {
    let host = FakeHost::new();
    let store = host.store("default");
    let direct = insert(&store, HUMAN, "H1", "withdrawn direct mail", None);
    crate::weft::role_inbox::withdraw_message(
        &store,
        direct,
        chrono::Utc::now().timestamp_millis(),
    )
    .unwrap();
    let as_host: Arc<dyn InboxHost> = host.clone();
    send_as_human(
        &as_host,
        &team("default"),
        "#reviewer",
        "queued role mail",
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    // The root and its reply are both to the human, so a window of one row per class holds the
    // reply and leaves its root out.
    let root = insert(&store, "H1", HUMAN, "root", None);
    let reply = insert(&store, "H2", HUMAN, "reply from another worker", Some(root));
    let stored = inbox_rollup(&*host).await.unwrap();
    let mut projection = crate::live_hub::inbox::InboxProjection::with_window(1);
    let batch = crate::live_hub::inbox::read_batch(host.path("default"), true, vec![])
        .await
        .unwrap();
    projection.apply_batch(
        &*host,
        &host.sessions().await.unwrap(),
        &team("default"),
        batch,
        &[],
    );
    let view = projection.view_parts(&team("default")).build();
    assert!(view.truncated);
    assert!(view.messages.iter().any(|m| m.message_id == reply));
    assert!(!view.messages.iter().any(|m| m.message_id == root));
    assert!(!view.messages.iter().any(|m| m.message_id == direct));
    // The window's summaries and its rows' keys are the store's, over the whole history.
    let sorted = |summaries: &mut Vec<ConversationSummary>| {
        summaries.sort_by_key(|c| (c.with.clone(), c.last_message_id));
    };
    let mut team_summaries: Vec<_> = stored
        .conversations
        .iter()
        .filter(|c| c.team == team("default"))
        .cloned()
        .collect();
    let mut summaries = view.conversations.clone();
    sorted(&mut team_summaries);
    sorted(&mut summaries);
    assert_eq!(summaries, team_summaries);
    for row in &view.messages {
        let stored_row = stored
            .messages
            .iter()
            .find(|m| m.id == row.message_id)
            .unwrap();
        assert_eq!(
            row.conversation, stored_row.conversation,
            "{}",
            row.message_id
        );
    }
    *host.projected.lock().unwrap() = Some(view);
    let projected = inbox_rollup(&*host).await.unwrap();
    assert_eq!(projected, stored);
    let mut renamed = listed();
    renamed[1].display_name = "Renamed worker".into();
    let updates = projection.refresh_sessions(&*host, &renamed);
    assert_eq!(
        projection
            .view_parts(&team("default"))
            .build()
            .messages
            .iter()
            .find(|m| m.message_id == reply)
            .unwrap()
            .conversation,
        "H1"
    );
    assert_eq!(
        updates
            .iter()
            .find(|(_, row)| row["messageId"] == reply)
            .unwrap()
            .1["conversation"]["conversation"],
        "H1"
    );
    let withdrawn = projected.messages.iter().find(|m| m.id == direct).unwrap();
    assert_eq!(withdrawn.to.as_deref(), Some("H1"));
    assert!(withdrawn.to_role.is_none() && !withdrawn.unread);
}

#[tokio::test]
async fn role_state_and_rollup_gate_configuration_enrichment_before_names_and_empty_queues() {
    use crate::context_repo::caller_scope::{tests::Fixture, CallerScope};
    let f = Fixture::new();
    let host = FakeHost::new();
    *host.synced_only.lock().unwrap() = Some(vec!["default"]);
    host.role_dirs
        .lock()
        .unwrap()
        .insert("default".into(), f.path("parent", "content"));
    let file = f.write(
        "parent",
        "content/roles/qa.yaml",
        "id: qa
name: Private QA
",
    );
    let read = |scope: CallerScope| {
        let host = host.clone();
        async move {
            let roles = roles_for(
                &*host,
                &team("default"),
                None,
                None,
                &Names::default(),
                &scope,
            )
            .await
            .unwrap();
            let rollup = inbox_rollup_for(&*host, &scope).await.unwrap();
            (
                serde_json::to_value(roles).unwrap(),
                serde_json::to_value(rollup.roles).unwrap(),
            )
        }
    };
    let denied = read(f.scope.clone()).await;
    assert!(!denied.0.to_string().contains("Private QA"));
    assert!(denied.0["roles"].as_array().unwrap().is_empty());
    std::fs::remove_file(&file).unwrap();
    assert_eq!(denied, read(f.scope.clone()).await);
    std::fs::write(
        &file,
        "id: qa
name: Shared QA
",
    )
    .unwrap();
    f.write(
        "parent",
        "config/sharing.yml",
        "share: [content/roles/qa.yaml]
",
    );
    let scope = CallerScope::team(
        &f.home,
        &1u64.into(),
        &LaunchTeam {
            org: "acme/ctx".into(),
            team: "child".into(),
        },
    );
    let shared = read(scope).await;
    assert!(shared.0.to_string().contains("Shared QA"));
    assert!(shared.1.to_string().contains("qa"));
}

#[tokio::test]
async fn the_rollup_and_a_session_inbox_carry_each_messages_reactions() {
    let host = FakeHost::new();
    let store = host.store("default");
    let id =
        inbox::inbox_insert(&store, "H1", HUMAN, "ready", None, None, None, None, None).unwrap();
    crate::weft::reactions::reaction_react(&store, id, HUMAN, "👍", None).unwrap();
    crate::weft::reactions::reaction_react(&store, id, "H1", "🎉", None).unwrap();
    let quiet =
        inbox::inbox_insert(&store, "H1", HUMAN, "later", None, None, None, None, None).unwrap();

    let rollup = inbox_rollup(&*host).await.unwrap();
    let row = rollup
        .messages
        .iter()
        .find(|m| m.team.team == "default" && m.id == id)
        .unwrap();
    let emoji: Vec<_> = row.reactions.iter().map(|g| g.emoji.as_str()).collect();
    assert_eq!(emoji, ["👍", "🎉"]);
    let wire = serde_json::to_value(row).unwrap();
    assert_eq!(wire["reactions"][0]["count"], 1);
    assert_eq!(wire["reactions"][0]["reactors"], serde_json::json!([HUMAN]));
    let none = rollup.messages.iter().find(|m| m.id == quiet).unwrap();
    assert!(none.reactions.is_empty());

    let view = session_inbox(&*host, "H1").await.unwrap();
    let row = view.messages.iter().find(|m| m.id == id).unwrap();
    assert_eq!(row.reactions.len(), 2);
}

/// What an agent's `inbox_list` answers for its served arguments: they decode as the served
/// `InboxListParams` (an unknown `include` is refused), then run the one path the handler
/// runs, on the fake host instead of the app's.
async fn agent_answer(host: &FakeHost, args: serde_json::Value) -> serde_json::Value {
    let params: crate::mcp::handler::InboxListParams =
        serde_json::from_value(args).expect("served inbox_list arguments");
    agent_inbox(&params.query, &params.include, |query| async move {
        inbox(host, &team("default"), &query, &listed()).await
    })
    .await
    .unwrap()
}

/// SV-CDE-82 case 8: 500 messages of 10 KB. The default answer lists at most 50, each body
/// over 2 KB as a 512-byte `textPreview` with `truncated`, a short body in full, no
/// conversations, and fits 64 KB. Red on the base: there was no agent shaping, and the
/// default limit of 500 returned every 10 KB body (about 5 MB).
#[tokio::test]
async fn an_agents_default_inbox_is_50_previews_under_64_kb() {
    let host = FakeHost::new();
    let store = host.store("default");
    let body = "é".repeat(5 * 1024); // 10 KB, two bytes per char: previews cut on a boundary.
    for _ in 0..499 {
        insert(&store, "H1", HUMAN, &body, None);
    }
    let short = insert(&store, "H1", HUMAN, "short note", None);

    let answer = agent_answer(&host, serde_json::json!({})).await;
    let messages = answer["messages"].as_array().unwrap();
    assert!(!messages.is_empty() && messages.len() <= AGENT_INBOX_LIMIT as usize);
    assert_eq!(messages[0]["messageId"], short, "newest first");
    assert_eq!(messages[0]["text"], "short note");
    assert!(messages[0].get("truncated").is_none());
    for message in &messages[1..] {
        assert!(message.get("text").is_none(), "{message}");
        assert_eq!(message["truncated"], true);
        let preview = message["textPreview"].as_str().unwrap();
        assert!(preview.len() <= 512 && body.starts_with(preview));
    }
    assert_eq!(answer["hasMore"], true);
    assert_eq!(
        answer["total"], 500,
        "every message matched before the limit"
    );
    assert!(answer.get("conversations").is_none());
    assert!(serde_json::to_vec(&answer).unwrap().len() <= AGENT_ANSWER_BUDGET);
    // The bridge's read of the same query is untouched: full bodies, up to 500.
    let bridge = inbox(&*host, &team("default"), &InboxQuery::default(), &listed())
        .await
        .unwrap();
    assert_eq!(bridge.messages.len(), 500);
    assert_eq!(bridge.messages[1].text, body);
}

/// SV-CDE-82 case 9: `include:["text"]` returns whole bodies, and paging with `before` the
/// last listed `messageId` while `hasMore` visits every message once, newest first, even
/// when the 64 KB budget ends a page before `limit`. Red on the base: no agent answer, and
/// no budget, so a page of 50 × 3 KB bodies was 150 KB.
#[tokio::test]
async fn an_agent_pages_full_bodies_backwards_without_gaps_or_duplicates() {
    let host = FakeHost::new();
    let store = host.store("default");
    let mut all = Vec::new();
    for n in 0..120 {
        all.push(insert(
            &store,
            "H1",
            HUMAN,
            &format!("{n:03}{}", "x".repeat(3 * 1024)),
            None,
        ));
    }
    all.reverse();

    let (mut seen, mut before, mut pages) = (Vec::new(), None::<i64>, 0);
    loop {
        let mut args = serde_json::json!({"include": ["text", "conversations"]});
        if let Some(before) = before {
            args["before"] = before.into();
        }
        let answer = agent_answer(&host, args).await;
        assert!(serde_json::to_vec(&answer).unwrap().len() <= AGENT_ANSWER_BUDGET);
        assert!(answer["conversations"].is_array());
        let messages = answer["messages"].as_array().unwrap();
        for message in messages {
            assert_eq!(message["text"].as_str().unwrap().len(), 3 + 3 * 1024);
            seen.push(message["messageId"].as_i64().unwrap());
        }
        pages += 1;
        if answer["hasMore"] != true {
            break;
        }
        before = messages.last().and_then(|m| m["messageId"].as_i64());
    }
    assert_eq!(seen, all, "every message once, in order");
    assert!(
        serde_json::from_value::<crate::mcp::handler::InboxListParams>(
            serde_json::json!({"include": ["bodies"]})
        )
        .is_err(),
        "an unknown include is refused, not ignored"
    );
    assert!(
        pages > 120 / AGENT_INBOX_LIMIT as usize + 1,
        "the budget ended pages early"
    );
}

/// A thread's sessions for [`thread_inbox`]: `launched` are roster handles launched on
/// `REVIEWER@<rev>` + `STORY-1`; `recorded` are the usage store's `(session id, handle)`.
fn thread_of(host: &FakeHost, launched: &[(&str, &str)], recorded: &[(&str, &str)]) {
    for (handle, revision) in launched {
        host.threads.lock().unwrap().insert(
            (*handle).into(),
            (format!("{REVIEWER}@{revision}"), Some("STORY-1".into())),
        );
    }
    host.recorded.lock().unwrap().insert(
        format!("{REVIEWER}|STORY-1"),
        recorded
            .iter()
            .map(|(session, handle)| ThreadSession {
                session_id: (*session).into(),
                handle: Some((*handle).into()),
            })
            .collect(),
    );
}

fn texts(view: &ThreadInboxDto) -> Vec<&str> {
    view.messages.iter().map(|m| m.text.as_str()).collect()
}

#[tokio::test]
async fn a_successor_reads_its_predecessors_mail_though_the_roster_no_longer_lists_it() {
    let host = FakeHost::new();
    let default = host.store("default");
    let design = host.store("design");
    // H0 (tab S0) ended and left the roster; H1 is its successor on a new revision.
    insert(&default, HUMAN, "H0", "to the first session", None);
    insert(&default, "H0", HUMAN, "first answer", None);
    insert(&design, "S0", HUMAN, "by its tab session, in another team", None);
    insert(&default, "H1", HUMAN, "second answer", None);
    insert(&default, "H2", HUMAN, "not this thread", None);
    thread_of(&host, &[("H1", "4")], &[("S0", "H0"), ("S1", "H1")]);

    let view = thread_inbox(&*host, &format!("{REVIEWER}@9"), "STORY-1", Some("H1"))
        .await
        .unwrap();
    assert_eq!((view.agent_id.as_str(), view.story_id.as_str()), (REVIEWER, "STORY-1"));
    assert_eq!(view.handle, "H1");
    assert_eq!(view.sessions, vec!["H0".to_string(), "H1".to_string()]);
    assert_eq!(view.addresses, vec!["S0", "H0", "S1", "H1"]);
    let got = texts(&view);
    for want in [
        "to the first session",
        "first answer",
        "by its tab session, in another team",
        "second answer",
    ] {
        assert!(got.contains(&want), "{want:?} missing from {got:?}");
    }
    assert!(!got.contains(&"not this thread"));
    // With no seat it is the same thread, and the newest running session names it.
    let unseated = thread_inbox(&*host, REVIEWER, "STORY-1", None).await.unwrap();
    assert_eq!(unseated.handle, "H1");
    assert_eq!(texts(&unseated).len(), got.len());
}

#[tokio::test]
async fn a_seat_leaves_out_a_concurrent_running_seat_and_no_seat_holds_both() {
    let host = FakeHost::new();
    let default = host.store("default");
    insert(&default, "H1", HUMAN, "seat one", None);
    insert(&default, "H3", HUMAN, "seat three", None);
    insert(&default, "H0", HUMAN, "ended predecessor", None);
    thread_of(&host, &[("H1", "1"), ("H3", "1")], &[("S0", "H0"), ("S1", "H1"), ("S3", "H3")]);

    let one = thread_inbox(&*host, REVIEWER, "STORY-1", Some("S1")).await.unwrap();
    assert_eq!(one.handle, "H1");
    let got = texts(&one);
    assert!(got.contains(&"seat one") && got.contains(&"ended predecessor"), "{got:?}");
    assert!(!got.contains(&"seat three"), "a concurrent seat's mail: {got:?}");
    assert!(!one.sessions.contains(&"H3".to_string()));

    let both = thread_inbox(&*host, REVIEWER, "STORY-1", None).await.unwrap();
    let got = texts(&both);
    assert!(got.contains(&"seat one") && got.contains(&"seat three"), "{got:?}");
    // A seat that is not the thread's leaves no one out.
    let stranger = thread_inbox(&*host, REVIEWER, "STORY-1", Some("H2")).await.unwrap();
    assert_eq!(texts(&stranger).len(), got.len());
}

#[tokio::test]
async fn a_recorded_handle_the_roster_now_holds_for_another_thread_is_not_this_threads() {
    let host = FakeHost::new();
    let default = host.store("default");
    // An ended session of the thread ran under handle H2, which the roster now gives to
    // a session that is not the thread's: H2's mail is that session's.
    insert(&default, "H2", HUMAN, "the new holder of H2", None);
    insert(&default, "S-old", HUMAN, "the ended session, by its tab", None);
    thread_of(&host, &[], &[("S-old", "H2")]);

    let view = thread_inbox(&*host, REVIEWER, "STORY-1", None).await.unwrap();
    assert_eq!(texts(&view), vec!["the ended session, by its tab"]);
    assert!(view.sessions.is_empty());
    assert_eq!(view.addresses, vec!["S-old"]);
}

#[tokio::test]
async fn a_thread_with_no_session_is_empty_and_no_saved_agent_is_refused() {
    let host = FakeHost::new();
    let view = thread_inbox(&*host, REVIEWER, "STORY-1", None).await.unwrap();
    assert_eq!((view.handle.as_str(), view.messages.len()), ("", 0));
    assert!(thread_inbox(&*host, " @3", "STORY-1", None).await.is_err());
}

#[tokio::test]
async fn a_crashed_seat_has_ended_and_an_offline_one_is_still_the_seat() {
    let host = FakeHost::new();
    let default = host.store("default");
    insert(&default, "H1", HUMAN, "seat one", None);
    insert(&default, "H3", HUMAN, "seat three", None);
    thread_of(&host, &[("H1", "1"), ("H3", "1")], &[("S1", "H1"), ("S3", "H3")]);
    let set = |handle: &str, running: bool, ended: bool| {
        host.states.lock().unwrap().insert(handle.into(), (running, ended));
    };

    // A crashed concurrent seat has ended: its mail is the thread's, the opened seat's too.
    set("H3", true, true);
    let got = thread_inbox(&*host, REVIEWER, "STORY-1", Some("H1")).await.unwrap();
    assert!(texts(&got).contains(&"seat three"), "{:?}", texts(&got));
    // A crashed opened seat is no seat: nothing is left out, so the live seat's replies show.
    host.states.lock().unwrap().clear();
    set("H1", true, true);
    let got = thread_inbox(&*host, REVIEWER, "STORY-1", Some("H1")).await.unwrap();
    assert!(texts(&got).contains(&"seat three"), "{:?}", texts(&got));
    assert_eq!(got.handle, "H3", "the seat that has not ended names the thread");
    // An opened seat on an offline machine has not ended: it is still the seat.
    host.states.lock().unwrap().clear();
    set("H1", false, false);
    let got = thread_inbox(&*host, REVIEWER, "STORY-1", Some("H1")).await.unwrap();
    assert_eq!(got.handle, "H1");
    assert!(!texts(&got).contains(&"seat three"), "{:?}", texts(&got));
}

#[tokio::test]
async fn a_thread_with_no_seat_listed_is_named_by_its_newest_recorded_session() {
    let host = FakeHost::new();
    let default = host.store("default");
    insert(&default, "H-old", HUMAN, "the newest recorded", None);
    // H3 is listed on the thread but crashed, and has no record: it is no seat.
    thread_of(&host, &[("H3", "1")], &[("S-older", "H-older"), ("S-old", "H-old")]);
    host.states.lock().unwrap().insert("H3".into(), (true, true));
    let view = thread_inbox(&*host, REVIEWER, "STORY-1", None).await.unwrap();
    assert_eq!(view.handle, "H-old");
    assert_eq!(view.sessions, vec!["H-older", "H-old", "H3"]);
}

#[tokio::test]
async fn a_thread_with_no_story_is_its_listed_sessions_only() {
    let host = FakeHost::new();
    let default = host.store("default");
    insert(&default, "H1", HUMAN, "listed, no story", None);
    host.threads
        .lock()
        .unwrap()
        .insert("H1".into(), (format!("{REVIEWER}@1"), None));
    // An off-roster session the store recorded with no story is not read.
    insert(&default, "H-gone", HUMAN, "an old no-story session", None);
    host.recorded.lock().unwrap().insert(
        format!("{REVIEWER}|"),
        vec![ThreadSession {
            session_id: "S-gone".into(),
            handle: Some("H-gone".into()),
        }],
    );
    let view = thread_inbox(&*host, REVIEWER, "", None).await.unwrap();
    assert_eq!(texts(&view), vec!["listed, no story"]);
    assert_eq!(view.addresses, vec!["H1", "S1"]);
    assert_eq!(view.handle, "H1");
}

#[tokio::test]
async fn the_inbox_with_a_story_reads_the_agents_thread_in_its_team_with_the_session_as_seat() {
    let host = FakeHost::new();
    let default = host.store("default");
    let design = host.store("design");
    let old = insert(&default, "H0", HUMAN, "the ended predecessor", None);
    let one = insert(&default, "H1", HUMAN, "seat one", None);
    insert(&default, "H3", HUMAN, "seat three", None);
    insert(&default, "H2", HUMAN, "not this thread", None);
    // Another team's mail stays in its team: the inbox reads one team.
    insert(&design, "H1", HUMAN, "in design", None);
    thread_of(&host, &[("H1", "1"), ("H3", "1")], &[("S0", "H0"), ("S1", "H1"), ("S3", "H3")]);
    let read = |story: Option<&str>, session: Option<&str>| {
        let query = InboxQuery {
            agent_id: Some(format!("{REVIEWER}@7")),
            story_id: story.map(str::to_owned),
            session_id: session.map(str::to_owned),
            ..Default::default()
        };
        let host = host.clone();
        async move { inbox(&*host, &team("default"), &query, &listed()).await.unwrap() }
    };
    let seat = read(Some("STORY-1"), Some("S1")).await;
    assert_eq!(ids(&seat), vec![one, old]);
    // The thread's handles come with it, so a page draws its predecessors' mail as the agent's.
    assert_eq!(
        seat.thread_sessions,
        Some(vec!["S0".to_string(), "H0".to_string(), "S1".to_string(), "H1".to_string()])
    );
    assert_eq!(read(None, None).await.thread_sessions, None);
    // No seat: the whole thread.
    assert_eq!(read(Some("STORY-1"), None).await.messages.len(), 3);
    // A thread with no session reads nothing, not every message in scope.
    assert!(read(Some("STORY-2"), None).await.messages.is_empty());
    // Without a story, agentId keeps its meaning: the agent's role inbox and running instances.
    let agent = read(None, None).await;
    assert!(!ids(&agent).contains(&old));
}

// ── story filter ────────────────────────────────────────────────────────────────

fn insert_story(
    store: &WeftStore,
    from: &str,
    to: &str,
    text: &str,
    reply: Option<i64>,
    story: Option<&str>,
) -> i64 {
    inbox::inbox_insert_request_outcome(
        store, from, to, text, reply, None, None, None, None, None, None, None, None, None, None,
        story,
    )
    .unwrap()
    .0
}

fn story_query(story: &str) -> InboxQuery {
    InboxQuery {
        story: Some(story.into()),
        ..Default::default()
    }
}

#[tokio::test]
async fn story_filter_alone_reads_the_card_and_its_answer() {
    let host = FakeHost::new();
    let store = host.store("default");
    let card = insert_story(&store, "H1", HUMAN, "decide?", None, Some("DEMO-5"));
    let answer = insert_story(&store, HUMAN, "H1", "go", Some(card), Some("DEMO-5"));
    let other = insert_story(&store, "H1", HUMAN, "other", None, Some("DEMO-6"));
    let plain = insert(&store, "H1", HUMAN, "no story", None);
    let read = |query: InboxQuery| {
        let host = host.clone();
        async move { inbox(&*host, &team("default"), &query, &listed()).await.unwrap() }
    };
    // The story is not an address filter: alone it reads every direction, not nothing.
    assert!(!story_query("DEMO-5").has_filter());
    let story = read(story_query("DEMO-5")).await;
    assert_eq!(ids(&story), vec![answer, card]);
    assert_eq!(story.matched, 2);
    // An explicit scope still holds.
    let to_human = read(InboxQuery {
        scope: Some(InboxScope::ToHuman),
        ..story_query("DEMO-5")
    })
    .await;
    assert_eq!(ids(&to_human), vec![card]);
    // Exact and case-sensitive; an unknown story reads none.
    for none in ["demo-5", "DEMO-50", "DEMO"] {
        let view = read(story_query(none)).await;
        assert!(view.messages.is_empty(), "{none}");
        assert_eq!(view.matched, 0);
    }
    // Blank is ignored: the default read.
    assert_eq!(ids(&read(story_query("  ")).await), vec![plain, other, card]);
    // Surrounding whitespace is trimmed, as the store trims it.
    assert_eq!(ids(&read(story_query(" DEMO-6 ")).await), vec![other]);
    // `storyId` without `agentId` is still ignored.
    let thread_only = read(InboxQuery {
        story_id: Some("DEMO-5".into()),
        ..Default::default()
    })
    .await;
    assert_eq!(ids(&thread_only), vec![plain, other, card]);
}

#[tokio::test]
async fn story_filter_counts_total_limit_and_has_more_after_the_filter() {
    let host = FakeHost::new();
    let store = host.store("default");
    let mut five = Vec::new();
    for n in 0..600 {
        let story = if n % 2 == 0 { "DEMO-5" } else { "DEMO-6" };
        let id = insert_story(&store, "H1", HUMAN, &format!("n{n}"), None, Some(story));
        if story == "DEMO-5" {
            five.push(id);
        }
    }
    five.reverse();
    let page = agent_answer(&host, serde_json::json!({"story": "DEMO-5", "limit": 100})).await;
    let got: Vec<i64> = page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["messageId"].as_i64().unwrap())
        .collect();
    assert_eq!(got, five[..100].to_vec());
    assert_eq!(page["total"], 300);
    assert_eq!(page["hasMore"], true);
    assert!(page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .all(|m| m["storyId"] == "DEMO-5"));
    // Paging with `before` while `hasMore` visits every filtered message once, even when
    // the 64 KB budget ends a page before `limit`.
    let (mut seen, mut before) = (Vec::new(), None::<i64>);
    loop {
        let mut args = serde_json::json!({"story": "DEMO-5", "limit": 300});
        if let Some(before) = before {
            args["before"] = before.into();
        }
        let answer = agent_answer(&host, args).await;
        let messages = answer["messages"].as_array().unwrap();
        assert!(messages.iter().all(|m| m["storyId"] == "DEMO-5"));
        seen.extend(messages.iter().map(|m| m["messageId"].as_i64().unwrap()));
        if answer["hasMore"] != true {
            break;
        }
        before = messages.last().and_then(|m| m["messageId"].as_i64());
    }
    assert_eq!(seen, five, "every DEMO-5 message once, newest first");
    let unknown = agent_answer(&host, serde_json::json!({"story": "DEMO-7"})).await;
    assert!(unknown["messages"].as_array().unwrap().is_empty());
    assert_eq!(unknown["total"], 0);
}

#[tokio::test]
async fn story_filter_ands_with_the_agents_thread() {
    let host = FakeHost::new();
    let store = host.store("default");
    let tagged = insert_story(&store, "H1", HUMAN, "seat, tagged", None, Some("DEMO-5"));
    let untagged = insert(&store, "H1", HUMAN, "seat, untagged", None);
    insert_story(&store, "H2", HUMAN, "not this thread", None, Some("DEMO-5"));
    thread_of(&host, &[("H1", "1")], &[("S1", "H1")]);
    let read = |story: Option<&str>| {
        let query = InboxQuery {
            agent_id: Some(format!("{REVIEWER}@7")),
            story_id: Some("STORY-1".into()),
            story: story.map(str::to_owned),
            ..Default::default()
        };
        let host = host.clone();
        async move { inbox(&*host, &team("default"), &query, &listed()).await.unwrap() }
    };
    assert_eq!(ids(&read(None).await), vec![untagged, tagged]);
    assert_eq!(ids(&read(Some("DEMO-5")).await), vec![tagged]);
    assert!(read(Some("DEMO-6")).await.messages.is_empty());
}

/// The export: a story's whole history, more than 500 rows and well past the 64 KB answer
/// budget, is read by walking `before` with `story` until `hasMore` is false.
#[tokio::test]
async fn story_filter_walk_reads_every_matching_row_once() {
    let host = FakeHost::new();
    let store = host.store("default");
    let mut seeded = Vec::new();
    for n in 0..620 {
        let body = format!("{n:03}{}", "x".repeat(1024));
        if n % 6 == 5 {
            insert_story(&store, HUMAN, "H1", &body, None, Some("DEMO-6"));
        } else {
            seeded.push(insert_story(&store, "H1", HUMAN, &body, None, Some("DEMO-5")));
        }
    }
    assert!(seeded.len() > 500);
    seeded.reverse();
    let (mut seen, mut before, mut budget_cut) = (Vec::new(), None::<i64>, false);
    loop {
        let mut args = serde_json::json!({"story": "DEMO-5", "include": ["text"], "limit": 100});
        if let Some(before) = before {
            args["before"] = before.into();
        }
        let answer = agent_answer(&host, args).await;
        assert!(serde_json::to_vec(&answer).unwrap().len() <= AGENT_ANSWER_BUDGET);
        let messages = answer["messages"].as_array().unwrap();
        assert!(!messages.is_empty());
        seen.extend(messages.iter().map(|m| m["messageId"].as_i64().unwrap()));
        if answer["hasMore"] != true {
            break;
        }
        budget_cut |= messages.len() < 100;
        before = messages.last().and_then(|m| m["messageId"].as_i64());
    }
    assert!(budget_cut, "the 64 KB budget ended a page before its limit");
    assert_eq!(seen, seeded, "every matching row once, newest first");
}

#[tokio::test]
async fn needs_you_count_only_reads_counts_row() {
    use crate::commands::agent_inbox::needs_you_count;
    use inbox::MessageKind::{NeedsYou, Update};
    use std::sync::atomic::Ordering;
    let host = FakeHost::new();
    // A host that keeps a projection answers from its counts row: no rows are listed.
    *host.needs_you.lock().unwrap() = Some(3);
    assert_eq!(needs_you_count(&*host, &team("default")).await, Ok(3));
    assert_eq!(host.projected_reads.load(Ordering::SeqCst), 0, "no inbox view built");

    // A host that keeps none projects the store once and counts the pending
    // (unread, unarchived) needs-you mail to the human.
    let design = host.store("design");
    insert_kind(&design, "decide?", Some(NeedsYou), None);
    insert_kind(&design, "pick one?", Some(NeedsYou), None);
    insert_kind(&design, "merged", Some(Update), None);
    let read = insert_kind(&design, "seen?", Some(NeedsYou), None);
    inbox::inbox_mark_read(&design, read, HUMAN).unwrap();
    let archived = insert_kind(&design, "filed?", Some(NeedsYou), None);
    inbox::inbox_mark_archived_many(&design, &[archived]).unwrap();
    assert_eq!(needs_you_count(&*host, &team("design")).await, Ok(2));
    assert_eq!(host.projected_reads.load(Ordering::SeqCst), 0);
}

fn role_session(
    session_id: &str,
    handle: &str,
    started_at_ms: i64,
    ended_at_ms: Option<i64>,
) -> crate::session_usage::agent_record::RoleSession {
    crate::session_usage::agent_record::RoleSession {
        session_id: session_id.into(),
        handle: Some(handle.into()),
        started_at_ms,
        ended_at_ms,
    }
}

#[tokio::test]
async fn a_role_chat_reads_every_session_of_the_role_in_time_order() {
    let host = FakeHost::new();
    let default = host.store("default");
    let design = host.store("design");
    insert(&default, HUMAN, "H0", "to the first session", None);
    insert(&design, "S0", HUMAN, "by its tab, in another team", None);
    insert(&default, "H1", HUMAN, "from the running session", None);
    // The roster gives H2 to S2, outside the role: an old session's H2 mail is not the role's.
    insert(&default, "H2", HUMAN, "not this role", None);
    let role = vec![
        role_session("S0", "H0", 10, Some(20)),
        role_session("S-old", "H2", 20, Some(30)),
        role_session("S1", "H1", 30, None),
    ];
    let view = role_chat(&*host, "S1", role, vec![]).await.unwrap();
    let ids: Vec<&str> = view
        .sessions
        .iter()
        .map(|s| s.session_id.as_str())
        .collect();
    assert_eq!(ids, ["S0", "S-old", "S1"]);
    assert_eq!(view.sessions[0].handle, "H0");
    assert_eq!(
        (view.sessions[2].started_at_ms, view.sessions[2].ended_at_ms),
        (30, None)
    );
    let got: Vec<&str> = view.messages.iter().map(|m| m.text.as_str()).collect();
    for want in [
        "to the first session",
        "by its tab, in another team",
        "from the running session",
    ] {
        assert!(got.contains(&want), "{want:?} missing from {got:?}");
    }
    assert!(!got.contains(&"not this role"), "{got:?}");
    let times: Vec<i64> = view.messages.iter().map(|m| m.created_at_ms).collect();
    assert!(times.windows(2).all(|w| w[0] <= w[1]), "{times:?}");
    let json = serde_json::to_value(&view).unwrap();
    assert_eq!(json["sessions"][2]["endedAtMs"], serde_json::Value::Null);
    assert_eq!(json["sessions"][0]["startedAtMs"], 10);
}

#[tokio::test]
async fn a_role_chat_with_no_recorded_session_is_the_asked_sessions_own_mail() {
    let host = FakeHost::new();
    let default = host.store("default");
    insert(&default, "H2", HUMAN, "a hand-started tab", None);
    let view = role_chat(&*host, "H2", vec![], vec![]).await.unwrap();
    assert!(view.sessions.is_empty());
    assert_eq!(texts_of(&view.messages), vec!["a hand-started tab"]);
}

fn texts_of(messages: &[ConversationMessage]) -> Vec<&str> {
    messages.iter().map(|m| m.text.as_str()).collect()
}

/// Team `default` with more mail of each class than its window: old mail the filtered reads
/// aim at, then a window and a bit more of each class, then a recent reply to old mail. The
/// views of a projection with the production window and of one holding every row, and the
/// ids the reads aim at.
struct DeepHistory {
    views: [InboxView; 2],
    old_agent: i64,
    recent_reply: i64,
    old_page: i64,
}

async fn deep_history(host: &Arc<FakeHost>) -> DeepHistory {
    use crate::live_hub::inbox::{read_batch, InboxProjection, INBOX_WINDOW};
    let store = host.store("default");
    inbox::inbox_insert_with_reply_to(
        &store,
        "H2",
        HUMAN,
        "decide",
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        Some(inbox::MessageKind::NeedsYou),
    )
    .unwrap();
    let old_agent = insert(&store, "H2", "H1", "old, to H1", None);
    insert_story(&store, "H2", HUMAN, "old story", None, Some("DEMO-9"));
    insert(&store, HUMAN, "reviewer", "old, to the queue", None);
    let mut to_human = Vec::new();
    for n in 0..INBOX_WINDOW + 20 {
        to_human.push(insert(&store, "H2", HUMAN, &format!("to human {n}"), None));
        insert(&store, HUMAN, "H2", &format!("to H2 {n}"), None);
    }
    // From H3 to H2: only its reply to `old_agent` ties it to H1's thread.
    let recent_reply = insert(&store, "H3", "H2", "recent reply", Some(old_agent));
    let sessions = host.sessions().await.unwrap();
    let mut views = Vec::new();
    for window in [INBOX_WINDOW, usize::MAX] {
        let mut projection = InboxProjection::with_window(window);
        let batch = read_batch(host.path("default"), true, vec![])
            .await
            .unwrap();
        projection.apply_batch(&**host, &sessions, &team("default"), batch, &[]);
        views.push(projection.view_parts(&team("default")).build());
    }
    let views: [InboxView; 2] = views.try_into().unwrap();
    assert!(views[0].truncated && !views[1].truncated);
    assert_eq!(views[0].messages.len(), 2 * INBOX_WINDOW);
    DeepHistory {
        views,
        old_agent,
        recent_reply,
        old_page: to_human[10],
    }
}

/// Each view's answer to `read` and how many store reads it took: windowed first.
async fn on_both<T, F, Fut>(host: &Arc<FakeHost>, views: &[InboxView; 2], read: F) -> [(T, u32); 2]
where
    F: Fn() -> Fut,
    Fut: std::future::Future<Output = T>,
{
    let mut out = Vec::new();
    for view in views {
        *host.projected.lock().unwrap() = Some(view.clone());
        let before = host.store_reads.load(std::sync::atomic::Ordering::SeqCst);
        let answer = read().await;
        let reads = host.store_reads.load(std::sync::atomic::Ordering::SeqCst) - before;
        out.push((answer, reads));
    }
    let [windowed, whole] = <[(T, u32); 2]>::try_from(out).ok().unwrap();
    [windowed, whole]
}

fn shape(view: &InboxView) -> (Vec<i64>, bool, usize) {
    (ids(view), view.has_more, view.matched)
}

/// Over history older than both class windows, every reader answers what it answers over the
/// whole history: a read of the scope alone from the window, with no store read; any other
/// read through the store.
#[tokio::test]
async fn readers_answer_from_the_window_as_from_the_whole_history() {
    let host = FakeHost::new();
    let deep = deep_history(&host).await;
    let scoped = |scope: Option<InboxScope>, limit: Option<u32>| InboxQuery {
        scope,
        limit,
        ..Default::default()
    };
    let scope_only = [
        InboxQuery::default(),
        scoped(Some(InboxScope::ToHuman), None),
        scoped(Some(InboxScope::ToAgents), None),
        scoped(Some(InboxScope::All), None),
        scoped(Some(InboxScope::All), Some(50)),
        scoped(Some(InboxScope::ToAgents), Some(600)),
    ];
    let filtered = [
        InboxQuery {
            agent_id: Some("H1".into()),
            ..Default::default()
        },
        InboxQuery {
            conversation: Some("H2".into()),
            before: Some(deep.old_page),
            limit: Some(5),
            ..Default::default()
        },
        InboxQuery {
            kind: Some(inbox::MessageKind::NeedsYou),
            ..Default::default()
        },
        story_query("DEMO-9"),
        InboxQuery {
            role: Some("reviewer".into()),
            ..Default::default()
        },
    ];
    for (queries, from_window) in [(&scope_only[..], true), (&filtered[..], false)] {
        for query in queries {
            let [(windowed, reads), (whole, whole_reads)] = on_both(&host, &deep.views, || {
                let (host, query) = (host.clone(), query.clone());
                async move {
                    inbox(&*host, &team("default"), &query, &listed())
                        .await
                        .unwrap()
                }
            })
            .await;
            assert_eq!(shape(&windowed), shape(&whole), "{query:?}");
            assert_eq!(whole_reads, 0, "{query:?}");
            if from_window {
                assert_eq!(reads, 0, "{query:?} reads no store rows");
            } else {
                assert!(reads > 0, "{query:?} reads the store");
            }
        }
    }
    // The thread crossing the window: the old message and the recent reply to it, which names
    // neither H1 nor its session.
    *host.projected.lock().unwrap() = Some(deep.views[0].clone());
    let thread = inbox(
        &*host,
        &team("default"),
        &InboxQuery {
            agent_id: Some("H1".into()),
            ..Default::default()
        },
        &listed(),
    )
    .await
    .unwrap();
    assert_eq!(ids(&thread), vec![deep.recent_reply, deep.old_agent]);
    // `list_messages` with no agent, per scope.
    for scope in [InboxScope::ToHuman, InboxScope::ToAgents, InboxScope::All] {
        let [(windowed, reads), (whole, _)] = on_both(&host, &deep.views, || {
            let host = host.clone();
            async move {
                crate::commands::agent_inbox::list_messages(
                    &*host,
                    &team("default"),
                    scope,
                    None,
                    &[],
                )
                .await
                .unwrap()
            }
        })
        .await;
        assert_eq!(shape(&windowed), shape(&whole), "{scope:?}");
        assert!(windowed.has_more, "{scope:?}");
        assert_eq!(reads, 0, "{scope:?}");
    }
    // An agent's `inbox_list`: `total` and `hasMore` through `agent_inbox`.
    for args in [
        serde_json::json!({}),
        serde_json::json!({"limit": 200}),
        serde_json::json!({"story": "DEMO-9"}),
    ] {
        let [(windowed, _), (whole, _)] = on_both(&host, &deep.views, || {
            let (host, args) = (host.clone(), args.clone());
            async move { agent_answer(&host, args).await }
        })
        .await;
        for key in ["messages", "total", "hasMore"] {
            assert_eq!(windowed[key], whole[key], "{args}: {key}");
        }
    }
    // The rollup: the newest 500 rows of the team, oldest first, and every conversation.
    let [(windowed, _), (whole, _)] = on_both(&host, &deep.views, || {
        let host = host.clone();
        async move { inbox_rollup(&*host).await.unwrap() }
    })
    .await;
    assert_eq!(windowed, whole);
    let mut rows: Vec<i64> = windowed
        .messages
        .iter()
        .filter(|m| m.team.team == "default")
        .map(|m| m.id)
        .collect();
    assert_eq!(rows.len(), 500);
    rows.sort_unstable();
    assert_eq!(rows.last(), Some(&deep.recent_reply));
    let newest: Vec<i64> = deep.views[1].messages[..500]
        .iter()
        .map(|m| m.message_id)
        .rev()
        .collect();
    assert_eq!(rows, newest);
}

/// The story filter's `total` over a projected inbox whose window holds only part of the
/// history: the twin of the store-only test above.
#[tokio::test]
async fn story_filter_counts_total_over_a_windowed_projection() {
    let host = FakeHost::new();
    let store = host.store("default");
    let mut five = Vec::new();
    for n in 0..600 {
        let story = if n % 2 == 0 { "DEMO-5" } else { "DEMO-6" };
        let id = insert_story(&store, "H1", HUMAN, &format!("n{n}"), None, Some(story));
        if story == "DEMO-5" {
            five.push(id);
        }
    }
    five.reverse();
    let mut projection = crate::live_hub::inbox::InboxProjection::default();
    let batch = crate::live_hub::inbox::read_batch(host.path("default"), true, vec![])
        .await
        .unwrap();
    projection.apply_batch(
        &*host,
        &host.sessions().await.unwrap(),
        &team("default"),
        batch,
        &[],
    );
    let view = projection.view_parts(&team("default")).build();
    assert!(view.truncated);
    *host.projected.lock().unwrap() = Some(view);
    let page = agent_answer(&host, serde_json::json!({"story": "DEMO-5", "limit": 100})).await;
    let got: Vec<i64> = page["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["messageId"].as_i64().unwrap())
        .collect();
    assert_eq!(got, five[..100].to_vec());
    assert_eq!(page["total"], 300);
    assert_eq!(page["hasMore"], true);
}

/// The rollup's wire shape: exactly these keys.
#[test]
fn rollup_serializes_exactly_its_four_keys() {
    let rollup = RollupDto {
        conversations: Vec::new(),
        messages: Vec::new(),
        roles: Vec::new(),
        human_unread: Some(0),
    };
    let value = serde_json::to_value(&rollup).unwrap();
    let mut keys: Vec<&str> = value
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(keys, ["conversations", "humanUnread", "messages", "roles"]);
}

/// The window's fields stay off the wire: a projected view serializes its usual keys.
#[test]
fn a_windowed_inbox_view_serializes_its_usual_keys() {
    let team = team("default");
    let mut projection = crate::live_hub::inbox::InboxProjection::with_window(1);
    for id in 1..=3 {
        let message = inbox::InboxMessage {
            id,
            from: "H1".into(),
            to: HUMAN.into(),
            text: "note".into(),
            created_at_ms: id,
            read_at_ms: None,
            in_reply_to: None,
            in_reply_to_team: None,
            primary_file: None,
            attachments: Vec::new(),
            archived_at_ms: None,
            withdrawn_at_ms: None,
            told_at_ms: None,
            delivery: None,
            on_click: None,
            content_type: None,
            via: None,
            role: None,
            reply_to: None,
            summary: None,
            kind: None,
            story_id: None,
        };
        projection.put(&team, message, inbox::MessageKind::Update);
    }
    let view = projection.view_parts(&team).build();
    assert!(view.truncated);
    assert_eq!(view.class_counts.to_human, 3);
    let value = serde_json::to_value(&view).unwrap();
    let mut keys: Vec<&str> = value
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        ["conversations", "hasMore", "humanUnread", "messages"]
    );
}

/// `live.inbox` answers over the window as over the whole history: what its read hands
/// `bounded_rows`, with and without `human`.
#[cfg(feature = "dashboard-publish")]
#[tokio::test]
async fn live_inbox_answers_from_the_window_as_from_the_whole_history() {
    let host = FakeHost::new();
    let deep = deep_history(&host).await;
    for human in [false, true] {
        let [(windowed, reads), (whole, _)] = on_both(&host, &deep.views, || {
            let host = host.clone();
            async move {
                let view = inbox_matching(
                    &*host,
                    &team("default"),
                    &InboxQuery::default(),
                    &listed(),
                    human,
                )
                .await
                .unwrap();
                let rows = view
                    .messages
                    .iter()
                    .map(|m| serde_json::json!({"messageId": m.message_id}));
                let mut answer = serde_json::json!({"messages": []});
                crate::dashboard_publish::catalog::bounded_rows(
                    rows,
                    view.matched,
                    crate::dashboard_publish::catalog::MAX_ROWS,
                    &answer.clone(),
                )
                .put_in(&mut answer, "messages");
                answer
            }
        })
        .await;
        assert_eq!(windowed, whole, "human: {human}");
        // The newest mail to the human is all from or to the human: the window holds it.
        assert_eq!(reads, 0, "human: {human}");
    }
}

/// The window of the bounded-read tests: small, so a seeded history overflows both classes.
const W: usize = 50;

/// The hash of the cached image an old message carries.
const IMAGE_SHA: &str = "6e340b9cffb37a989ca544e6bb780a2c78901d3fb33738768511a30617afa01d";

/// A history older than both test windows. Mail to the human is the busy class; mail to
/// agents overflows its window by a little, so a parent to an agent stays in its window while
/// an old reply under it, to the human, does not.
struct Seeded {
    /// The views of a projection keeping `W` rows per class and of one keeping every row.
    views: [InboxView; 2],
    /// An old needs-you card, pinned out of its window.
    card: i64,
    /// Old mail from H1, and a recent reply to it that names neither H1 nor its session.
    old_h1: i64,
    reply_h1: i64,
    /// A parent to an agent inside its window, and an old reply to the human under it.
    parent: i64,
    old_reply: i64,
    /// A thread from H6 crossing the window twice: an old root, a recent reply to it, and an
    /// old message made a reply to the recent one.
    chain: [i64; 3],
    /// Two old messages replying to each other, one from H7.
    cycle: [i64; 2],
    /// Old rows with more to present: a role message whose sender came to hold the role
    /// after sending it, a reaction and a cached image.
    routed: i64,
    reacted: i64,
    imaged: i64,
    /// Mail to the human about DEMO-8, newest first.
    demo8: Vec<i64>,
}

impl Seeded {
    /// How many of `ids` the windowed view does not hold: the rows a read of them reads.
    fn missing(&self, ids: &[i64]) -> usize {
        let held: std::collections::HashSet<i64> = self.views[0]
            .messages
            .iter()
            .map(|m| m.message_id)
            .collect();
        ids.iter().filter(|id| !held.contains(id)).count()
    }
    /// The whole history's row `id`.
    fn row(&self, id: i64) -> &crate::commands::agent_inbox::InboxRow {
        self.views[1]
            .messages
            .iter()
            .find(|m| m.message_id == id)
            .unwrap()
    }
}

fn image_attachment(sha: &str, state: &str) -> crate::media::Attachment {
    let config = crate::media::Config::default();
    let mut image =
        crate::media::Attachment::remote("https://example.com/cat.gif", "cat", &config, false)
            .unwrap();
    image.sha256 = Some(sha.into());
    image.state = state.into();
    image
}

/// A message to the human with the given Reply-To and kind.
fn insert_asking(
    store: &WeftStore,
    from: &str,
    text: &str,
    reply_to: Option<&str>,
    kind: Option<inbox::MessageKind>,
) -> i64 {
    inbox::inbox_insert_with_reply_to(
        store, from, HUMAN, text, None, None, None, None, None, reply_to, None, kind,
    )
    .unwrap()
}

/// Makes `id` a reply to `parent`, whichever is newer: the store only writes replies to older
/// mail, so a test writes the column.
fn set_reply(store: &WeftStore, id: i64, parent: i64) {
    inbox::inbox_set_reply_for_test(store, id, parent);
}

async fn seeded(host: &Arc<FakeHost>) -> Seeded {
    use crate::live_hub::inbox::{read_batch, InboxProjection};
    use inbox::MessageKind::NeedsYou;
    let store = host.store("default");
    let card = insert_asking(&store, "H2", "decide", None, Some(NeedsYou));
    let old_h1 = insert(&store, "H1", HUMAN, "old, from H1", None);
    insert(
        &store,
        "H0",
        HUMAN,
        "old, from the thread's first session",
        None,
    );
    insert(
        &store,
        HUMAN,
        "H0",
        "old, to the thread's first session",
        None,
    );
    let root = insert(&store, "H6", "H2", "chain root", None);
    let tail = insert(&store, "H2", "H3", "chain tail", None);
    let cycle = [
        insert(&store, "H7", "H2", "cycle x", None),
        insert(&store, "H2", "H3", "cycle y", None),
    ];
    let story = insert_story(&store, "H2", HUMAN, "old story", None, Some("DEMO-9"));
    insert_story(
        &store,
        HUMAN,
        "H2",
        "story answer",
        Some(story),
        Some("DEMO-9"),
    );
    let routed = insert_asking(&store, "H1", "which branch?", Some("role:manager"), None);
    let reacted = insert(&store, "H2", HUMAN, "old, reacted to", None);
    crate::weft::reactions::reaction_react(&store, reacted, HUMAN, "👍", None).unwrap();
    let imaged = insert(&store, "H2", HUMAN, "old, with an image", None);
    inbox::inbox_set_attachments(&store, imaged, &[image_attachment(IMAGE_SHA, "cached")]).unwrap();
    insert(&store, HUMAN, "reviewer", "old, to the queue", None);
    for n in 0..12 {
        insert(&store, HUMAN, "H2", &format!("old, to H2 {n}"), None);
    }
    let parent = insert(&store, "H4", "H2", "a parent inside its window", None);
    let old_reply = insert(&store, "H2", HUMAN, "an old reply under it", Some(parent));
    let mut demo8 = Vec::new();
    let mut to_agents = 0;
    for n in 0..200 {
        let text = format!("to the human {n}");
        if n % 3 == 0 {
            demo8.push(insert_story(
                &store,
                "H2",
                HUMAN,
                &text,
                None,
                Some("DEMO-8"),
            ));
        } else if n % 10 == 1 {
            insert_asking(&store, "H2", &text, None, Some(NeedsYou));
        } else {
            insert(&store, "H2", HUMAN, &text, None);
        }
        // With the two replies below, `parent` stays the oldest row of its window.
        if n % 4 == 0 && to_agents < W - 3 {
            insert(&store, HUMAN, "H2", &format!("to H2 {n}"), None);
            to_agents += 1;
        }
    }
    let middle = insert(&store, "H3", "H2", "chain middle", Some(root));
    let reply_h1 = insert(
        &store,
        "H3",
        "H2",
        "a recent reply to old mail",
        Some(old_h1),
    );
    set_reply(&store, tail, middle);
    set_reply(&store, cycle[0], cycle[1]);
    set_reply(&store, cycle[1], cycle[0]);
    inbox::inbox_mark_read(&store, old_h1, HUMAN).unwrap();
    // `routed`'s sender comes to hold the role it named: an update, no longer needs-you.
    crate::weft::role_inbox::register_role(&store, "manager", "H1", 1_000).unwrap();
    thread_of(host, &[], &[("S0", "H0")]);
    let sessions = host.sessions().await.unwrap();
    let mut views = Vec::new();
    for window in [W, usize::MAX] {
        let mut projection = InboxProjection::with_window(window);
        let batch = read_batch(host.path("default"), true, vec![])
            .await
            .unwrap();
        projection.apply_batch(&**host, &sessions, &team("default"), batch, &[]);
        views.push(projection.view_parts(&team("default")).build());
    }
    let views: [InboxView; 2] = views.try_into().unwrap();
    assert!(views[0].truncated && !views[1].truncated);
    let held = |id: i64| views[0].messages.iter().any(|m| m.message_id == id);
    assert!(held(parent) && held(middle) && held(reply_h1));
    for old in [card, old_h1, old_reply, root, tail, routed, reacted, imaged] {
        assert!(!held(old), "{old} is older than its window");
    }
    assert!(!held(cycle[0]) && !held(cycle[1]));
    demo8.reverse();
    Seeded {
        views,
        card,
        old_h1,
        reply_h1,
        parent,
        old_reply,
        chain: [root, middle, tail],
        cycle,
        routed,
        reacted,
        imaged,
        demo8,
    }
}

/// Each view's answer to `read` and the store rows and pages it read: windowed first.
async fn reads_on_both<T, F, Fut>(
    host: &Arc<FakeHost>,
    views: &[InboxView; 2],
    read: F,
) -> [(T, (usize, usize)); 2]
where
    F: Fn() -> Fut,
    Fut: std::future::Future<Output = T>,
{
    let path = host.path("default");
    let mut out = Vec::new();
    for view in views {
        *host.projected.lock().unwrap() = Some(view.clone());
        let (rows, pages) = crate::live_hub::inbox::store_reads(&path);
        let answer = read().await;
        let (rows_after, pages_after) = crate::live_hub::inbox::store_reads(&path);
        out.push((answer, (rows_after - rows, pages_after - pages)));
    }
    let [windowed, whole] = <[(T, (usize, usize)); 2]>::try_from(out).ok().unwrap();
    [windowed, whole]
}

fn agent_query(agent: &str) -> InboxQuery {
    InboxQuery {
        agent_id: Some(agent.into()),
        ..Default::default()
    }
}

/// Every filter over history older than both windows answers what the whole history does:
/// the same rows, `hasMore` and `matched`, reading only the rows its window lacks, by id,
/// and never a page.
#[tokio::test]
async fn filtered_reads_answer_over_the_index_as_over_the_whole_history() {
    let host = FakeHost::new();
    let seeded = seeded(&host).await;
    let conversation = seeded.row(seeded.old_reply).conversation.clone();
    let scoped = |scope: InboxScope, limit: Option<u32>| InboxQuery {
        scope: Some(scope),
        limit,
        ..Default::default()
    };
    let queries = [
        agent_query("H1"),
        InboxQuery {
            session_id: Some("S1".into()),
            ..Default::default()
        },
        InboxQuery {
            agent_id: Some(REVIEWER.into()),
            story_id: Some("STORY-1".into()),
            ..Default::default()
        },
        InboxQuery {
            role: Some("reviewer".into()),
            ..Default::default()
        },
        InboxQuery {
            kind: Some(inbox::MessageKind::NeedsYou),
            ..Default::default()
        },
        story_query("DEMO-9"),
        InboxQuery {
            limit: Some(10),
            ..story_query("DEMO-8")
        },
        agent_query("H4"),
        agent_query("H6"),
        agent_query("H7"),
        InboxQuery {
            conversation: Some(conversation.clone()),
            ..Default::default()
        },
        InboxQuery {
            conversation: Some(conversation),
            before: Some(seeded.old_reply),
            ..Default::default()
        },
        InboxQuery {
            before: Some(seeded.parent),
            ..scoped(InboxScope::All, None)
        },
        InboxQuery::default(),
        scoped(InboxScope::ToHuman, Some(50)),
        scoped(InboxScope::ToAgents, None),
        scoped(InboxScope::All, None),
        scoped(InboxScope::All, Some(50)),
    ];
    for query in &queries {
        for human_only in [false, true] {
            let [(windowed, (rows, pages)), (whole, _)] =
                reads_on_both(&host, &seeded.views, || {
                    let (host, query) = (host.clone(), query.clone());
                    async move {
                        inbox_matching(&*host, &team("default"), &query, &listed(), human_only)
                            .await
                            .unwrap()
                    }
                })
                .await;
            let case = format!("{query:?}, human only: {human_only}");
            assert_eq!(shape(&windowed), shape(&whole), "{case}");
            assert_eq!(windowed.messages, whole.messages, "{case}");
            assert_eq!(pages, 0, "{case}");
            let limit = query.limit.map_or(INBOX_WINDOW, |l| l as usize);
            assert!(rows <= limit, "{case}");
            assert_eq!(rows, seeded.missing(&ids(&windowed)), "{case}");
        }
    }
    // The threads across the window: a reply that names neither H1 nor its session, an old
    // reply under a recent parent, a reply older than its parent, and a cycle.
    *host.projected.lock().unwrap() = Some(seeded.views[0].clone());
    let thread = |query: InboxQuery| {
        let host = host.clone();
        async move {
            ids(&inbox(&*host, &team("default"), &query, &listed())
                .await
                .unwrap())
        }
    };
    let h1 = vec![seeded.reply_h1, seeded.routed, seeded.old_h1];
    assert_eq!(thread(agent_query("H1")).await, h1);
    let session = InboxQuery {
        session_id: Some("S1".into()),
        ..Default::default()
    };
    assert_eq!(thread(session).await, h1);
    assert_eq!(
        thread(agent_query("H4")).await,
        vec![seeded.old_reply, seeded.parent]
    );
    let [root, middle, tail] = seeded.chain;
    assert_eq!(thread(agent_query("H6")).await, vec![middle, tail, root]);
    assert_eq!(
        thread(agent_query("H7")).await,
        vec![seeded.cycle[1], seeded.cycle[0]]
    );
    // `list_messages` with an agent and its sessions, and an agent's `inbox_list`.
    let [(windowed, (rows, pages)), (whole, _)] = reads_on_both(&host, &seeded.views, || {
        let host = host.clone();
        async move {
            crate::commands::agent_inbox::list_messages(
                &*host,
                &team("default"),
                InboxScope::All,
                Some("H4"),
                &["H1".to_string()],
            )
            .await
            .unwrap()
        }
    })
    .await;
    assert_eq!(shape(&windowed), shape(&whole));
    assert_eq!(windowed.messages, whole.messages);
    assert_eq!((rows, pages), (seeded.missing(&ids(&windowed)), 0));
    for args in [
        serde_json::json!({"agentId": "H1"}),
        serde_json::json!({"story": "DEMO-8", "limit": 5}),
        serde_json::json!({"kind": "needs-you"}),
        serde_json::json!({"scope": "all", "before": seeded.parent}),
    ] {
        let [(windowed, (_, pages)), (whole, _)] = reads_on_both(&host, &seeded.views, || {
            let (host, args) = (host.clone(), args.clone());
            async move { agent_answer(&host, args).await }
        })
        .await;
        for key in ["messages", "total", "hasMore"] {
            assert_eq!(windowed[key], whole[key], "{args}: {key}");
        }
        assert_eq!(pages, 0, "{args}");
    }
}

/// Paging a conversation that crosses the window returns every id once, newest first.
#[tokio::test]
async fn a_conversation_pages_across_the_window_with_no_gap() {
    let host = FakeHost::new();
    let seeded = seeded(&host).await;
    let conversation = seeded.row(seeded.reacted).conversation.clone();
    let page = |before: Option<i64>, limit: u32| {
        let (host, conversation) = (host.clone(), conversation.clone());
        async move {
            let query = InboxQuery {
                conversation: Some(conversation),
                before,
                limit: Some(limit),
                ..Default::default()
            };
            inbox(&*host, &team("default"), &query, &listed())
                .await
                .unwrap()
        }
    };
    *host.projected.lock().unwrap() = Some(seeded.views[1].clone());
    let whole = page(None, 500).await;
    assert!(!whole.has_more);
    assert!(whole.messages.len() > 2 * W);
    *host.projected.lock().unwrap() = Some(seeded.views[0].clone());
    let path = host.path("default");
    let mut before = None;
    let mut paged = Vec::new();
    loop {
        let (rows, pages) = crate::live_hub::inbox::store_reads(&path);
        let next = page(before, 50).await;
        let (rows_after, pages_after) = crate::live_hub::inbox::store_reads(&path);
        assert!(next.messages.len() <= 50);
        assert!(rows_after - rows <= 50);
        assert_eq!(pages_after, pages);
        assert_eq!(
            next.matched,
            ids(&whole)
                .iter()
                .filter(|id| before.is_none_or(|b| **id < b))
                .count()
        );
        paged.extend(ids(&next));
        before = next.messages.last().map(|m| m.message_id);
        if !next.has_more {
            break;
        }
    }
    assert!(paged.windows(2).all(|w| w[0] > w[1]));
    assert_eq!(paged, ids(&whole));
}

/// `hasMore` at exactly `limit` matches and one past it, over a filter whose matches the
/// window mostly lacks: the read takes the matches it lacks by id, and nothing else.
#[tokio::test]
async fn has_more_sits_at_the_exact_boundary_and_a_sparse_filter_reads_only_its_misses() {
    let host = FakeHost::new();
    let seeded = seeded(&host).await;
    let n = seeded.demo8.len();
    let held = n - seeded.missing(&seeded.demo8);
    assert!(held > 0 && held < n);
    for (limit, has_more) in [(n, false), (n - 1, true)] {
        let query = InboxQuery {
            limit: Some(limit as u32),
            ..story_query("DEMO-8")
        };
        let [(windowed, (rows, pages)), (whole, _)] = reads_on_both(&host, &seeded.views, || {
            let (host, query) = (host.clone(), query.clone());
            async move {
                inbox(&*host, &team("default"), &query, &listed())
                    .await
                    .unwrap()
            }
        })
        .await;
        assert_eq!(shape(&windowed), shape(&whole), "limit {limit}");
        assert_eq!(ids(&windowed), seeded.demo8[..limit].to_vec());
        assert_eq!((windowed.has_more, windowed.matched), (has_more, n));
        assert_eq!(rows, seeded.missing(&seeded.demo8[..limit]));
        assert!(rows <= limit);
        assert_eq!(pages, 0);
        let args = serde_json::json!({"story": "DEMO-8", "limit": limit});
        let [(windowed, _), (whole, _)] = reads_on_both(&host, &seeded.views, || {
            let (host, args) = (host.clone(), args.clone());
            async move { agent_answer(&host, args).await }
        })
        .await;
        assert_eq!(windowed, whole, "limit {limit}");
        assert_eq!(
            (windowed["total"].clone(), windowed["hasMore"].clone()),
            (serde_json::json!(n), serde_json::json!(has_more))
        );
        assert_eq!(windowed["messages"].as_array().unwrap().len(), limit);
    }
}

/// A row read from the store is the unbounded projection's row: its conversation key,
/// reactions, presented image, names, kind (its sender came to hold the role it named),
/// unread and delivery. Its keys in `inbox_list` are a window-answered row's.
#[tokio::test]
async fn a_row_read_from_the_store_equals_the_projections_row() {
    let host = FakeHost::new();
    let seeded = seeded(&host).await;
    // Through `old_reply`: every row but `parent`, the oldest of its window, is older than
    // its window.
    let query = InboxQuery {
        scope: Some(InboxScope::All),
        before: Some(seeded.old_reply + 1),
        ..Default::default()
    };
    let [(windowed, (rows, _)), (whole, _)] = reads_on_both(&host, &seeded.views, || {
        let (host, query) = (host.clone(), query.clone());
        async move {
            inbox(&*host, &team("default"), &query, &listed())
                .await
                .unwrap()
        }
    })
    .await;
    assert_eq!(rows, seeded.missing(&ids(&windowed)));
    assert_eq!(rows, windowed.messages.len() - 1);
    let row = |id: i64| {
        windowed
            .messages
            .iter()
            .find(|m| m.message_id == id)
            .unwrap()
    };
    for id in [
        seeded.card,
        seeded.old_h1,
        seeded.routed,
        seeded.reacted,
        seeded.imaged,
    ] {
        assert_eq!(row(id), seeded.row(id), "{id}");
    }
    assert_eq!(windowed.messages, whole.messages);
    assert_eq!(row(seeded.routed).kind, inbox::MessageKind::Update);
    assert_eq!(row(seeded.card).kind, inbox::MessageKind::NeedsYou);
    assert!(!row(seeded.old_h1).unread && row(seeded.card).unread);
    assert_eq!(row(seeded.reacted).reactions.len(), 1);
    assert_eq!(row(seeded.imaged).attachments[0].state, "cached");
    assert_eq!(
        row(seeded.old_reply).conversation,
        seeded.row(seeded.parent).conversation
    );
    // `inbox_list`'s rows: a store-continued row has a window-answered row's keys.
    let keys = |row: &serde_json::Value| {
        let mut keys: Vec<String> = row.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    };
    let args = serde_json::json!({"scope": "all", "before": seeded.old_reply + 1, "limit": 500});
    let [(windowed, _), (whole, _)] = reads_on_both(&host, &seeded.views, || {
        let (host, args) = (host.clone(), args.clone());
        async move { agent_answer(&host, args).await }
    })
    .await;
    let (windowed, whole) = (
        windowed["messages"].as_array().unwrap(),
        whole["messages"].as_array().unwrap(),
    );
    assert_eq!(windowed.len(), whole.len());
    for (store_row, window_row) in windowed.iter().zip(whole) {
        assert_eq!(
            keys(store_row),
            keys(window_row),
            "{}",
            window_row["messageId"]
        );
    }
}

/// A window short of its newest rows (a held row was deleted) reads only the rows it lacks,
/// by id, for a read of the scope alone and for the rollup: never a page of the store.
#[tokio::test]
async fn a_short_window_reads_only_the_rows_it_lacks() {
    use crate::live_hub::inbox::{read_batch, InboxProjection};
    let host = FakeHost::new();
    let deep = deep_history(&host).await;
    let sessions = host.sessions().await.unwrap();
    let newest = deep.recent_reply;
    assert_eq!(deep.views[0].messages[0].message_id, newest);
    let mut views = Vec::new();
    for window in [INBOX_WINDOW, usize::MAX] {
        let mut projection = InboxProjection::with_window(window);
        let batch = read_batch(host.path("default"), true, vec![])
            .await
            .unwrap();
        projection.apply_batch(&*host, &sessions, &team("default"), batch, &[]);
        projection.remove(&team("default"), newest);
        views.push(projection.view_parts(&team("default")).build());
    }
    inbox::inbox_delete_for_test(&host.store("default"), newest);
    let views: [InboxView; 2] = views.try_into().unwrap();
    // The newest message was to an agent: that window is now one row short.
    assert!(!InboxView::holds_newest(
        &views[0],
        InboxScope::ToAgents,
        INBOX_WINDOW
    ));
    let held: std::collections::HashSet<i64> = ids(&views[0]).into_iter().collect();
    let lacked = |ids: &[i64]| ids.iter().filter(|id| !held.contains(id)).count();
    for scope in [InboxScope::ToHuman, InboxScope::ToAgents, InboxScope::All] {
        let [(windowed, (rows, pages)), (whole, _)] = reads_on_both(&host, &views, || {
            let host = host.clone();
            async move {
                crate::commands::agent_inbox::list_messages(
                    &*host,
                    &team("default"),
                    scope,
                    None,
                    &[],
                )
                .await
                .unwrap()
            }
        })
        .await;
        assert_eq!(shape(&windowed), shape(&whole), "{scope:?}");
        assert_eq!(windowed.messages, whole.messages, "{scope:?}");
        assert_eq!((rows, pages), (lacked(&ids(&windowed)), 0), "{scope:?}");
    }
    let [(windowed, (rows, pages)), (whole, _)] = reads_on_both(&host, &views, || {
        let host = host.clone();
        async move { inbox_rollup(&*host).await.unwrap() }
    })
    .await;
    assert_eq!(windowed, whole);
    let rolled: Vec<i64> = windowed
        .messages
        .iter()
        .filter(|m| m.team.team == "default")
        .map(|m| m.id)
        .collect();
    assert_eq!((rows, pages), (lacked(&rolled), 0));
    *host.projected.lock().unwrap() = None;
    assert_eq!(inbox_rollup(&*host).await.unwrap(), windowed);
}

/// Human-only keeps the mail from or to the human and nothing else, inside the window and out
/// of it, as over the whole history; the views a read returns let the projection's index go.
#[tokio::test]
async fn a_human_only_read_keeps_only_the_humans_mail_and_returns_no_index() {
    let host = FakeHost::new();
    let seeded = seeded(&host).await;
    let human = |m: &crate::commands::agent_inbox::InboxRow| m.from == HUMAN || m.to == HUMAN;
    let query = InboxQuery {
        scope: Some(InboxScope::All),
        ..Default::default()
    };
    for human_only in [false, true] {
        let [(windowed, (rows, pages)), (whole, _)] = reads_on_both(&host, &seeded.views, || {
            let (host, query) = (host.clone(), query.clone());
            async move {
                inbox_matching(&*host, &team("default"), &query, &listed(), human_only)
                    .await
                    .unwrap()
            }
        })
        .await;
        assert!(!windowed.index.is_some() && !whole.index.is_some());
        assert_eq!(
            windowed.messages, whole.messages,
            "human only: {human_only}"
        );
        let expected: Vec<i64> = seeded.views[1]
            .messages
            .iter()
            .filter(|m| !human_only || human(*m))
            .map(|m| m.message_id)
            .collect();
        assert_eq!(ids(&windowed), expected, "human only: {human_only}");
        assert_eq!(windowed.messages.iter().all(human), human_only);
        // Old mail to the human is read from the store; an old agent-to-agent root only
        // without the filter.
        for old in [seeded.card, seeded.old_h1, seeded.old_reply] {
            assert!(ids(&windowed).contains(&old), "{old}");
        }
        assert_eq!(ids(&windowed).contains(&seeded.chain[0]), !human_only);
        assert!(rows > 0 && pages == 0, "human only: {human_only}");
    }
}

#[test]
fn an_image_token_resolves_once_and_only_for_the_inbox_pane() {
    use crate::media::ingest::IngestTokens;
    let tokens = IngestTokens::default();
    let image = crate::media::Attachment::empty("cat.png");
    let now = std::time::Instant::now();
    // From a frame that isn't the app's own inbox: refused, and the token stays usable.
    let token = tokens.issue(image.clone(), now);
    let wanted = [token.clone()];
    assert!(resolve_image_tokens(&tokens, &wanted, false, MediaOwner::Human).is_err());
    assert!(resolve_image_tokens(&tokens, &wanted, true, MediaOwner::InboxPane).is_err());
    assert_eq!(
        resolve_image_tokens(&tokens, &wanted, false, MediaOwner::InboxPane).unwrap(),
        vec![(token, image)]
    );
    // Used once.
    assert!(resolve_image_tokens(&tokens, &wanted, false, MediaOwner::InboxPane).is_err());
    let unknown = ["unknown".to_string()];
    assert!(resolve_image_tokens(&tokens, &unknown, false, MediaOwner::InboxPane).is_err());
}

#[test]
fn several_image_tokens_resolve_in_order_and_a_refused_one_takes_none() {
    use crate::media::ingest::{IngestTokens, MAX_IMAGES};
    let tokens = IngestTokens::default();
    let now = std::time::Instant::now();
    let issue = |alt: &str| tokens.issue(crate::media::Attachment::empty(alt), now);
    let wanted: Vec<String> = ["a.png", "b.png", "c.png"].map(issue).to_vec();
    // One unknown token refuses the send and leaves the others sendable.
    let mut with_unknown = wanted.clone();
    with_unknown.push("unknown".into());
    assert!(resolve_image_tokens(&tokens, &with_unknown, false, MediaOwner::InboxPane).is_err());
    let taken = resolve_image_tokens(&tokens, &wanted, false, MediaOwner::InboxPane).unwrap();
    let alts: Vec<&str> = taken.iter().map(|(_, image)| image.alt.as_str()).collect();
    assert_eq!(alts, ["a.png", "b.png", "c.png"]);
    // A send that does not go puts every image back under its own token.
    tokens.settle_all(taken, false, now);
    let again = resolve_image_tokens(&tokens, &wanted, false, MediaOwner::InboxPane).unwrap();
    assert_eq!(again.len(), 3);
    // A send that went leaves them spent.
    tokens.settle_all(again, true, now);
    assert!(resolve_image_tokens(&tokens, &wanted, false, MediaOwner::InboxPane).is_err());
    // Over the cap is refused outright.
    let many: Vec<String> = (0..=MAX_IMAGES).map(|i| issue(&format!("{i}.png"))).collect();
    assert!(resolve_image_tokens(&tokens, &many, false, MediaOwner::InboxPane).is_err());
}

#[test]
fn the_single_image_token_joins_the_list_once() {
    let one = Some("t1".to_string());
    assert_eq!(wanted_image_tokens(one.clone(), None), ["t1"]);
    let list = Some(vec!["t2".to_string(), "t1".to_string()]);
    assert_eq!(wanted_image_tokens(one, list), ["t2", "t1"]);
    assert!(wanted_image_tokens(None, None).is_empty());
}

/// A role named `<team>/<role>` for a settled clash lands in that team's store under its local
/// name, from the person's composer as from every other role send: kept in the sender's own
/// team, no claim of the role would ever find it.
#[tokio::test]
async fn the_human_sends_a_team_named_role_to_the_team_that_settled_it() {
    let host = FakeHost::new();
    let port: Arc<dyn InboxHost> = host.clone();
    let repo = host
        .dir
        .path()
        .join(crate::weft::repo_roles::REPO_TEAM)
        .join("weft.sqlite3");
    crate::weft::repo_roles::RepoRoles::new(
        WeftStore::open(&repo).unwrap(),
        "default",
        vec![
            ("default".into(), host.store("default")),
            ("design".into(), host.store("design")),
        ],
    )
    .migrate(0)
    .unwrap();
    WeftStore::open(&repo)
        .unwrap()
        .conn()
        .unwrap()
        .execute(
            "INSERT OR REPLACE INTO wv_role_repo_map (team, local_role, repo_role, settled_at) \
             VALUES ('design', 'qa', 'design/qa', 0)",
            [],
        )
        .unwrap();

    let sent = send_as_human(
        &port,
        &team("default"),
        "design/qa",
        "check this",
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    let HumanSendResult::Sent { message_id, .. } = sent else {
        panic!("expected a role delivery, got {sent:?}");
    };
    let stored = inbox::inbox_get(&host.store("design"), message_id)
        .unwrap()
        .expect("in design's store");
    assert_eq!(stored.to, "qa");
    let queues =
        crate::weft::role_state::role_state_read(&host.store("design"), Some("qa"), 0, 5).unwrap();
    assert_eq!(queues[0].counts.pending, 1);
}

/// A role's chat follows the role, not a saved agent: a session with no saved agent that took
/// over the role minutes after the first holder started still reads the first holder's mail,
/// and the mail queued for the role, oldest first.
#[tokio::test]
async fn a_role_chat_follows_the_role_across_a_slow_handoff() {
    use crate::weft::role_inbox::{send_role_message_commit, RegisterOptions};
    let host = FakeHost::new();
    let home = tempfile::tempdir().unwrap();
    let usage = crate::session_usage::UsageStore::open(&home.path().join("usage.sqlite")).unwrap();
    for (session, handle, at) in [("S0", "H0", 0), ("S1", "H1", 60_000)] {
        let mut record = crate::session_usage::record::SessionRecord::new(session);
        record.handle = Some(handle.into());
        record.recorded_at_ms = at;
        usage.write_session_record(&record).unwrap();
    }
    // S0 took the role; S1 took it over three minutes later.
    let roles = crate::weft::repo_roles::RepoRoles::new(
        WeftStore::open(
            host.dir
                .path()
                .join(crate::weft::repo_roles::REPO_TEAM)
                .join("weft.sqlite3"),
        )
        .unwrap(),
        "default",
        vec![
            ("default".into(), host.store("default")),
            ("design".into(), host.store("design")),
        ],
    );
    roles.migrate(0).unwrap();
    let held_by = |session: &str| RegisterOptions {
        session_id: Some(session.into()),
        ..Default::default()
    };
    roles
        .register("coordinator", "a", &held_by("S0"), 1)
        .unwrap();
    roles
        .register("coordinator", "b", &held_by("S1"), 181)
        .unwrap();
    let default = host.store("default");
    insert(&default, HUMAN, "H0", "before the handoff", None);
    insert(&default, "H1", HUMAN, "after the handoff", None);
    send_role_message_commit(
        &default,
        HUMAN,
        "coordinator",
        "for the role",
        None,
        None,
        None,
        "h",
        200,
        None,
        None,
        None,
    )
    .unwrap();

    // The UI asks by the seat's tab session id; a handle reads the same chat.
    for asked in ["S1", "H1"] {
        let view = role_chat_in(&*host, home.path(), asked).await.unwrap();
        let ids: Vec<&str> = view
            .sessions
            .iter()
            .map(|s| s.session_id.as_str())
            .collect();
        assert_eq!(ids, ["S0", "S1"], "asked {asked}");
        let got = texts_of(&view.messages);
        for want in ["before the handoff", "after the handoff", "for the role"] {
            assert!(got.contains(&want), "{want:?} missing from {got:?}");
        }
    }
}

/// A session that never took a role is its own chat.
#[tokio::test]
async fn a_role_chat_of_a_session_that_took_no_role_is_its_own_mail() {
    let host = FakeHost::new();
    let home = tempfile::tempdir().unwrap();
    let usage = crate::session_usage::UsageStore::open(&home.path().join("usage.sqlite")).unwrap();
    let mut record = crate::session_usage::record::SessionRecord::new("S2");
    record.handle = Some("H2".into());
    usage.write_session_record(&record).unwrap();
    insert(&host.store("default"), "H2", HUMAN, "a plain tab", None);
    let view = role_chat_in(&*host, home.path(), "H2").await.unwrap();
    let ids: Vec<&str> = view
        .sessions
        .iter()
        .map(|s| s.session_id.as_str())
        .collect();
    assert_eq!(ids, ["S2"]);
    assert_eq!(texts_of(&view.messages), ["a plain tab"]);
}
