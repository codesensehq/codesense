// SPDX-License-Identifier: MIT
use std::fs;
use std::path::Path;
use std::time::{Duration, Instant};

use super::*;
use crate::commands::pipeline_scanner::scan_cache::seams;
use crate::commands::pipeline_scanner::{
    build, default_summary_headings, walk, DerivedPipelineTree, DocRef, MainDoc,
    MetadataValidityConfig, ScanStats,
};

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn doc(name: &str, pending: bool) -> DocRef {
    DocRef {
        file_name: name.into(),
        file_path: format!("/t/{name}"),
        metadata_valid: true,
        metadata_invalid_reason: None,
        subject_id: None,
        source_team: None,
        overrides_team: None,
        pending,
    }
}

fn dir(rel: &str, pending: bool) -> DerivedPipelineTree {
    DerivedPipelineTree {
        dir_path: rel.into(),
        dir_name: rel.into(),
        absolute_dir_path: format!("/t/{rel}"),
        stories: Vec::new(),
        docs: Vec::new(),
        sub_epics: Vec::new(),
        order: None,
        order_error: None,
        main_doc: None,
        pending,
        progress: None,
    }
}

/// A tree from the middle of a streaming scan: a read doc, an unread one, an
/// unread main doc and an unlisted dir.
fn partial_tree() -> DerivedPipelineTree {
    let mut root = dir("", false);
    root.docs = vec![doc("read.md", false), doc("unread.md", true)];
    root.main_doc = Some(MainDoc {
        file_path: "/t/README.md".into(),
        title_meta: None,
        story_id: None,
        status: None,
        sprint: None,
        metadata_valid: true,
        metadata_invalid_reason: None,
        supporting_docs: None,
        purpose_text: None,
        subject_id: None,
        pending: true,
    });
    root.sub_epics = vec![dir("later", true)];
    root.progress = Some(ScanProgress {
        files_seen: 3,
        files_pending: 2,
        dirs_pending: 1,
        stopped: false,
    });
    root
}

#[test]
fn pending_shapes_round_trip_with_camel_case_progress() {
    let tree = partial_tree();
    let json = serde_json::to_value(&tree).unwrap();
    assert_eq!(
        json["progress"],
        serde_json::json!({
            "filesSeen": 3,
            "filesPending": 2,
            "dirsPending": 1,
            "stopped": false,
        })
    );
    assert_eq!(json["docs"][1]["pending"], true);
    assert_eq!(json["mainDoc"]["pending"], true);
    assert_eq!(json["subEpics"][0]["pending"], true);
    let back: DerivedPipelineTree = serde_json::from_value(json).unwrap();
    assert_eq!(back, tree);
}

#[test]
fn pending_shapes_leave_a_complete_tree_as_it_was() {
    let mut tree = partial_tree();
    tree.docs[1].pending = false;
    tree.main_doc.as_mut().unwrap().pending = false;
    tree.sub_epics[0].pending = false;
    tree.progress = None;
    let json = serde_json::to_string(&tree).unwrap();
    assert!(!json.contains("pending"), "{json}");
    assert!(!json.contains("progress"), "{json}");
    // A payload from before the fields reads as complete.
    let back: DerivedPipelineTree = serde_json::from_str(&json).unwrap();
    assert_eq!(back, tree);
}

/// Before `resolve` reads anything, a story-kind file is a pending doc, the
/// main doc is pending with only its path, a supporting doc is as it will be,
/// and a dir not listed yet is pending and empty. Once all is read, nothing
/// is pending.
#[test]
fn pending_shapes_before_anything_is_read() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write(&root.join("README.md"), "# Root\n\n## Purpose\n\nRoot.\n");
    write(
        &root.join("story-1.md"),
        "---\ntype: story\nstatus: todo\n---\n# S\n",
    );
    write(&root.join("board.excalidraw"), "{}");
    write(&root.join("sub/a.md"), "# A\n");
    let stats = ScanStats::new();
    let meta_cfg = MetadataValidityConfig::default();
    let mut listing = walk::DirListing::new(root, String::new(), "");
    seams::set_list_budget(Some(1));
    walk::walk(&mut listing, &stats);
    seams::set_list_budget(None);
    assert_eq!(listing.listed, 1, "the root alone is listed");

    let tree = build::build(&listing, &[], &meta_cfg, None);
    let pending: Vec<(&str, bool)> = tree
        .docs
        .iter()
        .map(|doc| (doc.file_name.as_str(), doc.pending))
        .collect();
    assert_eq!(pending, [("story-1.md", true), ("board.excalidraw", false)]);
    assert!(tree.stories.is_empty());
    let main = tree.main_doc.as_ref().unwrap();
    assert!(main.pending && main.file_path.ends_with("README.md"));
    assert_eq!(
        (main.purpose_text.as_ref(), main.title_meta.as_ref()),
        (None, None)
    );
    let [sub] = &tree.sub_epics[..] else {
        panic!("one sub-dir");
    };
    assert!(sub.pending && sub.docs.is_empty() && sub.sub_epics.is_empty());
    assert!(!tree.pending && tree.progress.is_none());

    walk::walk(&mut listing, &stats);
    let slots = walk::resolve(&listing, &default_summary_headings(), None, &stats);
    let json = serde_json::to_string(&build::build(&listing, &slots, &meta_cfg, None)).unwrap();
    assert!(!json.contains("pending"), "{json}");
}

#[test]
fn budget_for_command() {
    let now = Instant::now();
    let ScanBudget::Deadline(deadline) = ScanBudget::for_command(None, now) else {
        panic!("no channel: a deadline");
    };
    assert_eq!(deadline, now + Duration::from_secs(10));
    let sink: Sink = Box::new(|_| Ok(()));
    let ScanBudget::Stream { stop, .. } = ScanBudget::for_command(Some(sink), now) else {
        panic!("a channel: a stream");
    };
    assert_eq!(stop, now + Duration::from_secs(120));
}

#[test]
fn partial_cadence_starts_at_750_ms_then_follows_the_cost() {
    let start = Instant::now();
    let ms = Duration::from_millis;
    let mut cadence = Cadence::new(start);
    assert!(!cadence.is_due(start + ms(749)));
    assert!(cadence.is_due(start + ms(750)));
    // The next is 8 × the cost after the last, from 2 s to 10 s.
    for (cost, interval) in [(100, 2_000), (500, 4_000), (5_000, 10_000)] {
        let at = start + ms(1_000);
        cadence.note_sent(at, ms(cost));
        assert!(!cadence.is_due(at + ms(interval - 1)), "cost {cost} ms");
        assert!(cadence.is_due(at + ms(interval)), "cost {cost} ms");
    }
}

#[test]
fn partial_cadence_skips_an_unchanged_key_and_ends_with_the_final_tree() {
    let start = Instant::now();
    let ms = Duration::from_millis;
    let sent = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let into = std::rc::Rc::clone(&sent);
    let sink: Sink = Box::new(move |json| {
        into.borrow_mut().push(json);
        Ok(())
    });
    let budget = ScanBudget::for_command(Some(sink), start);
    budget.arm_partials(&MetadataValidityConfig::default());
    let ScanBudget::Stream { partials, .. } = &budget else {
        unreachable!()
    };
    let offer = |at: u64, key: PartialKey| {
        let render = |_: &MetadataValidityConfig| Some(format!("{key:?}"));
        partials
            .borrow_mut()
            .offer_partial(start + ms(at), key, render);
    };
    offer(500, (1, 0, 0)); // not due yet
    offer(800, (1, 0, 0)); // the first
    offer(900, (2, 0, 0)); // not due again yet
    offer(2_800, (1, 0, 0)); // due, but nothing new
    offer(2_900, (2, 5, 0)); // due and new
    budget.close_partials();
    offer(9_000, (3, 9, 0)); // after the final tree
    assert_eq!(*sent.borrow(), ["(1, 0, 0)", "(2, 5, 0)"]);
    assert_eq!(budget.partials_sent(), (2, Some(ms(800))));
}
