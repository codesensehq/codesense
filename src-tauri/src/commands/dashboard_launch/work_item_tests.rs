// SPDX-License-Identifier: MIT
// Work items and launchers across the launch paths: each row launches through the registry
// entry method its path uses and checks the `launched_by` it records and its work item.

/// A launch's record with `launched_by` as its path passes it.
fn by(launched_by: Option<&str>) -> LaunchRecord {
    LaunchRecord {
        meta: LaunchMeta {
            launched_by: launched_by.map(str::to_string),
            ..Default::default()
        },
        ..Default::default()
    }
}

/// Launch `handle` as an agent through `begin_with_provenance`, bound to `session`.
fn launch_agent(state: &DashboardLaunchState, handle: &str, session: &str, record: LaunchRecord) {
    assert!(state.begin_with_provenance(handle, None, record).unwrap());
    state.bind(handle, session, Some("codesense")).unwrap();
}

fn launched_by(state: &DashboardLaunchState, handle: &str) -> Option<String> {
    state
        .snapshot()
        .into_iter()
        .find(|s| s.handle == handle)
        .and_then(|s| s.meta.launched_by)
}

fn wi(raw: &str) -> crate::work_item::WorkItemId {
    crate::work_item::WorkItemId::parse(raw).unwrap()
}

/// What `work_item_lead` returns for a lead with `session` (if bound), `handle` and
/// agent name `agent`.
fn lead_of(
    id: &crate::work_item::WorkItemId,
    session: Option<&str>,
    handle: &str,
    agent: &str,
) -> Option<crate::install::worktree_index::ContextWorkItem> {
    Some(crate::install::worktree_index::ContextWorkItem {
        id: id.clone(),
        lead_session: session.map(str::to_string),
        lead_handle: Some(handle.into()),
        lead_agent: Some(agent.into()),
        sprint_id: None,
    })
}

/// The registry's side of every fresh launch path: who it records as the launcher and
/// whether it mints, inherits or leaves no work item.
#[test]
fn every_launch_path_records_its_launcher_and_work_item() {
    let state = DashboardLaunchState::new(16);
    // A lead a person started, and a lead's worker.
    launch_agent(&state, "lead", "s-lead", by(None));
    let lead = state.work_item("lead").expect("a person's agent launch mints");
    launch_agent(&state, "lead#worker", "s-worker", by(Some("s-lead")));
    // A plain shell the app opened, and one an agent opened through `open_terminal_tab`.
    state.register("shell", "s-shell", Some("codesense"));
    state.register_opened_tab("lead-shell", "s-lead-shell", Some("s-lead"));
    // Tabs `open_terminal_tab` opened that then run a named agent: the lead's, a person's,
    // and a tab registered again after a restart.
    state.register_opened_tab("lead-tab", "s-lead-tab", Some("s-lead"));
    state.set_agent_revision_if_absent("lead-tab", "acme/dev/worker@1".into());
    state.register_opened_tab("your-tab", "s-your-tab", None);
    state.set_agent_revision_if_absent("your-tab", "acme/dev/worker@1".into());
    state.register("restored-tab", "s-restored-tab", Some("codesense"));
    state.set_agent_revision_if_absent("restored-tab", "acme/dev/worker@1".into());
    // An agent launched from inside that shell, which belongs to no work item.
    launch_agent(&state, "shell#agent", "s-shell-agent", by(Some("s-shell")));
    // The Foreman's launch, the durable dispatch bridge and a routine's run: no launcher.
    launch_agent(&state, "foreman-story", "s-foreman", by(None));
    launch_agent(&state, "bridged", "s-bridged", by(None));
    let command = crate::routines::command::CommandRequest {
        home: "home".into(),
        routine_key: "acme/ops/weekly".into(),
        routine_id: "weekly".into(),
        run_id: "run-1".into(),
        program: "true".into(),
        argv: Vec::new(),
        cwd: ".".into(),
        max_runtime: std::time::Duration::from_secs(60),
    };
    crate::routines::command::register(&command, &state).unwrap();

    let minted = |handle: &str| {
        let id = state.work_item(handle).unwrap_or_else(|| panic!("{handle} minted nothing"));
        assert_ne!(id, lead, "{handle} mints its own work item");
        id
    };
    struct Row<'a> {
        handle: &'a str,
        launched_by: Option<&'a str>,
    }
    for row in [
        Row { handle: "lead", launched_by: None },
        Row { handle: "lead#worker", launched_by: Some("lead") },
        Row { handle: "shell", launched_by: None },
        Row { handle: "lead-shell", launched_by: Some("lead") },
        Row { handle: "lead-tab", launched_by: Some("lead") },
        Row { handle: "your-tab", launched_by: None },
        Row { handle: "shell#agent", launched_by: Some("shell") },
        Row { handle: "foreman-story", launched_by: None },
        Row { handle: "bridged", launched_by: None },
        Row { handle: "routine:acme/ops/weekly@run-1", launched_by: Some("routine:acme/ops/weekly") },
    ] {
        assert_eq!(launched_by(&state, row.handle).as_deref(), row.launched_by, "{}", row.handle);
    }
    assert_eq!(state.work_item("lead#worker"), Some(lead.clone()), "a worker inherits");
    assert_eq!(state.work_item("shell"), None, "a plain shell never mints");
    assert_eq!(state.work_item("lead-shell"), None, "an agent's shell never mints");
    assert_eq!(state.work_item("lead-tab"), Some(lead.clone()), "an agent in a tab the lead opened inherits");
    assert_eq!(state.launcher_session("lead-tab").as_deref(), Some("s-lead"));
    assert_eq!(state.work_item("restored-tab"), None, "a tab back from a restore never mints");
    let yours = minted("your-tab");
    let outside = minted("shell#agent");
    let foreman = minted("foreman-story");
    let bridged = minted("bridged");
    let routine = minted("routine:acme/ops/weekly@run-1");
    let all = [&lead, &yours, &outside, &foreman, &bridged, &routine];
    let distinct: std::collections::HashSet<_> = all.iter().collect();
    assert_eq!(distinct.len(), all.len(), "each root launch mints its own");

    // What a context worktree records: a worker's (and its worker's) is its lead's work
    // item and lead; a root launch leads its own, and a shell has none.
    launch_agent(&state, "lead#worker#sub", "s-sub", by(Some("s-worker")));
    for (handle, expected) in [
        ("lead", lead_of(&lead, Some("s-lead"), "lead", "lead")),
        ("lead#worker", lead_of(&lead, Some("s-lead"), "lead", "lead")),
        ("lead#worker#sub", lead_of(&lead, Some("s-lead"), "lead", "lead")),
        ("shell#agent", lead_of(&outside, Some("s-shell-agent"), "shell#agent", "shell#agent")),
        ("lead-shell", None),
    ] {
        assert_eq!(state.work_item_lead(handle), expected, "{handle}");
    }
}

/// The lead a worktree records: its agent name when it has one, its handle alone until it is
/// bound, the last session still known once it has gone, and a launcher cycle still ends.
#[test]
fn a_work_items_lead_is_named_bound_or_not_gone_or_in_a_cycle() {
    let state = DashboardLaunchState::new(16);
    let named = LaunchRecord {
        meta: LaunchMeta {
            display_name: Some("Planner".into()),
            ..Default::default()
        },
        ..Default::default()
    };
    launch_agent(&state, "planner", "s-planner", named);
    launch_agent(&state, "planner#worker", "s-planner-worker", by(Some("s-planner")));
    let planned = state.work_item("planner").unwrap();
    assert_eq!(
        state.work_item_lead("planner#worker"),
        lead_of(&planned, Some("s-planner"), "planner", "Planner"),
        "the lead's agent name"
    );

    assert!(state.begin_with_provenance("unbound", None, by(None)).unwrap());
    let unbound = state.work_item("unbound").unwrap();
    assert_eq!(
        state.work_item_lead("unbound"),
        lead_of(&unbound, None, "unbound", "unbound"),
        "no session until it is bound"
    );

    launch_agent(&state, "gone", "s-gone", by(None));
    launch_agent(&state, "gone#worker", "s-gone-worker", by(Some("s-gone")));
    let gone = state.work_item("gone").unwrap();
    assert!(state.release_for_session("s-gone").is_some());
    assert_eq!(
        state.work_item_lead("gone#worker"),
        lead_of(&gone, Some("s-gone-worker"), "gone#worker", "gone#worker"),
        "a lead no longer registered leaves the last session still known"
    );

    // `a` names `b` as its launcher before `b` exists, then `b` launches from `a`.
    launch_agent(&state, "a", "s-a", by(Some("s-b")));
    launch_agent(&state, "b", "s-b", by(Some("s-a")));
    let cycle = state.work_item("a").unwrap();
    assert_eq!(state.work_item("b"), Some(cycle.clone()));
    assert_eq!(
        state.work_item_lead("a"),
        lead_of(&cycle, Some("s-b"), "b", "b")
    );
    assert_eq!(
        state.work_item_lead("b"),
        lead_of(&cycle, Some("s-a"), "a", "a")
    );
}

#[test]
fn a_tab_opener_never_overwrites_a_recorded_launcher_or_names_itself() {
    let state = DashboardLaunchState::new(4);
    launch_agent(&state, "lead", "s-lead", by(None));
    state.register("tab", "s-tab", Some("codesense"));
    state.set_launched_by_if_absent("tab", "s-tab");
    assert_eq!(launched_by(&state, "tab"), None, "a tab is not its own launcher");
    state.set_launched_by_if_absent("tab", "s-lead");
    state.set_launched_by_if_absent("tab", "someone-else");
    assert_eq!(launched_by(&state, "tab").as_deref(), Some("lead"));
    assert_eq!(state.launcher_session("tab").as_deref(), Some("s-lead"), "its launcher's tab too");
}

/// A remote shell never mints; a remote agent inherits its launcher's work item, mints
/// without one, and a record that carries one (a restore, or its own receipt) keeps it.
#[test]
fn remote_launches_follow_the_same_rule() {
    let state = DashboardLaunchState::new(8);
    launch_agent(&state, "lead", "s-lead", by(None));
    let lead = state.work_item("lead").unwrap();

    let shell = roster_remote_record("remote-shell", "rs-1", "1", false);
    state.reserve_remote_shell(shell).unwrap();
    assert_eq!(state.work_item("remote-shell"), None);

    let mut worker = roster_remote_record("remote-worker", "rs-2", "1", true);
    worker.request_id = uuid::Uuid::new_v4();
    worker.identity.launched_by = Some("lead".into());
    state.reserve_remote_shell(worker).unwrap();
    assert_eq!(state.work_item("remote-worker"), Some(lead.clone()));

    let mut root = roster_remote_record("remote-root", "rs-3", "1", true);
    root.request_id = uuid::Uuid::new_v4();
    root.identity.launched_by = None;
    state.reserve_remote_shell(root).unwrap();
    let minted = state.work_item("remote-root").expect("a root remote agent mints");
    assert_ne!(minted, lead);

    let mut restored = roster_remote_record("remote-restored", "rs-4", "1", true);
    restored.request_id = uuid::Uuid::new_v4();
    restored.identity.launched_by = Some("lead".into());
    restored.identity.work_item = Some(wi("wi_00000000000000b2"));
    state.reserve_remote_shell(restored).unwrap();
    assert_eq!(state.work_item("remote-restored"), Some(wi("wi_00000000000000b2")));

    // A restore whose tab recorded no work item keeps none, and says who restored it.
    let mut untagged = roster_remote_record("remote-untagged", "rs-5", "1", true);
    untagged.request_id = uuid::Uuid::new_v4();
    untagged.identity.launched_by = Some("lead".into());
    untagged.identity.restored_by = Some("CodeSense restore".into());
    untagged.identity.restoring = true;
    state.reserve_remote_shell(untagged).unwrap();
    assert_eq!(state.work_item("remote-untagged"), None, "a restore never mints or inherits");
    let row = state.snapshot().into_iter().find(|s| s.handle == "remote-untagged").unwrap();
    assert_eq!(row.meta.restored_by.as_deref(), Some("CodeSense restore"));
    assert_eq!(row.meta.launched_by.as_deref(), Some("lead"));
}

/// The Foreman spans work items: an agent it launches, locally, remotely or in a tab it
/// opened, mints a work item of its own, and a worker inside that item inherits it.
#[test]
fn an_agent_the_foreman_launches_mints_and_its_worker_inherits() {
    let state = DashboardLaunchState::new(16);
    launch_agent(&state, "foreman", "s-foreman", by(None));
    let foreman_revision = format!("{}@1", crate::verbs::foreman_launch::FOREMAN_KEY);
    state.set_agent_revision_if_absent("foreman", foreman_revision);
    let foreman = state.work_item("foreman").expect("a person's Foreman launch mints");
    let fresh = |handle: &str| {
        let id = state.work_item(handle).unwrap_or_else(|| panic!("{handle} minted nothing"));
        assert_ne!(id, foreman, "{handle} mints its own work item");
        id
    };

    // A local launch by the Foreman, and its lead's worker.
    launch_agent(&state, "story-lead", "s-story-lead", by(Some("s-foreman")));
    let story = fresh("story-lead");
    launch_agent(&state, "story-lead#dev", "s-dev", by(Some("s-story-lead")));
    assert_eq!(state.work_item("story-lead#dev"), Some(story.clone()), "a worker inherits");
    assert_eq!(
        state.work_item_lead("story-lead#dev"),
        lead_of(&story, Some("s-story-lead"), "story-lead", "story-lead"),
        "the Foreman's lead leads its own work item"
    );

    // A tab the Foreman opened that then runs a named agent, and one its lead opened.
    state.register_opened_tab("foreman-tab", "s-foreman-tab", Some("s-foreman"));
    state.set_agent_revision_if_absent("foreman-tab", "acme/dev/worker@1".into());
    let tab = fresh("foreman-tab");
    state.register_opened_tab("story-tab", "s-story-tab", Some("s-story-lead"));
    state.set_agent_revision_if_absent("story-tab", "acme/dev/worker@1".into());
    assert_eq!(state.work_item("story-tab"), Some(story.clone()), "its lead's tab inherits");

    // A remote agent the Foreman launches, and one its lead launches.
    let mut remote = roster_remote_record("remote-lead", "rs-1", "1", true);
    remote.identity.launched_by = Some("foreman".into());
    state.reserve_remote_shell(remote).unwrap();
    let remote = fresh("remote-lead");
    let mut worker = roster_remote_record("remote-worker", "rs-2", "1", true);
    worker.request_id = uuid::Uuid::new_v4();
    worker.identity.launched_by = Some("story-lead".into());
    state.reserve_remote_shell(worker).unwrap();
    assert_eq!(
        state.work_item("remote-worker"),
        Some(story.clone()),
        "its lead's remote worker inherits"
    );

    // A plain shell the Foreman opens still gets none.
    state.register_opened_tab("foreman-shell", "s-foreman-shell", Some("s-foreman"));
    assert_eq!(state.work_item("foreman-shell"), None);

    let all = [&foreman, &story, &tab, &remote];
    let distinct: std::collections::HashSet<_> = all.iter().collect();
    assert_eq!(distinct.len(), all.len(), "each Foreman launch mints its own");
}

#[test]
fn a_work_item_is_not_something_a_remote_launcher_says() {
    let identity = crate::commands::pty_layout::RemoteLaunchIdentity {
        work_item: Some(wi("wi_00000000000000a1")),
        ..Default::default()
    };
    assert!(identity.is_empty());
}

/// Both local restore paths keep the work item and never mint: a relaunch continuing a
/// session (read from its session record) and a tab's launch rebuilt from its tags (or,
/// without the tag, the saved registry).
#[test]
fn local_restores_keep_the_work_item_and_never_mint() {
    let dir = tempfile::tempdir().unwrap();
    let usage = dir.path().join("usage.sqlite");
    let store = crate::session_usage::UsageStore::open(&usage).unwrap();
    let mut old = crate::session_usage::record::SessionRecord::new("s-old");
    old.work_item = Some("wi_00000000000000a1".into());
    store.write_session_record(&old).unwrap();

    let state = DashboardLaunchState::new(8);
    state.set_task_store_path_for_test(usage.clone());
    launch_agent(&state, "lead", "s-lead", by(None));
    let mut relaunch = by(Some("lead"));
    relaunch.meta.continues = Some("s-old".into());
    launch_agent(&state, "restored", "s-new", relaunch);
    assert_eq!(state.work_item("restored"), Some(wi("wi_00000000000000a1")), "kept, not inherited");
    assert_eq!(launched_by(&state, "restored").as_deref(), Some("lead"));

    let mut none = by(None);
    none.meta.continues = Some("s-unknown".into());
    launch_agent(&state, "restored-none", "s-none", none);
    assert_eq!(state.work_item("restored-none"), None, "a restore never mints");

    let tagged = |session: &str, handle: &str, work_item: Option<&str>| RestoredLaunch {
        session: session.into(),
        handle: handle.into(),
        kind: KIND_DASHBOARD_LAUNCHED,
        agent_revision: None,
        team_key: None,
        principal: None,
        launcher: None,
        bound_at_ms: None,
        started_at_ms: None,
        launched_by: Some("lead".into()),
        name: None,
        role: None,
        avatar: None,
        persona: None,
        name_set_by_person: false,
        story: None,
        workspace: None,
        chat_workspace_id: None,
        routine_key: None,
        deadline_ms: None,
        work_item: work_item.map(wi),
        hand_chat: Default::default(),
    };
    assert!(state.restore_launch(&tagged("s-tagged", "tagged", Some("wi_00000000000000c3")), None, None));
    assert_eq!(state.work_item("tagged"), Some(wi("wi_00000000000000c3")));
    assert!(state.restore_launch(&tagged("s-untagged", "untagged", None), None, None));
    assert_eq!(state.work_item("untagged"), None, "a restore never mints");
}

/// The work item is written to the launch tags and the saved registry, and a later app
/// process restores and registers the session with it.
#[test]
fn the_work_item_survives_an_app_restart() {
    let dir = tempfile::tempdir().unwrap();
    let registry = dir.path().join("launch-registry.json");
    let before = DashboardLaunchState::new(4);
    before.install_persistence(registry.clone());
    launch_agent(&before, "lead", "s-lead", by(None));
    let id = before.work_item("lead").unwrap();
    before.flush_now();
    let patch = before.launch_tags_for_session("s-lead").unwrap();
    assert_eq!(
        patch.get(local_restore::TAG_LAUNCH_WORK_ITEM).cloned().flatten().as_deref(),
        Some(id.as_str())
    );
    assert!(is_launch_tag(local_restore::TAG_LAUNCH_WORK_ITEM));

    let after = DashboardLaunchState::new(4);
    after.install_persistence(registry);
    assert_eq!(after.persisted_work_item("lead", "s-lead"), Some(id.clone()));
    assert_eq!(after.persisted_work_item("lead", "s-other"), None, "only for its own session");
    after.register("lead", "s-lead", Some("codesense"));
    assert_eq!(after.work_item("lead"), Some(id), "a registration keeps it");
}

#[test]
fn a_bound_launch_writes_its_work_item_on_the_session_record() {
    let state = DashboardLaunchState::new(4);
    launch_agent(&state, "lead", "s-lead", by(None));
    state.register("shell", "s-shell", Some("codesense"));
    let write = compose_launch_write(&state, "s-lead", "lead", task_facts(None)).unwrap();
    assert_eq!(
        write.record.work_item.as_deref(),
        state.work_item("lead").as_ref().map(|id| id.as_str())
    );
    let shell = compose_launch_write(&state, "s-shell", "shell", task_facts(None)).unwrap();
    assert_eq!(shell.record.work_item, None);
}

/// Routine launches record `routine:<key>`, the identifier their queue authority uses; a
/// launcher filter matches it, and still matches a record in the legacy `routine <name>`.
#[test]
fn routine_launchers_match_in_both_forms() {
    assert_eq!(routine_launcher("acme/ops/weekly"), "routine:acme/ops/weekly");
    for (recorded, filter, matches) in [
        (Some("routine:acme/ops/weekly"), "routine:acme/ops/weekly", true),
        (Some("routine Weekly"), "routine:acme/ops/weekly", true),
        (Some("routine Weekly"), "routine Weekly", true),
        (Some("routine Steward weekly"), "routine:acme/ops/steward-weekly", true),
        (Some("routine Daily"), "routine:acme/ops/weekly", false),
        (Some("routine "), "routine:acme/ops/weekly", false),
        (Some("lead"), "routine:acme/ops/weekly", false),
        (Some("lead"), "lead", true),
        (None, "lead", false),
    ] {
        assert_eq!(launcher_matches(recorded, filter), matches, "{recorded:?} vs {filter}");
    }
}

#[test]
fn a_routine_session_owns_its_queue_as_its_launcher_id() {
    let state = DashboardLaunchState::new(4);
    let routine = RunProvenance {
        run_id: "run-1".into(),
        routine_key: Some("acme/ops/weekly".into()),
        ..Default::default()
    };
    assert!(state.begin_with_provenance("weekly-run", Some(routine), by(None)).unwrap());
    state.bind("weekly-run", "s-run", Some("routine")).unwrap();
    assert_eq!(
        state.queue_owner_for_session("s-run"),
        Some(routine_launcher("acme/ops/weekly"))
    );
}

/// The launch write itself settles the root launcher: a person's lead is its root, and its
/// worker copies that root from the lead's record as the launch write stores it.
#[tokio::test]
async fn the_launch_write_stores_the_root_launcher_it_settles() {
    let dir = tempfile::tempdir().unwrap();
    let usage = dir.path().join("usage.sqlite");
    let state = DashboardLaunchState::new(8);
    state.set_task_store_path_for_test(usage.clone());
    launch_agent(&state, "lead", "s-lead", by(None));
    state.set_owner_if_absent("lead", SessionOwner {
        principal: Some("person-1".into()),
        org: "acme".into(),
        team: Some("dev".into()),
    });
    launch_agent(&state, "lead#worker", "s-worker", by(Some("s-lead")));
    for (session, handle) in [("s-lead", "lead"), ("s-worker", "lead#worker")] {
        let (release, gate) = tokio::sync::watch::channel(());
        *state.task_capture_gate.lock().unwrap() = Some(gate);
        write_launch_record(&state, session, handle, task_facts(None));
        let mut captured = state.task_captures.lock().unwrap().get(session).unwrap().0.clone();
        drop(release);
        // The write has finished when it drops its capture.
        while captured.changed().await.is_ok() {}
    }
    let store = crate::session_usage::UsageStore::open(&usage).unwrap();
    for session in ["s-lead", "s-worker"] {
        let record = store.read_session_record(session).unwrap().expect("the launch wrote its record");
        assert_eq!(record.root_launcher.as_deref(), Some("person:person-1"), "{session}");
    }
}

/// A bound launch writes its root launcher beside its work item, inherited and never walked:
/// a person, a routine and the Foreman are roots, and an agent's child copies the root its
/// launcher's record holds, or says why it has none.
#[test]
fn a_bound_launch_writes_the_root_launcher_its_launcher_holds() {
    let dir = tempfile::tempdir().unwrap();
    let usage = dir.path().join("usage.sqlite");
    let store = crate::session_usage::UsageStore::open(&usage).unwrap();
    let state = DashboardLaunchState::new(16);
    let person = |principal: &str| SessionOwner {
        principal: Some(principal.into()),
        org: "acme".into(),
        team: Some("dev".into()),
    };
    // Compose, settle and write the session's record the way a bound launch does.
    let write_as = |session: &str, handle: &str, agent: &str| {
        let mut facts = task_facts(None);
        facts.agent = Some(agent.into());
        let mut write = compose_launch_write(&state, session, handle, facts).unwrap();
        write.root.settle(&store, &mut write.record);
        store.write_session_record(&write.record).unwrap();
        write.record
    };
    let write = |session: &str, handle: &str| write_as(session, handle, "acme/dev/worker@3");
    let root = |record: &crate::session_usage::record::SessionRecord| match &record.root_launcher {
        Some(root) => Ok(root.clone()),
        None => Err(record.unavailable.get("rootLauncher").cloned().expect("a reason")),
    };

    // A person's lead, its worker and the worker's worker.
    launch_agent(&state, "lead", "s-lead", by(None));
    state.set_owner_if_absent("lead", person("person-1"));
    launch_agent(&state, "lead#worker", "s-worker", by(Some("s-lead")));
    launch_agent(&state, "lead#worker#sub", "s-sub", by(Some("s-worker")));
    // A routine's run and an agent it launched.
    let command = crate::routines::command::CommandRequest {
        home: "home".into(),
        routine_key: "acme/ops/weekly".into(),
        routine_id: "weekly".into(),
        run_id: "run-1".into(),
        program: "true".into(),
        argv: Vec::new(),
        cwd: ".".into(),
        max_runtime: std::time::Duration::from_secs(60),
    };
    crate::routines::command::register(&command, &state).unwrap();
    launch_agent(&state, "weekly#worker", "s-weekly-worker", by(Some("headless-command-run-1")));
    // The Foreman and the story lead it launched.
    launch_agent(&state, "foreman", "s-foreman", by(None));
    launch_agent(&state, "foreman-story", "s-foreman-story", by(Some("s-foreman")));
    // An agent whose record was never written here, and one whose record has no root.
    launch_agent(&state, "unrecorded", "s-unrecorded", by(None));
    launch_agent(&state, "unrecorded#worker", "s-unrecorded-worker", by(Some("s-unrecorded")));
    launch_agent(&state, "rootless", "s-rootless", by(None));
    launch_agent(&state, "rootless#worker", "s-rootless-worker", by(Some("s-rootless")));
    // A plain shell a person opened, and an agent launched from inside it.
    state.register("shell", "s-shell", Some("codesense"));
    state.set_owner_if_absent("shell", person("person-2"));
    launch_agent(&state, "shell#agent", "s-shell-agent", by(Some("s-shell")));

    let lead = write("s-lead", "lead");
    assert!(lead.work_item.is_some(), "the root launch carries its work item too");
    assert_eq!(root(&lead), Ok("person:person-1".into()));
    let worker = write("s-worker", "lead#worker");
    assert_eq!(worker.work_item, lead.work_item);
    assert_eq!(root(&worker), Ok("person:person-1".into()));
    assert_eq!(root(&write("s-sub", "lead#worker#sub")), Ok("person:person-1".into()));

    let run = write("headless-command-run-1", "routine:acme/ops/weekly@run-1");
    assert_eq!(root(&run), Ok("routine:acme/ops/weekly".into()));
    assert_eq!(root(&write("s-weekly-worker", "weekly#worker")), Ok("routine:acme/ops/weekly".into()));

    let foreman = write_as("s-foreman", "foreman", "codesense/docs/getting-started/foreman-claude@2");
    assert_eq!(root(&foreman), Ok("foreman:s-foreman".into()));
    assert_eq!(root(&write("s-foreman-story", "foreman-story")), Ok("foreman:s-foreman".into()));

    // Each child copies its launcher's stored root, so a root written later is not walked to.
    assert_eq!(
        root(&write("s-unrecorded-worker", "unrecorded#worker")),
        Err(crate::work_item::PARENT_NOT_RECORDED.into())
    );
    let mut rootless = crate::session_usage::record::SessionRecord::new("s-rootless");
    rootless.handle = Some("rootless".into());
    rootless.unavailable("rootLauncher", crate::work_item::LAUNCHER_NOT_RECORDED);
    store.write_session_record(&rootless).unwrap();
    assert_eq!(
        root(&write("s-rootless-worker", "rootless#worker")),
        Err(crate::work_item::LAUNCHER_HAS_NO_ROOT.into())
    );

    assert_eq!(root(&write("s-shell", "shell")), Ok("person:person-2".into()), "a shell's root is its person");
    assert_eq!(
        root(&write("s-shell-agent", "shell#agent")),
        Ok("person:person-2".into()),
        "a launcher that is not an agent is a root, by its person"
    );
}

/// The batched read gives each handle what `work_item` gives it, in order, unknown and
/// repeated handles included.
#[test]
fn work_items_read_every_handle_at_once() {
    let state = DashboardLaunchState::new(16);
    launch_agent(&state, "lead", "s-lead", by(None));
    launch_agent(&state, "lead#worker", "s-worker", by(Some("s-lead")));
    launch_agent(&state, "other", "s-other", by(None));
    state.register("shell", "s-shell", Some("codesense"));
    let handles = ["lead", "shell", "nowhere", "lead#worker", "other", "lead"];
    let one_by_one: Vec<_> = handles.iter().map(|h| state.work_item(h)).collect();
    let lead = state.work_item("lead").unwrap();
    let other = state.work_item("other").unwrap();
    assert_eq!(
        one_by_one,
        [Some(lead.clone()), None, None, Some(lead.clone()), Some(other), Some(lead)]
    );
    assert_eq!(state.work_items(handles), one_by_one);
    let none: [&str; 0] = [];
    assert!(state.work_items(none).is_empty());
}
