// SPDX-License-Identifier: MIT
//! The scan cache on disk: a relaunch reads only what changed, a bad file is
//! an empty cache, roots are isolated, and writes are safe, owner-only,
//! throttled and bounded.
//!
//! A relaunch is a complete scan, a write and a fresh cache loaded from the
//! file, never the process registry. The writer's clock and sleep are a fake
//! the sleeper moves, so no test waits.

use std::sync::Mutex;
use std::time::Instant;

use super::super::persist::{self, Persist};
use super::*;

/// A `Persist` on a temp dir whose clock moves only when the writer sleeps.
/// Each sleep is recorded and returns at once.
struct Sandbox {
    _tmp: tempfile::TempDir,
    now: Arc<Mutex<Instant>>,
    sleeps: Arc<Mutex<Vec<Duration>>>,
    persist: Persist,
}

fn sandbox() -> Sandbox {
    let tmp = tempfile::tempdir().unwrap();
    let now = Arc::new(Mutex::new(Instant::now()));
    let sleeps = Arc::new(Mutex::new(Vec::new()));
    let persist = Persist::new(tmp.path().join("cache/scan-cache"))
        .with_clock({
            let now = Arc::clone(&now);
            move || *now.lock().unwrap()
        })
        .with_sleeper({
            let now = Arc::clone(&now);
            let sleeps = Arc::clone(&sleeps);
            move |pause| {
                sleeps.lock().unwrap().push(pause);
                *now.lock().unwrap() += pause;
            }
        });
    Sandbox {
        _tmp: tmp,
        now,
        sleeps,
        persist,
    }
}

impl Sandbox {
    fn file(&self, root: &Path) -> PathBuf {
        persist::file_for(self.persist.dir(), root)
    }

    fn sleeps(&self) -> Vec<Duration> {
        self.sleeps.lock().unwrap().clone()
    }
}

/// The cache a relaunched app starts `root` with: a fresh map loaded from
/// the file.
fn relaunched(root: &Path, persist: &Persist) -> SharedScanParseCache {
    shared(persist::load(root, persist))
}

/// A scan as the app makes one: the root's cache through `cache_for`, then
/// `after_scan`, joining the writer it starts. Returns the counts and whether
/// a writer ran.
fn app_scan(root: &Path, persist: &Persist) -> (Counts, bool) {
    let cache = persist::cache_for(root, Some(persist));
    let (_, counts) = scan(None, &cache, root);
    let writer = persist::after_scan(root, persist);
    let wrote = writer.is_some();
    if let Some(writer) = writer {
        writer.join().unwrap();
    }
    (counts, wrote)
}

fn uncached(fc: Option<&SharedFrontmatterCache>, root: &Path) -> String {
    json(&scan_full(fc, None, root, "", &default_summary_headings()).unwrap())
}

/// `count` docs at the top of a fresh root.
fn docs_root(count: usize) -> (tempfile::TempDir, Vec<PathBuf>) {
    let tmp = tempfile::tempdir().unwrap();
    let docs = (0..count)
        .map(|i| {
            let path = tmp.path().join(format!("doc-{i:02}.md"));
            write(&path, &format!("# Doc {i}\n"));
            path
        })
        .collect();
    (tmp, docs)
}

fn edit(path: &Path) {
    append(path, "\nEdited.\n");
    set_mtime(path, SystemTime::now() + Duration::from_secs(5));
}

// ----- AC 1: a relaunch reads only what changed --------------------------

#[test]
fn relaunch_rescans_the_mixed_tree_with_no_reads() {
    let m = mixed();
    let fc = indexed(&m.stories);
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(Some(&fc), &cache, &m.own);
    let (_, warm) = scan(Some(&fc), &cache, &m.own);
    persist::save(&cache, &m.own, &sandbox.persist).unwrap();

    let (tree, counts) = scan(Some(&fc), &relaunched(&m.own, &sandbox.persist), &m.own);
    assert_eq!(counts, (21, 0, 0), "READMEs and inherited files included");
    assert_eq!(counts, warm, "the same as an in-session warm rescan");
    assert_eq!(json(&tree), uncached(Some(&fc), &m.own));
}

#[test]
fn an_edit_made_while_closed_rereads_only_that_file() {
    let m = mixed();
    let fc = indexed(&m.stories);
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(Some(&fc), &cache, &m.own);
    persist::save(&cache, &m.own, &sandbox.persist).unwrap();

    write(
        &m.own.join("notes/doc-2.md"),
        "---\ntitle: Doc two, edited while closed\n---\n# Doc 2\n",
    );
    let cache = relaunched(&m.own, &sandbox.persist);
    let (tree, (hits, inline, _)) = scan(Some(&fc), &cache, &m.own);
    assert_eq!((hits, inline), (20, 1));
    assert_eq!(json(&tree), uncached(Some(&fc), &m.own));

    // A same-mtime edit of another size is an edit too.
    persist::save(&cache, &m.own, &sandbox.persist).unwrap();
    let plain = m.own.join("notes/plain-1.md");
    let mtime = fs::metadata(&plain).unwrap().modified().unwrap();
    fs::write(&plain, "# Plain, and longer than it was\n").unwrap();
    set_mtime(&plain, mtime);
    let cache = relaunched(&m.own, &sandbox.persist);
    let (tree, (_, inline, _)) = scan(Some(&fc), &cache, &m.own);
    assert_eq!(inline, 1, "the size half of the stamp catches it");
    assert_eq!(json(&tree), uncached(Some(&fc), &m.own));
}

#[test]
fn a_loaded_cache_gives_the_same_tree_as_no_cache() {
    let m = mixed();
    let fc = indexed(&m.stories);
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(Some(&fc), &cache, &m.own);
    persist::save(&cache, &m.own, &sandbox.persist).unwrap();

    for headings in [default_summary_headings(), vec!["Story".to_string()]] {
        let cache = relaunched(&m.own, &sandbox.persist);
        let loaded = scan_full(Some(&fc), Some(&cache), &m.own, "", &headings).unwrap();
        let plain = scan_full(Some(&fc), None, &m.own, "", &headings).unwrap();
        assert_eq!(json(&loaded), json(&plain), "headings {headings:?}");
    }
}

#[test]
fn a_shaped_10k_tree_relaunches_with_no_reads_and_rereads_only_edits() {
    use crate::perf_support::ShapedTree;

    let tmp = tempfile::tempdir().unwrap();
    let tree = ShapedTree::write(&tmp.path().join("content"), 10_000).unwrap();
    let mut index = FrontmatterCache::new();
    for story in tree.stories() {
        let entry = FrontmatterCache::prepare_refresh(story, "default");
        let _ = index.commit_refresh(story, entry);
    }
    let fc = FrontmatterCache::shared(index);
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan_without_deadline(&fc, &cache, tree.root());
    persist::save(&cache, tree.root(), &sandbox.persist).unwrap();

    let mut cache = relaunched(tree.root(), &sandbox.persist);
    let (hits, inline, _) = scan_without_deadline(&fc, &cache, tree.root());
    assert_eq!((hits, inline), (10_000, 0), "relaunch: no reads");

    let docs = tree.docs();
    for m in [1, 10, 100] {
        persist::save(&cache, tree.root(), &sandbox.persist).unwrap();
        for j in 0..m {
            append(&docs[(j * 97 + m) % docs.len()], "\nEdited.\n");
        }
        cache = relaunched(tree.root(), &sandbox.persist);
        let (hits, inline, _) = scan_without_deadline(&fc, &cache, tree.root());
        assert_eq!((hits, inline), (10_000 - m, m), "{m} edits while closed");
    }
}
