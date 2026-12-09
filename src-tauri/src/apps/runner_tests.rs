// SPDX-License-Identifier: MIT
//! The runner against a fake upstream and fake connectors, on paused tokio time.
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use rmcp::model::CallToolResult;
use serde_json::{json, Map, Value};
use tempfile::{tempdir, TempDir};

use super::runner::{wait_after, Env, Runner, Target, MAX_BACKOFF};
use super::upstream::{Connector, Run, RunError, Upstream};
use super::*;
use crate::mcp::hub::CallError;
use crate::records::binding::{execute, Binding};
use crate::records::Actor;

/// Planted in every failure the fake returns; it must never reach a status row. Fake values,
/// split so no source line holds a whole credential-shaped string.
const SECRET: &str = concat!(
    "Bea",
    "rer fixture-secret-",
    "token https://mail.example/private?key=fixture"
);

const APP: &str = "\
app: fixture
server: fixture-server
read_tools: [list_items]
how_to: Lists fixture items.
interval: 5m
collections:
  fixture-items:
    mode: cached
    fields: { subject: text }
  fixture-notes:
    mode: owned
    fields: { tags: list }
";

fn binding(tmp: &TempDir) -> Binding {
    let private = tmp.path().join("scratch/orgs/acme/ctx");
    std::fs::create_dir_all(private.join("content")).unwrap();
    Binding {
        caller: Default::default(),
        profile: "42".into(),
        org: "acme/ctx".into(),
        team: None,
        private_root: private,
        scratch_repo: tmp.path().join("scratch"),
        team_root: None,
    }
}

fn install(b: &Binding, folder: &str, manifest: &str) {
    let dir = b.private_root.join(APPS_DIR).join(folder);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("app.yaml"), manifest).unwrap();
}

fn settings(b: &Binding, app: &str, enabled: Value) {
    execute(
        b,
        "create",
        &json!({"collection": format!("{app}-sync"), "id": "settings",
                "fields": {"kind": "settings", "enabled": enabled}}),
        &Actor::human(),
        None,
        None,
    )
    .unwrap();
}

fn read(b: &Binding, collection: &str, id: &str) -> Option<crate::records::Record> {
    b.resolve(collection).ok()?.read(id).ok()
}

/// Answers every call with an empty result, or with `fail`; counts calls; can hold a call
/// until released.
#[derive(Default)]
struct FakeUpstream {
    calls: AtomicUsize,
    fail: Mutex<Option<CallError>>,
    hold: Mutex<Option<Arc<tokio::sync::Notify>>>,
}

#[async_trait]
impl Upstream for FakeUpstream {
    async fn call(&self, _: &str, _: Map<String, Value>) -> Result<CallToolResult, CallError> {
        self.calls.fetch_add(1, SeqCst);
        let hold = self.hold.lock().unwrap().clone();
        if let Some(hold) = hold {
            hold.notified().await;
        }
        match self.fail.lock().unwrap().clone() {
            Some(error) => Err(error),
            None => Ok(CallToolResult::success(vec![])),
        }
    }
}

/// Calls the upstream once, then writes three fixed rows into the app's cached collection.
struct ThreeRows;

#[async_trait]
impl Connector for ThreeRows {
    async fn run(&self, run: &mut Run<'_>) -> Result<(), RunError> {
        run.upstream.call("list_items", Map::new()).await?;
        let collection = format!("{}-items", run.manifest.app);
        for (id, subject) in [
            ("m1", "Engine notes"),
            ("m2", "Tea at four"),
            ("m3", "Review"),
        ] {
            run.upsert(
                &collection,
                id,
                vec![("subject".into(), json!(subject))],
                None,
            )
            .await?;
        }
        Ok(())
    }
}

struct FakeEnv {
    upstream: Arc<FakeUpstream>,
    connector: Option<Arc<dyn Connector>>,
}

impl Env for FakeEnv {
    fn upstream(&self, _: &Target) -> Arc<dyn Upstream> {
        self.upstream.clone()
    }
    fn connector(&self, _: &Target) -> Result<Arc<dyn Connector>, String> {
        self.connector
            .clone()
            .ok_or_else(|| "this CodeSense cannot run the app's connector yet".into())
    }
}

fn env(upstream: &Arc<FakeUpstream>) -> Arc<dyn Env> {
    Arc::new(FakeEnv {
        upstream: upstream.clone(),
        connector: Some(Arc::new(ThreeRows)),
    })
}

async fn tick(runner: &Runner, b: &Binding, env: Arc<dyn Env>) -> usize {
    let handles = runner.tick(targets(b), env);
    let started = handles.len();
    for handle in handles {
        handle.await.unwrap();
    }
    started
}

fn status(b: &Binding, app: &str) -> (String, String, Value) {
    let row = read(b, &format!("{app}-sync"), "status").expect("a status row");
    (
        row.fields["state"].as_str().unwrap().to_string(),
        row.fields["message"].as_str().unwrap().to_string(),
        row.fields["rowsWritten"].clone(),
    )
}

#[tokio::test(start_paused = true)]
async fn an_app_without_settings_or_switched_off_makes_no_call_and_writes_nothing() {
    for enabled in [None, Some(json!(false))] {
        let tmp = tempdir().unwrap();
        let b = binding(&tmp);
        install(&b, "fixture", APP);
        if let Some(enabled) = enabled {
            settings(&b, "fixture", enabled);
        }
        let upstream = Arc::new(FakeUpstream::default());
        let runner = Runner::default();
        for _ in 0..120 {
            assert_eq!(tick(&runner, &b, env(&upstream)).await, 0);
            tokio::time::advance(super::runner::TICK).await;
        }
        assert_eq!(upstream.calls.load(SeqCst), 0);
        assert!(read(&b, "fixture-sync", "status").is_none());
        assert!(!b.private_root.join("records/fixture-items").exists());
    }
}

#[tokio::test(start_paused = true)]
async fn a_run_writes_its_rows_and_status_and_an_unchanged_source_rewrites_nothing() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b, "fixture", APP);
    settings(&b, "fixture", json!(true));
    let upstream = Arc::new(FakeUpstream::default());
    let runner = Runner::default();

    assert_eq!(tick(&runner, &b, env(&upstream)).await, 1);
    let (state, _, rows) = status(&b, "fixture");
    assert_eq!((state.as_str(), rows), ("ok", json!(3)));
    let row = read(&b, "fixture-items", "m1").unwrap();
    assert_eq!(row.fields["subject"], "Engine notes");
    let history = |id| {
        b.resolve("fixture-items")
            .unwrap()
            .history(id, 10)
            .unwrap()
            .len()
    };
    let before = [history("m1"), history("m2"), history("m3")];

    // Not due yet: nothing starts.
    tokio::time::advance(Duration::from_secs(60)).await;
    assert_eq!(tick(&runner, &b, env(&upstream)).await, 0);
    // Due again, and the source has not changed.
    tokio::time::advance(Duration::from_secs(5 * 60)).await;
    assert_eq!(tick(&runner, &b, env(&upstream)).await, 1);
    let (state, _, rows) = status(&b, "fixture");
    assert_eq!((state.as_str(), rows), ("ok", json!(0)));
    assert_eq!([history("m1"), history("m2"), history("m3")], before);
    assert_eq!(upstream.calls.load(SeqCst), 2);
    // The rows carry the app as their writer.
    let raw = std::fs::read_to_string(b.private_root.join("records/fixture-items/m1.md")).unwrap();
    assert!(raw.contains("app:fixture"), "{raw}");
}

#[tokio::test(start_paused = true)]
async fn each_failure_has_its_state_and_no_secret_reaches_the_status() {
    let cases = [
        (
            CallError::NeedsLogin {
                server: SECRET.into(),
            },
            "needs-login",
        ),
        (
            CallError::NeedsApproval {
                server: SECRET.into(),
            },
            "needs-approval",
        ),
        (
            CallError::ToolRefused {
                reason: SECRET.into(),
            },
            "needs-setup",
        ),
        (CallError::Upstream(SECRET.into()), "error"),
        (CallError::Timeout, "error"),
    ];
    for (error, expected) in cases {
        let tmp = tempdir().unwrap();
        let b = binding(&tmp);
        install(&b, "fixture", APP);
        settings(&b, "fixture", json!(true));
        let upstream = Arc::new(FakeUpstream::default());
        *upstream.fail.lock().unwrap() = Some(error.clone());
        tick(&Runner::default(), &b, env(&upstream)).await;
        let (state, message, _) = status(&b, "fixture");
        assert_eq!(state, expected, "{error:?}");
        assert!(message.contains("fixture-server"), "{message}");
        let raw =
            std::fs::read_to_string(b.private_root.join("records/fixture-sync/status.md")).unwrap();
        for part in ["fixture-secret-token", "Bearer", "https://", "key=fixture"] {
            assert!(!raw.contains(part), "{part} leaked for {error:?}: {raw}");
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_package_the_engine_cannot_run_needs_setup() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b, "fixture", APP);
    settings(&b, "fixture", json!(true));
    let upstream = Arc::new(FakeUpstream::default());
    let env: Arc<dyn Env> = Arc::new(FakeEnv {
        upstream: upstream.clone(),
        connector: None,
    });
    tick(&Runner::default(), &b, env).await;
    let (state, message, _) = status(&b, "fixture");
    assert_eq!(state, "needs-setup");
    assert!(message.contains("connector"), "{message}");
    assert_eq!(upstream.calls.load(SeqCst), 0);
}

#[test]
fn the_wait_doubles_from_the_interval_to_thirty_minutes() {
    let five = Duration::from_secs(300);
    let waits: Vec<u64> = (0..6).map(|n| wait_after(five, n).as_secs() / 60).collect();
    assert_eq!(waits, [5, 10, 20, 30, 30, 30]);
    assert_eq!(wait_after(five, 1000), MAX_BACKOFF);
}

#[tokio::test(start_paused = true)]
async fn failures_back_off_and_the_first_success_resets_the_wait() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b, "fixture", APP);
    settings(&b, "fixture", json!(true));
    let upstream = Arc::new(FakeUpstream::default());
    *upstream.fail.lock().unwrap() = Some(CallError::Timeout);
    let runner = Runner::default();
    let minutes = |n: u64| Duration::from_secs(n * 60);

    assert_eq!(tick(&runner, &b, env(&upstream)).await, 1); // fails: next in 10 m
    tokio::time::advance(minutes(9)).await;
    assert_eq!(tick(&runner, &b, env(&upstream)).await, 0);
    tokio::time::advance(minutes(1)).await;
    assert_eq!(tick(&runner, &b, env(&upstream)).await, 1); // fails again: next in 20 m
    tokio::time::advance(minutes(19)).await;
    assert_eq!(tick(&runner, &b, env(&upstream)).await, 0);
    tokio::time::advance(minutes(1)).await;
    *upstream.fail.lock().unwrap() = None;
    assert_eq!(tick(&runner, &b, env(&upstream)).await, 1); // succeeds: next in 5 m
    assert_eq!(status(&b, "fixture").0, "ok");
    tokio::time::advance(minutes(5)).await;
    assert_eq!(tick(&runner, &b, env(&upstream)).await, 1);
}

#[tokio::test(start_paused = true)]
async fn a_run_in_flight_is_not_started_again_and_other_apps_still_run() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b, "fixture", APP);
    install(&b, "other", &APP.replace("fixture", "other"));
    settings(&b, "fixture", json!(true));
    let runner = Runner::default();

    // Hold the first app's call.
    let held = Arc::new(FakeUpstream::default());
    let release = Arc::new(tokio::sync::Notify::new());
    *held.hold.lock().unwrap() = Some(release.clone());
    let first = runner.tick(targets(&b), env(&held));
    assert_eq!(first.len(), 1);
    tokio::task::yield_now().await;
    assert_eq!(held.calls.load(SeqCst), 1);

    // Past its interval, and the other app switched on: only the other app starts.
    tokio::time::advance(Duration::from_secs(6 * 60)).await;
    settings(&b, "other", json!(true));
    let free = Arc::new(FakeUpstream::default());
    let second = runner.tick(targets(&b), env(&free));
    assert_eq!(second.len(), 1);
    for handle in second {
        handle.await.unwrap();
    }
    assert_eq!(status(&b, "other").0, "ok");
    assert_eq!(held.calls.load(SeqCst), 1);

    release.notify_one();
    for handle in first {
        handle.await.unwrap();
    }
    assert_eq!(status(&b, "fixture").0, "ok");
}

#[test]
fn app_list_and_app_validate_report_each_package() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b, "fixture", APP);
    install(
        &b,
        "broken",
        "app: broken\nserver: s\nread_tools: []\nhow_to: x\n",
    );
    settings(&b, "fixture", json!(true));

    let listed = list(&b);
    let apps = listed["apps"].as_array().unwrap();
    let fixture = apps.iter().find(|a| a["app"] == "fixture").unwrap();
    assert_eq!(fixture["valid"], true);
    assert_eq!(fixture["enabled"], true);
    assert_eq!(fixture["scope"], "private");
    let broken = apps.iter().find(|a| a["app"] == "broken").unwrap();
    assert_eq!(broken["valid"], false);
    assert_eq!(broken["findings"], 1);

    let report = validate(&b, "broken").unwrap();
    assert_eq!(report["valid"], false);
    assert_eq!(report["findings"][0]["path"], "read_tools");
    assert_eq!(validate(&b, "fixture").unwrap()["findings"], json!([]));
    assert!(validate(&b, "missing").is_err());
}

#[test]
fn a_hand_written_settings_row_may_say_yes() {
    use std::collections::BTreeMap;
    let row = |v: Value| BTreeMap::from([("enabled".to_string(), v)]);
    assert!(super::runner::is_on(&row(json!(true))));
    assert!(super::runner::is_on(&row(json!("yes"))));
    assert!(!super::runner::is_on(&row(json!("no"))));
    assert!(!super::runner::is_on(&row(json!(false))));
    assert!(!super::runner::is_on(&BTreeMap::new()));
}
