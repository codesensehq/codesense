// SPDX-License-Identifier: MIT
//! The group store's tests: compare-and-set, repair, the version gate, the private layer, the
//! Scratch exclude and the flag-off rule.

use super::*;
use crate::groups::shape::Axis;
use std::collections::BTreeMap;
use tempfile::tempdir;

const ORG: &str = "acme/ctx";

fn me() -> Principal {
    Principal::from(42u64)
}

fn store(home: &Path, tiles: bool) -> GroupStore {
    GroupStore::at(home, &me(), ORG, tiles).unwrap()
}

fn leaf(id: &str) -> SavedNode {
    SavedNode::Leaf {
        id: id.into(),
        workspace_id: id.into(),
        tabs: vec![],
        active: String::new(),
    }
}

fn split(axis: Axis, children: Vec<SavedNode>, sizes: Vec<f64>) -> SavedNode {
    SavedNode::Split {
        axis,
        children,
        sizes,
    }
}

fn put(root: SavedNode) -> Change {
    Change::Put {
        owner: OwnerKind::Group,
        root: Some(root),
    }
}

fn file_of(home: &Path, id: &str) -> PathBuf {
    groups_dir(&scratch_space::org_space_at(home, &me(), ORG).unwrap()).join(format!("{id}.json"))
}

/// Every file under `root` with its bytes (and every folder, so a new empty one shows).
fn snapshot(root: &Path) -> BTreeMap<PathBuf, Option<Vec<u8>>> {
    let mut seen = BTreeMap::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(at) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&at) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let relative = path.strip_prefix(root).unwrap().to_path_buf();
            let meta = std::fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                seen.insert(relative, None);
                stack.push(path);
            } else {
                seen.insert(relative, Some(std::fs::read(&path).unwrap_or_default()));
            }
        }
    }
    seen
}

/// The scratch repo's status entries under a group folder.
fn group_statuses(home: &Path) -> Vec<String> {
    let repo = git2::Repository::open(scratch_space::scratch_root(home, &me())).unwrap();
    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(true);
    let statuses = repo.statuses(Some(&mut opts)).unwrap();
    statuses
        .iter()
        .filter_map(|s| s.path().map(str::to_string).ok())
        .filter(|p| p.contains("config/groups"))
        .collect()
}

// 1.1 compare-and-set at head under the one lock.

#[test]
fn a_write_on_a_stale_base_rev_is_a_conflict_that_changes_nothing() {
    let tmp = tempdir().unwrap();
    let a = store(tmp.path(), true);
    let b = store(tmp.path(), true);
    assert_eq!(a.commit("main", 0, put(leaf("ws-a"))), Ok(1));
    let before = std::fs::read(file_of(tmp.path(), "main")).unwrap();
    assert_eq!(
        b.commit("main", 0, put(leaf("ws-b"))),
        Err(StoreError::Conflict {
            current_revision: 1
        })
    );
    assert_eq!(std::fs::read(file_of(tmp.path(), "main")).unwrap(), before);
    assert_eq!(b.commit("main", 1, put(leaf("ws-b"))), Ok(2));
    assert_eq!(
        a.commit("main", 1, Change::Delete),
        Err(StoreError::Conflict {
            current_revision: 2
        })
    );
    let loaded = a.load("main").unwrap();
    assert_eq!(loaded.file.rev, 2);
    assert_eq!(loaded.file.root, Some(leaf("ws-b")));
}

/// Two writers through the public API, each retrying on a conflict: every applied write gets
/// its own `rev`, the revs are 1..=2N with none lost or reused, and the file ends at the last.
#[test]
fn concurrent_writers_are_linearizable_by_rev() {
    const EACH: usize = 25;
    let tmp = tempdir().unwrap();
    let home = tmp.path().to_path_buf();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let writers: Vec<_> = ["ws-a", "ws-b"]
        .into_iter()
        .map(|who| {
            let home = home.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                let writer = store(&home, true);
                barrier.wait();
                let mut revs = vec![];
                let mut base = 0;
                while revs.len() < EACH {
                    match writer.commit("shared", base, put(leaf(who))) {
                        Ok(rev) => {
                            revs.push(rev);
                            base = rev;
                        }
                        Err(StoreError::Conflict { current_revision }) => base = current_revision,
                        Err(e) => panic!("{who}: {e}"),
                    }
                }
                revs
            })
        })
        .collect();
    let mut all: Vec<u64> = writers
        .into_iter()
        .flat_map(|w| w.join().unwrap())
        .collect();
    all.sort_unstable();
    assert_eq!(all, (1..=(2 * EACH) as u64).collect::<Vec<_>>());
    assert_eq!(
        store(&home, true).load("shared").unwrap().file.rev,
        2 * EACH as u64
    );
}

#[test]
fn the_rev_is_read_from_the_file_so_it_carries_on_after_a_restart() {
    let tmp = tempdir().unwrap();
    assert_eq!(
        store(tmp.path(), true).commit("main", 0, put(leaf("ws-1"))),
        Ok(1)
    );
    assert_eq!(
        store(tmp.path(), true).commit("main", 1, put(leaf("ws-2"))),
        Ok(2)
    );
    let restarted = store(tmp.path(), true);
    assert_eq!(restarted.load("main").unwrap().file.rev, 2);
    assert_eq!(
        restarted.commit("main", 0, put(leaf("ws-3"))),
        Err(StoreError::Conflict {
            current_revision: 2
        })
    );
}

#[test]
fn a_recreate_continues_from_the_tombstone_so_an_old_base_rev_never_passes() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    assert_eq!(s.commit("main", 1, put(leaf("ws-2"))), Ok(2));
    assert_eq!(s.commit("main", 2, Change::Delete), Ok(3));
    let tombstone: serde_json::Value =
        serde_json::from_slice(&std::fs::read(file_of(tmp.path(), "main")).unwrap()).unwrap();
    assert_eq!(
        tombstone,
        serde_json::json!({ "version": 2, "deleted": true, "rev": 3 })
    );
    assert_eq!(s.load("main"), Err(StoreError::NotFound));
    assert!(s.list().unwrap().is_empty(), "list skips tombstones");
    assert_eq!(
        s.commit("main", 2, Change::Delete),
        Err(StoreError::NotFound)
    );
    for stale in [0, 1, 2] {
        assert_eq!(
            s.commit("main", stale, put(leaf("ws-3"))),
            Err(StoreError::Conflict {
                current_revision: 3
            }),
            "base {stale}"
        );
    }
    assert_eq!(s.commit("main", 3, put(leaf("ws-3"))), Ok(4));
    assert_eq!(s.load("main").unwrap().file.rev, 4);
    assert_eq!(
        s.commit("never", 0, Change::Delete),
        Err(StoreError::NotFound)
    );
}

// 1.2 atomic writes, repair, the version gate.

#[test]
fn a_write_killed_mid_way_leaves_the_file_whole() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    let path = file_of(tmp.path(), "main");
    let before = std::fs::read(&path).unwrap();
    // A kill between the temp write and the rename leaves a torn temp beside the file.
    let tmp_file = path.with_extension("json.tmp");
    std::fs::write(&tmp_file, br#"{"version": 2, "owner": "gr"#).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert_eq!(s.load("main").unwrap().file.root, Some(leaf("ws-1")));
    assert_eq!(s.list().unwrap().len(), 1, "the temp is not a group");
    assert_eq!(s.commit("main", 1, put(leaf("ws-2"))), Ok(2));
    assert!(!tmp_file.exists(), "the next write replaces the stale temp");
    assert_eq!(s.load("main").unwrap().file.root, Some(leaf("ws-2")));
}

#[test]
fn repair_on_load_is_in_memory_and_reaches_the_file_with_the_next_write() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    let path = file_of(tmp.path(), "main");
    let stored = serde_json::json!({
        "version": 2,
        "owner": "group",
        "rev": 1,
        "root": {
            "kind": "split",
            "axis": "row",
            "children": [
                { "kind": "leaf", "id": "agent:acme:core/dev", "workspaceId": "agent:acme:core/dev" },
                { "kind": "leaf", "id": "doc:../x", "workspaceId": "doc:../x" },
                {
                    "kind": "leaf",
                    "id": "doc:acme:core/notes/missing.md",
                    "workspaceId": "doc:acme:core/notes/missing.md"
                }
            ],
            "sizes": [20, 50, 30]
        }
    });
    let bytes = serde_json::to_vec_pretty(&stored).unwrap();
    std::fs::write(&path, &bytes).unwrap();

    let loaded = s.load("main").unwrap();
    assert_eq!(loaded.dropped, vec!["doc:../x".to_string()]);
    let repaired = split(
        Axis::Row,
        vec![
            leaf("agent:acme:core/dev"),
            leaf("doc:acme:core/notes/missing.md"),
        ],
        vec![40.0, 60.0],
    );
    assert_eq!(loaded.file.root, Some(repaired.clone()));
    assert_eq!(loaded.file.rev, 1, "a load never bumps the rev");
    assert_eq!(
        s.list().unwrap()[0].file.as_ref().unwrap().root,
        Some(repaired.clone())
    );
    assert_eq!(
        std::fs::read(&path).unwrap(),
        bytes,
        "a load writes nothing"
    );

    assert_eq!(s.commit("main", 1, put(repaired.clone())), Ok(2));
    let written = s.load("main").unwrap();
    assert_eq!(
        written.file.rev, 2,
        "the repair bumps rev once, with the write"
    );
    assert_eq!(written.file.root, Some(repaired));
    assert!(written.dropped.is_empty());
}

#[test]
fn a_split_left_with_one_child_collapses_and_nothing_left_is_an_empty_root() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    let path = file_of(tmp.path(), "main");
    let write = |root: serde_json::Value| {
        let file = serde_json::json!({ "version": 2, "owner": "group", "rev": 1, "root": root });
        std::fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
    };
    write(serde_json::json!({
        "kind": "split", "axis": "column", "sizes": [50, 50],
        "children": [
            { "kind": "leaf", "id": "ws-1", "workspaceId": "ws-1" },
            { "kind": "leaf", "id": "bad id", "workspaceId": "bad id" }
        ]
    }));
    assert_eq!(s.load("main").unwrap().file.root, Some(leaf("ws-1")));
    write(serde_json::json!({ "kind": "leaf", "id": "x:y", "workspaceId": "x:y" }));
    let loaded = s.load("main").unwrap();
    assert_eq!(loaded.file.root, None);
    assert_eq!(loaded.dropped, vec!["x:y".to_string()]);
}

/// The files the store can't read, each listed with the reason and never written.
fn unreadable_files() -> Vec<(&'static str, Vec<u8>)> {
    let json = |v: serde_json::Value| serde_json::to_vec(&v).unwrap();
    vec![
        ("torn", b"{\"version\": 2, \"own".to_vec()),
        ("not-json", b"not json".to_vec()),
        ("empty", vec![]),
        ("array", b"[]".to_vec()),
        (
            "newer",
            json(serde_json::json!({ "version": 3, "owner": "group", "rev": 4, "root": null })),
        ),
        (
            "older",
            json(serde_json::json!({ "version": 1, "owner": "group", "rev": 4, "root": null })),
        ),
        (
            "no-version",
            json(serde_json::json!({ "owner": "group", "rev": 4, "root": null })),
        ),
        (
            "extra-key",
            json(
                serde_json::json!({ "version": 2, "owner": "group", "rev": 4, "root": null, "pins": [] }),
            ),
        ),
        (
            "bad-owner",
            json(serde_json::json!({ "version": 2, "owner": "team", "rev": 4, "root": null })),
        ),
        (
            "no-root",
            json(serde_json::json!({ "version": 2, "owner": "group", "rev": 4 })),
        ),
        (
            "bad-split",
            json(
                serde_json::json!({ "version": 2, "owner": "group", "rev": 4, "root": {
                    "kind": "split", "axis": "row", "sizes": [100],
                    "children": [{ "kind": "leaf", "id": "ws-1", "workspaceId": "ws-1" }]
                }}),
            ),
        ),
        (
            "bad-tombstone",
            json(serde_json::json!({ "version": 2, "deleted": false, "rev": 4 })),
        ),
    ]
}

#[test]
fn an_unreadable_or_newer_file_is_listed_as_cant_be_read_and_never_written() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    scratch_space::open_group_space(tmp.path(), &me(), ORG, true).unwrap();
    let files = unreadable_files();
    for (id, bytes) in &files {
        std::fs::write(file_of(tmp.path(), id), bytes).unwrap();
    }
    let listed = s.list().unwrap();
    assert_eq!(listed.len(), files.len());
    for row in &listed {
        assert_eq!(row.file, Err(UNREADABLE), "{}", row.id);
    }
    assert_eq!(UNREADABLE, "can't be read");
    for (id, bytes) in &files {
        assert_eq!(s.load(id), Err(StoreError::Unreadable), "{id}");
        for base in [0, 1, 4, 5, u64::MAX] {
            assert_eq!(
                s.commit(id, base, put(leaf("ws-1"))),
                Err(StoreError::Unreadable),
                "{id} put at {base}"
            );
            assert_eq!(
                s.commit(id, base, Change::Delete),
                Err(StoreError::Unreadable),
                "{id} delete at {base}"
            );
        }
        assert_eq!(
            &std::fs::read(file_of(tmp.path(), id)).unwrap(),
            bytes,
            "{id}"
        );
    }
}

#[test]
fn a_refused_tree_writes_nothing_and_says_why() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    let mismatched = SavedNode::Leaf {
        id: "ws-1".into(),
        workspace_id: "ws-2".into(),
        tabs: vec![],
        active: String::new(),
    };
    for (tree, says) in [
        (leaf("doc:../x"), "doc:../x"),
        (mismatched, "differ"),
        (
            split(Axis::Row, vec![leaf("ws-1")], vec![100.0]),
            "two or more",
        ),
        (
            split(Axis::Row, vec![leaf("ws-1"), leaf("ws-2")], vec![100.0]),
            "one size per child",
        ),
        (
            split(
                Axis::Row,
                vec![leaf("ws-1"), leaf("ws-2")],
                vec![-1.0, 101.0],
            ),
            "finite",
        ),
        (
            split(
                Axis::Row,
                vec![leaf("ws-1"), leaf("ws-2")],
                vec![f64::NAN, 50.0],
            ),
            "finite",
        ),
    ] {
        match s.commit("main", 0, put(tree)) {
            Err(StoreError::InvalidTree(why)) => assert!(why.contains(says), "{why}"),
            other => panic!("{says}: {other:?}"),
        }
    }
    assert!(snapshot(tmp.path()).is_empty(), "nothing written");
}

// 1.3 the private layer: profile isolation, ids and paths.

#[test]
fn profile_b_never_sees_profile_a_and_nothing_is_staged_or_pushed() {
    let tmp = tempdir().unwrap();
    let a = store(tmp.path(), true);
    let b = GroupStore::at(tmp.path(), &Principal::from(43u64), ORG, true).unwrap();
    assert_eq!(a.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    assert_eq!(a.commit("other", 0, put(leaf("ws-2"))), Ok(1));
    assert!(b.list().unwrap().is_empty());
    assert_eq!(b.load("main"), Err(StoreError::NotFound));
    assert_eq!(
        b.commit("main", 0, put(leaf("ws-3"))),
        Ok(1),
        "B's own file"
    );
    assert_eq!(a.load("main").unwrap().file.root, Some(leaf("ws-1")));
    assert_eq!(a.list().unwrap().len(), 2);

    let path = file_of(tmp.path(), "main");
    assert!(path.starts_with(scratch_space::scratch_root(tmp.path(), &me())));
    assert!(!path.components().any(|c| c.as_os_str() == "content"));
    let repo = git2::Repository::open(scratch_space::scratch_root(tmp.path(), &me())).unwrap();
    assert!(repo.remotes().unwrap().is_empty(), "nothing to push to");
    assert_eq!(repo.index().unwrap().len(), 0, "nothing staged");
    assert!(group_statuses(tmp.path()).is_empty());
}

#[cfg(unix)]
#[test]
fn group_files_are_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempdir().unwrap();
    assert_eq!(
        store(tmp.path(), true).commit("main", 0, put(leaf("ws-1"))),
        Ok(1)
    );
    let mode = std::fs::metadata(file_of(tmp.path(), "main"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
}

#[test]
fn a_refused_id_writes_nothing() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    let long = "a".repeat(65);
    for id in [
        "",
        "Main",
        "a_b",
        "a.b",
        "main.json",
        "..",
        "../content/x",
        "a/b",
        "a\\b",
        "/etc/passwd",
        "C:\\x",
        "a b",
        "a\0b",
        long.as_str(),
        "con",
        "prn",
        "aux",
        "nul",
        "com0",
        "com1",
        "com9",
        "lpt0",
        "lpt9",
    ] {
        assert!(
            matches!(
                s.commit(id, 0, put(leaf("ws-1"))),
                Err(StoreError::InvalidId(_))
            ),
            "{id:?}"
        );
        assert!(
            matches!(
                s.commit(id, 0, Change::Delete),
                Err(StoreError::InvalidId(_))
            ),
            "{id:?}"
        );
        assert!(
            matches!(s.load(id), Err(StoreError::InvalidId(_))),
            "{id:?}"
        );
    }
    assert!(snapshot(tmp.path()).is_empty(), "nothing written");
    assert_eq!(s.commit(&"a".repeat(64), 0, put(leaf("ws-1"))), Ok(1));
    assert_eq!(s.commit("0-a-9", 0, put(leaf("ws-1"))), Ok(1));
    // Only the bare device names are reserved.
    for id in ["console", "com10", "lpt", "nul-1", "com-1"] {
        assert_eq!(s.commit(id, 0, put(leaf("ws-1"))), Ok(1), "{id}");
    }
}

#[cfg(unix)]
#[test]
fn a_symlinked_folder_or_file_is_refused_and_written_through_never() {
    let tmp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let s = store(tmp.path(), true);
    let dir = scratch_space::open_group_space(tmp.path(), &me(), ORG, true)
        .unwrap()
        .unwrap();

    // The group file is a symlink.
    let target = outside.path().join("target.json");
    std::fs::write(&target, b"theirs").unwrap();
    std::os::unix::fs::symlink(&target, dir.join("main.json")).unwrap();
    assert!(matches!(
        s.commit("main", 0, put(leaf("ws-1"))),
        Err(StoreError::Refused(_))
    ));
    assert!(matches!(
        s.commit("main", 0, Change::Delete),
        Err(StoreError::Refused(_))
    ));
    assert!(matches!(s.load("main"), Err(StoreError::Refused(_))));
    assert_eq!(s.list().unwrap()[0].file, Err(UNREADABLE));
    assert_eq!(std::fs::read(&target).unwrap(), b"theirs");

    // The group folder is a symlink.
    std::fs::remove_file(dir.join("main.json")).unwrap();
    std::fs::remove_file(dir.join(".gitignore")).unwrap();
    let _ = std::fs::remove_file(dir.join(".lock"));
    std::fs::remove_dir(&dir).unwrap();
    std::os::unix::fs::symlink(outside.path(), &dir).unwrap();
    assert!(matches!(
        s.commit("new", 0, put(leaf("ws-1"))),
        Err(StoreError::Refused(_))
    ));
    assert!(matches!(s.list(), Err(StoreError::Refused(_))));
    assert!(matches!(s.load("new"), Err(StoreError::Refused(_))));
    std::fs::remove_file(&dir).unwrap();

    // A folder above it is a symlink.
    let config = dir.parent().unwrap();
    std::fs::remove_dir_all(config).unwrap();
    std::os::unix::fs::symlink(outside.path(), config).unwrap();
    assert!(matches!(
        s.commit("new", 0, put(leaf("ws-1"))),
        Err(StoreError::Refused(_))
    ));
    let mut left: Vec<_> = std::fs::read_dir(outside.path())
        .unwrap()
        .flatten()
        .map(|e| e.file_name())
        .collect();
    left.sort();
    assert_eq!(
        left,
        vec![std::ffi::OsString::from("target.json")],
        "nothing written outside"
    );
}

/// The Scratch-open `.gitignore` write replaces a symlink and never writes through it.
#[test]
fn a_symlinked_gitignore_is_replaced_and_its_target_left_alone() {
    let tmp = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let s = store(tmp.path(), true);
    let dir = scratch_space::open_group_space(tmp.path(), &me(), ORG, true)
        .unwrap()
        .unwrap();
    let target = outside.path().join("theirs.txt");
    std::fs::write(&target, b"theirs").unwrap();
    std::fs::remove_file(dir.join(".gitignore")).unwrap();
    std::os::unix::fs::symlink(&target, dir.join(".gitignore")).unwrap();

    s.commit("main", 0, put(leaf("ws-1"))).unwrap();

    assert_eq!(std::fs::read(&target).unwrap(), b"theirs");
    let meta = std::fs::symlink_metadata(dir.join(".gitignore")).unwrap();
    assert!(std::fs::Metadata::is_file(&meta), "the link is now a file");
    assert_eq!(std::fs::read(dir.join(".gitignore")).unwrap(), b"*\n");
}

// 1.4 the saved leaf's keys.

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeafRow {
    id: Option<String>,
    workspace_id: Option<String>,
    valid: bool,
}

#[derive(serde::Deserialize)]
struct LeafFixture {
    leaves: Vec<LeafRow>,
}

/// Every saved-leaf row: both keys are checked and must be equal, on load and on write.
#[test]
fn the_saved_leaf_rows_of_the_fixture_hold() {
    let fixture: LeafFixture =
        serde_json::from_str(include_str!("../../../tests/fixtures/leaf-keys.json")).unwrap();
    assert!(!fixture.leaves.is_empty());
    for row in fixture.leaves {
        let mut node = serde_json::json!({ "kind": "leaf" });
        if let Some(id) = &row.id {
            node["id"] = id.clone().into();
        }
        if let Some(workspace_id) = &row.workspace_id {
            node["workspaceId"] = workspace_id.clone().into();
        }
        let mut dropped = vec![];
        let repaired = repair(&node, &mut dropped).expect("a leaf is always this shape");
        assert_eq!(repaired.is_some(), row.valid, "load {node}");
        if let (Some(id), Some(workspace_id)) = (&row.id, &row.workspace_id) {
            let written = SavedNode::Leaf {
                id: id.clone(),
                workspace_id: workspace_id.clone(),
                tabs: vec![],
                active: String::new(),
            };
            assert_eq!(tree_problem(&written).is_none(), row.valid, "write {node}");
        }
    }
}

// 1.5 restart restores splits and sizes.

#[test]
fn a_restart_restores_splits_and_sizes_exactly() {
    let tmp = tempdir().unwrap();
    let tree = split(
        Axis::Row,
        vec![
            leaf("agent:acme:core/dev"),
            split(
                Axis::Column,
                vec![
                    leaf("doc:acme:core/notes/plan.md"),
                    leaf("ws-1"),
                    leaf("tab-7"),
                ],
                vec![12.5, 37.5, 50.0],
            ),
        ],
        vec![33.25, 66.75],
    );
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(tree.clone())), Ok(1));
    // A resize is one more write of the same leaves.
    let resized = split(
        Axis::Row,
        vec![
            leaf("agent:acme:core/dev"),
            split(
                Axis::Column,
                vec![
                    leaf("doc:acme:core/notes/plan.md"),
                    leaf("ws-1"),
                    leaf("tab-7"),
                ],
                vec![25.0, 25.0, 50.0],
            ),
        ],
        vec![40.0, 60.0],
    );
    assert_eq!(s.commit("main", 1, put(resized.clone())), Ok(2));
    drop(s);
    let loaded = store(tmp.path(), true).load("main").unwrap();
    assert_eq!(loaded.file.root, Some(resized));
    assert_eq!(loaded.file.owner, OwnerKind::Group);
    assert!(loaded.dropped.is_empty());
}

fn tabbed(id: &str, tabs: &[&str], active: &str) -> SavedNode {
    SavedNode::Leaf {
        id: id.into(),
        workspace_id: id.into(),
        tabs: tabs.iter().map(|tab| tab.to_string()).collect(),
        active: active.into(),
    }
}

/// A tile's tabs and the one it shows come back after a restart, beside a one-tab tile.
#[test]
fn a_restart_restores_a_tiles_tabs_and_its_active_tab() {
    let tmp = tempdir().unwrap();
    let tree = split(
        Axis::Row,
        vec![
            tabbed(
                "dashboard:team:acme/app:core/board",
                &[
                    "dashboard:team:acme/app:core/board",
                    "story-page:DEMO-63",
                    "diff:context:ctx-demo",
                ],
                "story-page:DEMO-63",
            ),
            leaf("notes:scratch"),
        ],
        vec![50.0, 50.0],
    );
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(tree.clone())), Ok(1));
    drop(s);
    let loaded = store(tmp.path(), true).load("main").unwrap();
    assert_eq!(loaded.file.root, Some(tree));
    assert!(loaded.dropped.is_empty());
}

#[test]
fn a_refused_tab_set_writes_nothing_and_says_why() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    let many: Vec<String> = (0..=TABS_MAX).map(|n| format!("notes:n{n}")).collect();
    let many: Vec<&str> = many.iter().map(String::as_str).collect();
    for (tree, says) in [
        (
            tabbed("ws-1", &["ws-1", "inbox:acme"], "ws-2"),
            "not one of",
        ),
        (tabbed("ws-1", &[], "ws-1"), "no tabs"),
        (tabbed("ws-1", &["ws-1", "ws-1"], "ws-1"), "twice"),
        (tabbed("ws-1", &["ws-1", "doc:../x"], "ws-1"), "doc:../x"),
        (tabbed("ws-1", &many, "notes:n0"), "at most"),
        (tabbed("ws-1", &["inbox:acme"], "inbox:acme"), "own ref"),
        (
            split(
                Axis::Row,
                vec![
                    tabbed("ws-1", &["ws-1", "inbox:acme"], "ws-1"),
                    tabbed("ws-2", &["ws-2", "inbox:acme"], "ws-2"),
                ],
                vec![50.0, 50.0],
            ),
            "in two tiles",
        ),
        (
            split(
                Axis::Row,
                vec![tabbed("ws-1", &["ws-1", "ws-2"], "ws-1"), leaf("ws-2")],
                vec![50.0, 50.0],
            ),
            "in two tiles",
        ),
    ] {
        match s.commit("main", 0, put(tree)) {
            Err(StoreError::InvalidTree(why)) => assert!(why.contains(says), "{why}"),
            other => panic!("{says}: {other:?}"),
        }
    }
    assert!(!file_of(tmp.path(), "main").exists());
}

/// On load a refused or repeated tab is dropped and named, and an active tab that is gone falls
/// back to the first one left.
#[test]
fn a_loaded_tile_drops_its_refused_tabs() {
    let node = serde_json::json!({
        "kind": "leaf",
        "id": "ws-1",
        "workspaceId": "ws-1",
        "tabs": ["ws-1", "doc:../x", "inbox:acme", "ws-1"],
        "active": "doc:../x",
    });
    let mut dropped = vec![];
    let repaired = repair(&node, &mut dropped).unwrap();
    assert_eq!(
        repaired,
        Some(tabbed("ws-1", &["ws-1", "inbox:acme"], "ws-1"))
    );
    assert_eq!(dropped, vec!["doc:../x".to_string(), "ws-1".to_string()]);
    // Tabs that aren't a list of text aren't this shape.
    let bad =
        serde_json::json!({ "kind": "leaf", "id": "ws-1", "workspaceId": "ws-1", "tabs": "ws-1" });
    assert_eq!(repair(&bad, &mut vec![]), None);
}

/// On load a tile missing its own ref gets it back as its first tab, and a shown tab that is gone
/// is named once.
#[test]
fn a_loaded_tile_gets_its_own_ref_back_and_names_a_gone_active_tab() {
    let node = serde_json::json!({
        "kind": "leaf",
        "id": "ws-1",
        "workspaceId": "ws-1",
        "tabs": ["inbox:acme"],
        "active": "notes:gone",
    });
    let mut dropped = vec![];
    let repaired = repair(&node, &mut dropped).unwrap();
    assert_eq!(
        repaired,
        Some(tabbed("ws-1", &["ws-1", "inbox:acme"], "inbox:acme"))
    );
    assert_eq!(dropped, vec!["notes:gone".to_string()]);
}

/// On load a tab another tile holds is dropped from the later tile, or from any tile when it is
/// another tile's own ref, and a dropped active tab falls back to the tile's own ref.
#[test]
fn a_loaded_tab_in_two_tiles_is_dropped_from_one() {
    let tmp = tempdir().unwrap();
    let path = file_of(tmp.path(), "main");
    let s = store(tmp.path(), true);
    let tree = split(
        Axis::Row,
        vec![
            tabbed("ws-1", &["ws-1", "ws-2", "inbox:acme"], "ws-2"),
            tabbed("ws-2", &["ws-2", "inbox:acme"], "inbox:acme"),
        ],
        vec![50.0, 50.0],
    );
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    let mut file: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    file["root"] = serde_json::to_value(&tree).unwrap();
    std::fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
    let loaded = store(tmp.path(), true).load("main").unwrap();
    assert_eq!(
        loaded.file.root,
        Some(split(
            Axis::Row,
            vec![
                tabbed("ws-1", &["ws-1", "inbox:acme"], "ws-1"),
                tabbed("ws-2", &["ws-2"], "ws-2"),
            ],
            vec![50.0, 50.0],
        ))
    );
    assert_eq!(
        loaded.dropped,
        vec!["ws-2".to_string(), "inbox:acme".to_string()]
    );
}

/// The store's own write raises no change event for the watcher.
#[test]
fn a_store_write_is_suppressed_for_the_watcher() {
    let tmp = tempdir().unwrap();
    let dispatcher = crate::content_engine::Dispatcher::new(0, 100, 60_000, 60_000);
    let handle = dispatcher.suppression_handle();
    let s = store(tmp.path(), true).with_suppression(handle.clone());
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    assert!(handle.is_suppressed(&file_of(tmp.path(), "main")));
}

#[test]
fn the_fixture_file_round_trips_through_the_rust_shape() {
    let text = include_str!("../../../tests/fixtures/group-file-v2.json");
    let value: serde_json::Value = serde_json::from_str(text).unwrap();
    let file: GroupFile = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(file.version, VERSION);
    // What the store writes for it reads back the same (sizes compare as numbers, so the
    // fixture's `40` and a written `40.0` are one value).
    let written = serde_json::to_vec_pretty(&file).unwrap();
    assert_eq!(serde_json::from_slice::<GroupFile>(&written).unwrap(), file);
    let Head::File(loaded) = parse_head(&value).unwrap() else {
        panic!("the fixture is a live file");
    };
    assert_eq!(loaded.file, file);
    assert!(loaded.dropped.is_empty());
}

// 1.6 the Scratch exclude.

fn exclude_of(home: &Path) -> PathBuf {
    scratch_space::scratch_root(home, &me()).join(".git/info/exclude")
}

#[test]
fn opening_the_space_excludes_group_files_and_writes_the_folder_gitignore() {
    let tmp = tempdir().unwrap();
    let dir = scratch_space::open_group_space(tmp.path(), &me(), ORG, true)
        .unwrap()
        .unwrap();
    assert_eq!(dir, file_of(tmp.path(), "x").parent().unwrap());
    let exclude = std::fs::read_to_string(exclude_of(tmp.path())).unwrap();
    for line in GROUPS_EXCLUDES {
        assert_eq!(exclude.lines().filter(|l| *l == line).count(), 1, "{line}");
    }
    assert_eq!(
        std::fs::read_to_string(dir.join(".gitignore")).unwrap(),
        "*\n"
    );
    assert_eq!(
        store(tmp.path(), true).commit("main", 0, put(leaf("ws-1"))),
        Ok(1)
    );
    assert!(group_statuses(tmp.path()).is_empty());
    // The exclude alone keeps the status clean.
    std::fs::remove_file(dir.join(".gitignore")).unwrap();
    assert!(
        group_statuses(tmp.path()).is_empty(),
        "{:?}",
        group_statuses(tmp.path())
    );
}

#[test]
fn an_existing_repo_gets_the_entry_once_and_keeps_its_other_lines() {
    let tmp = tempdir().unwrap();
    scratch_space::ensure_scratch_repo(tmp.path(), &me()).unwrap();
    let exclude = exclude_of(tmp.path());
    std::fs::create_dir_all(exclude.parent().unwrap()).unwrap();
    std::fs::write(&exclude, "# mine\n*.log").unwrap();
    for _ in 0..2 {
        scratch_space::open_group_space(tmp.path(), &me(), ORG, true).unwrap();
        scratch_space::exclude_group_files(&scratch_space::scratch_root(tmp.path(), &me()), true);
    }
    assert_eq!(
        std::fs::read_to_string(&exclude).unwrap(),
        format!(
            "# mine\n*.log\n{}\n{}\n",
            GROUPS_EXCLUDES[0], GROUPS_EXCLUDES[1]
        )
    );
}

/// The exclude is anchored to the real group folders: a user's own `config/groups` folder under
/// a space's content still shows in the private repo, and a one-segment org's group folder is
/// kept out of it.
#[test]
fn the_exclude_hides_only_the_real_group_folders() {
    let tmp = tempdir().unwrap();
    scratch_space::open_group_space(tmp.path(), &me(), ORG, true).unwrap();
    let root = scratch_space::scratch_root(tmp.path(), &me());
    let mine = root.join("orgs/acme/ctx/content/config/groups/x.md");
    std::fs::create_dir_all(mine.parent().unwrap()).unwrap();
    std::fs::write(&mine, "mine").unwrap();
    assert_eq!(
        group_statuses(tmp.path()),
        ["orgs/acme/ctx/content/config/groups/x.md"]
    );
    let solo = root.join("orgs/solo/config/groups/main.json");
    std::fs::create_dir_all(solo.parent().unwrap()).unwrap();
    std::fs::write(&solo, "{}").unwrap();
    assert_eq!(
        group_statuses(tmp.path()),
        ["orgs/acme/ctx/content/config/groups/x.md"]
    );
}

#[test]
fn a_one_segment_org_round_trips_and_is_a_group_path() {
    let tmp = tempdir().unwrap();
    let solo = GroupStore::at(tmp.path(), &me(), "solo", true).unwrap();
    assert_eq!(solo.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    let file = groups_dir(&scratch_space::org_space_at(tmp.path(), &me(), "solo").unwrap())
        .join("main.json");
    assert!(file.is_file());
    let root = scratch_space::scratch_root(tmp.path(), &me());
    let parts: Vec<String> = file
        .strip_prefix(&root)
        .unwrap()
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    assert!(is_group_path(&parts), "{parts:?}");
}

#[test]
fn the_exclude_waits_for_the_repo() {
    let tmp = tempdir().unwrap();
    let root = scratch_space::scratch_root(tmp.path(), &me());
    scratch_space::exclude_group_files(&root, true);
    assert!(snapshot(tmp.path()).is_empty());
}

#[cfg(unix)]
#[test]
fn a_read_only_git_folder_fails_the_exclude_but_not_the_open() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempdir().unwrap();
    let root = scratch_space::ensure_scratch_repo(tmp.path(), &me()).unwrap();
    let info = root.join(".git/info");
    std::fs::create_dir_all(&info).unwrap();
    let before = std::fs::read(info.join("exclude")).ok();
    let mode = |m: u32| std::fs::set_permissions(&info, std::fs::Permissions::from_mode(m));
    mode(0o555).unwrap();
    if std::fs::write(info.join("probe"), b"").is_ok() {
        // Running as a user the permission bits don't bind (root): nothing to prove.
        mode(0o755).unwrap();
        return;
    }
    let opened = scratch_space::open_group_space(tmp.path(), &me(), ORG, true);
    let committed = store(tmp.path(), true).commit("main", 0, put(leaf("ws-1")));
    let after = std::fs::read(info.join("exclude")).ok();
    mode(0o755).unwrap();
    assert!(opened.unwrap().is_some(), "the open does not fail");
    assert_eq!(committed, Ok(1));
    assert_eq!(after, before, "the exclude write failed");
    assert!(
        group_statuses(tmp.path()).is_empty(),
        "the folder's .gitignore keeps it clean"
    );
}

// 1.7 and 1.8 the flag-off rule.

/// A profile holding a group written with the flag on, one with a ref the load drops, and an
/// existing scratch repo.
fn written_profile(home: &Path) {
    let s = store(home, true);
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    assert_eq!(s.commit("gone", 0, put(leaf("ws-2"))), Ok(1));
    assert_eq!(s.commit("gone", 1, Change::Delete), Ok(2));
    let file = serde_json::json!({ "version": 2, "owner": "group", "rev": 1, "root": {
        "kind": "split", "axis": "row", "sizes": [50, 50],
        "children": [
            { "kind": "leaf", "id": "ws-1", "workspaceId": "ws-1" },
            { "kind": "leaf", "id": "doc:/etc/x", "workspaceId": "doc:/etc/x" }
        ]
    }});
    std::fs::write(file_of(home, "repair"), serde_json::to_vec(&file).unwrap()).unwrap();
}

/// Every entry point this story ships, with the flag off.
fn call_every_entry_point_flag_off(home: &Path) {
    let s = store(home, false);
    for (id, base) in [
        ("main", 1),
        ("main", 0),
        ("new", 0),
        ("gone", 2),
        ("repair", 1),
    ] {
        assert_eq!(
            s.commit(id, base, put(leaf("ws-9"))),
            Err(StoreError::TilesOff)
        );
        assert_eq!(
            s.commit(id, base, Change::Delete),
            Err(StoreError::TilesOff)
        );
    }
    let _ = s.load("repair");
    let _ = s.load("main");
    let _ = s.list();
    assert_eq!(
        scratch_space::open_group_space(home, &me(), ORG, false).unwrap(),
        None
    );
    assert_eq!(
        scratch_space::open_group_space(home, &me(), "acme/other", false).unwrap(),
        None
    );
    scratch_space::exclude_group_files(&scratch_space::scratch_root(home, &me()), false);
}

#[test]
fn with_the_flag_off_no_entry_point_writes_and_the_profile_is_byte_identical() {
    let tmp = tempdir().unwrap();
    written_profile(tmp.path());
    // An exclude without the entry, so a flag-off open that added it would show.
    let exclude = exclude_of(tmp.path());
    std::fs::write(&exclude, "# mine\n").unwrap();
    std::fs::remove_file(file_of(tmp.path(), "x").with_file_name(".gitignore")).unwrap();
    let before = snapshot(tmp.path());
    call_every_entry_point_flag_off(tmp.path());
    assert_eq!(snapshot(tmp.path()), before);

    let fresh = tempdir().unwrap();
    call_every_entry_point_flag_off(fresh.path());
    assert!(
        snapshot(fresh.path()).is_empty(),
        "a new profile stays empty"
    );
}

#[test]
fn a_layout_written_with_the_flag_on_survives_a_flag_off_launch() {
    let tmp = tempdir().unwrap();
    let text = include_str!("../../../tests/fixtures/group-file-v2.json");
    let fixture: GroupFile = serde_json::from_str(text).unwrap();
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    assert_eq!(s.commit("main", 1, put(leaf("ws-2"))), Ok(2));
    let written = Change::Put {
        owner: fixture.owner,
        root: fixture.root.clone(),
    };
    assert_eq!(s.commit("main", 2, written), Ok(fixture.rev));
    let path = file_of(tmp.path(), "main");
    let bytes = std::fs::read(&path).unwrap();
    let before = snapshot(tmp.path());

    call_every_entry_point_flag_off(tmp.path());
    assert_eq!(store(tmp.path(), false).load("main").unwrap().file, fixture);
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    assert_eq!(snapshot(tmp.path()), before);

    let on = store(tmp.path(), true).load("main").unwrap();
    assert_eq!(on.file, fixture);
    assert!(on.dropped.is_empty());
}

// The write entry (INV-3, AH-T2): kit ops from a person, an agent or the app, rebased for a
// person on a stale base.

fn op(value: serde_json::Value) -> KitOp {
    crate::groups::ops::parse_op(&value).unwrap()
}

fn place(id: &str) -> KitOp {
    op(serde_json::json!({"op": "place", "leafId": id}))
}

fn window(label: &str) -> Writer {
    Writer::Person {
        window: label.into(),
    }
}

fn agent(session: &str) -> Writer {
    Writer::Agent {
        session: session.into(),
    }
}

fn by(writer: Writer, base_rev: u64, ops: Vec<KitOp>) -> StoreWrite {
    StoreWrite {
        writer,
        base_rev,
        owner: OwnerKind::Group,
        ops,
    }
}

/// The leaf ids of the saved group `id`, in order.
fn leaves_of(s: &GroupStore, id: &str) -> Vec<String> {
    fn walk(node: &SavedNode, out: &mut Vec<String>) {
        match node {
            SavedNode::Leaf { id, .. } => out.push(id.clone()),
            SavedNode::Split { children, .. } => {
                for child in children {
                    walk(child, out);
                }
            }
        }
    }
    let mut out = vec![];
    if let Some(root) = &s.load(id).unwrap().file.root {
        walk(root, &mut out);
    }
    out
}

/// The window's write and an agent's, each made on the rev both last saw, in both orders: every
/// rev is one write, the window's op is rebased and applies, the agent's stale write is refused
/// and applies once retried on the head, and both leaves end up placed.
#[test]
fn a_window_and_an_agent_interleaved_keep_both_writes() {
    for window_first in [true, false] {
        let home = tempdir().unwrap();
        let s = store(home.path(), true);
        s.write("main", by(window("main"), 0, vec![place("ws-a")]))
            .unwrap();
        let from_window = by(window("main"), 1, vec![place("ws-w")]);
        let from_agent = by(agent("s1"), 1, vec![place("ws-g")]);
        let mut placed = vec![];
        if window_first {
            placed.push(s.write("main", from_window).unwrap());
            assert_eq!(
                s.write("main", from_agent.clone()),
                Err(StoreError::Conflict {
                    current_revision: 2
                })
            );
            placed.push(
                s.write(
                    "main",
                    StoreWrite {
                        base_rev: 2,
                        ..from_agent
                    },
                )
                .unwrap(),
            );
        } else {
            placed.push(s.write("main", from_agent).unwrap());
            placed.push(s.write("main", from_window).unwrap());
        }
        assert_eq!(placed.iter().map(|p| p.rev).collect::<Vec<_>>(), [2, 3]);
        let mut leaves = leaves_of(&s, "main");
        leaves.sort();
        assert_eq!(
            leaves,
            ["ws-a", "ws-g", "ws-w"],
            "window first: {window_first}"
        );
        assert_eq!(s.load("main").unwrap().file.rev, 3);
    }
}

/// Two windows writing at once from threads, each on the rev it last read: the store takes them
/// one at a time, a stale one is rebased, and every write lands under its own rev.
#[test]
fn concurrent_window_writes_are_linearized_by_rev() {
    let home = tempdir().unwrap();
    let s = std::sync::Arc::new(store(home.path(), true));
    s.write("main", by(window("main"), 0, vec![place("ws-0")]))
        .unwrap();
    let threads: Vec<_> = ["a", "b"]
        .into_iter()
        .map(|label| {
            let s = std::sync::Arc::clone(&s);
            std::thread::spawn(move || {
                let mut revs = vec![];
                for n in 0..20 {
                    let base_rev = s.load("main").unwrap().file.rev;
                    let leaf = format!("ws-{label}-{n}");
                    let placed = s
                        .write("main", by(window(label), base_rev, vec![place(&leaf)]))
                        .unwrap();
                    assert_eq!(placed.by, window(label));
                    revs.push(placed.rev);
                }
                revs
            })
        })
        .collect();
    let mut revs: Vec<u64> = threads
        .into_iter()
        .flat_map(|t| t.join().unwrap())
        .collect();
    revs.sort_unstable();
    assert_eq!(revs, (2..=41).collect::<Vec<u64>>());
    assert_eq!(s.load("main").unwrap().file.rev, 41);
    assert_eq!(leaves_of(&s, "main").len(), 41);
}

/// A person's write on a stale base is rebased onto the head; `placed.by` is its writer and
/// `placed.keys` the tile keys its ops touched.
#[test]
fn a_stale_window_write_is_rebased_onto_the_head() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.write(
        "main",
        by(window("main"), 0, vec![place("ws-a"), place("ws-b")]),
    )
    .unwrap();
    s.write("main", by(agent("s1"), 1, vec![place("ws-c")]))
        .unwrap();
    let swap = op(serde_json::json!({"op": "swap", "a": "ws-a", "b": "ws-b"}));
    let placed = s.write("main", by(window("main"), 1, vec![swap])).unwrap();
    assert_eq!(
        placed,
        Placed {
            rev: 3,
            by: window("main"),
            keys: vec!["ws-a".into(), "ws-b".into()],
            renamed: vec![],
        }
    );
    assert_eq!(leaves_of(&s, "main"), ["ws-b", "ws-a", "ws-c"]);
}

/// A rebased op that can't run because an agent's write since its base touched the same tile
/// key: the hook hears it once, the write returns the keys, and nothing changes, so the agent's
/// write stays.
#[test]
fn a_rebased_op_that_meets_an_agent_write_is_collided() {
    let home = tempdir().unwrap();
    let heard = std::sync::Arc::new(Mutex::new(vec![]));
    let hook: CollisionHook = {
        let heard = std::sync::Arc::clone(&heard);
        std::sync::Arc::new(move |collision: &Collision| {
            heard.lock().unwrap().push(collision.clone());
        })
    };
    let s = store(home.path(), true).with_collision_hook(hook);
    s.write(
        "main",
        by(window("main"), 0, vec![place("ws-a"), place("ws-b")]),
    )
    .unwrap();
    let close = op(serde_json::json!({"op": "close", "leafId": "ws-b"}));
    s.write("main", by(agent("s1"), 1, vec![close])).unwrap();
    let before = snapshot(home.path());

    let swap = op(serde_json::json!({"op": "swap", "a": "ws-a", "b": "ws-b"}));
    let collision = Collision {
        current_revision: 2,
        base_rev: 1,
        keys: vec!["ws-b".into()],
        agents: vec![agent("s1")],
    };
    assert_eq!(
        s.write("main", by(window("main"), 1, vec![swap])),
        Err(StoreError::Collided(collision.clone()))
    );
    assert_eq!(*heard.lock().unwrap(), [collision]);
    assert_eq!(snapshot(home.path()), before);
    assert_eq!(leaves_of(&s, "main"), ["ws-a"]);
}

/// A rebased op that can't run because another window changed the tree is a plain conflict:
/// no collided keys, nothing written, and the window replays on the head.
#[test]
fn a_rebase_that_fails_against_another_window_is_a_plain_conflict() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.write(
        "main",
        by(window("main"), 0, vec![place("ws-a"), place("ws-b")]),
    )
    .unwrap();
    let close = op(serde_json::json!({"op": "close", "leafId": "ws-b"}));
    s.write("main", by(window("second"), 1, vec![close]))
        .unwrap();
    let before = snapshot(home.path());
    let swap = op(serde_json::json!({"op": "swap", "a": "ws-a", "b": "ws-b"}));
    assert_eq!(
        s.write("main", by(window("main"), 1, vec![swap])),
        Err(StoreError::Conflict {
            current_revision: 2
        })
    );
    assert_eq!(snapshot(home.path()), before);
}

/// An agent's or the app's write on a stale base is refused whole, never rebased.
#[test]
fn an_agent_or_system_write_on_a_stale_base_is_a_conflict() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.write("main", by(window("main"), 0, vec![place("ws-a")]))
        .unwrap();
    s.write("main", by(window("main"), 1, vec![place("ws-b")]))
        .unwrap();
    let before = snapshot(home.path());
    let system = Writer::System {
        kind: "migration".into(),
    };
    for writer in [agent("s1"), system] {
        assert_eq!(
            s.write("main", by(writer, 1, vec![place("ws-c")])),
            Err(StoreError::Conflict {
                current_revision: 2
            })
        );
    }
    assert_eq!(snapshot(home.path()), before);
}

/// A write the store holds no record of (a whole-file commit, another process's write or one
/// from before a restart) leaves a gap no rebase crosses.
#[test]
fn a_rebase_never_crosses_a_write_it_has_no_record_of() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.write("main", by(window("main"), 0, vec![place("ws-a")]))
        .unwrap();
    s.commit("main", 1, put(leaf("ws-a"))).unwrap();
    assert_eq!(
        s.write("main", by(window("main"), 1, vec![place("ws-b")])),
        Err(StoreError::Conflict {
            current_revision: 2
        })
    );
    assert_eq!(
        s.write("main", by(window("main"), 2, vec![place("ws-b")]))
            .map(|p| p.rev),
        Ok(3)
    );
}

/// An op that can't run on the head it was sent for, a pin, an empty write, an id the store
/// refuses and a write with the flag off change nothing.
#[test]
fn a_write_the_store_does_not_run_changes_nothing() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.write("main", by(window("main"), 0, vec![place("ws-a")]))
        .unwrap();
    let before = snapshot(home.path());
    let swap = op(serde_json::json!({"op": "swap", "a": "ws-a", "b": "ws-x"}));
    let pin = op(serde_json::json!({"op": "pin", "leafId": "ws-a"}));
    for ops in [vec![swap], vec![pin], vec![]] {
        assert!(matches!(
            s.write("main", by(window("main"), 1, ops)),
            Err(StoreError::InvalidOp(_))
        ));
    }
    assert!(matches!(
        s.write("Main", by(window("main"), 1, vec![place("ws-b")])),
        Err(StoreError::InvalidId(_))
    ));
    assert_eq!(
        store(home.path(), false).write("main", by(window("main"), 1, vec![place("ws-b")])),
        Err(StoreError::TilesOff)
    );
    assert_eq!(snapshot(home.path()), before);
}

fn pins_file(home: &Path) -> PathBuf {
    groups_dir(&scratch_space::org_space_at(home, &me(), ORG).unwrap()).join(INDEX_FILE)
}

fn keys(list: &[&str]) -> Vec<String> {
    list.iter().map(|key| String::from(*key)).collect()
}

/// `windows.<label>.pins` round-trips, the 4th to the 64th pin go in, and a 65th is refused with
/// nothing changed.
#[test]
fn window_pins_round_trip_and_a_65th_is_refused() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    assert_eq!(s.window_pins("main"), Ok(vec![]));
    let three = keys(&[
        "agent:acme:core/dev",
        "doc:acme:core/notes/plan.md",
        "ws-1a2b3c",
    ]);
    assert_eq!(s.set_window_pins("main", three.clone()), Ok(()));
    assert_eq!(s.window_pins("main"), Ok(three.clone()));
    let on_disk: serde_json::Value =
        serde_json::from_slice(&std::fs::read(pins_file(home.path())).unwrap()).unwrap();
    assert_eq!(on_disk["windows"]["main"]["pins"], serde_json::json!(three));

    let mut full = three.clone();
    for n in 4..=PINS_MAX {
        full.push(format!("tab_{n}"));
        assert_eq!(s.set_window_pins("main", full.clone()), Ok(()), "pin {n}");
    }
    assert_eq!(PINS_MAX, 64);
    assert_eq!(s.window_pins("main"), Ok(full.clone()));

    let before = std::fs::read(pins_file(home.path())).unwrap();
    let mut over = full.clone();
    over.push(String::from("tab_65"));
    assert_eq!(s.set_window_pins("main", over), Err(StoreError::PinsFull));
    assert_eq!(std::fs::read(pins_file(home.path())).unwrap(), before);
    assert_eq!(s.window_pins("main"), Ok(full));

    // A replace is one write of the whole list, and an empty list is kept as empty.
    let swapped = keys(&["tab_7F3e", "agent:acme:core/dev"]);
    assert_eq!(s.set_window_pins("main", swapped.clone()), Ok(()));
    assert_eq!(s.window_pins("main"), Ok(swapped));
    assert_eq!(s.set_window_pins("main", vec![]), Ok(()));
    assert_eq!(s.window_pins("main"), Ok(vec![]));
}

/// A window closed and reopened under the same label reads its pins back, from a new store.
#[test]
fn a_window_reopened_as_main_reads_its_pins_back() {
    let home = tempdir().unwrap();
    let pins = keys(&["agent:acme:core/dev", "tab_7F3e"]);
    {
        let s = store(home.path(), true);
        s.set_window_pins("main", pins.clone()).unwrap();
    }
    let reopened = store(home.path(), true);
    assert_eq!(reopened.window_pins("main"), Ok(pins));
    assert_eq!(reopened.window_pins("viewer-2"), Ok(vec![]));
}

/// An entry for a label no window uses survives a load and another window's write unchanged,
/// as does any other key in the file.
#[test]
fn an_entry_no_window_uses_survives_unchanged() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.set_window_pins("main", keys(&["ws-1a2b3c"])).unwrap();
    let path = pins_file(home.path());
    let gone = serde_json::json!({"pins": ["agent:acme:core/dev"], "note": "kept"});
    let mut file: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    file["windows"]["gone-window"] = gone.clone();
    file["other"] = serde_json::json!({"kept": true});
    std::fs::write(&path, serde_json::to_vec(&file).unwrap()).unwrap();
    let before = std::fs::read(&path).unwrap();

    assert_eq!(s.window_pins("main"), Ok(keys(&["ws-1a2b3c"])));
    assert_eq!(
        s.window_pins("gone-window"),
        Ok(keys(&["agent:acme:core/dev"]))
    );
    assert_eq!(
        std::fs::read(&path).unwrap(),
        before,
        "a load writes nothing"
    );

    s.set_window_pins("main", keys(&["tab_7F3e"])).unwrap();
    let after: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(after["windows"]["gone-window"], gone);
    assert_eq!(after["other"], serde_json::json!({"kept": true}));
    assert_eq!(
        after["windows"]["main"]["pins"],
        serde_json::json!(["tab_7F3e"])
    );
}

/// With the tiles flag off the pins writer is refused and nothing is made on disk.
#[test]
fn with_the_flag_off_the_pins_writer_writes_nothing() {
    let home = tempdir().unwrap();
    let before = snapshot(home.path());
    let s = store(home.path(), false);
    assert_eq!(
        s.set_window_pins("main", keys(&["ws-1a2b3c"])),
        Err(StoreError::TilesOff)
    );
    assert_eq!(snapshot(home.path()), before);
}

/// A key pinned twice, a key the leaf-id grammar refuses and a label that isn't one are each
/// refused, and an unreadable pins file is never rewritten.
#[test]
fn a_refused_pin_or_an_unreadable_pins_file_writes_nothing() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    assert!(matches!(
        s.set_window_pins("main", keys(&["ws-1a2b3c", "ws-1a2b3c"])),
        Err(StoreError::InvalidOp(_))
    ));
    assert!(matches!(
        s.set_window_pins("main", keys(&["generic:relative/dir"])),
        Err(StoreError::InvalidOp(_))
    ));
    assert!(matches!(
        s.set_window_pins("../main", keys(&["ws-1a2b3c"])),
        Err(StoreError::Refused(_))
    ));
    assert!(!pins_file(home.path()).exists());

    s.set_window_pins("main", keys(&["ws-1a2b3c"])).unwrap();
    let path = pins_file(home.path());
    std::fs::write(&path, b"{\"windows\": [1, 2]}").unwrap();
    assert_eq!(s.window_pins("main"), Err(StoreError::Unreadable));
    assert_eq!(
        s.set_window_pins("main", keys(&["tab_7F3e"])),
        Err(StoreError::Unreadable)
    );
    assert_eq!(std::fs::read(&path).unwrap(), b"{\"windows\": [1, 2]}");
}

/// The pins file is no group: `index` is not a group id and the list never shows it.
#[test]
fn the_pins_file_is_not_listed_as_a_group() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.set_window_pins("main", keys(&["ws-1a2b3c"])).unwrap();
    s.commit("focus", 0, put(leaf("ws-1a2b3c"))).unwrap();
    let ids: Vec<String> = s.list().unwrap().into_iter().map(|l| l.id).collect();
    assert_eq!(ids, vec![String::from("focus")]);
    assert!(matches!(
        s.commit("index", 0, put(leaf("ws-1a2b3c"))),
        Err(StoreError::InvalidId(_))
    ));
}

#[test]
fn a_files_closes_load_capped_and_ride_along_with_every_write() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    let tab = |n: usize| serde_json::json!({"kind": "tab", "tileKey": "ws-1", "index": n, "tab": "doc:acme:core/a.md"});
    let mut closed: Vec<serde_json::Value> = (0..CLOSED_KEPT + 2).map(tab).collect();
    // Not the shape: dropped, and the file still reads.
    closed.push(serde_json::json!({"kind": "tile"}));
    let stored = serde_json::json!({
        "version": 2,
        "owner": "group",
        "rev": 1,
        "root": { "kind": "leaf", "id": "ws-1", "workspaceId": "ws-1" },
        "closed": closed
    });
    std::fs::write(
        file_of(tmp.path(), "main"),
        serde_json::to_vec(&stored).unwrap(),
    )
    .unwrap();

    let loaded = s.load("main").unwrap().file;
    assert_eq!(
        loaded.closed.len(),
        CLOSED_KEPT,
        "the oldest past the cap are dropped"
    );
    let oldest = serde_json::from_value::<ClosedEntry>(tab(2)).unwrap();
    assert_eq!(loaded.closed.first(), Some(&oldest));

    assert_eq!(s.commit("main", 1, put(leaf("ws-2"))), Ok(2));
    assert_eq!(
        s.load("main").unwrap().file.closed,
        loaded.closed,
        "a put keeps them"
    );
    s.write("main", by(window("main"), 2, vec![place("ws-3")]))
        .unwrap();
    assert_eq!(
        s.load("main").unwrap().file.closed,
        loaded.closed,
        "a kit-op write keeps them"
    );
}

#[test]
fn a_file_with_no_closes_writes_no_closed_key() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    assert_eq!(s.commit("main", 0, put(leaf("ws-1"))), Ok(1));
    let bytes = std::fs::read(file_of(tmp.path(), "main")).unwrap();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert!(
        json.get("closed").is_none(),
        "an older build still reads it"
    );
}

#[test]
fn a_closed_entry_keeps_with_a_key_it_does_not_hold_in_it_or_its_place() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    scratch_space::open_group_space(tmp.path(), &me(), ORG, true).unwrap();
    let place = serde_json::json!({"parent": [], "index": 0, "axis": "row", "sizes": [50, 50]});
    let tile = serde_json::json!({"kind": "tile", "tileKey": "ws-2", "tabs": ["ws-2"], "active": "ws-2", "place": place});
    let mut extra = tile.clone();
    extra["extra"] = serde_json::json!(1);
    let mut extra_in_place = tile.clone();
    extra_in_place["place"]["extra"] = serde_json::json!(1);
    let stored = serde_json::json!({
        "version": 2,
        "owner": "group",
        "rev": 1,
        "root": { "kind": "leaf", "id": "ws-1", "workspaceId": "ws-1" },
        "closed": [extra, extra_in_place]
    });
    std::fs::write(
        file_of(tmp.path(), "main"),
        serde_json::to_vec(&stored).unwrap(),
    )
    .unwrap();

    let entry = serde_json::from_value::<ClosedEntry>(tile).unwrap();
    assert_eq!(
        s.load("main").unwrap().file.closed,
        vec![entry.clone(), entry],
        "both are kept, the key they don't hold ignored"
    );
}

fn closed_tile(id: &str, index: u32) -> serde_json::Value {
    serde_json::json!({
        "kind": "tile", "tileKey": id, "tabs": [id], "active": id,
        "place": {"parent": [], "index": index, "axis": "row", "sizes": [50, 50]}
    })
}

fn entry(value: &serde_json::Value) -> ClosedEntry {
    serde_json::from_value(value.clone()).unwrap()
}

/// A close and its reopen each go in one write with their tree op: the entry is remembered with
/// the close and dropped as the tile comes back where it was.
#[test]
fn a_close_remembers_its_entry_and_the_reopen_puts_it_back() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    let main = by(window("main"), 0, vec![place("ws-1"), place("ws-2")]);
    s.write("main", main).unwrap();
    let ws2 = closed_tile("ws-2", 1);
    let close = vec![
        op(serde_json::json!({"op": "closeToNeighbour", "leafId": "ws-2"})),
        op(serde_json::json!({"op": "remember", "entry": ws2})),
    ];
    s.write("main", by(window("main"), 1, close)).unwrap();
    let closed = s.load("main").unwrap().file;
    assert_eq!(closed.closed, vec![entry(&ws2)]);
    assert_eq!(closed.root, Some(leaf("ws-1")));

    let reopen = op(serde_json::json!({"op": "reopen", "entry": ws2, "leafId": "ws-2"}));
    s.write("main", by(window("main"), 2, vec![reopen]))
        .unwrap();
    let back = s.load("main").unwrap().file;
    assert_eq!(back.closed, vec![]);
    assert!(matches!(
        back.root,
        Some(SavedNode::Split { ref children, .. }) if children == &[leaf("ws-1"), leaf("ws-2")]
    ));
}

/// Another window closes something between a window's read and its reopen: the reopen is rebased
/// onto that head and drops the entry it names, so the other window's close is still there.
#[test]
fn a_reopen_rebased_past_another_windows_close_drops_its_own_entry() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    s.write(
        "main",
        by(
            window("main"),
            0,
            vec![place("ws-1"), place("ws-2"), place("ws-3")],
        ),
    )
    .unwrap();
    let ws2 = closed_tile("ws-2", 1);
    let ws3 = closed_tile("ws-3", 1);
    let close = |id: &str, e: &serde_json::Value| {
        vec![
            op(serde_json::json!({"op": "closeToNeighbour", "leafId": id})),
            op(serde_json::json!({"op": "remember", "entry": e})),
        ]
    };
    s.write("main", by(window("main"), 1, close("ws-2", &ws2)))
        .unwrap();
    // The other window closes ws-3 at rev 3; this one still holds rev 2.
    s.write("main", by(window("other"), 2, close("ws-3", &ws3)))
        .unwrap();
    let reopen = op(serde_json::json!({"op": "reopen", "entry": ws2, "leafId": "ws-2"}));
    assert_eq!(
        s.write("main", by(window("main"), 2, vec![reopen]))
            .map(|p| p.rev),
        Ok(4)
    );
    let head = s.load("main").unwrap().file;
    assert_eq!(
        head.closed,
        vec![entry(&ws3)],
        "the other window's close is kept"
    );
    let held = head.root.as_ref().map(leaf_ids_of).unwrap_or_default();
    assert_eq!(held, ["ws-1", "ws-2"]);
}

fn leaf_ids_of(node: &SavedNode) -> Vec<String> {
    match node {
        SavedNode::Leaf { id, .. } => vec![id.clone()],
        SavedNode::Split { children, .. } => children.iter().flat_map(leaf_ids_of).collect(),
    }
}

/// A tab goes back into a tile with no tree change: the window sends the tab's own ref, and the
/// write that drops its entry is placed.
#[test]
fn a_tab_reopen_as_the_window_sends_it_drops_its_entry() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    s.write("main", by(window("main"), 0, vec![place("ws-1")]))
        .unwrap();
    let tab = serde_json::json!({"kind": "tab", "tileKey": "ws-1", "index": 1, "tab": "ws-t"});
    let remember = op(serde_json::json!({"op": "remember", "entry": tab}));
    s.write("main", by(window("main"), 1, vec![remember]))
        .unwrap();
    assert_eq!(s.load("main").unwrap().file.closed, vec![entry(&tab)]);

    let reopen = op(serde_json::json!({"op": "reopen", "entry": tab, "leafId": "ws-t"}));
    assert_eq!(
        s.write("main", by(window("main"), 2, vec![reopen]))
            .map(|p| p.rev),
        Ok(3)
    );
    let head = s.load("main").unwrap().file;
    assert_eq!(head.closed, vec![]);
    assert_eq!(head.root, Some(leaf("ws-1")));
}

/// An entry the store can't hold: a ref the leaf rule refuses is refused in an op and dropped from
/// a file; tabs listed twice, a place past its sizes or a reopen of a ref the entry doesn't hold
/// are refused as the op is read, and dropped from a file too.
#[test]
fn a_closed_entry_with_a_refused_ref_is_refused_or_dropped() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    s.write("main", by(window("main"), 0, vec![place("ws-1")]))
        .unwrap();
    let bad_ref = closed_tile("not a ref", 0);
    let remember = op(serde_json::json!({"op": "remember", "entry": bad_ref}));
    assert!(matches!(
        s.write("main", by(window("main"), 1, vec![remember])),
        Err(StoreError::InvalidOp(_))
    ));
    assert_eq!(s.load("main").unwrap().file.rev, 1, "nothing was written");

    let mut duplicate_tabs = closed_tile("ws-2", 0);
    duplicate_tabs["tabs"] = serde_json::json!(["ws-2", "ws-2"]);
    let mut past_sizes = closed_tile("ws-2", 0);
    past_sizes["place"]["index"] = serde_json::json!(2);
    for bad in [&duplicate_tabs, &past_sizes] {
        let remember = serde_json::json!({"op": "remember", "entry": bad});
        assert!(crate::groups::ops::parse_op(&remember).is_err(), "{bad}");
    }
    let other =
        serde_json::json!({"op": "reopen", "entry": closed_tile("ws-2", 0), "leafId": "ws-9"});
    assert!(crate::groups::ops::parse_op(&other).is_err());

    let stored = serde_json::json!({
        "version": 2, "owner": "group", "rev": 1,
        "root": { "kind": "leaf", "id": "ws-1", "workspaceId": "ws-1" },
        "closed": [bad_ref, duplicate_tabs, past_sizes, closed_tile("ws-2", 0)]
    });
    std::fs::write(
        file_of(tmp.path(), "main"),
        serde_json::to_vec(&stored).unwrap(),
    )
    .unwrap();
    assert_eq!(
        s.load("main").unwrap().file.closed,
        vec![entry(&closed_tile("ws-2", 0))]
    );
}

fn tabs_op(leaf_id: &str, tabs: &[&str], active: &str) -> KitOp {
    op(serde_json::json!({"op": "tabs", "leafId": leaf_id, "tabs": tabs, "active": active}))
}

/// A window's tabs op reaches the file and comes back after a restart. A tile placed by a ref
/// another tile lists as a tab takes it from that tile, and a tab set without the tile's own ref
/// is refused.
#[test]
fn a_tiles_tabs_written_by_op_survive_a_restart() {
    let tmp = tempdir().unwrap();
    let s = store(tmp.path(), true);
    s.write(
        "main",
        by(window("main"), 0, vec![place("ws-a"), place("ws-b")]),
    )
    .unwrap();
    let tabs = ["ws-a", "story-page:DEMO-63", "notes:scratch"];
    s.write(
        "main",
        by(
            window("main"),
            1,
            vec![tabs_op("ws-a", &tabs, "notes:scratch")],
        ),
    )
    .unwrap();
    drop(s);

    let s = store(tmp.path(), true);
    let root = s.load("main").unwrap().file.root.unwrap();
    assert_eq!(
        crate::groups::ops::leaf_node(&root, "ws-a"),
        Some(tabbed("ws-a", &tabs, "notes:scratch"))
    );
    assert_eq!(
        crate::groups::ops::leaf_node(&root, "ws-b"),
        Some(leaf("ws-b"))
    );

    s.write("main", by(agent("s1"), 2, vec![place("notes:scratch")]))
        .unwrap();
    let root = s.load("main").unwrap().file.root.unwrap();
    assert_eq!(
        crate::groups::ops::leaf_node(&root, "ws-a"),
        Some(tabbed("ws-a", &["ws-a", "story-page:DEMO-63"], "ws-a"))
    );
    assert_eq!(leaves_of(&s, "main"), ["ws-a", "ws-b", "notes:scratch"]);

    match s.write(
        "main",
        by(
            window("main"),
            3,
            vec![tabs_op(
                "ws-b",
                &["story-page:DEMO-64"],
                "story-page:DEMO-64",
            )],
        ),
    ) {
        Err(StoreError::InvalidTree(why)) => assert!(why.contains("own ref"), "{why}"),
        other => panic!("a tab set without its own ref: {other:?}"),
    }
    assert_eq!(s.load("main").unwrap().file.rev, 3, "nothing was written");
}

/// A window's tree op batched with tabs for a tile an agent closed since its base: the rebase
/// runs the tabs as nothing, so the person's swap still lands and nothing collides.
#[test]
fn tabs_for_a_tile_closed_meanwhile_never_fail_the_ops_beside_them() {
    let home = tempdir().unwrap();
    let s = store(home.path(), true);
    s.write(
        "main",
        by(
            window("main"),
            0,
            vec![place("ws-a"), place("ws-b"), place("ws-c")],
        ),
    )
    .unwrap();
    let close = op(serde_json::json!({"op": "close", "leafId": "ws-c"}));
    s.write("main", by(agent("s1"), 1, vec![close])).unwrap();

    let swap = op(serde_json::json!({"op": "swap", "a": "ws-a", "b": "ws-b"}));
    let tabs = tabs_op("ws-c", &["ws-c", "notes:scratch"], "notes:scratch");
    let placed = s
        .write("main", by(window("main"), 1, vec![swap, tabs]))
        .unwrap();
    assert_eq!(placed.rev, 3);
    assert_eq!(leaves_of(&s, "main"), ["ws-b", "ws-a"]);
}
