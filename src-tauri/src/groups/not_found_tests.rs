// SPDX-License-Identifier: MIT
//! The not-found tests: a gone file is named with its likely match, a ref that resolves or holds
//! no path is not, and the ref survives a load and the next write.

use super::*;
use crate::context_query::index::{IndexRoot, IndexState};
use crate::context_query::model::Layer;
use crate::domain::Principal;
use crate::groups::shape::{Axis, OwnerKind};
use crate::groups::store::{Change, StoreWrite, Writer};
use tempfile::tempdir;

fn leaf(id: &str) -> SavedNode {
    SavedNode::Leaf {
        id: id.into(),
        workspace_id: id.into(),
        tabs: vec![],
        active: String::new(),
    }
}

fn row(children: Vec<SavedNode>) -> SavedNode {
    let n = children.len();
    SavedNode::Split {
        axis: Axis::Row,
        children,
        sizes: vec![100.0 / n as f64; n],
    }
}

/// An org folder at `root` whose team `core` holds `files` in its content.
fn org_with(root: &Path, files: &[&str]) {
    for file in files {
        let path = root.join("core/content").join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }
}

/// The context index's snapshot of team `core`'s content under `org_root`.
fn index_of(org_root: &Path) -> Snapshot {
    let mut state = IndexState::default();
    state.reconcile(vec![IndexRoot {
        dir: org_root.join("core/content"),
        org: Some("acme".into()),
        team: Some("core".into()),
        layer: Layer::Team,
    }]);
    state.snapshot(1, true)
}

fn found(root: Option<&SavedNode>, org_root: &Path) -> Vec<NotFound> {
    let files = index_of(org_root);
    let org_root = org_root.to_path_buf();
    not_found_in(
        root,
        &move |org: &str| (org == "acme").then(|| org_root.clone()),
        Some(&files),
    )
}

#[test]
fn a_gone_file_is_named_with_its_one_match() {
    let tmp = tempdir().unwrap();
    org_with(tmp.path(), &["dashboards/pipeline.html", "notes/plan.md"]);
    let tree = row(vec![
        leaf("doc:acme:core/notes/plan.md"),
        leaf("doc:acme:core/old/pipeline.html"),
    ]);
    assert_eq!(
        found(Some(&tree), tmp.path()),
        vec![NotFound {
            leaf: "doc:acme:core/old/pipeline.html".into(),
            path: "core/old/pipeline.html".into(),
            likely: Some("dashboards/pipeline.html".into()),
        }]
    );
}

#[test]
fn a_new_layout_org_looks_in_the_repo_content() {
    let tmp = tempdir().unwrap();
    std::fs::create_dir_all(tmp.path().join("agents")).unwrap();
    std::fs::create_dir_all(tmp.path().join("content/notes")).unwrap();
    std::fs::write(tmp.path().join("content/notes/plan.md"), b"x").unwrap();
    crate::context_repo::invalidate_layout(tmp.path());
    let tree = row(vec![
        leaf("doc:acme:core/notes/plan.md"),
        leaf("doc:acme:core/notes/gone.md"),
    ]);
    let org_root = tmp.path().to_path_buf();
    let names: Vec<String> = not_found_in(
        Some(&tree),
        &move |org: &str| (org == "acme").then(|| org_root.clone()),
        None,
    )
    .into_iter()
    .map(|n| n.leaf)
    .collect();
    assert_eq!(names, ["doc:acme:core/notes/gone.md"]);
}

#[test]
fn two_files_of_the_name_or_none_give_no_match() {
    let tmp = tempdir().unwrap();
    org_with(tmp.path(), &["a/board.html", "b/board.html"]);
    let tree = row(vec![
        leaf("doc:acme:core/board.html"),
        leaf("doc:acme:core/gone.md"),
    ]);
    let names: Vec<(String, Option<String>)> = found(Some(&tree), tmp.path())
        .into_iter()
        .map(|n| (n.leaf, n.likely))
        .collect();
    assert_eq!(
        names,
        [
            ("doc:acme:core/board.html".to_string(), None),
            ("doc:acme:core/gone.md".to_string(), None),
        ]
    );
}

/// The index can still hold the gone file itself: that record is never its own match, so the
/// one other file of its name is.
#[test]
fn the_gone_files_own_record_is_not_its_match() {
    let tmp = tempdir().unwrap();
    org_with(
        tmp.path(),
        &["old/pipeline.html", "dashboards/pipeline.html"],
    );
    let files = index_of(tmp.path());
    std::fs::remove_file(tmp.path().join("core/content/old/pipeline.html")).unwrap();
    let tree = leaf("doc:acme:core/old/pipeline.html");
    let org_root = tmp.path().to_path_buf();
    let rows = not_found_in(
        Some(&tree),
        &move |_: &str| Some(org_root.clone()),
        Some(&files),
    );
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].likely.as_deref(), Some("dashboards/pipeline.html"));
}

/// Before the index's first build finishes, a gone file is named with no match.
#[test]
fn an_index_still_building_gives_no_match() {
    let tmp = tempdir().unwrap();
    org_with(tmp.path(), &["dashboards/pipeline.html"]);
    let mut files = index_of(tmp.path());
    files.ready = false;
    let tree = leaf("doc:acme:core/old/pipeline.html");
    let org_root = tmp.path().to_path_buf();
    let rows = not_found_in(
        Some(&tree),
        &move |_: &str| Some(org_root.clone()),
        Some(&files),
    );
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].likely, None);
}

/// Each org's folder is asked for once, however many refs name it, and an org with no folder
/// once too.
#[test]
fn each_org_root_is_resolved_once() {
    let tmp = tempdir().unwrap();
    org_with(tmp.path(), &["kept.md"]);
    let tree = row(vec![
        leaf("doc:acme:core/a.md"),
        leaf("doc:acme:core/b.md"),
        leaf("doc:acme:core/kept.md"),
        leaf("doc:beta:core/a.md"),
        leaf("doc:beta:core/b.md"),
    ]);
    let asked = std::cell::RefCell::new(Vec::<String>::new());
    let org_root = tmp.path().to_path_buf();
    let rows = not_found_in(
        Some(&tree),
        &|org: &str| {
            asked.borrow_mut().push(org.to_owned());
            (org == "acme").then(|| org_root.clone())
        },
        None,
    );
    assert_eq!(*asked.borrow(), ["acme", "beta"]);
    let refs: Vec<&str> = rows.iter().map(|n| n.leaf.as_str()).collect();
    assert_eq!(refs, ["doc:acme:core/a.md", "doc:acme:core/b.md"]);
}

/// With no index snapshot the gone file is still named, with no match.
#[test]
fn no_index_gives_no_match() {
    let tmp = tempdir().unwrap();
    org_with(tmp.path(), &["dashboards/pipeline.html"]);
    let tree = leaf("doc:acme:core/old/pipeline.html");
    let org_root = tmp.path().to_path_buf();
    let rows = not_found_in(Some(&tree), &move |_: &str| Some(org_root.clone()), None);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].likely, None);
}

/// A tab is checked like a tile, each ref once; other refs, and a ref of an org this Mac has no
/// folder for, are left out.
#[test]
fn tabs_count_and_other_refs_and_orgs_are_left_out() {
    let tmp = tempdir().unwrap();
    org_with(tmp.path(), &["kept.md"]);
    let tabbed = SavedNode::Leaf {
        id: "ws-1".into(),
        workspace_id: "ws-1".into(),
        tabs: vec!["ws-1".into(), "doc:acme:core/gone.md".into()],
        active: "ws-1".into(),
    };
    let tree = row(vec![
        tabbed,
        leaf("doc:acme:core/gone.md"),
        leaf("doc:acme:core/kept.md"),
        leaf("doc:beta:core/gone.md"),
        leaf("agent:acme:core/dev"),
        leaf("story-page:DEMO-63"),
    ]);
    let refs: Vec<String> = found(Some(&tree), tmp.path())
        .into_iter()
        .map(|n| n.leaf)
        .collect();
    assert_eq!(refs, ["doc:acme:core/gone.md"]);
    assert!(found(None, tmp.path()).is_empty());
}

#[test]
fn the_row_is_camel_case_with_ref_path_and_match() {
    let row = NotFound {
        leaf: "doc:acme:core/a.md".into(),
        path: "core/a.md".into(),
        likely: None,
    };
    assert_eq!(
        serde_json::to_value(&row).unwrap(),
        serde_json::json!({"ref": "doc:acme:core/a.md", "path": "core/a.md"})
    );
}

/// The store keeps a ref whose file is gone on load and through the next write.
#[test]
fn a_gone_ref_survives_a_load_and_the_next_write() {
    let home = tempdir().unwrap();
    let s = GroupStore::at(home.path(), &Principal::from(42u64), "acme", true).unwrap();
    s.commit(
        "main",
        0,
        Change::Put {
            owner: OwnerKind::Group,
            root: Some(leaf("doc:acme:core/gone.md")),
        },
    )
    .unwrap();
    let loaded = s.load("main").unwrap();
    assert!(loaded.dropped.is_empty());
    let place = crate::groups::ops::parse_op(
        &serde_json::json!({"op": "place", "leafId": "agent:acme:core/dev"}),
    )
    .unwrap();
    s.write(
        "main",
        StoreWrite {
            writer: Writer::Person {
                window: "main".into(),
            },
            base_rev: 1,
            owner: OwnerKind::Group,
            ops: vec![place],
        },
    )
    .unwrap();
    let root = s.load("main").unwrap().file.root.unwrap();
    let SavedNode::Split { children, .. } = root else {
        panic!("a split");
    };
    assert_eq!(children[0], leaf("doc:acme:core/gone.md"));
}
