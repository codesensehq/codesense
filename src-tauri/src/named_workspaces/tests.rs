// SPDX-License-Identifier: MIT
use super::*;

fn record(id: &str, name: &str) -> SavedWorkspace {
    SavedWorkspace {
        id: id.into(),
        name: name.into(),
        cwd: Some("/repo".into()),
        story_id: None,
        created_at_ms: 1,
        saved_at_ms: 2,
        last_opened_at_ms: 3,
        created_by: CreatedBy::Tag("person".into()),
        agents: vec![SavedAgent {
            agent_key: "claude".into(),
            cwd: "/repo".into(),
            name: Some("Pip".into()),
            session_id: None,
            handle: Some("pip".into()),
            resume_args: Some(vec!["--resume".into(), "abc".into()]),
            tile_key: None,
            launched_here: Some(true),
        }],
        tabs: None,
    }
}

/// A workspace's own file, as JSON.
fn raw_record(dir: &Path, id: &str) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(record_path(dir, id)).unwrap()).unwrap()
}

/// The old single file, as an install before the per-workspace store wrote it.
fn write_old_file(dir: &Path, workspaces: Vec<SavedWorkspace>) {
    let file = File {
        version: 1,
        workspaces,
    };
    std::fs::write(file_in(dir), serde_json::to_string(&file).unwrap()).unwrap();
}

#[test]
fn the_old_file_is_split_once_into_one_file_per_workspace_and_kept_as_a_backup() {
    let dir = tempfile::tempdir().unwrap();
    let mut beta = record("ws:beta", "Beta");
    beta.created_at_ms = 5;
    write_old_file(dir.path(), vec![beta.clone(), record("ws:alpha", "Alpha")]);
    let old = std::fs::read_to_string(file_in(dir.path())).unwrap();
    // Oldest first, as before.
    assert_eq!(
        list_in(dir.path()).unwrap(),
        vec![record("ws:alpha", "Alpha"), beta.clone()]
    );
    assert!(!file_in(dir.path()).exists(), "the old file is moved aside");
    assert_eq!(
        std::fs::read_to_string(dir.path().join(BACKUP_NAME)).unwrap(),
        old
    );
    assert!(record_path(dir.path(), "ws:alpha").exists());
    // Again: nothing to split, and the same list.
    assert_eq!(
        list_in(dir.path()).unwrap(),
        vec![record("ws:alpha", "Alpha"), beta]
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join(BACKUP_NAME)).unwrap(),
        old
    );
}

#[test]
fn a_save_writes_its_own_file_and_leaves_the_others_untouched() {
    let dir = tempfile::tempdir().unwrap();
    put_in(dir.path(), record("ws:alpha", "Alpha")).unwrap();
    put_in(dir.path(), record("ws:beta", "Beta")).unwrap();
    let beta_before = std::fs::metadata(record_path(dir.path(), "ws:beta"))
        .unwrap()
        .modified()
        .unwrap();
    let mut alpha = record("ws:alpha", "Alpha renamed");
    alpha.saved_at_ms = 9;
    put_in(dir.path(), alpha).unwrap();
    let beta_after = std::fs::metadata(record_path(dir.path(), "ws:beta"))
        .unwrap()
        .modified()
        .unwrap();
    assert_eq!(beta_before, beta_after);
    assert_eq!(raw_record(dir.path(), "ws:alpha")["name"], "Alpha renamed");
}

#[test]
fn concurrent_saves_never_lose_one_another() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().to_path_buf();
    let threads: Vec<_> = (0..32)
        .map(|i| {
            let path = path.clone();
            std::thread::spawn(move || {
                for round in 0..4 {
                    let mut w = record(&format!("ws:w{i}"), &format!("W{i}"));
                    w.saved_at_ms = round;
                    put_in(&path, w).unwrap();
                }
            })
        })
        .collect();
    for t in threads {
        t.join().unwrap();
    }
    let listed = list_in(&path).unwrap();
    assert_eq!(listed.len(), 32);
    assert!(listed.iter().all(|w| w.saved_at_ms == 3));
}

#[test]
fn any_id_gets_one_safe_file_name_of_its_own() {
    let dir = tempfile::tempdir().unwrap();
    let a = record_path(dir.path(), "ws:a/b");
    let b = record_path(dir.path(), "ws:a_b");
    assert_ne!(a, b);
    assert_eq!(a.parent(), b.parent(), "never a path out of the store");
    put_in(dir.path(), record("ws:a/b", "Slash")).unwrap();
    assert_eq!(list_in(dir.path()).unwrap()[0].name, "Slash");
}

#[test]
fn an_old_file_that_cant_be_read_is_set_aside_and_never_stops_the_store() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(file_in(dir.path()), "{ cut short").unwrap();
    assert_eq!(list_in(dir.path()).unwrap(), vec![]);
    assert!(!file_in(dir.path()).exists());
    assert_eq!(
        std::fs::read_to_string(dir.path().join(BACKUP_NAME)).unwrap(),
        "{ cut short"
    );
    put_in(dir.path(), record("ws:new", "New")).unwrap();
    assert_eq!(list_in(dir.path()).unwrap(), vec![record("ws:new", "New")]);
}

#[test]
fn an_old_file_that_comes_back_never_writes_over_a_newer_record_or_its_backup() {
    let dir = tempfile::tempdir().unwrap();
    write_old_file(dir.path(), vec![record("ws:alpha", "Alpha")]);
    list_in(dir.path()).unwrap();
    let first_backup = std::fs::read_to_string(dir.path().join(BACKUP_NAME)).unwrap();
    put_in(dir.path(), record("ws:alpha", "Alpha renamed")).unwrap();
    // A restore or a downgrade puts the old file back, holding the older copy.
    write_old_file(
        dir.path(),
        vec![record("ws:alpha", "Alpha"), record("ws:beta", "Beta")],
    );
    let names: Vec<String> = Iterator::collect(Iterator::map(
        list_in(dir.path()).unwrap().into_iter(),
        |w| w.name,
    ));
    assert_eq!(names, vec!["Alpha renamed", "Beta"]);
    assert_eq!(
        std::fs::read_to_string(dir.path().join(BACKUP_NAME)).unwrap(),
        first_backup
    );
    assert!(dir.path().join(format!("{BACKUP_NAME}.1")).exists());
    assert!(!file_in(dir.path()).exists());
}

#[test]
fn a_bad_file_is_skipped_and_never_hides_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    put_in(dir.path(), record("ws:alpha", "Alpha")).unwrap();
    std::fs::write(dir.path().join(DIR_NAME).join("broken.json"), "{not json").unwrap();
    assert_eq!(
        list_in(dir.path()).unwrap(),
        vec![record("ws:alpha", "Alpha")]
    );
}

#[test]
fn five_hundred_workspaces_list_fast() {
    let dir = tempfile::tempdir().unwrap();
    for i in 0..500 {
        let mut w = record(&format!("ws:w{i:03}"), &format!("W{i}"));
        w.created_at_ms = i;
        put_in(dir.path(), w).unwrap();
    }
    let started = std::time::Instant::now();
    let listed = list_in(dir.path()).unwrap();
    assert_eq!(listed.len(), 500);
    assert_eq!(listed[0].id, "ws:w000");
    assert!(
        started.elapsed() < std::time::Duration::from_secs(2),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn a_missing_file_lists_nothing() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(list_in(dir.path()).unwrap(), vec![]);
}

#[test]
fn records_round_trip_through_the_file() {
    let dir = tempfile::tempdir().unwrap();
    let mut alpha = record("ws:alpha", "Alpha");
    put_in(dir.path(), alpha.clone()).unwrap();
    let mut beta = record("ws:beta", "Beta");
    beta.created_by = CreatedBy::Agent {
        agent_session: "s1".into(),
    };
    put_in(dir.path(), beta.clone()).unwrap();
    alpha.name = "Alpha renamed".into();
    put_in(dir.path(), alpha.clone()).unwrap();
    assert_eq!(list_in(dir.path()).unwrap(), vec![alpha.clone(), beta]);

    delete_in(dir.path(), "ws:beta").unwrap();
    delete_in(dir.path(), "ws:gone").unwrap();
    assert_eq!(list_in(dir.path()).unwrap(), vec![alpha]);
}

#[test]
fn the_file_speaks_the_window_slice_shape() {
    let dir = tempfile::tempdir().unwrap();
    put_in(dir.path(), record("ws:alpha", "Alpha")).unwrap();
    let entry = raw_record(dir.path(), "ws:alpha");
    assert_eq!(entry["createdBy"], "person");
    assert_eq!(entry["lastOpenedAtMs"], 3);
    assert_eq!(
        entry["agents"][0]["resumeArgs"],
        serde_json::json!(["--resume", "abc"])
    );
    assert_eq!(entry["agents"][0]["launchedHere"], true);
    let agent: SavedWorkspace = serde_json::from_value(serde_json::json!({
        "id": "ws:a", "name": "A", "createdAtMs": 1, "savedAtMs": 1, "lastOpenedAtMs": 1,
        "createdBy": {"agentSession": "s9"}, "agents": []
    }))
    .unwrap();
    assert_eq!(
        agent.created_by,
        CreatedBy::Agent {
            agent_session: "s9".into()
        }
    );
}

#[test]
fn a_put_refuses_an_id_that_is_not_a_named_workspace() {
    let dir = tempfile::tempdir().unwrap();
    assert!(put_in(dir.path(), record("story:x", "X")).is_err());
}

#[test]
fn the_tiles_flag_never_touches_the_file() {
    let dir = tempfile::tempdir().unwrap();
    put_in(dir.path(), record("ws:kept", "Kept")).unwrap();
    for on in [false, true] {
        crate::flags::tests::local_tiles(dir.path(), on);
        assert_eq!(crate::flags::tiles_at_boot(dir.path()), on);
        assert_eq!(
            list_in(dir.path()).unwrap(),
            vec![record("ws:kept", "Kept")]
        );
    }
}

#[test]
fn joined_tabs_round_trip_and_an_old_record_loads_without_them() {
    let dir = tempfile::tempdir().unwrap();
    let mut alpha = record("ws:alpha", "Alpha");
    alpha.tabs = Some(SavedTabs {
        keys: vec!["doc:acme:core/README.md".into(), "party:ws:lobby".into()],
        active: Some("party:ws:lobby".into()),
    });
    put_in(dir.path(), alpha.clone()).unwrap();
    put_in(dir.path(), record("ws:beta", "Beta")).unwrap();
    assert_eq!(
        list_in(dir.path()).unwrap(),
        vec![alpha, record("ws:beta", "Beta")]
    );

    let alpha = raw_record(dir.path(), "ws:alpha");
    assert_eq!(alpha["tabs"]["keys"][1], "party:ws:lobby");
    assert_eq!(alpha["tabs"]["active"], "party:ws:lobby");
    assert!(raw_record(dir.path(), "ws:beta").get("tabs").is_none());

    let old: SavedWorkspace = serde_json::from_value(serde_json::json!({
        "id": "ws:a", "name": "A", "createdAtMs": 1, "savedAtMs": 1, "lastOpenedAtMs": 1,
        "createdBy": "person", "agents": []
    }))
    .unwrap();
    assert_eq!(old.tabs, None);
}

#[test]
fn the_foreman_workspace_is_never_deleted() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(foreman_workspace_id(), "ws:foreman--home");
    put_in(dir.path(), record("ws:foreman--home", "Foreman")).unwrap();
    put_in(dir.path(), record("ws:foreman", "Foreman")).unwrap();
    assert!(delete_in(dir.path(), "ws:foreman--home").is_err());
    delete_in(dir.path(), "ws:foreman").unwrap();
    assert_eq!(
        list_in(dir.path()).unwrap(),
        vec![record("ws:foreman--home", "Foreman")]
    );
}

/// A record saved before agents kept their resume args names a Claude agent's conversation as
/// `cliSessionId`: it loads resuming that conversation, and is saved in the new shape alone. Any
/// other CLI gets no Claude args.
#[test]
fn an_old_record_resumes_its_claude_agents_conversation_and_is_saved_without_the_old_field() {
    let dir = tempfile::tempdir().unwrap();
    let old = serde_json::json!({
        "id": "ws:a", "name": "A", "createdAtMs": 1, "savedAtMs": 1, "lastOpenedAtMs": 1,
        "createdBy": "person",
        "agents": [
            {"agentKey": "claude", "cwd": "/work", "cliSessionId": "c-1"},
            {"agentKey": "/usr/local/bin/claude", "cwd": "/work", "cliSessionId": "c-2"},
            {"agentKey": "codex", "cwd": "/work", "cliSessionId": "x-1"},
            {"agentKey": "claude", "cwd": "/work", "cliSessionId": "c-3",
             "resumeArgs": ["--resume", "c-4"]},
        ],
    });
    std::fs::create_dir_all(store_in(dir.path())).unwrap();
    std::fs::write(record_path(dir.path(), "ws:a"), old.to_string()).unwrap();

    let loaded = list_in(dir.path()).unwrap();
    let args: Vec<_> = loaded[0]
        .agents
        .iter()
        .map(|a| a.resume_args.clone())
        .collect();
    assert_eq!(
        args,
        [
            Some(vec!["--resume".to_string(), "c-1".to_string()]),
            Some(vec!["--resume".to_string(), "c-2".to_string()]),
            None,
            // Args it already kept win over the old field.
            Some(vec!["--resume".to_string(), "c-4".to_string()]),
        ]
    );

    put_in(dir.path(), loaded[0].clone()).unwrap();
    let saved = raw_record(dir.path(), "ws:a");
    for agent in saved["agents"].as_array().unwrap() {
        assert!(
            agent.get("cliSessionId").is_none(),
            "never written back: {agent}"
        );
    }
    assert_eq!(
        saved["agents"][0]["resumeArgs"],
        serde_json::json!(["--resume", "c-1"])
    );
}
