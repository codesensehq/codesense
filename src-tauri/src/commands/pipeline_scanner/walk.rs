// SPDX-License-Identifier: MIT
//! The scan's first two passes. [`walk`] lists the tree breadth first into a
//! flat [`DirListing`], reading no file; [`resolve`] then serves each listed
//! file from the frontmatter cache, the scan cache or a read, in the same
//! order. `build` turns both into the tree.

use std::fs;
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use log::warn;

use super::scan_cache::{self, EntryParse, MainParse};
use super::{
    has_pipeline_extension, is_pipeline_document, is_supporting_doc, main_doc_priority_names,
    natural_cmp, FileStamp, ScanStats,
};
use crate::install::frontmatter_cache::{CacheEntry, FrontmatterCache};

/// Every dir and file the walk has seen, in breadth-first order. `dirs[0]` is
/// the root; `dirs[listed..]` are seen but not yet listed.
pub(super) struct DirListing {
    pub(super) dirs: Vec<ListedDir>,
    pub(super) files: Vec<ListedFile>,
    pub(super) listed: u32,
    /// The main-doc names in precedence order, lowercased.
    main_names: Vec<String>,
}

/// One dir. Its sub-dirs and files are appended, each as one contiguous range,
/// when it is listed; until then both ranges are empty.
pub(super) struct ListedDir {
    pub(super) path: PathBuf,
    pub(super) rel: String,
    pub(super) subdirs: Range<u32>,
    /// Main-doc candidates in `read_dir` order, then stories, then supporting
    /// docs, each natural-sorted.
    pub(super) files: Range<u32>,
    /// The main doc, a candidate or a story with the configured name.
    pub(super) main: Option<u32>,
    /// `.meta/pipeline.json`, or the error reading it.
    pub(super) pipeline_json: Option<Result<String, String>>,
    /// Why `read_dir` failed: the dir becomes an `order_error` node.
    pub(super) list_error: Option<String>,
    /// A strict scan's failure to read an entry; `resolve` raises it.
    pub(super) walk_failure: Option<String>,
}

pub(super) struct ListedFile {
    pub(super) path: PathBuf,
    /// The walk's lstat, which keys the scan cache.
    pub(super) stamp: Option<FileStamp>,
    pub(super) kind: EntryKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum EntryKind {
    /// A md/html file the frontmatter routes to `stories` or `docs`.
    Story,
    /// A README/index-like name, kept only as the main doc.
    MainCandidate,
    /// A canvas or image: a plain row in `docs`, never read.
    Supporting,
}

impl DirListing {
    /// A listing of `root` alone, unlisted. `main_doc` is the configured main
    /// doc name, or empty.
    pub(super) fn new(root: &Path, rel: String, main_doc: &str) -> Self {
        let configured = (!main_doc.is_empty()).then_some(main_doc);
        Self {
            dirs: vec![ListedDir::new(root.to_path_buf(), rel)],
            files: Vec::new(),
            listed: 0,
            main_names: main_doc_priority_names(configured),
        }
    }
}

impl ListedDir {
    fn new(path: PathBuf, rel: String) -> Self {
        Self {
            path,
            rel,
            subdirs: 0..0,
            files: 0..0,
            main: None,
            pipeline_json: None,
            list_error: None,
            walk_failure: None,
        }
    }
}

fn index(at: usize) -> u32 {
    u32::try_from(at).expect("a scan lists fewer than 2^32 entries")
}

/// List `listing.dirs[listed..]` in order until all are listed or the
/// budget runs out. A streaming scan sends partials as it goes.
pub(super) fn walk(listing: &mut DirListing, stats: &ScanStats) {
    while (listing.listed as usize) < listing.dirs.len() {
        if stats.cut_here(listing, &[]) || !list_next_dir(listing, stats) {
            return;
        }
        listing.listed += 1;
        #[cfg(test)]
        scan_cache::seams::note_listed();
    }
}

/// The failure a strict scan keeps for an entry it couldn't read; an
/// unbounded scan skips the entry.
fn walk_failure(stats: &ScanStats, path: &Path, error: &std::io::Error) -> Option<String> {
    stats
        .budget
        .strict()
        .then(|| format!("Failed to read directory: {}: {}", path.display(), error))
}

/// List `dirs[listed]`: classify and sort its entries, read its
/// `.meta/pipeline.json` and append its files and sub-dirs. `false` when the
/// deadline cut it, which leaves it unlisted with nothing appended.
fn list_next_dir(listing: &mut DirListing, stats: &ScanStats) -> bool {
    let at = listing.listed as usize;
    let dir = listing.dirs[at].path.clone();

    // RF-perf-11 (AC-1): the walk phase is `read_dir` + entry classification +
    // sibling sort for this dir.
    let walk_t = stats.timer();

    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        Err(e) => {
            warn!(
                target: "pipeline_scanner",
                "read_dir failed for {}: {}",
                dir.display(),
                e
            );
            // RF-perf-11 (code-review): a hung or slow FS is walk cost too.
            stats.add_walk(walk_t);
            listing.dirs[at].list_error = Some(format!("Failed to read directory: {}", e));
            return true;
        }
    };

    let mut meta_dir_path: Option<PathBuf> = None;
    let mut sub_dirs: Vec<(String, PathBuf)> = Vec::new();
    // Files carry the walk's `lstat` stamp: it keys the scan cache, so an
    // unchanged file costs no further I/O.
    let mut story_entries: Vec<(String, ListedFile)> = Vec::new();
    // Candidate main doc files (README.md, index.md, etc.), rejected by
    // is_pipeline_document(), in `read_dir` order.
    let mut main_doc_candidates: Vec<(String, ListedFile)> = Vec::new();
    // Non-pipeline supporting docs (e.g. `.excalidraw`): plain rows, never read.
    let mut supporting_doc_entries: Vec<(String, ListedFile)> = Vec::new();

    for entry in entries {
        if stats.cut_here(listing, &[]) {
            stats.add_walk(walk_t);
            return false;
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                if let Some(failure) = walk_failure(stats, &dir, &error) {
                    listing.dirs[at].walk_failure = Some(failure);
                    break;
                }
                continue;
            }
        };
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') && name != ".meta" {
            continue;
        }

        if !stats.caller.visible(&entry.path()) {
            continue;
        }
        if stats
            .view
            .as_ref()
            .is_some_and(|view| view.read_path(&entry.path()).is_err())
        {
            continue;
        }

        // Hard-reject symlinks (files AND dirs) per AC-12.
        let symlink_meta = match fs::symlink_metadata(entry.path()) {
            Ok(m) => m,
            Err(e) => {
                warn!(
                    target: "pipeline_scanner",
                    "symlink_metadata failed for {}: {}",
                    entry.path().display(),
                    e
                );
                if let Some(failure) = walk_failure(stats, &entry.path(), &e) {
                    listing.dirs[at].walk_failure = Some(failure);
                    break;
                }
                continue;
            }
        };
        if symlink_meta.file_type().is_symlink() {
            continue;
        }

        if symlink_meta.file_type().is_dir() {
            if name == ".meta" {
                meta_dir_path = Some(entry.path());
                continue;
            }
            sub_dirs.push((name, entry.path()));
        } else if symlink_meta.file_type().is_file() {
            let listed = |kind: EntryKind| ListedFile {
                path: entry.path(),
                stamp: scan_cache::stamp_of(&symlink_meta),
                kind,
            };
            if is_pipeline_document(&name) {
                story_entries.push((name, listed(EntryKind::Story)));
            } else if has_pipeline_extension(&name) {
                // Rejected by is_pipeline_document(): a potential main doc
                // (README/index or a configured name with any pipeline extension).
                main_doc_candidates.push((name, listed(EntryKind::MainCandidate)));
            } else if is_supporting_doc(&name) {
                supporting_doc_entries.push((name, listed(EntryKind::Supporting)));
            }
        }
    }

    // Deterministic ordering (matches file-tree natural sort).
    story_entries.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    sub_dirs.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    // RF-perf-11: the walk phase ends here; the main doc and story reads are
    // `resolve`'s.
    stats.add_walk(walk_t);

    // Locate pipeline.json inside .meta if present, and read it once.
    let pipeline_json = meta_dir_path
        .map(|meta| meta.join("pipeline.json"))
        .filter(|candidate| {
            candidate.is_file()
                && stats
                    .view
                    .as_ref()
                    .is_none_or(|view| view.read_path(candidate).is_ok())
        })
        .map(|path| {
            fs::read_to_string(&path)
                .map_err(|e| format!("Failed to read pipeline.json: {}", e.kind()))
        });

    // The main doc, by name only: for each name in precedence order, the
    // candidates first (README/index), then the stories (a configured name
    // like "Epic.md" that passes is_pipeline_document()).
    let main = listing.main_names.iter().find_map(|target| {
        let named = |entries: &[(String, ListedFile)]| {
            entries
                .iter()
                .position(|(name, _)| name.to_ascii_lowercase() == *target)
        };
        named(&main_doc_candidates)
            .or_else(|| named(&story_entries).map(|at| main_doc_candidates.len() + at))
    });

    supporting_doc_entries.sort_by(|a, b| natural_cmp(&a.0, &b.0));

    let first_file = listing.files.len();
    let files = main_doc_candidates
        .into_iter()
        .chain(story_entries)
        .chain(supporting_doc_entries)
        .map(|(_, file)| file);
    listing.files.extend(files);
    let first_dir = listing.dirs.len();
    let parent_rel = listing.dirs[at].rel.clone();
    for (name, path) in sub_dirs {
        let rel = if parent_rel.is_empty() {
            name
        } else {
            format!("{}/{}", parent_rel, name)
        };
        listing.dirs.push(ListedDir::new(path, rel));
    }

    let files = index(first_file)..index(listing.files.len());
    let subdirs = index(first_dir)..index(listing.dirs.len());
    let listed = &mut listing.dirs[at];
    listed.files = files;
    listed.main = main.map(|main| index(first_file + main));
    listed.subdirs = subdirs;
    listed.pipeline_json = pipeline_json;
    true
}

/// What `resolve` found for one listed file, index-aligned with
/// `DirListing::files`.
pub(super) enum Resolved<'c> {
    /// A fresh frontmatter-cache entry: no read.
    Fresh(&'c CacheEntry),
    /// A story's parse, from the scan cache or a read.
    Parse(Arc<EntryParse>),
    /// The dir's main doc.
    Main(Arc<MainParse>),
    /// A strict scan couldn't read it; the scan fails.
    Unread,
    /// Not resolved: not a story or main doc, or past a cut or a failure.
    /// `build` shows a story or main doc not resolved yet as pending.
    Skipped,
}

/// Resolve every listed dir's main doc and stories in the listing's order
/// (breadth first), until done or the scan's budget cuts it (`cut_here`, which
/// also sends a streaming scan's partials). The files resolved are then a
/// prefix of `listing.files`, so a tree built part way shows the shallowest
/// files first.
pub(super) fn resolve<'c>(
    listing: &DirListing,
    headings: &[String],
    cache: Option<&'c FrontmatterCache>,
    stats: &ScanStats,
) -> Vec<Resolved<'c>> {
    let mut slots: Vec<Resolved<'c>> = std::iter::repeat_with(|| Resolved::Skipped)
        .take(listing.files.len())
        .collect();
    for dir in &listing.dirs[..listing.listed as usize] {
        if !resolve_dir(listing, dir, headings, cache, stats, &mut slots) {
            break;
        }
    }
    slots
}

/// Resolve one dir's main doc and stories. `false` when the budget cut the
/// scan here.
fn resolve_dir<'c>(
    listing: &DirListing,
    dir: &ListedDir,
    headings: &[String],
    cache: Option<&'c FrontmatterCache>,
    stats: &ScanStats,
    slots: &mut [Resolved<'c>],
) -> bool {
    // The walk's failures, raised in the listing's order: the first one wins.
    if let Some(failure) = &dir.walk_failure {
        let mut read_failure = stats.read_failure.borrow_mut();
        read_failure.get_or_insert_with(|| failure.clone());
    }
    if stats.cut_here(listing, slots) {
        return false;
    }
    if let Some(main) = dir.main {
        let file: &ListedFile = &listing.files[main as usize];
        let parse: Arc<MainParse> = stats.main_parse(&file.path, file.stamp, headings);
        slots[main as usize] = Resolved::Main(parse);
    }

    // R-14: a fresh frontmatter-cache entry is served with zero file I/O; any
    // other story is parsed, from the scan cache when the walk's stamp still
    // matches. `build` routes both through `route_file_entry`.
    for at in dir.files.clone() {
        let file: &ListedFile = &listing.files[at as usize];
        if file.kind != EntryKind::Story || dir.main == Some(at) {
            continue;
        }
        if stats.cut_here(listing, slots) {
            return false;
        }
        let path = file.path.as_path();
        let cached: Option<&'c CacheEntry> =
            cache.and_then(|c: &'c FrontmatterCache| c.entries.get(path));
        if let Some(entry) = cached {
            // SW-FX-9 disk-truth gate: trust the cached fields only when the
            // backing file is no newer than the cached mtime. A stale entry
            // falls through to the parse below so the scan reflects disk.
            if crate::install::frontmatter_cache::entry_is_fresh(entry) {
                stats.bump_hit();
                slots[at as usize] = Resolved::Fresh(entry);
                continue;
            }
            stats.bump_stale();
        }
        // RF-perf-11 (AC-1): a read here is the read+parse phase.
        let parse: Option<Arc<EntryParse>> = stats.entry_parse(path, file.stamp);
        if parse.is_none() && stats.budget.strict() {
            let mut read_failure = stats.read_failure.borrow_mut();
            read_failure
                .get_or_insert_with(|| format!("Failed to read content file: {}", path.display()));
            slots[at as usize] = Resolved::Unread;
            // The rest of this dir's stories stay unread; its sub-dirs don't.
            return true;
        }
        // An unbounded scan still lists an unreadable file, as a
        // doc with default fields.
        let parse: Arc<EntryParse> = parse.unwrap_or_else(|| {
            Arc::new(EntryParse {
                fields: Default::default(),
                parse_error: None,
                open_tags: Default::default(),
                mtime: crate::install::frontmatter_cache::mtime_of(path),
            })
        });
        let fields = &parse.fields;
        let is_story = fields.is_pipeline_story();
        // SF-3 AC-14 / SW-FX-9 / SW-FX-12: a miss is a pipeline story the
        // cache has no entry for; a stale entry was counted above.
        if cache.is_some() && cached.is_none() && is_story {
            stats.bump_miss(path);
        }
        // SW-LN-B50: an indexable story the index has no entry for, or one
        // whose story_id differs from disk: the scan command re-indexes it.
        if cache.is_some()
            && is_story
            && fields.source_repo.is_some()
            && cached.is_none_or(|e: &CacheEntry| e.story_id() != fields.story_id.as_deref())
        {
            stats.note_index_gap(path);
        }
        slots[at as usize] = Resolved::Parse(parse);
    }
    true
}
