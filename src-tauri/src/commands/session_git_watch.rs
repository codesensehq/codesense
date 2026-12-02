// SPDX-License-Identifier: MIT
//! Local terminals' captions follow their checkout's git state, so a stage, commit, switch,
//! pull or rebase made from another terminal reaches an idle shell's caption at once, with
//! no prompt mark and no poll.
//!
//! A local session's caption read ([`super::pty_backend::caption_session_prompt`]) reports
//! its cwd; the checkout it is in is watched through the shared [`GitWatches`] layer, one
//! subscription per worktree whatever the number of sessions in it. A worktree's own `HEAD`,
//! index and merge state reach only it; a branch moving in the shared dir reaches every
//! worktree of the repo. Each settled burst emits one [`SESSION_GIT_MOVED_EVENT`] naming the
//! sessions there, and the caption store reads those again.
//!
//! The host caches a path's `git status` for [`CACHE_TTL`], in the session server's process
//! for a sidecar session, out of the app's reach. So a move within that time of a member's
//! last read is emitted only once that read's cache entry has expired: the read the event
//! causes is never answered from before the move.
//!
//! A session leaves its checkout when it ends ([`release_session`], from the terminal
//! sink's settle of its exit), when a read finds it in another checkout, and when a read
//! finds it outside any. Remote Machines' sessions are never registered: the app cannot
//! watch another Machine's filesystem, so their captions keep the mark and backstop reads.
//! Edits, deletes and new files that are not staged write nothing under `.git`; the
//! caption's on-screen backstop shows those.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use codesense_pty_core::git_prompt::CACHE_TTL;
use serde::Serialize;

use super::context_git_watch::{
    app_git_watches, ContextGitMoved, GitDirs, GitMoveKind, GitSubscriber, GitWatchId, GitWatches,
    MoveCoalescer, MoveSink, ALL_KINDS, MAX_GATHER, QUIET,
};
use crate::content_engine::{Dispatcher, Watcher as ContentWatcher};

/// Emitted once per settled burst of git activity in a local session's checkout.
pub const SESSION_GIT_MOVED_EVENT: &str = "session-git-moved";

/// The payload of [`SESSION_GIT_MOVED_EVENT`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGitMoved {
    /// The worktree's canonical root.
    pub repo_path: String,
    /// Every kind seen in the burst, sorted.
    pub kinds: Vec<GitMoveKind>,
    /// The local sessions whose cwd is in that worktree, sorted.
    pub session_ids: Vec<String>,
}

/// The checkout a cwd is in: its canonical working root and where it keeps its git state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Checkout {
    pub root: PathBuf,
    pub dirs: GitDirs,
}

impl Checkout {
    /// `None` outside any repo, or in a bare one (no working tree to caption).
    pub(crate) fn of(cwd: &Path) -> Option<Self> {
        let repo = git2::Repository::discover(cwd).ok()?;
        let root = std::fs::canonicalize(repo.workdir()?).ok()?;
        let dirs = GitDirs::resolve(&root)?;
        Some(Self { root, dirs })
    }
}

/// Attaching a worktree's watch: the app's is [`LayerWatch`], tests' a fake.
pub(crate) trait CheckoutWatch {
    /// Watch `checkout`; `None` while the app's watcher has not started.
    fn attach(&mut self, checkout: &Checkout) -> Option<GitWatchId>;
    /// Make sure `checkout`, already attached, is watched: a restarted watcher lost it.
    fn rewatch(&mut self, checkout: &Checkout);
    fn detach(&mut self, id: GitWatchId);
}

#[derive(Debug)]
struct Worktree {
    root: PathBuf,
    watch: GitWatchId,
    /// Each member and when its latest caption read returned.
    members: BTreeMap<String, Instant>,
}

/// Which worktree each local session's cwd is in, keyed on the repo's common git dir and
/// then the worktree's own git dir.
#[derive(Debug, Default)]
pub(crate) struct SessionCheckouts {
    repos: BTreeMap<PathBuf, BTreeMap<PathBuf, Worktree>>,
    /// Each followed session's repo common dir and worktree git dir.
    followed: HashMap<String, (PathBuf, PathBuf)>,
}

impl SessionCheckouts {
    /// A caption read of `session` returned at `at` with its cwd in `checkout` (`None`:
    /// outside any). Joins that worktree, leaving another one it was in; outside any, leaves.
    /// A worktree is watched while it has a member, and each read watches it again (the
    /// watcher dedupes) so a restarted watcher gets it back; while nothing can be watched,
    /// nothing is recorded, so the next read tries again.
    pub(crate) fn track(
        &mut self,
        watch: &mut dyn CheckoutWatch,
        session: &str,
        checkout: Option<&Checkout>,
        at: Instant,
    ) {
        let Some(checkout) = checkout else {
            self.release(watch, session);
            return;
        };
        let key = (
            checkout.dirs.common_dir.clone(),
            checkout.dirs.git_dir.clone(),
        );
        if self.followed.get(session) != Some(&key) {
            self.release(watch, session);
        }
        if let Some(worktree) = self
            .repos
            .get_mut(&key.0)
            .and_then(|worktrees| worktrees.get_mut(&key.1))
        {
            watch.rewatch(checkout);
            worktree.members.insert(session.to_string(), at);
        } else {
            let Some(id) = watch.attach(checkout) else {
                return;
            };
            self.repos.entry(key.0.clone()).or_default().insert(
                key.1.clone(),
                Worktree {
                    root: checkout.root.clone(),
                    watch: id,
                    members: BTreeMap::from([(session.to_string(), at)]),
                },
            );
        }
        self.followed.insert(session.to_string(), key);
    }

    /// `session` leaves its worktree; the last member out detaches its watch. Idempotent.
    pub(crate) fn release(&mut self, watch: &mut dyn CheckoutWatch, session: &str) {
        let Some((common, git_dir)) = self.followed.remove(session) else {
            return;
        };
        let Some(worktrees) = self.repos.get_mut(&common) else {
            return;
        };
        if let Some(worktree) = worktrees.get_mut(&git_dir) {
            worktree.members.remove(session);
            if worktree.members.is_empty() {
                let id = worktree.watch;
                worktrees.remove(&git_dir);
                watch.detach(id);
            }
        }
        if worktrees.is_empty() {
            self.repos.remove(&common);
        }
    }

    pub(crate) fn contains(&self, session: &str) -> bool {
        self.followed.contains_key(session)
    }

    /// The members of the worktree at `root` and when the latest of their reads returned.
    fn members(&self, root: &str) -> Option<(Vec<String>, Instant)> {
        let worktree = self
            .repos
            .values()
            .flat_map(BTreeMap::values)
            .find(|worktree| worktree.root.to_string_lossy() == root)?;
        let last = *worktree.members.values().max()?;
        Some((worktree.members.keys().cloned().collect(), last))
    }

    /// Every watched worktree's root with its members.
    #[cfg(test)]
    pub(crate) fn worktrees(&self) -> Vec<(PathBuf, Vec<String>)> {
        self.repos
            .values()
            .flat_map(BTreeMap::values)
            .map(|w| (w.root.clone(), w.members.keys().cloned().collect()))
            .collect()
    }
}

/// How long a settled move waits before it is emitted, so the read it causes is not answered
/// from a cache entry made before it: until the latest member read's entry has expired.
pub(crate) fn emit_delay(now: Instant, last_read: Instant, ttl: Duration) -> Duration {
    (last_read + ttl).saturating_duration_since(now)
}

/// The session coalescer's sink: names the worktree's members, waits out [`emit_delay`] (a
/// read that returns meanwhile pushes it on) and hands the event to `emit`. A worktree with
/// no member left emits nothing. Runs on the coalescer's own thread, so waiting blocks no one.
pub(crate) fn session_sink(
    registry: Arc<Mutex<SessionCheckouts>>,
    emit: Arc<dyn Fn(SessionGitMoved) + Send + Sync>,
) -> MoveSink {
    Arc::new(move |moved: ContextGitMoved| loop {
        let (session_ids, wait) = {
            let registry = registry.lock().unwrap_or_else(|e| e.into_inner());
            let Some((session_ids, last)) = registry.members(&moved.repo_path) else {
                return;
            };
            (session_ids, emit_delay(Instant::now(), last, CACHE_TTL))
        };
        if wait.is_zero() {
            emit(SessionGitMoved {
                repo_path: moved.repo_path,
                kinds: moved.kinds,
                session_ids,
            });
            return;
        }
        std::thread::sleep(wait);
    })
}

/// A worktree's subscriber: a change that means something to it is noted for its root; a
/// dropped-events signal notes every kind.
fn checkout_subscriber(checkout: &Checkout, coalescer: &Arc<MoveCoalescer>) -> GitSubscriber {
    let root = checkout.root.to_string_lossy().into_owned();
    let on_path = {
        let (dirs, coalescer, root) = (checkout.dirs.clone(), Arc::clone(coalescer), root.clone());
        Arc::new(move |path: &Path| {
            if let Some(kind) = dirs.classify_own(path) {
                coalescer.note(&root, &[kind]);
            }
        })
    };
    let on_rescan = {
        let coalescer = Arc::clone(coalescer);
        Arc::new(move || coalescer.note(&root, &ALL_KINDS))
    };
    GitSubscriber {
        on_path,
        on_rescan,
        keeps_paths: false,
    }
}

/// Worktree watches through the shared git watch layer.
pub(crate) struct LayerWatch<'a> {
    pub watches: &'a GitWatches,
    /// `None` while the app's watcher has not started.
    pub watcher: Option<&'a ContentWatcher>,
    pub dispatcher: &'a Dispatcher,
    pub coalescer: &'a Arc<MoveCoalescer>,
}

impl CheckoutWatch for LayerWatch<'_> {
    fn attach(&mut self, checkout: &Checkout) -> Option<GitWatchId> {
        let watcher = self.watcher?;
        Some(self.watches.attach(
            watcher,
            self.dispatcher,
            &checkout.dirs,
            checkout_subscriber(checkout, self.coalescer),
        ))
    }

    fn rewatch(&mut self, checkout: &Checkout) {
        if let Some(watcher) = self.watcher {
            GitWatches::rewatch(watcher, &checkout.dirs);
        }
    }

    fn detach(&mut self, id: GitWatchId) {
        self.watches.detach(self.watcher, self.dispatcher, id);
    }
}

/// The app's registry of local sessions' checkouts.
fn app_sessions() -> &'static Arc<Mutex<SessionCheckouts>> {
    static SESSIONS: LazyLock<Arc<Mutex<SessionCheckouts>>> = LazyLock::new(Arc::default);
    &SESSIONS
}

/// The app's session coalescer, emitting [`SESSION_GIT_MOVED_EVENT`] on `app`. Never the
/// context repo's: each event has its own.
fn session_coalescer<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Arc<MoveCoalescer> {
    let build = || {
        let app = app.clone();
        let emit = Arc::new(move |moved: SessionGitMoved| {
            use tauri::Emitter;
            if let Err(e) = app.emit(SESSION_GIT_MOVED_EVENT, &moved) {
                log::warn!(target: "watch", "emit {SESSION_GIT_MOVED_EVENT} failed: {e}");
            }
        });
        Arc::new(MoveCoalescer::new(
            QUIET,
            MAX_GATHER,
            session_sink(Arc::clone(app_sessions()), emit),
        ))
    };
    // Tests build many mock apps: a process-wide coalescer would keep emitting on the first.
    #[cfg(test)]
    {
        build()
    }
    #[cfg(not(test))]
    {
        static COALESCER: std::sync::OnceLock<Arc<MoveCoalescer>> = std::sync::OnceLock::new();
        Arc::clone(COALESCER.get_or_init(build))
    }
}

fn with_app_watch<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    act: impl FnOnce(&mut SessionCheckouts, &mut LayerWatch<'_>),
) {
    use tauri::Manager;
    let Some(state) = app.try_state::<super::watch::WatcherState>() else {
        return;
    };
    let watcher = state.watcher_handle();
    let coalescer = session_coalescer(app);
    let mut watch = LayerWatch {
        watches: app_git_watches(),
        watcher: watcher.as_deref(),
        dispatcher: &state.dispatcher,
        coalescer: &coalescer,
    };
    let mut sessions = app_sessions().lock().unwrap_or_else(|e| e.into_inner());
    act(&mut sessions, &mut watch);
}

/// A local session's caption read returned with `cwd`: follow the checkout it is in.
pub(crate) fn note_caption_read<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: &str,
    cwd: &Path,
) {
    let at = Instant::now();
    let checkout = Checkout::of(cwd);
    with_app_watch(app, |sessions, watch| {
        sessions.track(watch, session, checkout.as_ref(), at);
    });
    // A read in flight when its session was removed can land after that session's release:
    // let it go again. The host forgets a session before its release runs, so whichever of the
    // two comes second sees it gone. A host that can't be asked keeps the watch.
    if Option::is_some(&checkout)
        && matches!(
            super::pty_backend::has_session(app, session),
            super::pty_backend::Liveness::Known(false)
        )
    {
        release_session(app, session);
    }
}

/// A session ended: it leaves its checkout. Idempotent, and a no-op for a session never
/// registered (a remote one, or one whose caption never read).
pub(crate) fn release_session<R: tauri::Runtime>(app: &tauri::AppHandle<R>, session: &str) {
    if !app_sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(session)
    {
        return;
    }
    with_app_watch(app, |sessions, watch| sessions.release(watch, session));
}

/// Whether the app's registry follows `session`'s checkout.
#[cfg(test)]
pub(crate) fn app_follows(session: &str) -> bool {
    app_sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(session)
}

#[cfg(test)]
#[path = "session_git_watch_tests.rs"]
mod tests;
