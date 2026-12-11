// SPDX-License-Identifier: MIT
//! The rename rewrite's tests: each ref form, a folder, closed entries, pins, a person's write
//! that races it, the team-folder rule, the flag-off rule and the older Notes tile's exact key.

use super::*;
use crate::domain::Principal;
use crate::groups::shape::{Axis, ClosedEntry, OwnerKind, SavedNode};
use crate::groups::store::{Change, StoreWrite};
use std::collections::BTreeMap;
use tempfile::tempdir;

const ORG: &str = "acme";

fn store(home: &Path, tiles: bool) -> GroupStore {
    GroupStore::at(home, &Principal::from(42u64), ORG, tiles).unwrap()
}

fn leaf(id: &str) -> SavedNode {
    SavedNode::Leaf {
        id: id.into(),
        workspace_id: id.into(),
        tabs: vec![],
        active: String::new(),
    }
}

fn row(ids: &[&str]) -> SavedNode {
    SavedNode::Split {
        axis: Axis::Row,
        children: ids.iter().map(|id| leaf(id)).collect(),
        sizes: vec![100.0 / ids.len() as f64; ids.len()],
    }
}

fn put(root: SavedNode) -> Change {
    Change::Put {
        owner: OwnerKind::Group,
        root: Some(root),
    }
}

fn place(org: &str, team: &str, path: &str) -> DocPlace {
    DocPlace {
        org: org.into(),
        team: team.into(),
        path: path.into(),
    }
}

fn moved(from: &str, to: &str) -> RefRewrite {
    RefRewrite::Path {
        from: place(ORG, "core", from),
        to: place(ORG, "core", to),
    }
}

fn team(old: &str, new: &str) -> RefRewrite {
    RefRewrite::Team {
        org: ORG.into(),
        org_root: PathBuf::from("/home/me/acme"),
        old: old.into(),
        new: new.into(),
    }
}

fn leaves_of(s: &GroupStore, id: &str) -> Vec<String> {
    fn walk(node: &SavedNode, out: &mut Vec<String>) {
        match node {
            SavedNode::Leaf { id, .. } => out.push(id.clone()),
            SavedNode::Split { children, .. } => children.iter().for_each(|c| walk(c, out)),
        }
    }
    let mut out = vec![];
    if let Some(root) = &s.load(id).unwrap().file.root {
        walk(root, &mut out);
    }
    out
}

/// Every file under `root` with its bytes.
fn snapshot(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut seen = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(at) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&at) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else {
                seen.insert(path.clone(), std::fs::read(&path).unwrap_or_default());
            }
        }
    }
    seen
}

/// A person's write from window `main` on `base_rev`.
fn person(base_rev: u64, ops: &[serde_json::Value]) -> StoreWrite {
    StoreWrite {
        writer: Writer::Person {
            window: "main".into(),
        },
        base_rev,
        owner: OwnerKind::Group,
        ops: ops
            .iter()
            .map(|op| crate::groups::ops::parse_op(op).unwrap())
            .collect(),
    }
}

/// A closed tile's entry as a window sends it with its close.
fn closed_tile(tile_key: &str, tabs: &[&str], active: &str) -> serde_json::Value {
    serde_json::json!({
        "kind": "tile", "tileKey": tile_key, "tabs": tabs, "active": active, "place": null
    })
}

/// A close that records its entry: the close and the remember go in one write.
fn close_and_remember(leaf_id: &str, entry: &serde_json::Value) -> [serde_json::Value; 2] {
    [
        serde_json::json!({"op": "close", "leafId": leaf_id}),
        serde_json::json!({"op": "remember", "entry": entry}),
    ]
}

// 2.1 each ref form.

#[test]
fn a_move_rewrites_the_doc_at_the_old_path_and_nothing_else() {
    let rewrite = moved("notes/plan.md", "notes/done/plan.md");
    let rows: [(&str, Option<&str>); 9] = [
        (
            "doc:acme:core/notes/plan.md",
            Some("doc:acme:core/notes/done/plan.md"),
        ),
        ("doc:acme:core/notes/plan.md.bak", None),
        ("doc:acme:core/notes/plan", None),
        ("doc:acme:other/notes/plan.md", None),
        ("doc:beta:core/notes/plan.md", None),
        ("agent:acme:core/notes", None),
        ("story-page:DEMO-63", None),
        ("diff:context:ctx-demo", None),
        ("ws-1", None),
    ];
    for (leaf, want) in rows {
        assert_eq!(rewrite_ref(leaf, &rewrite).as_deref(), want, "{leaf}");
    }
}

#[test]
fn a_folder_move_rewrites_every_doc_under_it() {
    let rewrite = moved("notes", "archive/notes");
    assert_eq!(
        rewrite_ref("doc:acme:core/notes/a/b.md", &rewrite).as_deref(),
        Some("doc:acme:core/archive/notes/a/b.md")
    );
    assert_eq!(
        rewrite_ref("doc:acme:core/notes", &rewrite).as_deref(),
        Some("doc:acme:core/archive/notes")
    );
    assert_eq!(rewrite_ref("doc:acme:core/notes-old/a.md", &rewrite), None);
}

#[test]
fn a_move_to_another_team_or_org_carries_both() {
    let rewrite = RefRewrite::Path {
        from: place(ORG, "core", "notes/a.md"),
        to: place("beta/ctx", "web", "a.md"),
    };
    assert_eq!(
        rewrite_ref("doc:acme:core/notes/a.md", &rewrite).as_deref(),
        Some("doc:beta/ctx:web/a.md")
    );
}

#[test]
fn a_team_rename_rewrites_the_teams_agent_doc_and_dashboard_refs() {
    let rewrite = team("old", "new");
    let rows: [(&str, Option<&str>); 12] = [
        ("agent:acme:old/lead", Some("agent:acme:new/lead")),
        ("doc:acme:old/notes/a.md", Some("doc:acme:new/notes/a.md")),
        (
            "dashboard:team:acme:old/board",
            Some("dashboard:team:acme:new/board"),
        ),
        ("agent:acme:old-2/lead", None),
        ("doc:acme:other/old/a.md", None),
        ("agent:beta:old/lead", None),
        ("story-page:DEMO-63", None),
        ("diff:context:ctx-demo", None),
        ("notes:scratch", None),
        ("ws-old", None),
        ("generic:/home/other/old/content/a", None),
        (
            "generic:/home/me/acme/old/repos/app",
            Some("generic:/home/me/acme/new/repos/app"),
        ),
    ];
    for (leaf, want) in rows {
        assert_eq!(rewrite_ref(leaf, &rewrite).as_deref(), want, "{leaf}");
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureRow {
    name: String,
    path: String,
    old_name: String,
    new_name: String,
    expected: String,
}

#[derive(serde::Deserialize)]
struct Fixture {
    rows: Vec<FixtureRow>,
}

/// A path ref under the org's folder follows the one team-folder rule, row for row.
#[test]
fn a_path_ref_follows_every_team_folder_fixture_row() {
    let fixture: Fixture =
        serde_json::from_str(include_str!("../windows/fixtures/team-rekey.json")).unwrap();
    let mut ran = 0;
    for row in fixture.rows {
        if !row.path.starts_with("/home/me/") {
            continue;
        }
        let rewrite = RefRewrite::Team {
            org: ORG.into(),
            org_root: PathBuf::from("/home/me"),
            old: row.old_name.clone(),
            new: row.new_name.clone(),
        };
        for prefix in ["generic:", "integration:"] {
            let want = (row.expected != row.path).then(|| format!("{prefix}{}", row.expected));
            assert_eq!(
                rewrite_ref(&format!("{prefix}{}", row.path), &rewrite),
                want,
                "row {}",
                row.name
            );
        }
        ran += 1;
    }
    assert!(ran >= 8, "{ran} rows");
}

// 2.1 the store: one write per file, closed entries, pins.

#[test]
fn a_rename_rewrites_each_group_that_names_it_once() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.commit(
        "main",
        0,
        put(row(&["doc:acme:core/notes/plan.md", "agent:acme:core/dev"])),
    )
    .unwrap();
    s.commit("other", 0, put(leaf("notes:scratch"))).unwrap();
    let other = std::fs::read(snapshot_path(home.path(), "other")).unwrap();

    let done = s.rewrite_refs(&moved("notes/plan.md", "plan.md")).unwrap();
    assert_eq!(done.files, vec![("main".to_string(), 2)]);
    assert!(done.skipped.is_empty());
    assert_eq!(
        leaves_of(&s, "main"),
        ["doc:acme:core/plan.md", "agent:acme:core/dev"]
    );
    assert_eq!(
        std::fs::read(snapshot_path(home.path(), "other")).unwrap(),
        other
    );

    let again = s.rewrite_refs(&moved("notes/plan.md", "plan.md")).unwrap();
    assert!(again.files.is_empty());
    assert_eq!(s.load("main").unwrap().file.rev, 2);
}

fn snapshot_path(home: &Path, id: &str) -> PathBuf {
    snapshot(home)
        .into_keys()
        .find(|path| path.ends_with(format!("config/groups/{id}.json")))
        .unwrap()
}

#[test]
fn a_rename_rewrites_a_tiles_tabs_and_its_closed_entries() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    let tabbed = SavedNode::Leaf {
        id: "ws-1".into(),
        workspace_id: "ws-1".into(),
        tabs: vec!["ws-1".into(), "doc:acme:core/notes/a.md".into()],
        active: "doc:acme:core/notes/a.md".into(),
    };
    s.commit(
        "main",
        0,
        put(SavedNode::Split {
            axis: Axis::Row,
            children: vec![tabbed, leaf("doc:acme:core/notes/x.md"), leaf("ws-2")],
            sizes: vec![40.0, 30.0, 30.0],
        }),
    )
    .unwrap();
    let x = "doc:acme:core/notes/x.md";
    s.write(
        "main",
        person(1, &close_and_remember(x, &closed_tile(x, &[x], x))),
    )
    .unwrap();
    assert_eq!(s.load("main").unwrap().file.closed.len(), 1);

    s.rewrite_refs(&moved("notes", "kept")).unwrap();
    let file = s.load("main").unwrap().file;
    let SavedNode::Split { children, .. } = file.root.unwrap() else {
        panic!("a split");
    };
    assert_eq!(
        children[0],
        SavedNode::Leaf {
            id: "ws-1".into(),
            workspace_id: "ws-1".into(),
            tabs: vec!["ws-1".into(), "doc:acme:core/kept/a.md".into()],
            active: "doc:acme:core/kept/a.md".into(),
        }
    );
    let closed_keys: Vec<&str> = file
        .closed
        .iter()
        .map(|entry| match entry {
            ClosedEntry::Tile { tile_key, .. } | ClosedEntry::Tab { tile_key, .. } => {
                tile_key.as_str()
            }
        })
        .collect();
    assert_eq!(closed_keys, ["doc:acme:core/kept/x.md"]);
}

/// A closed tile whose two tabs a rename maps onto one ref keeps one copy, not neither.
#[test]
fn a_closed_tiles_tabs_renamed_onto_one_keep_the_entry() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    let tabbed = SavedNode::Leaf {
        id: "doc:acme:core/a.md".into(),
        workspace_id: "doc:acme:core/a.md".into(),
        tabs: vec!["doc:acme:core/a.md".into(), "doc:acme:core/b.md".into()],
        active: "doc:acme:core/a.md".into(),
    };
    s.commit(
        "main",
        0,
        put(SavedNode::Split {
            axis: Axis::Row,
            children: vec![tabbed, leaf("ws-2")],
            sizes: vec![50.0, 50.0],
        }),
    )
    .unwrap();
    let (a, b) = ("doc:acme:core/a.md", "doc:acme:core/b.md");
    s.write(
        "main",
        person(1, &close_and_remember(a, &closed_tile(a, &[a, b], a))),
    )
    .unwrap();
    assert_eq!(s.load("main").unwrap().file.closed.len(), 1);

    s.rewrite_refs(&moved("a.md", "b.md")).unwrap();
    let file = s.load("main").unwrap().file;
    assert_eq!(file.closed.len(), 1, "the closed tile is kept");
    let ClosedEntry::Tile {
        tile_key,
        tabs,
        active,
        ..
    } = &file.closed[0]
    else {
        panic!("a closed tile");
    };
    assert_eq!(tile_key, "doc:acme:core/b.md");
    assert_eq!(tabs, &["doc:acme:core/b.md".to_string()]);
    assert_eq!(active, "doc:acme:core/b.md");
}

#[test]
fn a_rename_rewrites_a_windows_pins_and_keeps_the_rest() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    let pins = vec!["agent:acme:old/lead".to_string(), "tab_7F3e".to_string()];
    s.set_window_pins("main", pins).unwrap();
    s.set_window_pins("second", vec!["agent:acme:core/dev".into()])
        .unwrap();

    let done = s.rewrite_refs(&team("old", "new")).unwrap();
    assert!(done.pins);
    assert_eq!(
        s.window_pins("main").unwrap(),
        ["agent:acme:new/lead", "tab_7F3e"]
    );
    assert_eq!(s.window_pins("second").unwrap(), ["agent:acme:core/dev"]);
    assert!(!s.rewrite_refs(&team("old", "new")).unwrap().pins);
}

fn notes_tile(to: &str) -> RefRewrite {
    RefRewrite::Exact {
        from: NOTES_TILE_KEY.into(),
        to: format!("notes:{to}"),
    }
}

/// The older Notes tile follows the note it showed: as a tab and the active tab of one group, and
/// as another group's closed entry. The window's Notes pin is the app's button and keeps its key,
/// a key that only starts like it is left alone, and a second run writes nothing.
#[test]
fn the_older_notes_tile_follows_its_note_and_the_pin_stays() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    let old = NOTES_TILE_KEY;
    let tabbed = SavedNode::Leaf {
        id: "ws-1".into(),
        workspace_id: "ws-1".into(),
        tabs: vec!["ws-1".into(), old.into(), "notes:scratch-copy".into()],
        active: old.into(),
    };
    s.commit(
        "main",
        0,
        put(SavedNode::Split {
            axis: Axis::Row,
            children: vec![tabbed, leaf("ws-2")],
            sizes: vec![50.0, 50.0],
        }),
    )
    .unwrap();
    s.commit("side", 0, put(row(&["ws-3", old]))).unwrap();
    s.write(
        "side",
        person(1, &close_and_remember(old, &closed_tile(old, &[old], old))),
    )
    .unwrap();
    s.set_window_pins("main", vec!["inbox:acme".into(), old.into()])
        .unwrap();

    let done = s.rewrite_refs(&notes_tile("0a1b-2c")).unwrap();
    let mut wrote: Vec<&str> = done.files.iter().map(|(id, _)| id.as_str()).collect();
    wrote.sort_unstable();
    assert_eq!(wrote, ["main", "side"]);
    assert!(!done.pins);

    let SavedNode::Split { children, .. } = s.load("main").unwrap().file.root.unwrap() else {
        panic!("a split");
    };
    assert_eq!(
        children[0],
        SavedNode::Leaf {
            id: "ws-1".into(),
            workspace_id: "ws-1".into(),
            tabs: vec![
                "ws-1".into(),
                "notes:0a1b-2c".into(),
                "notes:scratch-copy".into()
            ],
            active: "notes:0a1b-2c".into(),
        }
    );
    let closed: Vec<String> = s
        .load("side")
        .unwrap()
        .file
        .closed
        .iter()
        .map(|entry| match entry {
            ClosedEntry::Tile { tile_key, .. } | ClosedEntry::Tab { tile_key, .. } => {
                tile_key.clone()
            }
        })
        .collect();
    assert_eq!(closed, ["notes:0a1b-2c"]);
    assert_eq!(s.window_pins("main").unwrap(), ["inbox:acme", old]);

    let again = s.rewrite_refs(&notes_tile("0a1b-2c")).unwrap();
    assert!(again.files.is_empty() && again.skipped.is_empty() && !again.pins);
}

/// The older Notes tile following its note rewrites group files only: every note file beside them
/// (`notes/{id}.md`, the index and the history markers) is byte-identical afterwards.
#[test]
fn the_older_notes_tile_follows_without_touching_a_note_file() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.commit("main", 0, put(row(&["ws-1", NOTES_TILE_KEY])))
        .unwrap();
    // The notes folder sits beside `config/` in the same private scratch folder.
    let scratch = snapshot_path(home.path(), "main")
        .ancestors()
        .nth(3)
        .unwrap()
        .to_path_buf();
    let notes = scratch.join("notes");
    std::fs::create_dir_all(&notes).unwrap();
    std::fs::write(
        notes.join("0a1b-2c.md"),
        "---\ntitle: Kept\n---\n# Kept\n\nnotes:scratch\n",
    )
    .unwrap();
    std::fs::write(notes.join("index.json"), b"{\"notes\":[]}").unwrap();
    std::fs::write(notes.join(".records-v1"), b"").unwrap();
    let outside_groups = |all: BTreeMap<PathBuf, Vec<u8>>| -> BTreeMap<PathBuf, Vec<u8>> {
        all.into_iter()
            .filter(|(path, _)| !path.to_string_lossy().contains("config/groups"))
            .collect()
    };
    let before = outside_groups(snapshot(home.path()));
    for name in ["0a1b-2c.md", "index.json", ".records-v1"] {
        assert!(before.contains_key(&notes.join(name)), "{name}");
    }

    let done = s.rewrite_refs(&notes_tile("0a1b-2c")).unwrap();
    assert_eq!(done.files.len(), 1);
    assert_eq!(leaves_of(&s, "main"), ["ws-1", "notes:0a1b-2c"]);
    assert_eq!(outside_groups(snapshot(home.path())), before);
}

#[test]
fn one_exact_key_rewrites_only_that_key() {
    let rewrite = notes_tile("ff");
    assert_eq!(
        rewrite_ref("notes:scratch", &rewrite).as_deref(),
        Some("notes:ff")
    );
    for kept in [
        "notes:scratch-copy",
        "notes:ff",
        "doc:acme:core/notes:scratch",
        "",
    ] {
        assert_eq!(rewrite_ref(kept, &rewrite), None, "{kept}");
    }
}

/// A rename onto a ref the window already pins leaves one pin.
#[test]
fn a_pin_renamed_onto_one_already_held_is_dropped() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    let pins = vec![
        "doc:acme:core/a.md".to_string(),
        "doc:acme:core/b.md".to_string(),
    ];
    s.set_window_pins("main", pins).unwrap();
    s.rewrite_refs(&moved("a.md", "b.md")).unwrap();
    assert_eq!(s.window_pins("main").unwrap(), ["doc:acme:core/b.md"]);
}

// 2.2 a person's write that races the rewrite loses nothing (INV-3).

#[test]
fn a_persons_write_on_the_base_before_a_rename_is_rebased_across_it() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    let place_one = |id: &str| [serde_json::json!({"op": "place", "leafId": id})];
    s.write("main", person(0, &place_one("doc:acme:core/a.md")))
        .unwrap();
    let done = s.rewrite_refs(&moved("a.md", "b.md")).unwrap();
    assert_eq!(done.files, vec![("main".to_string(), 2)]);

    let placed = s
        .write("main", person(1, &place_one("agent:acme:core/dev")))
        .unwrap();
    assert_eq!(placed.rev, 3);
    assert_eq!(
        leaves_of(&s, "main"),
        ["doc:acme:core/b.md", "agent:acme:core/dev"]
    );
}

/// A person's op on the renamed tile itself, sent on the base before the rename, acts on the
/// tile under its new ref: the rename's pairs map the rebased op.
#[test]
fn a_persons_op_on_the_renamed_tile_on_the_old_base_follows_the_rename() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.commit("main", 0, put(row(&["doc:acme:core/a.md", "ws-2"])))
        .unwrap();
    s.rewrite_refs(&moved("a.md", "b.md")).unwrap();

    // Closing the old ref on base 1 closes the renamed tile and remembers it under its new ref.
    let a = "doc:acme:core/a.md";
    let placed = s
        .write(
            "main",
            person(1, &close_and_remember(a, &closed_tile(a, &[a], a))),
        )
        .unwrap();
    assert_eq!(placed.rev, 3);
    assert_eq!(placed.keys, ["doc:acme:core/b.md"]);
    assert_eq!(leaves_of(&s, "main"), ["ws-2"]);
    let file = s.load("main").unwrap().file;
    let ClosedEntry::Tile { tile_key, .. } = &file.closed[0] else {
        panic!("a closed tile");
    };
    assert_eq!(tile_key, "doc:acme:core/b.md");
}

#[test]
fn a_persons_split_and_swap_on_the_old_base_follow_the_rename() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.commit("main", 0, put(row(&["doc:acme:core/a.md", "ws-2"])))
        .unwrap();
    s.rewrite_refs(&moved("a.md", "b.md")).unwrap();

    let swap = serde_json::json!({"op": "swap", "a": "doc:acme:core/a.md", "b": "ws-2"});
    s.write("main", person(1, &[swap])).unwrap();
    assert_eq!(leaves_of(&s, "main"), ["ws-2", "doc:acme:core/b.md"]);
    // A second op on the same old base still follows: the history holds the rename.
    let split = serde_json::json!({
        "op": "splitAt", "targetLeafId": "doc:acme:core/a.md",
        "axis": "row", "side": "after", "leafId": "ws-3"
    });
    s.write("main", person(1, &[split])).unwrap();
    assert_eq!(
        leaves_of(&s, "main"),
        ["ws-2", "doc:acme:core/b.md", "ws-3"]
    );
}

/// Two renames since the base, a to b then b to c: the op reaches c.
#[test]
fn a_persons_op_follows_a_chain_of_renames() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.commit("main", 0, put(row(&["doc:acme:core/a.md", "ws-2"])))
        .unwrap();
    s.rewrite_refs(&moved("a.md", "b.md")).unwrap();
    s.rewrite_refs(&moved("b.md", "c.md")).unwrap();

    let close = serde_json::json!({"op": "close", "leafId": "doc:acme:core/a.md"});
    let placed = s.write("main", person(1, &[close])).unwrap();
    assert_eq!(placed.rev, 4);
    assert_eq!(placed.keys, ["doc:acme:core/c.md"]);
    assert_eq!(leaves_of(&s, "main"), ["ws-2"]);
}

#[test]
fn a_persons_move_onto_and_replace_of_the_renamed_tile_follow_the_rename() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.commit("main", 0, put(row(&["doc:acme:core/a.md", "ws-2", "ws-3"])))
        .unwrap();
    s.rewrite_refs(&moved("a.md", "b.md")).unwrap();

    let onto = serde_json::json!({
        "op": "move", "leafId": "ws-3",
        "target": {"targetWorkspaceId": "doc:acme:core/a.md", "axis": "row", "side": "before"}
    });
    s.write("main", person(1, &[onto])).unwrap();
    assert_eq!(
        leaves_of(&s, "main"),
        ["ws-3", "doc:acme:core/b.md", "ws-2"]
    );

    let replace = serde_json::json!({"op": "replace", "from": "doc:acme:core/a.md", "to": "ws-4"});
    s.write("main", person(1, &[replace])).unwrap();
    assert_eq!(leaves_of(&s, "main"), ["ws-3", "ws-4", "ws-2"]);
}

/// A forget or a reopen of a closed entry, sent on the base before a rename that renamed it,
/// matches the entry as the rename stored it, two of its tabs collapsed onto one included.
#[test]
fn a_persons_forget_and_reopen_on_the_old_base_match_the_renamed_entry() {
    let (a, b) = ("doc:acme:core/a.md", "doc:acme:core/b.md");
    let collapsed = closed_tile(a, &[a, b], a);
    let single = closed_tile(a, &[a], a);
    for (entry, op) in [
        (&collapsed, "forget"),
        (&single, "forget"),
        (&single, "reopen"),
    ] {
        let home = tempdir().unwrap();
        let s = store(home.path(), true);
        s.commit("main", 0, put(row(&[a, "ws-2"]))).unwrap();
        s.write("main", person(1, &close_and_remember(a, entry)))
            .unwrap();
        s.rewrite_refs(&moved("a.md", "b.md")).unwrap();
        assert_eq!(s.load("main").unwrap().file.closed.len(), 1, "{op} {entry}");

        let sent = match op {
            "forget" => serde_json::json!({"op": "forget", "entry": entry}),
            _ => serde_json::json!({"op": "reopen", "entry": entry, "leafId": a}),
        };
        s.write("main", person(2, &[sent])).unwrap();
        let file = s.load("main").unwrap().file;
        assert!(file.closed.is_empty(), "{op} {entry}");
        let want: &[&str] = if op == "reopen" {
            &["ws-2", b]
        } else {
            &["ws-2"]
        };
        assert_eq!(leaves_of(&s, "main"), want, "{op} {entry}");
    }
}

/// A remember of a closed tile whose two tabs a rename since collapsed onto one stores the
/// collapsed entry, valid and reopenable.
#[test]
fn a_persons_remember_on_the_old_base_stores_a_collapsed_entry_valid() {
    let (a, b) = ("doc:acme:core/a.md", "doc:acme:core/b.md");
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.commit("main", 0, put(row(&[a, "ws-2"]))).unwrap();
    s.rewrite_refs(&moved("a.md", "b.md")).unwrap();

    s.write(
        "main",
        person(1, &close_and_remember(a, &closed_tile(a, &[a, b], a))),
    )
    .unwrap();
    let file = s.load("main").unwrap().file;
    assert_eq!(file.closed.len(), 1);
    let ClosedEntry::Tile { tile_key, tabs, .. } = &file.closed[0] else {
        panic!("a closed tile");
    };
    assert_eq!(tile_key, b);
    assert_eq!(tabs, &[b.to_string()]);
}

#[test]
fn an_unreadable_group_is_skipped_and_kept() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.commit("main", 0, put(leaf("doc:acme:core/a.md")))
        .unwrap();
    s.commit("bad", 0, put(leaf("doc:acme:core/a.md"))).unwrap();
    let bad = snapshot_path(home.path(), "bad");
    std::fs::write(&bad, b"{ not json").unwrap();

    let done = s.rewrite_refs(&moved("a.md", "b.md")).unwrap();
    assert_eq!(done.files, vec![("main".to_string(), 2)]);
    assert_eq!(done.skipped.len(), 1);
    assert_eq!(done.skipped[0].0, "bad");
    assert_eq!(std::fs::read(&bad).unwrap(), b"{ not json");
}

// 1.6 the flag off.

#[test]
fn with_the_flag_off_a_rename_reads_and_writes_nothing() {
    let home = tempdir().unwrap();
    store(home.path(), true)
        .commit("main", 0, put(leaf("doc:acme:core/a.md")))
        .unwrap();
    store(home.path(), true)
        .set_window_pins("main", vec!["doc:acme:core/a.md".into()])
        .unwrap();
    let before = snapshot(home.path());
    assert_eq!(
        store(home.path(), false).rewrite_refs(&moved("a.md", "b.md")),
        Err(StoreError::TilesOff)
    );
    assert_eq!(snapshot(home.path()), before);
}

/// The team rule reads only the part under the org's folder: a folder whose own path holds the
/// old team name and a team folder is never rewritten, and a path outside the folder is left.
#[test]
fn a_team_rename_reads_path_refs_only_under_the_orgs_folder() {
    let rewrite = RefRewrite::Team {
        org: ORG.into(),
        org_root: PathBuf::from("/srv/old/content/acme"),
        old: "old".into(),
        new: "new".into(),
    };
    let rows: [(&str, Option<&str>); 4] = [
        (
            "generic:/srv/old/content/acme/old/repos/app",
            Some("generic:/srv/old/content/acme/new/repos/app"),
        ),
        ("generic:/srv/old/content/acme/other/content/a", None),
        ("generic:/srv/old/content/acme-2/old/content/a", None),
        ("integration:/srv/old/content/b", None),
    ];
    for (leaf, want) in rows {
        assert_eq!(rewrite_ref(leaf, &rewrite).as_deref(), want, "{leaf}");
    }
}

/// A rename that rewrote pins tells every window, naming the org, so each reloads its pins; a
/// rename that rewrote none tells no window.
#[test]
fn a_pins_rewrite_is_published_with_its_org() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.set_window_pins("main", vec!["agent:acme:old/lead".into()])
        .unwrap();
    let app = tauri::test::mock_app();
    let (send, receive) = std::sync::mpsc::channel();
    tauri::Listener::listen(app.handle(), PINS_CHANGED_EVENT, move |e| {
        let _ = send.send(serde_json::from_str::<serde_json::Value>(e.payload()).unwrap());
    });
    let wait = std::time::Duration::from_secs(3);

    assert!(rewrite_and_publish(app.handle(), &s, &team("old", "new")).unwrap());
    assert_eq!(
        receive.recv_timeout(wait).unwrap(),
        serde_json::json!({ "org": ORG })
    );

    assert!(rewrite_and_publish(app.handle(), &s, &team("old", "new")).unwrap());
    assert!(receive.recv_timeout(wait).is_err());
}
