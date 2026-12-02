// SPDX-License-Identifier: MIT
//! The scan's last pass: the tree, from the listing and what `resolve` found
//! for each entry. Pure: no I/O, no cache and no failure bookkeeping, so it
//! builds the same tree from the same inputs.

use std::path::Path;

use super::scan_cache::MainParse;
use super::walk::{DirListing, EntryKind, Resolved};
use super::{
    compute_metadata_validity, parse_pipeline_json, route_file_entry, sanitize_optional_string,
    DerivedPipelineTree, DocRef, MainDoc, MetadataValidityConfig, ScanStats, StoryRef,
};

/// The tree rooted at `listing.dirs[0]`.
pub(super) fn build(
    listing: &DirListing,
    slots: &[Resolved<'_>],
    meta_cfg: &MetadataValidityConfig,
    stats: &ScanStats,
) -> DerivedPipelineTree {
    build_dir(listing, slots, 0, meta_cfg, stats)
}

fn build_dir(
    listing: &DirListing,
    slots: &[Resolved<'_>],
    at: u32,
    meta_cfg: &MetadataValidityConfig,
    stats: &ScanStats,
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
        match (entry.kind, &slots[at as usize]) {
            (EntryKind::Story, Resolved::Fresh(cached)) => {
                // RF-perf-11 (AC-1): the build phase is `route_file_entry`
                // alone, timed the same on both arms.
                let build_t = stats.timer();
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
                stats.add_build(build_t);
            }
            (EntryKind::Story, Resolved::Parse(parse)) => {
                let build_t = stats.timer();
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
                stats.add_build(build_t);
            }
            (EntryKind::Supporting, _) => docs.push(DocRef {
                file_name: name(),
                file_path: entry.path.display().to_string(),
                metadata_valid: true,
                metadata_invalid_reason: None,
                // Supporting docs (images, canvases) carry no frontmatter → never a subject.
                subject_id: None,
                source_team: None,
                overrides_team: None,
                pending: false,
            }),
            // The main doc, the other candidates, and stories never resolved.
            _ => {}
        }
    }

    let main_doc = dir.main.and_then(|at| match &slots[at as usize] {
        Resolved::Main(parse) => Some(main_doc_from(
            &listing.files[at as usize].path,
            parse,
            meta_cfg,
        )),
        _ => None,
    });

    let sub_epics: Vec<DerivedPipelineTree> = dir
        .subdirs
        .clone()
        .map(|child| build_dir(listing, slots, child, meta_cfg, stats))
        .collect();

    // Only run ordering validation when the JSON has a `version` field: a
    // config-only `pipeline.json` (e.g. `{}`) gives no order_error badge. Read
    // errors and unparseable JSON still surface as order_error.
    let (order, order_error) = match &dir.pipeline_json {
        None => (None, None),
        Some(Err(read_err)) => (None, Some(read_err.clone())),
        Some(Ok(content)) => match serde_json::from_str::<serde_json::Value>(content) {
            Err(e) => (None, Some(format!("Invalid JSON: {}", e))),
            Ok(ref val) if val.get("version").is_none() => (None, None),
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
        pending: false,
        progress: None,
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
