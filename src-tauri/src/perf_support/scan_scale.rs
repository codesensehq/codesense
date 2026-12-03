// SPDX-License-Identifier: MIT
//! The scan scale harness: times the classic list scan and the file view's
//! open path on very large content trees, with no app and no data dir.
//!
//! - **Classic view.** The list scan with no deadline, a fresh scan cache per
//!   scenario and a frontmatter cache indexed from the tree's stories. Every
//!   scenario but `cold` starts from a warm cache; each mutation is made after
//!   the warm-up scan and before the timed one. `over_10s` says whether the
//!   app's 10 s deadline would have stopped the scan.
//! - **Relaunch.** `relaunch` writes the warm cache's file to a temp dir, loads
//!   a fresh cache from it as a relaunched app does, then times the first scan
//!   on it. Its runs add the load, the write's snapshot and write, and the
//!   file's size.
//! - **File view.** `first_paint` runs the live hub's open path through its
//!   bench seam: the paint (the root's entries), the fill (each child folder's
//!   entries and one status scoped to the root) and, on a tree the harness
//!   owns, edits to one listed file. Per-folder listings time a folder's rows
//!   and its git status both whole and scoped to the folder. A generated tree
//!   is a team's content in a team-shaped org ([`super::team_tree`]), and the
//!   file view runs twice on it: as a person lists it, and as the app lists a
//!   team's folder, through the team's view with that team as the caller.
//! - **Equality.** The cached scan's tree must equal an uncached scan's, JSON
//!   for JSON. It is checked once per tree, outside the timed region.
//!
//! [`run`] is the entry; the `scan_scale_harness` example is a thin `main`
//! over it.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::shaped_tree::{settle, ShapeMix, ShapedTree};
use super::team_tree;
use crate::commands::file_surface::{self, ContentAccess};
use crate::commands::pipeline_scanner::{
    self, scan_for_bench, BenchScanCache, MetadataValidityConfig, ScanCounts,
};
use crate::context_repo::caller_scope::CallerScope;
use crate::install::frontmatter_cache::FrontmatterCache;
use crate::live_hub::files::bench;

/// The app's scan deadline.
const APP_DEADLINE: Duration = Duration::from_secs(10);
/// Files dirtied in a generated tree's git repo, and how many of them go in the
/// wide folder.
const DIRTY_FILES: usize = 10;
const DIRTY_IN_WIDE: usize = 3;

/// The harness's options. See [`Args::parse`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Args {
    /// Tree sizes to generate, in [`ShapeMix::measured`].
    pub generate: Vec<usize>,
    /// An existing content tree, read and never written.
    pub root: Option<PathBuf>,
    /// With `root`: a new or empty dir to copy `root` into, so the mutation
    /// scenarios run on the copy.
    pub mutate_copy: Option<PathBuf>,
    pub runs: usize,
    pub json: Option<PathBuf>,
    pub seed: u64,
    /// Where the run's temp dir goes; the system temp dir when `None`.
    pub work_dir: Option<PathBuf>,
}

impl Default for Args {
    fn default() -> Self {
        Self {
            generate: vec![10_000, 50_000, 100_000, 150_000],
            root: None,
            mutate_copy: None,
            runs: 5,
            json: None,
            seed: 7,
            work_dir: None,
        }
    }
}

pub const USAGE: &str = "usage: scan_scale_harness [--generate N[,N...] | --root <content dir> \
[--mutate-copy <dir>]] [--runs K] [--json <file>] [--seed S] [--work-dir <dir>]";

impl Args {
    /// Parse the options, without the program name.
    pub fn parse(args: impl IntoIterator<Item = String>) -> Result<Self, String> {
        let mut parsed = Self::default();
        let mut generate = None;
        let mut args = args.into_iter();
        while let Some(flag) = args.next() {
            let mut value = || args.next().ok_or_else(|| format!("{flag} needs a value"));
            match flag.as_str() {
                "--generate" => {
                    let sizes = value()?
                        .split(',')
                        .map(|n| n.trim().replace('_', "").parse::<usize>())
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|error| format!("--generate: {error}"))?;
                    generate = Some(sizes);
                }
                "--root" => parsed.root = Some(PathBuf::from(value()?)),
                "--mutate-copy" => parsed.mutate_copy = Some(PathBuf::from(value()?)),
                "--runs" => {
                    parsed.runs = value()?
                        .parse()
                        .map_err(|error| format!("--runs: {error}"))?;
                }
                "--json" => parsed.json = Some(PathBuf::from(value()?)),
                "--seed" => {
                    parsed.seed = value()?
                        .parse()
                        .map_err(|error| format!("--seed: {error}"))?;
                }
                "--work-dir" => parsed.work_dir = Some(PathBuf::from(value()?)),
                other => return Err(format!("unknown option {other}\n{USAGE}")),
            }
        }
        match (&generate, &parsed.root) {
            (Some(_), Some(_)) => return Err("--generate and --root are exclusive".into()),
            (_, None) if parsed.mutate_copy.is_some() => {
                return Err("--mutate-copy needs --root".into())
            }
            (_, Some(_)) => parsed.generate.clear(),
            (Some(sizes), None) => parsed.generate = sizes.clone(),
            (None, None) => {}
        }
        if parsed.runs == 0 {
            return Err("--runs must be at least 1".into());
        }
        Ok(parsed)
    }
}

/// The whole run's report. Serialises to the harness's JSON.
#[derive(Debug, Serialize)]
pub struct Report {
    pub runs: usize,
    pub seed: u64,
    pub trees: Vec<TreeReport>,
}

/// One tree: generated at a size, or an existing root.
#[derive(Debug, Serialize)]
pub struct TreeReport {
    /// `generated` or `root`.
    pub source: &'static str,
    /// The md/html files under the tree, before any scenario ran.
    pub files: usize,
    pub stories: usize,
    pub docs: usize,
    pub classic: Vec<Scenario>,
    /// The file view as a person lists the tree.
    pub html: HtmlReport,
    /// The file view as the app lists a team's folder: through the team's view, with that team
    /// as the caller. A generated tree's only; `None` on a `--root` run.
    pub html_team: Option<HtmlReport>,
}

/// One classic-view scenario's runs.
#[derive(Debug, Serialize)]
pub struct Scenario {
    pub scenario: &'static str,
    pub p50_ms: f64,
    pub p95_ms: f64,
    /// Whether any run took longer than the app's deadline.
    pub over_10s: bool,
    pub runs: Vec<ScanRun>,
}

/// One timed scan.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct ScanRun {
    pub ms: f64,
    #[serde(flatten)]
    pub counts: ScanCounts,
    pub over_10s: bool,
    /// On a `relaunch` run only; absent from the JSON otherwise.
    #[serde(flatten)]
    pub relaunch: Option<RelaunchCost>,
}

/// What a relaunch costs before its first scan: loading the file, and the
/// write that made it.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct RelaunchCost {
    pub load_ms: f64,
    pub file_bytes: u64,
    /// The write's snapshot of the cache, under its lock.
    pub snapshot_ms: f64,
    /// The write's serialize and write, off the lock.
    pub write_ms: f64,
}

/// The file view on one tree.
#[derive(Debug, Serialize)]
pub struct HtmlReport {
    /// Paths git reports changed in the tree's repository.
    pub dirty: usize,
    pub first_paint: FirstPaint,
    pub folders: Vec<FolderReport>,
    /// Files whose row metadata the process keeps once every folder is listed.
    pub row_meta_len: usize,
}

/// The hub's open path on the root: the first paint, the fill that completes it and one edit.
#[derive(Debug, Serialize)]
pub struct FirstPaint {
    /// The cold first paint: the root's entries with no row metadata kept, one sample.
    pub paint_ms: f64,
    pub warm_p50_ms: f64,
    pub warm_p95_ms: f64,
    /// The cold paint's fill: each child folder's entries and the scoped status.
    pub fill_ms: f64,
    /// p50 of one edit to a file the settled view lists, through the hub's update, on a tree
    /// the harness may write: the generated tree or the `--mutate-copy` copy. `None` on a
    /// read-only `--root` run. The copy has no `.git`, so its edits run no git status:
    /// the edit-latency target reads the generated tree's number.
    pub edit_ms: Option<f64>,
    /// Rows the settled view holds: the root's and its child folders'.
    pub rows: usize,
    /// md/html files whose head the cold paint and its fill open.
    pub files_read: usize,
}

/// One folder's listing and its git status, whole and scoped.
#[derive(Debug, Serialize)]
pub struct FolderReport {
    /// Relative to the root; `""` is the root.
    pub folder: String,
    pub rows: usize,
    /// md/html files whose head the cold listing opens: every one in the folder and, for its
    /// summaries, in its child folders.
    pub files_read: usize,
    /// The cold listing, with no row metadata kept: one sample.
    pub cold_ms: f64,
    /// The warm listings, after the cold one: p50 and p95, and the heads they open together.
    pub list_p50_ms: f64,
    pub list_p95_ms: f64,
    pub warm_files_read: usize,
    /// One more warm listing, outside the timed runs, split by phase.
    pub split: ListSplit,
    pub whole: TintCall,
    pub scoped: TintCall,
}

/// One warm listing of a folder by phase. Its clock reads add time, so it is not one of the
/// timed runs. The four shares sum to about `total_ms`, the folder's own entries: the child
/// folders' listings for their summaries are in neither.
#[derive(Debug, Serialize)]
pub struct ListSplit {
    /// The folder's admit, its readdir, its entries' stat and their sort.
    pub enumerate_ms: f64,
    /// Each row's admit.
    pub admit_ms: f64,
    /// Each row's stat.
    pub stat_ms: f64,
    /// The rest of each row: its head and its JSON.
    pub build_ms: f64,
    pub total_ms: f64,
    /// The canonicalizes the folder's own entries made, every admission's together.
    pub canonicalizes: usize,
    /// `canonicalizes` over the folder's rows.
    pub canonicalizes_per_row: f64,
}

impl ListSplit {
    fn of(split: file_surface::RowSplit, rows: usize) -> Self {
        Self {
            enumerate_ms: ms(split.enumerate),
            admit_ms: ms(split.admit),
            stat_ms: ms(split.stat),
            build_ms: ms(split.build),
            total_ms: ms(split.total),
            canonicalizes: split.canonicalizes,
            canonicalizes_per_row: split.canonicalizes as f64 / usize::max(rows, 1) as f64,
        }
    }
}

/// Who lists the tree in [`measure_html`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Listing {
    /// A person, with no view: every path in the root.
    Human,
    /// The app's listing of a team's own folder: the team's view, that team the caller.
    Team,
}

impl Listing {
    /// The access this listing reads `root`, a canonical content folder, through.
    fn access(self, root: &Path) -> Result<ContentAccess, String> {
        match self {
            Self::Human => Ok(ContentAccess::new(
                root.to_path_buf(),
                None,
                CallerScope::Human,
            )),
            Self::Team => team_tree::access(root),
        }
    }
}

/// One `git_tints` call shape.
#[derive(Debug, Serialize)]
pub struct TintCall {
    /// The pathspec git ran with, relative to the work tree; `None` is the
    /// whole repository.
    pub pathspec: Option<String>,
    /// Paths it returned.
    pub paths: usize,
    pub p50_ms: f64,
    pub p95_ms: f64,
}

/// Run the harness. Writes the JSON report when `args.json` is set.
pub fn run(args: &Args) -> Result<Report, String> {
    let mut trees = Vec::new();
    for &files in &args.generate {
        let work = work_dir(args)?;
        let mix = ShapeMix::measured();
        let tree = team_tree::write_with(&work.path().join("org"), files, &mix, args.seed)
            .map_err(|error| format!("writing the {files}-file tree: {error}"))?;
        let cache_dir = work.path().join("scan-cache");
        trees.push(measure_generated(tree, &mix, args.runs, &cache_dir)?);
    }
    if let Some(root) = &args.root {
        trees.push(measure_root(root, args)?);
    }
    let report = Report {
        runs: args.runs,
        seed: args.seed,
        trees,
    };
    if let Some(path) = &args.json {
        let json = serde_json::to_string_pretty(&report).map_err(|error| error.to_string())?;
        fs::write(path, json).map_err(|error| format!("{}: {error}", path.display()))?;
    }
    Ok(report)
}

/// A temp dir for the run, under `--work-dir` when it is set.
fn work_dir(args: &Args) -> Result<tempfile::TempDir, String> {
    match &args.work_dir {
        Some(dir) => tempfile::tempdir_in(dir),
        None => tempfile::tempdir(),
    }
    .map_err(|error| format!("temp dir: {error}"))
}

fn measure_generated(
    mut tree: ShapedTree,
    mix: &ShapeMix,
    runs: usize,
    cache_dir: &Path,
) -> Result<TreeReport, String> {
    let index = index_of(tree.stories());
    let (stories, docs) = (tree.stories().len(), tree.docs().len());
    let classic = classic_scenarios(&mut tree, &index, runs, true, APP_DEADLINE, cache_dir)?;
    assert_cache_matches_uncached(tree.root(), &index)?;

    let dirtied = commit_and_dirty(&tree, mix.wide_folder())?;
    let mut folders = vec![String::new()];
    folders.extend(mix.wide_folder().map(str::to_owned));
    folders.push(mix.review_folders()[0].to_owned());
    let html = measure_html(
        tree.root(),
        &folders,
        runs,
        Some(tree.root()),
        Listing::Human,
    )?;
    let html_team = measure_html(tree.root(), &folders, runs, None, Listing::Team)?;
    for dirty in [html.dirty, html_team.dirty] {
        if dirty != dirtied {
            return Err(format!("git reports {dirty} dirty paths, not {dirtied}"));
        }
    }
    Ok(TreeReport {
        source: "generated",
        files: stories + docs,
        stories,
        docs,
        classic,
        html,
        html_team: Some(html_team),
    })
}

fn measure_root(root: &Path, args: &Args) -> Result<TreeReport, String> {
    let root = root
        .canonicalize()
        .map_err(|error| format!("{}: {error}", root.display()))?;
    let (stories, docs) = classify(&root);
    let index = index_of(&stories);
    let (story_count, doc_count) = (stories.len(), docs.len());
    let work = work_dir(args)?;
    let cache_dir = work.path().join("scan-cache");

    let (classic, copy) = match &args.mutate_copy {
        None => {
            let mut tree = ShapedTree::from_parts(root.clone(), stories, docs, args.seed);
            let classic = classic_scenarios(
                &mut tree,
                &index,
                args.runs,
                false,
                APP_DEADLINE,
                &cache_dir,
            )?;
            (classic, None)
        }
        Some(copy) => {
            let copy = prepare_copy(&root, copy)?;
            let (stories, docs) = classify(&copy);
            let index = index_of(&stories);
            let mut tree = ShapedTree::from_parts(copy.clone(), stories, docs, args.seed);
            let classic =
                classic_scenarios(&mut tree, &index, args.runs, true, APP_DEADLINE, &cache_dir)?;
            assert_cache_matches_uncached(tree.root(), &index)?;
            (classic, Some(copy))
        }
    };
    if args.mutate_copy.is_none() {
        assert_cache_matches_uncached(&root, &index)?;
    }

    let mut by_size = folder_sizes(&root);
    by_size.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let mut folders = vec![String::new()];
    folders.extend(by_size.into_iter().take(2).map(|(folder, _)| folder));
    // The root is read only: the edits run on the copy, or not at all.
    let html = measure_html(&root, &folders, args.runs, copy.as_deref(), Listing::Human)?;
    Ok(TreeReport {
        source: "root",
        files: story_count + doc_count,
        stories: story_count,
        docs: doc_count,
        classic,
        html,
        html_team: None,
    })
}

/// A frontmatter cache that indexes `stories`.
fn index_of(stories: &[PathBuf]) -> FrontmatterCache {
    let mut index = FrontmatterCache::new();
    for story in stories {
        let entry = FrontmatterCache::prepare_refresh(story, "default");
        let _ = FrontmatterCache::commit_refresh(&mut index, story, entry);
    }
    index
}

/// The classic scenarios. With `mutate` false only `cold`, `warm` and
/// `relaunch` run, and nothing under the tree is written. `relaunch` writes
/// its cache file in `cache_dir`.
fn classic_scenarios(
    tree: &mut ShapedTree,
    index: &FrontmatterCache,
    runs: usize,
    mutate: bool,
    deadline: Duration,
    cache_dir: &Path,
) -> Result<Vec<Scenario>, String> {
    type Mutation = fn(&mut ShapedTree, usize) -> std::io::Result<Vec<PathBuf>>;
    let (edit, add, delete): (Mutation, Mutation, Mutation) =
        (ShapedTree::edit, ShapedTree::add, ShapedTree::delete);
    let mut plan: Vec<(&'static str, Option<(Mutation, usize)>)> =
        vec![("cold", None), ("warm", None), ("relaunch", None)];
    if mutate {
        plan.extend([
            ("edit_1", Some((edit, 1))),
            ("edit_10", Some((edit, 10))),
            ("edit_100", Some((edit, 100))),
            ("add_1", Some((add, 1))),
            ("delete_1", Some((delete, 1))),
        ]);
    }
    let mut scenarios = Vec::with_capacity(plan.len());
    for (name, mutation) in plan {
        let mut scans = Vec::with_capacity(runs);
        for _ in 0..runs {
            let cache = BenchScanCache::new();
            if name != "cold" {
                scan_for_bench(tree.root(), index, &cache)?;
            }
            if name == "relaunch" {
                scans.push(timed_relaunch(
                    tree.root(),
                    index,
                    &cache,
                    cache_dir,
                    deadline,
                )?);
                continue;
            }
            if let Some((mutate, n)) = mutation {
                mutate(tree, n).map_err(|error| format!("{name}: {error}"))?;
            }
            scans.push(timed_scan(tree.root(), index, &cache, deadline)?);
        }
        scenarios.push(scenario(name, scans));
    }
    Ok(scenarios)
}

fn timed_scan(
    root: &Path,
    index: &FrontmatterCache,
    cache: &BenchScanCache,
    deadline: Duration,
) -> Result<ScanRun, String> {
    let start = Instant::now();
    let (_, counts) = scan_for_bench(root, index, cache)?;
    let elapsed = start.elapsed();
    Ok(ScanRun {
        ms: ms(elapsed),
        counts,
        over_10s: elapsed > deadline,
        relaunch: None,
    })
}

/// Write `warm`'s file, load a fresh cache from it as a relaunched app does,
/// then time the first scan on it.
fn timed_relaunch(
    root: &Path,
    index: &FrontmatterCache,
    warm: &BenchScanCache,
    cache_dir: &Path,
    deadline: Duration,
) -> Result<ScanRun, String> {
    let saved = warm.save(root, cache_dir)?;
    let start = Instant::now();
    let cache = BenchScanCache::load(root, cache_dir);
    let load = start.elapsed();
    let mut run = timed_scan(root, index, &cache, deadline)?;
    run.relaunch = Some(RelaunchCost {
        load_ms: ms(load),
        file_bytes: saved.bytes,
        snapshot_ms: ms(saved.snapshot),
        write_ms: ms(saved.write),
    });
    Ok(run)
}

fn scenario(name: &'static str, runs: Vec<ScanRun>) -> Scenario {
    let times: Vec<f64> = runs.iter().map(|run| run.ms).collect();
    Scenario {
        scenario: name,
        p50_ms: percentile(&times, 50),
        p95_ms: percentile(&times, 95),
        over_10s: runs.iter().any(|run| run.over_10s),
        runs,
    }
}

/// A warm cached scan's tree must equal an uncached scan's.
fn assert_cache_matches_uncached(root: &Path, index: &FrontmatterCache) -> Result<(), String> {
    let cache = BenchScanCache::new();
    scan_for_bench(root, index, &cache)?;
    let (cached, _) = scan_for_bench(root, index, &cache)?;
    let uncached = pipeline_scanner::scan_pipeline_tree_impl_with_cache(
        root,
        "",
        "",
        "",
        &pipeline_scanner::default_summary_headings(),
        Some(index),
        &MetadataValidityConfig::default(),
    )?;
    let json = |tree| serde_json::to_string(tree).map_err(|error| error.to_string());
    if json(&cached)? != json(&uncached)? {
        return Err(format!(
            "the cached scan of {} differs from the uncached scan",
            root.display()
        ));
    }
    Ok(())
}

/// How many of a folder's rows [`assert_rows_match_per_row`] compares.
const SAMPLED_ROWS: usize = 500;

/// Up to [`SAMPLED_ROWS`] of `folder`'s listed rows, spread over the listing, each equal to the
/// row [`ContentAccess::row_for_logical_path`] gives its path: [`ContentAccess::row_for_path`]'s,
/// in the nearest layer holding it. A view's listing builds its folder rows itself, so only its
/// file rows are compared, and the whole listing must equal today's per-row loop's. Outside the
/// timed runs. The unit tests check this on Linux; here it runs on the harness's filesystem,
/// whose name case and Unicode normalisation may differ.
fn assert_rows_match_per_row(access: &ContentAccess, folder: &str) -> Result<(), String> {
    let rows = access.lite_rows(Some(folder))?;
    if access.view.is_some() && rows != access.per_row_view_rows(Some(folder))? {
        return Err(format!(
            "{folder:?}: the listing differs from the per-row loop's"
        ));
    }
    let step = usize::max(usize::div_ceil(rows.len(), SAMPLED_ROWS), 1);
    for row in rows.iter().step_by(step) {
        if access.view.is_some() && row["kind"] == "dir" {
            continue;
        }
        let relative =
            serde_json::Value::as_str(&row["relativePath"]).ok_or("a row has no relative path")?;
        let expected = access.row_for_logical_path(Path::new(relative))?;
        if *row != expected {
            return Err(format!(
                "{folder:?}: the listed row for {relative} differs from the row for its path"
            ));
        }
    }
    Ok(())
}

/// Commit the whole tree in a new repository at its root, then dirty
/// [`DIRTY_FILES`] docs, [`DIRTY_IN_WIDE`] of them in `wide` when the tree has
/// one. Returns how many it dirtied.
fn commit_and_dirty(tree: &ShapedTree, wide: Option<&str>) -> Result<usize, String> {
    let git = |error: git2::Error| format!("git: {error}");
    let repo = git2::Repository::init(tree.root()).map_err(git)?;
    let mut index = repo.index().map_err(git)?;
    index
        .add_all(["*"], git2::IndexAddOption::DEFAULT, None)
        .map_err(git)?;
    index.write().map_err(git)?;
    let tree_id = index.write_tree().map_err(git)?;
    let commit_tree = repo.find_tree(tree_id).map_err(git)?;
    let signature = git2::Signature::now("harness", "harness@example.invalid").map_err(git)?;
    repo.commit(
        Some("HEAD"),
        &signature,
        &signature,
        "shaped tree",
        &commit_tree,
        &[],
    )
    .map_err(git)?;

    let wide = wide.map(|dir| tree.root().join(dir));
    let in_wide = |path: &&PathBuf| wide.as_ref().is_some_and(|dir| path.starts_with(dir));
    let mut dirty: Vec<&PathBuf> = tree
        .docs()
        .iter()
        .filter(in_wide)
        .take(DIRTY_IN_WIDE)
        .collect();
    let rest = DIRTY_FILES - dirty.len();
    dirty.extend(tree.docs().iter().filter(|p| !in_wide(p)).take(rest));
    for path in &dirty {
        let mut text = fs::read(path).map_err(|error| error.to_string())?;
        text.extend_from_slice(b"\nDirty.\n");
        fs::write(path, text).map_err(|error| error.to_string())?;
        settle(path).map_err(|error| error.to_string())?;
    }
    Ok(dirty.len())
}

/// The file view on `root` as `listing` lists it: the first paint and each of
/// `folders`, then the edits on `edit_tree`, a tree the harness may write.
fn measure_html(
    root: &Path,
    folders: &[String],
    runs: usize,
    edit_tree: Option<&Path>,
    listing: Listing,
) -> Result<HtmlReport, String> {
    // Canonical, so a symlinked root (a macOS `/var` temp dir) still gives the
    // scoped status a pathspec inside git's work tree.
    let root = root
        .canonicalize()
        .map_err(|error| format!("{}: {error}", root.display()))?;
    let access = listing.access(&root)?;
    let dirty = ContentAccess::git_tints(&access, None).len();

    let mut first_paint = first_paint(&access, runs)?;

    let mut reports = Vec::with_capacity(folders.len());
    for folder in folders {
        let absolute = root.join(folder);
        let listed = || {
            access
                .untinted_rows(Some(folder.as_str()))
                .map_err(|error| format!("listing {folder:?}: {error}"))
        };
        file_surface::clear_row_meta(&root);
        file_surface::ROW_READS.take();
        let start = Instant::now();
        listed()?;
        let cold_ms = ms(start.elapsed());
        let files_read = file_surface::ROW_READS.take();
        let (rows, list) = time_runs(runs, listed)?;
        let warm_files_read = file_surface::ROW_READS.take();
        let (profiled, split) = file_surface::RowTimes::profile(listed);
        profiled?;
        assert_rows_match_per_row(&access, folder)?;
        let (whole_tints, whole) = time_runs(runs, || Ok(ContentAccess::git_tints(&access, None)))?;
        let (scoped_tints, scoped) = time_runs(runs, || {
            Ok(ContentAccess::git_tints(&access, Some(&absolute)))
        })?;
        if let Some(outside) = scoped_tints
            .keys()
            .find(|path| !Path::new(path).starts_with(&absolute))
        {
            return Err(format!(
                "the status scoped to {folder:?} returned {outside}, outside the folder"
            ));
        }
        let pathspec = access
            .tint_pathspec(&absolute)
            .map(|relative| relative.to_string_lossy().into_owned());
        reports.push(FolderReport {
            folder: folder.clone(),
            rows: rows.len(),
            files_read,
            cold_ms,
            list_p50_ms: percentile(&list, 50),
            list_p95_ms: percentile(&list, 95),
            warm_files_read,
            split: ListSplit::of(split, rows.len()),
            whole: tint_call(None, whole_tints.len(), &whole),
            scoped: tint_call(pathspec, scoped_tints.len(), &scoped),
        });
    }
    if let Some(tree) = edit_tree {
        first_paint.edit_ms = Some(edit_ms(tree, runs)?);
    }
    Ok(HtmlReport {
        dirty,
        first_paint,
        folders: reports,
        row_meta_len: file_surface::row_meta_len(),
    })
}

/// The hub's open path on the root, timed: a cold paint and its fill, then
/// `runs` warm paints. `edit_ms` is left for [`edit_ms`].
fn first_paint(access: &ContentAccess, runs: usize) -> Result<FirstPaint, String> {
    file_surface::clear_row_meta(&access.own);
    file_surface::ROW_READS.take();
    let start = Instant::now();
    let mut view = bench::paint(access);
    let paint_ms = ms(start.elapsed());
    let start = Instant::now();
    bench::fill(&mut view);
    let fill_ms = ms(start.elapsed());
    let files_read = file_surface::ROW_READS.take();
    let warm: Vec<f64> = (0..runs)
        .map(|_| {
            let start = Instant::now();
            bench::paint(access);
            ms(start.elapsed())
        })
        .collect();
    Ok(FirstPaint {
        paint_ms,
        warm_p50_ms: percentile(&warm, 50),
        warm_p95_ms: percentile(&warm, 95),
        fill_ms,
        edit_ms: None,
        rows: view.rows(),
        files_read,
    })
}

/// The p50 of `runs` edits to one file the settled view on `tree` lists, each
/// timed through the hub's update. With no such file, a probe at the root
/// stands in and is removed after.
fn edit_ms(tree: &Path, runs: usize) -> Result<f64, String> {
    let tree = tree
        .canonicalize()
        .map_err(|error| format!("{}: {error}", tree.display()))?;
    let access = ContentAccess::new(tree.clone(), None, CallerScope::Human);
    let mut view = bench::paint(&access);
    bench::fill(&mut view);
    let (path, probe) = match bench::a_listed_file(&view) {
        Some(path) => (path, false),
        None => {
            let path = tree.join(EDIT_PROBE);
            fs::write(&path, "# Probe\n").map_err(|error| error.to_string())?;
            view = bench::paint(&access);
            bench::fill(&mut view);
            (path, true)
        }
    };
    let mut edits = Vec::with_capacity(runs);
    let mut timed = || -> Result<(), String> {
        for run in 0..runs {
            let mut text = fs::read(&path).map_err(|error| error.to_string())?;
            text.extend_from_slice(format!("\nEdit {run}.\n").as_bytes());
            fs::write(&path, text).map_err(|error| error.to_string())?;
            let start = Instant::now();
            bench::edit(&mut view, &path)?;
            edits.push(ms(start.elapsed()));
        }
        Ok(())
    };
    let result = timed();
    if probe {
        fs::remove_file(&path).map_err(|error| error.to_string())?;
    }
    result.map(|()| percentile(&edits, 50))
}

/// The file [`edit_ms`] writes at a tree's root when the view lists no file.
const EDIT_PROBE: &str = "edit-probe.md";

/// Whose rules pick a dir's entries.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Walk {
    /// The file view's listing: fs-core's listing filters; symlinks followed.
    Listing,
    /// The classic scan (`pipeline_scanner`'s directory loop): no dot names
    /// and no symlinks, files or folders.
    Scan,
}

/// A dir's entries under one [`Walk`]'s rules, split for the harness.
#[derive(Default)]
struct Children {
    /// The md/html files: those a listing reads or the scan parses.
    files: Vec<PathBuf>,
    folders: Vec<PathBuf>,
    /// Symlinks to folders, which only a listing shows: never walked into, so
    /// a link loop ends.
    linked_folders: Vec<PathBuf>,
}

fn list_children(dir: &Path, walk: Walk) -> Children {
    let mut children = Children::default();
    let Ok(entries) = fs::read_dir(dir) else {
        return children;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let linked = entry.file_type().is_ok_and(|kind| kind.is_symlink());
        let skipped = match walk {
            Walk::Listing => codesense_fs_core::filters::is_hidden_from_listing(&name),
            Walk::Scan => name.starts_with('.') || linked,
        };
        if skipped {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            if linked {
                children.linked_folders.push(path);
            } else {
                children.folders.push(path);
            }
        } else if is_pipeline_file(&path) {
            children.files.push(path);
        }
    }
    children
}

fn is_pipeline_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .and_then(crate::commands::pipeline_format::detect_format)
        .is_some()
}

/// Visit each dir under `root` that `walk` reaches, `root` first, with its
/// children. Symlinked folders are never walked into.
fn walk_dirs(
    root: &Path,
    walk: Walk,
    mut visit: impl FnMut(&Path, &Children) -> Result<(), String>,
) -> Result<(), String> {
    let mut dirs = vec![root.to_path_buf()];
    while let Some(dir) = dirs.pop() {
        let children = list_children(&dir, walk);
        visit(&dir, &children)?;
        dirs.extend(children.folders);
    }
    Ok(())
}

/// Every md/html file under `root` that `walk` reaches.
fn pipeline_files(root: &Path, walk: Walk) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let _ = walk_dirs(root, walk, |_, children| {
        found.extend(children.files.iter().cloned());
        Ok(())
    });
    found.sort();
    found
}

/// The files the classic scan reads, split into the stories a frontmatter
/// cache indexes and every other file.
fn classify(root: &Path) -> (Vec<PathBuf>, Vec<PathBuf>) {
    pipeline_files(root, Walk::Scan)
        .into_iter()
        .partition(|path| FrontmatterCache::prepare_refresh(path, "default").is_some())
}

/// Each folder under `root` the file view lists, relative, with its md/html
/// child count.
fn folder_sizes(root: &Path) -> Vec<(String, usize)> {
    let mut sizes = Vec::new();
    let _ = walk_dirs(root, Walk::Listing, |dir, children| {
        if let Ok(relative) = dir.strip_prefix(root) {
            if !relative.as_os_str().is_empty() {
                sizes.push((
                    relative.to_string_lossy().into_owned(),
                    children.files.len(),
                ));
            }
        }
        Ok(())
    });
    sizes
}

/// Copy the files the classic scan reads under `root` into `copy`, which must
/// be new or empty and outside `root`; nothing is created unless that holds.
/// Returns the copy's canonical path.
fn prepare_copy(root: &Path, copy: &Path) -> Result<PathBuf, String> {
    const INSIDE: &str = "--mutate-copy must be outside --root";
    let error = |error: std::io::Error| format!("{}: {error}", copy.display());
    let (target, missing) = resolved(copy).map_err(error)?;
    if target.starts_with(root) {
        return Err(INSIDE.into());
    }
    fs::create_dir_all(&target).map_err(error)?;
    let copy = target.canonicalize().map_err(error)?;
    if copy.starts_with(root) {
        // A link changed under us: take back what was created.
        if let Some(missing) = missing {
            let _ = fs::remove_dir_all(missing);
        }
        return Err(INSIDE.into());
    }
    if fs::read_dir(&copy).map_err(error)?.next().is_some() {
        return Err(format!("--mutate-copy {} is not empty", copy.display()));
    }
    walk_dirs(root, Walk::Scan, |_, children| {
        for file in &children.files {
            let relative = file.strip_prefix(root).map_err(|e| e.to_string())?;
            let target = copy.join(relative);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(error)?;
            }
            fs::copy(file, &target).map_err(error)?;
        }
        Ok(())
    })?;
    Ok(copy)
}

/// Where `path` will be once created, and the first of its dirs that does not
/// exist yet. The longest existing prefix is made canonical; the rest is joined
/// lexically, `..` included, as those dirs do not exist to be links.
fn resolved(path: &Path) -> std::io::Result<(PathBuf, Option<PathBuf>)> {
    use std::path::Component;
    let absolute = std::path::absolute(path)?;
    let components: Vec<Component> = absolute.components().collect();
    let mut existing = PathBuf::new();
    let mut split = 0;
    for (index, component) in components.iter().enumerate() {
        let next = existing.join(component);
        if !next.exists() {
            break;
        }
        existing = next;
        split = index + 1;
    }
    let mut out = existing.canonicalize()?;
    for component in &components[split..] {
        match component {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other),
        }
    }
    let missing = out
        .ancestors()
        .take_while(|dir| !dir.exists())
        .last()
        .map(Path::to_path_buf);
    Ok((out, missing))
}

fn time_runs<T>(
    runs: usize,
    mut call: impl FnMut() -> Result<T, String>,
) -> Result<(T, Vec<f64>), String> {
    let mut times = Vec::with_capacity(runs);
    let mut last = None;
    for _ in 0..runs {
        let start = Instant::now();
        last = Some(call()?);
        times.push(ms(start.elapsed()));
    }
    last.map(|value| (value, times))
        .ok_or_else(|| "no runs".to_owned())
}

fn tint_call(pathspec: Option<String>, paths: usize, times: &[f64]) -> TintCall {
    TintCall {
        pathspec,
        paths,
        p50_ms: percentile(times, 50),
        p95_ms: percentile(times, 95),
    }
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1_000.0
}

/// The nearest-rank percentile; 0 for no samples.
fn percentile(samples: &[f64], pct: usize) -> f64 {
    if samples.is_empty() {
        return 0.0;
    }
    let mut sorted = samples.to_vec();
    sorted.sort_by(f64::total_cmp);
    let rank = (pct * sorted.len()).div_ceil(100).max(1);
    sorted[rank - 1]
}

impl Report {
    /// The report as a plain-text table.
    pub fn table(&self) -> String {
        let mut out = String::new();
        for tree in &self.trees {
            out.push_str(&format!(
                "\n{} tree: {} files ({} stories, {} docs), {} run(s)\n",
                tree.source, tree.files, tree.stories, tree.docs, self.runs
            ));
            out.push_str(&format!(
                "{:<10} {:>10} {:>10} {:>8} {:>8} {:>6} {:>9} {:>9} {:>9} {:>9} {:>9}\n",
                "scenario",
                "p50 ms",
                "p95 ms",
                "hits",
                "inline",
                "stale",
                "over 10s",
                "load ms",
                "snap ms",
                "write ms",
                "file KB"
            ));
            for scenario in &tree.classic {
                let last = scenario.runs.last();
                let counts = last.map(|run| run.counts);
                let (hits, inline, stale) =
                    counts.map_or((0, 0, 0), |c| (c.hits, c.inline, c.stale));
                let relaunch = match last.and_then(|run| run.relaunch) {
                    Some(cost) => format!(
                        " {:>9.1} {:>9.1} {:>9.1} {:>9}",
                        cost.load_ms,
                        cost.snapshot_ms,
                        cost.write_ms,
                        cost.file_bytes / 1024
                    ),
                    None => String::new(),
                };
                out.push_str(&format!(
                    "{:<10} {:>10.1} {:>10.1} {:>8} {:>8} {:>6} {:>9}{relaunch}\n",
                    scenario.scenario,
                    scenario.p50_ms,
                    scenario.p95_ms,
                    hits,
                    inline,
                    stale,
                    scenario.over_10s
                ));
            }
            push_html(&mut out, "file view", &tree.html);
            if let Some(html) = &tree.html_team {
                push_html(&mut out, "team file view", html);
            }
        }
        out
    }
}

/// One file view's lines of [`Report::table`], each first paint line led by `label`.
fn push_html(out: &mut String, label: &str, html: &HtmlReport) {
    let paint = &html.first_paint;
    out.push_str(&format!(
        "{label} first paint: cold {:.1} ms, warm p50 {:.1} / p95 {:.1} ms, fill {:.1} \
         ms, edit p50 {}, {} rows, {} files read; {} dirty; {} files' row metadata kept\n",
        paint.paint_ms,
        paint.warm_p50_ms,
        paint.warm_p95_ms,
        paint.fill_ms,
        paint
            .edit_ms
            .map_or_else(|| "n/a".to_owned(), |edit| format!("{edit:.1} ms")),
        paint.rows,
        paint.files_read,
        html.dirty,
        html.row_meta_len
    ));
    for folder in &html.folders {
        out.push_str(&format!(
            "  {:<24} {:>7} rows {:>7} reads, list cold {:>9.1} ms, warm p50 {:>9.1} ms \
             ({} reads); status whole {} paths p50 {:.1} ms, scoped {:?} {} paths p50 \
             {:.1} ms\n",
            if folder.folder.is_empty() {
                "(root)"
            } else {
                folder.folder.as_str()
            },
            folder.rows,
            folder.files_read,
            folder.cold_ms,
            folder.list_p50_ms,
            folder.warm_files_read,
            folder.whole.paths,
            folder.whole.p50_ms,
            folder.scoped.pathspec.as_deref().unwrap_or("(none)"),
            folder.scoped.paths,
            folder.scoped.p50_ms,
        ));
        let split = &folder.split;
        String::push_str(
            out,
            &format!(
                "  {:<24} split: enumerate {:.1}, admit {:.1}, stat {:.1}, build {:.1} of \
                 {:.1} ms; {:.1} canonicalizes a row\n",
                "",
                split.enumerate_ms,
                split.admit_ms,
                split.stat_ms,
                split.build_ms,
                split.total_ms,
                split.canonicalizes_per_row,
            ),
        );
    }
}

#[cfg(test)]
mod tests;
