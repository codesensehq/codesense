// SPDX-License-Identifier: MIT
//! Attribution of older session records: the once-only back-fill of each record's root
//! launcher, which follows the existing launch-chain walk and never mints a work item.

use std::collections::BTreeMap;
use std::path::Path;

use super::event::{Tokens, UsageEvent};
use super::record::SessionRecord;
use super::{Filter, UsageStore};
use codesense_pty_core::agent_cli::AgentCli;

const FOREMAN_AGENT: &str = "codesense/docs/getting-started/foreman-claude@2";

/// A record as an older build wrote it: launched by `launched_by` (and the launcher tab
/// `launched_by_session`, when it kept one) at `at_ms`, holding `handle`.
fn old(session: &str, handle: &str, launched_by: Option<&str>, launched_by_session: Option<&str>, at_ms: i64) -> SessionRecord {
    let mut record = SessionRecord::new(session);
    record.handle = Some(handle.to_string());
    record.launched_by = launched_by.map(str::to_string);
    record.launched_by_session = launched_by_session.map(str::to_string);
    record.recorded_at_ms = at_ms;
    record
}

/// The rows an older store holds: every launcher kind, a reused handle, a cycle, a chain
/// past the hop limit, a launcher tab with no record here and the legacy launcher strings.
fn old_rows() -> Vec<SessionRecord> {
    let mut rows = vec![
        // A person's lead and its worker, followed by the tab the worker recorded.
        old("s-lead", "lead", Some("person-1"), None, 1_000),
        old("s-worker", "worker", Some("lead"), Some("s-lead"), 2_000),
        // One handle held by two leads in turn: a routine's, then a person's relaunch.
        old("s-old-lead", "relaunch", Some("routine:acme/ops/weekly"), None, 500),
        old("s-new-lead", "relaunch", Some("person-2"), None, 3_000),
        old("s-early-child", "early-child", Some("relaunch"), None, 2_500),
        old("s-late-child", "late-child", Some("relaunch"), None, 3_500),
        // A routine run recorded in the legacy form, by its name.
        old("s-legacy-routine", "legacy-run", Some("routine Steward weekly"), None, 600),
        // The Foreman, launched by a surface that names nobody, and an agent it launched.
        old("s-foreman", "foreman", Some("codesense"), None, 100),
        old("s-foreman-child", "foreman-child", Some("foreman"), None, 200),
        // Two records that name each other.
        old("s-a", "a", Some("b"), None, 50),
        old("s-b", "b", Some("a"), None, 50),
        // A launcher tab this Mac has no record of (a remote tab).
        old("s-remote-child", "remote-child", Some("remote-lead"), Some("tab-remote"), 700),
        // The legacy launcher strings.
        old("s-legacy-open", "legacy-open", Some("codesense"), None, 800),
        old("s-legacy-restore", "legacy-restore", Some("CodeSense restore"), None, 900),
    ];
    rows.iter_mut()
        .find(|r| r.session_id == "s-foreman")
        .unwrap()
        .agent = Some(FOREMAN_AGENT.to_string());
    // A chain of ten launches: the ninth hop is past the limit.
    rows.push(old("s-h0", "h0", Some("person-3"), None, 10));
    for n in 1..10 {
        let parent = format!("s-h{}", n - 1);
        rows.push(old(&format!("s-h{n}"), &format!("h{n}"), Some(&format!("h{}", n - 1)), Some(&parent), 10 + n));
    }
    rows
}

/// A store at `path` holding `rows` as an older build left it: no root launcher column and
/// no back-fill marker. The store is returned still open, so it can be read as it was.
fn old_store(path: &Path, rows: &[SessionRecord]) -> UsageStore {
    let store = UsageStore::open(path).unwrap();
    for row in rows {
        store.write_session_record(row).unwrap();
    }
    downgrade(&store);
    store
}

/// Take `store` back to what an older build left: no root launcher column, no back-fill marker.
fn downgrade(store: &UsageStore) {
    store
        .conn
        .execute_batch(
            "ALTER TABLE session_record DROP COLUMN root_launcher;
             DELETE FROM session_record_backfill;",
        )
        .unwrap();
}

/// Every record in the store, by session id.
fn records(store: &UsageStore) -> BTreeMap<String, SessionRecord> {
    let ids: Vec<String> = {
        let mut stmt = store.conn.prepare("SELECT session_id FROM session_record").unwrap();
        stmt.query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap()
    };
    ids.into_iter()
        .map(|id| {
            let record = store.read_session_record(&id).unwrap().unwrap();
            (id, record)
        })
        .collect()
}

/// What the back-fill gave `session`: its root launcher, or the reason it has none.
fn root(records: &BTreeMap<String, SessionRecord>, session: &str) -> Result<String, String> {
    let record = &records[session];
    match &record.root_launcher {
        Some(root) => {
            assert!(!record.unavailable.contains_key("rootLauncher"), "{session} has a root and a reason");
            Ok(root.clone())
        }
        None => Err(record.unavailable.get("rootLauncher").cloned().unwrap_or_else(|| panic!("{session}: no root and no reason"))),
    }
}

#[test]
fn the_back_fill_sets_each_old_records_root_launcher_by_the_launch_chain() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("usage.sqlite");
    old_store(&path, &old_rows());
    let store = UsageStore::open(&path).unwrap();
    let got = records(&store);
    let ok = |root: &str| Ok::<String, String>(root.to_string());
    let reason = |why: &str| Err::<String, String>(why.to_string());
    let foreman = ok("foreman:s-foreman");
    for (session, expected) in [
        ("s-lead", ok("person:person-1")),
        ("s-worker", ok("person:person-1")),
        ("s-old-lead", ok("routine:acme/ops/weekly")),
        ("s-new-lead", ok("person:person-2")),
        // A reused handle stands for the record that held it when the child was recorded.
        ("s-early-child", ok("routine:acme/ops/weekly")),
        ("s-late-child", ok("person:person-2")),
        ("s-legacy-routine", ok("routine:steward-weekly")),
        ("s-foreman", foreman.clone()),
        ("s-foreman-child", foreman),
        ("s-a", reason("launcher cycle")),
        ("s-b", reason("launcher cycle")),
        ("s-remote-child", reason("parent not recorded")),
        ("s-legacy-open", reason("launcher not recorded")),
        ("s-legacy-restore", reason("launcher not recorded")),
        ("s-h0", ok("person:person-3")),
        ("s-h8", ok("person:person-3")),
        ("s-h9", reason("launcher cycle")),
    ] {
        assert_eq!(root(&got, session), expected, "{session}");
    }
}

#[test]
fn a_second_back_fill_changes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("usage.sqlite");
    old_store(&path, &old_rows());
    let first = records(&UsageStore::open(&path).unwrap());
    // Reopening runs nothing; with the marker gone, the walk runs again and finds nothing to do.
    assert_eq!(records(&UsageStore::open(&path).unwrap()), first);
    UsageStore::open(&path)
        .unwrap()
        .conn
        .execute_batch("DELETE FROM session_record_backfill;")
        .unwrap();
    assert_eq!(records(&UsageStore::open(&path).unwrap()), first);
}

#[test]
fn the_launch_chain_walk_reads_a_handle_holder_by_the_handle_index() {
    let (_dir, store) = super::tests::store();
    let mut stmt = store
        .conn
        .prepare(&format!("EXPLAIN QUERY PLAN {}", super::charge::HANDLE_HOLDER_SQL))
        .unwrap();
    let plan = stmt
        .query_map(rusqlite::params!["lead@1", 1_790_000_000_000_i64], |r| r.get::<_, String>(3))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
        .join("\n");
    assert!(
        plan.contains("USING INDEX session_record_by_handle (handle=?)"),
        "the handle lookup should search the handle index:\n{plan}"
    );
}

#[test]
fn a_record_written_with_its_root_keeps_it_through_the_back_fill() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("usage.sqlite");
    let store = UsageStore::open(&path).unwrap();
    let mut rooted = old("s-rooted", "rooted", Some("codesense"), None, 10);
    rooted.root_launcher = Some("person:person-9".into());
    store.write_session_record(&rooted).unwrap();
    store.conn.execute_batch("DELETE FROM session_record_backfill;").unwrap();
    drop(store);
    let store = UsageStore::open(&path).unwrap();
    let back = store.read_session_record("s-rooted").unwrap().unwrap();
    assert_eq!(back.root_launcher.as_deref(), Some("person:person-9"));
    assert!(!back.unavailable.contains_key("rootLauncher"));
}

#[test]
fn the_back_fill_never_mints_a_work_item() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("usage.sqlite");
    let mut rows = old_rows();
    let mut tracked = old("s-tracked", "tracked", Some("person-1"), None, 1_100);
    tracked.work_item = Some("wi_0123456789abcdef".into());
    rows.push(tracked.clone());
    old_store(&path, &rows);
    let got = records(&UsageStore::open(&path).unwrap());
    for (session, record) in &got {
        if session == "s-tracked" {
            assert_eq!(record.work_item, tracked.work_item, "a recorded work item is kept");
            assert!(!record.unavailable.contains_key("workItem"));
        } else {
            assert_eq!(record.work_item, None, "{session} was given a work item");
            assert_eq!(
                record.unavailable.get("workItem").map(std::string::String::as_str),
                Some("predates work items"),
                "{session}"
            );
        }
    }
}

const SAMPLE_DAY: &str = include_str!("../../../tests/fixtures/sample-day-1402.json");

/// One of the 14:02 fixture's sessions, as its usage and session record hold it.
struct SampleSession {
    session: String,
    team: Option<String>,
    agent: Option<String>,
    launched_by: Option<String>,
    work_item: Option<String>,
    worktree: Option<String>,
    registered: bool,
    spend: f64,
}

fn sample_sessions() -> (Vec<SampleSession>, serde_json::Value) {
    let day: serde_json::Value = serde_json::from_str(SAMPLE_DAY).unwrap();
    let text = |row: &serde_json::Value, key: &str| row[key].as_str().map(str::to_string);
    let sessions = day["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| SampleSession {
            session: text(row, "session").unwrap(),
            team: text(row, "team"),
            // A record holds an agent as `key@revision`; the fixture's Foreman is the real one.
            agent: text(row, "agent").map(|agent| match agent.as_str() {
                "foreman" => FOREMAN_AGENT.to_string(),
                _ => format!("acme/agents/{agent}@1"),
            }),
            launched_by: text(row, "launchedBy"),
            work_item: text(row, "workItem"),
            worktree: text(row, "worktree"),
            registered: row["registered"].as_bool().unwrap(),
            spend: row["spendToday"].as_f64().unwrap(),
        })
        .collect();
    (sessions, day)
}

/// The story a fixture worktree such as `ctx/431` is for.
fn sample_story(worktree: &str) -> Option<String> {
    let id = worktree.strip_prefix("ctx/")?;
    str::parse::<u32>(id).ok().map(|n| format!("DEMO-{n}"))
}

/// A store holding the 14:02 fixture: one priced usage row per session at the fixture's
/// moment, and a session record for each registered session (the unregistered scratch tabs
/// have none). One session's attribution names another team than its record does.
fn sample_store(path: &Path) -> (UsageStore, Vec<SampleSession>, serde_json::Value) {
    let (sessions, day) = sample_sessions();
    let now_ms = day["nowMs"].as_i64().unwrap();
    let mut store = UsageStore::open(path).unwrap();
    let events: Vec<UsageEvent> = sessions
        .iter()
        .map(|s| UsageEvent {
            cli: AgentCli::Claude,
            event_id: format!("e-{}", s.session),
            session_id: s.session.clone(),
            at_ms: now_ms,
            cwd: Some(s.worktree.clone().unwrap_or_else(|| "/work/a".into())),
            model: "claude-sonnet-4-5".into(),
            tokens: Tokens { input: 100, ..Tokens::default() },
            reported_cost_usd: Some(s.spend),
        })
        .collect();
    store.ingest(&events).unwrap();
    for s in sessions.iter().filter(|s| s.registered) {
        let mut record = SessionRecord::new(s.session.as_str());
        record.org = Some("acme".into());
        record.team = s.team.clone();
        record.agent = s.agent.clone();
        record.launched_by = s.launched_by.clone();
        record.work_item = s.work_item.clone();
        record.story_id = s.worktree.as_deref().and_then(sample_story);
        record.recorded_at_ms = now_ms - 60_000;
        store.write_session_record(&record).unwrap();
    }
    store
        .attribute("tab-story-431", "acme", Some("steward"), "acme/agents/story-lead@1", "story-431", Some("ctx/431"))
        .unwrap();
    (store, sessions, day)
}

/// Every filter that came before the attribution keys, over the fixture's day.
fn existing_filters(now_ms: i64) -> Vec<Filter> {
    let day = 24 * 60 * 60 * 1000;
    vec![
        Filter::default(),
        Filter { since_ms: Some(now_ms), ..Filter::default() },
        Filter { until_ms: Some(now_ms + day), ..Filter::default() },
        Filter { since_ms: Some(now_ms - day), until_ms: Some(now_ms), ..Filter::default() },
        Filter { session_id: Some("tab-design".into()), ..Filter::default() },
        Filter { cwd: Some("ctx/418".into()), ..Filter::default() },
        Filter { story: Some("DEMO-431".into()), ..Filter::default() },
    ]
}

/// What a report counts: its totals and the sessions it holds.
fn counted(store: &UsageStore, filter: &Filter) -> (super::UsageTotals, Vec<String>) {
    let report = store.report(filter).unwrap();
    let mut sessions: Vec<String> = report.sessions.into_iter().map(|s| s.session_id).collect();
    sessions.sort();
    (report.totals, sessions)
}

#[test]
fn the_back_fill_leaves_every_total_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("usage.sqlite");
    let (store, _, day) = sample_store(&path);
    // Counted before the store is taken back to its older shape, which only `open` reads.
    let filters = existing_filters(day["nowMs"].as_i64().unwrap());
    let before: Vec<_> = filters.iter().map(|f| counted(&store, f)).collect();
    downgrade(&store);
    drop(store);
    let store = UsageStore::open(&path).unwrap();
    let after: Vec<_> = filters.iter().map(|f| counted(&store, f)).collect();
    assert_eq!(after, before);
    assert_eq!(before[0].0.cost_usd, day["expect"]["spendToday"].as_f64().unwrap());
}

#[test]
fn the_team_totals_and_the_no_team_remainder_make_the_whole_day() {
    let dir = tempfile::tempdir().unwrap();
    let (store, sessions, day) = sample_store(&dir.path().join("usage.sqlite"));
    let whole = store.report(&Filter::default()).unwrap().totals.cost_usd;
    assert_eq!(whole, day["expect"]["spendToday"].as_f64().unwrap());
    let mut by_teams = 0.0;
    for team in day["teams"].as_array().unwrap() {
        let team = team["team"].as_str().unwrap();
        let spent = store
            .report(&Filter { team: Some(team.into()), ..Filter::default() })
            .unwrap()
            .totals
            .cost_usd;
        // A team's total is its records' spend, whatever another session's attribution says.
        let expected: f64 = sessions
            .iter()
            .filter(|s| s.registered && s.team.as_deref() == Some(team))
            .map(|s| s.spend)
            .sum();
        assert_eq!(spent, expected, "{team}");
        by_teams += spent;
    }
    // The remainder: sessions whose record has no team, and sessions with no record.
    let no_team: f64 = sessions
        .iter()
        .filter(|s| !s.registered || s.team.is_none())
        .map(|s| s.spend)
        .sum();
    assert!(no_team > 0.0, "the fixture has spend outside every team");
    assert_eq!(by_teams + no_team, whole);
}

/// The sessions a report with `filter` holds.
fn matched(store: &UsageStore, filter: Filter) -> Vec<String> {
    counted(store, &filter).1
}

fn sorted(sessions: &[&str]) -> Vec<String> {
    let mut sessions: Vec<String> = sessions.iter().map(|s| s.to_string()).collect();
    sessions.sort();
    sessions
}

#[test]
fn each_attribution_key_narrows_to_the_sessions_its_records_name() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, sessions, day) = sample_store(&dir.path().join("usage.sqlite"));
    // A run its routine recorded in the legacy form, by name.
    let mut legacy = SessionRecord::new("tab-steward-legacy");
    legacy.team = Some("steward".into());
    legacy.launched_by = Some("routine Steward weekly".into());
    store.write_session_record(&legacy).unwrap();
    let now_ms = day["nowMs"].as_i64().unwrap();
    store
        .ingest(&[UsageEvent {
            cli: AgentCli::Claude,
            event_id: "e-legacy".into(),
            session_id: "tab-steward-legacy".into(),
            at_ms: now_ms,
            cwd: Some("/work/a".into()),
            model: "claude-sonnet-4-5".into(),
            tokens: Tokens { input: 100, ..Tokens::default() },
            reported_cost_usd: Some(1.0),
        }])
        .unwrap();
    let named = |pick: &dyn Fn(&SampleSession) -> bool| {
        let mut ids: Vec<String> = sessions.iter().filter(|s| s.registered && pick(s)).map(|s| s.session.clone()).collect();
        ids.sort();
        ids
    };

    // The record's team, even where the session's attribution names another.
    let delivery = matched(&store, Filter { team: Some("delivery".into()), ..Filter::default() });
    assert!(delivery.contains(&"tab-story-431".to_string()));
    assert_eq!(delivery, named(&|s| s.team.as_deref() == Some("delivery")));
    let steward = matched(&store, Filter { team: Some("steward".into()), ..Filter::default() });
    assert!(!steward.contains(&"tab-story-431".to_string()));
    let mut expected = named(&|s| s.team.as_deref() == Some("steward"));
    expected.push("tab-steward-legacy".into());
    expected.sort();
    assert_eq!(steward, expected);

    // An agent by its exact `key@revision` only: its key alone matches no revision.
    let reviewers = sorted(&["tab-ended-3", "tab-ended-4"]);
    assert_eq!(matched(&store, Filter { agent: Some("acme/agents/reviewer@1".into()), ..Filter::default() }), reviewers);
    assert_eq!(matched(&store, Filter { agent: Some("acme/agents/reviewer".into()), ..Filter::default() }), Vec::<String>::new());
    assert_eq!(matched(&store, Filter { agent: Some("acme/agents/reviewer@2".into()), ..Filter::default() }), Vec::<String>::new());
    assert_eq!(matched(&store, Filter { agent: Some("reviewer".into()), ..Filter::default() }), Vec::<String>::new());

    // The immediate launcher; a routine matches in both forms.
    assert_eq!(
        matched(&store, Filter { launched_by: Some("story-418".into()), ..Filter::default() }),
        named(&|s| s.launched_by.as_deref() == Some("story-418"))
    );
    assert_eq!(
        matched(&store, Filter { launched_by: Some("routine:acme/steward/steward-weekly".into()), ..Filter::default() }),
        sorted(&["tab-steward-lead", "tab-steward-legacy"])
    );
    // A launcher by its session id, which no live registry maps to its handle once it has ended.
    let mut child = store.read_session_record("tab-ended-3").unwrap().unwrap();
    child.launched_by_session = Some("s-ended-launcher".into());
    store.write_session_record(&child).unwrap();
    assert_eq!(
        matched(&store, Filter { launched_by: Some("s-ended-launcher".into()), ..Filter::default() }),
        sorted(&["tab-ended-3"])
    );

    assert_eq!(
        matched(&store, Filter { work_item: Some("wi_00000000000000b2".into()), ..Filter::default() }),
        sorted(&["tab-steward-lead", "tab-ended-8"])
    );

    // A session with no record matches none of the keys, whatever its usage says.
    for filter in [
        Filter { team: Some("delivery".into()), ..Filter::default() },
        Filter { agent: Some("acme/agents/story-lead@1".into()), ..Filter::default() },
        Filter { launched_by: Some("sprint-3".into()), ..Filter::default() },
        Filter { work_item: Some("wi_00000000000000a1".into()), ..Filter::default() },
    ] {
        let got = matched(&store, filter);
        assert!(!got.iter().any(|s| s.starts_with("tab-scratch")), "{got:?}");
    }

    // The keys narrow with the filters that came before them.
    assert_eq!(
        matched(&store, Filter { team: Some("delivery".into()), story: Some("DEMO-418".into()), ..Filter::default() }),
        sorted(&["tab-story-418", "tab-ended-2", "tab-ended-3", "tab-ended-4", "tab-ended-5"])
    );
}

#[test]
fn a_cursor_is_bound_to_its_attribution_keys() {
    let dir = tempfile::tempdir().unwrap();
    let (store, _, _) = sample_store(&dir.path().join("usage.sqlite"));
    let first = store
        .report(&Filter { team: Some("delivery".into()), limit: Some(1), ..Filter::default() })
        .unwrap();
    let cursor = first.next_cursor.expect("delivery has more than one session");
    let page = |filter: Filter| store.report(&Filter { cursor: Some(cursor.clone()), limit: Some(1), ..filter });
    assert!(page(Filter { team: Some("delivery".into()), ..Filter::default() }).is_ok());
    for other in [
        Filter::default(),
        Filter { team: Some("steward".into()), ..Filter::default() },
        Filter { team: Some("delivery".into()), agent: Some("acme/agents/dev@1".into()), ..Filter::default() },
        Filter { team: Some("delivery".into()), launched_by: Some("sprint-3".into()), ..Filter::default() },
        Filter { team: Some("delivery".into()), work_item: Some("wi_00000000000000a1".into()), ..Filter::default() },
    ] {
        assert!(page(other.clone()).is_err(), "{other:?}");
    }
}

#[test]
fn an_unknown_filter_key_is_still_refused() {
    for key in ["teamId", "agentKey", "launcher", "work_item", "rootLauncher"] {
        let got = serde_json::from_value::<Filter>(serde_json::json!({ key: "x" }));
        assert!(got.is_err(), "{key}");
    }
    let known = serde_json::json!({"team": "t", "agent": "a", "launchedBy": "l", "workItem": "wi_00000000000000a1"});
    assert!(serde_json::from_value::<Filter>(known).is_ok());
}
