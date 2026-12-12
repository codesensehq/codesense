// SPDX-License-Identifier: MIT
//! Checkpoint capture without watching a folder. git-ai writes an agent's checkpoints under
//! each clone's `.git/ai`; the readers that need them (`why_line`, `story_changes`) import the
//! commits they read first, so a read is never behind. This owner adds the background passes:
//! one sweep at startup and one when a window gains focus (at most every [`SWEEP_GAP`]), so a
//! log git-ai archives is imported before git-ai prunes it, and each sweep removes the git-ai
//! folders of worktrees that are gone. It also re-applies git-ai's managed config when
//! attachments, prefs or the install change.
//!
//! It used to watch every checkpoint folder. On macOS each watch rebuilt one FSEvents stream
//! over all of them, once per folder, and git-ai keeps a folder per worktree it ever saw:
//! thousands of rebuilds a launch, which drove fseventsd's memory into tens of GB.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::Listener;

/// The least time between two focus sweeps.
const SWEEP_GAP: Duration = Duration::from_secs(600);
/// The published `capture.trigger` of a background sweep (the MCP contract still names it
/// `watcher`); a startup sweep reports `startup`.
const BACKGROUND_TRIGGER: &str = "watcher";

type Clock = Arc<dyn Fn() -> Duration + Send + Sync>;
static OWNERS: LazyLock<Mutex<BTreeMap<PathBuf, Arc<CheckpointCapture>>>> =
    LazyLock::new(Default::default);

#[derive(Default)]
struct Queue {
    stopped: bool,
    /// Re-apply git-ai's managed config (attachments, prefs or the install changed).
    refresh: bool,
    /// The sweep to run next, by its trigger.
    sweep: Option<&'static str>,
    last_sweep: Option<Duration>,
}

pub(crate) struct CheckpointCapture {
    home: PathBuf,
    queue: Mutex<Queue>,
    wake: Condvar,
    clock: Clock,
    /// The last config re-apply failure, logged once until it changes or clears.
    reapply_error: Mutex<Option<String>>,
    #[cfg(test)]
    sweeps: Mutex<Vec<&'static str>>,
}

impl CheckpointCapture {
    fn new(home: PathBuf, clock: Clock) -> Arc<Self> {
        Arc::new(Self {
            home,
            queue: Mutex::new(Queue {
                refresh: true,
                sweep: Some("startup"),
                ..Default::default()
            }),
            wake: Condvar::new(),
            clock,
            reapply_error: Mutex::new(None),
            #[cfg(test)]
            sweeps: Mutex::new(Vec::new()),
        })
    }
    fn schedule_refresh(&self) {
        let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        if q.stopped {
            return;
        }
        q.refresh = true;
        self.wake.notify_one();
    }
    /// A focus sweep, unless one ran or is queued within [`SWEEP_GAP`].
    fn schedule_sweep(&self) {
        let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        let now = (self.clock)();
        if q.stopped
            || q.sweep.is_some()
            || q.last_sweep
                .is_some_and(|last| now.saturating_sub(last) < SWEEP_GAP)
        {
            return;
        }
        q.sweep = Some(BACKGROUND_TRIGGER);
        self.wake.notify_one();
    }
    fn reapply_managed_config(&self) {
        let error = match super::launch::reapply_config(&self.home) {
            super::launch::Reapplied::Failed { message }
            | super::launch::Reapplied::Unsupported { message } => Some(message),
            super::launch::Reapplied::Now | super::launch::Reapplied::Pending => None,
        };
        let mut last = self.reapply_error.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(message) = &error {
            if last.as_ref() != Some(message) {
                log::warn!(target: "attribution", "managed git-ai config not re-applied: {message}");
            }
        }
        *last = error;
    }
    /// One pass of the loop: a pending re-apply, then a pending sweep. Whether it did anything.
    fn drive(&self) -> bool {
        let (refresh, sweep) = {
            let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
            if q.stopped {
                return false;
            }
            let sweep = q.sweep.take();
            if sweep.is_some() {
                q.last_sweep = Some((self.clock)());
            }
            (std::mem::take(&mut q.refresh), sweep)
        };
        if refresh {
            // git-ai's daemon tracks only the attached clones, and reloads the list without a
            // restart.
            self.reapply_managed_config();
        }
        if let Some(trigger) = sweep {
            #[cfg(test)]
            self.sweeps.lock().unwrap().push(trigger);
            super::catch_up::sweep(&self.home, &self.home.join("usage.sqlite"), trigger);
        }
        refresh || sweep.is_some()
    }
    fn stop(&self) {
        let mut q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        q.stopped = true;
        q.refresh = false;
        q.sweep = None;
        self.wake.notify_all();
        // A sweep already running finishes its per-file transactions; nothing waits for it.
    }
    fn serve_capture(self: Arc<Self>) {
        loop {
            if self.drive() {
                continue;
            }
            let q = self.queue.lock().unwrap_or_else(|e| e.into_inner());
            if q.stopped {
                break;
            }
            if q.refresh || q.sweep.is_some() {
                continue;
            }
            drop(self.wake.wait(q).unwrap_or_else(|e| e.into_inner()));
        }
    }
}

/// Re-apply git-ai's managed config for `home` (attachments, prefs or the install changed).
pub(crate) fn refresh(home: &Path) {
    if let Some(owner) = OWNERS.lock().unwrap_or_else(|e| e.into_inner()).get(home) {
        owner.schedule_refresh();
    }
}
/// A window gained focus: sweep every home, unless one swept within [`SWEEP_GAP`].
pub(crate) fn on_focus() {
    for owner in OWNERS.lock().unwrap_or_else(|e| e.into_inner()).values() {
        owner.schedule_sweep();
    }
}
pub(crate) fn shutdown() {
    for (_, owner) in std::mem::take(&mut *OWNERS.lock().unwrap_or_else(|e| e.into_inner())) {
        owner.stop();
    }
}
pub(crate) fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>, home: PathBuf) {
    let since = Instant::now();
    let owner = CheckpointCapture::new(home.clone(), Arc::new(move || since.elapsed()));
    if let Some(old) = OWNERS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(home, owner.clone())
    {
        old.stop();
    }
    bind(app, &owner);
    tauri::async_runtime::spawn_blocking(move || owner.serve_capture());
}
fn bind<R: tauri::Runtime>(app: &tauri::AppHandle<R>, owner: &Arc<CheckpointCapture>) {
    for topic in [
        crate::commands::worktree::WORKTREE_CHANGED_EVENT,
        crate::commands::attachments::SOURCE_ATTACHMENTS_CHANGED_EVENT,
    ] {
        let owner = Arc::downgrade(owner);
        app.listen(topic, move |_| {
            if let Some(owner) = owner.upgrade() {
                owner.schedule_refresh();
            }
        });
    }
}
#[cfg(test)]
pub(crate) mod tests;
