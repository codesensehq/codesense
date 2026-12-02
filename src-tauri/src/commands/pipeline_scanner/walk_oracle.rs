// SPDX-License-Identifier: MIT
//! The scan's walk as it was before the walk and the build were split: a
//! test-only copy that the split's output is compared with. Copied verbatim,
//! with each function renamed `oracle_*`.
#![cfg(test)]

use super::*;

/// Build `MainDoc` from a file path: frontmatter fields and metadata validity,
/// plus the summary section (capped), from one read. The read comes from the
/// scan cache when the file's stamp and the summary headings still match.
///
/// SW-EW-32: `headings` is the configured ordered list the summary keys off
/// (first match wins); defaults to `["Purpose", "Story"]` at the command
/// boundary so the epic banner resolves `## Purpose` as before.
fn oracle_build_main_doc(
    path: &Path,
    stamp: Option<FileStamp>,
    headings: &[String],
    meta_cfg: &MetadataValidityConfig,
    stats: &ScanStats,
) -> MainDoc {
    let parse = stats.main_parse(path, stamp, headings);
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

/// Detect the main doc. Searches `main_doc_candidates` (files rejected by
/// `is_pipeline_document()`, e.g. README/index) and optionally
/// `story_entries` (for configured names like "Epic.md" that pass
/// `is_pipeline_document()`). Case-insensitive, first match wins.
/// Returns `(Option<MainDoc>, Option<usize>)` — the second value is the
/// index into `story_entries` to remove if the main doc was found there.
fn oracle_detect_main_doc(
    main_doc_candidates: &[(String, PathBuf, fs::Metadata)],
    story_entries: &[(String, PathBuf, fs::Metadata)],
    configured_name: Option<&str>,
    headings: &[String],
    meta_cfg: &MetadataValidityConfig,
    stats: &ScanStats,
) -> (Option<MainDoc>, Option<usize>) {
    let build = |path: &Path, metadata: &fs::Metadata| {
        oracle_build_main_doc(
            path,
            scan_cache::stamp_of(metadata),
            headings,
            meta_cfg,
            stats,
        )
    };
    for target in &main_doc_priority_names(configured_name) {
        // Check main_doc_candidates first (README/index).
        for (name, path, metadata) in main_doc_candidates {
            if name.to_ascii_lowercase() == *target {
                return (Some(build(path, metadata)), None);
            }
        }
        // Then check story_entries (for configured names like "Epic.md"
        // that pass is_pipeline_document()).
        for (idx, (name, path, metadata)) in story_entries.iter().enumerate() {
            if name.to_ascii_lowercase() == *target {
                return (Some(build(path, metadata)), Some(idx));
            }
        }
    }

    (None, None)
}

// Navigation rejects partial enumeration. Legacy scanner helpers retain
// their existing best-effort behavior while callers migrate independently.
fn oracle_record_read_failure(stats: &ScanStats, path: &Path, error: &std::io::Error) -> bool {
    if !stats.budget.strict() {
        return false;
    }
    stats
        .read_failure
        .borrow_mut()
        .get_or_insert_with(|| format!("Failed to read directory: {}: {}", path.display(), error));
    true
}

/// Recursively scan one directory. `dir_absolute` must be a real dir;
/// `dir_path_rel_pipeline_root` is the path relative to `pipelineRoot`
/// (empty string for scope at pipelineRoot itself).
///
/// R-14: `cache` is `Some(&snapshot)` when the scanner has access to the
/// frontmatter cache (warm production path). `None` triggers inline-parse
/// for every story file — used by tests that don't construct a cache.
#[allow(clippy::too_many_arguments)]
pub(super) fn oracle_walk_dir(
    dir_absolute: &Path,
    dir_path_rel: String,
    main_doc: &str,
    summary_headings: &[String],
    cache: Option<&crate::install::frontmatter_cache::FrontmatterCache>,
    stats: &ScanStats,
    meta_cfg: &MetadataValidityConfig,
) -> DerivedPipelineTree {
    let dir_name = dir_absolute
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();

    let mut stories: Vec<StoryRef> = Vec::new();
    let mut docs: Vec<DocRef> = Vec::new();
    let mut sub_epics: Vec<DerivedPipelineTree> = Vec::new();
    let mut pipeline_json_path: Option<PathBuf> = None;

    // RF-perf-11 (AC-1): time the walk phase — `read_dir` + entry classification +
    // sibling sort for THIS directory (the recursive sub-dir walks accumulate their
    // own walk time into the same shared `stats`, so no double-count).
    let walk_t = stats.timer();

    let entries = match fs::read_dir(dir_absolute) {
        Ok(e) => e,
        Err(e) => {
            warn!(
                target: "pipeline_scanner",
                "read_dir failed for {}: {}",
                dir_absolute.display(),
                e
            );
            // RF-perf-11 (code-review): attribute the failed-`read_dir` latency to
            // the walk phase before bailing — a hung/slow FS is exactly the walk
            // cost the ranking wants to see, so the early return must not drop it.
            stats.add_walk(walk_t);
            return DerivedPipelineTree {
                dir_path: dir_path_rel,
                dir_name,
                absolute_dir_path: dir_absolute.display().to_string(),
                stories,
                docs,
                sub_epics,
                order: None,
                order_error: Some(format!("Failed to read directory: {}", e)),
                main_doc: None,
                pending: false,
                progress: None,
            };
        }
    };

    let mut meta_dir_path: Option<PathBuf> = None;
    let mut sub_dirs: Vec<(String, PathBuf)> = Vec::new();
    // Files carry the walk's `lstat`: its stamp keys the scan cache, so an
    // unchanged file costs no further I/O.
    let mut story_entries: Vec<(String, PathBuf, fs::Metadata)> = Vec::new();
    // Candidate main doc files (README.md, index.md, etc.) — collected
    // separately from story_entries because is_pipeline_document() rejects them.
    let mut main_doc_candidates: Vec<(String, PathBuf, fs::Metadata)> = Vec::new();
    // Non-pipeline supporting docs (e.g. `.excalidraw`) — go straight to
    // `docs[]` as plain file rows, no frontmatter read.
    let mut supporting_doc_entries: Vec<(String, PathBuf)> = Vec::new();

    for entry in entries {
        if stats.expired() {
            break;
        }
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) => {
                if oracle_record_read_failure(stats, dir_absolute, &error) {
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
                if oracle_record_read_failure(stats, &entry.path(), &e) {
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
            if is_pipeline_document(&name) {
                story_entries.push((name, entry.path(), symlink_meta));
            } else if has_pipeline_extension(&name) {
                // Rejected by is_pipeline_document() — potential main doc
                // (README/index or a configured name with any pipeline extension).
                main_doc_candidates.push((name, entry.path(), symlink_meta));
            } else if is_supporting_doc(&name) {
                // Non-pipeline supporting doc (e.g. `.excalidraw`) → docs[].
                supporting_doc_entries.push((name, entry.path()));
            }
        }
    }

    // Deterministic ordering (matches file-tree natural sort).
    story_entries.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    sub_dirs.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    // RF-perf-11: walk phase ends here (enumeration + classification + sort). The
    // per-story read/build below and the sub-dir recursion are their own phases.
    stats.add_walk(walk_t);

    // Locate pipeline.json inside .meta if present
    if let Some(meta) = meta_dir_path {
        let candidate = meta.join("pipeline.json");
        if candidate.is_file()
            && stats
                .view
                .as_ref()
                .is_none_or(|view| view.read_path(&candidate).is_ok())
        {
            pipeline_json_path = Some(candidate);
        }
    }

    // Read pipeline.json content once for ordering validation.
    // Config-only files (no `version` field) produce no order_error (P.3 AC-5).
    let mut pipeline_read_error: Option<String> = None;
    let pipeline_json_content: Option<String> =
        pipeline_json_path
            .as_ref()
            .and_then(|p| match fs::read_to_string(p) {
                Ok(content) => Some(content),
                Err(e) => {
                    pipeline_read_error =
                        Some(format!("Failed to read pipeline.json: {}", e.kind()));
                    None
                }
            });

    // ----- P.3: Detect main doc ------------------------------------------
    // Uses the global `main_doc` param instead of per-epic pipeline.json.
    // Must happen BEFORE story_entries are consumed into stories[], so
    // configured names like "Epic.md" can be removed from story_entries.
    let configured_main_doc = if main_doc.is_empty() {
        None
    } else {
        Some(main_doc)
    };
    let (main_doc_result, remove_story_idx) = oracle_detect_main_doc(
        &main_doc_candidates,
        &story_entries,
        configured_main_doc,
        summary_headings,
        meta_cfg,
        stats,
    );
    if let Some(idx) = remove_story_idx {
        story_entries.remove(idx);
    }

    // R-14: cache-hit path reads `entry.fields` directly (zero file I/O).
    // Cache miss falls back to inline `extract_story_meta` — same code
    // path as pre-R-14 minus the title/story_text fields.
    //
    // PTS-2 follow-up: both arms converge on `route_file_entry`, which
    // splits the entry into either `stories` (pipeline-type frontmatter)
    // or `docs` (no/non-pipeline type) via the `is_pipeline_story`
    // predicate. Single classification path, single rouster — no risk
    // of cache-hit and cache-miss disagreeing.
    for (name, path, metadata) in &story_entries {
        if stats.expired() {
            break;
        }
        let cached = cache.and_then(|c| c.entries.get(path));
        if let Some(entry) = cached {
            // SW-FX-9 disk-truth gate: trust the cached fields only when the
            // backing file is no newer than the cached mtime. A stale entry
            // (a watcher-suppressed materialize, or a status write the watcher
            // hasn't refreshed yet) must NOT shadow disk — fall through to the
            // inline parse below so the scan reflects exactly what's on disk.
            if crate::install::frontmatter_cache::entry_is_fresh(entry) {
                // Recovered fields and their diagnostic travel together in the cache.
                // SW-DX-2 (AC-13): open tags come off the cached entry (zero I/O
                // — populated once at cache-build via `open_tag_values`).
                // RF-perf-11 (AC-1): the warm arm is walk + BUILD only (zero read).
                stats.bump_hit();
                let build_t = stats.timer();
                route_file_entry(
                    name.clone(),
                    path,
                    &entry.fields,
                    &mut stories,
                    &mut docs,
                    meta_cfg,
                    entry.metadata_parse_error.as_deref(),
                    entry.open_tags.clone(),
                    // Warm arm: the cached mtime is authoritative (disk-truth
                    // gate above already proved the file is no newer).
                    Some(entry.mtime),
                );
                stats.add_build(build_t);
                continue;
            }
            stats.bump_stale();
            // stale → fall through to the disk parse (same path as a miss).
        }
        // Cache miss (or no cache available, e.g. tests), or a stale entry
        // that fell through the gate above. Parse from disk, or from the scan
        // cache when the walk's stamp still matches.
        //
        // SW-FX-39: `extract_story_meta` returns `None` for exactly one case —
        // the F.30 gate: `.html`/`.htm` with no `cs:*` meta tags. Such a file is
        // not a pipeline STORY, but it IS a supporting doc — route it to `docs[]`
        // like a frontmatter-less `.md` (via `route_file_entry`'s
        // `is_pipeline_story()` split, which guarantees empty fields can never
        // land in `stories[]`). Previously this `continue`d and dropped the file
        // from the tree entirely, so a plain HTML doc was invisible in the nav
        // even though ⌘P found it. F.30's ghost-STORY concern is preserved by
        // `is_pipeline_story()`; the drop was over-reach. Seam 2 (the story
        // frontmatter cache) still keeps its F.30 `None`-return — docs aren't
        // cached, so `docs[]` visibility is a scanner-only concern.
        // RF-perf-11 (AC-1): a read here is the read+parse phase — the only arm
        // that touches disk beyond the walk's `read_dir`. Its cost is what
        // `cold − warm` isolates in the benchmark.
        let parse = stats.entry_parse(path, scan_cache::stamp_of(metadata));
        if parse.is_none() && stats.budget.strict() {
            stats
                .read_failure
                .borrow_mut()
                .get_or_insert_with(|| format!("Failed to read content file: {}", path.display()));
            break;
        }
        // A legacy scan with no deadline still lists an unreadable file, as a
        // doc with default fields.
        let parse = parse.unwrap_or_else(|| {
            Arc::new(EntryParse {
                fields: Default::default(),
                parse_error: None,
                open_tags: Default::default(),
                mtime: crate::install::frontmatter_cache::mtime_of(path),
            })
        });
        let fields = &parse.fields;
        // Computed once — the miss-diagnostic guard and the index-gap check
        // both key off it.
        let is_story = fields.is_pipeline_story();
        // SF-3 AC-14: only count files that pass `extract_story_meta` as
        // misses. SW-FX-9: count a *miss* only for a genuine cache-index gap
        // (cache present, no entry) — a stale entry was already recorded via
        // `bump_stale` and must not double-count here, so the named-paths
        // list stays scoped to "files that look like pipeline docs but aren't
        // in the cache index," not disk-truth re-parses.
        // SW-FX-12: also gate on `is_pipeline_story`. A file routing to `docs[]`
        // is expected non-cached content — it can never be in the
        // `source_repo`-keyed index, so it's not an actionable cache-index gap
        // and must not inflate the `cache miss(es) inline-parsed` WARN emitted
        // below. A genuine pipeline story absent from the index still counts.
        // Note: transient races (e.g. a file just written and not yet
        // indexed by the frontmatter cache) can still appear in the list —
        // they are legitimate-but-non-actionable misses.
        if cache.is_some() && cached.is_none() && is_story {
            stats.bump_miss(path);
        }
        // SW-LN-B50: an indexable story (story + `source_repo`) the index has no entry
        // for, or a stale one whose story_id differs from disk (a mid-write read that
        // caught `source_repo` but not `story_id` yet) — the scan command re-indexes it.
        if cache.is_some()
            && is_story
            && fields.source_repo.is_some()
            && cached.is_none_or(|e| e.story_id() != fields.story_id.as_deref())
        {
            stats.note_index_gap(path);
        }
        // RF-perf-11: build phase — same `route_file_entry` → `build_story_ref`
        // clone the warm arm times, so cold/warm build cost is directly comparable.
        let build_t = stats.timer();
        route_file_entry(
            name.clone(),
            path,
            fields,
            &mut stories,
            &mut docs,
            meta_cfg,
            parse.parse_error.as_deref(),
            parse.open_tags.clone(),
            parse.mtime,
        );
        stats.add_build(build_t);
    }

    // Supporting docs (e.g. `.excalidraw`) join `docs[]` directly — no
    // frontmatter, so no story/doc routing decision. They carry no metadata,
    // so `metadata_valid` is always true (absent = valid). Sorted to match the
    // file-tree natural order.
    supporting_doc_entries.sort_by(|a, b| natural_cmp(&a.0, &b.0));
    for (name, path) in supporting_doc_entries {
        if stats.expired() {
            break;
        }
        docs.push(DocRef {
            file_name: name,
            file_path: path.display().to_string(),
            metadata_valid: true,
            metadata_invalid_reason: None,
            // Supporting docs (images, canvases) carry no frontmatter → never a subject.
            subject_id: None,
            source_team: None,
            overrides_team: None,
            pending: false,
        });
    }

    for (name, path) in sub_dirs {
        if stats.expired() {
            break;
        }
        let child_rel = if dir_path_rel.is_empty() {
            name.clone()
        } else {
            format!("{}/{}", dir_path_rel, name)
        };
        sub_epics.push(oracle_walk_dir(
            &path,
            child_rel,
            main_doc,
            summary_headings,
            cache,
            stats,
            meta_cfg,
        ));
    }

    // Only run ordering validation when the JSON has a `version` field —
    // a config-only file (e.g. `{}` or any JSON without `version`) should
    // not produce an order_error badge. Read errors and unparseable JSON
    // still surface as order_error.
    let (order, order_error) = if let Some(read_err) = pipeline_read_error {
        (None, Some(read_err))
    } else {
        match &pipeline_json_content {
            None => (None, None),
            Some(content) => match serde_json::from_str::<Value>(content) {
                Err(e) => (None, Some(format!("Invalid JSON: {}", e))),
                Ok(ref val) if val.get("version").is_none() => {
                    // Config-only file (no version field) — not an ordering spec.
                    (None, None)
                }
                Ok(_) => match parse_pipeline_json(content, &stories, &sub_epics) {
                    Ok(spec) => (Some(spec), None),
                    Err(msg) => (None, Some(msg)),
                },
            },
        }
    };

    DerivedPipelineTree {
        dir_path: dir_path_rel,
        dir_name,
        absolute_dir_path: dir_absolute.display().to_string(),
        stories,
        docs,
        sub_epics,
        order,
        order_error,
        main_doc: main_doc_result,
        pending: false,
        progress: None,
    }
}
