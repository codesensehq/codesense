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
            Caller {
                tile: case.caller.as_deref(),
                ..Caller::default()
            },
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
    // An org may hold `/`: the board's id is the last segment, as `leaf_id` reads it.
    assert_eq!(
        ref_org("dashboard:private:owner/acme/board"),
        Some("owner/acme")
    );
    assert_eq!(
        ref_org("dashboard:team:owner/acme:core/board"),
        Some("owner/acme")
    );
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
    let caller = Caller {
        tile: caller,
        ..Caller::default()
    };
    open_as(registry, home, caller, None, tile)
}

fn open_as(
    registry: &WindowRegistry,
    home: &Path,
    caller: Caller<'_>,
    fallback: Option<Shown>,
    tile: &str,
) -> OpenOutcome {
    open_tile(
        registry,
        |_| Ok(store(home)),
        true,
        "session-1",
        caller,
        fallback,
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
    // The group is the tile's own new leaf, by the tileId the other tile tools take; the file
    // it was written to is `fileId`.
    assert_eq!(result["groupId"], "story-page:demo-1");
    assert_eq!(result["fileId"], "focus");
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
fn a_page_is_refused_with_the_apps_reason_and_nothing_is_written() {
    let home = tempdir().unwrap();
    let host = Recorder::default();
    let registry = windows(&host);
    put(&store(home.path()), "focus", leaf("inbox:acme"));
    let before = store(home.path()).group_head("focus").unwrap();
    for tile in ["page:settings", "page:inbox-message/acme/mail/7"] {
        let outcome = open(&registry, home.path(), None, tile);
        let Reply::Validation { message } = outcome.reply else {
            panic!("{tile} not refused")
        };
        assert_eq!(message, PAGE_REF_REASON);
        assert_eq!(outcome.opened, None);
    }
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
        Caller::default(),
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
fn a_tile_closed_since_an_agent_placed_it_is_forgotten_when_its_file_is_read() {
    let home = tempdir().unwrap();
    let store = store(home.path());
    put(&store, "closed-since", leaf("notes:kept"));
    note_placed_by(ORG, "closed-since", "notes:kept", "dev");
    note_placed_by(ORG, "closed-since", "notes:closed", "dev");
    let file = store.load("closed-since").unwrap().file;
    assert_eq!(
        placed_by(ORG, "closed-since", &file),
        BTreeMap::from([("notes:kept".to_string(), "dev".to_string())])
    );
    let book = placed_by_book().lock().unwrap();
    assert!(!book[&format!("{ORG}:closed-since")].contains_key("notes:closed"));
    drop(book);
    // A file that holds none of its agents' tiles any more leaves the book.
    put(&store, "closed-since", leaf("notes:other"));
    let file = store.load("closed-since").unwrap().file;
    assert!(placed_by(ORG, "closed-since", &file).is_empty());
    assert!(!placed_by_book()
        .lock()
        .unwrap()
        .contains_key(&format!("{ORG}:closed-since")));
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

fn row(children: Vec<SavedNode>) -> SavedNode {
    let sizes = vec![100.0 / children.len() as f64; children.len()];
    SavedNode::Split {
        axis: Axis::Row,
        children,
        sizes,
    }
}

const DOC: &str = "doc:acme:core/page.html";

/// A tile group `id` with `tabs`, the first shown.
fn group_of(id: &str, tabs: &[&str]) -> SavedNode {
    SavedNode::Leaf {
        id: id.into(),
        workspace_id: id.into(),
        tabs: Iterator::collect(Iterator::map(tabs.iter(), |tab| String::from(*tab))),
        active: Option::map_or_else(<[&str]>::first(tabs), String::new, |tab| String::from(*tab)),
    }
}

fn in_workspace<'a>(workspace: &'a str, current: Option<&'a str>) -> Caller<'a> {
    Caller {
        tile: Some("agent:acme:core/dev"),
        workspace: Some(workspace),
        current,
    }
}

#[test]
fn an_agent_whose_workspace_is_the_only_tile_lands_in_a_split_to_its_right() {
    let tree = leaf("ws:alpha");
    let got = land(Some(&tree), DOC, ORG, in_workspace("ws:alpha", None), &[]);
    assert_eq!(
        got,
        Ok((
            Landing::BesideAgent,
            vec![KitOp::SplitAt {
                target_leaf_id: "ws:alpha".into(),
                axis: Axis::Row,
                side: Side::After,
                leaf_id: DOC.into(),
            }]
        ))
    );
}

#[test]
fn an_agent_whose_workspace_is_a_tab_of_a_group_lands_as_a_tab_in_that_group() {
    let tree = row(vec![
        leaf("ws:beta"),
        group_of("g-1", &["ws:alpha", "doc:acme:core/a.md"]),
    ]);
    let caller = in_workspace("ws:alpha", Some("ws:beta"));
    // Its own workspace wins over the current one, and nothing is written: the window adds it.
    let got = land(Some(&tree), DOC, ORG, caller, &[]);
    assert_eq!(got, Ok((Landing::AgentTile, vec![])));
    assert!(Landing::AgentTile.joins());
    // The group it joins is the one holding the workspace, not the workspace itself.
    assert_eq!(
        landed_group(Some(&tree), DOC, caller, Landing::AgentTile).as_deref(),
        Some("g-1")
    );
}

#[test]
fn an_agent_whose_workspace_is_a_tile_of_its_own_among_several_lands_in_that_group() {
    // An agent in a pane: its tile is nowhere in the tree. Its workspace's own tile is a tile
    // group as any other (named back by tile_list), so the tab joins it, after its terminals.
    let tree = row(vec![
        leaf("ws:beta"),
        leaf("ws:alpha"),
        leaf("doc:acme:core/a.md"),
    ]);
    let caller = in_workspace("ws:alpha", Some("ws:beta"));
    let got = land(Some(&tree), DOC, ORG, caller, &[]);
    assert_eq!(got, Ok((Landing::AgentTile, vec![])));
    assert_eq!(
        landed_group(Some(&tree), DOC, caller, Landing::AgentTile).as_deref(),
        Some("ws:alpha")
    );
}

#[test]
fn the_landed_group_is_the_tile_id_the_other_tile_tools_take() {
    let tree = row(vec![
        leaf("ws:beta"),
        group_of("g-1", &["inbox:acme", "doc:acme:core/a.md"]),
    ]);
    let caller = Caller::default();
    assert_eq!(
        landed_group(Some(&tree), "doc:acme:core/a.md", caller, Landing::Existing).as_deref(),
        Some("g-1")
    );
    for landing in [
        Landing::Pinned,
        Landing::BesideAgent,
        Landing::BackgroundTab,
    ] {
        assert_eq!(
            landed_group(Some(&tree), DOC, caller, landing).as_deref(),
            Some(DOC)
        );
    }
    // The window picks the focused group; the reply can't name it.
    assert_eq!(
        landed_group(Some(&tree), DOC, caller, Landing::FocusedTile),
        None
    );
}

#[test]
fn an_agent_in_no_workspace_lands_in_the_current_workspaces_focused_tile() {
    let tree = row(vec![leaf("ws:beta"), leaf("doc:acme:core/a.md")]);
    let caller = Caller {
        tile: Some("agent:acme:core/dev"),
        workspace: None,
        current: Some("ws:beta"),
    };
    assert_eq!(
        land(Some(&tree), DOC, ORG, caller, &[]),
        Ok((Landing::FocusedTile, vec![]))
    );
    // An agent whose workspace isn't in this file lands there too.
    let elsewhere = in_workspace("ws:gone", Some("ws:beta"));
    assert_eq!(
        land(Some(&tree), DOC, ORG, elsewhere, &[]),
        Ok((Landing::FocusedTile, vec![]))
    );
}

#[test]
fn the_agents_own_tile_and_the_pin_rules_still_come_first() {
    let tree = row(vec![leaf("ws:alpha"), leaf("agent:acme:core/dev")]);
    let caller = in_workspace("ws:alpha", None);
    let Ok((landing, _)) = land(Some(&tree), DOC, ORG, caller, &[]) else {
        panic!("refused")
    };
    assert_eq!(landing, Landing::BesideAgent);
    assert_eq!(
        land(Some(&tree), "doc:other:ops/a.md", ORG, caller, &[]),
        Err(PinFirst)
    );
    assert_eq!(
        land(Some(&tree), "agent:acme:core/dev", ORG, caller, &[]),
        Ok((Landing::Existing, vec![]))
    );
}

#[test]
fn the_window_holding_the_agents_workspace_is_the_one_it_lands_in() {
    let dir = tempdir().unwrap();
    let home = tempfile::TempDir::path(&dir);
    let host = Recorder::default();
    let registry = windows(&host);
    put(&store(home), "focus", leaf("ws:beta"));
    put(
        &store(home),
        "story",
        row(vec![
            leaf("ws:gamma"),
            group_of("doc:acme:core/a.md", &["ws:alpha", "doc:acme:core/a.md"]),
        ]),
    );
    let before = store(home).group_head("story").unwrap();
    let outcome = open_as(
        &registry,
        home,
        in_workspace("ws:alpha", Some("ws:beta")),
        None,
        DOC,
    );
    let opened = outcome.opened.unwrap();
    assert_eq!(opened.shown.window, "sat-1");
    assert_eq!(opened.landing, Landing::AgentTile);
    // The window adds the tab to the group holding the workspace, the one the reply names. A
    // group's id is one of its own tabs.
    assert_eq!(opened.cell.as_deref(), Some("doc:acme:core/a.md"));
    assert_eq!(store(home).group_head("story").unwrap(), before);
    let Reply::Ok { result } = outcome.reply else {
        panic!("not ok")
    };
    assert_eq!(result["landing"], "agentTile");
    assert_eq!(result["groupId"], "doc:acme:core/a.md");
    assert_eq!(result["fileId"], "story");
}

#[test]
fn an_agent_in_a_pane_joins_its_workspaces_own_tile_named_by_its_key() {
    let dir = tempdir().unwrap();
    let home = tempfile::TempDir::path(&dir);
    let registry = WindowRegistry::new();
    let ws = WorkspaceLeaf {
        team_key: format!("{ORG}:core"),
        leaf: "ws:alpha".into(),
    };
    let fallback = ws.main_foreground().unwrap();
    put(
        &store(home),
        &fallback.id,
        row(vec![leaf("ws:alpha"), leaf("ws:beta")]),
    );
    let outcome = open_as(
        &registry,
        home,
        in_workspace("ws:alpha", Some("ws:beta")),
        Some(fallback.clone()),
        DOC,
    );
    let opened = outcome.opened.unwrap();
    // The workspace's own tile is a group as any other: the window adds the tab there, after
    // its terminals, and nothing is written to the file.
    assert_eq!(opened.landing, Landing::AgentTile);
    assert_eq!(opened.cell.as_deref(), Some("ws:alpha"));
    let (_, tree, _) = store(home).group_head(&fallback.id).unwrap().unwrap();
    assert_eq!(leaf_holding(&tree.unwrap(), DOC), None);
    let Reply::Ok { result } = outcome.reply else {
        panic!("not ok")
    };
    // Not the foreground file's id: the group's tileId, which tile_move and tile_close take.
    assert_eq!(result["groupId"], "ws:alpha");
    assert_eq!(result["fileId"], fallback.id.as_str());
    assert_eq!(result["landing"], "agentTile");
}

#[test]
fn with_no_window_showing_a_file_it_lands_in_the_workspaces_foreground_in_main() {
    let dir = tempdir().unwrap();
    let home = tempfile::TempDir::path(&dir);
    let registry = WindowRegistry::new();
    let ws = WorkspaceLeaf {
        team_key: format!("{ORG}:core"),
        leaf: "ws:alpha".into(),
    };
    let fallback = ws.main_foreground().unwrap();
    assert_eq!(fallback.window, MAIN_LABEL);
    assert_eq!(fallback.org, ORG);
    assert!(fallback.id.starts_with("fg-"));
    put(&store(home), &fallback.id, leaf("ws:alpha"));
    let outcome = open_as(
        &registry,
        home,
        in_workspace("ws:alpha", None),
        Some(fallback.clone()),
        DOC,
    );
    let opened = outcome.opened.unwrap();
    assert_eq!(opened.shown, fallback);
    assert_eq!(opened.landing, Landing::BesideAgent);
    let (_, tree, _) = store(home).group_head(&fallback.id).unwrap().unwrap();
    assert_eq!(leaf_holding(&tree.unwrap(), DOC), Some(DOC));
}

fn viewer() -> Value {
    json!({
        "workspaces": {
            "acme:core": [
                {"id": "ws:alpha", "kind": "named"},
                {"id": "SV-1-a-story", "kind": "story", "storyId": "SV-1"},
                {"id": "generic:/src/app", "kind": "generic"},
            ],
            "acme:ops": [{"id": "ws:alpha", "kind": "named"}],
        },
        "activeWorkspace": {"acme:core": "generic:/src/app", "acme:ops": ""},
    })
}

#[test]
fn a_sessions_room_names_its_workspace_leaf() {
    let view = viewer();
    let at = |room: &str, active: Option<&str>| {
        workspace_leaf(&view, room, active).map(|ws| (ws.team_key, ws.leaf))
    };
    assert_eq!(
        at("story:SV-1", None),
        Some(("acme:core".into(), "SV-1-a-story".into()))
    );
    assert_eq!(
        at("generic:/src/app", None),
        Some(("acme:core".into(), "generic:/src/app".into()))
    );
    // The active team's workspace of that id comes first.
    assert_eq!(
        at("ws:alpha", Some("acme:ops")),
        Some(("acme:ops".into(), "ws:alpha".into()))
    );
    assert_eq!(at("ws:missing", None), None);
    assert_eq!(at("remote:box-1", None), None);
    assert_eq!(
        current_workspace_leaf(&view, Some("acme:core")).map(|ws| ws.leaf),
        Some("generic:/src/app".into())
    );
    assert_eq!(current_workspace_leaf(&view, Some("acme:ops")), None);
    assert_eq!(current_workspace_leaf(&view, None), None);
}
