// SPDX-License-Identifier: MIT
//! Attribution of older session records: the once-only back-fill of each record's root
//! launcher, which follows the existing launch-chain walk and never mints a work item.

use std::collections::BTreeMap;
use std::path::Path;

use super::record::SessionRecord;
use super::UsageStore;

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
/// no back-fill marker.
fn old_store(path: &Path, rows: &[SessionRecord]) {
    let store = UsageStore::open(path).unwrap();
    for row in rows {
        store.write_session_record(row).unwrap();
    }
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
    tracked.work_item = Some("wi_0123456789abcdef0123456789abcdef".into());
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
