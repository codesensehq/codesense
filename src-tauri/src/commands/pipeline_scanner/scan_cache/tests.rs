// SPDX-License-Identifier: MIT
//! The scan cache: a warm scan reads nothing, a change re-reads only what
//! changed, the output matches an uncached scan, and a scan cut short keeps
//! its work.

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use super::super::partial::Sink;
use super::super::{
    default_summary_headings, scan_and_heal_index, scan_for_bench, BenchScanCache,
    DerivedPipelineTree, MetadataValidityConfig, ScanBudget,
};
use super::seams::{self, Counts};
use super::{
    scan_cache_for, stamp_of, EntryParse, MainParse, ScanParse, ScanParseCache,
    SharedScanParseCache,
};
use crate::content_engine::mtime_cache::{clock, lock_recover, shared, FileStamp, RACY_WINDOW};
use crate::install::frontmatter_cache::{FrontmatterCache, SharedFrontmatterCache};
use crate::perf_support::shaped_tree::settle;

mod persisted;
mod stream;

/// The partial trees a streaming scan sent, as JSON.
type Sent = Rc<RefCell<Vec<String>>>;

/// A sink that keeps every partial in `sent`.
fn sink_into(sent: &Sent) -> Sink {
    let into = Rc::clone(sent);
    Box::new(move |json: String| {
        into.borrow_mut().push(json);
        Ok(())
    })
}

/// `tree` and every dir under it, breadth first.
fn nodes(tree: &DerivedPipelineTree) -> Vec<&DerivedPipelineTree> {
    let mut all = vec![tree];
    let mut at = 0;
    while at < all.len() {
        let next = all[at];
        all.extend(&next.sub_epics);
        at += 1;
    }
    all
}

fn write(path: &Path, body: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
    settle(path).unwrap();
}

fn set_mtime(path: &Path, time: SystemTime) {
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(time)
        .unwrap();
}

fn append(path: &Path, text: &str) {
    let mut body = fs::read_to_string(path).unwrap();
    body.push_str(text);
    fs::write(path, body).unwrap();
    settle(path).unwrap();
}

fn stamp(path: &Path) -> FileStamp {
    stamp_of(&fs::metadata(path).unwrap()).unwrap()
}

fn is_cached(cache: &SharedScanParseCache, path: &Path, stamp: FileStamp) -> bool {
    lock_recover(cache).get(path, stamp).is_some()
}

fn cached_files(cache: &SharedScanParseCache) -> usize {
    lock_recover(cache).len()
}

const STORY: &str = "---\ntype: story\nstatus: todo\nsource_repo: org/repo\n";

/// The mixed tree, 21 files: 3 `source_repo` stories, 2 orphan stories, 4 docs
/// with frontmatter, 3 without, 2 html with `cs:*` tags, 2 without, 3 READMEs
/// and 2 files inherited from the parent team.
pub(in crate::commands::pipeline_scanner) struct Mixed {
    _tmp: tempfile::TempDir,
    own: PathBuf,
    parent: PathBuf,
    stories: Vec<PathBuf>,
}

pub(in crate::commands::pipeline_scanner) fn mixed() -> Mixed {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write(
        &root.join("org.yml"),
        "slug: acme/ctx\ndisplay_name: Acme\ncreated_at: \"2026-01-01T00:00:00Z\"\n",
    );
    write(
        &root.join("people.yml"),
        "people:\n  - github_user_id: 1\n    github_username: alice\n",
    );
    write(
        &root.join("teams.yml"),
        "teams:\n  - name: default\n    parent_team: parent\n  - name: parent\n",
    );
    for team in ["default", "parent"] {
        fs::create_dir_all(root.join(team).join("content")).unwrap();
        write(
            &root.join(team).join("config/sharing.yml"),
            "share: ['content/**']\n",
        );
    }
    let own = root.join("default/content");
    let parent = root.join("parent/content");

    let mut stories = Vec::new();
    for (i, id) in ["A-1", "A-2", "A-3"].iter().enumerate() {
        let path = own.join(format!("epic/{}-story.md", i + 1));
        write(&path, &format!("{STORY}story_id: {id}\n---\n# {id}\n"));
        stories.push(path);
    }
    for i in 4..=5 {
        write(
            &own.join(format!("epic/{i}-orphan.md")),
            "---\ntype: story\nstatus: todo\n---\n# Orphan\n",
        );
    }
    for i in 1..=4 {
        write(
            &own.join(format!("notes/doc-{i}.md")),
            &format!("---\ntitle: Doc {i}\n---\n# Doc {i}\n"),
        );
    }
    for i in 1..=3 {
        write(&own.join(format!("notes/plain-{i}.md")), "# Plain\n");
    }
    for name in ["a", "b"] {
        write(
            &own.join(format!("pages/{name}.html")),
            "<html><head><meta name=\"cs:status\" content=\"todo\"><title>T</title></head></html>",
        );
    }
    for name in ["c", "d"] {
        write(
            &own.join(format!("pages/{name}.html")),
            "<html><head><title>T</title></head></html>",
        );
    }
    for dir in ["epic", "notes", "pages"] {
        write(
            &own.join(dir).join("README.md"),
            &format!("# {dir}\n\n## Purpose\n\nThe {dir} folder.\n\n## Story\n\nMore.\n"),
        );
    }
    write(&parent.join("epic/p1.md"), "# Parent one\n");
    write(&parent.join("notes/p2.md"), "---\ntitle: Parent two\n---\n");

    Mixed {
        _tmp: tmp,
        own,
        parent,
        stories,
    }
}

/// A frontmatter cache that indexes `stories`.
fn indexed(stories: &[PathBuf]) -> SharedFrontmatterCache {
    let fc = FrontmatterCache::shared(FrontmatterCache::new());
    for story in stories {
        FrontmatterCache::refresh_under_lock(&fc, story, "default");
    }
    fc
}

fn scan_full(
    fc: Option<&SharedFrontmatterCache>,
    cache: Option<&SharedScanParseCache>,
    content: &Path,
    scope: &str,
    headings: &[String],
) -> Result<DerivedPipelineTree, String> {
    seams::take_counts();
    scan_and_heal_index(
        fc,
        cache,
        content,
        "",
        scope,
        "",
        headings,
        &MetadataValidityConfig::default(),
        ScanBudget::for_command(None, std::time::Instant::now()),
    )
}

fn scan(
    fc: Option<&SharedFrontmatterCache>,
    cache: &SharedScanParseCache,
    content: &Path,
) -> (DerivedPipelineTree, Counts) {
    let tree = scan_full(fc, Some(cache), content, "", &default_summary_headings()).unwrap();
    (tree, seams::take_counts().unwrap())
}

/// A scan with no wall-clock deadline, for trees large enough that an
/// unoptimized cold scan could outlast the command's.
fn scan_without_deadline(
    fc: &SharedFrontmatterCache,
    cache: &SharedScanParseCache,
    content: &Path,
) -> Counts {
    let snapshot = FrontmatterCache::snapshot(fc);
    let bench = BenchScanCache(Arc::clone(cache));
    let (_, counts) = scan_for_bench(content, &snapshot, &bench).unwrap();
    (counts.hits, counts.inline, counts.stale)
}

fn json(tree: &DerivedPipelineTree) -> String {
    serde_json::to_string(tree).unwrap()
}

fn fresh_cache() -> SharedScanParseCache {
    shared(ScanParseCache::new())
}

// ----- AC 1: a warm scan reads nothing -----------------------------------

#[test]
fn warm_rescan_of_the_mixed_tree_reads_no_file() {
    let m = mixed();
    let fc = indexed(&m.stories);
    let cache = fresh_cache();

    let (_, (hits, inline, stale)) = scan(Some(&fc), &cache, &m.own);
    assert_eq!(
        (hits, inline, stale),
        (3, 18, 0),
        "cold: the indexed stories are hits, every other file is read once"
    );

    let (_, (hits, inline, stale)) = scan(Some(&fc), &cache, &m.own);
    assert_eq!(
        (hits, inline, stale),
        (21, 0, 0),
        "warm: READMEs and inherited files included, nothing is read"
    );
}

// ----- AC 2: only changes are re-read ------------------------------------

#[test]
fn a_doc_edit_rereads_only_that_doc() {
    let m = mixed();
    let fc = indexed(&m.stories);
    let cache = fresh_cache();
    scan(Some(&fc), &cache, &m.own);

    let doc = m.own.join("notes/doc-2.md");
    write(&doc, "---\ntitle: Doc two, edited\n---\n# Doc 2\n");
    let (tree, (hits, inline, _)) = scan(Some(&fc), &cache, &m.own);
    assert_eq!((hits, inline), (20, 1));
    assert!(json(&tree).contains("doc-2.md"));
}

#[test]
fn a_same_mtime_edit_of_another_size_is_a_miss() {
    let m = mixed();
    let cache = fresh_cache();
    let doc = m.own.join("notes/plain-1.md");
    let mtime = fs::metadata(&doc).unwrap().modified().unwrap();
    scan(None, &cache, &m.own);

    fs::write(&doc, "---\ntitle: Grew\n---\n# Plain, longer now\n").unwrap();
    set_mtime(&doc, mtime);
    assert_eq!(fs::metadata(&doc).unwrap().modified().unwrap(), mtime);
    let (_, (_, inline, _)) = scan(None, &cache, &m.own);
    assert_eq!(inline, 1, "the size half of the stamp catches it");
}

#[test]
fn an_edited_indexed_story_takes_the_stale_path_then_is_a_hit() {
    let m = mixed();
    let fc = indexed(&m.stories);
    let cache = fresh_cache();
    scan(Some(&fc), &cache, &m.own);

    let story = &m.stories[0];
    write(
        story,
        &format!("{STORY}story_id: A-1\n---\n# A-1, edited\n"),
    );
    let (_, (_, inline, stale)) = scan(Some(&fc), &cache, &m.own);
    assert_eq!((inline, stale), (1, 1));

    // The index still holds the old read; the scan cache serves the new one.
    let (_, (_, inline, stale)) = scan(Some(&fc), &cache, &m.own);
    assert_eq!((inline, stale), (0, 1));
}

#[test]
fn a_readme_edit_rereads_only_that_readme() {
    let m = mixed();
    let fc = indexed(&m.stories);
    let cache = fresh_cache();
    scan(Some(&fc), &cache, &m.own);

    let readme = m.own.join("notes/README.md");
    append(&readme, "\nAppended.\n");
    let (_, (hits, inline, _)) = scan(Some(&fc), &cache, &m.own);
    assert_eq!((hits, inline), (20, 1));
}

#[test]
fn a_deleted_file_is_pruned_only_after_a_complete_unscoped_walk() {
    let m = mixed();
    let cache = fresh_cache();
    scan(None, &cache, &m.own);
    let doc = m.own.join("notes/doc-1.md");
    let doc_stamp = stamp(&doc);
    assert!(is_cached(&cache, &doc, doc_stamp));
    fs::remove_file(&doc).unwrap();

    // A scoped scan sees only part of the root.
    scan_full(
        None,
        Some(&cache),
        &m.own,
        "notes",
        &default_summary_headings(),
    )
    .unwrap();
    assert!(
        is_cached(&cache, &doc, doc_stamp),
        "kept after a scoped scan"
    );

    // A scan cut short didn't see every file.
    seams::set_read_budget(Some(0));
    let cut = scan_full(None, Some(&cache), &m.own, "", &default_summary_headings());
    seams::set_read_budget(None);
    let error = cut.unwrap_err();
    assert!(error.contains("timed out"), "{error}");
    assert!(
        is_cached(&cache, &doc, doc_stamp),
        "kept after a scan cut short"
    );

    let before = cached_files(&cache);
    scan(None, &cache, &m.own);
    assert!(
        !is_cached(&cache, &doc, doc_stamp),
        "pruned after a complete walk"
    );
    assert_eq!(cached_files(&cache), before - 1);
}

#[test]
fn two_roots_scanned_alternately_both_stay_warm() {
    let a = mixed();
    let b = mixed();
    let cache_a = scan_cache_for(&a.own);
    let cache_b = scan_cache_for(&b.own);
    scan(None, &cache_a, &a.own);
    scan(None, &cache_b, &b.own);

    let (_, (_, inline, _)) = scan(None, &scan_cache_for(&a.own), &a.own);
    assert_eq!(inline, 0, "B's prune left A's entries");
    let (_, (_, inline, _)) = scan(None, &scan_cache_for(&b.own), &b.own);
    assert_eq!(inline, 0, "A's prune left B's entries");
}

#[test]
fn an_inherited_file_survives_the_childs_prune() {
    let m = mixed();
    let cache = fresh_cache();
    let inherited = m.parent.join("epic/p1.md");
    scan(None, &cache, &m.own);
    scan(None, &cache, &m.own);
    assert!(is_cached(&cache, &inherited, stamp(&inherited)));

    let (tree, (_, inline, _)) = scan(None, &cache, &m.own);
    assert_eq!(inline, 0, "the inherited files are hits too");
    assert!(json(&tree).contains("p1.md"));
}

#[test]
fn changed_summary_headings_reread_the_readmes() {
    let m = mixed();
    let cache = fresh_cache();
    scan(None, &cache, &m.own);

    let story_first = vec!["Story".to_string()];
    let tree = scan_full(None, Some(&cache), &m.own, "", &story_first).unwrap();
    let (hits, inline, _) = seams::take_counts().unwrap();
    assert_eq!(
        (hits, inline),
        (18, 3),
        "only the three READMEs depend on the headings"
    );
    // ...and the output is the uncached output for those headings.
    let uncached = scan_full(None, None, &m.own, "", &story_first).unwrap();
    assert_eq!(json(&tree), json(&uncached));
    assert!(json(&tree).contains("More."));
}

// ----- AC 3: same output ------------------------------------------------

/// The mixed tree scanned with the scan cache, cold and warm, is the tree an
/// uncached scan gives.
pub(in crate::commands::pipeline_scanner) fn assert_cached_scans_match_uncached(m: &Mixed) {
    let fc = indexed(&m.stories);
    let headings = default_summary_headings();
    let uncached = json(&scan_full(Some(&fc), None, &m.own, "", &headings).unwrap());
    let cache = fresh_cache();
    let cold = json(&scan_full(Some(&fc), Some(&cache), &m.own, "", &headings).unwrap());
    let warm = json(&scan_full(Some(&fc), Some(&cache), &m.own, "", &headings).unwrap());
    assert_eq!(cold, uncached, "cold scan with the cache");
    assert_eq!(warm, uncached, "warm scan with the cache");
    let (_, inline, _) = seams::take_counts().unwrap();
    assert_eq!(inline, 0, "the warm scan was served from the cache");
}

fn general_epic() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let content = tmp.path().join("repo/general/content");
    let epic = content.join("epic");
    fs::create_dir_all(&epic).unwrap();
    (tmp, content, epic)
}

#[test]
fn a_story_missing_from_the_index_heals_from_a_cached_parse() {
    let (_tmp, content, epic) = general_epic();
    let story = epic.join("1-heal.md");
    write(&story, &format!("{STORY}story_id: H-1\n---\n# H-1\n"));
    let cache = fresh_cache();
    // Parsed and cached by a scan that had no index.
    scan(None, &cache, &content);

    let fc = FrontmatterCache::shared(FrontmatterCache::new());
    let (_, (hits, inline, _)) = scan(Some(&fc), &cache, &content);
    assert_eq!((hits, inline), (1, 0), "served from the scan cache");
    let snap = FrontmatterCache::snapshot(&fc);
    let resolved = crate::commands::dashboard_launch::resolve_story_path_in(&snap, "H-1")
        .expect("the gap was still reported and re-indexed");
    assert_eq!(resolved.team, "general");
}

#[test]
fn a_story_whose_index_entry_has_another_id_heals_from_a_cached_parse() {
    let (_tmp, content, epic) = general_epic();
    let story = epic.join("1-heal.md");
    write(&story, &format!("{STORY}---\n# No id yet\n"));
    let fc = FrontmatterCache::shared(FrontmatterCache::new());
    // The index read the file before its story_id landed.
    FrontmatterCache::refresh_under_lock(&fc, &story, "general");
    write(&story, &format!("{STORY}story_id: H-2\n---\n# H-2\n"));
    let cache = fresh_cache();
    scan(None, &cache, &content);

    let (_, (_, inline, stale)) = scan(Some(&fc), &cache, &content);
    assert_eq!(
        (inline, stale),
        (0, 1),
        "stale entry, served from the scan cache"
    );
    let snap = FrontmatterCache::snapshot(&fc);
    crate::commands::dashboard_launch::resolve_story_path_in(&snap, "H-2")
        .expect("the gap was still reported and re-indexed");
}

// ----- AC 4: a scan cut short keeps its work -----------------------------

#[test]
fn a_scan_cut_short_keeps_the_parses_it_made() {
    let tmp = tempfile::tempdir().unwrap();
    let content = tmp.path();
    let n = 12;
    for i in 0..n {
        write(
            &content.join(format!("doc-{i:02}.md")),
            &format!("# Doc {i}\n"),
        );
    }
    let cache = fresh_cache();
    let k = 5;
    seams::set_read_budget(Some(k));
    let cut = scan_full(None, Some(&cache), content, "", &default_summary_headings());
    seams::set_read_budget(None);
    let error = cut.unwrap_err();
    assert!(error.contains("timed out"), "{error}");
    assert!(error.contains("what was read is kept"), "{error}");
    assert_eq!(cached_files(&cache), k, "the k parses were kept");

    // The retry reads only what the cut left.
    let (_, (hits, inline, _)) = scan(None, &cache, content);
    assert_eq!((hits, inline), (k, n - k));
}

#[test]
fn a_file_that_changes_during_its_read_is_used_but_not_stored() {
    let tmp = tempfile::tempdir().unwrap();
    let content = tmp.path();
    let moving = content.join("moving.md");
    let still = content.join("still.md");
    write(&moving, "---\ntitle: Before\n---\n");
    write(&still, "# Still\n");
    let target = moving.clone();
    let mut fired = false;
    seams::set_before_restat(Some(Box::new(move |path: &Path| {
        if path == target && !fired {
            fired = true;
            append(path, "# Written during the read\n");
        }
    })));
    let cache = fresh_cache();
    let first = scan(None, &cache, content);
    seams::set_before_restat(None);

    assert!(
        json(&first.0).contains("moving.md"),
        "the scan used the parse"
    );
    assert!(
        !is_cached(&cache, &moving, stamp(&moving)),
        "but didn't store it"
    );
    assert!(is_cached(&cache, &still, stamp(&still)));
    let (_, (hits, inline, _)) = scan(None, &cache, content);
    assert_eq!((hits, inline), (1, 1));
}

// ----- The racy-clean guard: a read too close to its mtime isn't stored ---

const RACY: &str = "---\ntype: story\nstatus: backlog\n---\n# Racy\n";

#[test]
fn a_same_tick_rewrite_is_seen_by_the_next_scan() {
    let tmp = tempfile::tempdir().unwrap();
    let content = tmp.path();
    let story = content.join("racy.md");
    write(&story, RACY);
    let before = stamp(&story);
    let mtime = fs::metadata(&story).unwrap().modified().unwrap();
    let _clock = clock::set_now(mtime);
    let cache = fresh_cache();

    let (tree, (hits, inline, _)) = scan(None, &cache, content);
    assert_eq!((hits, inline), (0, 1));
    assert!(json(&tree).contains("\"status\":\"backlog\""));
    assert_eq!(cached_files(&cache), 0, "served, not stored");

    // A same-length rewrite in the same tick keeps the stamp.
    fs::write(&story, RACY.replace("backlog", "blocked")).unwrap();
    set_mtime(&story, mtime);
    assert_eq!(stamp(&story), before);
    let (tree, (hits, inline, _)) = scan(None, &cache, content);
    assert_eq!((hits, inline), (0, 1), "the next scan reads it again");
    assert!(json(&tree).contains("\"status\":\"blocked\""));
    assert_eq!(
        json(&tree),
        json(&scan_full(None, None, content, "", &default_summary_headings()).unwrap())
    );
    assert_eq!(cached_files(&cache), 0);
}

#[test]
fn a_rewrite_during_the_read_onto_its_tick_is_not_stored() {
    let tmp = tempfile::tempdir().unwrap();
    let content = tmp.path();
    let story = content.join("racy.md");
    write(&story, RACY);
    let mtime = fs::metadata(&story).unwrap().modified().unwrap();
    let _clock = clock::set_now(mtime);
    // The read starts within the window; before its re-stat the clock passes the window and a
    // same-length rewrite lands on the same mtime, so the re-stat still matches.
    let target = story.clone();
    let mut later = None;
    seams::set_before_restat(Some(Box::new(move |path: &Path| {
        if path == target && later.is_none() {
            later = Some(clock::set_now(mtime + RACY_WINDOW));
            fs::write(path, RACY.replace("backlog", "blocked")).unwrap();
            set_mtime(path, mtime);
        }
    })));
    let cache = fresh_cache();
    let (tree, _) = scan(None, &cache, content);
    seams::set_before_restat(None);

    assert!(
        json(&tree).contains("\"status\":\"backlog\""),
        "the scan used its read"
    );
    assert_eq!(cached_files(&cache), 0, "but didn't store it");
    let (tree, (hits, inline, _)) = scan(None, &cache, content);
    assert_eq!((hits, inline), (0, 1), "the next scan reads it again");
    assert!(json(&tree).contains("\"status\":\"blocked\""));
}

#[test]
fn an_old_file_is_stored_and_served_warm() {
    let tmp = tempfile::tempdir().unwrap();
    let content = tmp.path();
    let story = content.join("old.md");
    write(&story, RACY);
    let mtime = fs::metadata(&story).unwrap().modified().unwrap();
    let _clock = clock::set_now(mtime + RACY_WINDOW + Duration::from_nanos(1));
    let cache = fresh_cache();

    let (_, (_, inline, _)) = scan(None, &cache, content);
    assert_eq!(inline, 1);
    assert!(is_cached(&cache, &story, stamp(&story)));
    let (_, (hits, inline, _)) = scan(None, &cache, content);
    assert_eq!((hits, inline), (1, 0), "the second scan reads nothing");
}

// ----- The walk, resolve and build passes: one tree in every mode ----------

/// The scan in each mode, with and without caches, on the same trees and
/// callers: one tree, the same counters, and cuts and failures in the
/// listing's (breadth-first) order.
mod split {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    use super::{
        fresh_cache, is_cached, json, mixed, nodes, seams, sink_into, stamp, write, Sent, STORY,
    };
    use crate::commands::pipeline_scanner::scan_cache::{ScanSession, SharedScanParseCache};
    use crate::commands::pipeline_scanner::{
        default_summary_headings, scan_dir, scan_outcome, walk, DerivedPipelineTree,
        MetadataValidityConfig, PhaseAccum, ScanBudget, ScanStats,
    };
    use crate::context_repo::caller_scope::CallerScope;
    use crate::install::frontmatter_cache::FrontmatterCache;
    use crate::perf_support::shaped_tree::{ShapeMix, ShapedTree};

    /// A configured main doc name, so a dir with an `Epic.md` story takes it
    /// as its main doc; every other dir falls back to the README names.
    const MAIN_DOC: &str = "Epic.md";

    /// How a scan runs.
    struct Scan<'a> {
        fc: Option<&'a FrontmatterCache>,
        caller: CallerScope,
        /// A deadline scan (the command's), or an unbounded one.
        deadline: bool,
    }

    /// What a scan gave and counted.
    #[derive(Debug, PartialEq)]
    struct Counters {
        hits: usize,
        inline: usize,
        stale: usize,
        misses: usize,
        missed_paths: Vec<PathBuf>,
        index_gaps: Vec<PathBuf>,
        read_failure: Option<String>,
        /// The paths looked up in the scan cache, sorted.
        live: Option<Vec<PathBuf>>,
    }

    fn run(
        root: &Path,
        scan: &Scan,
        cache: Option<&SharedScanParseCache>,
        until: Option<Instant>,
    ) -> (Result<DerivedPipelineTree, String>, Counters) {
        let budget = until.map_or(ScanBudget::Unbounded, ScanBudget::Deadline);
        run_with(root, scan, cache, budget)
    }

    /// A streaming budget whose partials land in the returned list.
    fn stream() -> (ScanBudget, Sent) {
        let sent = Sent::default();
        let budget = ScanBudget::for_command(Some(sink_into(&sent)), Instant::now());
        (budget, sent)
    }

    fn run_with(
        root: &Path,
        scan: &Scan,
        cache: Option<&SharedScanParseCache>,
        budget: ScanBudget,
    ) -> (Result<DerivedPipelineTree, String>, Counters) {
        budget.arm_partials(&MetadataValidityConfig::default());
        let stats = ScanStats {
            view: crate::context_repo::inheritance::view_for_content(root),
            caller: scan.caller.clone(),
            budget,
            scan: cache.map(|cache| ScanSession::new(Arc::clone(cache), true)),
            ..ScanStats::new()
        };
        let tree = scan_dir(
            root,
            String::new(),
            MAIN_DOC,
            &default_summary_headings(),
            scan.fc,
            &stats,
            &MetadataValidityConfig::default(),
        );
        let result = scan_outcome(tree, &stats);
        let live = stats.scan.as_ref().and_then(|session| {
            let mut live: Vec<PathBuf> = session.live.as_ref()?.borrow().iter().cloned().collect();
            live.sort();
            Some(live)
        });
        let counters = Counters {
            hits: stats.hits(),
            inline: stats.inline(),
            stale: stats.stale(),
            misses: stats.misses(),
            missed_paths: stats.missed_paths_snapshot(),
            index_gaps: stats.index_gaps.take(),
            read_failure: stats.read_failure.take(),
            live,
        };
        (result, counters)
    }

    /// `a == b`, or a panic naming where they first differ (a whole tree's
    /// JSON is too long to print).
    fn assert_same(what: &str, a: &str, b: &str) {
        if a == b {
            return;
        }
        let at = a
            .bytes()
            .zip(b.bytes())
            .position(|(x, y)| x != y)
            .unwrap_or(a.len().min(b.len()));
        let around = |text: &str| {
            let start = at.saturating_sub(120);
            let end = (at + 120).min(text.len());
            String::from_utf8_lossy(&text.as_bytes()[start..end]).into_owned()
        };
        panic!(
            "{what}: the trees differ at byte {at}\nexpected: …{}…\nactual:   …{}…",
            around(a),
            around(b)
        );
    }

    /// Scan `root` as `scan` says, with `cache` as its scan cache.
    fn scan_with(
        root: &Path,
        scan: &Scan,
        cache: Option<&SharedScanParseCache>,
    ) -> (Result<DerivedPipelineTree, String>, Counters) {
        let &Scan { deadline, .. } = scan;
        let until = deadline.then(|| Instant::now() + Duration::from_secs(600));
        run(root, scan, cache, until)
    }

    /// The files under `root`, at every depth, not following symlinks; a
    /// dir that can't be read counts none.
    fn file_count(root: &Path) -> usize {
        let Ok(entries) = fs::read_dir(root) else {
            return 0;
        };
        let mut files = 0;
        for entry in entries.flatten() {
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => files += file_count(&entry.path()),
                Ok(kind) if kind.is_file() => files += 1,
                _ => {}
            }
        }
        files
    }

    /// A streaming scan of `root` as `scan` says: its result and counters,
    /// and the partials it sent. A partial is due every `max(1, files / 32)`
    /// ticks, so at every tick only on a tree of under 64 files: each partial
    /// builds and serializes the whole tree so far, so one at every tick of a
    /// large tree would cost the square of its size.
    fn scan_streaming(
        root: &Path,
        scan: &Scan,
        cache: Option<&SharedScanParseCache>,
    ) -> (Result<DerivedPipelineTree, String>, Counters, Vec<String>) {
        let (budget, sent) = stream();
        seams::set_partial_every(Some((file_count(root) / 32).max(1)));
        let (result, counters) = run_with(root, scan, cache, budget);
        seams::set_partial_every(None);
        (result, counters, sent.take())
    }

    /// A deadline scan and a streaming one, each with its own copy of
    /// `cache`'s state: the same tree or error, the same counters, and no
    /// `pending` or `progress` key in the final tree. The deadline scan's
    /// result.
    fn deadline_and_stream(
        root: &Path,
        scan: &Scan,
        caches: Option<(&SharedScanParseCache, &SharedScanParseCache)>,
    ) -> Result<DerivedPipelineTree, String> {
        let deadline = Some(Instant::now() + Duration::from_secs(600));
        let (timed, timed_counts) = run(root, scan, caches.map(|c| c.0), deadline);
        let (streamed, streamed_counts, sent) = scan_streaming(root, scan, caches.map(|c| c.1));
        match (&timed, &streamed) {
            (Ok(timed), Ok(streamed)) => {
                let timed = json(timed);
                assert_same("stream", &timed, &json(streamed));
                assert!(!timed.contains("\"pending\"") && !timed.contains("\"progress\""));
            }
            (timed, streamed) => assert_eq!(
                timed.as_ref().map(json),
                streamed.as_ref().map(json),
                "the same error"
            ),
        }
        assert_eq!(timed_counts, streamed_counts, "the same counters");
        assert!(
            sent.iter().all(|partial| partial.contains("\"progress\"")),
            "every partial says how far the scan got"
        );
        timed
    }

    fn scan_as<'a>(
        fc: Option<&'a FrontmatterCache>,
        caller: &CallerScope,
        deadline: bool,
    ) -> Scan<'a> {
        Scan {
            fc,
            caller: caller.clone(),
            deadline,
        }
    }

    /// Every mode scans `root` to one tree: unbounded, deadline and stream
    /// with no caches, counting the same; then deadline and stream with both
    /// caches cold, warm (reading nothing) and after `edit` (as a scan with
    /// no scan cache sees it).
    fn one_tree_in_every_mode(
        root: &Path,
        fc: &FrontmatterCache,
        caller: &CallerScope,
        edit: impl FnOnce(),
    ) {
        let (unbounded, unbounded_counts) = scan_with(root, &scan_as(None, caller, false), None);
        let (deadline, deadline_counts) = scan_with(root, &scan_as(None, caller, true), None);
        let unbounded = json(&unbounded.unwrap());
        assert_same("deadline", &unbounded, &json(&deadline.unwrap()));
        assert_eq!(unbounded_counts, deadline_counts, "the same counters");
        assert!(!unbounded.contains("\"pending\"") && !unbounded.contains("\"progress\""));
        deadline_and_stream(root, &scan_as(None, caller, true), None).unwrap();

        let indexed = scan_as(Some(fc), caller, true);
        let (timed, streamed) = (fresh_cache(), fresh_cache());
        let caches = Some((&timed, &streamed));
        let cold = deadline_and_stream(root, &indexed, caches).unwrap();
        // An unbounded scan with a cold cache: the same tree, counters and
        // live set as a deadline one.
        let (unbounded, unbounded_counts) = scan_with(
            root,
            &scan_as(Some(fc), caller, false),
            Some(&fresh_cache()),
        );
        let (_, deadline_counts) = scan_with(root, &indexed, Some(&fresh_cache()));
        assert_same("unbounded cold", &json(&cold), &json(&unbounded.unwrap()));
        assert!(
            deadline_counts.live.is_some(),
            "a whole-root scan keeps a live set"
        );
        assert_eq!(
            unbounded_counts, deadline_counts,
            "the same counters and live set"
        );
        let (warm, warm_counts) = scan_with(root, &indexed, Some(&timed));
        assert_same("warm", &json(&cold), &json(&warm.unwrap()));
        assert_eq!(warm_counts.inline, 0, "a warm scan reads nothing");
        let (streamed_tree, streamed_warm, _) = scan_streaming(root, &indexed, Some(&streamed));
        assert_same("warm stream", &json(&cold), &json(&streamed_tree.unwrap()));
        assert_eq!(streamed_warm, warm_counts, "a warm stream reads nothing");
        edit();
        let edited = deadline_and_stream(root, &indexed, caches).unwrap();
        let (uncached, _) = scan_with(root, &indexed, None);
        assert_same("edited", &json(&uncached.unwrap()), &json(&edited));
    }

    /// A frontmatter cache that indexes `stories` under `team`.
    fn index(stories: &[PathBuf], team: &str) -> FrontmatterCache {
        let mut index = FrontmatterCache::new();
        for story in stories {
            let entry = FrontmatterCache::prepare_refresh(story, team);
            let _ = index.commit_refresh(story, entry);
        }
        index
    }

    fn append(path: &Path) {
        super::append(path, "\nEdited.\n");
    }

    fn story(id: &str) -> String {
        format!("{STORY}story_id: {id}\n---\n# {id}\n")
    }

    /// The hand fixture, as a parent team's content that its child team sees
    /// only in part.
    struct Hand {
        _tmp: tempfile::TempDir,
        org: PathBuf,
        content: PathBuf,
        /// The indexed stories.
        stories: Vec<PathBuf>,
    }

    /// Paths, relative to the content, the parent doesn't share with its child.
    const HIDDEN: [&str; 3] = ["secret/hidden.md", "shared/secret.md", ".meta"];

    fn hand() -> Hand {
        let tmp = tempfile::tempdir().unwrap();
        let org = tmp.path().join("org");
        write(
            &org.join("org.yml"),
            "slug: acme/hand\ndisplay_name: Hand\ncreated_at: \"2026-01-01T00:00:00Z\"\n",
        );
        write(
            &org.join("people.yml"),
            "people:\n  - github_user_id: 1\n    github_username: alice\n",
        );
        write(
            &org.join("teams.yml"),
            "teams:\n  - name: child\n    parent_team: parent\n  - name: parent\n",
        );
        fs::create_dir_all(org.join("child/content")).unwrap();
        write(
            &org.join("child/config/sharing.yml"),
            "share: ['content/**']\n",
        );
        write(
            &org.join("parent/config/sharing.yml"),
            "share:\n  - content/README.md\n  - content/readme.md\n  - content/epics/**\n  \
             - content/assets/**\n  - content/pages/**\n  - content/links/**\n  \
             - content/deep/**\n  - content/shared/shown.md\n",
        );
        let content = org.join("parent/content");
        let mut stories = Vec::new();

        // A README/readme collision, where the FS keeps case: read_dir order
        // picks the main doc.
        write(
            &content.join("README.md"),
            "# Root\n\n## Purpose\n\nUpper.\n",
        );
        if !content.join("readme.md").exists() {
            write(
                &content.join("readme.md"),
                "# root\n\n## Purpose\n\nLower.\n",
            );
        }
        // The root's ordering, hidden from the child with its `.meta`.
        write(
            &content.join(".meta/pipeline.json"),
            r#"{"version":1,"steps":[{"subEpic":"epics"}]}"#,
        );

        // pipeline.json: valid, config-only and invalid.
        let epics = content.join("epics");
        for (dir, ids) in [
            ("valid", ["V-1", "V-2"]),
            ("config", ["C-1", "C-2"]),
            ("invalid", ["I-1", "I-2"]),
        ] {
            for (n, id) in ids.iter().enumerate() {
                let path = epics.join(dir).join(format!("story-{}.md", n + 1));
                write(&path, &story(id));
                stories.push(path);
            }
        }
        write(&epics.join("valid/child/story-3.md"), &story("V-3"));
        write(
            &epics.join("valid/.meta/pipeline.json"),
            r#"{"version":1,"steps":[{"storyFile":"story-2.md"},{"parallel":[{"storyFile":"story-1.md"}]},{"subEpic":"child"}]}"#,
        );
        write(&epics.join("config/.meta/pipeline.json"), r#"{"lanes":2}"#);
        write(&epics.join("invalid/.meta/pipeline.json"), "{ not json");
        // A configured main doc taken from the stories, over a README.
        write(
            &epics.join("configured/Epic.md"),
            &format!("{STORY}story_id: E-1\n---\n# Epic\n\n## Purpose\n\nConfigured.\n"),
        );
        write(&epics.join("configured/README.md"), "# Not the main doc\n");
        write(&epics.join("configured/story-1.md"), &story("E-2"));

        // Supporting docs; a derived render is not one.
        write(&content.join("assets/board.excalidraw"), "{}");
        write(&content.join("assets/board.excalidraw.png"), "png");
        write(&content.join("assets/shot.png"), "png");
        // `.html` with and without `cs:*` tags.
        write(
            &content.join("pages/plain.html"),
            "<html><head><title>Plain</title></head></html>",
        );
        write(
            &content.join("pages/tagged.html"),
            "<html><head><meta name=\"cs:type\" content=\"story\">\
             <meta name=\"cs:status\" content=\"todo\"></head></html>",
        );
        // Symlinks, to a file and to a dir, are never listed.
        write(&content.join("links/real.md"), "# Real\n");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                epics.join("valid/story-1.md"),
                content.join("links/story.md"),
            )
            .unwrap();
            std::os::unix::fs::symlink(&epics, content.join("links/epics")).unwrap();
        }
        // Dot names are skipped.
        write(&content.join(".hidden/secret.md"), "# Hidden\n");
        write(&content.join(".dot.md"), "# Dot\n");
        // Hidden from the child: a dir and a file in a shown dir.
        write(&content.join("secret/hidden.md"), "# Hidden\n");
        write(&content.join("shared/shown.md"), "# Shown\n");
        write(&content.join("shared/secret.md"), "# Secret\n");

        // 4 deep by 30 wide, written in reverse so `story-10` exists before
        // `story-2`: stories (half of them indexed), docs and plain files.
        let mut dir = content.join("deep");
        for level in 1..=4 {
            for part in [10, 2] {
                write(
                    &dir.join(format!("part-{part}/note.md")),
                    &format!("# Part {part}\n"),
                );
            }
            dir = dir.join(format!("level-{level}"));
            for n in (1..=30).rev() {
                let path = dir.join(format!("story-{n}.md"));
                match n % 3 {
                    0 => {
                        write(&path, &story(&format!("D-{level}-{n}")));
                        if n % 2 == 0 {
                            stories.push(path);
                        }
                    }
                    1 => write(&path, &format!("---\ntitle: Doc {n}\n---\n# Doc {n}\n")),
                    _ => write(&path, &format!("# Plain {n}\n")),
                }
            }
        }

        Hand {
            _tmp: tmp,
            org,
            content,
            stories,
        }
    }

    /// The child team's view of the parent's content.
    fn child(hand: &Hand) -> CallerScope {
        CallerScope::Team(crate::context_repo::inheritance::team_view(
            &hand.org,
            "acme/hand",
            "child",
        ))
    }

    /// Mode 000 on `path` until dropped; `None` when the path is still
    /// readable (as under root), so the caller skips that row.
    #[cfg(unix)]
    struct Locked(PathBuf, u32);

    #[cfg(unix)]
    fn lock(path: &Path) -> Option<Locked> {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(path).unwrap().permissions().mode();
        fs::set_permissions(path, fs::Permissions::from_mode(0o000)).unwrap();
        let locked = Locked(path.to_path_buf(), mode);
        let readable = if path.is_dir() {
            fs::read_dir(path).is_ok()
        } else {
            fs::read(path).is_ok()
        };
        (!readable).then_some(locked)
    }

    /// Mode 0o444 on `dir` until dropped: it lists its names, but each
    /// entry's `lstat` fails. `None` when `dir/entry` still stats (as under
    /// root), so the caller skips that row.
    #[cfg(unix)]
    fn unsearchable(dir: &Path, entry: &str) -> Option<Locked> {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(dir).unwrap().permissions().mode();
        fs::set_permissions(dir, fs::Permissions::from_mode(0o444)).unwrap();
        let locked = Locked(dir.to_path_buf(), mode);
        fs::symlink_metadata(dir.join(entry))
            .is_err()
            .then_some(locked)
    }

    /// The dirs a deadline walk of `root` keeps a walk failure on, each
    /// listed rather than failed whole.
    #[cfg(unix)]
    fn walk_failures(root: &Path) -> Vec<String> {
        let stats = ScanStats {
            view: crate::context_repo::inheritance::view_for_content(root),
            budget: ScanBudget::Deadline(Instant::now() + Duration::from_secs(600)),
            ..ScanStats::new()
        };
        let mut listing = walk::DirListing::new(root, String::new(), MAIN_DOC);
        walk::walk(&mut listing, &stats);
        listing
            .dirs
            .iter()
            .filter(|dir| dir.walk_failure.is_some())
            .inspect(|dir| assert!(dir.list_error.is_none(), "{} is listed", dir.rel))
            .map(|dir| dir.rel.clone())
            .collect()
    }

    #[cfg(unix)]
    impl Drop for Locked {
        fn drop(&mut self) {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(self.1));
        }
    }

    #[test]
    fn every_mode_gives_one_complete_tree_on_the_mixed_tree() {
        let m = mixed();
        let fc = index(&m.stories, "default");
        let doc = m.own.join("notes/doc-2.md");
        one_tree_in_every_mode(&m.own, &fc, &CallerScope::Human, || append(&doc));
    }

    #[test]
    fn every_mode_gives_one_complete_tree_on_shaped_trees() {
        let tmp = tempfile::tempdir().unwrap();
        // The default layout, and the measured one three dirs down.
        for (root, at, mix) in [
            ("default", None, ShapeMix::original()),
            ("deep", Some("a/b/c"), ShapeMix::measured()),
        ] {
            let root = tmp.path().join(root);
            let at = at.map_or_else(|| root.clone(), |at| root.join(at));
            let mut tree = ShapedTree::write_with(&at, 2_000, &mix, 1).unwrap();
            // Half the stories indexed: the rest are misses and index gaps.
            let indexed: Vec<PathBuf> = tree.stories().iter().step_by(2).cloned().collect();
            let fc = index(&indexed, "default");
            one_tree_in_every_mode(&root, &fc, &CallerScope::Human, || {
                tree.edit(1).unwrap();
            });
        }
    }

    #[test]
    fn every_mode_gives_one_complete_tree_on_the_hand_fixture() {
        let hand = hand();
        let fc = index(&hand.stories, "parent");
        let edited = hand.content.join("epics/valid/story-2.md");
        one_tree_in_every_mode(&hand.content, &fc, &CallerScope::Human, || append(&edited));
    }

    #[test]
    fn every_mode_gives_one_complete_tree_under_admission() {
        let hand = hand();
        let fc = index(&hand.stories, "parent");
        let child = child(&hand);
        let readme = hand.content.join("README.md");
        one_tree_in_every_mode(&hand.content, &fc, &child, || append(&readme));

        // The child's view hides what the parent doesn't share; a human's
        // hides nothing.
        let scan = |caller: &CallerScope| {
            let scan = Scan {
                fc: None,
                caller: caller.clone(),
                deadline: true,
            };
            scan_with(&hand.content, &scan, None).0.unwrap()
        };
        let (team, human) = (scan(&child), scan(&CallerScope::Human));
        let (team_json, human_json) = (json(&team), json(&human));
        for hidden in &HIDDEN[..2] {
            assert!(human_json.contains(hidden), "a human sees {hidden}");
            assert!(
                !team_json.contains(hidden),
                "the child doesn't see {hidden}"
            );
        }
        assert!(
            team_json.contains("shared/shown.md"),
            "the child sees what is shared"
        );
        assert!(human.order.is_some(), "a human gets the root's ordering");
        assert!(
            team.order.is_none(),
            "the child doesn't see the root's .meta"
        );
    }

    /// An unreadable sub-dir: an unbounded scan lists it as an `order_error`
    /// node, a deadline or streaming scan fails.
    #[cfg(unix)]
    #[test]
    fn an_unreadable_dir_is_an_error_node_or_fails_the_scan() {
        let hand = hand();
        let locked_dir = hand.content.join("epics/locked");
        write(&locked_dir.join("story-1.md"), &story("L-1"));
        let Some(_locked) = lock(&locked_dir) else {
            return;
        };
        for caller in [CallerScope::Human, child(&hand)] {
            for deadline in [false, true] {
                let scan = Scan {
                    fc: None,
                    caller: caller.clone(),
                    deadline,
                };
                if deadline {
                    let error = deadline_and_stream(&hand.content, &scan, None).unwrap_err();
                    assert!(error.starts_with("Failed to read directory:"), "{error}");
                } else {
                    let tree = scan_with(&hand.content, &scan, None).0.unwrap();
                    assert!(json(&tree).contains("Failed to read directory"));
                }
            }
        }
    }

    /// A dir that lists but whose entries don't stat: an unbounded scan skips
    /// them, a deadline or streaming scan fails on the first.
    #[cfg(unix)]
    #[test]
    fn an_unsearchable_dir_is_skipped_or_fails_the_scan() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("content");
        let dir = root.join("u");
        let entry = dir.join("story-1.md");
        write(&root.join("story-0.md"), &story("U-0"));
        write(&entry, &story("U-1"));
        let Some(_locked) = unsearchable(&dir, "story-1.md") else {
            return;
        };
        assert_eq!(walk_failures(&root), ["u"]);
        for deadline in [false, true] {
            let scan = Scan {
                fc: None,
                caller: CallerScope::Human,
                deadline,
            };
            if deadline {
                let error = deadline_and_stream(&root, &scan, None).unwrap_err();
                let named = format!("Failed to read directory: {}: ", entry.display());
                assert!(error.starts_with(&named), "{error}");
            } else {
                let tree = scan_with(&root, &scan, None).0.unwrap();
                let listed = node(&tree, "u");
                assert!(listed.stories.is_empty() && listed.docs.is_empty());
                assert!(listed.order_error.is_none(), "listed, not failed");
                assert_eq!(tree.stories.len(), 1, "the rest is scanned");
            }
        }
    }

    fn node<'t>(tree: &'t DerivedPipelineTree, rel: &str) -> &'t DerivedPipelineTree {
        nodes(tree)
            .into_iter()
            .find(|node| node.dir_path == rel)
            .unwrap_or_else(|| panic!("no node {rel}"))
    }

    /// A hand partial with `epics/*` listed and nothing in them read:
    /// `valid` waits for its stories before it checks their order, `invalid`
    /// shows its parse error at once, and `configured`'s Epic.md is shown
    /// once, as its pending main doc.
    #[test]
    fn a_partial_waits_to_check_an_order_and_shows_a_pending_main_once() {
        let hand = hand();
        let scan = scan_as(None, &CallerScope::Human, true);
        let (result, _, sent) = scan_streaming(&hand.content, &scan, None);
        result.unwrap();
        let partials: Vec<DerivedPipelineTree> = sent
            .iter()
            .map(|json| serde_json::from_str(json).unwrap())
            .collect();
        let listed = |tree: &DerivedPipelineTree, rel: &str| {
            nodes(tree)
                .into_iter()
                .any(|node| node.dir_path == rel && !node.pending)
        };
        let partial = partials
            .iter()
            .find(|tree| {
                ["epics/valid", "epics/invalid", "epics/configured"]
                    .iter()
                    .all(|rel| listed(tree, rel))
                    && node(tree, "epics/valid").docs.iter().all(|doc| doc.pending)
                    && node(tree, "epics/configured")
                        .main_doc
                        .as_ref()
                        .is_some_and(|main| main.pending)
            })
            .expect("a partial with epics/* listed and unread");

        let valid = node(partial, "epics/valid");
        assert!(!valid.docs.is_empty(), "its stories show, pending");
        assert_eq!((&valid.order, &valid.order_error), (&None, &None));
        let invalid = node(partial, "epics/invalid");
        let error = invalid.order_error.as_deref().unwrap_or_default();
        assert!(error.starts_with("Invalid JSON"), "{error:?}");
        let configured = node(partial, "epics/configured");
        let main = configured.main_doc.as_ref().unwrap();
        assert!(main.file_path.ends_with(MAIN_DOC), "{}", main.file_path);
        assert!(
            configured.docs.iter().all(|doc| doc.file_name != MAIN_DOC),
            "the main doc is not a row too"
        );
    }

    /// The fixtures reach every branch the comparisons rely on, so an empty
    /// or mis-built fixture can't pass them.
    #[test]
    fn fixtures_exercise_every_branch() {
        let hand = hand();
        let scan = Scan {
            fc: None,
            caller: CallerScope::Human,
            deadline: false,
        };
        let tree = scan_with(&hand.content, &scan, None).0.unwrap();
        let all = nodes(&tree);
        assert!(tree.main_doc.is_some(), "a main doc");
        assert!(
            node(&tree, "epics/configured")
                .main_doc
                .as_ref()
                .is_some_and(|main| main.file_path.ends_with("Epic.md")),
            "a configured main doc taken from the stories"
        );
        assert!(all.iter().any(|n| !n.stories.is_empty()), "a story");
        assert!(
            all.iter()
                .flat_map(|n| &n.docs)
                .any(|doc| doc.file_name == "board.excalidraw"),
            "a supporting doc"
        );
        assert!(
            node(&tree, "epics/valid").order.is_some(),
            "a valid pipeline.json"
        );
        let config = node(&tree, "epics/config");
        assert!(
            hand.content
                .join("epics/config/.meta/pipeline.json")
                .is_file()
                && config.order.is_none()
                && config.order_error.is_none(),
            "a config-only pipeline.json"
        );
        assert!(
            node(&tree, "epics/invalid")
                .order_error
                .as_deref()
                .is_some_and(|error| error.starts_with("Invalid JSON")),
            "an invalid pipeline.json"
        );
        let level = node(&tree, "deep/level-1");
        assert_eq!(
            level.stories.len() + level.docs.len(),
            30,
            "every file of a wide dir"
        );

        #[cfg(unix)]
        {
            let locked_dir = hand.content.join("epics/locked");
            write(&locked_dir.join("story-1.md"), &story("L-1"));
            if let Some(_locked) = lock(&locked_dir) {
                let tree = scan_with(&hand.content, &scan, None).0.unwrap();
                assert!(
                    node(&tree, "epics/locked")
                        .order_error
                        .as_deref()
                        .is_some_and(|error| error.starts_with("Failed to read directory")),
                    "an order_error node"
                );
            }
        }
    }
    /// The md/html files under `root`, recursively, sorted.
    fn files_under(root: &Path) -> Vec<PathBuf> {
        let mut files = Vec::new();
        let mut pending = vec![root.to_path_buf()];
        while let Some(dir) = pending.pop() {
            for entry in fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    pending.push(path);
                } else {
                    files.push(path);
                }
            }
        }
        files.sort();
        files
    }

    /// The files under `root` that `cache` holds a parse of.
    fn kept(cache: &SharedScanParseCache, root: &Path) -> Vec<PathBuf> {
        files_under(root)
            .into_iter()
            .filter(|path| is_cached(cache, path, stamp(path)))
            .collect()
    }

    /// A deadline scan of `root` with no caches: its result alone.
    fn split_deadline_scan(root: &Path) -> Result<DerivedPipelineTree, String> {
        let scan = Scan {
            fc: None,
            caller: CallerScope::Human,
            deadline: true,
        };
        let deadline = Some(Instant::now() + Duration::from_secs(600));
        run(root, &scan, None, deadline).0
    }

    /// In a deadline scan the first failure in the listing's order (breadth
    /// first) is the error: `b/shallow.md` before `a/x/deep.md`, where the
    /// recursive walk this replaced named the deep one. A locked dir fails
    /// the scan.
    #[cfg(unix)]
    #[test]
    fn the_first_failure_in_visit_order_wins() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("content");
        let deep = root.join("a/x/deep.md");
        let shallow = root.join("b/shallow.md");
        write(&deep, &story("F-1"));
        write(&shallow, &story("F-2"));
        write(&root.join("a/first.md"), &story("F-0"));
        let scan = Scan {
            fc: None,
            caller: CallerScope::Human,
            deadline: true,
        };
        {
            let (Some(_deep), Some(_shallow)) = (lock(&deep), lock(&shallow)) else {
                return;
            };
            let error = split_deadline_scan(&root).unwrap_err();
            assert!(error.contains("b/shallow.md"), "{error}");
        }

        let locked = root.join("b/locked");
        write(&locked.join("story.md"), &story("F-3"));
        let Some(_locked) = lock(&locked) else {
            return;
        };
        let error = scan_with(&root, &scan, None).0.unwrap_err();
        assert!(error.starts_with("Failed to read directory:"), "{error}");
    }

    /// A streaming scan's read failure still wins over a stop, and a dir
    /// listed past the stop that `resolve` never reached still fails it.
    #[cfg(unix)]
    #[test]
    fn stream_twin_stop_and_failure() {
        let streamed = |root: &Path| {
            let scan = scan_as(None, &CallerScope::Human, true);
            seams::set_read_budget(Some(1));
            let (result, _) = run_with(root, &scan, None, stream().0);
            seams::set_read_budget(None);
            result.unwrap_err()
        };

        // A content failure in `a`, then a stop in `b`, before `resolve`
        // reaches the unsearchable `z`: the content failure stays.
        {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().join("content");
            write(&root.join("a/locked.md"), &story("L-1"));
            for n in 1..=3 {
                write(&root.join(format!("b/{n}.md")), &story(&format!("B-{n}")));
            }
            write(&root.join("z/hidden.md"), &story("Z-1"));
            let Some(_z) = unsearchable(&root.join("z"), "hidden.md") else {
                return;
            };
            assert_eq!(walk_failures(&root), ["z"]);
            let Some(_locked) = lock(&root.join("a/locked.md")) else {
                return;
            };
            let error = streamed(&root);
            assert!(error.contains("Failed to read content file"), "{error}");
            assert!(error.contains("a/locked.md"), "{error}");
        }

        // A stop in `a`, before `resolve` reaches the unsearchable `z`.
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("content");
        for n in 1..=2 {
            write(&root.join(format!("a/{n}.md")), &story(&format!("A-{n}")));
        }
        write(&root.join("z/hidden.md"), &story("Z-1"));
        let Some(_z) = unsearchable(&root.join("z"), "hidden.md") else {
            return;
        };
        assert_eq!(walk_failures(&root), ["z"]);
        let error = streamed(&root);
        let named = format!("Failed to read directory: {}", root.join("z").display());
        assert!(error.starts_with(&named), "{error}");
    }

    /// The walk keeps an unsearchable dir's failure for `resolve` to raise
    /// in the listing's order: a content failure before it wins, and it wins
    /// over a content failure after it. An unbounded scan skips it.
    #[cfg(unix)]
    #[test]
    fn a_walk_failure_is_raised_in_visit_order() {
        let scan = |root: &Path| {
            let unbounded = Scan {
                fc: None,
                caller: CallerScope::Human,
                deadline: false,
            };
            run(root, &unbounded, None, None).0.unwrap();
            split_deadline_scan(root).unwrap_err()
        };
        let tree = || {
            let tmp = tempfile::tempdir().unwrap();
            let root = tmp.path().join("content");
            write(&root.join("a/first.md"), &story("F-0"));
            write(&root.join("a/x/deep.md"), &story("F-1"));
            write(&root.join("b/shallow.md"), &story("F-2"));
            (tmp, root)
        };

        // A content failure in `a`, then an unsearchable `b`.
        {
            let (_tmp, root) = tree();
            let (Some(_first), Some(_b)) = (
                lock(&root.join("a/first.md")),
                unsearchable(&root.join("b"), "shallow.md"),
            ) else {
                return;
            };
            assert_eq!(walk_failures(&root), ["b"]);
            let error = scan(&root);
            assert!(error.contains("a/first.md"), "{error}");
        }

        // A content failure in `b`, then an unsearchable `a/x`.
        {
            let (_tmp, root) = tree();
            let (Some(_x), Some(_shallow)) = (
                unsearchable(&root.join("a/x"), "deep.md"),
                lock(&root.join("b/shallow.md")),
            ) else {
                return;
            };
            assert_eq!(walk_failures(&root), ["a/x"]);
            let error = scan(&root);
            assert!(error.contains("b/shallow.md"), "{error}");
        }

        // An unsearchable `a/x`, then a content failure in `b/z`, listed
        // after it.
        let (_tmp, root) = tree();
        write(&root.join("b/z/later.md"), &story("F-3"));
        let deep = root.join("a/x/deep.md");
        let (Some(_x), Some(_later)) = (
            unsearchable(&root.join("a/x"), "deep.md"),
            lock(&root.join("b/z/later.md")),
        ) else {
            return;
        };
        assert_eq!(walk_failures(&root), ["a/x"]);
        let error = scan(&root);
        let named = format!("Failed to read directory: {}: ", deep.display());
        assert!(error.starts_with(&named), "{error}");
    }

    /// A deadline already past, or a list budget, cuts the walk before any
    /// read, so nothing is parsed or kept. A read budget k cuts `resolve`
    /// after exactly k parses, of the k shallowest files, and keeps them.
    #[test]
    fn a_cut_in_the_walk_keeps_nothing_and_a_cut_in_resolve_keeps_k() {
        let m = mixed();
        let scan = Scan {
            fc: None,
            caller: CallerScope::Human,
            deadline: true,
        };
        let timed_out =
            |result: Result<DerivedPipelineTree, String>| result.unwrap_err().contains("timed out");

        let cache = fresh_cache();
        let (split, split_counts) = run(&m.own, &scan, Some(&cache), Some(Instant::now()));
        assert!(timed_out(split));
        assert_eq!((split_counts.hits, split_counts.inline), (0, 0));
        assert!(kept(&cache, &m.own).is_empty());

        let cache = fresh_cache();
        seams::set_list_budget(Some(1));
        let (cut, counts) = run(&m.own, &scan, Some(&cache), None);
        seams::set_list_budget(None);
        assert!(timed_out(cut), "the list budget cut the walk");
        assert_eq!((counts.hits, counts.inline), (0, 0));
        assert!(kept(&cache, &m.own).is_empty());

        // The files `resolve` reads, in the listing's order: shallowest first.
        let reads: Vec<PathBuf> = {
            let stats = ScanStats::new();
            let mut listing = walk::DirListing::new(&m.own, String::new(), MAIN_DOC);
            walk::walk(&mut listing, &stats);
            let mains: Vec<u32> = listing.dirs.iter().filter_map(|dir| dir.main).collect();
            (0..listing.files.len())
                .filter(|&at| {
                    listing.files[at].kind == walk::EntryKind::Story || mains.contains(&(at as u32))
                })
                .map(|at| listing.files[at].path.clone())
                .collect()
        };
        for k in [1, 5, 9] {
            let cache = fresh_cache();
            let deadline = Some(Instant::now() + Duration::from_secs(600));
            seams::set_read_budget(Some(k));
            let (split, split_counts) = run(&m.own, &scan, Some(&cache), deadline);
            seams::set_read_budget(None);
            assert!(timed_out(split), "k = {k}");
            assert_eq!(split_counts.inline, k);
            let mut shallowest = reads[..k].to_vec();
            shallowest.sort();
            assert_eq!(kept(&cache, &m.own), shallowest, "k = {k}");
        }

        // A dir's main doc is read before its stories, though it sorts last.
        let tmp = tempfile::tempdir().unwrap();
        let epic = tmp.path().join("epic");
        for name in ["1-a.md", "2-b.md", MAIN_DOC] {
            write(&epic.join(name), &story(name));
        }
        let cache = fresh_cache();
        let deadline = Some(Instant::now() + Duration::from_secs(600));
        seams::set_read_budget(Some(1));
        let (cut, counts) = run(tmp.path(), &scan, Some(&cache), deadline);
        seams::set_read_budget(None);
        assert!(timed_out(cut));
        assert_eq!(counts.inline, 1);
        assert_eq!(kept(&cache, tmp.path()), [epic.join(MAIN_DOC)]);
    }

    /// The build pass names no I/O: no file system call, no cache lookup and
    /// no failure bookkeeping.
    #[test]
    fn build_has_no_io() {
        // A partial is built with the scan's own `build`, so neither reads.
        let sources = [
            ("build.rs", include_str!("../build.rs")),
            ("partial.rs", include_str!("../partial.rs")),
        ];
        for io in [
            "std::fs",
            "fs::",
            "File",
            "OpenOptions",
            "read_dir",
            "symlink_metadata",
            ".metadata(",
            "read_to_string",
            "canonicalize",
            "is_file(",
            "is_dir(",
            "exists(",
            "read_path",
            "entry_is_fresh",
            "mtime_of",
            "entry_parse",
            "main_parse",
            "record_read_failure",
            "read_failure",
        ] {
            for (name, source) in sources {
                assert!(!source.contains(io), "{name} names {io}");
            }
        }
    }

    /// `dirs` are in breadth-first order, each dir's sub-dirs and files are
    /// contiguous, and its files are main candidates, then stories, then
    /// supporting docs. A list budget stops the walk with the rest unlisted.
    #[test]
    fn the_listing_is_breadth_first() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("content");
        write(&root.join("README.md"), "# Root\n");
        write(&root.join("story-10.md"), &story("B-10"));
        write(&root.join("story-2.md"), &story("B-2"));
        write(&root.join("shot.png"), "png");
        write(&root.join("board.excalidraw"), "{}");
        for dir in ["a/c", "a/d", "b/e"] {
            write(&root.join(dir).join("note.md"), "# Note\n");
        }
        let listing = |budget: Option<usize>| {
            let stats = ScanStats::new();
            let mut listing = walk::DirListing::new(&root, String::new(), MAIN_DOC);
            seams::set_list_budget(budget);
            walk::walk(&mut listing, &stats);
            seams::set_list_budget(None);
            listing
        };

        let whole = listing(None);
        let rels: Vec<&str> = whole.dirs.iter().map(|dir| dir.rel.as_str()).collect();
        assert_eq!(rels, ["", "a", "b", "a/c", "a/d", "b/e"]);
        assert_eq!(whole.listed as usize, whole.dirs.len());
        let subdirs: Vec<_> = whole.dirs.iter().map(|dir| dir.subdirs.clone()).collect();
        assert_eq!(subdirs, [1..3, 3..5, 5..6, 6..6, 6..6, 6..6]);
        let mut next = 0;
        for dir in &whole.dirs {
            assert_eq!(dir.files.start, next, "{}: files follow on", dir.rel);
            next = dir.files.end;
        }
        assert_eq!(next as usize, whole.files.len());

        let root_files = &whole.files[whole.dirs[0].files.start as usize..][..5];
        let names: Vec<_> = root_files
            .iter()
            .map(|file| file.path.file_name().unwrap().to_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "README.md",
                "story-2.md",
                "story-10.md",
                "board.excalidraw",
                "shot.png"
            ]
        );
        let kinds: Vec<_> = root_files.iter().map(|file| file.kind).collect();
        assert_eq!(
            kinds,
            [
                walk::EntryKind::MainCandidate,
                walk::EntryKind::Story,
                walk::EntryKind::Story,
                walk::EntryKind::Supporting,
                walk::EntryKind::Supporting,
            ]
        );
        assert_eq!(whole.dirs[0].main, Some(whole.dirs[0].files.start));

        let cut = listing(Some(2));
        assert_eq!(cut.listed, 2);
        let rels: Vec<&str> = cut.dirs.iter().map(|dir| dir.rel.as_str()).collect();
        assert_eq!(rels, ["", "a", "b", "a/c", "a/d"]);
        for dir in &cut.dirs[2..] {
            assert!(
                dir.subdirs.is_empty() && dir.files.is_empty(),
                "{} is unlisted",
                dir.rel
            );
        }
    }

    /// With the timing gate on, the scan attributes time to each phase:
    /// listing, read and parse, and build.
    #[test]
    fn every_phase_is_timed_when_the_gate_is_on() {
        let m = mixed();
        let stats = ScanStats {
            phase: Some(PhaseAccum::default()),
            ..ScanStats::new()
        };
        scan_dir(
            &m.own,
            String::new(),
            MAIN_DOC,
            &default_summary_headings(),
            None,
            &stats,
            &MetadataValidityConfig::default(),
        );
        let phase = stats.phase.as_ref().unwrap();
        assert!(phase.walk_ns.get() > 0, "the listing is timed");
        assert!(phase.read_parse_ns.get() > 0, "the reads are timed");
        assert!(phase.build_ns.get() > 0, "the build is timed");
    }
}

// ----- AC 5: at scale ---------------------------------------------------

/// The heap bytes of the strings and lists a parsed field set holds, read off
/// its JSON form: each string's length, plus a `String` header per list item.
fn field_heap(value: &serde_json::Value) -> usize {
    use serde_json::Value;
    match value {
        Value::String(text) => text.len(),
        Value::Array(items) => {
            items.len() * std::mem::size_of::<String>()
                + items.iter().map(field_heap).sum::<usize>()
        }
        Value::Object(fields) => fields.values().map(field_heap).sum(),
        _ => 0,
    }
}

/// An accounting estimate of the bytes one cached parse holds: the map slot,
/// its path, the shared parse and the parse's strings. Not an allocator
/// measurement: it leaves out allocator rounding and the open-tags map.
fn approx_bytes(path: &Path, parse: &ScanParse) -> usize {
    let slot = size_of::<PathBuf>() + size_of::<FileStamp>() + size_of::<ScanParse>();
    // A hash map keeps at most 7/8 of its buckets full, one control byte each.
    let map = slot * 8 / 7 + 1;
    let arc_header = 2 * size_of::<usize>();
    let heap = |fields: &crate::commands::pipeline_format::FrontmatterFields| {
        field_heap(&serde_json::to_value(fields).unwrap())
    };
    let value = match parse {
        ScanParse::Entry(parse) => {
            size_of::<EntryParse>()
                + heap(&parse.fields)
                + parse.parse_error.as_ref().map_or(0, String::len)
        }
        ScanParse::Main(parse) => {
            size_of::<MainParse>()
                + heap(&parse.fields)
                + parse.title_meta.as_ref().map_or(0, String::len)
                + parse.purpose_text.as_ref().map_or(0, String::len)
        }
    };
    map + path.as_os_str().len() + arc_header + value
}

#[test]
fn a_shaped_10k_tree_rescans_with_no_reads_and_rereads_only_edits() {
    use crate::perf_support::ShapedTree;

    let tmp = tempfile::tempdir().unwrap();
    let tree = ShapedTree::write(&tmp.path().join("content"), 10_000).unwrap();
    assert_eq!(tree.stories().len() + tree.docs().len(), 10_000);
    let mut index = FrontmatterCache::new();
    for story in tree.stories() {
        let entry = FrontmatterCache::prepare_refresh(story, "default");
        let _ = index.commit_refresh(story, entry);
    }
    let fc = FrontmatterCache::shared(index);
    let cache = fresh_cache();

    let (hits, inline, _) = scan_without_deadline(&fc, &cache, tree.root());
    assert_eq!((hits, inline), (tree.stories().len(), tree.docs().len()));
    let (hits, inline, _) = scan_without_deadline(&fc, &cache, tree.root());
    assert_eq!((hits, inline), (10_000, 0), "warm: no reads");

    let docs = tree.docs();
    for m in [1, 10, 100] {
        for j in 0..m {
            append(&docs[(j * 97 + m) % docs.len()], "\nEdited.\n");
        }
        let (hits, inline, _) = scan_without_deadline(&fc, &cache, tree.root());
        assert_eq!((hits, inline), (10_000 - m, m), "{m} edits");
    }

    // The cache's size: an accounting estimate, held under a ceiling.
    let guard = lock_recover(&cache);
    assert_eq!(guard.len(), docs.len());
    let bytes: usize = docs
        .iter()
        .map(|path| {
            let parse = guard.get(path, stamp(path)).expect("cached");
            approx_bytes(path, parse)
        })
        .sum();
    let per_file = bytes / docs.len();
    assert!(
        per_file < 2_048,
        "about {per_file} bytes per cached file, {} KB for the tree",
        bytes / 1024
    );
}
