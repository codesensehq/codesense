// SPDX-License-Identifier: MIT
//! The scan cache on disk: a relaunch reads only what changed, a bad file is
//! an empty cache, roots are isolated, and writes are safe, owner-only,
//! throttled and bounded.
//!
//! A relaunch is a complete scan, a write and a fresh cache loaded from the
//! file, never the process registry. The writer's clock and sleep are a fake
//! the sleeper moves, so no test waits.

use std::sync::atomic::{AtomicBool, Ordering};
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

#[test]
fn a_refused_entry_never_reaches_disk() {
    let (tmp, docs) = docs_root(2);
    let (racy, old) = (&docs[0], &docs[1]);
    let now = SystemTime::now();
    set_mtime(racy, now);
    set_mtime(old, now - RACY_WINDOW);
    let _clock = clock::set_now(now);
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(None, &cache, tmp.path());
    persist::save(&cache, tmp.path(), &sandbox.persist).unwrap();

    let cache = relaunched(tmp.path(), &sandbox.persist);
    assert!(!is_cached(&cache, racy, stamp(racy)), "the racy file");
    assert!(is_cached(&cache, old, stamp(old)), "the old file");
    assert_eq!(cached_files(&cache), 1);
}

// ----- AC 2: a bad file is an empty cache, never an error -----------------

/// A valid file for the mixed tree, as JSON, so a test can tamper with it.
fn saved_value(m: &Mixed, persist: &Persist) -> serde_json::Value {
    let cache = fresh_cache();
    scan(None, &cache, &m.own);
    persist::save(&cache, &m.own, persist).unwrap();
    serde_json::from_slice(&fs::read(persist::file_for(persist.dir(), &m.own)).unwrap()).unwrap()
}

/// Loading `bytes` as `root`'s file gives an empty cache, and a scan on it is
/// a correct cold scan.
fn assert_empty_load(case: &str, m: &Mixed, persist: &Persist, bytes: Option<&[u8]>) {
    let file = persist::file_for(persist.dir(), &m.own);
    match bytes {
        Some(bytes) => write_bytes(&file, bytes),
        None => {
            let _ = fs::remove_file(&file);
        }
    }
    let loaded = persist::load(&m.own, persist);
    assert!(loaded.is_empty(), "{case}: an empty cache");
    let cache = shared(loaded);
    let tree = scan_full(None, Some(&cache), &m.own, "", &default_summary_headings())
        .unwrap_or_else(|e| panic!("{case}: the scan failed: {e}"));
    let (_, inline, _) = seams::take_counts().unwrap();
    assert_eq!(inline, 21, "{case}: a cold scan");
    assert_eq!(json(&tree), uncached(None, &m.own), "{case}");
}

fn write_bytes(path: &Path, bytes: &[u8]) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, bytes).unwrap();
}

fn tampered(value: &serde_json::Value, key: &str, to: serde_json::Value) -> Vec<u8> {
    let mut value = value.clone();
    value[key] = to;
    serde_json::to_vec(&value).unwrap()
}

#[test]
fn a_missing_corrupt_truncated_or_wrong_version_file_is_an_empty_cache() {
    let m = mixed();
    let sandbox = sandbox();
    let persist = &sandbox.persist;
    let good = saved_value(&m, persist);
    let bytes = serde_json::to_vec(&good).unwrap();
    assert!(
        !persist::load(&m.own, persist).is_empty(),
        "the good file loads"
    );

    assert_empty_load("missing", &m, persist, None);
    assert_empty_load("corrupt", &m, persist, Some(b"{\"version\": 1, \"entr"));
    assert_empty_load("truncated", &m, persist, Some(&bytes[..bytes.len() / 2]));
    assert_empty_load("empty", &m, persist, Some(b""));
    assert_empty_load("not UTF-8", &m, persist, Some(&[0xff, 0xfe, 0x7b, 0x80]));
    assert_empty_load(
        "the wrong shape",
        &m,
        persist,
        Some(br#"{"version": 1, "entries": "none"}"#),
    );
    assert_empty_load(
        "an older version",
        &m,
        persist,
        Some(&tampered(
            &good,
            "version",
            (persist::SCAN_CACHE_VERSION - 1).into(),
        )),
    );
    assert_empty_load(
        "another app version",
        &m,
        persist,
        Some(&tampered(&good, "app", "0.0.0-another".into())),
    );
    let limit = bytes.len() as u64 - 1;
    assert_empty_load(
        "over the byte limit",
        &m,
        &persist.clone().with_byte_limit(limit),
        Some(&bytes),
    );
    assert_empty_load(
        "over the entry cap",
        &m,
        &persist.clone().with_cap(5),
        Some(&bytes),
    );
}

#[test]
fn the_stored_root_must_match_the_requested_root() {
    let m = mixed();
    let sandbox = sandbox();
    let good = saved_value(&m, &sandbox.persist);
    let elsewhere = m.parent.to_str().unwrap();
    assert_empty_load(
        "another root",
        &m,
        &sandbox.persist,
        Some(&tampered(&good, "root", elsewhere.into())),
    );
}

/// Parses that fill every field of the disk format, made by the scan's own
/// parse functions: a story with an open tag, a story whose frontmatter
/// doesn't parse, an `.html` with `cs:*` tags, a README with every
/// frontmatter key under two heading lists, and a README whose frontmatter
/// doesn't parse.
fn fixtures() -> Vec<(&'static str, ScanParse)> {
    use crate::commands::pipeline_scanner::{read_entry_parse, read_main_parse};

    const MTIME: u64 = 1_764_460_800_000_000_000;
    let tmp = tempfile::tempdir().unwrap();
    let file = |name: &str, body: &str| {
        let path = tmp.path().join(name);
        write(&path, body);
        path
    };
    let entry = |path: PathBuf| {
        let (fields, parse_error, open_tags) = read_entry_parse(&path).unwrap();
        ScanParse::Entry(Arc::new(EntryParse {
            fields,
            parse_error,
            open_tags,
            mtime: Some(MTIME),
        }))
    };
    let main = |path: &Path, headings: &[String]| {
        let (parse, read_ok) =
            read_main_parse(path, headings, super::super::headings_key(headings));
        assert!(read_ok);
        ScanParse::Main(Arc::new(parse))
    };

    let story = file(
        "1-story.md",
        "---\ntype: story\nstatus: todo\nstory_id: F-1\nsource_repo: org/repo\n\
         flavour: plain\n---\n# F-1\n",
    );
    let broken = file(
        "2-broken.md",
        "---\ntype: story\nstatus: [todo\nstory_id: F-2\n---\n# F-2\n",
    );
    let page = file(
        "page.html",
        "<html><head><meta name=\"cs:type\" content=\"story\">\
         <meta name=\"cs:status\" content=\"review\">\
         <meta name=\"cs:story-id\" content=\"F-3\"><title>Page</title></head></html>",
    );
    let readme = file(
        "README.md",
        "---\n\
         depends_on: [F-1]\n\
         tags: [infra]\n\
         status: in-progress\n\
         type: epic\n\
         supporting_docs: [notes.md]\n\
         story_id: F-4\n\
         source_repo: org/repo\n\
         work_repo: org/work\n\
         dev_branch: dev/f-4\n\
         branch_name: feat/f-4\n\
         team: default\n\
         repos: [org/repo]\n\
         branch: integration/f-4\n\
         scope_context: [ctx]\n\
         scope_install: [install]\n\
         points: 3\n\
         sprint: 2026-08-A\n\
         assigned_to: octocat-dev\n\
         rank: a0\n\
         subject_id: S-1\n\
         title: The epic\n\
         ---\n\
         # Epic\n\n## Purpose\n\nWhy it exists.\n\n## Story\n\nWhat it does.\n",
    );
    let broken_readme = file("broken/README.md", "---\nstatus: [open\n---\n# Broken\n");
    vec![
        ("story with an open tag", entry(story)),
        ("story that doesn't parse", entry(broken)),
        ("html with cs tags", entry(page)),
        (
            "readme, default headings",
            main(&readme, &default_summary_headings()),
        ),
        (
            "readme, story heading",
            main(&readme, &["Story".to_string()]),
        ),
        (
            "readme that doesn't parse",
            main(&broken_readme, &default_summary_headings()),
        ),
    ]
}

fn disk_value(parse: &ScanParse) -> serde_json::Value {
    serde_json::to_value(persist::DiskParseRef::of(parse)).unwrap()
}

#[test]
fn the_parse_fixture_matches_the_golden_for_this_scan_cache_version() {
    let mut hasher = blake3::Hasher::new();
    for (name, parse) in fixtures() {
        hasher.update(name.as_bytes());
        hasher.update(
            serde_json::to_string(&disk_value(&parse))
                .unwrap()
                .as_bytes(),
        );
    }
    // The file around them, at fixed stamps and a fixed app and root.
    let entries: persist::Snapshot = fixtures()
        .into_iter()
        .zip(1u64..)
        .map(|((name, parse), n)| {
            let stamp = FileStamp::new(u128::from(n) * 1_000_000_007, n * 10);
            (
                PathBuf::from(format!("/fixed/root/{name}.md")),
                stamp,
                parse,
            )
        })
        .collect();
    let (file, count) = persist::file_json("0.0.0-golden", "/fixed/root", &entries).unwrap();
    assert_eq!(count, entries.len());
    hasher.update(file.as_bytes());
    let digest = hasher.finalize().to_hex().to_string();
    let goldens = persist::SCAN_CACHE_GOLDENS;
    for i in 1..goldens.len() {
        let ((before, old), (after, new)) = (goldens[i - 1], goldens[i]);
        assert!(after > before, "one row per version, oldest first");
        assert_ne!(old, new, "a new version pins a new digest");
    }
    let (version, golden) = goldens[goldens.len() - 1];
    let next = persist::SCAN_CACHE_VERSION + 1;
    assert_eq!(
        version,
        persist::SCAN_CACHE_VERSION,
        "add the row ({}, \"{digest}\") for the new SCAN_CACHE_VERSION",
        persist::SCAN_CACHE_VERSION
    );
    assert_eq!(
        digest, golden,
        "the disk format or a parse changed: bump SCAN_CACHE_VERSION to {next} and add the \
         row ({next}, \"{digest}\"); a pinned row is never edited"
    );
}

#[test]
fn the_fixtures_fill_every_field() {
    use std::collections::BTreeSet;

    fn filled(value: &serde_json::Value) -> bool {
        use serde_json::Value;
        match value {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_f64() != Some(0.0),
            Value::String(s) => !s.is_empty(),
            Value::Array(items) => !items.is_empty(),
            Value::Object(fields) => !fields.is_empty(),
        }
    }
    let mut keys = BTreeSet::new();
    let mut set = BTreeSet::new();
    for (_, parse) in fixtures() {
        let value = disk_value(&parse);
        let (variant, body) = value.as_object().unwrap().iter().next().unwrap();
        for (key, field) in body.as_object().unwrap() {
            let fields = match (key.as_str(), field.as_object()) {
                ("fields", Some(fields)) => fields
                    .iter()
                    .map(|(name, v)| (format!("fields.{name}"), v))
                    .collect(),
                _ => vec![(format!("{variant}.{key}"), field)],
            };
            for (name, v) in fields {
                if filled(v) {
                    set.insert(name.clone());
                }
                keys.insert(name);
            }
        }
    }
    let unset: Vec<_> = keys.difference(&set).collect();
    assert!(unset.is_empty(), "no fixture fills {unset:?}");
    assert!(keys.contains("fields.subject_id") && keys.contains("Main.purpose_text"));
}

#[test]
fn headings_key_is_a_pinned_length_prefixed_blake3() {
    use super::super::headings_key;

    let list = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let key = headings_key(&list(&["Purpose", "Story"]));
    assert_eq!(key, HEADINGS_KEY_PIN, "pinned across toolchains: {key}");
    assert_ne!(
        headings_key(&list(&["a b"])),
        headings_key(&list(&["a", "b"]))
    );
    assert_ne!(
        headings_key(&list(&["ab"])),
        headings_key(&list(&["a", "b"]))
    );
    assert_ne!(headings_key(&list(&[])), headings_key(&list(&[""])));
}

const HEADINGS_KEY_PIN: u64 = 4160017358438837250;

// ----- AC 3: roots are isolated ------------------------------------------

#[test]
fn two_roots_persist_and_load_independently() {
    let a = mixed();
    let b = mixed();
    let sandbox = sandbox();
    let persist = &sandbox.persist;
    let (cache_a, cache_b) = (fresh_cache(), fresh_cache());
    scan(None, &cache_a, &a.own);
    scan(None, &cache_b, &b.own);
    persist::save(&cache_a, &a.own, persist).unwrap();
    persist::save(&cache_b, &b.own, persist).unwrap();
    let (file_a, file_b) = (sandbox.file(&a.own), sandbox.file(&b.own));
    assert_ne!(file_a, file_b, "one file per root");
    let bytes_b = fs::read(&file_b).unwrap();

    edit(&a.own.join("notes/doc-1.md"));
    scan(None, &cache_a, &a.own);
    persist::save(&cache_a, &a.own, persist).unwrap();
    assert_eq!(
        fs::read(&file_b).unwrap(),
        bytes_b,
        "A's write left B's file"
    );

    fs::write(&file_a, b"{\"corrupt").unwrap();
    assert!(persist::load(&a.own, persist).is_empty());
    let (_, (_, inline, _)) = scan(None, &relaunched(&b.own, persist), &b.own);
    assert_eq!(inline, 0, "B stays warm with A's file corrupt");

    fs::remove_file(&file_a).unwrap();
    let (_, (_, inline, _)) = scan(None, &relaunched(&b.own, persist), &b.own);
    assert_eq!(inline, 0, "B stays warm with A's file gone");
}

#[test]
fn a_childs_file_keeps_its_inherited_files_through_its_prune() {
    let m = mixed();
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(None, &cache, &m.own);
    scan(None, &cache, &m.own);
    persist::save(&cache, &m.own, &sandbox.persist).unwrap();

    let inherited = m.parent.join("epic/p1.md");
    let loaded = persist::load(&m.own, &sandbox.persist);
    assert!(loaded.get(&inherited, stamp(&inherited)).is_some());
    let (tree, (_, inline, _)) = scan(None, &shared(loaded), &m.own);
    assert_eq!(
        inline, 0,
        "the inherited files are hits after a relaunch too"
    );
    assert!(json(&tree).contains("p1.md"));
}

// ----- AC 4: writes are safe, owner-only, throttled and bounded -----------

#[test]
fn plan_decides_each_write() {
    use persist::{interval, plan, Plan};

    let t0 = Instant::now();
    let every = Duration::from_secs(30);
    let secs = Duration::from_secs;
    assert_eq!(
        plan(t0, None, 1, 0, every),
        Plan::WriteNow,
        "the first write"
    );
    assert_eq!(
        plan(t0 + secs(10), Some(t0), 2, 1, every),
        Plan::WriteAt(t0 + every),
        "within the interval"
    );
    assert_eq!(plan(t0 + every, Some(t0), 2, 1, every), Plan::WriteNow);
    assert_eq!(plan(t0 + secs(10), Some(t0), 1, 1, every), Plan::Idle);
    assert_eq!(plan(t0, None, 0, 0, every), Plan::Idle, "nothing to write");

    assert_eq!(interval(Duration::ZERO), every, "at least 30 s");
    assert_eq!(interval(secs(2)), every);
    assert_eq!(interval(secs(4)), secs(40), "10 times the last write");
}

#[test]
fn a_failed_write_keeps_the_old_file_and_is_retried() {
    let (tmp, docs) = docs_root(4);
    let root = tmp.path();
    let sandbox = sandbox();
    let persist = &sandbox.persist;
    assert!(app_scan(root, persist).1, "the first scan writes");
    let file = sandbox.file(root);
    let before = fs::read(&file).unwrap();
    let (written_gen, _, _) = persist::writer_state(root);

    // A directory where the write's temp file goes makes every write fail.
    let blocker = file.with_extension("json.tmp");
    fs::create_dir_all(blocker.join("held")).unwrap();
    edit(&docs[1]);
    let (_, wrote) = app_scan(root, persist);
    assert!(wrote, "a writer ran");
    assert_eq!(fs::read(&file).unwrap(), before, "the old file is kept");
    let (after_failure, _, running) = persist::writer_state(root);
    assert_eq!(
        after_failure, written_gen,
        "the failed write isn't recorded"
    );
    assert!(!running);

    fs::remove_dir_all(&blocker).unwrap();
    let retry = persist::after_scan(root, persist).expect("the next writer retries");
    retry.join().unwrap();
    let loaded = persist::load(root, persist);
    assert!(loaded.get(&docs[1], stamp(&docs[1])).is_some());
}

#[test]
fn a_change_after_the_snapshot_is_written_next() {
    let (tmp, docs) = docs_root(4);
    let root = tmp.path().to_path_buf();
    let sandbox = sandbox();
    let fired = Arc::new(AtomicBool::new(false));
    let persist = sandbox.persist.clone().with_after_snapshot({
        let (root, doc, fired) = (root.clone(), docs[2].clone(), Arc::clone(&fired));
        move || {
            if !fired.swap(true, Ordering::SeqCst) {
                edit(&doc);
                let cache = persist::cache_for(&root, None);
                scan_full(None, Some(&cache), &root, "", &default_summary_headings()).unwrap();
            }
        }
    });

    assert!(app_scan(&root, &persist).1);
    assert!(fired.load(Ordering::SeqCst));
    assert_eq!(persist::writes(&root), 2, "the writer looped once");
    assert_eq!(sandbox.sleeps(), vec![Duration::from_secs(30)]);
    let loaded = persist::load(&root, &persist);
    assert!(
        loaded.get(&docs[2], stamp(&docs[2])).is_some(),
        "the change made after the snapshot is on disk"
    );
    assert!(!persist::writer_state(&root).2);
}

#[test]
fn a_panicking_writer_does_not_block_the_next() {
    let (tmp, docs) = docs_root(4);
    let root = tmp.path();
    let sandbox = sandbox();
    let panicked = Arc::new(AtomicBool::new(false));
    let persist = sandbox.persist.clone().with_sleeper({
        let (now, panicked) = (Arc::clone(&sandbox.now), Arc::clone(&panicked));
        move |pause| {
            if !panicked.swap(true, Ordering::SeqCst) {
                panic!("an injected writer panic");
            }
            *now.lock().unwrap() += pause;
        }
    });
    assert!(app_scan(root, &persist).1, "the first write doesn't sleep");

    edit(&docs[0]);
    let cache = persist::cache_for(root, Some(&persist));
    scan(None, &cache, root);
    let writer = persist::after_scan(root, &persist).expect("a writer starts");
    assert!(writer.join().is_err(), "the writer panicked in its sleep");
    assert!(!persist::writer_state(root).2, "running is cleared");

    let next = persist::after_scan(root, &persist).expect("the next writer starts");
    next.join().unwrap();
    let loaded = persist::load(root, &persist);
    assert!(loaded.get(&docs[0], stamp(&docs[0])).is_some());
}

#[cfg(unix)]
#[test]
fn the_file_and_its_directory_are_owner_only() {
    use std::os::unix::fs::PermissionsExt;

    let (tmp, _docs) = docs_root(2);
    let sandbox = sandbox();
    assert!(app_scan(tmp.path(), &sandbox.persist).1);
    let file = sandbox.file(tmp.path());
    let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode();
    assert_eq!(mode(&file) & 0o077, 0, "the file is 0600");
    assert_eq!(
        mode(file.parent().unwrap()) & 0o077,
        0,
        "its directory is 0700"
    );
}

#[test]
fn saves_are_throttled_and_only_follow_a_changed_cache() {
    let (tmp, docs) = docs_root(4);
    let root = tmp.path().to_path_buf();
    let sandbox = sandbox();
    // A second scan lands while the first one's writer waits out the interval.
    let (second_scan, second_writer) = (
        Arc::new(AtomicBool::new(false)),
        Arc::new(AtomicBool::new(false)),
    );
    let persist = sandbox.persist.clone().with_sleeper({
        let (now, sleeps) = (Arc::clone(&sandbox.now), Arc::clone(&sandbox.sleeps));
        let (root, doc, outer) = (root.clone(), docs[2].clone(), sandbox.persist.clone());
        let (second_scan, second_writer) = (Arc::clone(&second_scan), Arc::clone(&second_writer));
        move |pause| {
            if !second_scan.swap(true, Ordering::SeqCst) {
                edit(&doc);
                let cache = persist::cache_for(&root, Some(&outer));
                scan(None, &cache, &root);
                let writer = persist::after_scan(&root, &outer);
                second_writer.store(writer.is_some(), Ordering::SeqCst);
            }
            sleeps.lock().unwrap().push(pause);
            *now.lock().unwrap() += pause;
        }
    });

    assert!(app_scan(&root, &persist).1);
    assert_eq!(persist::writes(&root), 1, "a changed cache writes at once");
    assert!(sandbox.sleeps().is_empty(), "the first write doesn't wait");

    edit(&docs[3]);
    assert!(app_scan(&root, &persist).1);
    assert!(second_scan.load(Ordering::SeqCst), "the second scan ran");
    assert!(
        !second_writer.load(Ordering::SeqCst),
        "the second scan starts no writer while one waits"
    );
    assert_eq!(persist::writes(&root), 2, "two scans, one write");
    assert_eq!(
        sandbox.sleeps(),
        vec![Duration::from_secs(30)],
        "the trailing write waits for the last write plus 30 s"
    );
    let loaded = persist::load(&root, &persist);
    for doc in [&docs[2], &docs[3]] {
        assert!(
            loaded.get(doc, stamp(doc)).is_some(),
            "both scans' parses are in the one write"
        );
    }

    let (_, wrote) = app_scan(&root, &persist);
    assert!(!wrote, "an unchanged scan starts no writer");
    assert_eq!(persist::writes(&root), 2);
}

#[test]
fn a_load_alone_never_writes() {
    let (tmp, _docs) = docs_root(4);
    let root = tmp.path();
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(None, &cache, root);
    persist::save(&cache, root, &sandbox.persist).unwrap();
    let file = sandbox.file(root);
    let (bytes, mtime) = (
        fs::read(&file).unwrap(),
        fs::metadata(&file).unwrap().modified().unwrap(),
    );

    let ((_, inline, _), wrote) = app_scan(root, &sandbox.persist);
    assert_eq!(inline, 0, "the first scan is warm from the file");
    assert!(!wrote, "an unchanged scan after a load starts no writer");
    assert_eq!(persist::writes(root), 0);
    assert_eq!(fs::read(&file).unwrap(), bytes);
    assert_eq!(fs::metadata(&file).unwrap().modified().unwrap(), mtime);
}

#[test]
fn a_concurrent_first_load_is_parsed_once_and_memory_wins() {
    let m = mixed();
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(None, &cache, &m.own);
    persist::save(&cache, &m.own, &sandbox.persist).unwrap();

    // An entry already in memory before the file loads.
    let doc = m.own.join("notes/doc-3.md");
    let mine = Arc::new(EntryParse {
        fields: Default::default(),
        parse_error: None,
        open_tags: Default::default(),
        mtime: Some(super::super::stamp_mtime(stamp(&doc))),
    });
    lock_recover(&scan_cache_for(&m.own)).insert(
        doc.clone(),
        stamp(&doc),
        ScanParse::Entry(Arc::clone(&mine)),
    );

    let start = Arc::new(std::sync::Barrier::new(2));
    let scans: Vec<_> = (0..2)
        .map(|_| {
            let (root, persist) = (m.own.clone(), sandbox.persist.clone());
            let start = Arc::clone(&start);
            std::thread::spawn(move || {
                start.wait();
                let cache = persist::cache_for(&root, Some(&persist));
                scan(None, &cache, &root).1
            })
        })
        .collect();
    for scan in scans {
        let (_, inline, _) = scan.join().unwrap();
        assert_eq!(inline, 0, "both first scans are warm");
    }
    assert_eq!(persist::loads(&m.own), 1, "the file is parsed once");
    let held = lock_recover(&scan_cache_for(&m.own))
        .get(&doc, stamp(&doc))
        .cloned();
    match held {
        Some(ScanParse::Entry(held)) => assert!(Arc::ptr_eq(&held, &mine), "memory wins"),
        other => panic!("expected the in-memory entry, got {other:?}"),
    }
}

#[test]
fn a_cut_short_scan_persists_but_prunes_nothing_on_disk() {
    let (tmp, docs) = docs_root(12);
    let root = tmp.path();
    let sandbox = sandbox();
    let persist = &sandbox.persist;
    app_scan(root, persist);
    let gone = (docs[0].clone(), stamp(&docs[0]));
    fs::remove_file(&gone.0).unwrap();
    edit(&docs[5]);
    edit(&docs[7]);

    seams::set_read_budget(Some(1));
    let cache = persist::cache_for(root, Some(persist));
    let cut = scan_full(None, Some(&cache), root, "", &default_summary_headings());
    seams::set_read_budget(None);
    assert!(cut.unwrap_err().contains("timed out"));
    persist::after_scan(root, persist).unwrap().join().unwrap();

    let loaded = persist::load(root, persist);
    assert!(
        loaded.get(&gone.0, gone.1).is_some(),
        "nothing pruned on disk"
    );
    let reread = [&docs[5], &docs[7]]
        .into_iter()
        .filter(|doc| loaded.get(doc, stamp(doc)).is_some())
        .count();
    assert_eq!(reread, 1, "the cut scan's parse reached the file");

    app_scan(root, persist);
    let loaded = persist::load(root, persist);
    assert!(
        loaded.get(&gone.0, gone.1).is_none(),
        "a complete walk shrinks it"
    );
    assert_eq!(loaded.len(), 11);
}

#[test]
fn over_the_cap_no_file_is_kept() {
    let m = mixed();
    let sandbox = sandbox();
    assert!(app_scan(&m.own, &sandbox.persist).1);
    let file = sandbox.file(&m.own);
    assert!(file.exists());

    let capped = sandbox.persist.clone().with_cap(5);
    edit(&m.own.join("notes/doc-4.md"));
    let held = lock_recover(&scan_cache_for(&m.own)).len();
    assert!(app_scan(&m.own, &capped).1);
    assert!(!file.exists(), "the file over the cap is deleted");
    assert_eq!(
        lock_recover(&scan_cache_for(&m.own)).len(),
        held,
        "memory is untouched"
    );

    let cache = persist::cache_for(&m.own, Some(&capped));
    let tree = scan_full(None, Some(&cache), &m.own, "", &default_summary_headings()).unwrap();
    assert_eq!(
        json(&tree),
        uncached(None, &m.own),
        "the next scan is correct"
    );
}

#[test]
fn over_the_byte_limit_no_file_is_kept() {
    let m = mixed();
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(None, &cache, &m.own);
    let saved = persist::save(&cache, &m.own, &sandbox.persist).unwrap();
    let file = sandbox.file(&m.own);
    assert!(file.exists());

    let limited = sandbox.persist.clone().with_byte_limit(saved.bytes - 1);
    let over = persist::save(&cache, &m.own, &limited).unwrap();
    assert_eq!((over.entries, over.bytes), (0, 0), "nothing written");
    assert!(!file.exists(), "the old file is removed");

    let fits = sandbox.persist.clone().with_byte_limit(saved.bytes);
    persist::save(&cache, &m.own, &fits).unwrap();
    assert_eq!(
        persist::load(&m.own, &fits).len(),
        lock_recover(&cache).len(),
        "a file at the limit is written and loads"
    );
}

#[cfg(unix)]
#[test]
fn a_non_utf8_root_is_memory_only() {
    use std::os::unix::ffi::OsStrExt;

    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join(std::ffi::OsStr::from_bytes(b"odd-\xff"));
    let sandbox = sandbox();
    let cache = persist::cache_for(&root, Some(&sandbox.persist));
    lock_recover(&cache).insert(
        root.join("a.md"),
        FileStamp::new(1, 1),
        ScanParse::Entry(Arc::new(EntryParse {
            fields: Default::default(),
            parse_error: None,
            open_tags: Default::default(),
            mtime: Some(1),
        })),
    );
    assert_eq!(persist::loads(&root), 0, "no load");
    assert!(
        persist::after_scan(&root, &sandbox.persist).is_none(),
        "and no writer to fail and retry"
    );
    assert!(persist::save(&cache, &root, &sandbox.persist).is_err());
    assert!(!sandbox.persist.dir().exists(), "nothing on disk");
}

#[cfg(unix)]
#[test]
fn a_non_utf8_path_is_left_out_of_the_file() {
    use std::os::unix::ffi::OsStrExt;

    let m = mixed();
    let sandbox = sandbox();
    let cache = fresh_cache();
    scan(None, &cache, &m.own);
    let odd = m
        .own
        .join(std::ffi::OsStr::from_bytes(b"notes/odd-\xff.md"));
    lock_recover(&cache).insert(
        odd.clone(),
        FileStamp::new(1, 1),
        ScanParse::Entry(Arc::new(EntryParse {
            fields: Default::default(),
            parse_error: None,
            open_tags: Default::default(),
            mtime: Some(1),
        })),
    );
    let saved = persist::save(&cache, &m.own, &sandbox.persist).unwrap();
    assert_eq!(saved.entries, 21, "the rest are written");
    let loaded = persist::load(&m.own, &sandbox.persist);
    assert_eq!(loaded.len(), 21);
    assert!(loaded.get(&odd, FileStamp::new(1, 1)).is_none());
}

fn command_scan(
    persist: Option<&Persist>,
    root: &Path,
) -> (
    Result<DerivedPipelineTree, String>,
    Option<std::thread::JoinHandle<()>>,
) {
    crate::commands::pipeline_scanner::scan_with_persisted_cache(
        persist,
        None,
        root,
        "",
        "",
        "",
        &default_summary_headings(),
        &MetadataValidityConfig::default(),
        ScanBudget::for_command(None, Instant::now()),
    )
}

#[test]
fn a_cut_short_command_scan_still_writes_its_parses() {
    let (tmp, _docs) = docs_root(12);
    let root = tmp.path();
    let sandbox = sandbox();
    seams::set_read_budget(Some(5));
    let (result, writer) = command_scan(Some(&sandbox.persist), root);
    seams::set_read_budget(None);
    assert!(result.unwrap_err().contains("timed out"));
    writer
        .expect("an Err scan still starts the writer")
        .join()
        .unwrap();
    assert_eq!(persist::load(root, &sandbox.persist).len(), 5);
}

#[test]
fn a_command_scan_with_no_cache_dir_is_memory_only() {
    let (tmp, _docs) = docs_root(3);
    let root = tmp.path();
    let (result, writer) = command_scan(None, root);
    assert!(result.is_ok());
    assert!(writer.is_none(), "no writer without a cache dir");
    assert_eq!(persist::loads(root), 0, "and no load");
    let (_, (_, inline, _)) = scan(None, &scan_cache_for(root), root);
    assert_eq!(inline, 0, "the session cache still serves the next scan");
}
