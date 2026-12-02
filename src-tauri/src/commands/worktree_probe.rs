// SPDX-License-Identifier: MIT
//! Bounded, cached git reads for the worktree listing.
//!
//! The Worktrees panel reads a branch, a dirty flag and the parent clone for every worktree, and
//! the clones' worktree lists. Each read used to be an unbounded `git` child, so one worktree
//! under a cargo build could hold the whole listing for minutes. A read here runs as
//! `git --no-optional-locks …` (a status that only looks never takes the index lock a build's own
//! git needs) through the shared spawn-and-timeout primitive, and a read that outlives its timeout
//! is killed, its own child only, and reported as [`Git::TimedOut`].
//!
//! These helpers are the listing's only. The teardown gate, the run-launch branch check and the
//! clone watch set read git through the unbounded originals in `worktree.rs`, because a slow
//! answer there must not read as "no branch", "clean" or "not a clone".
//!
//! [`ProbeCache`] keeps what a listing read, so a listing where nothing changed spawns no git at
//! all. An entry is good while its stamp (the mtimes and sizes of the gitdir files that change when
//! the answer does) is what it was; it is marked stale by [`ProbeCache::invalidate`], which the
//! existing worktree file watch calls for a changed file (an edit to a tracked file does not touch
//! the index, so the stamp alone would miss it) and the existing clone `worktrees/` watch calls for
//! a worktree added or removed. The facts of a worktree with a live session also expire after
//! [`MAX_AGE`], because something may be writing there that no watch sees; a worktree with no live
//! session is read again only when its stamp moves, a file event lands, it is opened, or its
//! session ends (see [`Session`]), so idle reads do not grow with the number of worktrees. The
//! clone lookup and the clones' worktree lists never expire, because their stamps cover everything
//! that changes them. A read that timed out is never kept, and neither is one an invalidation
//! overtook while it ran; its caller gets the last value read for that path, if any. Concurrent
//! readers of one path share one read: the others wait for the first and take its value, kept or
//! not, so a worktree whose git hangs costs one timeout, not one per waiter (a read an invalidation
//! overtook is not shared, and a waiter then reads again).
//!
//! Every listing read takes one of [`LISTING_GIT_SLOTS`] app-wide slots while its child runs, so
//! overlapping listings do not multiply the git children. A read's deadline counts from the
//! listing's request, slot wait included, and moves forward whenever another listing read comes
//! back in time: a queue behind healthy reads is served in full, and a queue behind hung ones
//! gives up when they do, without spawning. A listing reads the paths whose last read hung
//! after the others, the longest untried first (see [`last_hung_try`]), so a few repos that
//! always hang do not starve the rest of every listing, and one that recovers is soon tried.

use crate::shared::proc_capture::{spawn_capture, CaptureRequest};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// How long one probe may run before it is killed and its fact is reported as unknown.
pub(crate) const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// A status's output is only tested for being empty, and a worktree list is a few lines a
/// worktree; a huge untracked tree must not fill memory.
const MAX_OUTPUT: usize = 1024 * 1024;
/// How long a live worktree's facts are trusted without a changed stamp or a file event.
const MAX_AGE: Duration = Duration::from_secs(60);
/// How many listing git children run at once across the whole app. It also sizes the listing's
/// worker threads, so one listing can use every slot and two overlapping ones share them.
pub(crate) const LISTING_GIT_SLOTS: usize = 4;

/// The dirty check. Untracked files count as dirty (`normal` is git's default, spelled out so a
/// user's `status.showUntrackedFiles=no` cannot hide them); a submodule's own state does not,
/// which also spares the status a walk into every submodule.
pub(crate) const STATUS_ARGS: [&str; 4] = [
    "status",
    "--porcelain",
    "--untracked-files=normal",
    "--ignore-submodules",
];

/// What one bounded git read came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Git {
    /// Exit zero, with its stdout.
    Out(String),
    /// A spawn failure or a non-zero exit.
    Failed,
    /// Killed at its timeout.
    TimedOut,
}

impl Git {
    pub(crate) fn out(self) -> Option<String> {
        match self {
            Git::Out(text) => Some(text),
            Git::Failed | Git::TimedOut => None,
        }
    }
}

/// The app-wide count of listing git children: a slot is taken around each child and given back
/// when it ends, however it ends.
pub(crate) struct Gate {
    state: Mutex<GateState>,
    /// Signalled when a slot is given back.
    freed: Condvar,
}

struct GateState {
    busy: usize,
    /// When a read last came back before its deadline.
    last_return: Option<Instant>,
}

impl Default for Gate {
    fn default() -> Self {
        Self::new()
    }
}

/// A slot held while one child runs.
struct Slot<'a> {
    gate: &'a Gate,
    deadline: Instant,
}

impl Gate {
    pub(crate) const fn new() -> Self {
        Self {
            state: Mutex::new(GateState {
                busy: 0,
                last_return: None,
            }),
            freed: Condvar::new(),
        }
    }

    /// Wait for a slot until the read's deadline: `timeout` after the later of `requested` and the
    /// last read that came back. `None` once the deadline passes with no slot free.
    fn enter(&self, requested: Instant, timeout: Duration) -> Option<Slot<'_>> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            let since = state.last_return.map_or(requested, |at| at.max(requested));
            let deadline = since + timeout;
            let now = Instant::now();
            if now >= deadline {
                return None;
            }
            if state.busy < LISTING_GIT_SLOTS {
                state.busy += 1;
                return Some(Slot {
                    gate: self,
                    deadline,
                });
            }
            state = self
                .freed
                .wait_timeout(state, deadline - now)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
    }
}

impl Slot<'_> {
    /// The child came back before its deadline, so reads queued behind it may wait longer.
    fn returned(&self) {
        let mut state = self.gate.state.lock().unwrap_or_else(|e| e.into_inner());
        state.last_return = Some(Instant::now());
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        let mut state = self.gate.state.lock().unwrap_or_else(|e| e.into_inner());
        state.busy -= 1;
        drop(state);
        // Every waiter: one whose deadline passed leaves without taking the slot.
        self.gate.freed.notify_all();
    }
}

/// The gate every listing read in the app shares.
static GATE: Gate = Gate::new();

/// Run `git --no-optional-locks <args>` in `dir`, bounded by [`PROBE_TIMEOUT`] from now.
pub(crate) fn git(dir: &Path, args: &[&str]) -> Git {
    git_requested(dir, args, Instant::now())
}

/// [`git`] for a read the listing asked for at `requested`.
fn git_requested(dir: &Path, args: &[&str], requested: Instant) -> Git {
    let (bin, timeout, gate) = reader(dir);
    git_through(gate, &bin, dir, args, requested, timeout)
}

#[cfg(not(test))]
fn reader(_dir: &Path) -> (String, Duration, &'static Gate) {
    (super::worktree::git_bin(), PROBE_TIMEOUT, &GATE)
}

/// Run `bin` as git in `dir` through the app-wide gate, bounded by `timeout` from now.
#[cfg(test)]
pub(crate) fn git_with(bin: &str, dir: &Path, args: &[&str], timeout: Duration) -> Git {
    git_through(&GATE, bin, dir, args, Instant::now(), timeout)
}

fn git_through(
    gate: &Gate,
    bin: &str,
    dir: &Path,
    args: &[&str],
    requested: Instant,
    timeout: Duration,
) -> Git {
    #[cfg(test)]
    test_hooks::record_spawn(dir, args);
    // Missed its deadline waiting for a slot: no child, and the caller keeps what it knew.
    let Some(slot) = Gate::enter(gate, requested, timeout) else {
        return Git::TimedOut;
    };
    let tried = Instant::now();
    let left = slot.deadline.saturating_duration_since(tried);
    if left.is_zero() {
        return Git::TimedOut;
    }
    let mut argv = vec!["--no-optional-locks".to_owned()];
    argv.extend(args.iter().map(|arg| (*arg).to_owned()));
    let request = CaptureRequest {
        program: PathBuf::from(bin),
        args: argv,
        cwd: Some(dir.to_path_buf()),
        env: Vec::new(),
        env_remove: Vec::new(),
        stdin: None,
        timeout: left,
        // Our own child only: never a pattern, never a process group.
        process_group: false,
        pid_sink: None,
        output_sink: None,
        last_drain_ms: None,
        cancel: None,
        max_output_bytes: Some(MAX_OUTPUT),
    };
    let result = spawn_capture(request);
    if let Ok(out) = &result {
        if !out.timed_out {
            Slot::returned(&slot);
        }
        note_hung(dir, out.timed_out.then_some(tried));
    }
    drop(slot);
    match result {
        Ok(out) if out.timed_out => Git::TimedOut,
        Ok(out) if out.status.is_some_and(|status| status.success()) => {
            // Lossy: a file name that is not UTF-8 must not turn the dirtiest worktree into
            // "unknown".
            Git::Out(String::from_utf8_lossy(&out.stdout).into_owned())
        }
        Ok(_) | Err(_) => Git::Failed,
    }
}

/// The paths whose last listing read was killed at its deadline, with when that read got its
/// slot (a read that gave up waiting for a slot says nothing about its path, so it changes
/// nothing here).
fn hung_paths() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    static HUNG: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();
    HUNG.get_or_init(Default::default)
}

/// A child in `dir` that got its slot at `hung` was killed at its deadline, or (`None`) came back.
fn note_hung(dir: &Path, hung: Option<Instant>) {
    let key = cache_key(dir);
    let mut paths = hung_paths().lock().unwrap_or_else(|e| e.into_inner());
    match hung {
        Some(tried) => {
            paths.insert(key, tried);
        }
        None => {
            HashMap::remove(&mut *paths, &key);
        }
    }
}

/// When the last listing read in `path` got a slot, if that read hung. A listing reads such
/// paths last, so the reads that answer are not queued behind ones that will most likely hang
/// again, and the longest untried of them first, so the tail rotates and a path that recovered
/// is tried again within a few listings even behind more hung paths than there are slots.
pub(crate) fn last_hung_try(path: &Path) -> Option<Instant> {
    let key = cache_key(path);
    hung_paths()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .copied()
}

/// The facts the listing shows for one worktree.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct GitFacts {
    pub branch: Option<String>,
    pub dirty: Option<bool>,
    pub repo_path: Option<PathBuf>,
}

/// Read a worktree's facts: one status, and one `rev-parse` that answers both the branch and the
/// parent clone. The second element says whether the answer is complete enough to keep (no probe
/// timed out and the status gave an answer). A status that timed out ends the read: the
/// `rev-parse` would get a deadline of its own and double what one hung worktree costs.
fn probe_facts(worktree: &Path, requested: Instant) -> (GitFacts, bool) {
    let status = git_requested(worktree, &STATUS_ARGS, requested);
    let dirty = match &status {
        Git::Out(text) => Some(!text.trim().is_empty()),
        Git::Failed => None,
        Git::TimedOut => {
            let unknown = GitFacts {
                branch: None,
                dirty: None,
                repo_path: None,
            };
            return (unknown, false);
        }
    };
    let rev = git_requested(
        worktree,
        &[
            "rev-parse",
            "--abbrev-ref",
            "HEAD",
            "--path-format=absolute",
            "--git-common-dir",
        ],
        requested,
    );
    let mut timed_out = rev == Git::TimedOut;
    let (branch, common) = match rev {
        Git::Out(text) => {
            let mut lines = text.lines();
            let branch = lines.next().map(str::trim).unwrap_or_default().to_owned();
            let common = lines.next().map(|line| PathBuf::from(line.trim()));
            let branch = (!branch.is_empty() && branch != "HEAD").then_some(branch);
            (branch, common)
        }
        // A repo with no commit has no HEAD to abbreviate, but still has a parent clone.
        Git::Failed => {
            let common = git_requested(
                worktree,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                requested,
            );
            timed_out |= common == Git::TimedOut;
            (None, common.out().map(|text| PathBuf::from(text.trim())))
        }
        Git::TimedOut => (None, None),
    };
    // `<main>/.git` → `<main>`.
    let repo_path = common.and_then(|dir| dir.parent().map(Path::to_path_buf));
    let facts = GitFacts {
        branch,
        dirty,
        repo_path,
    };
    let keep = !timed_out && facts.dirty.is_some();
    (facts, keep)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct FileStamp(Option<(SystemTime, u64)>);

fn file_stamp(path: &Path) -> FileStamp {
    FileStamp(
        std::fs::metadata(path)
            .ok()
            .and_then(|meta| Some((meta.modified().ok()?, meta.len()))),
    )
}

fn hash_of(parts: &[FileStamp]) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    parts.hash(&mut hasher);
    hasher.finish()
}

/// The directory holding a worktree's `HEAD` and `index`: `.git` itself for a main checkout,
/// the `gitdir:` a linked worktree's `.git` file names otherwise.
fn gitdir_of(worktree: &Path) -> Option<PathBuf> {
    let dot_git = worktree.join(".git");
    if std::fs::metadata(&dot_git).ok()?.is_dir() {
        return Some(dot_git);
    }
    let text = std::fs::read_to_string(&dot_git).ok()?;
    let target = PathBuf::from(text.lines().next()?.strip_prefix("gitdir:")?.trim());
    Some(if target.is_absolute() {
        target
    } else {
        worktree.join(target)
    })
}

/// What changes when a worktree's branch, dirty flag or index does.
fn facts_stamp(worktree: &Path) -> Option<u64> {
    let gitdir = gitdir_of(worktree)?;
    Some(hash_of(&[
        file_stamp(&gitdir.join("HEAD")),
        file_stamp(&gitdir.join("index")),
    ]))
}

/// What changes when a worktree's `HEAD` file does: a branch switched or HEAD detached. A
/// commit moves the branch's ref and a stage the index, so neither changes it.
pub(crate) fn head_stamp(worktree: &Path) -> Option<u64> {
    let gitdir = gitdir_of(worktree)?;
    Some(hash_of(&[file_stamp(&gitdir.join("HEAD"))]))
}

/// What changes when a worktree's parent clone does: its `.git` entry.
fn clone_stamp(worktree: &Path) -> Option<u64> {
    let stamp = file_stamp(&worktree.join(".git"));
    stamp.0.map(|_| hash_of(&[stamp]))
}

/// What changes when a clone's worktree list does: the clone's `HEAD`, the `worktrees/` dir (an
/// entry added or removed) and every entry's `HEAD` (a branch checked out in a linked worktree).
fn porcelain_stamp(clone: &Path) -> Option<u64> {
    let git_dir = clone.join(".git");
    if !git_dir.is_dir() {
        return None;
    }
    let admin = git_dir.join("worktrees");
    let mut parts = vec![file_stamp(&git_dir.join("HEAD")), file_stamp(&admin)];
    if let Ok(entries) = std::fs::read_dir(&admin) {
        let mut names: Vec<PathBuf> = entries.filter_map(|e| Some(e.ok()?.path())).collect();
        names.sort();
        parts.extend(names.iter().map(|dir| file_stamp(&dir.join("HEAD"))));
    }
    Some(hash_of(&parts))
}

/// A path as the cache keys it: resolved, so the watch's path and the listing's agree.
pub(crate) fn cache_key(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// The top level of the worktree containing `path`: the nearest ancestor with a `.git`. An editor
/// inset can be opened on a subfolder, and the listing keys by the top level.
pub(crate) fn worktree_top(path: &Path) -> PathBuf {
    path.ancestors()
        .find(|dir| dir.join(".git").exists())
        .unwrap_or(path)
        .to_path_buf()
}

/// Whether a worktree may have a live session, as the listing asking for its facts knows it.
/// Ordered from least to most lively, so a path listed twice is read as its liveliest listing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Session {
    /// Known to have no live session: its facts hold until their stamp moves or something
    /// invalidates them, except that facts read while it was live (or while liveness was
    /// unknown) are read once more, so the last minute of a session's edits shows.
    Idle,
    /// The terminal hosts could not be asked. Treated as idle for the age (the loaded-Mac case
    /// must not put every worktree back on a timer), but what it reads is read again once
    /// liveness is known.
    Unknown,
    /// A live session works there: its facts age, since an edit it makes that touches neither
    /// `HEAD` nor the index is seen only by a file watch it may not have.
    Live,
}

impl Session {
    fn trust(self) -> Trust {
        match self {
            Session::Live => Trust {
                max_age: Some(MAX_AGE),
                settled: false,
            },
            Session::Idle => Trust::STAMP,
            Session::Unknown => Trust {
                max_age: None,
                settled: false,
            },
        }
    }
}

/// How one read trusts what the cache holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Trust {
    /// How long an entry is trusted; `None` trusts it until its stamp changes.
    pub max_age: Option<Duration>,
    /// A settled read distrusts, once, an entry an unsettled read wrote; what it writes is
    /// settled.
    pub settled: bool,
}

impl Trust {
    /// Trusted while the stamp holds.
    pub(crate) const STAMP: Trust = Trust {
        max_age: None,
        settled: true,
    };

    fn trusts<V>(self, entry: &Entry<V>, stamp: u64, now: Instant) -> bool {
        entry.stamp == stamp
            && !entry.invalidated
            && (entry.settled || !self.settled)
            && self
                .max_age
                .is_none_or(|max| now.saturating_duration_since(entry.at) < max)
    }
}

/// The last value kept for a path. An invalidated or outdated entry is never served as fresh,
/// but stays as the value a read that is not kept falls back to.
struct Entry<V> {
    stamp: u64,
    at: Instant,
    settled: bool,
    invalidated: bool,
    value: V,
}

struct Inner<V> {
    entries: HashMap<PathBuf, Entry<V>>,
    /// Bumped by every invalidation, so a read that started before one is not kept after it.
    generations: HashMap<PathBuf, u64>,
    /// Paths with a read running now: the read's number and how many readers wait on it.
    in_flight: HashMap<PathBuf, InFlight>,
    /// A finished read's value for the readers that waited on it, by the read's number, until
    /// the last of them takes it.
    handoffs: HashMap<u64, Handoff<V>>,
    next_flight: u64,
}

struct InFlight {
    id: u64,
    waiters: usize,
}

struct Handoff<V> {
    stamp: Option<u64>,
    value: V,
    waiters: usize,
}

impl<V: Clone> Inner<V> {
    /// A waiter on read `id` takes its value: `None` if the read left none (it panicked, or an
    /// invalidation overtook it) or ran under another stamp (what it read has since changed).
    fn take_handoff(&mut self, id: u64, stamp: Option<u64>) -> Option<V> {
        let handoff = self.handoffs.get_mut(&id)?;
        handoff.waiters -= 1;
        let value = (handoff.stamp == stamp).then(|| handoff.value.clone());
        if handoff.waiters == 0 {
            self.handoffs.remove(&id);
        }
        value
    }
}

pub(crate) struct ProbeCache<V> {
    inner: Mutex<Inner<V>>,
    /// Signalled whenever an in-flight read ends.
    done: Condvar,
}

impl<V> Default for ProbeCache<V> {
    fn default() -> Self {
        Self::new()
    }
}

/// Ends a path's in-flight read when dropped, even if the probe panics (its waiters then find
/// no handoff and read for themselves).
struct Flight<'a, V> {
    cache: &'a ProbeCache<V>,
    path: PathBuf,
    id: u64,
}

impl<V> Drop for Flight<'_, V> {
    fn drop(&mut self) {
        let mut inner = self.cache.inner.lock().unwrap_or_else(|e| e.into_inner());
        if inner
            .in_flight
            .get(&self.path)
            .is_some_and(|f| f.id == self.id)
        {
            inner.in_flight.remove(&self.path);
        }
        drop(inner);
        self.cache.done.notify_all();
    }
}

impl<V> ProbeCache<V> {
    pub(crate) fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                entries: HashMap::new(),
                generations: HashMap::new(),
                in_flight: HashMap::new(),
                handoffs: HashMap::new(),
                next_flight: 0,
            }),
            done: Condvar::new(),
        }
    }
}

impl<V: Clone> ProbeCache<V> {
    /// The cached value for `path` while `stamp` holds and `trust` accepts it, else `probe()`,
    /// which returns the value and whether it may be kept; a value that may not be kept is
    /// replaced by the path's last kept value, if it has one. A path with no stamp is never
    /// kept. If another thread is already reading `path`, this waits for it and takes its value
    /// whether or not it was kept (a timed-out read is not kept, and its waiters must not each
    /// wait out a timeout of their own); it reads itself only if that read left no value for it (it panicked, an invalidation
    /// overtook it, or it ran under another stamp).
    pub(crate) fn get_at(
        &self,
        path: &Path,
        stamp: Option<u64>,
        now: Instant,
        trust: Trust,
        probe: impl FnOnce() -> (V, bool),
    ) -> V {
        let resolved = cache_key(path);
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let generation = loop {
            if let Some(stamp) = stamp {
                if let Some(entry) = inner.entries.get(&resolved) {
                    if Trust::trusts(trust, entry, stamp, now) {
                        return entry.value.clone();
                    }
                }
            }
            let Some(flight) = inner.in_flight.get_mut(&resolved) else {
                break inner.generations.get(&resolved).copied().unwrap_or(0);
            };
            flight.waiters += 1;
            let id = flight.id;
            inner = self
                .done
                .wait_while(inner, |inner| {
                    inner.in_flight.get(&resolved).is_some_and(|f| f.id == id)
                })
                .unwrap_or_else(|e| e.into_inner());
            if let Some(value) = inner.take_handoff(id, stamp) {
                return value;
            }
        };
        let id = inner.next_flight;
        inner.next_flight += 1;
        inner
            .in_flight
            .insert(resolved.clone(), InFlight { id, waiters: 0 });
        drop(inner);
        let flight = Flight {
            cache: self,
            path: resolved,
            id,
        };
        // No lock across the probe: other worktrees read while this one runs.
        let (mut value, keep) = probe();
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let current = inner.generations.get(&flight.path).copied().unwrap_or(0) == generation;
        if let (true, true, Some(stamp)) = (current, keep, stamp) {
            inner.entries.insert(
                flight.path.clone(),
                Entry {
                    stamp,
                    at: now,
                    settled: trust.settled,
                    invalidated: false,
                    value: value.clone(),
                },
            );
        } else if !keep {
            // A read that missed its deadline: the row keeps what was last known, and since
            // nothing was kept the next listing tries again.
            if let Some(last) = inner.entries.get(&flight.path) {
                value = last.value.clone();
            }
        }
        // End the flight here, under the same lock, so a waiter that wakes finds the handoff.
        if let Some(ended) = inner.in_flight.remove(&flight.path) {
            if current && ended.waiters > 0 {
                inner.handoffs.insert(
                    id,
                    Handoff {
                        stamp,
                        value: value.clone(),
                        waiters: ended.waiters,
                    },
                );
            }
        }
        drop(inner);
        drop(flight);
        value
    }

    /// Mark a path's entry (the [`cache_key`] of a worktree top level) stale because something
    /// under it changed. The entry is never served again, but stays as the last known value a
    /// read that is not kept falls back to.
    pub(crate) fn invalidate(&self, path: &Path) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = inner.entries.get_mut(path) {
            entry.invalidated = true;
        }
        *inner.generations.entry(path.to_path_buf()).or_default() += 1;
    }

    /// Mark every entry stale, as [`ProbeCache::invalidate`] does one.
    pub(crate) fn invalidate_all(&self) {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut paths = Vec::new();
        for (path, entry) in inner.entries.iter_mut() {
            entry.invalidated = true;
            paths.push(path.clone());
        }
        for path in paths {
            *inner.generations.entry(path).or_default() += 1;
        }
    }
}

fn facts_cache() -> &'static ProbeCache<GitFacts> {
    static CACHE: OnceLock<ProbeCache<GitFacts>> = OnceLock::new();
    CACHE.get_or_init(ProbeCache::new)
}

fn clone_cache() -> &'static ProbeCache<Option<PathBuf>> {
    static CACHE: OnceLock<ProbeCache<Option<PathBuf>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn porcelain_cache() -> &'static ProbeCache<Option<String>> {
    static CACHE: OnceLock<ProbeCache<Option<String>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

#[cfg(not(test))]
fn clock(_path: &Path) -> Instant {
    Instant::now()
}

/// The listing's facts for `worktree`, which has `session` as far as the listing knows, for a
/// listing that asked at `requested`.
pub(crate) fn listing_facts(worktree: &Path, session: Session, requested: Instant) -> GitFacts {
    facts_cache().get_at(
        worktree,
        facts_stamp(worktree),
        clock(worktree),
        Session::trust(session),
        || probe_facts(worktree, requested),
    )
}

/// The clone a worktree belongs to: its common git dir's parent.
pub(crate) fn listing_clone_of(worktree: &Path, requested: Instant) -> Option<PathBuf> {
    clone_cache().get_at(
        worktree,
        clone_stamp(worktree),
        clock(worktree),
        Trust::STAMP,
        || {
            let read = git_requested(
                worktree,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                requested,
            );
            let keep = read != Git::TimedOut;
            let clone = read
                .out()
                .and_then(|text| PathBuf::from(text.trim()).parent().map(Path::to_path_buf));
            (clone, keep)
        },
    )
}

/// `git worktree list --porcelain` for a clone.
pub(crate) fn listing_porcelain(clone: &Path) -> Option<String> {
    porcelain_cache().get_at(
        clone,
        porcelain_stamp(clone),
        clock(clone),
        Trust::STAMP,
        || {
            let read = git(clone, &["worktree", "list", "--porcelain"]);
            let keep = read != Git::TimedOut;
            (read.out(), keep)
        },
    )
}

/// A file under the worktree at `key` ([`cache_key`] of [`worktree_top`]) changed.
pub(crate) fn invalidate_worktree(key: &Path) {
    facts_cache().invalidate(key);
}

/// A worktree was added to or removed from some clone.
pub(crate) fn invalidate_clones() {
    porcelain_cache().invalidate_all();
}

/// Run `work` on every item with at most `limit` running at once.
pub(crate) fn for_each_bounded<T: Sync>(items: &[T], limit: usize, work: impl Fn(&T) + Sync) {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let workers = limit.max(1).min(items.len());
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                match items.get(index) {
                    Some(item) => work(item),
                    None => break,
                }
            });
        }
    });
}

#[cfg(test)]
pub(crate) mod test_hooks {
    //! Lets a test count the git a listing spawns under its own temp dir, and run its worktrees
    //! against a fake git with a short timeout and a gate of their own, without touching any
    //! other test's probes or starving them of slots.
    use super::*;

    struct Override {
        prefix: PathBuf,
        bin: String,
        timeout: Duration,
        gate: &'static Gate,
    }

    static SPAWNS: Mutex<Vec<(PathBuf, String)>> = Mutex::new(Vec::new());
    static SKEWS: Mutex<Vec<(PathBuf, Duration)>> = Mutex::new(Vec::new());
    static OVERRIDES: Mutex<Vec<Override>> = Mutex::new(Vec::new());

    pub(crate) fn record_spawn(dir: &Path, args: &[&str]) {
        SPAWNS
            .lock()
            .unwrap()
            .push((cache_key(dir), args.join(" ")));
    }

    /// The git processes started in a directory under `prefix`, as their arguments.
    pub(crate) fn spawned_under(prefix: &Path) -> Vec<String> {
        let prefix = cache_key(prefix);
        let spawns = SPAWNS.lock().unwrap();
        spawns
            .iter()
            .filter(|(dir, _)| dir.starts_with(&prefix))
            .map(|(_, args)| args.clone())
            .collect()
    }

    /// How many git processes were started in a directory under `prefix`.
    pub(crate) fn spawns_under(prefix: &Path) -> usize {
        spawned_under(prefix).len()
    }

    /// Cache reads under `prefix` see the clock `by` later from now on, so a test can age
    /// entries without waiting.
    pub(crate) fn skew_clock(prefix: &Path, by: Duration) {
        SKEWS.lock().unwrap().push((cache_key(prefix), by));
    }

    pub(super) fn now_for(path: &Path) -> Instant {
        let path = cache_key(path);
        let skews = SKEWS.lock().unwrap();
        let by = skews
            .iter()
            .rev()
            .find(|(prefix, _)| path.starts_with(prefix))
            .map_or(Duration::ZERO, |(_, by)| *by);
        Instant::now() + by
    }

    /// Probes in directories under `prefix` run `bin` with `timeout` from now on, through a
    /// gate of [`LISTING_GIT_SLOTS`] shared only by those probes, so parallel tests neither
    /// starve nor lift each other's peak.
    pub(crate) fn use_fake_git(prefix: &Path, bin: &str, timeout: Duration) {
        OVERRIDES.lock().unwrap().push(Override {
            prefix: cache_key(prefix),
            bin: bin.to_owned(),
            timeout,
            gate: Box::leak(Box::new(Gate::new())),
        });
    }

    /// An executable `sh` script at `path` standing in for git.
    #[cfg(unix)]
    pub(crate) fn script(path: &Path, body: &str) -> String {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path.to_string_lossy().into_owned()
    }

    /// The most children a log of `start` and `end` lines shows running at once.
    #[cfg(unix)]
    pub(crate) fn peak(log: &Path) -> usize {
        let text = std::fs::read_to_string(log).unwrap_or_default();
        let (mut running, mut peak) = (0usize, 0usize);
        for line in text.lines() {
            match line {
                "start" => running += 1,
                "end" => running = running.saturating_sub(1),
                _ => {}
            }
            peak = peak.max(running);
        }
        peak
    }

    pub(super) fn lookup(dir: &Path) -> Option<(String, Duration, &'static Gate)> {
        let dir = cache_key(dir);
        let overrides = OVERRIDES.lock().unwrap();
        overrides
            .iter()
            .find(|o| dir.starts_with(&o.prefix))
            .map(|o| (o.bin.clone(), o.timeout, o.gate))
    }
}

#[cfg(test)]
fn clock(path: &Path) -> Instant {
    test_hooks::now_for(path)
}

#[cfg(test)]
fn reader(dir: &Path) -> (String, Duration, &'static Gate) {
    test_hooks::lookup(dir).unwrap_or_else(|| (super::worktree::git_bin(), PROBE_TIMEOUT, &GATE))
}

#[cfg(all(test, unix))]
mod tests {
    use super::test_hooks::peak;
    use super::*;
    use std::cell::Cell;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// An executable `sh` script in `dir` standing in for git.
    fn fake_git(dir: &Path, body: &str) -> String {
        test_hooks::script(&dir.join("fake-git"), body)
    }

    #[test]
    fn a_probe_runs_with_no_optional_locks_first_and_returns_stdout() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_git(dir.path(), "echo \"$@\"");
        let out = git_with(&bin, dir.path(), &["status", "--porcelain"], PROBE_TIMEOUT);
        assert_eq!(
            out,
            Git::Out("--no-optional-locks status --porcelain\n".into())
        );
    }

    #[test]
    fn a_failing_probe_reports_failed_and_a_missing_git_too() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_git(dir.path(), "echo partial; exit 3");
        assert_eq!(
            git_with(&bin, dir.path(), &["status"], PROBE_TIMEOUT),
            Git::Failed
        );
        let missing = dir.path().join("no-such-git");
        let out = git_with(
            missing.to_str().unwrap(),
            dir.path(),
            &["status"],
            PROBE_TIMEOUT,
        );
        assert_eq!(out, Git::Failed);
    }

    #[test]
    fn output_that_is_not_utf8_still_reads() {
        let dir = tempfile::tempdir().unwrap();
        let bin = fake_git(dir.path(), "printf ' M caf\\351.txt\\n'");
        let out = git_with(&bin, dir.path(), &["status"], PROBE_TIMEOUT).out();
        assert!(out.is_some_and(|text| text.contains("caf")));
    }

    #[test]
    fn a_hanging_probe_is_killed_at_its_timeout_reports_timed_out_and_the_call_returns() {
        let dir = tempfile::tempdir().unwrap();
        let pid_file = dir.path().join("pid");
        // `exec` makes the script's pid the sleeper's, so the recorded pid is the child we kill.
        let bin = fake_git(
            dir.path(),
            &format!("echo $$ > {}; exec sleep 60", pid_file.display()),
        );
        let started = Instant::now();
        let out = git_with(&bin, dir.path(), &["status"], Duration::from_millis(500));
        let took = started.elapsed();
        assert_eq!(out, Git::TimedOut);
        assert!(
            took >= Duration::from_millis(500),
            "returned early: {took:?}"
        );
        assert!(
            took < Duration::from_secs(30),
            "did not stop the child: {took:?}"
        );
        let pid = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .to_owned();
        // `kill -0` fails once the killed child has been reaped.
        let alive = std::process::Command::new("kill")
            .args(["-0", &pid])
            .status()
            .unwrap()
            .success();
        assert!(!alive, "child {pid} still running");
    }

    fn facts(dirty: Option<bool>) -> GitFacts {
        GitFacts {
            branch: Some("main".into()),
            dirty,
            repo_path: None,
        }
    }

    /// A worktree whose `.git` is a directory holding `HEAD` and `index`.
    fn fake_worktree(dir: &Path) -> PathBuf {
        let wt = dir.join("wt");
        std::fs::create_dir_all(wt.join(".git")).unwrap();
        std::fs::write(wt.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(wt.join(".git/index"), "one").unwrap();
        wt
    }

    fn at(wt: &Path) -> Option<u64> {
        facts_stamp(wt)
    }

    /// Reads `wt` through `cache` and counts the probes that actually ran.
    fn read(
        cache: &ProbeCache<GitFacts>,
        wt: &Path,
        now: Instant,
        spawns: &Cell<u32>,
        result: (GitFacts, bool),
    ) -> GitFacts {
        cache.get_at(wt, at(wt), now, LIVE, || {
            spawns.set(spawns.get() + 1);
            result
        })
    }

    /// What a listing asks for a worktree with a live session: aged after a minute.
    const LIVE: Trust = Trust {
        max_age: Some(MAX_AGE),
        settled: false,
    };

    fn clean() -> (GitFacts, bool) {
        (facts(Some(false)), true)
    }

    #[test]
    fn a_listing_with_no_changes_spawns_nothing_after_the_first() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        for _ in 0..5 {
            assert_eq!(read(&cache, &wt, now, &spawns, clean()), facts(Some(false)));
        }
        assert_eq!(spawns.get(), 1);
    }

    #[test]
    fn an_index_change_invalidates_the_entry() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read(&cache, &wt, now, &spawns, clean());
        std::fs::write(wt.join(".git/index"), "a longer index").unwrap();
        read(&cache, &wt, now, &spawns, clean());
        read(&cache, &wt, now, &spawns, clean());
        assert_eq!(spawns.get(), 2);
    }

    #[test]
    fn a_head_change_invalidates_the_entry() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read(&cache, &wt, now, &spawns, clean());
        std::fs::write(wt.join(".git/HEAD"), "ref: refs/heads/feature/other\n").unwrap();
        read(&cache, &wt, now, &spawns, clean());
        assert_eq!(spawns.get(), 2);
    }

    #[test]
    fn a_file_event_invalidates_without_an_index_change() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read(&cache, &wt, now, &spawns, clean());
        cache.invalidate(&cache_key(&wt));
        read(&cache, &wt, now, &spawns, clean());
        assert_eq!(spawns.get(), 2);
    }

    #[test]
    fn a_file_event_under_another_worktree_keeps_the_entry() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read(&cache, &wt, now, &spawns, clean());
        cache.invalidate(&cache_key(&dir.path().join("elsewhere")));
        read(&cache, &wt, now, &spawns, clean());
        assert_eq!(spawns.get(), 1);
    }

    #[test]
    fn an_invalidation_during_a_read_keeps_the_stale_result_out_of_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        cache.get_at(&wt, at(&wt), now, LIVE, || {
            // A file event lands while git is still reading the old state.
            cache.invalidate(&cache_key(&wt));
            clean()
        });
        read(&cache, &wt, now, &spawns, clean());
        assert_eq!(spawns.get(), 1, "the overtaken read was not kept");
    }

    #[test]
    fn an_entry_is_read_again_once_it_is_old() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read(&cache, &wt, now, &spawns, clean());
        read(
            &cache,
            &wt,
            now + MAX_AGE - Duration::from_secs(1),
            &spawns,
            clean(),
        );
        assert_eq!(spawns.get(), 1);
        read(&cache, &wt, now + MAX_AGE, &spawns, clean());
        assert_eq!(spawns.get(), 2);
    }

    #[test]
    fn a_read_that_is_not_kept_is_read_again() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        for _ in 0..2 {
            read(&cache, &wt, now, &spawns, (facts(None), false));
        }
        assert_eq!(spawns.get(), 2);
    }

    #[test]
    fn a_worktree_with_no_gitdir_is_never_kept() {
        let dir = tempfile::tempdir().unwrap();
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        for _ in 0..2 {
            read(&cache, dir.path(), now, &spawns, clean());
        }
        assert_eq!(spawns.get(), 2);
    }

    #[test]
    fn a_linked_worktree_is_stamped_by_the_gitdir_its_dot_git_file_names() {
        let dir = tempfile::tempdir().unwrap();
        let gitdir = dir.path().join("main/.git/worktrees/wt");
        std::fs::create_dir_all(&gitdir).unwrap();
        std::fs::write(gitdir.join("HEAD"), "ref: refs/heads/x\n").unwrap();
        std::fs::write(gitdir.join("index"), "one").unwrap();
        let wt = dir.path().join("wt");
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read(&cache, &wt, now, &spawns, clean());
        read(&cache, &wt, now, &spawns, clean());
        std::fs::write(gitdir.join("index"), "changed index").unwrap();
        read(&cache, &wt, now, &spawns, clean());
        assert_eq!(spawns.get(), 2);
    }

    #[test]
    fn a_clones_worktree_list_is_stamped_by_its_entries_and_their_heads() {
        let dir = tempfile::tempdir().unwrap();
        let clone = dir.path().join("clone");
        let entry = clone.join(".git/worktrees/one");
        std::fs::create_dir_all(&entry).unwrap();
        std::fs::write(clone.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        std::fs::write(entry.join("HEAD"), "ref: refs/heads/a\n").unwrap();
        let before = porcelain_stamp(&clone);
        assert!(before.is_some());
        assert_eq!(porcelain_stamp(&clone), before);
        std::fs::write(entry.join("HEAD"), "ref: refs/heads/another\n").unwrap();
        let after_checkout = porcelain_stamp(&clone);
        assert_ne!(after_checkout, before);
        std::fs::create_dir_all(clone.join(".git/worktrees/two")).unwrap();
        assert_ne!(porcelain_stamp(&clone), after_checkout);
        assert_eq!(porcelain_stamp(&dir.path().join("not-a-clone")), None);
    }

    #[test]
    fn a_file_event_under_a_subfolder_inset_invalidates_the_worktrees_entry() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let inset = wt.join("src/deep");
        std::fs::create_dir_all(&inset).unwrap();
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read(&cache, &wt, now, &spawns, clean());
        // The key the watch builds for an inset opened on a subfolder.
        cache.invalidate(&cache_key(&worktree_top(&inset)));
        read(&cache, &wt, now, &spawns, clean());
        assert_eq!(spawns.get(), 2);
    }

    /// Reads `wt` through `cache` as `trust` says, counting the probes that ran.
    fn read_as(
        cache: &ProbeCache<GitFacts>,
        wt: &Path,
        now: Instant,
        trust: Trust,
        spawns: &Cell<u32>,
        result: (GitFacts, bool),
    ) -> GitFacts {
        cache.get_at(wt, at(wt), now, trust, || {
            spawns.set(spawns.get() + 1);
            result
        })
    }

    #[test]
    fn a_stamp_only_read_keeps_an_entry_while_its_stamp_holds() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read_as(&cache, &wt, now, Trust::STAMP, &spawns, clean());
        let later = now + Duration::from_secs(24 * 3600);
        read_as(&cache, &wt, later, Trust::STAMP, &spawns, clean());
        assert_eq!(spawns.get(), 1);
    }

    #[test]
    fn an_idle_worktree_is_not_aged_and_a_live_one_is() {
        let dir = tempfile::tempdir().unwrap();
        let (idle, live) = (dir.path().join("idle"), dir.path().join("live"));
        let (idle, live) = (fake_worktree(&idle), fake_worktree(&live));
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        let (idle_trust, live_trust) = (Session::Idle.trust(), Session::Live.trust());
        for minute in 0..11 {
            let at = now + Duration::from_secs(60 * minute);
            read_as(&cache, &idle, at, idle_trust, &spawns, clean());
            read_as(&cache, &live, at, live_trust, &spawns, clean());
        }
        assert_eq!(spawns.get(), 1 + 11);
    }

    #[test]
    fn unknown_liveness_is_not_aged_but_is_read_once_more_when_known_idle() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        for minute in 0..11 {
            let at = now + Duration::from_secs(60 * minute);
            read_as(&cache, &wt, at, Session::Unknown.trust(), &spawns, clean());
        }
        assert_eq!(spawns.get(), 1, "unknown liveness aged the entry");
        let known = now + Duration::from_secs(60 * 11);
        let idle = Session::Idle.trust();
        read_as(&cache, &wt, known, idle, &spawns, clean());
        assert_eq!(spawns.get(), 2, "the first known idle read reads again");
        read_as(
            &cache,
            &wt,
            known + Duration::from_secs(3600),
            idle,
            &spawns,
            clean(),
        );
        assert_eq!(spawns.get(), 2, "and then holds");
    }

    #[test]
    fn a_live_worktree_that_goes_idle_is_read_once_more() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read_as(&cache, &wt, now, Session::Live.trust(), &spawns, clean());
        // Within the live age, but the session has ended: its last edits are read.
        let idle = Session::Idle.trust();
        let soon = now + Duration::from_secs(5);
        let dirty = (facts(Some(true)), true);
        assert_eq!(
            read_as(&cache, &wt, soon, idle, &spawns, dirty),
            facts(Some(true))
        );
        let later = now + Duration::from_secs(600);
        read_as(&cache, &wt, later, idle, &spawns, clean());
        assert_eq!(spawns.get(), 2);
    }

    #[test]
    fn a_read_that_is_not_kept_returns_the_last_kept_value() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let (cache, spawns, now) = (ProbeCache::new(), Cell::new(0), Instant::now());
        read(&cache, &wt, now, &spawns, (facts(Some(true)), true));
        // A file event, then a read that misses its deadline: the row keeps what was known.
        cache.invalidate(&cache_key(&wt));
        let missed = read(&cache, &wt, now, &spawns, (facts(None), false));
        assert_eq!(missed, facts(Some(true)));
        // A changed stamp, and the same.
        std::fs::write(wt.join(".git/index"), "a longer index").unwrap();
        let missed = read(&cache, &wt, now, &spawns, (facts(None), false));
        assert_eq!(missed, facts(Some(true)));
        // Nothing was kept, so the next read tries again.
        read(&cache, &wt, now, &spawns, clean());
        assert_eq!(spawns.get(), 4);
        // With no kept value at all, a missed read is unknown.
        let other = fake_worktree(&dir.path().join("other"));
        assert_eq!(
            read(&cache, &other, now, &spawns, (facts(None), false)),
            facts(None)
        );
    }

    /// A status that hangs costs one deadline: no `rev-parse` follows it, and the worktree is
    /// marked hung until a read there answers in time.
    #[test]
    fn a_status_that_hangs_ends_the_read_and_marks_the_worktree_until_one_answers() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let bin = fake_git(dir.path(), "exec sleep 60");
        test_hooks::use_fake_git(dir.path(), &bin, Duration::from_millis(300));

        let started = Instant::now();
        let facts = listing_facts(&wt, Session::Idle, Instant::now());
        assert!(started.elapsed() < Duration::from_secs(2), "waited twice");
        assert_eq!(
            facts,
            GitFacts {
                branch: None,
                dirty: None,
                repo_path: None,
            }
        );
        assert_eq!(test_hooks::spawned_under(&wt), vec![STATUS_ARGS.join(" ")]);
        assert!(last_hung_try(&wt).is_some());

        fake_git(dir.path(), "echo");
        assert_eq!(
            listing_facts(&wt, Session::Idle, Instant::now()).dirty,
            Some(false)
        );
        assert!(
            last_hung_try(&wt).is_none(),
            "a read that answered left the mark"
        );
    }

    /// A fake git that logs `start` and `end` around a sleep of `secs`, then prints nothing.
    fn logging_git(dir: &Path, log: &Path, secs: &str) -> String {
        fake_git(
            dir,
            &format!(
                "echo start >> {log}; sleep {secs}; echo end >> {log}",
                log = log.display()
            ),
        )
    }

    #[test]
    fn the_gate_runs_no_more_than_its_slots_at_once_and_fills_them() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("log");
        let bin = logging_git(dir.path(), &log, "0.2");
        let gate = Gate::new();
        let requested = Instant::now();
        std::thread::scope(|scope| {
            for _ in 0..12 {
                scope.spawn(|| {
                    let out = git_through(
                        &gate,
                        &bin,
                        dir.path(),
                        &["status"],
                        requested,
                        Duration::from_secs(10),
                    );
                    assert_eq!(out, Git::Out(String::new()));
                });
            }
        });
        assert_eq!(peak(&log), LISTING_GIT_SLOTS);
    }

    #[test]
    fn a_read_still_waiting_at_its_deadline_gives_up_without_spawning_and_hung_slots_come_back() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("log");
        let hang = fake_git(
            dir.path(),
            &format!("echo start >> {}; exec sleep 60", log.display()),
        );
        let gate = Gate::new();
        let timeout = Duration::from_millis(500);
        let requested = Instant::now();
        let outs: Vec<Git> = std::thread::scope(|scope| {
            let reads: Vec<_> = (0..LISTING_GIT_SLOTS * 3)
                .map(|_| {
                    scope.spawn(|| {
                        git_through(&gate, &hang, dir.path(), &["status"], requested, timeout)
                    })
                })
                .collect();
            reads.into_iter().map(|r| r.join().unwrap()).collect()
        });
        let took = requested.elapsed();
        assert!(outs.iter().all(|out| *out == Git::TimedOut));
        assert!(
            took < Duration::from_secs(5),
            "waited past the deadline: {took:?}"
        );
        let started = std::fs::read_to_string(&log).unwrap().lines().count();
        assert_eq!(
            started, LISTING_GIT_SLOTS,
            "a read spawned after its deadline"
        );
        // Every slot came back: a new read starts at once.
        let ok_dir = dir.path().join("ok");
        std::fs::create_dir_all(&ok_dir).unwrap();
        let ok = fake_git(&ok_dir, "true");
        let out = git_through(&gate, &ok, dir.path(), &["status"], Instant::now(), timeout);
        assert_eq!(out, Git::Out(String::new()));
    }

    #[test]
    fn reads_queued_behind_healthy_reads_wait_past_their_first_deadline() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("log");
        // Each read takes 0.2 s; 16 of them at 4 at a time take about 0.8 s, past a 0.5 s
        // deadline, and every one still runs because reads keep coming back.
        let bin = logging_git(dir.path(), &log, "0.2");
        let gate = Gate::new();
        let requested = Instant::now();
        let outs: Vec<Git> = std::thread::scope(|scope| {
            let reads: Vec<_> = (0..16)
                .map(|_| {
                    scope.spawn(|| {
                        git_through(
                            &gate,
                            &bin,
                            dir.path(),
                            &["status"],
                            requested,
                            Duration::from_millis(500),
                        )
                    })
                })
                .collect();
            reads.into_iter().map(|r| r.join().unwrap()).collect()
        });
        assert!(
            outs.iter().all(|out| *out == Git::Out(String::new())),
            "a healthy queue was cut: {outs:?}"
        );
    }

    #[test]
    fn two_concurrent_reads_of_one_path_share_one_probe() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let cache = ProbeCache::new();
        let probes = AtomicUsize::new(0);
        let started = std::sync::atomic::AtomicBool::new(false);
        let stamp = facts_stamp(&wt);
        let now = Instant::now();
        let (first, second) = std::thread::scope(|scope| {
            let leader = scope.spawn(|| {
                cache.get_at(&wt, stamp, now, LIVE, || {
                    probes.fetch_add(1, Ordering::SeqCst);
                    started.store(true, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(200));
                    clean()
                })
            });
            // The second reader arrives while the first is still reading.
            while !started.load(Ordering::SeqCst) {
                std::thread::yield_now();
            }
            let follower = scope.spawn(|| {
                cache.get_at(&wt, stamp, now, LIVE, || {
                    probes.fetch_add(1, Ordering::SeqCst);
                    clean()
                })
            });
            (leader.join().unwrap(), follower.join().unwrap())
        });
        assert_eq!(probes.load(Ordering::SeqCst), 1);
        assert_eq!(first, second);
    }

    /// Blocks until `count` readers wait on the read of `path` in flight, so a test's leader
    /// ends its read only once its followers are known to be waiting on it.
    fn until_waiting<V>(cache: &ProbeCache<V>, path: &Path, count: usize) {
        let key = cache_key(path);
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let waiting = cache
                .inner
                .lock()
                .unwrap()
                .in_flight
                .get(&key)
                .map_or(0, |flight| flight.waiters);
            if waiting >= count {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "only {waiting} of {count} came to wait"
            );
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn waiters_take_the_read_they_waited_for_even_when_it_was_not_kept() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let cache = ProbeCache::new();
        let probes = AtomicUsize::new(0);
        let started = std::sync::atomic::AtomicBool::new(false);
        let stamp = facts_stamp(&wt);
        let now = Instant::now();
        let follow = || {
            cache.get_at(&wt, stamp, now, LIVE, || {
                probes.fetch_add(1, Ordering::SeqCst);
                clean()
            })
        };
        let (first, second, third) = std::thread::scope(|scope| {
            // A read that timed out: unknown, and not kept.
            let leader = scope.spawn(|| {
                cache.get_at(&wt, stamp, now, LIVE, || {
                    probes.fetch_add(1, Ordering::SeqCst);
                    started.store(true, Ordering::SeqCst);
                    until_waiting(&cache, &wt, 2);
                    (facts(None), false)
                })
            });
            while !started.load(Ordering::SeqCst) {
                std::thread::yield_now();
            }
            let (one, two) = (scope.spawn(follow), scope.spawn(follow));
            (
                leader.join().unwrap(),
                one.join().unwrap(),
                two.join().unwrap(),
            )
        });
        assert_eq!(
            probes.load(Ordering::SeqCst),
            1,
            "the waiters did not read again"
        );
        assert_eq!((second, third), (first.clone(), first));
        // Shared, not kept: the next read probes.
        follow();
        assert_eq!(probes.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_read_an_invalidation_overtook_is_not_handed_to_its_waiters() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let cache = ProbeCache::new();
        let probes = AtomicUsize::new(0);
        let started = std::sync::atomic::AtomicBool::new(false);
        let stamp = facts_stamp(&wt);
        let now = Instant::now();
        let followed = std::thread::scope(|scope| {
            let leader = scope.spawn(|| {
                cache.get_at(&wt, stamp, now, LIVE, || {
                    probes.fetch_add(1, Ordering::SeqCst);
                    started.store(true, Ordering::SeqCst);
                    until_waiting(&cache, &wt, 1);
                    // A file event lands while git is still reading the old state.
                    cache.invalidate(&cache_key(&wt));
                    clean()
                })
            });
            while !started.load(Ordering::SeqCst) {
                std::thread::yield_now();
            }
            let follower = scope.spawn(|| {
                cache.get_at(&wt, stamp, now, LIVE, || {
                    probes.fetch_add(1, Ordering::SeqCst);
                    (facts(Some(true)), true)
                })
            });
            leader.join().unwrap();
            follower.join().unwrap()
        });
        assert_eq!(probes.load(Ordering::SeqCst), 2);
        assert_eq!(followed, facts(Some(true)), "the waiter read the new state");
    }

    #[test]
    fn the_top_level_is_the_nearest_ancestor_with_a_dot_git() {
        let dir = tempfile::tempdir().unwrap();
        let wt = fake_worktree(dir.path());
        let sub = wt.join("src/deep");
        std::fs::create_dir_all(&sub).unwrap();
        assert_eq!(worktree_top(&sub), wt);
        assert_eq!(worktree_top(&wt), wt);
    }

    #[test]
    fn work_runs_for_every_item_with_no_more_than_the_limit_at_once() {
        let items: Vec<u32> = (0..24).collect();
        let (running, peak, done) = (
            AtomicUsize::new(0),
            AtomicUsize::new(0),
            AtomicUsize::new(0),
        );
        for_each_bounded(&items, 4, |_| {
            let now = running.fetch_add(1, Ordering::SeqCst) + 1;
            peak.fetch_max(now, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(10));
            running.fetch_sub(1, Ordering::SeqCst);
            done.fetch_add(1, Ordering::SeqCst);
        });
        assert_eq!(done.load(Ordering::SeqCst), 24);
        assert!(peak.load(Ordering::SeqCst) <= 4);
    }
}
