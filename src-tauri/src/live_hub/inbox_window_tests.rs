// SPDX-License-Identifier: MIT
//! The windowed projection against the unbounded one. Every test applies the same mail to a
//! projection keeping `W` full rows per class and to one keeping every row, through
//! `apply_batch` the way the hub's pass does, and compares what each derives and emits.
use super::*;
use crate::commands::agent_inbox::{InboxScope, InboxView, KnownSession, KnownSessions};
use crate::mcp::session_list::SessionListRow;
use crate::weft::inbox::{InboxDelivery, InboxDeliveryState, RoleHolders, INBOX_LIST_LIMIT};
use crate::weft::reactions::Reaction;

/// The test-sized window.
const W: usize = 50;

struct TestHost;
#[async_trait::async_trait]
impl crate::commands::agent_inbox::InboxHost for TestHost {
    async fn team_store(&self, _team: &LaunchTeam) -> Result<std::path::PathBuf, String> {
        Err("no store".into())
    }
    async fn active_team(&self) -> Result<LaunchTeam, String> {
        Err("no active team".into())
    }
    fn launch_team(&self, _handle: &str) -> Option<LaunchTeam> {
        None
    }
    fn handle_for_session(&self, _session_id: &str) -> Option<String> {
        None
    }
    async fn sessions(&self) -> Result<KnownSessions, String> {
        Ok(KnownSessions::new(vec![]))
    }
    fn has_handle(&self, _handle: &str) -> bool {
        false
    }
    fn display_name(&self, _handle: &str) -> Option<String> {
        None
    }
    fn inbox_changed(&self, _changes: &[(LaunchTeam, Vec<i64>)]) {}
}

fn acme(team: &str) -> LaunchTeam {
    LaunchTeam {
        org: "acme".into(),
        team: team.into(),
    }
}

fn mail(id: i64, from: &str, to: &str) -> InboxMessage {
    InboxMessage {
        id,
        from: from.into(),
        to: to.into(),
        text: format!("message {id} from {from}"),
        created_at_ms: 1_000 + id,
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
    }
}

fn delivery(state: InboxDeliveryState) -> Option<InboxDelivery> {
    Some(InboxDelivery {
        state,
        picked_up_at_ms: None,
        instance: None,
        instance_session: None,
        accepted_at_ms: None,
        disposition: None,
        note: None,
        withdrawn_at_ms: None,
    })
}

/// Who holds role `reviewer`: `holder`, as a store records it.
fn reviewer_held_by(holder: &str) -> RoleHolders {
    let dir = tempfile::tempdir().unwrap();
    let store = crate::weft::WeftStore::open(dir.path().join("roles.sqlite3")).unwrap();
    crate::weft::role_inbox::register_role(&store, "reviewer", holder, 1_000).unwrap();
    crate::weft::inbox::role_holders(&store).unwrap()
}

/// Session rows for `(handle, tab session, name)`, in team `web`.
fn session_rows(sessions: &[(&str, &str, &str)]) -> Vec<SessionListRow> {
    let state = crate::commands::dashboard_launch::DashboardLaunchState::new(8);
    for (handle, session, _) in sessions {
        state.register(handle, session, None);
    }
    let rows = state
        .snapshot()
        .into_iter()
        .map(|e| crate::commands::dashboard_launch::session_row(e, true))
        .collect();
    let mut rows =
        crate::mcp::session_list::session_list_rows_with_tabs(rows, |_| None, None, |_| None);
    for row in &mut rows {
        let (_, _, name) = sessions.iter().find(|(h, _, _)| *h == row.handle).unwrap();
        row.display_name = (*name).into();
        row.team = Some(acme("web"));
    }
    rows
}

/// The history every test team starts from, ids from 1. Its first messages sit far outside
/// a `W` window; `[NAMED]` names them.
const CARD: i64 = 1;
const ROLE_ASK: i64 = 2;
const TO_SESSION: i64 = 3;
const REPLY: i64 = 4;
const CYCLE: i64 = 5;
const TO_WITHDRAW: i64 = 12;
const SECOND_CARD: i64 = 13;
fn history() -> BTreeMap<i64, InboxMessage> {
    let mut out = BTreeMap::new();
    let mut add = |m: InboxMessage| {
        out.insert(m.id, m);
    };
    // A pending needs-you card older than its window.
    add(InboxMessage {
        kind: Some(MessageKind::NeedsYou),
        summary: Some("decide the release".into()),
        ..mail(CARD, "lead", HUMAN)
    });
    // Kind-less: it asks the human unless its sender holds `reviewer`.
    add(InboxMessage {
        reply_to: Some("role:reviewer".into()),
        ..mail(ROLE_ASK, "lead", HUMAN)
    });
    // The human to a session, neither told nor read: a queued delivery row.
    add(mail(TO_SESSION, HUMAN, "worker-a"));
    // A reply whose root is older than the window.
    add(InboxMessage {
        in_reply_to: Some(TO_SESSION),
        ..mail(REPLY, "worker-a", HUMAN)
    });
    // A reply cycle.
    add(InboxMessage {
        in_reply_to: Some(CYCLE + 1),
        ..mail(CYCLE, "worker-a", HUMAN)
    });
    add(InboxMessage {
        in_reply_to: Some(CYCLE),
        ..mail(CYCLE + 1, HUMAN, "worker-a")
    });
    // Role mail, queued.
    add(InboxMessage {
        role: Some("reviewer".into()),
        delivery: delivery(InboxDeliveryState::Queued),
        ..mail(7, "lead", "reviewer")
    });
    // Archived and withdrawn mail.
    add(InboxMessage {
        archived_at_ms: Some(2_000),
        kind: Some(MessageKind::NeedsYou),
        ..mail(8, "worker-a", HUMAN)
    });
    add(InboxMessage {
        withdrawn_at_ms: Some(2_000),
        delivery: delivery(InboxDeliveryState::Withdrawn),
        ..mail(9, HUMAN, "worker-b")
    });
    add(mail(10, "worker-b", "worker-a"));
    add(InboxMessage {
        read_at_ms: Some(2_000),
        ..mail(11, "worker-a", HUMAN)
    });
    add(mail(TO_WITHDRAW, HUMAN, "worker-b"));
    add(InboxMessage {
        kind: Some(MessageKind::NeedsYou),
        ..mail(SECOND_CARD, "worker-b", HUMAN)
    });
    // Three windows of each class after them.
    let mut id = SECOND_CARD;
    for n in 0..3 * W as i64 {
        id += 1;
        add(InboxMessage {
            read_at_ms: (n % 3 != 0).then_some(3_000),
            kind: (n % 7 == 0).then_some(MessageKind::NeedsYou),
            summary: (n % 5 == 0).then(|| format!("summary {n}")),
            // The newest reply answers the old chain.
            in_reply_to: (n == 3 * W as i64 - 1).then_some(REPLY),
            ..mail(id, "worker-a", HUMAN)
        });
        id += 1;
        let from = if n % 2 == 0 { HUMAN } else { "worker-b" };
        add(InboxMessage {
            read_at_ms: (n % 2 == 0).then_some(3_000),
            ..mail(id, from, "worker-a")
        });
    }
    out
}

/// One team's store: its mail, reactions and the role holders it records.
struct Store {
    team: LaunchTeam,
    mail: BTreeMap<i64, InboxMessage>,
    reactions: Vec<Reaction>,
    holders: RoleHolders,
}

/// The stores and the session list.
struct Mail {
    stores: Vec<Store>,
    rows: Vec<SessionListRow>,
}
impl Mail {
    fn store(&mut self, team: &str) -> &mut Store {
        self.stores
            .iter_mut()
            .find(|s| s.team.team == team)
            .unwrap()
    }
    /// What `read_batch` reads: every row newest first when `ids` is `None`, else the rows of
    /// `ids` that exist.
    fn batch(&self, team: &LaunchTeam, ids: Option<&[i64]>) -> InboxBatch {
        let store = self.stores.iter().find(|s| s.team == *team).unwrap();
        let messages = match ids {
            None => store.mail.values().rev().cloned().collect(),
            Some(ids) => ids
                .iter()
                .filter_map(|id| store.mail.get(id).cloned())
                .collect(),
        };
        let reactions = store
            .reactions
            .iter()
            .filter(|r| ids.is_none_or(|ids| ids.contains(&r.message_id)))
            .cloned()
            .collect();
        InboxBatch {
            messages,
            reactions,
            holders: store.holders.clone(),
            announced: BTreeMap::new(),
        }
    }
}

/// A projection and the `inbox` and `messageDelivery` topics it has patched.
struct Side {
    inbox: InboxProjection,
    topic: BTreeMap<String, Value>,
    deliveries: BTreeMap<String, Value>,
}
/// Applies a pass the way `Topic::patch` does: removes first, then upserts.
fn patch(topic: &mut BTreeMap<String, Value>, rows: Vec<(Option<String>, Value)>, gone: &[String]) {
    for key in gone {
        topic.remove(key);
    }
    for (_, row) in rows {
        topic.insert(row["id"].as_str().unwrap().to_string(), row);
    }
}
impl Side {
    /// One hub pass: the batches of `writes` (a team not yet held hydrates), the session
    /// list, retiring every team outside `allowed`, and the re-reads it queued.
    fn pass(
        &mut self,
        mail: &Mail,
        writes: &[(LaunchTeam, Vec<i64>)],
        allowed: Option<&BTreeSet<String>>,
    ) -> BTreeMap<String, (LaunchTeam, BTreeSet<i64>)> {
        let sessions = KnownSessions::new(mail.rows.iter().map(KnownSession::from).collect());
        let (mut updates, mut removes) = (Vec::new(), Vec::new());
        updates.extend(self.inbox.refresh_sessions(&TestHost, &mail.rows));
        for (team, ids) in writes {
            let initial = !self.inbox.contains_team(team);
            let batch = mail.batch(team, (!initial).then_some(ids.as_slice()));
            let (changed, deleted) = self
                .inbox
                .apply_batch(&TestHost, &sessions, team, batch, ids);
            updates.extend(changed);
            removes.extend(deleted);
        }
        if let Some(allowed) = allowed {
            removes.extend(self.inbox.retain_teams(allowed));
            updates.retain(|(scope, _)| scope.as_ref().is_some_and(|key| allowed.contains(key)));
        }
        drop_removed(&mut updates, &removes);
        self.inbox.fill_session_fields(&mail.rows);
        let (deliveries, undelivered) = self.inbox.delivery_patch(&updates, &removes);
        patch(&mut self.topic, updates, &removes);
        patch(&mut self.deliveries, deliveries, &undelivered);
        self.inbox.take_rereads()
    }
}

/// The windowed side and the unbounded one, over the same mail.
struct World {
    mail: Mail,
    windowed: Side,
    unbounded: Side,
}
impl World {
    /// Two teams holding [`history`], hydrated.
    fn new() -> Self {
        let mut stores = Vec::new();
        for name in ["web", "ops"] {
            let mail = history();
            let newest = *mail.keys().next_back().unwrap();
            stores.push(Store {
                team: acme(name),
                mail,
                reactions: [REPLY, newest]
                    .into_iter()
                    .map(|message_id| Reaction {
                        message_id,
                        reactor: HUMAN.into(),
                        emoji: "👍".into(),
                        created_at_ms: 5_000,
                    })
                    .collect(),
                holders: RoleHolders::default(),
            });
        }
        let side = |window| Side {
            inbox: InboxProjection::with_window(window),
            topic: BTreeMap::new(),
            deliveries: BTreeMap::new(),
        };
        let mut world = World {
            mail: Mail {
                stores,
                rows: session_rows(&[("worker-a", "s-a", "Ada"), ("worker-b", "s-b", "Bo")]),
            },
            windowed: side(W),
            unbounded: side(usize::MAX),
        };
        world.step(&[(acme("web"), vec![]), (acme("ops"), vec![])], None);
        world
    }
    /// One pass on both sides, then the windowed side's queued re-reads, then the check that
    /// both agree.
    fn step(&mut self, writes: &[(LaunchTeam, Vec<i64>)], allowed: Option<&BTreeSet<String>>) {
        let mut rereads = self.windowed.pass(&self.mail, writes, allowed);
        let none = self.unbounded.pass(&self.mail, writes, allowed);
        assert!(none.is_empty(), "the unbounded side holds every row");
        for _ in 0..2 {
            if rereads.is_empty() {
                break;
            }
            let writes: Vec<_> = rereads
                .into_values()
                .map(|(team, ids)| (team, ids.into_iter().collect()))
                .collect();
            rereads = self.windowed.pass(&self.mail, &writes, None);
        }
        assert!(rereads.is_empty(), "one re-read settles the rows");
        self.assert_same();
    }
    /// Writes `message` to `team`'s store and passes it.
    fn send(&mut self, team: &str, message: InboxMessage) {
        let id = message.id;
        self.mail.store(team).mail.insert(id, message);
        self.step(&[(acme(team), vec![id])], None);
    }
    /// Changes message `id` of `team` in its store and passes it.
    fn change(&mut self, team: &str, id: i64, change: impl FnOnce(&mut InboxMessage)) {
        change(self.mail.store(team).mail.get_mut(&id).unwrap());
        self.step(&[(acme(team), vec![id])], None);
    }
    fn newest(&self, team: &str) -> i64 {
        let store = self
            .mail
            .stores
            .iter()
            .find(|s| s.team.team == team)
            .unwrap();
        *store.mail.keys().next_back().unwrap()
    }
    fn state(&self, team: &str) -> &TeamInbox {
        &self.windowed.inbox.teams[&team_key(&acme(team))].1
    }
    fn held(&self, team: &str, id: i64) -> bool {
        self.state(team).held(id).is_some()
    }
    fn assert_same(&self) {
        let (w, u) = (&self.windowed.inbox, &self.unbounded.inbox);
        assert_eq!(self.windowed.topic, self.unbounded.topic, "inbox topic");
        assert_eq!(
            self.windowed.deliveries, self.unbounded.deliveries,
            "messageDelivery topic"
        );
        assert_eq!(w.count_rows(), u.count_rows());
        assert_eq!(w.human_unread_total(), u.human_unread_total());
        assert_eq!(w.unread(), u.unread());
        assert_eq!(w.session_fields, u.session_fields);
        assert_eq!(w.needs_you_cards(), u.needs_you_cards());
        assert_eq!(w.held_teams(), u.held_teams());
        for team in w.held_teams() {
            let key = team_key(&team);
            let (state, whole) = (&w.teams[&key].1, &u.teams[&key].1);
            assert_eq!(state.records, whole.records, "{key}: index records");
            assert_eq!(state.unread, whole.unread, "{key}: unread sets");
            assert_eq!(state.needs, whole.needs, "{key}: needs sets");
            let (view, full) = (w.view_parts(&team).build(), u.view_parts(&team).build());
            assert_eq!(view.conversations, full.conversations, "{key}: summaries");
            assert_eq!(view.class_counts, full.class_counts, "{key}");
            assert!(!full.truncated);
            for row in &view.messages {
                let whole = full
                    .messages
                    .iter()
                    .find(|r| r.message_id == row.message_id);
                assert_eq!(Some(row), whole, "{key}: held row {}", row.message_id);
            }
            // Each window is the newest run of its class, at most `W` rows, and the bridge
            // rows are exactly the held ones.
            let mut held = BTreeSet::new();
            for (class, window) in state.windows.iter().enumerate() {
                assert!(
                    window.len() <= W,
                    "{key}: class {class} holds {}",
                    window.len()
                );
                let older = state
                    .records
                    .values()
                    .filter(|r| class_of(&r.to) == class && !window.contains_key(&r.id))
                    .map(|r| r.id)
                    .max();
                if let (Some(older), Some((oldest, _))) = (older, window.first_key_value()) {
                    assert!(older < *oldest, "{key}: class {class} window has a gap");
                }
                held.extend(window.keys().copied());
            }
            let rows: BTreeSet<_> = w
                .bridge_rows
                .get(&key)
                .into_iter()
                .flat_map(|r| r.keys().copied())
                .collect();
            assert_eq!(rows, held, "{key}: bridge rows");
            // The side map holds exactly the pending cards no window holds.
            let cards: BTreeSet<_> = state.needs.values().flatten().copied().collect();
            let pinned: BTreeSet<_> = state.pinned.keys().copied().collect();
            let expected: BTreeSet<_> = cards.difference(&held).copied().collect();
            assert_eq!(pinned, expected, "{key}: pinned cards");
        }
    }
}

#[test]
fn the_window_is_the_readers_cap_and_default_keeps_it() {
    assert_eq!(INBOX_WINDOW, INBOX_LIST_LIMIT as usize);
    assert_eq!(INBOX_WINDOW, 500);
    assert_eq!(InboxProjection::default().window, INBOX_WINDOW);
    assert_eq!(InboxProjection::with_window(W).window, W);
}

/// Hydration through `read_batch(initial)` keeps two windows of full rows per team, pins the
/// old card and indexes every message; one new message evicts its class's oldest row.
#[tokio::test]
async fn hydration_holds_two_windows_per_team_and_indexes_every_message() {
    let dir = tempfile::tempdir().unwrap();
    let mut inbox = InboxProjection::with_window(W);
    let sessions = KnownSessions::new(vec![]);
    let mut paths = BTreeMap::new();
    for name in ["web", "ops"] {
        let path = dir.path().join(format!("{name}.sqlite3"));
        let store = crate::weft::WeftStore::open(&path).unwrap();
        crate::weft::inbox::inbox_insert_with_reply_to(
            &store,
            "lead",
            HUMAN,
            "decide",
            None,
            None,
            None,
            None,
            None,
            None,
            Some("old card"),
            Some(MessageKind::NeedsYou),
        )
        .unwrap();
        for _ in 0..3 * W {
            for (from, to) in [("worker", HUMAN), (HUMAN, "worker")] {
                crate::weft::inbox::inbox_insert(
                    &store, from, to, "note", None, None, None, None, None,
                )
                .unwrap();
            }
        }
        let batch = read_batch(path.clone(), true, vec![]).await.unwrap();
        inbox.apply_batch(&TestHost, &sessions, &acme(name), batch, &[]);
        paths.insert(name, (path, store));
    }
    let seeded = 1 + 6 * W;
    assert_eq!(inbox.indexed_count(), 2 * seeded);
    assert_eq!(inbox.message_count(), 2 * 2 * W);
    for name in ["web", "ops"] {
        let key = team_key(&acme(name));
        let state = &inbox.teams[&key].1;
        assert_eq!(state.windows[0].len(), W);
        assert_eq!(state.windows[1].len(), W);
        assert_eq!(state.records.len(), seeded);
        assert_eq!(state.totals, [1 + 3 * W, 3 * W]);
        assert_eq!(inbox.bridge_rows[&key].len(), 2 * W);
        assert_eq!(Vec::from_iter(state.pinned.keys().copied()), vec![1]);
        assert_eq!(state.pinned[&1].summary.as_deref(), Some("old card"));
        let parts = inbox.view_parts(&acme(name));
        assert!(parts.truncated);
    }
    // One more message to the human evicts the oldest row of that class only.
    let (path, store) = &paths["web"];
    let key = team_key(&acme("web"));
    let before: [Vec<i64>; 2] = {
        let state = &inbox.teams[&key].1;
        [0, 1].map(|class| state.windows[class].keys().copied().collect())
    };
    let id = crate::weft::inbox::inbox_insert(
        store, "worker", HUMAN, "late", None, None, None, None, None,
    )
    .unwrap();
    let batch = read_batch(path.clone(), false, vec![id]).await.unwrap();
    inbox.apply_batch(&TestHost, &sessions, &acme("web"), batch, &[id]);
    let state = &inbox.teams[&key].1;
    let human: Vec<i64> = state.windows[0].keys().copied().collect();
    let mut expected = before[0][1..].to_vec();
    expected.push(id);
    assert_eq!(human, expected);
    assert_eq!(Vec::from_iter(state.windows[1].keys().copied()), before[1]);
    assert!(!inbox.bridge_rows[&key].contains_key(&before[0][0]));
    assert!(inbox.bridge_rows[&key].contains_key(&id));
    assert_eq!(inbox.message_count(), 2 * 2 * W);
    assert_eq!(inbox.indexed_count(), 2 * seeded + 1);
}

/// Hydration's derived views, held rows and emitted rows match the unbounded projection's.
#[test]
fn hydration_derives_and_emits_what_the_unbounded_projection_does() {
    let world = World::new();
    for team in ["web", "ops"] {
        assert!(!world.held(team, CARD));
        assert!(!world.held(team, REPLY));
        assert!(world.held(team, world.newest(team)));
        assert!(world.state(team).pinned.contains_key(&CARD));
        assert!(world.windowed.inbox.view_parts(&acme(team)).truncated);
    }
    // The old card and the old role ask both count toward the human's needs-you set.
    let cards = world.windowed.inbox.needs_you_cards();
    let web: Vec<_> = cards
        .iter()
        .filter(|c| c.team.as_deref() == Some("web"))
        .map(|c| c.message_id)
        .collect();
    assert!(web.contains(&CARD) && web.contains(&ROLE_ASK) && web.contains(&SECOND_CARD));
}

/// Updates to messages outside the window keep every derived view exact and never bring the
/// message back into a window.
#[test]
fn updates_outside_the_window_stay_exact_without_re_retaining() {
    let mut world = World::new();
    let outside = |world: &World, id| assert!(!world.held("web", id), "{id} is not re-retained");
    // Read.
    world.change("web", REPLY, |m| m.read_at_ms = Some(9_000));
    outside(&world, REPLY);
    // Withdraw.
    world.change("web", TO_WITHDRAW, |m| {
        m.withdrawn_at_ms = Some(9_000);
        m.delivery = delivery(InboxDeliveryState::Withdrawn);
    });
    outside(&world, TO_WITHDRAW);
    // Archive and unarchive a pinned card: it leaves the side map and comes back.
    world.change("web", SECOND_CARD, |m| m.archived_at_ms = Some(9_000));
    assert!(!world.state("web").pinned.contains_key(&SECOND_CARD));
    world.change("web", SECOND_CARD, |m| m.archived_at_ms = None);
    assert!(world.state("web").pinned.contains_key(&SECOND_CARD));
    outside(&world, SECOND_CARD);
    // Read, it leaves the side map for good.
    world.change("web", SECOND_CARD, |m| m.read_at_ms = Some(9_100));
    assert!(!world.state("web").pinned.contains_key(&SECOND_CARD));
    // A new reply to an old message: held, keyed by its old root.
    let reply = world.newest("web") + 1;
    world.send(
        "web",
        InboxMessage {
            in_reply_to: Some(TO_SESSION),
            ..mail(reply, "worker-a", HUMAN)
        },
    );
    assert!(world.held("web", reply));
    // Told, then read: the delivery row moves.
    world.change("web", TO_SESSION, |m| m.told_at_ms = Some(9_200));
    world.change("web", TO_SESSION, |m| m.read_at_ms = Some(9_300));
    outside(&world, TO_SESSION);
    // `lead` takes `reviewer`: the old kind-less ask turns into an update, then back.
    let recent = world.newest("web");
    world.mail.store("web").holders = reviewer_held_by("lead");
    world.step(&[(acme("web"), vec![recent])], None);
    assert_eq!(
        world.state("web").records[&ROLE_ASK].resolved,
        MessageKind::Update
    );
    assert!(!world.state("web").pinned.contains_key(&ROLE_ASK));
    world.mail.store("web").holders = RoleHolders::default();
    world.step(&[(acme("web"), vec![recent])], None);
    assert_eq!(
        world.state("web").records[&ROLE_ASK].resolved,
        MessageKind::NeedsYou
    );
    assert!(world.state("web").pinned.contains_key(&ROLE_ASK));
    outside(&world, ROLE_ASK);
    // A session change re-kinds it: `lead`'s tab session holds `reviewer`.
    world.mail.store("web").holders = reviewer_held_by("s-lead");
    world.step(&[(acme("web"), vec![recent])], None);
    assert_eq!(
        world.state("web").records[&ROLE_ASK].resolved,
        MessageKind::NeedsYou
    );
    world.mail.rows = session_rows(&[
        ("worker-a", "s-a", "Ada"),
        ("worker-b", "s-b", "Bo"),
        ("lead", "s-lead", "Lee"),
    ]);
    world.step(&[], None);
    assert_eq!(
        world.state("web").records[&ROLE_ASK].resolved,
        MessageKind::Update
    );
    outside(&world, ROLE_ASK);
    // Removed, outside the window and inside it.
    let newest = world.newest("web");
    world.mail.store("web").mail.remove(&CYCLE);
    world.mail.store("web").mail.remove(&newest);
    world.step(&[(acme("web"), vec![CYCLE, newest])], None);
    assert!(!world.state("web").records.contains_key(&CYCLE));
    // A rename queues re-reads in both teams; retiring `ops` drops its queue and its rows.
    world.mail.rows = session_rows(&[
        ("worker-a", "s-a", "Ada"),
        ("worker-b", "s-b", "Bea"),
        ("lead", "s-lead", "Lee"),
    ]);
    let web = BTreeSet::from([team_key(&acme("web"))]);
    world.step(&[], Some(&web));
    assert_eq!(world.windowed.inbox.held_teams(), vec![acme("web")]);
    assert_eq!(
        world.windowed.inbox.indexed_count(),
        world.state("web").records.len()
    );
}

/// A rename of a session named on both sides of the window re-emits the same rows, names,
/// keys and reactions included, once the queued re-read has run.
#[test]
fn a_rename_re_emits_the_same_rows_after_the_re_read() {
    let mut world = World::new();
    world.mail.rows = session_rows(&[("worker-a", "s-a", "Ada L."), ("worker-b", "s-b", "Bo")]);
    let mut rereads = world.windowed.pass(&world.mail, &[], None);
    assert!(
        rereads[&team_key(&acme("web"))].1.contains(&REPLY),
        "an old row naming the session is read again"
    );
    world.unbounded.pass(&world.mail, &[], None);
    while !rereads.is_empty() {
        let writes: Vec<_> = rereads
            .into_values()
            .map(|(team, ids)| (team, ids.into_iter().collect()))
            .collect();
        rereads = world.windowed.pass(&world.mail, &writes, None);
    }
    world.assert_same();
    let row = &world.windowed.topic[&message_key(&acme("web"), REPLY)];
    assert_eq!(row["message"]["fromName"], "Ada L.");
}

/// One team, `web`, holding `messages`, with no session rows.
fn one_team(messages: impl IntoIterator<Item = InboxMessage>) -> Mail {
    Mail {
        stores: vec![Store {
            team: acme("web"),
            mail: messages.into_iter().map(|m| (m.id, m)).collect(),
            reactions: Vec::new(),
            holders: RoleHolders::default(),
        }],
        rows: Vec::new(),
    }
}

/// A message older than every row of a full window is evicted as it is admitted: it is not
/// held and leaves no row behind, so the view does not count it as held.
#[test]
fn a_message_evicted_on_admission_leaves_no_row() {
    let store = one_team((1..=3).map(|id| mail(id, "worker-a", HUMAN)));
    let mut side = Side {
        inbox: InboxProjection::with_window(2),
        topic: BTreeMap::new(),
        deliveries: BTreeMap::new(),
    };
    // Hydration reads newest first: 3 and 2 fill the window, then 1 is admitted and evicted.
    side.pass(&store, &[(acme("web"), vec![])], None);
    let key = team_key(&acme("web"));
    let state = &side.inbox.teams[&key].1;
    assert_eq!(
        state.windows[0].keys().copied().collect::<Vec<_>>(),
        vec![2, 3]
    );
    assert_eq!(state.left_out[0], Some(1));
    assert_eq!(
        side.inbox.bridge_rows[&key]
            .keys()
            .copied()
            .collect::<Vec<_>>(),
        vec![2, 3]
    );
    let view = side.inbox.view_parts(&acme("web")).build();
    assert!(view.truncated);
    assert_eq!(view.messages.len(), 2);
    assert!(InboxView::holds_newest(&view, InboxScope::ToHuman, 2));
    assert!(!InboxView::holds_newest(&view, InboxScope::ToHuman, 3));
}

/// A session list that arrives with a hydration reads nothing again, and a session that ends
/// reads again only the old rows that reply to it: what it shows changes for them alone.
#[test]
fn a_session_that_ends_re_reads_only_the_rows_that_reply_to_it() {
    let mut world = World::new();
    let mut fresh = Side {
        inbox: InboxProjection::with_window(W),
        topic: BTreeMap::new(),
        deliveries: BTreeMap::new(),
    };
    let all = [(acme("web"), vec![]), (acme("ops"), vec![])];
    assert!(fresh.pass(&world.mail, &all, None).is_empty());

    for row in &mut world.mail.rows {
        if row.handle == "worker-a" {
            row.state = crate::mcp::session_list::SessionState::Exited;
        }
    }
    let mut rereads = world.windowed.pass(&world.mail, &[], None);
    assert!(world.unbounded.pass(&world.mail, &[], None).is_empty());
    for team in ["web", "ops"] {
        let state = world.state(team);
        let outside = || {
            state
                .records
                .values()
                .filter(|r| TeamInbox::held(state, r.id).is_none())
        };
        let replying: BTreeSet<i64> = outside()
            .filter(|r| {
                crate::commands::agent_inbox::shown_reply_to(r.reply_to.clone())
                    .unwrap_or_else(|| r.from.clone())
                    == "worker-a"
            })
            .map(|r| r.id)
            .collect();
        let naming = outside()
            .filter(|r| r.from == "worker-a" || r.to == "worker-a")
            .count();
        assert_eq!(rereads[&team_key(&acme(team))].1, replying, "{team}");
        assert!(
            replying.len() < naming,
            "{team}: mail to the session is not read again"
        );
    }
    while !rereads.is_empty() {
        let writes: Vec<_> = rereads
            .into_values()
            .map(|(team, ids)| (team, ids.into_iter().collect()))
            .collect();
        rereads = world.windowed.pass(&world.mail, &writes, None);
    }
    world.assert_same();
    let row = &world.windowed.topic[&message_key(&acme("web"), 11)];
    assert_eq!(row["message"]["replyTargetEnded"], true);
}

/// A held row the session list re-projects and the same pass deletes leaves the topic: the
/// patch applies removes before upserts, so the re-projected row must not be sent.
#[test]
fn a_deleted_row_the_session_list_re_projects_leaves_the_topic() {
    let mut world = World::new();
    let id = world.newest("web");
    assert!(world.held("web", id));
    let key = message_key(&acme("web"), id);
    assert!(world.windowed.topic.contains_key(&key));
    world.mail.store("web").mail.remove(&id);
    world.mail.rows = session_rows(&[("worker-a", "s-a", "Ada L."), ("worker-b", "s-b", "Bo")]);
    world.step(&[(acme("web"), vec![id])], None);
    assert!(!world.windowed.topic.contains_key(&key));
    assert!(!world.unbounded.topic.contains_key(&key));
}
