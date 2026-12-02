// SPDX-License-Identifier: MIT
//! The scan's last pass: the tree, from the listing and what `resolve` found
//! for each entry. Pure: no I/O, no cache and no failure bookkeeping, so it
//! builds the same tree from the same inputs.
//!
//! What the scan hasn't reached yet is pending: a dir not listed is an empty
//! pending node, and a story or main doc not resolved (`slots` may be shorter
//! than `listing.files`) is a pending row with only its name and path.

use std::path::Path;
use std::time::Instant;

use super::scan_cache::MainParse;
use super::walk::{DirListing, EntryKind, Resolved};
use super::{
    compute_metadata_validity, parse_pipeline_json, route_file_entry, sanitize_optional_string,
    DerivedPipelineTree, DocRef, MainDoc, MetadataValidityConfig, ScanProgress, ScanStats,
    StoryRef,
};

/// The tree rooted at `listing.dirs[0]`; `slots` holds what `resolve` found
/// for each file, in `listing.files` order. `timed` is the scan whose build
/// phase this is; a partial tree isn't timed.
pub(super) fn build(
    listing: &DirListing,
    slots: &[Resolved<'_>],
    meta_cfg: &MetadataValidityConfig,
    timed: Option<&ScanStats>,
) -> DerivedPipelineTree {
    build_dir(listing, slots, 0, meta_cfg, timed)
}

/// How far a scan with `listing` and `slots` got: the files listed, the
/// stories and main docs not read yet, and the dirs not listed yet.
pub(super) fn progress(
    listing: &DirListing,
    slots: &[Resolved<'_>],
    stopped: bool,
) -> ScanProgress {
    let files_pending = listing.dirs[..listing.listed as usize]
        .iter()
        .flat_map(|dir| {
            dir.files.clone().filter(move |&at| {
                dir.main == Some(at) || listing.files[at as usize].kind == EntryKind::Story
            })
        })
        .filter(|&at| matches!(slots.get(at as usize), None | Some(Resolved::Skipped)))
        .count();
    ScanProgress {
        files_seen: listing.files.len(),
        files_pending,
        dirs_pending: listing.dirs.len() - listing.listed as usize,
        stopped,
    }
}

/// The pending files `tree` shows: its pending docs and main docs, at every
/// depth.
pub(super) fn pending_rows(tree: &DerivedPipelineTree) -> usize {
    let mut pending = usize::from(matches!(&tree.main_doc, Some(main) if main.pending));
    for doc in &tree.docs {
        pending += usize::from(doc.pending);
    }
    for dir in &tree.sub_epics {
        pending += pending_rows(dir);
    }
    pending
}

/// The inherited rows `tree` shows, at every depth.
pub(super) fn inherited_rows(tree: &DerivedPipelineTree) -> usize {
    let mut rows = 0;
    for doc in &tree.docs {
        rows += usize::from(matches!(doc.source_team, Some(_)));
    }
    for dir in &tree.sub_epics {
        rows += inherited_rows(dir);
    }
    rows
}

/// The build phase's timer: none when the build isn't timed.
fn timer(timed: Option<&ScanStats>) -> Option<Instant> {
    timed?.timer()
}

fn add_build(timed: Option<&ScanStats>, build_t: Option<Instant>) {
    if let Some(stats) = timed {
        stats.add_build(build_t);
    }
}

fn build_dir(
    listing: &DirListing,
    slots: &[Resolved<'_>],
    at: u32,
    meta_cfg: &MetadataValidityConfig,
    timed: Option<&ScanStats>,
) -> DerivedPipelineTree {
    let dir = &listing.dirs[at as usize];
    let dir_name = dir
        .path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let mut stories: Vec<StoryRef> = Vec::new();
    let mut docs: Vec<DocRef> = Vec::new();

    if let Some(error) = &dir.list_error {
        return DerivedPipelineTree {
            dir_path: dir.rel.clone(),
            dir_name,
            absolute_dir_path: dir.path.display().to_string(),
            stories,
            docs,
            sub_epics: Vec::new(),
            order: None,
            order_error: Some(error.clone()),
            main_doc: None,
            pending: false,
            progress: None,
        };
    }

    // PTS-2: both cache arms converge on `route_file_entry`, which splits an
    // entry into `stories` (pipeline-type frontmatter) or `docs`. Supporting
    // docs (e.g. `.excalidraw`) follow the stories as plain rows: no
    // frontmatter, so `metadata_valid` is always true.
    for at in dir.files.clone() {
        let entry = &listing.files[at as usize];
        let name = || {
            entry
                .path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default()
        };
        if dir.main == Some(at) {
            continue;
        }
        match (entry.kind, slots.get(at as usize)) {
            (EntryKind::Story, Some(Resolved::Fresh(cached))) => {
                // RF-perf-11 (AC-1): the build phase is `route_file_entry`
                // alone, timed the same on both arms.
                let build_t = timer(timed);
                route_file_entry(
                    name(),
                    &entry.path,
                    &cached.fields,
                    &mut stories,
                    &mut docs,
                    meta_cfg,
                    cached.metadata_parse_error.as_deref(),
                    cached.open_tags.clone(),
                    // The disk-truth gate proved the cached mtime current.
                    Some(cached.mtime),
                );
                add_build(timed, build_t);
            }
            (EntryKind::Story, Some(Resolved::Parse(parse))) => {
                let build_t = timer(timed);
                route_file_entry(
                    name(),
                    &entry.path,
                    &parse.fields,
                    &mut stories,
                    &mut docs,
                    meta_cfg,
                    parse.parse_error.as_deref(),
                    parse.open_tags.clone(),
                    parse.mtime,
                );
                add_build(timed, build_t);
            }
            // A plain row: a supporting doc, or a story-kind file not read
            // yet, which is routed to `stories` or `docs` once it is.
            (EntryKind::Supporting, _) | (EntryKind::Story, None | Some(Resolved::Skipped)) => {
                docs.push(DocRef {
                    file_name: name(),
                    file_path: entry.path.display().to_string(),
                    metadata_valid: true,
                    metadata_invalid_reason: None,
                    // Supporting docs (images, canvases) carry no frontmatter → never a subject.
                    subject_id: None,
                    source_team: None,
                    overrides_team: None,
                    pending: entry.kind == EntryKind::Story,
                })
            }
            // The other candidates, and a story a strict scan couldn't read.
            _ => {}
        }
    }

    let main_doc = dir.main.and_then(|at| {
        let path = &listing.files[at as usize].path;
        match slots.get(at as usize) {
            Some(Resolved::Main(parse)) => Some(main_doc_from(path, parse, meta_cfg)),
            None | Some(Resolved::Skipped) => Some(pending_main_doc(path)),
            _ => None,
        }
    });
    let files_pending =
        docs.iter().any(|doc| doc.pending) || main_doc.as_ref().is_some_and(|main| main.pending);

    let sub_epics: Vec<DerivedPipelineTree> = dir
        .subdirs
        .clone()
        .map(|child| build_dir(listing, slots, child, meta_cfg, timed))
        .collect();

    // Only run ordering validation when the JSON has a `version` field: a
    // config-only `pipeline.json` (e.g. `{}`) gives no order_error badge. Read
    // errors and unparseable JSON still surface as order_error.
    // A dir with files not read yet waits for them before it checks the
    // order: its stories aren't all known, so the order would name missing
    // ones. A read or parse error is already known, so it shows.
    let (order, order_error) = match &dir.pipeline_json {
        None => (None, None),
        Some(Err(read_err)) => (None, Some(read_err.clone())),
        Some(Ok(content)) => match serde_json::from_str::<serde_json::Value>(content) {
            Err(e) => (None, Some(format!("Invalid JSON: {}", e))),
            Ok(ref val) if val.get("version").is_none() => (None, None),
            Ok(_) if files_pending => (None, None),
            Ok(_) => match parse_pipeline_json(content, &stories, &sub_epics) {
                Ok(spec) => (Some(spec), None),
                Err(msg) => (None, Some(msg)),
            },
        },
    };

    DerivedPipelineTree {
        dir_path: dir.rel.clone(),
        dir_name,
        absolute_dir_path: dir.path.display().to_string(),
        stories,
        docs,
        sub_epics,
        order,
        order_error,
        main_doc,
        pending: at >= listing.listed,
        progress: None,
    }
}

/// The main doc at `path`, not read yet.
fn pending_main_doc(path: &Path) -> MainDoc {
    MainDoc {
        file_path: path.to_string_lossy().into_owned(),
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
    }
}

/// The main doc at `path` from its parse: frontmatter fields, metadata
/// validity and the summary section.
///
/// SW-EW-32: the summary keys off the configured headings `resolve` parsed it
/// with (first match wins).
fn main_doc_from(path: &Path, parse: &MainParse, meta_cfg: &MetadataValidityConfig) -> MainDoc {
    let fm = &parse.fields;
    let (metadata_valid, metadata_invalid_reason) =
        compute_metadata_validity(fm, meta_cfg, parse.parse_error.as_deref());
    MainDoc {
        file_path: path.display().to_string(),
        metadata_valid,
        metadata_invalid_reason,
        title_meta: parse.title_meta.clone(),
        story_id: sanitize_optional_string(fm.story_id.clone()),
        status: sanitize_optional_string(fm.status.clone()),
        sprint: sanitize_optional_string(fm.sprint.clone()),
        supporting_docs: fm.supporting_docs.clone(),
        purpose_text: parse.purpose_text.clone(),
        subject_id: sanitize_optional_string(fm.subject_id.clone()),
        pending: false,
    }
}
