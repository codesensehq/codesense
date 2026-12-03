// SPDX-License-Identifier: MIT
use super::*;
use crate::session_usage::{
    event::Tokens,
    record::SessionRecord,
    tests::{event, store},
};
use codesense_pty_core::agent_cli::AgentCli;
use serde_json::json;

const AT: i64 = 1_790_000_000_000;

/// One launched session of `cli` under `handle`: a record and one priced call of 100 input tokens.
fn launched(dir: &Path, cli: AgentCli, handle: &str, model: &str, run: Option<&str>) {
    let mut store = UsageStore::open(&dir.join("usage.sqlite")).unwrap();
    let mut record = SessionRecord::new(format!("tab-{handle}"));
    record.handle = Some(handle.into());
    record.cli = Some(cli.to_string());
    record.model = Some(model.into());
    record.run_id = run.map(str::to_owned);
    record.worktree = Some(format!("/work/{handle}"));
    record.work_item = Some("wi_00000000000000a1".into());
    store.write_session_record(&record).unwrap();
    let mut call = event(
        &format!("e-{handle}"),
        &format!("tab-{handle}"),
        model,
        AT,
        Tokens {
            input: 100,
            output: 20,
            ..Default::default()
        },
    );
    call.cli = cli;
    store.ingest(&[call]).unwrap();
}

fn half(dir: &Path, handle: &str) -> UsageHalf {
    usage_half(dir, handle, HashMap::new(), &ThreadPeers::default(), &CallerScope::Human).unwrap()
}

/// What `session_usage` answers for the same session.
fn usage_row(dir: &Path, session: &str) -> crate::session_usage::SessionUsage {
    let store = UsageStore::open(&dir.join("usage.sqlite")).unwrap();
    let filter = Filter {
        session_id: Some(session.into()),
        ..Default::default()
    };
    let mut report = store.report(&filter).unwrap();
    report.sessions.remove(0)
}

#[test]
fn claude_codex_and_opencode_records_equal_session_usage() {
    for (cli, model) in [
        (AgentCli::Claude, "claude-sonnet-5-5"),
        (AgentCli::Codex, "gpt-6-sol"),
        (AgentCli::OpenCode, "deepseek-v4-1-flash"),
    ] {
        let (dir, _store) = store();
        let handle = format!("agent-{cli}");
        launched(dir.path(), cli, &handle, model, None);
        let half = half(dir.path(), &handle);
        let record = assemble(&handle, &half, None, None);
        let row = usage_row(dir.path(), &half.session_id);
        assert_eq!(record["handle"], handle);
        assert_eq!(record["sessionId"], half.session_id);
        assert_eq!(record["cli"], cli.to_string());
        assert_eq!(record["model"], model);
        assert_eq!(record["models"], json!([model]));
        assert_eq!(record["tokens"], json!(row.tokens));
        assert_eq!(record["costUsd"], json!(row.cost_usd));
        assert_eq!(record["firstAtMs"], row.first_at_ms);
        assert_eq!(record["lastAtMs"], row.last_at_ms);
        assert_eq!(record["worktree"], format!("/work/{handle}"));
        assert_eq!(record["workItem"], "wi_00000000000000a1");
        // No story: no story link and an honest reason, not an empty panel.
        assert_eq!(record["story"], Value::Null);
        assert_eq!(record["files"], json!([]));
        assert!(record["unavailable"]["story"].is_string());
        assert!(record["unavailable"]["files"].is_string());
    }
}

#[test]
fn a_headless_run_has_a_record_with_its_run_and_no_chat_fields() {
    let (dir, _store) = store();
    launched(
        dir.path(),
        AgentCli::Claude,
        "routine:nightly@acme",
        "claude-sonnet-5-5",
        Some("run-7"),
    );
    let half = half(dir.path(), "routine:nightly@acme");
    let record = assemble("routine:nightly@acme", &half, None, None);
    assert_eq!(record["runId"], "run-7");
    assert_eq!(record["tokens"]["input"], 100);
    assert_eq!(record["story"], Value::Null);
}

#[test]
fn files_are_the_story_commits_made_by_the_session() {
    let (dir, _store) = store();
    launched(dir.path(), AgentCli::Claude, "dev", "claude-sonnet-5-5", None);
    let half = half(dir.path(), "dev");
    let mine = vec![half.session_id.clone()];
    let commits: Vec<CommitFacts> = vec![
        ("c1".into(), vec!["a.rs".into(), "b.rs".into()], mine.clone()),
        ("c2".into(), vec!["a.rs".into()], mine),
        ("c3".into(), vec!["other.rs".into()], vec!["someone-else".into()]),
    ];
    let record = assemble("dev", &half, Some(&commits), None);
    assert_eq!(
        record["files"],
        json!([
            {"path": "a.rs", "commits": ["c1", "c2"]},
            {"path": "b.rs", "commits": ["c1"]},
        ])
    );
    assert!(record["unavailable"].get("files").is_none());
}

#[test]
fn an_unpriced_model_gives_no_cost_and_says_why() {
    let (dir, _store) = store();
    launched(dir.path(), AgentCli::Codex, "dev", "no-price", None);
    let half = half(dir.path(), "dev");
    let record = assemble("dev", &half, None, None);
    assert_eq!(record["costUsd"], Value::Null);
    assert!(record["unavailable"]["cost"].is_string());
    assert_eq!(record["unpricedModels"], json!(["no-price"]));
}

#[test]
fn some_unpriced_models_give_the_priced_sum_and_name_the_rest() {
    let (priced_only, _store) = store();
    launched(priced_only.path(), AgentCli::Claude, "dev", "claude-sonnet-5-5", None);
    let expected = assemble("dev", &half(priced_only.path(), "dev"), None, None);
    assert!(expected["costUsd"].as_f64().unwrap() > 0.0);

    let (dir, _store) = store();
    launched(dir.path(), AgentCli::Claude, "dev", "claude-sonnet-5-5", None);
    let mut other = event(
        "e-unpriced",
        "tab-dev",
        "no-price",
        AT,
        Tokens {
            input: 50,
            ..Default::default()
        },
    );
    other.cli = AgentCli::Claude;
    UsageStore::open(&dir.path().join("usage.sqlite"))
        .unwrap()
        .ingest(&[other])
        .unwrap();
    let record = assemble("dev", &half(dir.path(), "dev"), None, None);
    // The row `session_usage` leaves null stays null there; the record gives what is priced.
    assert!(usage_row(dir.path(), "tab-dev").cost_usd.is_none());
    assert_eq!(record["costUsd"], expected["costUsd"]);
    assert_eq!(record["unpricedModels"], json!(["no-price"]));
    assert!(record["unavailable"]["cost"].as_str().unwrap().contains("priced part"));
}

#[test]
fn an_unknown_or_empty_handle_is_refused() {
    let (dir, _store) = store();
    let scope = CallerScope::Human;
    let unknown = usage_half(dir.path(), "nobody", HashMap::new(), &ThreadPeers::default(), &scope);
    assert!(unknown.err().unwrap().contains("unknown session"));
    let empty = usage_half(dir.path(), "  ", HashMap::new(), &ThreadPeers::default(), &scope);
    assert!(empty.err().unwrap().contains("handle must not be empty"));
}

#[tokio::test]
async fn a_record_read_moves_its_counter_even_when_the_handle_is_refused() {
    let (dir, _store) = store();
    let before = crate::shared::invoke_stats::metric_total("session_record.read");
    let params = Params { handle: "nobody".into() };
    let refused = read(
        dir.path(),
        &params,
        HashMap::new(),
        &ThreadPeers::default(),
        &CallerScope::Human,
    )
    .await;
    assert!(refused.err().unwrap().contains("unknown session"));
    assert!(crate::shared::invoke_stats::metric_total("session_record.read") > before);
}

/// A session of the saved agent `agent` on `story`, recorded at `at` with one priced call of
/// `input` tokens.
fn chain_session(dir: &Path, handle: &str, agent: &str, story: &str, at: i64, input: u64) {
    chain_session_of(dir, handle, agent, story, at, input, "claude-sonnet-5-5");
}

/// [`chain_session`] on `model`, which may have no rate.
fn chain_session_of(
    dir: &Path,
    handle: &str,
    agent: &str,
    story: &str,
    at: i64,
    input: u64,
    model: &str,
) {
    let mut store = UsageStore::open(&dir.join("usage.sqlite")).unwrap();
    let mut record = SessionRecord::new(format!("tab-{handle}"));
    record.handle = Some(handle.into());
    record.agent = Some(agent.into());
    record.story_id = Some(story.into());
    record.cli = Some(AgentCli::Claude.to_string());
    record.model = Some(model.into());
    record.recorded_at_ms = at;
    store.write_session_record(&record).unwrap();
    let call = event(
        &format!("e-{handle}"),
        &format!("tab-{handle}"),
        model,
        at,
        Tokens {
            input,
            output: 10,
            ..Default::default()
        },
    );
    store.ingest(&[call]).unwrap();
}

#[test]
fn a_handoff_chain_sums_its_sessions_and_leaves_other_agents_and_stories_out() {
    let (dir, _store) = store();
    chain_session(dir.path(), "dev-1", "dev@3", "STORY-A", AT, 100);
    chain_session(dir.path(), "dev-2", "dev@3", "STORY-A", AT + 1_000, 200);
    // A later revision of the same saved agent is still the same agent.
    chain_session(dir.path(), "dev-3", "dev@4", "STORY-A", AT + 2_000, 400);
    // Another agent on the same story, and the same agent on another story.
    chain_session(dir.path(), "qa-1", "qa@1", "STORY-A", AT + 500, 1_000);
    chain_session(dir.path(), "dev-other", "dev@3", "STORY-B", AT + 700, 2_000);
    // A session after the one asked about is not its predecessor.
    chain_session(dir.path(), "dev-4", "dev@4", "STORY-A", AT + 3_000, 4_000);

    let half = half(dir.path(), "dev-3");
    let record = assemble("dev-3", &half, None, None);
    assert_eq!(
        record["chain"],
        json!(["tab-dev-1", "tab-dev-2", "tab-dev-3"])
    );
    assert_eq!(record["sessionId"], "tab-dev-3");
    assert_eq!(record["tokens"]["input"], 700);
    assert_eq!(record["tokens"]["output"], 30);
    let sum: f64 = ["dev-1", "dev-2", "dev-3"]
        .iter()
        .map(|h| json!(usage_row(dir.path(), &format!("tab-{h}")).cost_usd).as_f64().unwrap())
        .sum();
    assert!((record["costUsd"].as_f64().unwrap() - sum).abs() < 1e-9);
    assert_eq!(record["firstAtMs"], AT);
    assert_eq!(record["lastAtMs"], AT + 2_000);
}

#[test]
fn a_story_chain_sums_its_ended_predecessors_and_never_a_concurrent_seat() {
    let (dir, _store) = store();
    chain_session(dir.path(), "dev-1", "dev@3", "STORY-A", AT, 100);
    chain_session(dir.path(), "dev-2", "dev@3", "STORY-A", AT + 1_000, 200);
    chain_session(dir.path(), "dev-3", "dev@4", "STORY-A", AT + 2_000, 400);
    // dev-2 runs beside dev-3 (a live seat, by its tab session); dev-1 has ended.
    let peers = ThreadPeers {
        counted: vec!["dev-1".to_owned()],
        seats: vec!["tab-dev-2".to_owned()],
    };
    let seat = usage_half(dir.path(), "dev-3", HashMap::new(), &peers, &CallerScope::Human).unwrap();
    let record = assemble("dev-3", &seat, None, None);
    assert_eq!(record["chain"], json!(["tab-dev-1", "tab-dev-3"]));
    assert_eq!(record["tokens"]["input"], 500);
    // Once dev-2 has ended, the chain sums it too.
    let ended = ThreadPeers {
        counted: vec!["dev-1".to_owned(), "dev-2".to_owned()],
        seats: vec![],
    };
    let after = usage_half(dir.path(), "dev-3", HashMap::new(), &ended, &CallerScope::Human).unwrap();
    let record = assemble("dev-3", &after, None, None);
    assert_eq!(record["chain"], json!(["tab-dev-1", "tab-dev-2", "tab-dev-3"]));
    assert_eq!(record["tokens"]["input"], 700);
}

#[test]
fn a_seat_relaunched_under_an_ended_predecessors_handle_leaves_that_predecessor_in() {
    let (dir, _store) = store();
    // dev-seat ended as tab-old; a new session took the same handle (tab-new) and runs beside
    // dev-3. The live seat is told apart by its tab session, not its handle.
    let mut store = UsageStore::open(&dir.path().join("usage.sqlite")).unwrap();
    for (session, at, input) in [("tab-old", AT, 100), ("tab-new", AT + 1_000, 200)] {
        let mut record = SessionRecord::new(session.to_owned());
        record.handle = Some("dev-seat".into());
        record.agent = Some("dev@3".into());
        record.story_id = Some("STORY-A".into());
        record.cli = Some(AgentCli::Claude.to_string());
        record.model = Some("claude-sonnet-5-5".into());
        record.recorded_at_ms = at;
        store.write_session_record(&record).unwrap();
        let call = event(
            &format!("e-{session}"),
            session,
            "claude-sonnet-5-5",
            at,
            Tokens {
                input,
                output: 10,
                ..Default::default()
            },
        );
        store.ingest(&[call]).unwrap();
    }
    drop(store);
    chain_session(dir.path(), "dev-3", "dev@4", "STORY-A", AT + 2_000, 400);
    let peers = ThreadPeers {
        counted: vec![],
        seats: vec!["tab-new".to_owned()],
    };
    let seat = usage_half(dir.path(), "dev-3", HashMap::new(), &peers, &CallerScope::Human).unwrap();
    let record = assemble("dev-3", &seat, None, None);
    assert_eq!(record["chain"], json!(["tab-old", "tab-dev-3"]));
    assert_eq!(record["tokens"]["input"], 500);
}

#[test]
fn a_chain_reads_the_files_of_every_session_in_it() {
    let (dir, _store) = store();
    chain_session(dir.path(), "dev-1", "dev", "STORY-A", AT, 100);
    chain_session(dir.path(), "dev-2", "dev", "STORY-A", AT + 1_000, 100);
    chain_session(dir.path(), "qa-1", "qa", "STORY-A", AT + 500, 100);
    let half = half(dir.path(), "dev-2");
    let commits: Vec<CommitFacts> = vec![
        ("c1".into(), vec!["a.rs".into()], vec!["tab-dev-1".into()]),
        ("c2".into(), vec!["a.rs".into(), "b.rs".into()], vec!["tab-dev-2".into()]),
        ("c3".into(), vec!["q.rs".into()], vec!["tab-qa-1".into()]),
    ];
    let record = assemble("dev-2", &half, Some(&commits), None);
    assert_eq!(
        record["files"],
        json!([
            {"path": "a.rs", "commits": ["c1", "c2"]},
            {"path": "b.rs", "commits": ["c2"]},
        ])
    );
}

/// A session of the saved agent `agent` with no story, recorded at `at` with one priced call.
fn no_story_session(dir: &Path, handle: &str, agent: &str, at: i64, input: u64) {
    let mut store = UsageStore::open(&dir.join("usage.sqlite")).unwrap();
    let mut record = SessionRecord::new(format!("tab-{handle}"));
    record.handle = Some(handle.into());
    record.agent = Some(agent.into());
    record.cli = Some(AgentCli::Claude.to_string());
    record.model = Some("claude-sonnet-5-5".into());
    record.recorded_at_ms = at;
    store.write_session_record(&record).unwrap();
    let call = event(
        &format!("e-{handle}"),
        &format!("tab-{handle}"),
        "claude-sonnet-5-5",
        at,
        Tokens {
            input,
            output: 10,
            ..Default::default()
        },
    );
    store.ingest(&[call]).unwrap();
}

#[test]
fn a_no_story_session_sums_the_listed_no_story_sessions_of_its_saved_agent() {
    let (dir, _store) = store();
    // The no-story thread is the saved agent's listed sessions (the thread read's rule): dev-a
    // and dev-c are listed beside dev-b; dev-old is not listed any more.
    no_story_session(dir.path(), "dev-old", "dev@2", AT - 5_000, 4_000);
    no_story_session(dir.path(), "dev-a", "dev@3", AT, 100);
    no_story_session(dir.path(), "dev-b", "dev@3", AT + 1_000, 200);
    no_story_session(dir.path(), "dev-c", "dev@4", AT + 2_000, 400);
    // Another saved agent with no story, and this one on a story, are other threads.
    no_story_session(dir.path(), "qa-1", "qa@1", AT + 500, 1_000);
    chain_session(dir.path(), "dev-story", "dev@3", "STORY-A", AT + 700, 2_000);
    let peers = ThreadPeers {
        counted: vec![
            "dev-c".to_owned(),
            "dev-a".to_owned(),
            "qa-1".to_owned(),
            "dev-story".to_owned(),
        ],
        seats: vec![],
    };
    let listed = usage_half(
        dir.path(),
        "dev-b",
        HashMap::new(),
        &peers,
        &CallerScope::Human,
    )
    .unwrap();
    let record = assemble("dev-b", &listed, None, None);
    // The listed ones of its thread, oldest first, then the session asked about.
    assert_eq!(record["chain"], json!(["tab-dev-a", "tab-dev-c", "tab-dev-b"]));
    assert_eq!(record["tokens"]["input"], 700);
    // With none listed beside it, it is its own chain.
    let alone = half(dir.path(), "dev-b");
    assert_eq!(assemble("dev-b", &alone, None, None)["chain"], json!(["tab-dev-b"]));
}

#[test]
fn a_blank_story_is_no_story_so_its_thread_is_the_listed_one() {
    let (dir, _store) = store();
    // A record stored with a blank story (a launch's meta.story of "") is a no-story session: it
    // takes no chain of every blank-story session, only the listed ones.
    chain_session(dir.path(), "dev-x", "dev@3", " ", AT, 100);
    chain_session(dir.path(), "dev-y", "dev@3", "", AT + 1_000, 200);
    chain_session(dir.path(), "dev-z", "dev@3", "", AT + 2_000, 400);
    let alone = half(dir.path(), "dev-z");
    assert_eq!(
        assemble("dev-z", &alone, None, None)["chain"],
        json!(["tab-dev-z"])
    );
    let listed = usage_half(
        dir.path(),
        "dev-z",
        HashMap::new(),
        &ThreadPeers {
            counted: vec!["dev-y".to_owned()],
            seats: vec![],
        },
        &CallerScope::Human,
    )
    .unwrap();
    assert_eq!(
        assemble("dev-z", &listed, None, None)["chain"],
        json!(["tab-dev-y", "tab-dev-z"])
    );
}

#[test]
fn a_session_with_no_story_or_agent_is_its_own_chain() {
    let (dir, _store) = store();
    launched(dir.path(), AgentCli::Claude, "solo", "claude-sonnet-5-5", None);
    let half = half(dir.path(), "solo");
    let record = assemble("solo", &half, None, None);
    assert_eq!(record["chain"], json!(["tab-solo"]));
}

fn page(shas: &[&str], next: Option<&str>) -> CommitPage {
    CommitPage {
        commits: shas
            .iter()
            .map(|sha| (sha.to_string(), vec![format!("{sha}.rs")], vec!["s".to_owned()]))
            .collect(),
        unavailable: None,
        next: next.map(str::to_owned),
    }
}

#[tokio::test]
async fn commits_are_read_page_by_page_until_the_last() {
    let seen = std::sync::Mutex::new(Vec::new());
    let (commits, reason) = collect_commits(|cursor| {
        seen.lock().unwrap().push(cursor.clone());
        let page = match cursor.as_deref() {
            None => page(&["c1", "c2"], Some("p2")),
            Some("p2") => page(&["c3"], Some("p3")),
            _ => page(&["c4"], None),
        };
        async move { Ok(page) }
    })
    .await
    .unwrap();
    let shas: Vec<_> = commits.iter().map(|c| c.0.as_str()).collect();
    assert_eq!(shas, ["c1", "c2", "c3", "c4"]);
    assert_eq!(reason, None);
    assert_eq!(
        *seen.lock().unwrap(),
        [None, Some("p2".to_owned()), Some("p3".to_owned())]
    );
}

#[tokio::test]
async fn a_story_with_more_pages_than_the_cap_stops_at_it_and_says_so() {
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let (commits, reason) = collect_commits(|_| {
        calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        async { Ok(page(&["c"], Some("more"))) }
    })
    .await
    .unwrap();
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), COMMIT_PAGES);
    assert_eq!(commits.len(), COMMIT_PAGES);
    assert_eq!(reason.as_deref(), Some("more commits than one record reads"));
}

#[tokio::test]
async fn unreadable_commits_keep_what_was_read_and_mark_files_unavailable() {
    let (dir, _store) = store();
    launched(dir.path(), AgentCli::Claude, "dev", "claude-sonnet-5-5", None);
    let half = half(dir.path(), "dev");
    let mine = half.session_id.clone();
    let (commits, reason) = collect_commits(|cursor| {
        let page = match cursor {
            None => CommitPage {
                commits: vec![("c1".into(), vec!["a.rs".into()], vec![mine.clone()])],
                unavailable: None,
                next: Some("p2".into()),
            },
            Some(_) => CommitPage {
                commits: Vec::new(),
                unavailable: Some("the story's repository is not on this machine".into()),
                next: None,
            },
        };
        async move { Ok(page) }
    })
    .await
    .unwrap();
    assert_eq!(commits.len(), 1);
    let record = assemble("dev", &half, Some(&commits), reason.as_deref());
    assert_eq!(record["files"], json!([{"path": "a.rs", "commits": ["c1"]}]));
    assert_eq!(
        record["unavailable"]["files"],
        "the story's repository is not on this machine"
    );
}

#[test]
fn an_unpriced_earlier_session_leaves_the_priced_sum_of_the_rest_and_names_its_model() {
    let (dir, _store) = store();
    chain_session_of(dir.path(), "dev-1", "dev", "STORY-A", AT, 100, "no-price");
    chain_session(dir.path(), "dev-2", "dev", "STORY-A", AT + 1_000, 200);
    chain_session(dir.path(), "dev-3", "dev", "STORY-A", AT + 2_000, 400);
    let half = half(dir.path(), "dev-3");
    let record = assemble("dev-3", &half, None, None);
    let priced: f64 = ["dev-2", "dev-3"]
        .iter()
        .map(|h| json!(usage_row(dir.path(), &format!("tab-{h}")).cost_usd).as_f64().unwrap())
        .sum();
    assert!((record["costUsd"].as_f64().unwrap() - priced).abs() < 1e-9);
    assert_eq!(record["unpricedModels"], json!(["no-price"]));
    assert!(record["unavailable"]["cost"].as_str().unwrap().contains("priced part"));
    // The tokens still count every session in the chain.
    assert_eq!(record["tokens"]["input"], 700);
}

#[test]
fn a_chain_with_nothing_priced_has_no_cost() {
    let (dir, _store) = store();
    chain_session_of(dir.path(), "dev-1", "dev", "STORY-A", AT, 100, "no-price");
    chain_session_of(dir.path(), "dev-2", "dev", "STORY-A", AT + 1_000, 200, "no-price");
    let half = half(dir.path(), "dev-2");
    let record = assemble("dev-2", &half, None, None);
    assert_eq!(record["costUsd"], Value::Null);
    assert_eq!(record["unpricedModels"], json!(["no-price"]));
    let why = record["unavailable"]["cost"].as_str().unwrap();
    assert!(!why.contains("priced part"), "{why}");
}

#[test]
fn a_thread_lists_every_recorded_session_of_its_agent_and_story_ended_ones_included() {
    let (dir, store) = store();
    chain_session(dir.path(), "dev-1", "dev@3", "STORY-A", AT, 100);
    chain_session(dir.path(), "dev-2", "dev@4", "STORY-A", AT + 1_000, 100);
    chain_session(dir.path(), "qa-1", "qa@1", "STORY-A", AT + 500, 100);
    chain_session(dir.path(), "dev-other", "dev@3", "STORY-B", AT + 700, 100);
    // A key that only shares a prefix with the agent is another agent.
    chain_session(dir.path(), "devops-1", "devops@1", "STORY-A", AT + 800, 100);
    let found = thread_sessions(&store, "dev@9", "STORY-A").unwrap();
    assert_eq!(
        found,
        vec![
            ThreadSession {
                session_id: "tab-dev-1".into(),
                handle: Some("dev-1".into())
            },
            ThreadSession {
                session_id: "tab-dev-2".into(),
                handle: Some("dev-2".into())
            },
        ]
    );
    // A thread with no story reads no record: nothing bounds an agent's no-story sessions.
    let store_w = UsageStore::open(&dir.path().join("usage.sqlite")).unwrap();
    let mut none = SessionRecord::new("tab-loose");
    none.handle = Some("loose".into());
    none.agent = Some("dev@3".into());
    store_w.write_session_record(&none).unwrap();
    assert_eq!(thread_sessions(&store, "dev", "").unwrap(), vec![]);
    assert_eq!(thread_sessions(&store, "", "STORY-A").unwrap(), vec![]);
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(thread_sessions_in(empty.path(), "dev", "STORY-A").unwrap(), vec![]);
}

/// A seat charged to another story reads as that story's (its latest segment's), with its
/// charges listed; both story reads of the record agree.
#[test]
fn a_charged_seat_reads_as_its_latest_segments_story_with_its_charges() {
    let (dir, _store) = store();
    launched(dir.path(), AgentCli::Claude, "seat", "claude-sonnet-5-5", None);
    let store = UsageStore::open(&dir.path().join("usage.sqlite")).unwrap();
    let charge = crate::session_usage::charge::Charge {
        story_id: "DEMO-2".into(),
        from_ms: AT + 1,
        org: None,
        team: None,
        charged_by: Some("lead".into()),
        charged_by_session: "tab-lead".into(),
        charged_at_ms: AT + 1,
    };
    store.charge_story("tab-seat", &charge).unwrap();
    let half = half(dir.path(), "seat");
    assert_eq!(half.story.as_ref().map(|s| s.id.as_str()), Some("DEMO-2"));
    let record = assemble("seat", &half, None, None);
    assert_eq!(record["story"]["id"], "DEMO-2");
    assert_eq!(record["story"]["basis"], "charged");
    assert_eq!(record["charges"], json!([{"story": "DEMO-2", "fromMs": AT + 1, "chargedBy": "lead"}]));
}

/// The record read itself reads a charged seat's story as its latest segment's.
#[tokio::test]
async fn a_charged_seats_record_read_names_its_latest_segments_story() {
    let (dir, _store) = store();
    launched(dir.path(), AgentCli::Claude, "seat", "claude-sonnet-5-5", None);
    let charge = crate::session_usage::charge::Charge {
        story_id: "DEMO-2".into(),
        from_ms: AT + 1,
        org: None,
        team: None,
        charged_by: Some("lead".into()),
        charged_by_session: "tab-lead".into(),
        charged_at_ms: AT + 1,
    };
    UsageStore::open(&dir.path().join("usage.sqlite")).unwrap().charge_story("tab-seat", &charge).unwrap();
    let params = Params { handle: "seat".into() };
    let record = read(dir.path(), &params, HashMap::new(), &ThreadPeers::default(), &CallerScope::Human)
        .await
        .unwrap();
    assert_eq!(record["story"]["id"], "DEMO-2");
    assert_eq!(record["charges"][0]["story"], "DEMO-2");
}

/// A recorded session of saved agent `agent` under `handle` (tab `tab-<handle>`), launched by
/// tab `by`, on `story`, recorded at `at` and ended at `end`.
fn role_session(
    store: &UsageStore,
    handle: &str,
    agent: &str,
    by: Option<&str>,
    story: Option<&str>,
    at: i64,
    end: Option<i64>,
) {
    let mut record = SessionRecord::new(format!("tab-{handle}"));
    record.handle = Some(handle.into());
    record.agent = Some(agent.into());
    record.launched_by_session = by.map(|h| format!("tab-{h}"));
    record.story_id = story.map(str::to_owned);
    record.recorded_at_ms = at;
    store.write_session_record(&record).unwrap();
    if let Some(end) = end {
        store
            .conn
            .execute(
                "INSERT INTO session_end (session_id, ended_at_ms) VALUES (?1, ?2)",
                rusqlite::params![format!("tab-{handle}"), end],
            )
            .unwrap();
    }
}

fn role_ids(store: &UsageStore, asked: &str) -> Vec<String> {
    role_sessions(store, asked)
        .unwrap()
        .into_iter()
        .map(|s| s.session_id)
        .collect()
}

#[test]
fn a_role_follows_its_handoffs_back_and_forward_from_any_session() {
    let (_dir, store) = store();
    // Lead 1 (story A) hands off to lead 2 (story B), which hands off to lead 3, still running.
    let (end1, end2) = (AT + 300_000, AT + 400_000);
    role_session(&store, "lead-1", "lead@1", None, Some("A"), AT, Some(end1));
    role_session(
        &store,
        "lead-2",
        "lead@2",
        Some("lead-1"),
        Some("B"),
        end1 - 10_000,
        Some(end2),
    );
    role_session(&store, "lead-3", "lead@2", Some("lead-2"), None, end2, None);
    // A dev of another saved agent the lead launched is not the role.
    role_session(
        &store,
        "dev-1",
        "dev@1",
        Some("lead-2"),
        Some("B"),
        end2 - 50_000,
        None,
    );
    // A second lead launched while lead 1 ran on for minutes is a sibling, not a successor.
    role_session(
        &store,
        "lead-x",
        "lead@1",
        Some("lead-1"),
        None,
        AT + 1_000,
        None,
    );
    let want = ["tab-lead-1", "tab-lead-2", "tab-lead-3"];
    for asked in ["tab-lead-1", "lead-2", "tab-lead-3"] {
        assert_eq!(role_ids(&store, asked), want, "asked {asked}");
    }
    let role = role_sessions(&store, "lead-3").unwrap();
    assert_eq!(role[0].ended_at_ms, Some(end1));
    assert_eq!(role[2].ended_at_ms, None);
    assert_eq!(role[1].handle.as_deref(), Some("lead-2"));
    assert_eq!(role[1].started_at_ms, end1 - 10_000);
    assert_eq!(role_ids(&store, "lead-x"), ["tab-lead-x"]);
}

#[test]
fn a_role_holds_its_agent_and_story_thread_and_its_newest_ten() {
    let (_dir, store) = store();
    // Two sessions of one agent and story with no launch link are one thread.
    role_session(&store, "qa-1", "qa@1", None, Some("S"), AT, Some(AT + 10));
    role_session(&store, "qa-2", "qa@1", None, Some("S"), AT + 20, None);
    assert_eq!(role_ids(&store, "qa-2"), ["tab-qa-1", "tab-qa-2"]);
    // A chain of twelve keeps its newest ten.
    for i in 0..12 {
        let by = (i > 0).then(|| format!("fm-{}", i - 1));
        let at = AT + i * 100;
        role_session(
            &store,
            &format!("fm-{i}"),
            "foreman@1",
            by.as_deref(),
            None,
            at,
            Some(at + 100),
        );
    }
    let role = role_ids(&store, "fm-0");
    assert_eq!(role.len(), 10);
    assert_eq!(
        (role[0].as_str(), role[9].as_str()),
        ("tab-fm-2", "tab-fm-11")
    );
}

#[test]
fn a_session_with_no_saved_agent_is_its_own_role_and_none_recorded_has_none() {
    let (dir, store) = store();
    let mut record = SessionRecord::new("tab-shell");
    record.handle = Some("shell".into());
    record.recorded_at_ms = AT;
    store.write_session_record(&record).unwrap();
    assert_eq!(role_ids(&store, "shell"), ["tab-shell"]);
    assert!(role_sessions(&store, "nobody").unwrap().is_empty());
    let empty = tempfile::tempdir().unwrap();
    assert!(role_sessions_in(empty.path(), "shell").unwrap().is_empty());
    assert_eq!(role_sessions_in(dir.path(), "tab-shell").unwrap().len(), 1);
}
