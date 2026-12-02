// SPDX-License-Identifier: MIT
use std::process::Command;
use std::sync::mpsc;

use super::*;
use crate::commands::context_git_watch::MoveCoalescer;
use crate::content_engine::WatchSetup;

fn git(dir: &Path, args: &[&str]) {
    let ran = Command::new("git")
        .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
        .args([
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "maintenance.auto=false",
            "-c",
            "gc.auto=0",
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .expect("run git");
    assert!(ran.status.success(), "git {args:?}: {ran:?}");
}

/// A repo with one commit on `main`, its root canonical.
fn repo() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::TempDir::new().unwrap();
    let root = std::fs::canonicalize(tmp.path()).unwrap();
    git(&root, &["init", "-q", "-b", "main"]);
    std::fs::create_dir_all(root.join("sub/deeper")).unwrap();
    std::fs::write(root.join("a.md"), "one\n").unwrap();
    git(&root, &["add", "a.md"]);
    git(&root, &["commit", "-q", "-m", "first"]);
    (tmp, root)
}

/// `main` plus a linked worktree of it on `side`; the linked one is removed on drop.
struct Linked {
    _tmp: tempfile::TempDir,
    main: PathBuf,
    linked: PathBuf,
}

impl Drop for Linked {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.linked);
    }
}

fn linked() -> Linked {
    let (tmp, main) = repo();
    let linked = main.with_file_name(format!(
        "{}-linked",
        main.file_name().unwrap().to_string_lossy()
    ));
    git(
        &main,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "side",
            &linked.to_string_lossy(),
        ],
    );
    let linked = std::fs::canonicalize(linked).unwrap();
    Linked {
        _tmp: tmp,
        main,
        linked,
    }
}

/// Attach calls recorded, no watcher; `ready: false` plays a watcher not started yet.
#[derive(Default)]
struct FakeWatch {
    ready: bool,
    next: u64,
    attached: BTreeMap<u64, PathBuf>,
    rewatched: Vec<PathBuf>,
    detached: Vec<PathBuf>,
}

impl FakeWatch {
    fn ready() -> Self {
        Self {
            ready: true,
            ..Self::default()
        }
    }

    fn roots(&self) -> Vec<PathBuf> {
        self.attached.values().cloned().collect()
    }
}

impl CheckoutWatch for FakeWatch {
    fn attach(&mut self, checkout: &Checkout) -> Option<GitWatchId> {
        if !self.ready {
            return None;
        }
        self.next += 1;
        self.attached.insert(self.next, checkout.root.clone());
        Some(GitWatchId::for_test(self.next))
    }

    fn rewatch(&mut self, checkout: &Checkout) {
        self.rewatched.push(checkout.root.clone());
    }

    fn detach(&mut self, id: GitWatchId) {
        let root = self
            .attached
            .iter()
            .find(|(n, _)| GitWatchId::for_test(**n) == id)
            .map(|(n, root)| (*n, root.clone()));
        let (n, root) = root.expect("detach of an attached watch");
        self.attached.remove(&n);
        self.detached.push(root);
    }
}

fn track(sessions: &mut SessionCheckouts, watch: &mut FakeWatch, session: &str, cwd: &Path) {
    let checkout = Checkout::of(cwd);
    sessions.track(watch, session, checkout.as_ref(), Instant::now());
}

#[test]
fn a_cwd_in_a_subfolder_resolves_to_the_worktree_root() {
    let (_tmp, root) = repo();
    let checkout = Checkout::of(&root.join("sub/deeper")).unwrap();
    assert_eq!(checkout.root, root);
    assert_eq!(checkout.dirs.git_dir, root.join(".git"));
    assert!(Checkout::of(&std::env::temp_dir().join("no-such-dir-here")).is_none());
}

#[test]
fn sessions_in_one_checkout_share_one_watch_until_the_last_ends() {
    let (_tmp, root) = repo();
    let mut sessions = SessionCheckouts::default();
    let mut watch = FakeWatch::ready();
    track(&mut sessions, &mut watch, "a", &root);
    track(&mut sessions, &mut watch, "b", &root.join("sub"));
    track(&mut sessions, &mut watch, "a", &root.join("sub/deeper"));
    assert_eq!(watch.roots(), vec![root.clone()]);
    assert_eq!(
        sessions.worktrees(),
        vec![(root.clone(), vec!["a".to_string(), "b".to_string()])]
    );

    sessions.release(&mut watch, "a");
    assert_eq!(watch.roots(), vec![root.clone()]);
    sessions.release(&mut watch, "a");
    sessions.release(&mut watch, "never-registered");
    sessions.release(&mut watch, "b");
    assert!(watch.roots().is_empty());
    assert_eq!(watch.detached, vec![root]);
    assert!(sessions.worktrees().is_empty());
}

#[test]
fn a_cd_to_another_repo_moves_the_session_and_a_cd_out_releases_it() {
    let (_one, first) = repo();
    let (_two, second) = repo();
    let mut sessions = SessionCheckouts::default();
    let mut watch = FakeWatch::ready();
    track(&mut sessions, &mut watch, "a", &first);
    track(&mut sessions, &mut watch, "a", &second.join("sub"));
    assert_eq!(watch.roots(), vec![second.clone()]);
    assert_eq!(watch.detached, vec![first]);
    assert_eq!(
        sessions.worktrees(),
        vec![(second.clone(), vec!["a".to_string()])]
    );

    let outside = tempfile::TempDir::new().unwrap();
    track(&mut sessions, &mut watch, "a", outside.path());
    assert!(watch.roots().is_empty());
    assert!(!sessions.contains("a"));
}

#[test]
fn a_read_before_the_watcher_starts_records_nothing_and_the_next_attaches() {
    let (_tmp, root) = repo();
    let mut sessions = SessionCheckouts::default();
    let mut watch = FakeWatch::default();
    track(&mut sessions, &mut watch, "a", &root);
    assert!(!sessions.contains("a"));
    assert!(sessions.worktrees().is_empty());

    watch.ready = true;
    track(&mut sessions, &mut watch, "a", &root);
    assert!(sessions.contains("a"));
    assert_eq!(watch.roots(), vec![root]);
}

#[test]
fn linked_worktrees_are_watched_apart() {
    let repos = linked();
    let mut sessions = SessionCheckouts::default();
    let mut watch = FakeWatch::ready();
    track(&mut sessions, &mut watch, "main", &repos.main);
    track(&mut sessions, &mut watch, "side", &repos.linked);
    assert_eq!(
        watch.roots(),
        vec![repos.main.clone(), repos.linked.clone()]
    );
    sessions.release(&mut watch, "side");
    assert_eq!(watch.roots(), vec![repos.main.clone()]);
}

#[test]
fn the_emit_waits_out_the_latest_reads_cache_entry() {
    let read = Instant::now();
    // A move half a second after a read settles 300 ms later: it waits until the read's
    // entry has expired.
    let settled = read + Duration::from_millis(800);
    assert_eq!(
        emit_delay(settled, read, CACHE_TTL),
        Duration::from_millis(700)
    );
    assert_eq!(
        settled + emit_delay(settled, read, CACHE_TTL),
        read + CACHE_TTL
    );
    // No read in the window: emitted when it settles.
    assert_eq!(
        emit_delay(read + CACHE_TTL + Duration::from_millis(1), read, CACHE_TTL),
        Duration::ZERO
    );
}

type Emitted = mpsc::Receiver<(Instant, SessionGitMoved)>;

fn sink_into(registry: &Arc<Mutex<SessionCheckouts>>) -> (MoveSink, Emitted) {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let sink = session_sink(
        Arc::clone(registry),
        Arc::new(move |moved| {
            let _ = tx.lock().unwrap().send((Instant::now(), moved));
        }),
    );
    (sink, rx)
}

#[test]
fn a_move_right_after_a_read_is_emitted_once_that_read_is_stale() {
    let (_tmp, root) = repo();
    let registry = Arc::new(Mutex::new(SessionCheckouts::default()));
    let read = Instant::now();
    registry.lock().unwrap().track(
        &mut FakeWatch::ready(),
        "a",
        Checkout::of(&root).as_ref(),
        read,
    );
    let (sink, rx) = sink_into(&registry);
    let repo_path = root.to_string_lossy().into_owned();
    sink(ContextGitMoved {
        repo_path: repo_path.clone(),
        kinds: vec![GitMoveKind::Index],
    });
    let (at, moved) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(
        at >= read + CACHE_TTL,
        "emitted {:?} after the read",
        at - read
    );
    assert_eq!(
        moved,
        SessionGitMoved {
            repo_path,
            kinds: vec![GitMoveKind::Index],
            session_ids: vec!["a".to_string()],
        }
    );
}

#[test]
fn a_worktree_with_no_member_left_emits_nothing() {
    let registry = Arc::new(Mutex::new(SessionCheckouts::default()));
    let (sink, rx) = sink_into(&registry);
    sink(ContextGitMoved {
        repo_path: "/nowhere".into(),
        kinds: vec![GitMoveKind::Head],
    });
    assert!(rx.try_recv().is_err());
}

/// The app's wiring without the app: the shared layer, a real dispatcher and the session
/// coalescer and sink, with the kernel's part played by dispatching the changed paths.
struct Rig {
    dispatcher: Arc<Dispatcher>,
    watcher: ContentWatcher,
    watches: GitWatches,
    coalescer: Arc<MoveCoalescer>,
    registry: Arc<Mutex<SessionCheckouts>>,
    rx: Emitted,
}

impl Rig {
    fn new() -> Self {
        let dispatcher = Arc::new(Dispatcher::new(50, 1_000, 60_000, 500));
        let watcher =
            ContentWatcher::new(WatchSetup { dirs: vec![] }, Arc::clone(&dispatcher)).unwrap();
        let registry = Arc::new(Mutex::new(SessionCheckouts::default()));
        let (sink, rx) = sink_into(&registry);
        Self {
            dispatcher,
            watcher,
            watches: GitWatches::default(),
            coalescer: Arc::new(MoveCoalescer::new(QUIET, MAX_GATHER, sink)),
            registry,
            rx,
        }
    }

    fn with_watch<T>(
        &self,
        act: impl FnOnce(&mut SessionCheckouts, &mut LayerWatch<'_>) -> T,
    ) -> T {
        let mut watch = LayerWatch {
            watches: &self.watches,
            watcher: Some(&self.watcher),
            dispatcher: &self.dispatcher,
            coalescer: &self.coalescer,
        };
        act(&mut self.registry.lock().unwrap(), &mut watch)
    }

    /// `session` read its caption in `cwd` long enough ago that no cache entry is fresh.
    fn track(&self, session: &str, cwd: &Path) {
        let checkout = Checkout::of(cwd);
        let at = Instant::now() - CACHE_TTL;
        self.with_watch(|sessions, watch| sessions.track(watch, session, checkout.as_ref(), at));
    }

    fn release(&self, session: &str) {
        self.with_watch(|sessions, watch| sessions.release(watch, session));
    }

    /// Every event of the bursts `paths` cause, by worktree root.
    fn events_for(&self, paths: &[PathBuf]) -> BTreeMap<String, SessionGitMoved> {
        for path in paths {
            self.dispatcher.dispatch(path);
        }
        let mut events = BTreeMap::new();
        while let Ok((_, moved)) = self
            .rx
            .recv_timeout(MAX_GATHER + Duration::from_millis(500))
        {
            assert!(
                events.insert(moved.repo_path.clone(), moved).is_none(),
                "two events for one worktree"
            );
        }
        events
    }

    fn watched(&self) -> Vec<PathBuf> {
        let mut paths = self.watcher.watched_paths().unwrap();
        paths.sort();
        paths
    }

    /// Waits out what the live watcher reports of the fixture's own git writes.
    fn settle(&self) {
        settle(&self.rx);
    }
}

/// Drains `rx` until it has been quiet for longer than one gathered burst takes, so a late
/// kernel event from the fixture's own git writes lands before the test dispatches.
fn settle<T>(rx: &mpsc::Receiver<T>) {
    while rx
        .recv_timeout(MAX_GATHER + Duration::from_millis(500))
        .is_ok()
    {}
}

#[test]
fn a_worktrees_own_moves_reach_it_and_a_branch_move_reaches_every_worktree() {
    let repos = linked();
    let rig = Rig::new();
    rig.track("on-main", &repos.main);
    rig.track("also-main", &repos.main.join("sub"));
    rig.track("on-side", &repos.linked);
    let side_dirs = GitDirs::resolve(&repos.linked).unwrap();
    let common = side_dirs.common_dir.clone();
    let main_key = repos.main.to_string_lossy().into_owned();
    let side_key = repos.linked.to_string_lossy().into_owned();

    let events = rig.events_for(&[common.join("index")]);
    assert_eq!(events.keys().collect::<Vec<_>>(), vec![&main_key]);
    assert_eq!(
        events[&main_key].session_ids,
        vec!["also-main".to_string(), "on-main".to_string()]
    );
    assert_eq!(events[&main_key].kinds, vec![GitMoveKind::Index]);

    let events = rig.events_for(&[side_dirs.git_dir.join("HEAD")]);
    assert_eq!(events.keys().collect::<Vec<_>>(), vec![&side_key]);
    assert_eq!(events[&side_key].session_ids, vec!["on-side".to_string()]);
    assert_eq!(events[&side_key].kinds, vec![GitMoveKind::Head]);

    let events = rig.events_for(&[common.join("refs/heads/main")]);
    assert_eq!(
        events.keys().collect::<Vec<_>>(),
        vec![&main_key, &side_key]
    );
    assert!(events.values().all(|e| e.kinds == vec![GitMoveKind::Refs]));

    // Releasing the linked worktree keeps the main one's watches, the shared refs included.
    rig.release("on-side");
    assert!(rig.watched().contains(&common.join("refs")));
    assert!(!rig.watched().contains(&side_dirs.git_dir));
    let events = rig.events_for(&[common.join("refs/heads/side")]);
    assert_eq!(events.keys().collect::<Vec<_>>(), vec![&main_key]);

    rig.release("on-main");
    rig.release("also-main");
    assert!(rig.watched().is_empty());
}

/// A session's checkout that is also the context repo: each event goes only to its own
/// consumers, and the session leaving keeps the context watch.
#[test]
fn a_session_in_the_context_repo_leaves_the_context_watch_alone() {
    let (_tmp, root) = repo();
    let rig = Rig::new();
    let dirs = GitDirs::resolve(&root).unwrap();
    let (context_tx, context_rx) = mpsc::channel();
    let context_tx = Mutex::new(context_tx);
    let context_coalescer = Arc::new(MoveCoalescer::new(
        QUIET,
        MAX_GATHER,
        Arc::new(move |moved: ContextGitMoved| {
            let _ = context_tx.lock().unwrap().send(moved);
        }),
    ));
    let context = crate::commands::context_git_watch::attach_git_watch(
        &rig.watches,
        &rig.watcher,
        &rig.dispatcher,
        &root.to_string_lossy(),
        &dirs,
        &context_coalescer,
    );
    let context_watched = rig.watched();
    rig.track("s", &root);
    assert_eq!(rig.watched(), context_watched);
    rig.settle();
    settle(&context_rx);

    let events = rig.events_for(&[dirs.git_dir.join("index")]);
    assert_eq!(events.len(), 1);
    let context_moved = context_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(context_moved.kinds, vec![GitMoveKind::Index]);

    rig.release("s");
    assert_eq!(rig.watched(), context_watched);
    assert!(rig.events_for(&[dirs.git_dir.join("HEAD")]).is_empty());
    let context_moved = context_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(context_moved.kinds, vec![GitMoveKind::Head]);

    rig.watches
        .detach(Some(&rig.watcher), &rig.dispatcher, context);
    assert!(rig.watched().is_empty());
}

/// A session in a managed clone's linked worktree registers a handler at that worktree's git
/// dir, under the clone's `.git/worktrees` watch. The git dir itself, and a rescan of it, are
/// passed on, so removing the worktree still reaches the clone's watch; a status, stage or
/// commit inside it is not, so the clone isn't refreshed on every one.
#[test]
fn removing_a_linked_worktree_a_session_is_in_still_reaches_the_clones_admin_watch() {
    let repos = linked();
    let rig = Rig::new();
    let side_dirs = GitDirs::resolve(&repos.linked).unwrap();
    let admin = side_dirs.common_dir.join("worktrees");
    let (admin_tx, admin_rx) = mpsc::channel();
    let admin_tx = Mutex::new(admin_tx);
    let admin_handler: crate::content_engine::DispatchHandler = Arc::new(move |path: &Path| {
        let _ = admin_tx.lock().unwrap().send(path.to_path_buf());
    });
    rig.dispatcher
        .register_handler(&admin, Arc::clone(&admin_handler));
    rig.dispatcher
        .register_rescan_handler(&admin, admin_handler);
    rig.track("on-side", &repos.linked);
    settle(&admin_rx);

    for leaf in ["HEAD", "index", "index.lock"] {
        rig.dispatcher.dispatch(&side_dirs.git_dir.join(leaf));
    }
    assert!(admin_rx.recv_timeout(Duration::from_secs(1)).is_err());

    git(
        &repos.main,
        &[
            "worktree",
            "remove",
            "--force",
            &repos.linked.to_string_lossy(),
        ],
    );
    settle(&admin_rx);
    rig.dispatcher.dispatch(&side_dirs.git_dir);
    assert_eq!(
        admin_rx.recv_timeout(Duration::from_secs(3)).unwrap(),
        side_dirs.git_dir
    );
    rig.dispatcher.dispatch_rescan(&side_dirs.git_dir);
    assert_eq!(
        admin_rx.recv_timeout(Duration::from_secs(3)).unwrap(),
        side_dirs.git_dir
    );
    assert!(admin_rx.recv_timeout(Duration::from_secs(1)).is_err());
    rig.release("on-side");
}

/// The app's watcher is replaced when its window reloads, dropping every kernel watch: a
/// tracked checkout is watched on the new one at its next read, and its moves still emit.
#[test]
fn a_tracked_checkout_is_watched_again_once_the_watcher_restarts() {
    let (_tmp, root) = repo();
    let mut rig = Rig::new();
    rig.track("s", &root);
    let watched = rig.watched();
    assert!(!watched.is_empty());

    rig.watcher =
        ContentWatcher::new(WatchSetup { dirs: vec![] }, Arc::clone(&rig.dispatcher)).unwrap();
    assert!(rig.watched().is_empty());
    rig.track("s", &root);
    assert_eq!(rig.watched(), watched);

    let dirs = GitDirs::resolve(&root).unwrap();
    let events = rig.events_for(&[dirs.git_dir.join("index")]);
    assert_eq!(
        events[&*root.to_string_lossy()].session_ids,
        vec!["s".to_string()]
    );
    rig.release("s");
    assert!(rig.watched().is_empty());
}

/// The two events never cross: a move in a checkout only a session follows emits no
/// `context-git-moved`, and a move in the context repo, which no session is in, emits no
/// `session-git-moved`.
#[test]
fn a_session_checkout_and_the_context_repo_each_emit_only_their_own_event() {
    let (_context_tmp, context_root) = repo();
    let (_session_tmp, session_root) = repo();
    let rig = Rig::new();
    let context_dirs = GitDirs::resolve(&context_root).unwrap();
    let session_dirs = GitDirs::resolve(&session_root).unwrap();
    let (context_tx, context_rx) = mpsc::channel();
    let context_tx = Mutex::new(context_tx);
    let context_coalescer = Arc::new(MoveCoalescer::new(
        QUIET,
        MAX_GATHER,
        Arc::new(move |moved: ContextGitMoved| {
            let _ = context_tx.lock().unwrap().send(moved);
        }),
    ));
    let context = crate::commands::context_git_watch::attach_git_watch(
        &rig.watches,
        &rig.watcher,
        &rig.dispatcher,
        &context_root.to_string_lossy(),
        &context_dirs,
        &context_coalescer,
    );
    rig.track("s", &session_root);
    rig.settle();
    settle(&context_rx);

    let events = rig.events_for(&[session_dirs.git_dir.join("index")]);
    assert_eq!(
        Vec::from_iter(events.keys()),
        [&session_root.to_string_lossy().into_owned()]
    );
    assert!(context_rx
        .recv_timeout(MAX_GATHER + Duration::from_millis(500))
        .is_err());

    assert!(rig
        .events_for(&[context_dirs.git_dir.join("index")])
        .is_empty());
    let context_moved = context_rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert_eq!(context_moved.kinds, vec![GitMoveKind::Index]);

    rig.release("s");
    rig.watches
        .detach(Some(&rig.watcher), &rig.dispatcher, context);
    assert!(rig.watched().is_empty());
}

/// The kernel wiring: `git add` in a session's checkout, through a live watcher, reaches the
/// session as one event. `fseventsd` can lag or drop on a loaded machine, so the stage is
/// repeated with new content until one comes through.
#[test]
fn staging_a_file_reaches_the_session_through_the_live_watch() {
    let (_tmp, root) = repo();
    let rig = Rig::new();
    rig.track("s", &root.join("sub"));
    std::thread::sleep(Duration::from_millis(200));
    let deadline = Instant::now() + Duration::from_secs(90);
    let mut n = 0;
    let moved = loop {
        n += 1;
        std::fs::write(root.join("a.md"), format!("{n}\n")).unwrap();
        git(&root, &["add", "a.md"]);
        if let Ok((_, moved)) = rig.rx.recv_timeout(Duration::from_secs(3)) {
            break moved;
        }
        assert!(
            Instant::now() < deadline,
            "no stage came through the live watch"
        );
    };
    assert_eq!(moved.repo_path, root.to_string_lossy());
    assert_eq!(moved.session_ids, vec!["s".to_string()]);
    assert!(
        moved.kinds.contains(&GitMoveKind::Index),
        "{:?}",
        moved.kinds
    );
}
