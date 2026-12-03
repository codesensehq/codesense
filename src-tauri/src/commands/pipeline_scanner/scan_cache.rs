// SPDX-License-Identifier: MIT
//! The scan's own per-file parse cache, one per scanned content root.
//!
//! The frontmatter cache serves only `source_repo` stories, so without this a
//! scan re-reads and re-parses every other md/html file it walks: docs, orphan
//! stories, `.html`, directory READMEs and inherited files. This cache keeps
//! each of those parses, keyed by absolute path and stamped with the file's
//! (mtime, size), so an unchanged file costs the walk's `lstat` and nothing
//! else.
//!
//! - **One cache per content root** ([`scan_cache_for`]). A prune is
//!   whole-map ([`MtimeKeyedCache::retain_live`]), so scanning one root never
//!   evicts another's entries. Inherited files live in the scanning root's
//!   cache.
//! - **Nothing read is thrown away.** A parse goes in as it is produced, so a
//!   scan the deadline cuts short keeps it and the next scan reads only what
//!   is left.
//! - **Stat, read, re-stat.** A parse whose stamp moved during the read serves
//!   its scan but is not stored, and so does one whose mtime was within the
//!   racy-clean window of now when its read began ([`may_store`]): a
//!   same-length rewrite in the same tick would keep its stamp.
//! - **Read failures are never stored.** An unchanged stamp is trusted, as the
//!   frontmatter cache trusts it: a doc made unreadable without a write keeps
//!   showing its cached row until its mtime or size changes.
//! - Validity against the team's configuration is computed when the tree is
//!   built, never cached, so output is identical with and without the cache.
//! - The lock is held for one lookup or insert, never across the walk, so two
//!   scans of one root stay correct: at worst both parse the same file. Values
//!   are `Arc`s, so a lookup under the lock is a reference-count bump.
//! - Bounded by the root's file count: a complete walk prunes the paths it no
//!   longer sees.
//! - Kept across launches ([`persist`]). The app's scan loads a root's file on
//!   its first scan of that root and writes it back behind its scans, so a
//!   relaunch reads only the files that changed. [`scan_cache_for`] itself is
//!   memory only.
//!
//! [`may_store`]: crate::content_engine::mtime_cache::may_store

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::commands::pipeline_format::FrontmatterFields;
use crate::content_engine::mtime_cache::{
    lock_recover, shared, FileStamp, MtimeKeyedCache, SharedMtimeCache,
};

pub(super) mod persist;
#[cfg(test)]
pub(super) mod tests;

/// The parse of a md/html file the frontmatter cache didn't serve fresh: a doc,
/// a file with no frontmatter, an `.html` with or without `cs:*` tags, an
/// orphan or stale story, or an inherited file.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct EntryParse {
    pub(super) fields: FrontmatterFields,
    pub(super) parse_error: Option<String>,
    /// Open frontmatter tags, for a pipeline story only (a doc carries none).
    pub(super) open_tags: BTreeMap<String, Vec<String>>,
    /// Epoch nanoseconds, as `frontmatter_cache::mtime_of` gives them.
    pub(super) mtime: Option<u64>,
}

/// The parse of a directory's main doc. `purpose_text` depends on the summary
/// headings, so it is valid only for the headings `headings_key` names.
#[derive(Debug, Serialize, Deserialize)]
pub(super) struct MainParse {
    pub(super) headings_key: u64,
    pub(super) fields: FrontmatterFields,
    pub(super) parse_error: Option<String>,
    pub(super) title_meta: Option<String>,
    pub(super) purpose_text: Option<String>,
}

/// One cached parse.
#[derive(Debug, Clone)]
pub(super) enum ScanParse {
    Entry(Arc<EntryParse>),
    Main(Arc<MainParse>),
}

pub(super) type ScanParseCache = MtimeKeyedCache<ScanParse>;
pub(super) type SharedScanParseCache = SharedMtimeCache<ScanParse>;

/// Process-wide registry, one cache per scanned content root.
fn registry() -> &'static Mutex<HashMap<PathBuf, SharedScanParseCache>> {
    static REG: OnceLock<Mutex<HashMap<PathBuf, SharedScanParseCache>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The scan cache for `content_root`, created on first use.
pub(super) fn scan_cache_for(content_root: &Path) -> SharedScanParseCache {
    registry()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entry(content_root.to_path_buf())
        .or_insert_with(|| shared(ScanParseCache::new()))
        .clone()
}

/// A file's stamp from metadata the caller already has. `None` when the
/// platform gives no mtime; such a file is parsed on every scan.
pub(crate) fn stamp_of(metadata: &std::fs::Metadata) -> Option<FileStamp> {
    let modified = metadata.modified().ok()?;
    let mtime_ns = modified
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some(FileStamp::new(mtime_ns, metadata.len()))
}

/// The stamp of `path` after its read: the re-stat of stat, read, re-stat.
pub(crate) fn restamp(path: &Path) -> Option<FileStamp> {
    #[cfg(test)]
    seams::before_restat(path);
    std::fs::metadata(path).ok().as_ref().and_then(stamp_of)
}

/// The stamp's mtime in the unit `StoryRef.mtime` carries.
pub(super) fn stamp_mtime(stamp: FileStamp) -> u64 {
    stamp.mtime_ns as u64
}

/// Identifies a summary-headings list, so a main doc's cached parse is used
/// only under the headings it was parsed with. Blake3 over each heading's
/// length and bytes: stable across toolchains, so a persisted parse keeps its
/// key.
pub(super) fn headings_key(headings: &[String]) -> u64 {
    let mut hasher = blake3::Hasher::new();
    for heading in headings {
        hasher.update(&u64::to_le_bytes(heading.len() as u64));
        hasher.update(heading.as_bytes());
    }
    let hash = hasher.finalize();
    let mut key = [0u8; 8];
    key.copy_from_slice(&hash.as_bytes()[..8]);
    u64::from_le_bytes(key)
}

/// One scan's use of its root's cache. A scan that walks the whole root
/// records every path it looks up, so once complete it can prune the paths it
/// no longer sees; a scoped scan records nothing and never prunes.
pub(super) struct ScanSession {
    cache: SharedScanParseCache,
    /// `None` on a scan that can't prune.
    live: Option<RefCell<HashSet<PathBuf>>>,
}

impl ScanSession {
    pub(super) fn new(cache: SharedScanParseCache, can_prune: bool) -> Self {
        Self {
            cache,
            live: can_prune.then(|| RefCell::new(HashSet::new())),
        }
    }

    fn cached(&self, path: &Path, stamp: Option<FileStamp>) -> Option<ScanParse> {
        if let Some(live) = &self.live {
            live.borrow_mut().insert(path.to_path_buf());
        }
        let stamp = stamp?;
        lock_recover(&self.cache).get(path, stamp).cloned()
    }

    /// The cached parse of a md/html file, when `stamp` still matches.
    pub(super) fn cached_entry(
        &self,
        path: &Path,
        stamp: Option<FileStamp>,
    ) -> Option<Arc<EntryParse>> {
        match self.cached(path, stamp)? {
            ScanParse::Entry(parse) => Some(parse),
            ScanParse::Main(_) => None,
        }
    }

    /// The cached parse of a main doc, when `stamp` still matches and it was
    /// parsed under the same summary headings.
    pub(super) fn cached_main(
        &self,
        path: &Path,
        stamp: Option<FileStamp>,
        headings_key: u64,
    ) -> Option<Arc<MainParse>> {
        match self.cached(path, stamp)? {
            ScanParse::Main(parse) if parse.headings_key == headings_key => Some(parse),
            _ => None,
        }
    }

    /// Store a parse read after the walk stamped the file `before`, if the
    /// racy-clean guard trusted `before` as the read began (`storable`, from
    /// [`may_store`]) and the re-stat `after` the read still matches. A file
    /// that changed while it was read, or too recently, is parsed again next
    /// scan.
    ///
    /// [`may_store`]: crate::content_engine::mtime_cache::may_store
    pub(super) fn store_parse(
        &self,
        path: &Path,
        before: Option<FileStamp>,
        storable: bool,
        after: Option<FileStamp>,
        parse: ScanParse,
    ) {
        if let (Some(before), Some(after)) = (before, after) {
            if storable && before == after {
                lock_recover(&self.cache).insert(path.to_path_buf(), before, parse);
            }
        }
    }

    /// Drop every entry this scan didn't look up. Only after a complete,
    /// unscoped walk of the root, its inherited overlay included; a no-op on
    /// a scan made unable to prune.
    pub(super) fn prune_unseen(self) {
        let Some(live) = self.live.map(RefCell::into_inner) else {
            return;
        };
        let mut cache = lock_recover(&self.cache);
        cache.retain_live(|path| live.contains(path));
    }
}

/// The counts of the last scan on this thread that finished, for the tests and
/// the bench harness. Not in a default build.
#[cfg(any(test, feature = "bench-support"))]
pub(super) mod last_counts {
    use std::cell::Cell;
    use std::time::Duration;

    /// `(hits, inline, stale)` of a finished scan.
    pub(in crate::commands::pipeline_scanner) type Counts = (usize, usize, usize);

    /// The partials a finished scan sent, and how long after its start the
    /// first went.
    pub(in crate::commands::pipeline_scanner) type Partials = (usize, Option<Duration>);

    thread_local! {
        static LAST: Cell<Option<Counts>> = const { Cell::new(None) };
        static PARTIALS: Cell<Option<Partials>> = const { Cell::new(None) };
    }

    pub(in crate::commands::pipeline_scanner) fn record_partials(partials: Partials) {
        PARTIALS.with(|c| c.set(Some(partials)));
    }

    /// The partials of the last scan on this thread that finished, then
    /// cleared.
    pub(in crate::commands::pipeline_scanner) fn take_partials() -> Option<Partials> {
        PARTIALS.with(|c| c.take())
    }

    pub(in crate::commands::pipeline_scanner) fn record(counts: Counts) {
        LAST.with(|c| c.set(Some(counts)));
    }

    /// The counts of the last scan on this thread that finished, then cleared.
    pub(in crate::commands::pipeline_scanner) fn take() -> Option<Counts> {
        LAST.with(|c| c.take())
    }
}

/// Test-only seams: a deadline that fires after a number of reads or listed
/// dirs, a hook between a read and its re-stat, a partial-tree clock that
/// counts ticks or steps, and the counts of the last scan.
#[cfg(test)]
pub(crate) mod seams {
    use std::cell::{Cell, RefCell};
    use std::path::Path;
    use std::time::{Duration, Instant};

    pub(in crate::commands::pipeline_scanner) use super::last_counts::Counts;

    type Hook = Box<dyn FnMut(&Path)>;

    thread_local! {
        static READ_BUDGET: Cell<Option<usize>> = const { Cell::new(None) };
        /// The budget, and the dirs listed since it was set.
        static LIST_BUDGET: Cell<Option<(usize, usize)>> = const { Cell::new(None) };
        static BEFORE_RESTAT: RefCell<Option<Hook>> = const { RefCell::new(None) };
        /// Every how many ticks a partial is due, and the ticks since it was set.
        static PARTIAL_EVERY: Cell<Option<(usize, usize)>> = const { Cell::new(None) };
        static REINDEX_WINDOW: Cell<Option<Duration>> = const { Cell::new(None) };
        /// The partial clock's start, its step, and the readings taken.
        static PARTIAL_CLOCK: Cell<Option<(Instant, Duration, u32)>> = const { Cell::new(None) };
    }

    /// Step the clock partials run on by `step` at every reading, from now;
    /// `None` gives the real clock back.
    pub(in crate::commands::pipeline_scanner) fn set_partial_clock_step(step: Option<Duration>) {
        PARTIAL_CLOCK.with(|clock| clock.set(step.map(|step| (Instant::now(), step, 0))));
    }

    /// The partial clock's next reading, one step on, when it is stepped.
    pub(in crate::commands::pipeline_scanner) fn partial_clock() -> Option<Instant> {
        PARTIAL_CLOCK.with(|clock| {
            let (start, step, readings) = clock.get()?;
            clock.set(Some((start, step, readings + 1)));
            Some(start + step * (readings + 1))
        })
    }

    /// How far the stepped partial clock has gone, without stepping it.
    pub(in crate::commands::pipeline_scanner) fn partial_clock_elapsed() -> Option<Duration> {
        PARTIAL_CLOCK.with(|clock| {
            let (_, step, readings) = clock.get()?;
            Some(step * readings)
        })
    }

    /// Give a scan's index refresh `window` from when it starts, in place of
    /// its deadline; `None` gives the deadline back.
    pub(in crate::commands::pipeline_scanner) fn set_reindex_window(window: Option<Duration>) {
        REINDEX_WINDOW.with(|w| w.set(window));
    }

    pub(in crate::commands::pipeline_scanner) fn reindex_window() -> Option<Duration> {
        REINDEX_WINDOW.with(Cell::get)
    }

    /// Make a partial due at every `n`th tick of a streaming scan, in place
    /// of the clock; `None` gives the clock back.
    pub(in crate::commands::pipeline_scanner) fn set_partial_every(n: Option<usize>) {
        PARTIAL_EVERY.with(|every| every.set(n.map(|n| (n, 0))));
    }

    /// Whether this tick's partial is due, when the clock is replaced.
    pub(in crate::commands::pipeline_scanner) fn partial_due() -> Option<bool> {
        PARTIAL_EVERY.with(|every| {
            let (n, ticks) = every.get()?;
            every.set(Some((n, ticks + 1)));
            Some((ticks + 1) % n == 0)
        })
    }

    /// Make the scan's deadline fire once it has made `reads` reads.
    pub(in crate::commands::pipeline_scanner) fn set_read_budget(reads: Option<usize>) {
        READ_BUDGET.with(|b| b.set(reads));
    }

    pub(in crate::commands::pipeline_scanner) fn read_budget_spent(reads: usize) -> bool {
        READ_BUDGET.with(|b| b.get().is_some_and(|budget| reads >= budget))
    }

    /// Make the scan's deadline fire once the walk has listed `dirs` dirs.
    pub(in crate::commands::pipeline_scanner) fn set_list_budget(dirs: Option<usize>) {
        LIST_BUDGET.with(|b| b.set(dirs.map(|dirs| (dirs, 0))));
    }

    pub(in crate::commands::pipeline_scanner) fn note_listed() {
        LIST_BUDGET.with(|b| {
            if let Some((dirs, listed)) = b.get() {
                b.set(Some((dirs, listed + 1)));
            }
        });
    }

    pub(in crate::commands::pipeline_scanner) fn list_budget_spent() -> bool {
        LIST_BUDGET.with(|b| b.get().is_some_and(|(dirs, listed)| listed >= dirs))
    }

    /// Run `hook` between each read and its re-stat.
    pub(crate) fn set_before_restat(hook: Option<Hook>) {
        BEFORE_RESTAT.with(|h| *h.borrow_mut() = hook);
    }

    pub(super) fn before_restat(path: &Path) {
        BEFORE_RESTAT.with(|h| {
            if let Some(hook) = h.borrow_mut().as_mut() {
                hook(path);
            }
        });
    }

    /// The counts of the last scan on this thread that finished, then cleared.
    pub(in crate::commands::pipeline_scanner) fn take_counts() -> Option<Counts> {
        super::last_counts::take()
    }
}
