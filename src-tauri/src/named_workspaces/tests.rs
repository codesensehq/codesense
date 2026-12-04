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
            cli_session_id: Some("abc".into()),
            tile_key: None,
            launched_here: Some(true),
        }],
        tabs: None,
    }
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
    let raw: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(file_in(dir.path())).unwrap()).unwrap();
    let entry = &raw["workspaces"][0];
    assert_eq!(entry["createdBy"], "person");
    assert_eq!(entry["lastOpenedAtMs"], 3);
    assert_eq!(entry["agents"][0]["cliSessionId"], "abc");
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
        assert_eq!(list_in(dir.path()).unwrap(), vec![record("ws:kept", "Kept")]);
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
    assert_eq!(list_in(dir.path()).unwrap(), vec![alpha, record("ws:beta", "Beta")]);

    let raw: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(file_in(dir.path())).unwrap()).unwrap();
    assert_eq!(raw["workspaces"][0]["tabs"]["keys"][1], "party:ws:lobby");
    assert_eq!(raw["workspaces"][0]["tabs"]["active"], "party:ws:lobby");
    assert!(raw["workspaces"][1].get("tabs").is_none());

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
    assert_eq!(list_in(dir.path()).unwrap(), vec![record("ws:foreman--home", "Foreman")]);
}
