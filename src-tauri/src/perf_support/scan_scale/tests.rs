// SPDX-License-Identifier: MIT
//! The harness reports true counts, measures the file view's real open path,
//! and writes nothing outside its temp dir and its report.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use super::*;

/// Every entry under `root`, relative, with a file's bytes.
fn snapshot(root: &Path) -> Vec<(PathBuf, Option<Vec<u8>>)> {
    let mut entries = Vec::new();
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        for entry in fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let relative = path.strip_prefix(root).unwrap().to_path_buf();
            if path.is_dir() {
                entries.push((relative, None));
                dirs.push(path);
            } else {
                entries.push((relative, Some(fs::read(&path).unwrap())));
            }
        }
    }
    entries.sort();
    entries
}

fn counts(run: &ScanRun) -> (usize, usize, usize) {
    (run.counts.hits, run.counts.inline, run.counts.stale)
}

fn args(list: &[&str]) -> Args {
    Args::parse(list.iter().map(|arg| arg.to_string())).unwrap()
}

/// A 2,000-file measured tree.
fn shaped(tmp: &tempfile::TempDir) -> (ShapedTree, ShapeMix) {
    let mix = ShapeMix::measured();
    let tree = ShapedTree::write_with(&tmp.path().join("content"), 2_000, &mix, 7).unwrap();
    (tree, mix)
}

// ----- the classic view ---------------------------------------------------

#[test]
fn classic_scenarios_report_true_counts() {
    let tmp = tempfile::tempdir().unwrap();
    let (mut tree, _) = shaped(&tmp);
    let index = index_of(tree.stories());
    let (stories, docs) = (tree.stories().len(), tree.docs().len());
    let total = stories + docs;
    assert_eq!(total, 2_000);

    let cache_dir = tmp.path().join("scan-cache");
    let scenarios =
        classic_scenarios(&mut tree, &index, 1, true, APP_DEADLINE, &cache_dir).unwrap();
    let got: Vec<_> = scenarios
        .iter()
        .map(|s| (s.scenario, counts(&s.runs[0])))
        .collect();
    assert_eq!(
        got,
        vec![
            ("cold", (stories, docs, 0)),
            ("warm", (total, 0, 0)),
            ("relaunch", (total, 0, 0)),
            ("edit_1", (total - 1, 1, 0)),
            ("edit_10", (total - 10, 10, 0)),
            ("edit_100", (total - 100, 100, 0)),
            ("add_1", (total, 1, 0)),
            // The add left one more file, so the delete leaves `total` again.
            ("delete_1", (total, 0, 0)),
        ]
    );
    assert!(scenarios.iter().all(|s| !s.over_10s && s.runs.len() == 1));
    for scenario in &scenarios {
        let relaunch = scenario.runs[0].relaunch;
        assert_eq!(relaunch.is_some(), scenario.scenario == "relaunch");
    }
    let cost = scenarios[2].runs[0].relaunch.unwrap();
    assert!(cost.file_bytes > 0, "the relaunch loads a written file");

    assert_cache_matches_uncached(tree.root(), &index).unwrap();
}

#[test]
fn every_run_records_its_partials() {
    let tmp = tempfile::tempdir().unwrap();
    let (mut tree, _) = shaped(&tmp);
    let index = index_of(tree.stories());
    let cache_dir = tmp.path().join("scan-cache");
    // A partial every 512 ticks, so every run sends some: a scan of the
    // 2,000 files ticks at least once a file, and a partial at every tick
    // would rebuild the whole tree thousands of times a scan.
    pipeline_scanner::set_bench_partial_every(Some(512));
    let scenarios = classic_scenarios(&mut tree, &index, 1, false, APP_DEADLINE, &cache_dir);
    pipeline_scanner::set_bench_partial_every(None);
    for scenario in &scenarios.unwrap() {
        for run in &scenario.runs {
            let ScanCounts {
                partials,
                first_partial_us,
                ..
            } = run.counts;
            assert!(partials > 0, "{}: a bench scan streams", scenario.scenario);
            assert!(
                first_partial_us.is_some(),
                "{}: a first partial when one was sent",
                scenario.scenario
            );
            let json = serde_json::to_value(run).unwrap();
            assert_eq!(json["partials"], partials);
            assert_eq!(
                json["first_partial_us"],
                serde_json::json!(first_partial_us)
            );
        }
    }
}

#[test]
fn a_scan_past_the_deadline_still_reports_its_counts() {
    let tmp = tempfile::tempdir().unwrap();
    let (mut tree, _) = shaped(&tmp);
    let index = index_of(tree.stories());
    let cache_dir = tmp.path().join("scan-cache");
    let scenarios =
        classic_scenarios(&mut tree, &index, 2, false, Duration::ZERO, &cache_dir).unwrap();
    let names: Vec<_> = scenarios.iter().map(|s| s.scenario).collect();
    assert_eq!(names, ["cold", "warm", "relaunch"]);
    let cold = &scenarios[0];
    assert!(cold.over_10s);
    assert!(cold.runs.iter().all(|run| run.over_10s));
    assert_eq!(
        counts(&cold.runs[1]),
        (tree.stories().len(), tree.docs().len(), 0)
    );
}

// ----- the file view ------------------------------------------------------

#[test]
fn first_paint_reads_the_root_and_its_fill_one_level_below() {
    let tmp = tempfile::tempdir().unwrap();
    let (tree, mix) = shaped(&tmp);
    assert_eq!(
        commit_and_dirty(&tree, mix.wide_folder()).unwrap(),
        DIRTY_FILES
    );
    fs::write(tree.root().join("notes.md"), "# Notes\n").unwrap();
    settle(&tree.root().join("notes.md")).unwrap();
    let access = ContentAccess::new(
        tree.root().canonicalize().unwrap(),
        None,
        CallerScope::Human,
    );

    // Every generated file sits two folders below the root: the paint opens
    // only the root's notes, and the fill, which lists each child folder's
    // entries, opens none.
    let paint = first_paint(&access, 2).unwrap();
    assert_eq!(paint.files_read, 1);
    // The root's 3 folders and notes, then 3 review folders, 4 epics and
    // `docs/area-big`.
    assert_eq!(paint.rows, 4 + 3 + 4 + 1);
    assert_eq!(paint.edit_ms, None, "the edits run only on an owned tree");

    let report = measure_html(
        tree.root(),
        &[String::new()],
        2,
        Some(tree.root()),
        Listing::Human,
    )
    .unwrap();
    assert_eq!(report.first_paint.files_read, 1);
    assert_eq!(report.first_paint.rows, paint.rows);
    assert!(report.first_paint.paint_ms > 0.0);
    assert!(report.first_paint.fill_ms > 0.0);
    assert!(report.first_paint.edit_ms.unwrap() > 0.0);
    assert!(
        report.first_paint.warm_p50_ms > 0.0,
        "a second run is timed warm"
    );
    // The root's eager listing opens the same: its files and its child
    // folders' own files. Cold, as the paint's heads are forgotten first; warm, none.
    assert_eq!(report.folders[0].files_read, 1);
    assert!(report.folders[0].cold_ms > 0.0);
    assert_eq!(report.folders[0].warm_files_read, 0);
    assert!(report.row_meta_len >= 1, "the notes' head is kept");
}

/// The largest review folder of a 2,000-file tree, listed warm as the harness lists it.
fn largest_folder_listing(tmp: &tempfile::TempDir) -> (ContentAccess, &'static str) {
    let (tree, mix) = shaped(tmp);
    let access = ContentAccess::new(
        tree.root().canonicalize().unwrap(),
        None,
        CallerScope::Human,
    );
    let folder = mix.review_folders()[0];
    assert!(!access.untinted_rows(Some(folder)).unwrap().is_empty());
    (access, folder)
}

#[test]
fn a_profiled_listing_splits_into_four_shares_that_add_up() {
    let tmp = tempfile::tempdir().unwrap();
    let (access, folder) = largest_folder_listing(&tmp);
    let rows = access.untinted_rows(Some(folder)).unwrap();

    let (profiled, split) = file_surface::RowTimes::profile(|| access.untinted_rows(Some(folder)));
    assert_eq!(profiled.unwrap(), rows, "profiling changes no row");
    for (share, spent) in [
        ("enumerate", split.enumerate),
        ("admit", split.admit),
        ("stat", split.stat),
        ("build", split.build),
    ] {
        assert!(spent > Duration::ZERO, "{share} took no time: {split:?}");
    }
    let sum = split.enumerate + split.admit + split.stat + split.build;
    let bound = Duration::from_millis(2).max(split.total / 20);
    assert!(
        sum.abs_diff(split.total) <= bound,
        "the shares sum to {sum:?}, not about {:?}",
        split.total
    );
    assert!(file_surface::RowTimes::is_idle(), "a profile disarms");

    let report = measure_html(&access.own, &[folder.to_owned()], 1, None, Listing::Human).unwrap();
    let split = &report.folders[0].split;
    assert!(split.total_ms > 0.0 && split.admit_ms > 0.0, "{split:?}");
}

#[test]
fn a_team_listing_splits_into_four_shares_within_its_total() {
    let tmp = tempfile::tempdir().unwrap();
    let mix = ShapeMix::measured();
    let tree = team_tree::write_with(&tmp.path().join("org"), 2_000, &mix, 7).unwrap();
    let access = Listing::Team
        .access(&tree.root().canonicalize().unwrap())
        .unwrap();
    let folder = mix.review_folders()[0];
    let rows = access.untinted_rows(Some(folder)).unwrap();
    assert!(!rows.is_empty());

    let (profiled, split) = file_surface::RowTimes::profile(|| access.untinted_rows(Some(folder)));
    assert_eq!(profiled.unwrap(), rows, "profiling changes no row");
    for (share, spent) in [
        ("enumerate", split.enumerate),
        ("admit", split.admit),
        ("stat", split.stat),
        ("build", split.build),
    ] {
        assert!(spent > Duration::ZERO, "{share} took no time: {split:?}");
    }
    let sum = split.enumerate + split.admit + split.stat + split.build;
    assert!(sum <= split.total, "the shares overlap: {split:?}");
    assert!(
        split.canonicalizes >= rows.len(),
        "every row is admitted: {split:?}"
    );
    assert!(file_surface::RowTimes::is_idle(), "a profile disarms");

    let report = measure_html(tree.root(), &[folder.to_owned()], 1, None, Listing::Team).unwrap();
    let split = &report.folders[0].split;
    assert!(split.total_ms > 0.0 && split.admit_ms > 0.0, "{split:?}");
    assert_eq!(
        split.canonicalizes_per_row,
        split.canonicalizes as f64 / report.folders[0].rows as f64
    );
}

#[test]
fn an_unprofiled_listing_records_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let (access, folder) = largest_folder_listing(&tmp);
    access.untinted_rows(Some(folder)).unwrap();
    access.untinted_rows(None).unwrap();
    assert!(file_surface::RowTimes::is_idle());
}

#[test]
fn the_edits_use_a_probe_when_the_view_lists_no_file_and_remove_it() {
    let tmp = tempfile::tempdir().unwrap();
    let (tree, _) = shaped(&tmp);
    let before = snapshot(tree.root());
    assert!(edit_ms(tree.root(), 2).unwrap() > 0.0);
    assert!(!tree.root().join(EDIT_PROBE).exists());
    assert_eq!(snapshot(tree.root()), before);
}

#[test]
fn a_scoped_status_returns_only_the_folders_dirty_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let (tree, mix) = shaped(&tmp);
    commit_and_dirty(&tree, mix.wide_folder()).unwrap();
    let wide = mix.wide_folder().unwrap();

    crate::commands::file_surface::TINT_STATUSES.with_borrow_mut(Vec::clear);
    let report = measure_html(
        tree.root(),
        &[String::new(), wide.to_owned()],
        1,
        None,
        Listing::Human,
    )
    .unwrap();
    // The reported pathspec is the one the scoped status passed git.
    let passed = crate::commands::file_surface::TINT_STATUSES.take();
    assert!(passed.contains(&Some(PathBuf::from(wide))), "{passed:?}");
    assert_eq!(report.dirty, 10);
    let folder = &report.folders[1];
    assert_eq!(folder.folder, wide);
    assert_eq!(
        (folder.whole.pathspec.as_deref(), folder.whole.paths),
        (None, 10)
    );
    assert_eq!(
        (folder.scoped.pathspec.as_deref(), folder.scoped.paths),
        (Some(wide), 3)
    );

    let root = tree.root().canonicalize().unwrap();
    let access = ContentAccess::new(root.clone(), None, CallerScope::Human);
    let scoped = ContentAccess::git_tints(&access, Some(&root.join(wide)));
    assert_eq!(scoped.len(), 3);
    assert!(scoped
        .keys()
        .all(|path| Path::new(path).starts_with(root.join(wide))));
}

#[cfg(unix)]
#[test]
fn a_symlinked_root_still_scopes_its_status() {
    let tmp = tempfile::tempdir().unwrap();
    let (tree, mix) = shaped(&tmp);
    commit_and_dirty(&tree, mix.wide_folder()).unwrap();
    let wide = mix.wide_folder().unwrap();
    let link = tmp.path().join("link");
    std::os::unix::fs::symlink(tree.root(), &link).unwrap();

    crate::commands::file_surface::TINT_STATUSES.with_borrow_mut(Vec::clear);
    let report = measure_html(&link, &[wide.to_owned()], 1, None, Listing::Human).unwrap();
    let folder = &report.folders[0];
    assert_eq!(folder.scoped.pathspec.as_deref(), Some(wide));
    assert_eq!(folder.scoped.paths, 3);
    let passed = crate::commands::file_surface::TINT_STATUSES.take();
    assert!(passed.contains(&Some(PathBuf::from(wide))), "{passed:?}");
}

/// A tree with a dot folder, a secret, `.git`, a symlinked file and a
/// symlinked folder that loops back to the root.
#[cfg(unix)]
fn linked_tree(root: &Path) {
    for (path, body) in [
        ("a/one.md", "# One\n"),
        ("a/b/two.html", "<p>Two</p>"),
        (".claude/three.md", "# Three\n"),
        (".env.md", "SECRET=1\n"),
        (".git/four.md", "# Four\n"),
        ("a/notes.txt", "not a pipeline file"),
    ] {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, body).unwrap();
        settle(&path).unwrap();
    }
    std::os::unix::fs::symlink(root.join("a/one.md"), root.join("a/linked.md")).unwrap();
    std::os::unix::fs::symlink(root, root.join("a/loop")).unwrap();
}

fn relative_files(root: &Path, walk: Walk) -> Vec<String> {
    pipeline_files(root, walk)
        .into_iter()
        .map(|path| {
            path.strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect()
}

#[cfg(unix)]
#[test]
fn the_listing_walk_lists_what_the_file_view_lists_and_ends_on_a_link_loop() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("content");
    linked_tree(&root);

    // Dot folders and symlinked files are listed; secrets and `.git` are not;
    // the looping folder is listed but not walked into.
    assert_eq!(
        relative_files(&root, Walk::Listing),
        [
            ".claude/three.md",
            "a/b/two.html",
            "a/linked.md",
            "a/one.md"
        ]
    );
    let mut sizes = folder_sizes(&root);
    sizes.sort();
    assert_eq!(
        sizes,
        [
            (String::from(".claude"), 1),
            (String::from("a"), 2),
            (String::from("a/b"), 1)
        ]
    );
    // Listing `a` reads `one.md` and `b`'s file; `linked.md` resolves to `one.md`, so its head
    // is the one just kept. Through the link, the root has no listed files (its only file is a
    // secret).
    crate::commands::file_surface::ROW_READS.take();
    ContentAccess::new(root.canonicalize().unwrap(), None, CallerScope::Human)
        .untinted_rows(Some("a"))
        .unwrap();
    assert_eq!(crate::commands::file_surface::ROW_READS.take(), 2);
}

#[cfg(unix)]
#[test]
fn the_scan_walk_reads_what_the_classic_scan_reads() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("content");
    linked_tree(&root);

    // No dot names and no symlinks of any kind, as `pipeline_scanner` skips.
    assert_eq!(
        relative_files(&root, Walk::Scan),
        ["a/b/two.html", "a/one.md"]
    );
    let (stories, docs) = classify(&root);
    assert_eq!(stories.len() + docs.len(), 2);

    // The copy the mutation scenarios run on holds the same files.
    let copy = prepare_copy(&root.canonicalize().unwrap(), &tmp.path().join("copy")).unwrap();
    assert_eq!(
        relative_files(&copy, Walk::Listing),
        ["a/b/two.html", "a/one.md"]
    );
}

// ----- the entry ----------------------------------------------------------

#[test]
fn options_parse_and_conflicts_are_refused() {
    let defaults = args(&[]);
    assert_eq!(defaults.generate, [10_000, 50_000, 100_000, 150_000]);
    assert_eq!((defaults.runs, defaults.root.as_ref()), (5, None));
    let parsed = args(&[
        "--generate",
        "10_000,100000",
        "--runs",
        "3",
        "--json",
        "r.json",
    ]);
    assert_eq!(parsed.generate, [10_000, 100_000]);
    assert_eq!(
        (parsed.runs, parsed.json),
        (3, Some(PathBuf::from("r.json")))
    );
    assert!(args(&["--root", "/x"]).generate.is_empty());

    let refused = |list: &[&str]| Args::parse(list.iter().map(|a| a.to_string())).is_err();
    assert!(refused(&["--generate", "10", "--root", "/x"]));
    assert!(refused(&["--mutate-copy", "/y"]));
    assert!(refused(&["--runs", "0"]));
    assert!(refused(&["--runs"]));
    assert!(refused(&["--bogus"]));
}

#[test]
fn a_generated_run_reports_every_scenario_and_writes_only_its_sandbox() {
    let sandbox = tempfile::tempdir().unwrap();
    let work = sandbox.path().join("work");
    fs::create_dir(&work).unwrap();
    let json = sandbox.path().join("report.json");
    let before = snapshot(sandbox.path());

    let report = run(&args(&[
        "--generate",
        "2000",
        "--runs",
        "1",
        "--json",
        json.to_str().unwrap(),
        "--work-dir",
        work.to_str().unwrap(),
    ]))
    .unwrap();

    let mut expected: Vec<PathBuf> = before.into_iter().map(|(path, _)| path).collect();
    expected.push(PathBuf::from("report.json"));
    expected.sort();
    let after: Vec<PathBuf> = snapshot(sandbox.path())
        .into_iter()
        .map(|(path, _)| path)
        .collect();
    assert_eq!(after, expected, "only the report is left in the sandbox");

    let tree = &report.trees[0];
    assert_eq!((tree.source, tree.files), ("generated", 2_000));
    let scenarios: Vec<_> = tree.classic.iter().map(|s| s.scenario).collect();
    assert_eq!(
        scenarios,
        ["cold", "warm", "relaunch", "edit_1", "edit_10", "edit_100", "add_1", "delete_1"]
    );
    let folders: Vec<_> = tree
        .html
        .folders
        .iter()
        .map(|f| f.folder.as_str())
        .collect();
    assert_eq!(folders, ["", "docs/area-big", "reviews/findings"]);
    assert_eq!(tree.html.dirty, 10);
    assert!(report.table().contains("edit_100"));

    let value: Value = serde_json::from_slice(&fs::read(&json).unwrap()).unwrap();
    let keys = |value: &Value| -> Vec<String> {
        let mut keys: Vec<String> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    };
    assert_eq!(keys(&value), ["runs", "seed", "trees"]);
    let tree = &value["trees"][0];
    assert_eq!(
        keys(tree),
        [
            "classic",
            "docs",
            "files",
            "html",
            "html_team",
            "source",
            "stories"
        ]
    );
    assert_eq!(keys(&tree["html_team"]), keys(&tree["html"]));
    assert_eq!(
        keys(&tree["html_team"]["folders"][2]),
        keys(&tree["html"]["folders"][2])
    );
    assert!(report.table().contains("team file view first paint"));
    assert_eq!(
        keys(&tree["classic"][0]),
        ["over_10s", "p50_ms", "p95_ms", "runs", "scenario"]
    );
    assert_eq!(
        keys(&tree["classic"][0]["runs"][0]),
        [
            "first_partial_us",
            "hits",
            "inline",
            "ms",
            "over_10s",
            "partials",
            "stale"
        ]
    );
    assert_eq!(tree["classic"][2]["scenario"], "relaunch");
    assert_eq!(
        keys(&tree["classic"][2]["runs"][0]),
        [
            "file_bytes",
            "first_partial_us",
            "hits",
            "inline",
            "load_ms",
            "ms",
            "over_10s",
            "partials",
            "snapshot_ms",
            "stale",
            "write_ms"
        ]
    );
    assert_eq!(tree["classic"][2]["runs"][0]["inline"], 0);
    assert!(report.table().contains("load ms"));
    assert_eq!(
        keys(&tree["html"]),
        ["dirty", "first_paint", "folders", "row_meta_len"]
    );
    assert_eq!(
        keys(&tree["html"]["first_paint"]),
        [
            "edit_ms",
            "files_read",
            "fill_ms",
            "paint_ms",
            "rows",
            "warm_p50_ms",
            "warm_p95_ms"
        ]
    );
    let folder = &tree["html"]["folders"][1];
    assert_eq!(
        keys(folder),
        [
            "cold_ms",
            "files_read",
            "folder",
            "list_p50_ms",
            "list_p95_ms",
            "rows",
            "scoped",
            "split",
            "warm_files_read",
            "whole"
        ]
    );
    assert_eq!(
        keys(&folder["split"]),
        [
            "admit_ms",
            "build_ms",
            "canonicalizes",
            "canonicalizes_per_row",
            "enumerate_ms",
            "stat_ms",
            "total_ms"
        ]
    );
    assert_eq!(
        keys(&folder["scoped"]),
        ["p50_ms", "p95_ms", "paths", "pathspec"]
    );
    assert_eq!(folder["scoped"]["pathspec"], "docs/area-big");
    assert_eq!(folder["whole"]["pathspec"], Value::Null);
}

#[test]
fn a_root_run_leaves_every_file_under_the_root_unchanged() {
    let tmp = tempfile::tempdir().unwrap();
    let mix = ShapeMix::measured();
    let tree = ShapedTree::write_with(&tmp.path().join("content"), 500, &mix, 7).unwrap();
    commit_and_dirty(&tree, mix.wide_folder()).unwrap();
    // A file the view lists, which an edit on the root would write.
    fs::write(tree.root().join("notes.md"), "# Notes\n").unwrap();
    settle(&tree.root().join("notes.md")).unwrap();
    let before = snapshot(tree.root());
    let root = tree.root().to_str().unwrap();

    let report = run(&args(&["--root", root, "--runs", "1"])).unwrap();
    assert_eq!(snapshot(tree.root()), before, "the root is read only");
    let measured = &report.trees[0];
    assert_eq!(measured.source, "root");
    assert_eq!(measured.files, 501);
    let names: Vec<_> = measured.classic.iter().map(|s| s.scenario).collect();
    assert_eq!(
        names,
        ["cold", "warm", "relaunch"],
        "no mutation runs on the root"
    );
    assert_eq!(
        counts(&measured.classic[2].runs[0]),
        (measured.files, 0, 0),
        "the relaunch reads nothing"
    );
    assert_eq!(
        counts(&measured.classic[0].runs[0]),
        (tree.stories().len(), tree.docs().len() + 1, 0)
    );
    assert_eq!(measured.html.dirty, 11, "the dirty count is recorded");
    assert!(measured.html_team.is_none(), "a root run lists as a person");
    assert_eq!(
        measured.html.first_paint.edit_ms, None,
        "no edit on the root"
    );

    // The mutation scenarios run on a copy.
    let copy = tmp.path().join("copy");
    let report = run(&args(&[
        "--root",
        root,
        "--mutate-copy",
        copy.to_str().unwrap(),
        "--runs",
        "1",
    ]))
    .unwrap();
    assert_eq!(snapshot(tree.root()), before, "the root is read only");
    assert_eq!(report.trees[0].classic.len(), 8);
    assert!(
        report.trees[0].html.first_paint.edit_ms.is_some(),
        "the edits run on the copy"
    );
    assert!(copy.join("docs/area-big").is_dir());
    assert!(!copy.join(".git").exists(), "the copy leaves git out");
}

#[test]
fn a_copy_inside_the_root_is_refused_before_anything_is_created() {
    let tmp = tempfile::tempdir().unwrap();
    let mix = ShapeMix::measured();
    let tree = ShapedTree::write_with(&tmp.path().join("content"), 200, &mix, 7).unwrap();
    let before = snapshot(tree.root());
    let root = tree.root().to_str().unwrap();

    let out = tmp.path().join("out");
    let through_parent = out.join("new/../../content/x");
    for copy in [
        tree.root().join("new/copy"),
        tree.root().join("docs"),
        through_parent,
    ] {
        let shown = copy.display();
        let refused = run(&args(&[
            "--root",
            root,
            "--mutate-copy",
            copy.to_str().unwrap(),
            "--runs",
            "1",
        ]));
        assert_eq!(
            refused.err().as_deref(),
            Some("--mutate-copy must be outside --root"),
            "{shown}"
        );
        assert_eq!(
            snapshot(tree.root()),
            before,
            "{shown}: the root is unchanged"
        );
    }
    assert!(!out.exists(), "nothing is created on the way");
}
