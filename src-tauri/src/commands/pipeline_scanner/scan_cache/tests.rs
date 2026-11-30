// SPDX-License-Identifier: MIT
//! The scan cache: a warm scan reads nothing, a change re-reads only what
//! changed, the output matches an uncached scan, and a scan cut short keeps
//! its work.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::super::{
    default_summary_headings, scan_and_heal_index, scan_pipeline_tree_with_deadline_for,
    DerivedPipelineTree, MetadataValidityConfig,
};
use super::seams::{self, Counts};
use super::{
    scan_cache_for, stamp_of, EntryParse, MainParse, ScanParse, ScanParseCache,
    SharedScanParseCache,
};
use crate::content_engine::mtime_cache::{lock_recover, shared, FileStamp};
use crate::install::frontmatter_cache::{FrontmatterCache, SharedFrontmatterCache};

fn write(path: &Path, body: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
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
    seams::take_counts();
    scan_pipeline_tree_with_deadline_for(
        content,
        "",
        "",
        "",
        &default_summary_headings(),
        Some(&*snapshot),
        &MetadataValidityConfig::default(),
        None,
        &Default::default(),
        Some(cache),
        None,
    )
    .unwrap();
    seams::take_counts().unwrap()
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
    set_mtime(story, SystemTime::now() + Duration::from_secs(5));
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
    set_mtime(&story, SystemTime::now() + Duration::from_secs(5));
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
    assert!(cut.unwrap_err().contains("timed out"));
    assert_eq!(cached_files(&cache), k, "the k parses were kept");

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
