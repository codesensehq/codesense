// SPDX-License-Identifier: MIT
use super::*;
use crate::weft::role_inbox::{send_role_message_commit, RegisterOptions};
use tempfile::TempDir;

const NOW: i64 = 1_000;

struct Org {
    dir: TempDir,
}

impl Org {
    fn new() -> Self {
        Self {
            dir: TempDir::new().unwrap(),
        }
    }

    fn store(&self, name: &str) -> WeftStore {
        WeftStore::open(self.dir.path().join(format!("{name}.sqlite3"))).unwrap()
    }

    /// The repo's stores as seen by a caller acting for `team`.
    fn roles(&self, team: &str) -> RepoRoles {
        RepoRoles::new(
            self.store("repo"),
            team,
            vec![
                ("alpha".into(), self.store("alpha")),
                ("beta".into(), self.store("beta")),
            ],
        )
    }
}

fn send(store: &WeftStore, role: &str, text: &str) -> i64 {
    send_role_message_commit(
        store, "sender", role, text, None, None, None, "h", NOW, None, None, None,
    )
    .unwrap()
    .1
}

fn pending(store: &WeftStore, role: &str) -> i64 {
    role_snapshot(&store.conn().unwrap(), role).unwrap().0
}

fn map_rows(roles: &RepoRoles) -> Vec<(String, String, String)> {
    let conn = roles.repo.conn().unwrap();
    let mut stmt = conn
        .prepare("SELECT team, local_role, repo_role FROM wv_role_repo_map ORDER BY 1, 2")
        .unwrap();
    let rows = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    rows
}

fn texts(rows: &[ClaimedDelivery]) -> Vec<String> {
    let mut t: Vec<String> = rows.iter().map(|d| d.text.clone()).collect();
    t.sort();
    t
}

#[test]
fn migration_names_roles_and_is_idempotent_with_nothing_dropped_or_duplicated() {
    let org = Org::new();
    let roles = org.roles("alpha");
    send(&roles.teams[0].1, "coordinator", "a1");
    send(&roles.teams[0].1, "coordinator", "a2");
    send(&roles.teams[0].1, "qa", "a-qa");
    send(&roles.teams[1].1, "qa", "b-qa");
    send(&roles.teams[1].1, "docs", "b-docs");

    let first = roles.migrate(NOW).unwrap();
    assert_eq!(first.teams, vec!["alpha", "beta"]);
    let named = map_rows(&roles);
    assert_eq!(
        named,
        vec![
            ("alpha".into(), "coordinator".into(), "coordinator".into()),
            ("alpha".into(), "qa".into(), "alpha/qa".into()),
            ("beta".into(), "docs".into(), "docs".into()),
            ("beta".into(), "qa".into(), "beta/qa".into()),
        ]
    );

    // A rerun settles nothing and changes nothing.
    assert_eq!(roles.migrate(NOW + 5).unwrap(), MigrationReport::default());
    assert_eq!(map_rows(&roles), named);

    // Every pending delivery is still there once, and each is claimed exactly once.
    assert_eq!(pending(&roles.teams[0].1, "coordinator"), 2);
    let me = RegisterOptions::default();
    let reg = roles.register("coordinator", "s1", &me, NOW).unwrap();
    assert_eq!(reg.pending_count, 2);
    let got = roles
        .claim("coordinator", "s1", reg.generation, 50, NOW, 60)
        .unwrap();
    assert_eq!(texts(&got), vec!["a1", "a2"]);
    let again = roles
        .claim("coordinator", "s1", reg.generation, 50, NOW, 60)
        .unwrap();
    assert!(again.is_empty(), "a claimed delivery is not claimed again");
    assert_eq!(roles.migrate(NOW + 9).unwrap(), MigrationReport::default());
}

#[test]
fn migration_keeps_a_live_team_holder_holding() {
    let org = Org::new();
    let roles = org.roles("alpha");
    let reg = crate::weft::role_inbox::register_role(&roles.teams[0].1, "lead", "s1", NOW).unwrap();
    send(&roles.teams[0].1, "lead", "hello");
    roles.migrate(NOW).unwrap();

    let got = roles
        .claim("lead", "s1", reg.generation, 50, NOW + 1, 60)
        .unwrap();
    assert_eq!(texts(&got), vec!["hello"]);
}

#[test]
fn two_teams_with_one_role_id_never_share_mail() {
    let org = Org::new();
    let alpha = org.roles("alpha");
    let beta = org.roles("beta");
    send(&alpha.teams[0].1, "qa", "alpha mail");
    send(&alpha.teams[1].1, "qa", "beta mail");
    let me = RegisterOptions::default();

    let a = alpha.register("qa", "holder-a", &me, NOW).unwrap();
    let b = beta.register("qa", "holder-b", &me, NOW).unwrap();
    let got_a = alpha
        .claim("qa", "holder-a", a.generation, 50, NOW, 60)
        .unwrap();
    let got_b = beta
        .claim("qa", "holder-b", b.generation, 50, NOW, 60)
        .unwrap();

    assert_eq!(texts(&got_a), vec!["alpha mail"]);
    assert_eq!(texts(&got_b), vec!["beta mail"]);
    assert_eq!(got_a[0].role, "alpha/qa");
    assert_eq!(got_b[0].role, "beta/qa");
    // The explicit spelling reaches the same queue.
    assert_eq!(alpha.repo_role("alpha/qa", NOW).unwrap(), "alpha/qa");
}

#[test]
fn a_role_id_first_used_later_by_a_second_team_is_prefixed_for_the_newcomer() {
    let org = Org::new();
    let alpha = org.roles("alpha");
    let beta = org.roles("beta");
    alpha.migrate(NOW).unwrap();
    let me = RegisterOptions::default();
    let first = alpha.register("ops", "a", &me, NOW).unwrap();
    assert_eq!(alpha.repo_role("ops", NOW).unwrap(), "ops");
    send(&beta.teams[1].1, "ops", "beta ops");
    send(&alpha.teams[0].1, "ops", "alpha ops");

    let second = beta.register("ops", "b", &me, NOW).unwrap();
    assert_eq!(beta.repo_role("ops", NOW).unwrap(), "beta/ops");
    let got_b = beta
        .claim("ops", "b", second.generation, 50, NOW, 60)
        .unwrap();
    let got_a = alpha
        .claim("ops", "a", first.generation, 50, NOW, 60)
        .unwrap();
    assert_eq!(texts(&got_b), vec!["beta ops"]);
    assert_eq!(texts(&got_a), vec!["alpha ops"]);
}

#[test]
fn an_unsettled_clash_found_by_the_first_holder_prefixes_both_teams() {
    let org = Org::new();
    let alpha = org.roles("alpha");
    let beta = org.roles("beta");
    alpha.migrate(NOW).unwrap();
    // Mail for one id lands in both teams after the one-time pass, before any holder.
    send(&alpha.teams[0].1, "triage", "alpha");
    send(&alpha.teams[1].1, "triage", "beta");

    let me = RegisterOptions::default();
    let b = beta.register("triage", "b", &me, NOW).unwrap();
    assert_eq!(beta.repo_role("triage", NOW).unwrap(), "beta/triage");
    assert_eq!(alpha.repo_role("triage", NOW).unwrap(), "alpha/triage");
    let got = beta
        .claim("triage", "b", b.generation, 50, NOW, 60)
        .unwrap();
    assert_eq!(texts(&got), vec!["beta"]);
}

fn share(roles: &RepoRoles, repo_role: &str) {
    let conn = roles.repo.conn().unwrap();
    for (team, _) in &roles.teams {
        conn.execute(
            "INSERT OR REPLACE INTO wv_role_repo_map (team, local_role, repo_role, settled_at) \
             VALUES (?1, ?2, ?3, 0)",
            params![team, repo_role, repo_role],
        )
        .unwrap();
    }
}

#[test]
fn a_claim_scans_every_store_the_role_names_without_double_claiming() {
    let org = Org::new();
    let roles = org.roles("alpha");
    roles.migrate(NOW).unwrap();
    // Both teams' stores are named as this one repo role, as the root-path work will.
    share(&roles, "shared");
    for i in 0..3 {
        send(&roles.teams[0].1, "shared", &format!("a{i}"));
        send(&roles.teams[1].1, "shared", &format!("b{i}"));
    }
    let me = RegisterOptions::default();
    let one = roles.register("shared", "one", &me, NOW).unwrap();
    let two = roles.register("shared", "two", &me, NOW).unwrap();
    assert_eq!(one.pending_count, 6);

    let first = roles
        .claim("shared", "one", one.generation, 4, NOW, 60)
        .unwrap();
    let second = roles
        .claim("shared", "two", two.generation, 50, NOW, 60)
        .unwrap();
    assert_eq!(first.len(), 4);
    assert_eq!(second.len(), 2);
    let mut all = texts(&first);
    all.extend(texts(&second));
    all.sort();
    assert_eq!(all, vec!["a0", "a1", "a2", "b0", "b1", "b2"]);
    let tokens: BTreeSet<_> = first
        .iter()
        .chain(&second)
        .map(|d| d.claim_token.clone())
        .collect();
    assert_eq!(tokens.len(), 6);
}

#[test]
fn accept_and_ack_find_the_store_that_issued_the_claim() {
    let org = Org::new();
    let roles = org.roles("alpha");
    roles.migrate(NOW).unwrap();
    share(&roles, "shared");
    // Both stores number their first delivery 1.
    send(&roles.teams[0].1, "shared", "a");
    send(&roles.teams[1].1, "shared", "b");
    let me = RegisterOptions::default();
    let reg = roles.register("shared", "one", &me, NOW).unwrap();
    let got = roles
        .claim("shared", "one", reg.generation, 50, NOW, 60)
        .unwrap();
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].delivery_id, got[1].delivery_id);

    for d in &got {
        let receipt = roles
            .accept(
                d.delivery_id,
                &d.claim_token,
                "one",
                reg.generation,
                AcceptKind::Work,
                "",
                NOW,
            )
            .unwrap();
        roles
            .ack(
                d.delivery_id,
                &d.claim_token,
                "one",
                reg.generation,
                &receipt,
                NOW,
            )
            .unwrap();
    }
    assert_eq!(pending(&roles.teams[0].1, "shared"), 0);
    let wrong = roles.accept(
        1,
        "no-such-token",
        "one",
        reg.generation,
        AcceptKind::Work,
        "",
        NOW,
    );
    assert!(matches!(wrong, Err(RoleInboxError::StaleClaim)));
}

#[test]
fn an_exclusive_holder_is_one_per_repo_and_release_returns_its_claims() {
    let org = Org::new();
    let roles = org.roles("alpha");
    send(&roles.teams[0].1, "boss", "m");
    let excl = RegisterOptions {
        exclusive: true,
        ..RegisterOptions::default()
    };
    let one = roles.register("boss", "one", &excl, NOW).unwrap();
    let refused = roles.register("boss", "two", &excl, NOW + 1);
    assert!(matches!(refused, Err(RoleInboxError::AlreadyHeld { .. })));

    let got = roles
        .claim("boss", "one", one.generation, 50, NOW + 1, 60)
        .unwrap();
    assert_eq!(got.len(), 1);
    assert_eq!(pending(&roles.teams[0].1, "boss"), 0);
    let released = roles
        .release("boss", "one", one.generation, NOW + 2)
        .unwrap();
    assert_eq!(released, 1);
    assert_eq!(pending(&roles.teams[0].1, "boss"), 1);
    assert!(roles.register("boss", "two", &excl, NOW + 3).is_ok());
}

#[test]
fn a_stale_registration_cannot_claim() {
    let org = Org::new();
    let roles = org.roles("alpha");
    send(&roles.teams[0].1, "boss", "m");
    let me = RegisterOptions::default();
    let reg = roles.register("boss", "one", &me, NOW).unwrap();
    let lapsed = roles.claim("boss", "one", reg.generation, 50, NOW + 61, 60);
    assert!(matches!(lapsed, Err(RoleInboxError::StaleRegistration)));
    let wrong = roles.claim("boss", "one", reg.generation + 1, 50, NOW, 60);
    assert!(matches!(wrong, Err(RoleInboxError::StaleRegistration)));
}

#[test]
fn a_holder_that_died_without_releasing_lapses_after_fifteen_seconds() {
    use crate::weft::role_inbox::SESSION_REGISTRATION_TTL_SECS;
    assert_eq!(SESSION_REGISTRATION_TTL_SECS, 15);
    let org = Org::new();
    let roles = org.roles("alpha");
    let dead = RegisterOptions {
        session_id: Some("tab-1".into()),
        exclusive: true,
        ttl_secs: SESSION_REGISTRATION_TTL_SECS,
    };
    roles.register("boss", "tab-1", &dead, NOW).unwrap();
    let next = RegisterOptions {
        session_id: Some("tab-2".into()),
        exclusive: true,
        ttl_secs: SESSION_REGISTRATION_TTL_SECS,
    };
    // Still inside the lapse: the dead holder keeps the role.
    assert!(matches!(
        roles.register("boss", "tab-2", &next, NOW + 14),
        Err(RoleInboxError::AlreadyHeld { .. })
    ));
    assert!(roles.has_live_holder("boss", NOW + 14).unwrap());
    // Past it: the role is free for the next holder.
    assert!(!roles.has_live_holder("boss", NOW + 16).unwrap());
    roles.register("boss", "tab-2", &next, NOW + 16).unwrap();
}

#[test]
fn role_mail_still_reads_where_it_was_sent_after_the_migration() {
    let org = Org::new();
    let roles = org.roles("alpha");
    let alpha = &roles.teams[0].1;
    send(alpha, "lead", "unread one");
    send(alpha, "lead", "unread two");
    let me = RegisterOptions {
        session_id: Some("tab-1".into()),
        ..RegisterOptions::default()
    };
    roles.register("lead", "tab-1", &me, NOW).unwrap();

    // The readers of the human inbox, role_state, session unread and wake all read the
    // team store; the holder is visible there and the mail is untouched.
    let held = crate::weft::role_inbox::live_role_sessions(alpha, "lead", NOW + 1).unwrap();
    assert_eq!(held, vec!["tab-1"]);
    let state = crate::weft::role_state::role_state_read(alpha, Some("lead"), NOW + 1, 20).unwrap();
    assert_eq!(state[0].counts.pending, 2);
    assert!(state[0]
        .registrations
        .iter()
        .any(|r| r.instance_id == "tab-1" && r.live));
    let unread = {
        let conn = alpha.conn().unwrap();
        crate::weft::role_inbox::pending_role_mail(&conn, "tab-1", "handle-1", NOW + 1).unwrap()
    };
    assert_eq!(unread.len(), 1);
    assert_eq!((unread[0].0.as_str(), unread[0].1), ("lead", 2));
    let listed: i64 = alpha
        .conn()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM wv_inbox WHERE recipient='lead' \
             AND id IN (SELECT message_id FROM wv_role_delivery WHERE role='lead')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(listed, 2);
}

fn session_opts(session: &str) -> RegisterOptions {
    RegisterOptions {
        session_id: Some(session.into()),
        exclusive: true,
        ttl_secs: crate::weft::role_inbox::SESSION_REGISTRATION_TTL_SECS,
    }
}

fn take(roles: &RepoRoles, session: &str, workspace: &str, now: i64) -> Take {
    take_gen(roles, session, workspace, now).0
}

fn take_gen(roles: &RepoRoles, session: &str, workspace: &str, now: i64) -> (Take, i64) {
    let (out, take) = roles
        .register_noted("boss", session, &session_opts(session), Some(workspace), now)
        .unwrap();
    (take.expect("a new holder is a take"), out.generation)
}

#[test]
fn a_release_then_a_take_within_five_minutes_is_a_handoff_line() {
    let org = Org::new();
    let roles = org.roles("alpha");
    let (first, generation) = take_gen(&roles, "tab-1", "ws:a", NOW);
    assert!(first.lines.is_empty(), "a first take says nothing");
    roles.release("boss", "tab-1", generation, NOW + 10).unwrap();
    let second = take(&roles, "tab-2", "ws:a", NOW + 120);
    assert_eq!(second.lines.len(), 1);
    assert_eq!(second.lines[0].kind, LineKind::HandedOff);
    assert_eq!(second.lines[0].workspace.as_deref(), Some("ws:a"));
    assert!(second.lines[0]
        .text("Coordinator")
        .starts_with("Coordinator handed off to a fresh session · "));
}

#[test]
fn a_holder_gone_long_ago_never_turns_a_later_release_into_going_quiet() {
    let org = Org::new();
    let roles = org.roles("alpha");
    // tab-1 lapsed long ago and never came back.
    take(&roles, "tab-1", "ws:a", NOW);
    roles.sweep(NOW + 20).unwrap();
    // tab-2 took the role much later, then released it; tab-3 takes over a minute on.
    let later = NOW + 10 * HANDOFF_WINDOW_SECS;
    let (_, generation) = take_gen(&roles, "tab-2", "ws:a", later);
    roles
        .release("boss", "tab-2", generation, later + 10)
        .unwrap();
    assert!(
        roles.sweep(later + 20).unwrap().is_empty(),
        "a release is not going quiet"
    );
    let next = take(&roles, "tab-3", "ws:a", later + 60);
    assert_eq!(next.lines.len(), 1);
    assert_eq!(next.lines[0].kind, LineKind::HandedOff);
}

#[test]
fn a_take_after_the_handoff_window_is_not_a_handoff() {
    let org = Org::new();
    let roles = org.roles("alpha");
    let (_, generation) = take_gen(&roles, "tab-1", "ws:a", NOW);
    roles.release("boss", "tab-1", generation, NOW).unwrap();
    let later = take(&roles, "tab-2", "ws:a", NOW + HANDOFF_WINDOW_SECS + 1);
    assert!(later.lines.is_empty());
}

#[test]
fn a_lapse_without_a_release_goes_quiet_once_and_the_next_take_is_back() {
    let org = Org::new();
    let roles = org.roles("alpha");
    take(&roles, "tab-1", "ws:a", NOW);
    assert!(roles.sweep(NOW + 5).unwrap().is_empty());
    let quiet = roles.sweep(NOW + 20).unwrap();
    assert_eq!(quiet.len(), 1);
    assert_eq!(quiet[0].1.kind, LineKind::WentQuiet);
    assert_eq!(quiet[0].1.text("Coordinator"), "Coordinator went quiet");
    assert!(
        roles.sweep(NOW + 40).unwrap().is_empty(),
        "a quiet role is said so once"
    );
    let back = take(&roles, "tab-2", "ws:a", NOW + 60);
    assert_eq!(back.lines.len(), 1);
    assert_eq!(back.lines[0].kind, LineKind::Back);
    assert_eq!(back.lines[0].text("Coordinator"), "Coordinator is back");
}

#[test]
fn a_lease_only_grows_across_holders_and_names_every_former_session() {
    let org = Org::new();
    let roles = org.roles("alpha");
    let (one, generation) = take_gen(&roles, "tab-1", "ws:a", NOW);
    roles.release("boss", "tab-1", generation, NOW + 1).unwrap();
    let two = take(&roles, "tab-2", "ws:a", NOW + 2);
    assert!(two.lease > one.lease);
    let holds = roles.holds_of_session("tab-2", NOW + 3).unwrap();
    assert_eq!(holds.len(), 1);
    assert_eq!(holds[0].lease, two.lease);
    assert_eq!(holds[0].former_sessions, vec!["tab-1", "tab-2"]);
}

#[test]
fn mail_waits_for_the_next_take_and_accepted_work_passes_to_the_new_holder() {
    let org = Org::new();
    let roles = org.roles("alpha");
    let me = RegisterOptions::default();
    let first = roles.register("boss", "one", &me, NOW).unwrap();
    send(&roles.teams[0].1, "boss", "accepted before the handoff");
    send(&roles.teams[0].1, "boss", "claimed but not accepted");
    let got = roles
        .claim("boss", "one", first.generation, 1, NOW, 60)
        .unwrap();
    assert_eq!(texts(&got), vec!["accepted before the handoff"]);
    roles
        .accept(
            got[0].delivery_id,
            &got[0].claim_token,
            "one",
            first.generation,
            AcceptKind::Work,
            "",
            NOW,
        )
        .unwrap();
    let unaccepted = roles
        .claim("boss", "one", first.generation, 1, NOW, 60)
        .unwrap();
    assert_eq!(texts(&unaccepted), vec!["claimed but not accepted"]);

    // The holder leaves; mail sent with no holder waits.
    assert_eq!(
        roles.release("boss", "one", first.generation, NOW + 1).unwrap(),
        1,
        "the claimed, unaccepted mail goes back to the queue"
    );
    send(&roles.teams[0].1, "boss", "sent to no one");

    let second = roles.register("boss", "two", &me, NOW + 2).unwrap();
    assert_eq!(second.pending_count, 2);
    assert_eq!(
        second.accepted_unacked.len(),
        1,
        "the accepted work is the new holder's to finish"
    );
    let next = roles
        .claim("boss", "two", second.generation, 10, NOW + 2, 60)
        .unwrap();
    assert_eq!(
        texts(&next),
        vec!["claimed but not accepted", "sent to no one"],
        "the queue is delivered once; the accepted work is not delivered again"
    );
    assert_eq!(
        second.accepted_unacked[0].delivery_id, got[0].delivery_id,
        "the accepted work handed over is the one the first holder accepted"
    );
}
