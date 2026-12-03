// SPDX-License-Identifier: MIT
use super::*;
use crate::domain::Principal;
use crate::groups::ops::parse_op;
use crate::groups::store::{Change, StoreWrite, Writer};
use crate::windows::registry::test_host::Recorder;
use serde::Deserialize;
use std::path::Path;
use tempfile::tempdir;

const ORG: &str = "acme";

#[derive(Deserialize)]
struct Table {
    cases: Vec<Case>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    tree: Option<SavedNode>,
    #[serde(rename = "ref")]
    tile: String,
    file_org: String,
    caller: Option<String>,
    pins: Vec<String>,
    expect: Value,
}

#[test]
fn the_landing_table_agrees() {
    let table: Table =
        serde_json::from_str(include_str!("../../../tests/fixtures/tile-landing.json")).unwrap();
    assert!(table.cases.len() >= 8);
    for case in table.cases {
        let got = land(
            case.tree.as_ref(),
            &case.tile,
            &case.file_org,
            case.caller.as_deref(),
            &case.pins,
        );
        match case.expect.get("refused").and_then(Value::as_str) {
            Some("pinFirst") => assert_eq!(got, Err(PinFirst), "{}", case.name),
            Some(other) => panic!("{}: unknown refusal {other}", case.name),
            None => {
                let landing: Landing =
                    serde_json::from_value(case.expect["landing"].clone()).unwrap();
                let ops: Vec<KitOp> = case.expect["ops"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|op| parse_op(op).unwrap())
                    .collect();
                assert_eq!(got, Ok((landing, ops)), "{}", case.name);
            }
        }
    }
}

#[test]
fn ref_org_names_the_repo_of_portable_refs_only() {
    assert_eq!(ref_org("agent:acme:core/dev"), Some("acme"));
    assert_eq!(ref_org("doc:owner/acme:core/a.md"), Some("owner/acme"));
    assert_eq!(ref_org("dashboard:team:acme:core/board"), Some("acme"));
    assert_eq!(ref_org("dashboard:private:acme/board"), Some("acme"));
    assert_eq!(ref_org("inbox:acme"), Some("acme"));
    assert_eq!(ref_org("story-page:demo-1"), None);
    assert_eq!(ref_org("notes:n1"), None);
    assert_eq!(ref_org("ws-1"), None);
}

#[test]
fn an_agent_handle_names_its_tile_key() {
    assert_eq!(
        agent_key_of_handle("_worker/acme/core/dev").as_deref(),
        Some("agent:acme:core/dev")
    );
    assert_eq!(
        agent_key_of_handle("_worker/owner/acme/core/dev").as_deref(),
        Some("agent:owner/acme:core/dev")
    );
    assert_eq!(agent_key_of_handle("_worker/core/dev"), None);
    assert_eq!(agent_key_of_handle("person/acme/core/dev"), None);
}

fn store(home: &Path) -> GroupStore {
    GroupStore::at(home, &Principal::from(42u64), ORG, true).unwrap()
}

fn leaf(id: &str) -> SavedNode {
    SavedNode::Leaf {
        id: id.into(),
        workspace_id: id.into(),
        tabs: vec![],
        active: String::new(),
    }
}

fn put(store: &GroupStore, id: &str, root: SavedNode) {
    let rev = store.group_head(id).unwrap().map_or(0, |(rev, _, _)| rev);
    store
        .commit(
            id,
            rev,
            Change::Put {
                owner: OwnerKind::Workspace,
                root: Some(root),
            },
        )
        .unwrap();
}

/// `main` showing `focus` and a ready `sat-1` showing `story`.
fn windows(host: &Recorder) -> WindowRegistry {
    let registry = WindowRegistry::new();
    registry.add_satellite(host, "sat-1").unwrap();
    registry.ready(host, "sat-1").unwrap();
    registry
        .set_layout(host, MAIN_LABEL, MAIN_LABEL, Some(format!("{ORG}:focus")))
        .unwrap();
    registry
        .set_layout(host, "sat-1", "sat-1", Some(format!("{ORG}:story")))
        .unwrap();
    registry
}

fn open(registry: &WindowRegistry, home: &Path, caller: Option<&str>, tile: &str) -> OpenOutcome {
    open_tile(
        registry,
        |_| Ok(store(home)),
        true,
        "session-1",
        caller,
        tile,
        None,
    )
    .unwrap()
}

#[test]
fn it_lands_in_the_window_showing_the_callers_tile() {
    let home = tempdir().unwrap();
    let host = Recorder::default();
    let registry = windows(&host);
    put(&store(home.path()), "focus", leaf("inbox:acme"));
    put(&store(home.path()), "story", leaf("agent:acme:core/dev"));
    let outcome = open(
        &registry,
        home.path(),
        Some("agent:acme:core/dev"),
        "doc:acme:core/README.md",
    );
    let opened = outcome.opened.unwrap();
    assert_eq!(opened.shown.window, "sat-1");
    assert_eq!(opened.shown.id, "story");
    assert_eq!(opened.landing, Landing::BesideAgent);
    let (_, tree, _) = store(home.path()).group_head("story").unwrap().unwrap();
    assert_eq!(
        leaf_holding(&tree.unwrap(), "doc:acme:core/README.md"),
        Some("doc:acme:core/README.md")
    );
    // The other window's file is untouched, and no window was focused or raised.
    let (_, focus, _) = store(home.path()).group_head("focus").unwrap().unwrap();
    assert_eq!(focus, Some(leaf("inbox:acme")));
    assert!(!host
        .effects
        .borrow()
        .iter()
        .any(|e| matches!(e, crate::windows::registry::test_host::Effect::Focused(_))));
}

#[test]
fn with_the_caller_shown_nowhere_it_lands_in_main_in_the_background() {
    let home = tempdir().unwrap();
    let host = Recorder::default();
    let registry = windows(&host);
    put(&store(home.path()), "focus", leaf("inbox:acme"));
    let outcome = open(
        &registry,
        home.path(),
        Some("agent:acme:core/dev"),
        "story-page:demo-1",
    );
    let opened = outcome.opened.unwrap();
    assert_eq!(opened.shown.window, MAIN_LABEL);
    assert_eq!(opened.shown.id, "focus");
    assert_eq!(opened.landing, Landing::BackgroundTab);
    let Reply::Ok { result } = outcome.reply else {
        panic!("not ok")
    };
    assert_eq!(result["landing"], "backgroundTab");
    assert_eq!(result["tileKey"], "story-page:demo-1");
    assert_eq!(result["groupId"], "focus");
    assert_eq!(result["rev"], opened.rev);
}

#[test]
fn an_unpinned_ref_from_another_repo_is_refused_and_nothing_is_written() {
    let home = tempdir().unwrap();
    let host = Recorder::default();
    let registry = windows(&host);
    put(&store(home.path()), "focus", leaf("inbox:acme"));
    let before = store(home.path()).group_head("focus").unwrap();
    let outcome = open(
        &registry,
        home.path(),
        None,
        "dashboard:team:other:ops/board",
    );
    assert!(matches!(
        outcome.reply,
        Reply::Refused {
            reason: RefusalReason::PinFirst,
            ..
        }
    ));
    assert_eq!(outcome.pin_first.unwrap().window, MAIN_LABEL);
    assert_eq!(store(home.path()).group_head("focus").unwrap(), before);
}

#[test]
fn an_open_tile_is_existing_and_writes_nothing() {
    let home = tempdir().unwrap();
    let host = Recorder::default();
    let registry = windows(&host);
    put(&store(home.path()), "focus", leaf("inbox:acme"));
    let before = store(home.path()).group_head("focus").unwrap();
    let outcome = open(&registry, home.path(), None, "inbox:acme");
    assert_eq!(outcome.opened, None);
    let Reply::Ok { result } = outcome.reply else {
        panic!("not ok")
    };
    assert_eq!(result["landing"], "existing");
    assert_eq!(store(home.path()).group_head("focus").unwrap(), before);
}

#[test]
fn flag_off_refuses_and_writes_nothing() {
    let home = tempdir().unwrap();
    let host = Recorder::default();
    let registry = windows(&host);
    let outcome = open_tile(
        &registry,
        |_| Ok(store(home.path())),
        false,
        "session-1",
        None,
        "inbox:acme",
        None,
    )
    .unwrap();
    assert!(matches!(
        outcome.reply,
        Reply::Refused {
            reason: RefusalReason::FlagOff,
            ..
        }
    ));
    assert_eq!(store(home.path()).group_head("focus").unwrap(), None);
}

#[test]
fn a_racing_window_commit_and_an_open_both_land() {
    let home = tempdir().unwrap();
    let host = Recorder::default();
    let registry = windows(&host);
    put(&store(home.path()), "focus", leaf("inbox:acme"));
    std::thread::scope(|scope| {
        let person = scope.spawn(|| {
            let store = store(home.path());
            let rev = store.group_head("focus").unwrap().unwrap().0;
            store
                .write(
                    "focus",
                    StoreWrite {
                        writer: Writer::Person {
                            window: MAIN_LABEL.into(),
                        },
                        base_rev: rev,
                        owner: OwnerKind::Workspace,
                        ops: vec![KitOp::Place {
                            leaf_id: "notes:n1".into(),
                        }],
                    },
                )
                .map(|placed| placed.rev)
        });
        let agent = open(&registry, home.path(), None, "story-page:demo-1");
        let person = person.join().unwrap();
        let (rev, tree, _) = store(home.path()).group_head("focus").unwrap().unwrap();
        let tree = tree.unwrap();
        assert!(leaf_holding(&tree, "story-page:demo-1").is_some());
        // The person's write either landed or was refused on a stale base; never lost silently.
        if person.is_ok() {
            assert!(leaf_holding(&tree, "notes:n1").is_some());
        }
        assert!(rev >= agent.opened.unwrap().rev);
    });
}

#[test]
fn the_arrangement_lists_cells_in_reading_order_with_placed_by() {
    let home = tempdir().unwrap();
    let store = store(home.path());
    put(
        &store,
        "read-order",
        SavedNode::Split {
            axis: Axis::Row,
            children: vec![
                leaf("agent:acme:core/dev"),
                SavedNode::Leaf {
                    id: "inbox:acme".into(),
                    workspace_id: "inbox:acme".into(),
                    tabs: vec!["inbox:acme".into(), "notes:n1".into()],
                    active: "notes:n1".into(),
                },
            ],
            sizes: vec![50.0, 50.0],
        },
    );
    note_placed_by(ORG, "read-order", "notes:n1", "dev");
    let file = store.load("read-order").unwrap().file;
    let got = arrangement(ORG, "read-order", &file);
    assert_eq!(
        got["cells"],
        json!([
            {"id": "agent:acme:core/dev", "front": "agent:acme:core/dev",
             "tiles": [{"tileKey": "agent:acme:core/dev", "placedBy": null}]},
            {"id": "inbox:acme", "front": "notes:n1",
             "tiles": [{"tileKey": "inbox:acme", "placedBy": null},
                       {"tileKey": "notes:n1", "placedBy": "dev"}]},
        ])
    );
    assert_eq!(got["owner"], "workspace");
    assert_eq!(got["rev"], file.rev);
}
