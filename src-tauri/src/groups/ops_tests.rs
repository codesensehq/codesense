// SPDX-License-Identifier: MIT
//! The kit ops' table (`tests/fixtures/kit-ops.json`), read here and by the Vitest of
//! `apply-kit-op.ts`: every op's shape, what every op does to a tree and to a file's closed list.

use super::*;
use serde::Deserialize;

#[derive(Deserialize)]
struct ShapeRow {
    name: String,
    op: Value,
    valid: bool,
}

#[derive(Deserialize)]
struct ApplyRow {
    name: String,
    before: Option<SavedNode>,
    op: Value,
    #[serde(default)]
    after: Option<SavedNode>,
    #[serde(default)]
    fails: bool,
}

#[derive(Deserialize)]
struct ClosedRow {
    name: String,
    before: Vec<ClosedEntry>,
    op: Value,
    after: Vec<ClosedEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    shapes: Vec<ShapeRow>,
    apply: Vec<ApplyRow>,
    closed: Vec<ClosedRow>,
    closed_kept: usize,
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!("../../../tests/fixtures/kit-ops.json")).unwrap()
}

/// Two trees equal but for float noise in their sizes.
fn same_tree(a: &Option<SavedNode>, b: &Option<SavedNode>) -> bool {
    fn same(a: &SavedNode, b: &SavedNode) -> bool {
        match (a, b) {
            (SavedNode::Leaf { .. }, SavedNode::Leaf { .. }) => a == b,
            (
                SavedNode::Split {
                    axis: ax,
                    children: ac,
                    sizes: as_,
                },
                SavedNode::Split {
                    axis: bx,
                    children: bc,
                    sizes: bs,
                },
            ) => {
                ax == bx
                    && same_sizes(as_, bs)
                    && ac.len() == bc.len()
                    && ac.iter().zip(bc).all(|(x, y)| same(x, y))
            }
            _ => false,
        }
    }
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => same(a, b),
        _ => false,
    }
}

#[test]
fn every_shape_row_is_accepted_or_refused_as_listed() {
    let rows = fixture().shapes;
    let kinds = [
        "place",
        "splitAt",
        "move",
        "close",
        "closeToNeighbour",
        "resize",
        "swap",
        "evenOut",
        "replace",
        "pin",
        "unpin",
        "remember",
        "forget",
        "reopen",
        "tabs",
    ];
    for kind in kinds {
        assert!(
            rows.iter().any(|r| r.valid && r.op["op"] == kind),
            "the table accepts a {kind} op"
        );
    }
    for row in rows {
        let parsed = parse_op(&row.op);
        assert_eq!(parsed.is_ok(), row.valid, "{}: {parsed:?}", row.name);
    }
}

#[test]
fn every_apply_row_leaves_the_tree_the_kit_leaves() {
    let rows = fixture().apply;
    assert!(
        rows.len() >= 30,
        "the table holds a row per op and per failure"
    );
    for row in rows {
        let op = parse_op(&row.op).unwrap_or_else(|e| panic!("{}: {e}", row.name));
        let result = apply(row.before.clone(), &op);
        if row.fails {
            assert!(result.is_err(), "{} fails: {result:?}", row.name);
        } else {
            let after = result.unwrap_or_else(|e| panic!("{}: {e:?}", row.name));
            assert!(
                same_tree(&after, &row.after),
                "{}: {after:?} != {:?}",
                row.name,
                row.after
            );
        }
    }
}

fn op(value: Value) -> KitOp {
    parse_op(&value).unwrap()
}

fn tree() -> SavedNode {
    serde_json::from_value(serde_json::json!({
        "kind": "split", "axis": "row", "sizes": [40, 60], "children": [
            {"kind": "leaf", "id": "ws-a", "workspaceId": "ws-a"},
            {"kind": "split", "axis": "column", "sizes": [30, 70], "children": [
                {"kind": "leaf", "id": "ws-b", "workspaceId": "ws-b"},
                {"kind": "leaf", "id": "ws-c", "workspaceId": "ws-c"}
            ]}
        ]
    }))
    .unwrap()
}

/// A resize or an even-out touches every leaf under its split; the other ops the leaves they
/// name. A failed op reports the same keys.
#[test]
fn an_op_touches_the_keys_it_names_or_the_leaves_under_its_split() {
    let root = Some(tree());
    let keys = |value| touched_keys(root.as_ref(), &op(value));
    assert_eq!(
        keys(serde_json::json!({"op": "resize", "path": [1], "sizes": [1, 1]})),
        ["ws-b", "ws-c"]
    );
    assert_eq!(
        keys(serde_json::json!({"op": "evenOut"})),
        ["ws-a", "ws-b", "ws-c"]
    );
    assert_eq!(
        keys(serde_json::json!({"op": "swap", "a": "ws-a", "b": "ws-c"})),
        ["ws-a", "ws-c"]
    );
    assert_eq!(
        keys(serde_json::json!({"op": "move", "leafId": "ws-a",
            "target": {"targetWorkspaceId": "ws-b", "axis": "row", "side": "after"}})),
        ["ws-a", "ws-b"]
    );
    let failed = apply(
        root.clone(),
        &op(serde_json::json!({"op": "swap", "a": "ws-a", "b": "ws-x"})),
    );
    assert_eq!(
        failed,
        Err(OpFailed {
            keys: vec!["ws-a".into(), "ws-x".into()]
        })
    );
}

/// A JSON index written as `1.0` reads as the index 1, as it does in TS.
#[test]
fn a_whole_float_index_is_an_index() {
    assert_eq!(
        op(serde_json::json!({"op": "evenOut", "path": [1.0]})),
        KitOp::EvenOut {
            path: Some(vec![1])
        }
    );
}

fn tabbed(id: &str, tabs: &[&str], active: &str) -> SavedNode {
    SavedNode::Leaf {
        id: id.into(),
        workspace_id: id.into(),
        tabs: tabs.iter().map(|tab| tab.to_string()).collect(),
        active: active.into(),
    }
}

/// `tree()` with `ws-a` holding three tabs and showing the story page.
fn tabbed_tree() -> SavedNode {
    let SavedNode::Split {
        axis,
        mut children,
        sizes,
    } = tree()
    else {
        unreachable!()
    };
    children[0] = tabbed(
        "ws-a",
        &["ws-a", "story-page:DEMO-63", "notes:scratch"],
        "story-page:DEMO-63",
    );
    SavedNode::Split {
        axis,
        children,
        sizes,
    }
}

/// The leaf `id` names in `root`, with its tabs.
fn leaf_in(root: &Option<SavedNode>, id: &str) -> Option<SavedNode> {
    leaf_node(root.as_ref()?, id)
}

/// A moved, swapped or replaced tile keeps its tabs and the one it shows.
#[test]
fn a_tabbed_tile_keeps_its_tabs_through_move_swap_and_replace() {
    let tabs = tabbed(
        "ws-a",
        &["ws-a", "story-page:DEMO-63", "notes:scratch"],
        "story-page:DEMO-63",
    );
    let run = |value| apply(Some(tabbed_tree()), &op(value)).unwrap();

    let moved = run(serde_json::json!({"op": "move", "leafId": "ws-a",
        "target": {"targetWorkspaceId": "ws-c", "axis": "row", "side": "after"}}));
    assert_eq!(leaf_in(&moved, "ws-a"), Some(tabs.clone()));

    let swapped = run(serde_json::json!({"op": "swap", "a": "ws-a", "b": "ws-c"}));
    assert_eq!(leaf_in(&swapped, "ws-a"), Some(tabs.clone()));
    assert_eq!(
        find_leaf_path(swapped.as_ref().unwrap(), "ws-a"),
        Some(vec![1, 1])
    );
    assert_eq!(leaf_in(&swapped, "ws-c"), Some(leaf("ws-c")));

    let replaced = run(serde_json::json!({"op": "replace", "from": "ws-a", "to": "ws-d"}));
    assert_eq!(
        leaf_in(&replaced, "ws-d"),
        Some(tabbed(
            "ws-d",
            &["ws-d", "story-page:DEMO-63", "notes:scratch"],
            "story-page:DEMO-63",
        ))
    );
    // Replacing the shown tab shows its replacement.
    let SavedNode::Split { mut children, .. } = tabbed_tree() else {
        unreachable!()
    };
    children[0] = tabbed("ws-a", &["ws-a", "notes:scratch"], "ws-a");
    let shown = apply(
        Some(split_of(children)),
        &op(serde_json::json!({"op": "replace", "from": "ws-a", "to": "ws-d"})),
    )
    .unwrap();
    assert_eq!(
        leaf_in(&shown, "ws-d"),
        Some(tabbed("ws-d", &["ws-d", "notes:scratch"], "ws-d"))
    );
}

/// A tabs op sets one leaf's tabs and the one it shows, and none puts back the one tab; it touches
/// that leaf alone, and does nothing when the leaf or the tree is gone, as a close does.
#[test]
fn a_tabs_op_sets_one_leafs_tabs_and_the_one_it_shows() {
    let set = op(serde_json::json!({"op": "tabs", "leafId": "ws-b",
        "tabs": ["ws-b", "story-page:DEMO-63", "notes:scratch"], "active": "notes:scratch"}));
    let after = apply(Some(tree()), &set).unwrap();
    assert_eq!(
        leaf_in(&after, "ws-b"),
        Some(tabbed(
            "ws-b",
            &["ws-b", "story-page:DEMO-63", "notes:scratch"],
            "notes:scratch",
        ))
    );
    assert_eq!(leaf_in(&after, "ws-a"), Some(leaf("ws-a")));
    assert_eq!(leaf_in(&after, "ws-c"), Some(leaf("ws-c")));
    assert_eq!(touched_keys(Some(&tree()), &set), ["ws-b"]);

    let cleared = apply(
        after,
        &op(serde_json::json!({"op": "tabs", "leafId": "ws-b", "tabs": [], "active": ""})),
    )
    .unwrap();
    assert!(same_tree(&cleared, &Some(tree())), "{cleared:?}");

    let gone = op(serde_json::json!({"op": "tabs", "leafId": "ws-x",
        "tabs": ["ws-x", "notes:scratch"], "active": "ws-x"}));
    let kept = apply(Some(tree()), &gone).unwrap();
    assert!(same_tree(&kept, &Some(tree())), "{kept:?}");
    assert_eq!(apply(None, &gone), Ok(None));
}

/// Why a tab set is refused, word for word as `tabsProblem` says it.
#[test]
fn a_refused_tab_set_says_why_as_the_window_does() {
    let why = |tabs: serde_json::Value, active: &str| {
        parse_op(
            &serde_json::json!({"op": "tabs", "leafId": "ws-a", "tabs": tabs, "active": active}),
        )
        .unwrap_err()
    };
    assert_eq!(
        why(serde_json::json!("ws-a"), "ws-a"),
        "\"tabs\" is a list of tile refs"
    );
    assert_eq!(
        why(serde_json::json!(["ws-a", ""]), "ws-a"),
        "\"tabs\" is a non-empty tile ref"
    );
    assert_eq!(
        why(serde_json::json!(["ws-a", "ws-a"]), "ws-a"),
        "\"tabs\" lists each ref once"
    );
    assert_eq!(
        why(serde_json::json!(["ws-a"]), "notes:scratch"),
        "\"active\" is one of \"tabs\", or empty with none"
    );
}

fn split_of(children: Vec<SavedNode>) -> SavedNode {
    SavedNode::Split {
        axis: Axis::Row,
        children,
        sizes: vec![40.0, 60.0],
    }
}

#[test]
fn the_store_keeps_as_many_closes_as_the_window() {
    assert_eq!(CLOSED_KEPT, fixture().closed_kept);
}

fn closed_tab(n: u32) -> ClosedEntry {
    ClosedEntry::Tab {
        tile_key: "ws-a".into(),
        index: n,
        tab: format!("doc:acme:core/{n}.md"),
    }
}

fn remember(entry: &ClosedEntry) -> KitOp {
    KitOp::Remember {
        entry: entry.clone(),
    }
}

#[test]
fn remember_keeps_the_newest_closes_only() {
    let mut closed = vec![];
    for n in 0..(CLOSED_KEPT as u32 + 3) {
        apply_closed(&mut closed, &remember(&closed_tab(n)));
    }
    assert_eq!(closed.len(), CLOSED_KEPT);
    assert_eq!(closed.first(), Some(&closed_tab(3)));
    assert_eq!(closed.last(), Some(&closed_tab(CLOSED_KEPT as u32 + 2)));
}

/// A forget or a reopen drops the newest copy of the entry it names, wherever it sits, so one
/// rebased past another window's close leaves that close. One it doesn't find changes nothing.
#[test]
fn every_closed_row_leaves_the_list_the_kit_leaves() {
    let rows = fixture().closed;
    assert!(rows.len() >= 6);
    for row in rows {
        let mut closed = row.before;
        apply_closed(&mut closed, &op(row.op));
        assert_eq!(closed, row.after, "{}", row.name);
    }
}

/// What a close of a leaf would record: the leaf's tabs and shown tab (its own ref when it holds
/// none) and its place, which a reopen of that entry puts back exactly.
#[test]
fn a_closed_entry_of_a_leaf_reopens_it_where_it_was() {
    let root = tree();
    let Some(ClosedEntry::Tile {
        tile_key,
        tabs,
        active,
        place,
        ..
    }) = closed_entry_of(&root, "ws-b")
    else {
        panic!("ws-b is a leaf of the tree");
    };
    assert_eq!(
        (tile_key.as_str(), tabs, active.as_str()),
        ("ws-b", vec!["ws-b".to_string()], "ws-b")
    );
    let place = place.unwrap();
    assert_eq!(
        (place.parent, place.index, place.axis),
        (vec![1], 0, Axis::Column)
    );
    assert!(same_sizes(&place.sizes, &[30.0, 70.0]));
    assert_eq!(closed_entry_of(&root, "ws-x"), None);

    let entry = closed_entry_of(&root, "ws-b").unwrap();
    let left = apply(
        Some(root.clone()),
        &op(serde_json::json!({"op": "closeToNeighbour", "leafId": "ws-b"})),
    )
    .unwrap();
    let back = apply(
        left,
        &KitOp::Reopen {
            entry,
            leaf_id: "ws-b".into(),
        },
    )
    .unwrap();
    assert!(same_tree(&back, &Some(root)), "{back:?}");

    let tabbed = tabbed_tree();
    let Some(ClosedEntry::Tile { tabs, active, .. }) = closed_entry_of(&tabbed, "ws-a") else {
        panic!("ws-a is a leaf of the tree");
    };
    assert_eq!(tabs, ["ws-a", "story-page:DEMO-63", "notes:scratch"]);
    assert_eq!(active, "story-page:DEMO-63");
}

#[test]
fn a_root_leaf_has_no_place() {
    let root = SavedNode::Leaf {
        id: "ws-a".into(),
        workspace_id: "ws-a".into(),
        tabs: vec![],
        active: String::new(),
    };
    assert_eq!(leaf_place(&root, "ws-a"), None);
    assert!(matches!(
        closed_entry_of(&root, "ws-a"),
        Some(ClosedEntry::Tile { place: None, .. })
    ));
}
