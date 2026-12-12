// SPDX-License-Identifier: MIT
use super::*;
use crate::attribution::turns::tests::{replay_log, replay_repo};
use std::os::unix::fs::PermissionsExt;
use std::sync::atomic::{AtomicU64, Ordering};

/// A home with `repo` attached, attribution on, and a stand-in git-ai.
fn setup(home: &Path, repo: &Path) {
    crate::attribution::why_line::tests::attach(home, repo);
    crate::attribution::prefs::set_for_checkout(
        home,
        &crate::domain::Principal::from(1),
        repo.to_str().unwrap(),
        Some(crate::attribution::prefs::AttributionChoice::On),
        None,
    )
    .unwrap();
    std::fs::create_dir_all(home.join("bin")).unwrap();
    std::fs::write(home.join("bin/git-ai"), "#!/bin/sh\nexit 1\n").unwrap();
    std::fs::set_permissions(
        home.join("bin/git-ai"),
        std::fs::Permissions::from_mode(0o755),
    )
    .unwrap();
}

fn rows(home: &Path) -> i64 {
    rusqlite::Connection::open(home.join("usage.sqlite"))
        .unwrap()
        .query_row("SELECT COUNT(*) FROM checkpoint_trace", [], |r| r.get(0))
        .unwrap()
}

/// An owner on a hand-moved clock, in seconds.
fn owner(home: &Path) -> (Arc<CheckpointCapture>, Arc<AtomicU64>) {
    let seconds = Arc::new(AtomicU64::new(0));
    let tick = seconds.clone();
    let owner = CheckpointCapture::new(
        home.to_owned(),
        Arc::new(move || Duration::from_secs(tick.load(Ordering::SeqCst))),
    );
    (owner, seconds)
}

#[test]
fn startup_sweeps_once_and_a_focus_sweeps_again_only_after_the_gap() {
    let home = tempfile::tempdir().unwrap();
    let repo = replay_repo(true);
    setup(home.path(), repo.path());
    let log = replay_log(repo.path());
    // An archived log: the import reads an `old-` folder only once git-ai marks it archived.
    std::fs::write(log.parent().unwrap().join(".archived_at"), "1").unwrap();
    let (owner, seconds) = owner(home.path());
    while owner.drive() {}
    assert_eq!(*owner.sweeps.lock().unwrap(), ["startup"]);
    assert_eq!(
        rows(home.path()),
        2,
        "the startup sweep imports the checkpoints"
    );

    owner.schedule_sweep();
    assert!(!owner.drive(), "a focus right after startup sweeps again");
    seconds.store(SWEEP_GAP.as_secs(), Ordering::SeqCst);
    owner.schedule_sweep();
    owner.schedule_sweep();
    while owner.drive() {}
    assert_eq!(
        *owner.sweeps.lock().unwrap(),
        ["startup", BACKGROUND_TRIGGER]
    );
    assert_eq!(rows(home.path()), 2, "a second sweep duplicates rows");
}

#[test]
fn a_refresh_re_applies_config_without_sweeping_and_stop_ends_both() {
    let home = tempfile::tempdir().unwrap();
    let (owner, _) = owner(home.path());
    while owner.drive() {}
    owner.schedule_refresh();
    assert!(owner.queue.lock().unwrap().refresh);
    assert!(owner.drive());
    assert_eq!(owner.sweeps.lock().unwrap().len(), 1, "a refresh swept");
    owner.stop();
    owner.schedule_refresh();
    owner.schedule_sweep();
    assert!(!owner.drive(), "a stopped owner still works");
}

#[test]
fn capture_opens_no_file_watch() {
    let code = include_str!("../capture.rs");
    for watch in ["content_engine", "WatchDir", "notify::", ".watch("] {
        assert!(
            !code
                .lines()
                .filter(|line| !line.trim_start().starts_with("//"))
                .any(|line| line.contains(watch)),
            "capture uses `{watch}`: on macOS a watch per checkpoint folder rebuilt an FSEvents \
             stream per folder, thousands of times a launch"
        );
    }
}

/// The app-lifetime owner for a CodeSense home, registered as the app registers it and driven
/// by hand: each [`AppOwner::drive`] is one pass of its loop.
pub(crate) struct AppOwner(Arc<CheckpointCapture>);

impl AppOwner {
    /// An owner as app startup makes one, with its first refresh still pending.
    pub(crate) fn start(home: &Path) -> Self {
        let owner = CheckpointCapture::new(home.to_owned(), Arc::new(|| Duration::ZERO));
        OWNERS
            .lock()
            .unwrap()
            .insert(home.to_owned(), owner.clone());
        Self(owner)
    }

    /// One pass: a pending refresh (startup, or an attachment written) runs.
    pub(crate) fn drive(&self) {
        self.0.drive();
    }

    pub(crate) fn refresh_pending(&self) -> bool {
        self.0.queue.lock().unwrap().refresh
    }
}

impl Drop for AppOwner {
    fn drop(&mut self) {
        OWNERS.lock().unwrap().remove(&self.0.home);
        self.0.stop();
    }
}
