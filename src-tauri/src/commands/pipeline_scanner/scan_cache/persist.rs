// SPDX-License-Identifier: MIT
//! The scan cache on disk, so the first scan after a relaunch reads only the
//! files that changed.
//!
//! - **One file per content root:** `{dir}/<blake3 of the root, 16 hex>.json`,
//!   compact JSON holding `{version, app, root, entries}`. The root is the
//!   scan's registry key exactly as given.
//! - **Loaded once per root, lazily** ([`cache_for`]): the first scan of a
//!   root parses its file off every lock and merges it into the in-memory
//!   cache, where memory wins. A second first scan waits for that load.
//! - **Every failure is an empty cache.** A missing, unreadable, oversized or
//!   malformed file, another [`SCAN_CACHE_VERSION`] or app version, another
//!   root or too many entries: one `info!` line, then a cold scan. Each
//!   loaded entry is still stamp-checked on use.
//! - **Written behind the scans** ([`after_scan`]): one writer thread per root
//!   writes when the cache's generation moved, at once on the first write and
//!   then at most once per [`interval`]. A failed write keeps the old file
//!   and is retried by the next scan's writer. A load on its own never writes.
//! - **The file follows memory.** It is a snapshot of the map, so it shrinks
//!   only once a complete, unscoped walk prunes the map.
//! - **Owner-only** and atomic, through the private text writer. Over the
//!   entry cap or the byte limit nothing is written and the old file is
//!   removed, so a file a load would refuse is never kept. A root that isn't
//!   UTF-8 is memory only.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use log::{info, warn};
use serde::{Deserialize, Serialize};

use super::{
    scan_cache_for, EntryParse, MainParse, ScanParse, ScanParseCache, SharedScanParseCache,
};
use crate::content_engine::mtime_cache::{lock_recover, FileStamp, MtimeKeyedCache};

/// The disk format's version. Bump it on any change to [`EntryParse`],
/// [`MainParse`], `FrontmatterFields` or the file around them, and on any
/// parser change that alters a parse; the golden test below fails until it
/// is bumped.
pub(in crate::commands::pipeline_scanner) const SCAN_CACHE_VERSION: u32 = 2;

/// Each [`SCAN_CACHE_VERSION`]'s digest of the fixture parses, and from
/// version 2 of a file holding them, oldest first. A changed digest is a new
/// row under a bumped version; a pinned row is never edited.
#[cfg(test)]
pub(in crate::commands::pipeline_scanner) const SCAN_CACHE_GOLDENS: &[(u32, &str)] = &[
    (
        1,
        "b9bdcc5e65da907a07a5d142a616e16cd8c53b66180e11c0840fcd16d9b63b7b",
    ),
    (
        2,
        "8789262dc0334be8e20651330f39cebb2bc989da25894a55941ea0186b0a2573",
    ),
];

/// A file from another app version is an empty cache, so a parser change that
/// keeps the format never serves an old parse after an update.
const APP: &str = env!("CARGO_PKG_VERSION");

/// Over this many entries nothing is written, and nothing is loaded.
const CAP: usize = 250_000;

/// A file larger than this is never read, and never written.
const BYTE_LIMIT: u64 = 512 * 1024 * 1024;

/// The shortest time between two writes of one root.
const MIN_INTERVAL: Duration = Duration::from_secs(30);

type Clock = Arc<dyn Fn() -> Instant + Send + Sync>;
type Sleeper = Arc<dyn Fn(Duration) + Send + Sync>;
type Hook = Arc<dyn Fn() + Send + Sync>;

/// Where the files live, and how the writer bounds, times and waits. The app
/// uses [`Persist::new`]; a test swaps in a small cap, a fake clock or a
/// sleeper that returns at once.
#[derive(Clone)]
pub(in crate::commands::pipeline_scanner) struct Persist {
    dir: PathBuf,
    cap: usize,
    byte_limit: u64,
    clock: Clock,
    sleeper: Sleeper,
    /// Run between a write's snapshot and its write.
    after_snapshot: Option<Hook>,
}

impl Persist {
    pub(in crate::commands::pipeline_scanner) fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            cap: CAP,
            byte_limit: BYTE_LIMIT,
            clock: Arc::new(Instant::now),
            sleeper: Arc::new(std::thread::sleep),
            after_snapshot: None,
        }
    }

    #[cfg(test)]
    pub(in crate::commands::pipeline_scanner) fn dir(&self) -> &Path {
        &self.dir
    }

    #[cfg(test)]
    pub(in crate::commands::pipeline_scanner) fn with_cap(mut self, cap: usize) -> Self {
        self.cap = cap;
        self
    }

    #[cfg(test)]
    pub(in crate::commands::pipeline_scanner) fn with_byte_limit(mut self, limit: u64) -> Self {
        self.byte_limit = limit;
        self
    }

    #[cfg(test)]
    pub(in crate::commands::pipeline_scanner) fn with_clock(
        mut self,
        clock: impl Fn() -> Instant + Send + Sync + 'static,
    ) -> Self {
        self.clock = Arc::new(clock);
        self
    }

    #[cfg(test)]
    pub(in crate::commands::pipeline_scanner) fn with_sleeper(
        mut self,
        sleeper: impl Fn(Duration) + Send + Sync + 'static,
    ) -> Self {
        self.sleeper = Arc::new(sleeper);
        self
    }

    #[cfg(test)]
    pub(in crate::commands::pipeline_scanner) fn with_after_snapshot(
        mut self,
        hook: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        self.after_snapshot = Some(Arc::new(hook));
        self
    }

    fn now(&self) -> Instant {
        (self.clock)()
    }
}

// ----- the file ----------------------------------------------------------

/// A parse as the file holds it, borrowed for a write.
#[derive(Serialize)]
pub(in crate::commands::pipeline_scanner) enum DiskParseRef<'a> {
    Entry(&'a EntryParse),
    Main(&'a MainParse),
}

impl<'a> DiskParseRef<'a> {
    pub(in crate::commands::pipeline_scanner) fn of(parse: &'a ScanParse) -> Self {
        match parse {
            ScanParse::Entry(parse) => Self::Entry(parse),
            ScanParse::Main(parse) => Self::Main(parse),
        }
    }
}

/// A parse as the file holds it, owned for a load.
#[derive(Deserialize)]
enum DiskParse {
    Entry(EntryParse),
    Main(MainParse),
}

impl From<DiskParse> for ScanParse {
    fn from(parse: DiskParse) -> Self {
        match parse {
            DiskParse::Entry(parse) => Self::Entry(Arc::new(parse)),
            DiskParse::Main(parse) => Self::Main(Arc::new(parse)),
        }
    }
}

#[derive(Serialize)]
struct DiskEntryRef<'a> {
    path: &'a str,
    mtime_ns: u64,
    size: u64,
    parse: DiskParseRef<'a>,
}

#[derive(Serialize)]
struct DiskFileRef<'a> {
    version: u32,
    app: &'a str,
    root: &'a str,
    entries: Vec<DiskEntryRef<'a>>,
}

#[derive(Deserialize)]
struct DiskEntry {
    path: String,
    mtime_ns: u64,
    size: u64,
    parse: DiskParse,
}

#[derive(Deserialize)]
struct DiskFile {
    version: u32,
    app: String,
    root: String,
    entries: Vec<DiskEntry>,
}

/// One cached parse with its path and stamp.
pub(in crate::commands::pipeline_scanner) type Snapshot = Vec<(PathBuf, FileStamp, ScanParse)>;

/// The file that holds `root`'s cache.
pub(in crate::commands::pipeline_scanner) fn file_for(dir: &Path, root: &Path) -> PathBuf {
    let hash = blake3::hash(std::ffi::OsStr::as_encoded_bytes(root.as_os_str()));
    let hex = blake3::Hash::to_hex(&hash);
    dir.join(format!("{}.json", &hex[..16]))
}

/// Every entry of `cache`, taken under its lock.
fn snapshot(cache: &ScanParseCache) -> Snapshot {
    cache
        .iter()
        .map(|(path, stamp, parse)| (path.to_path_buf(), stamp, parse.clone()))
        .collect()
}

/// What a write put on disk: the entries and bytes, or no file and why.
enum Written {
    File { entries: usize, bytes: u64 },
    Removed(String),
}

/// Remove `root`'s file, if there is one.
fn remove(file: &Path) -> Result<(), String> {
    match std::fs::remove_file(file) {
        Ok(()) => Ok(()),
        Err(e) if std::io::Error::kind(&e) == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("could not remove the old file: {e}")),
    }
}

/// The file `entries` make for `root` under app version `app`, as JSON, with
/// the entries it holds. Entries whose path isn't UTF-8 are left out.
pub(in crate::commands::pipeline_scanner) fn file_json(
    app: &str,
    root: &str,
    entries: &Snapshot,
) -> Result<(String, usize), String> {
    let entries: Vec<DiskEntryRef> = entries
        .iter()
        .filter_map(|(path, stamp, parse)| {
            Some(DiskEntryRef {
                path: std::path::Path::to_str(path)?,
                mtime_ns: Result::ok(u64::try_from(stamp.mtime_ns))?,
                size: stamp.size,
                parse: DiskParseRef::of(parse),
            })
        })
        .collect();
    let count = entries.len();
    let disk = DiskFileRef {
        version: SCAN_CACHE_VERSION,
        app,
        root,
        entries,
    };
    let json = serde_json::to_string(&disk).map_err(|e| e.to_string())?;
    Ok((json, count))
}

/// Write `entries` as `root`'s file. Entries whose path isn't UTF-8 are left
/// out. Over `byte_limit` nothing is written and the old file is removed,
/// since a load would refuse the file.
fn write(file: &Path, root: &str, entries: &Snapshot, byte_limit: u64) -> Result<Written, String> {
    let (json, count) = file_json(APP, root, entries)?;
    let bytes = u64::try_from(json.len()).unwrap_or(u64::MAX);
    if bytes > byte_limit {
        remove(file)?;
        return Ok(Written::Removed(format!(
            "{bytes} bytes is over the {byte_limit} byte limit"
        )));
    }
    crate::shared::json_io::write_text_atomic_private(file, &json).map_err(|e| e.to_string())?;
    Ok(Written::File {
        entries: count,
        bytes,
    })
}

/// Read `root`'s file, with its size in bytes.
fn read(file: &Path, root: &Path, persist: &Persist) -> Result<(Snapshot, u64), String> {
    let root = std::path::Path::to_str(root).ok_or("the root isn't UTF-8")?;
    let bytes = std::fs::metadata(file).map_err(|e| e.to_string())?.len();
    if bytes > persist.byte_limit {
        return Err(format!(
            "{bytes} bytes is over the {} byte limit",
            persist.byte_limit
        ));
    }
    let text = std::fs::read(file).map_err(|e| e.to_string())?;
    let disk: DiskFile = serde_json::from_slice(&text).map_err(|e| e.to_string())?;
    if disk.version != SCAN_CACHE_VERSION {
        return Err(format!(
            "version {} isn't {SCAN_CACHE_VERSION}",
            disk.version
        ));
    }
    if disk.app != APP {
        return Err(format!("written by app {}, not {APP}", disk.app));
    }
    if disk.root != root {
        return Err(format!("written for another root, {}", disk.root));
    }
    if disk.entries.len() > persist.cap {
        return Err(format!("{} entries is over the cap", disk.entries.len()));
    }
    let entries = disk
        .entries
        .into_iter()
        .map(|entry| {
            let stamp = FileStamp::new(u128::from(entry.mtime_ns), entry.size);
            (
                PathBuf::from(entry.path),
                stamp,
                ScanParse::from(entry.parse),
            )
        })
        .collect();
    Ok((entries, bytes))
}

/// `root`'s entries from its file, or none when the file can't be used.
fn load_entries(root: &Path, persist: &Persist) -> Snapshot {
    let started = Instant::now();
    let file = file_for(&persist.dir, root);
    match read(&file, root, persist) {
        Ok((entries, bytes)) => {
            info!(
                target: "pipeline_scanner",
                "scan cache loaded: {} entries, {bytes} bytes, {} ms",
                entries.len(),
                started.elapsed().as_millis()
            );
            entries
        }
        Err(e) => {
            info!(
                target: "pipeline_scanner",
                "scan cache not loaded, starting empty: {}: {e}",
                std::path::Path::display(&file)
            );
            Vec::new()
        }
    }
}

/// `root`'s cache as its file holds it: empty when the file can't be used.
#[cfg(any(test, feature = "bench-support"))]
pub(in crate::commands::pipeline_scanner) fn load(
    root: &Path,
    persist: &Persist,
) -> ScanParseCache {
    let mut cache = ScanParseCache::new();
    for (path, stamp, parse) in load_entries(root, persist) {
        cache.insert(path, stamp, parse);
    }
    cache
}

/// What one save did, for the log and the bench harness.
pub(in crate::commands::pipeline_scanner) struct Saved {
    /// The cache's generation the file holds.
    pub(in crate::commands::pipeline_scanner) generation: u64,
    /// The entries written: none over the cap.
    pub(in crate::commands::pipeline_scanner) entries: usize,
    pub(in crate::commands::pipeline_scanner) bytes: u64,
    pub(in crate::commands::pipeline_scanner) snapshot: Duration,
    pub(in crate::commands::pipeline_scanner) write: Duration,
}

/// Write `cache` as `root`'s file: a snapshot under the lock, then the write
/// off it. Over the cap nothing is copied and the old file is removed.
pub(in crate::commands::pipeline_scanner) fn save(
    cache: &SharedScanParseCache,
    root: &Path,
    persist: &Persist,
) -> Result<Saved, String> {
    let file = file_for(&persist.dir, root);
    let root = std::path::Path::to_str(root).ok_or("the root isn't UTF-8")?;
    let started = Instant::now();
    let (generation, entries) = {
        let cache = lock_recover(cache);
        let held = MtimeKeyedCache::len(&cache);
        let entries = if held > persist.cap {
            Err(held)
        } else {
            Ok(snapshot(&cache))
        };
        (MtimeKeyedCache::generation(&cache), entries)
    };
    let snapshot = started.elapsed();
    if let Some(hook) = &persist.after_snapshot {
        hook();
    }
    let started = Instant::now();
    let written = match &entries {
        Ok(entries) => write(&file, root, entries, persist.byte_limit)?,
        Err(held) => {
            remove(&file)?;
            Written::Removed(format!("{held} entries is over the cap of {}", persist.cap))
        }
    };
    let write = started.elapsed();
    let (entries, bytes) = match written {
        Written::File { entries, bytes } => (entries, bytes),
        Written::Removed(why) => {
            info!(target: "pipeline_scanner", "scan cache not written: {why}");
            (0, 0)
        }
    };
    Ok(Saved {
        generation,
        entries,
        bytes,
        snapshot,
        write,
    })
}

// ----- the root's state --------------------------------------------------

#[derive(Default)]
struct WriterState {
    /// The generation the file holds.
    written_gen: u64,
    last_attempt: Option<Instant>,
    /// How long the last write took.
    last_write: Duration,
    running: bool,
}

#[derive(Default)]
struct RootState {
    loaded: OnceLock<()>,
    loads: AtomicUsize,
    writes: AtomicUsize,
    writer: Mutex<WriterState>,
}

impl RootState {
    fn writer(&self) -> MutexGuard<'_, WriterState> {
        self.writer.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Process-wide, one per content root, beside the cache registry.
fn state_for(root: &Path) -> Arc<RootState> {
    static STATES: OnceLock<Mutex<HashMap<PathBuf, Arc<RootState>>>> = OnceLock::new();
    let states = STATES.get_or_init(|| Mutex::new(HashMap::new()));
    let mut states = states.lock().unwrap_or_else(PoisonError::into_inner);
    Arc::clone(states.entry(root.to_path_buf()).or_default())
}

/// The scan cache for `root`. With `persist`, the first call for a root
/// merges the root's file into it; without, or for a root that isn't UTF-8,
/// it is memory only.
pub(in crate::commands::pipeline_scanner) fn cache_for(
    root: &Path,
    persist: Option<&Persist>,
) -> SharedScanParseCache {
    let cache = scan_cache_for(root);
    let Some(persist) = persist else {
        return cache;
    };
    // Never loaded, so `after_scan` never writes it.
    if std::path::Path::to_str(root).is_none() {
        return cache;
    }
    let state = state_for(root);
    state.loaded.get_or_init(|| {
        state.loads.fetch_add(1, Ordering::Relaxed);
        let entries = load_entries(root, persist);
        // The writer's lock before the cache's, as the writer takes them.
        let mut writer = state.writer();
        let mut memory = lock_recover(&cache);
        let clean = MtimeKeyedCache::generation(&memory) == writer.written_gen;
        let held: HashSet<PathBuf> = memory
            .iter()
            .map(|(path, _, _)| path.to_path_buf())
            .collect();
        for (path, stamp, parse) in entries {
            if !held.contains(&path) {
                memory.insert(path, stamp, parse);
            }
        }
        // What was loaded is what the file holds: a load alone never writes.
        if clean {
            writer.written_gen = MtimeKeyedCache::generation(&memory);
        }
    });
    cache
}

// ----- the writer --------------------------------------------------------

/// The writer's next step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::commands::pipeline_scanner) enum Plan {
    WriteNow,
    WriteAt(Instant),
    Idle,
}

/// What the writer does at `now`: nothing when the file holds `generation`,
/// else write, at once on the first write or once `interval` has passed
/// since the last attempt.
pub(in crate::commands::pipeline_scanner) fn plan(
    now: Instant,
    last_attempt: Option<Instant>,
    generation: u64,
    written_gen: u64,
    interval: Duration,
) -> Plan {
    if generation == written_gen {
        return Plan::Idle;
    }
    match last_attempt {
        Some(last) if now < last + interval => Plan::WriteAt(last + interval),
        _ => Plan::WriteNow,
    }
}

/// The time between two writes: 30 s, or ten times the last write, so a slow
/// write never makes a write-bound loop.
pub(in crate::commands::pipeline_scanner) fn interval(last_write: Duration) -> Duration {
    std::cmp::max(MIN_INTERVAL, last_write * 10)
}

/// Clears `running` however the writer ends, a panic included.
struct Running {
    state: Arc<RootState>,
    /// Still to clear: a writer that ends on its own clears it under the
    /// lock it decided with, so it never clears a later writer's.
    armed: Cell<bool>,
}

impl Running {
    /// End the writer under `writer`, the lock it decided with, so a scan
    /// that changes the cache after that decision starts a new writer.
    fn finish(&self, writer: &mut WriterState) {
        writer.running = false;
        self.armed.set(false);
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if self.armed.get() {
            self.state.writer().running = false;
        }
    }
}

/// After a scan of `root`, Ok or Err: start a writer when the cache changed
/// since the file was written and none is running. Returns the writer.
pub(in crate::commands::pipeline_scanner) fn after_scan(
    root: &Path,
    persist: &Persist,
) -> Option<JoinHandle<()>> {
    let state = state_for(root);
    // A root whose file was never loaded is never written over.
    state.loaded.get()?;
    let cache = scan_cache_for(root);
    {
        let mut writer = state.writer();
        if writer.running
            || MtimeKeyedCache::generation(&lock_recover(&cache)) == writer.written_gen
        {
            return None;
        }
        writer.running = true;
    }
    let running = Running {
        state: Arc::clone(&state),
        armed: Cell::new(true),
    };
    let (root, persist) = (root.to_path_buf(), persist.clone());
    let spawned =
        std::thread::Builder::name(std::thread::Builder::new(), "scan-cache-writer".into())
            .spawn(move || run_writer(&running, &cache, &root, &persist));
    match spawned {
        Ok(handle) => Some(handle),
        Err(e) => {
            warn!(target: "pipeline_scanner", "scan cache writer not started: {e}");
            None
        }
    }
}

/// Write until the file holds the cache's generation, at most once per
/// interval. A failed write ends the writer; the next scan's writer retries.
fn run_writer(running: &Running, cache: &SharedScanParseCache, root: &Path, persist: &Persist) {
    let state = &running.state;
    loop {
        {
            let mut writer = state.writer();
            let generation = MtimeKeyedCache::generation(&lock_recover(cache));
            let now = persist.now();
            match plan(
                now,
                writer.last_attempt,
                generation,
                writer.written_gen,
                interval(writer.last_write),
            ) {
                Plan::Idle => {
                    Running::finish(running, &mut writer);
                    return;
                }
                Plan::WriteAt(at) => {
                    drop(writer);
                    (persist.sleeper)(at.saturating_duration_since(now));
                    continue;
                }
                Plan::WriteNow => {}
            }
        }
        let started = persist.now();
        let saved = save(cache, root, persist);
        let ended = persist.now();
        let mut writer = state.writer();
        writer.last_attempt = Some(ended);
        writer.last_write = ended.saturating_duration_since(started);
        match saved {
            Ok(saved) => {
                writer.written_gen = saved.generation;
                state.writes.fetch_add(1, Ordering::Relaxed);
                info!(
                    target: "pipeline_scanner",
                    "scan cache written: {} entries, {} bytes, {} ms",
                    saved.entries,
                    saved.bytes,
                    (saved.snapshot + saved.write).as_millis()
                );
            }
            Err(e) => {
                warn!(target: "pipeline_scanner", "scan cache not written: {e}");
                Running::finish(running, &mut writer);
                return;
            }
        }
    }
}

/// The root's load count, for the tests.
#[cfg(test)]
pub(in crate::commands::pipeline_scanner) fn loads(root: &Path) -> usize {
    state_for(root).loads.load(Ordering::Relaxed)
}

/// The root's successful writes, for the tests.
#[cfg(test)]
pub(in crate::commands::pipeline_scanner) fn writes(root: &Path) -> usize {
    state_for(root).writes.load(Ordering::Relaxed)
}

/// The root's `(written_gen, last_attempt, running)`, for the tests.
#[cfg(test)]
pub(in crate::commands::pipeline_scanner) fn writer_state(
    root: &Path,
) -> (u64, Option<Instant>, bool) {
    let state = state_for(root);
    let writer = state.writer();
    (writer.written_gen, writer.last_attempt, writer.running)
}
