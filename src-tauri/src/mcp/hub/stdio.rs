// SPDX-License-Identifier: MIT
//! The child process of a command (stdio) server: started with the entry's command, arguments,
//! `env` and `cwd`, in a process group of its own, with stdin and stdout for MCP and stderr kept
//! in a bounded ring (the last [`STDERR_LINES`] lines, a line that names a secret replaced and a
//! token-shaped run masked).
//!
//! A watcher task per child ends it when its [`Child`] handle is dropped or after [`IDLE`]
//! without use, and reports a crash (the child ended on its own) through the callback it was
//! given, after recording the backoff in the server's [`Health`]: 1 s, 2 s, 4 s .. at most 60 s.
//! A child that stayed up [`STEADY`] starts the backoff over. Every child is killed when the app
//! quits ([`kill_all`]).
use super::list::{secret_like, Command, EnvValue};
use std::{
    collections::{HashSet, VecDeque},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tokio::io::AsyncBufReadExt;
use tokio::process::{ChildStdin, ChildStdout};

pub(crate) const STDERR_LINES: usize = 200;
/// A server unused this long is stopped; the next use starts it again.
pub(crate) const IDLE: Duration = Duration::from_secs(10 * 60);
/// A child that stayed up this long starts the backoff over when it next crashes.
const STEADY: Duration = Duration::from_secs(60);
const MAX_BACKOFF: Duration = Duration::from_secs(60);
/// The longest stderr line kept in a reason.
const REASON_CHARS: usize = 200;

/// The wait before restart number `crashes` (1-based): 1 s, 2 s, 4 s .. at most 60 s.
pub(crate) fn backoff(crashes: u32) -> Duration {
    let doubled = 1u64 << crashes.saturating_sub(1).min(6);
    Duration::from_secs(doubled).min(MAX_BACKOFF)
}

/// `line`, or a fixed marker when it names a secret; a line that only holds something shaped like
/// a token keeps its other words, with each such run replaced ([`mask_tokens`]).
pub(crate) fn redact(line: &str) -> String {
    if secret_like(line) {
        "[redacted]".to_string()
    } else {
        mask_tokens(line)
    }
}

/// Runs shaped like a credential: a `Bearer` value, a Google access token (`ya29.`), a GitHub
/// token (`ghp_`, `gho_` ..), an `sk-` key, a JWT, a long hex run, or a long base64 run (`run`,
/// replaced only when it mixes letters and digits, so a long plain word stays).
static TOKEN_SHAPE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(concat!(
        r"(?i:bearer)\s+\S+",
        r"|ya29\.[A-Za-z0-9_\-]+",
        r"|\bgh[opsu]_[A-Za-z0-9]{16,}",
        r"|\bsk-[A-Za-z0-9_\-]{16,}",
        r"|eyJ[A-Za-z0-9_\-]*\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]*",
        r"|\b[0-9A-Fa-f]{32,}\b",
        r"|(?P<run>[A-Za-z0-9+_\-]{32,}={0,2})",
    ))
    .unwrap()
});

/// `line` with each token-shaped run replaced by `[redacted]`, the rest of it kept.
pub(crate) fn mask_tokens(line: &str) -> String {
    TOKEN_SHAPE
        .replace_all(line, |caps: &regex::Captures<'_>| {
            let text = &caps[0];
            let mixed = text.bytes().any(|b| b.is_ascii_digit())
                && text.bytes().any(|b| b.is_ascii_alphabetic());
            if caps.name("run").is_some() && !mixed {
                text.to_string()
            } else {
                "[redacted]".to_string()
            }
        })
        .into_owned()
}

/// The last [`STDERR_LINES`] lines a child wrote to stderr, redacted.
#[derive(Clone, Default)]
pub(crate) struct Stderr(Arc<Mutex<VecDeque<String>>>);

impl Stderr {
    pub(crate) fn push(&self, line: &str) {
        let mut lines = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if lines.len() == STDERR_LINES {
            lines.pop_front();
        }
        lines.push_back(redact(line));
    }

    #[cfg(test)]
    pub(crate) fn lines(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    /// The last line that says something, cut to [`REASON_CHARS`].
    pub(crate) fn last(&self) -> Option<String> {
        let lines = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let line = lines.iter().rev().find(|l| !l.trim().is_empty())?;
        Some(line.trim().chars().take(REASON_CHARS).collect())
    }
}

/// How a server's child has been doing, kept across its restarts.
#[derive(Default)]
pub(crate) struct Health {
    crashes: u32,
    not_before: Option<Instant>,
    reason: Option<String>,
    started: Option<Instant>,
    last_used: Option<Instant>,
    restarts_pending: u32,
}

impl Health {
    pub(crate) fn used(&mut self) {
        self.last_used = Some(Instant::now());
    }

    /// The crashes counted since the child last stayed up [`STEADY`].
    pub(crate) fn crashes(&self) -> u32 {
        self.crashes
    }

    /// A restart task was scheduled; [`Self::restart_finished`] when it ends.
    pub(crate) fn restart_scheduled(&mut self) {
        self.restarts_pending += 1;
    }

    pub(crate) fn restart_finished(&mut self) {
        self.restarts_pending = self.restarts_pending.saturating_sub(1);
    }

    /// The restart tasks in flight: waiting out a backoff, or starting the child.
    pub(crate) fn pending_restarts(&self) -> u32 {
        self.restarts_pending
    }

    pub(crate) fn idle_for(&self, idle: Duration) -> bool {
        self.last_used.is_none_or(|t| t.elapsed() >= idle)
    }

    /// A child started and answered.
    pub(crate) fn started(&mut self) {
        self.started = Some(Instant::now());
        self.not_before = None;
        self.reason = None;
    }

    /// A child crashed or could not start: count it and set the wait before the next start.
    pub(crate) fn crashed(&mut self, reason: String) {
        if self.started.is_some_and(|t| t.elapsed() >= STEADY) {
            self.crashes = 0;
        }
        self.crashes += 1;
        self.started = None;
        self.not_before = Some(Instant::now() + backoff(self.crashes));
        self.reason = Some(reason);
    }

    /// While a restart must wait: why, and for how long.
    pub(crate) fn waiting(&self) -> Option<(String, Duration)> {
        let left = self.not_before?.checked_duration_since(Instant::now())?;
        let reason = self
            .reason
            .clone()
            .unwrap_or_else(|| "the server stopped".into());
        Some((reason, left))
    }

    /// How long until the next start may run; zero when it may run now.
    pub(crate) fn wait_left(&self) -> Duration {
        self.not_before
            .and_then(|t| t.checked_duration_since(Instant::now()))
            .unwrap_or_default()
    }
}

pub(crate) type SharedHealth = Arc<Mutex<Health>>;

fn lock(health: &SharedHealth) -> std::sync::MutexGuard<'_, Health> {
    health.lock().unwrap_or_else(|e| e.into_inner())
}

/// The pids of the children running now, each its own process group's leader.
fn running() -> &'static Mutex<HashSet<u32>> {
    static RUNNING: OnceLock<Mutex<HashSet<u32>>> = OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

fn kill_group(pid: u32) {
    #[cfg(unix)]
    // Safety: `killpg` only sends a signal; a group that is gone is a harmless ESRCH.
    unsafe {
        libc::killpg(pid as libc::pid_t, libc::SIGKILL);
    }
    #[cfg(not(unix))]
    let _ = pid;
}

/// Kills every command server's process group: the app is quitting.
pub(crate) fn kill_all() {
    let pids: Vec<u32> = running()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .drain()
        .collect();
    for pid in pids {
        kill_group(pid);
    }
}

/// One child's crash report: the first of the watcher (the child ended on its own) and the
/// opener (the child did not answer) records the crash in `health` and runs `on_crash`; the
/// other finds it done. So a child that exits before it answers counts once, and starts one
/// restart.
struct Report {
    health: SharedHealth,
    on_crash: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    done: AtomicBool,
}

impl Report {
    fn new(health: SharedHealth, on_crash: Box<dyn FnOnce() + Send>) -> Arc<Self> {
        Arc::new(Self {
            health,
            on_crash: Mutex::new(Some(on_crash)),
            done: AtomicBool::new(false),
        })
    }

    fn crash(&self, reason: String) {
        if self.done.swap(true, Ordering::SeqCst) {
            return;
        }
        lock(&self.health).crashed(reason);
        let on_crash = self
            .on_crash
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(on_crash) = on_crash {
            on_crash();
        }
    }
}

/// A running child. Dropping it stops the child.
pub(crate) struct Child {
    _stop: tokio::sync::oneshot::Sender<()>,
    pub(crate) stderr: Stderr,
    /// Set when the child is gone: the watcher stopped it (idle, or dropped), before its stream
    /// ends, or it ended on its own.
    stopped: Arc<AtomicBool>,
    report: Arc<Report>,
}

impl Child {
    /// Whether the child is gone: its connection must not be used again.
    pub(crate) fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// The child did not start as a server (no answer, or it ended first): records the crash
    /// and schedules the restart, unless the watcher saw the child end and already did.
    pub(crate) fn failed(&self, reason: String) {
        self.report.crash(reason);
    }
}

/// Why a child could not be started.
fn spawn_error(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::NotFound => "the command was not found".into(),
        std::io::ErrorKind::PermissionDenied => "the command may not be run".into(),
        _ => "the command could not be started".into(),
    }
}

fn exit_reason(status: Option<std::process::ExitStatus>, stderr: &Stderr) -> String {
    let how = match status.and_then(|s| s.code()) {
        Some(code) => format!("the server exited with code {code}"),
        None => "the server stopped".to_string(),
    };
    match stderr.last() {
        Some(line) => format!("{how}: {line}"),
        None => how,
    }
}

/// Starts `command`. `on_crash` runs once per child, after the crash is recorded in `health`:
/// when the child ends on its own (not when it is stopped or idles out), when it could not be
/// started, or when the opener reports that it never answered ([`Child::failed`]). However the
/// child ends, its process group is killed, so nothing it started stays behind.
pub(crate) fn spawn(
    command: &Command,
    health: SharedHealth,
    idle: Duration,
    on_crash: Box<dyn FnOnce() + Send>,
) -> Result<(Child, ChildStdout, ChildStdin), String> {
    let report = Report::new(health.clone(), on_crash);
    let failed = |reason: String| {
        report.crash(reason.clone());
        reason
    };
    let mut cmd = tokio::process::Command::new(&command.command);
    cmd.args(&command.args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    for (name, value) in &command.env {
        match value {
            // A variable the app does not have is left unset, as a shell would.
            EnvValue::Ref(from) => {
                if let Some(found) = std::env::var_os(from) {
                    cmd.env(name, found);
                }
            }
            EnvValue::Literal(text) => {
                cmd.env(name, text);
            }
        }
    }
    if let Some(cwd) = &command.cwd {
        cmd.current_dir(cwd);
    }
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().map_err(|e| failed(spawn_error(&e)))?;
    let pid = child.id();
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| failed("the server's stdin is unavailable".into()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| failed("the server's stdout is unavailable".into()))?;
    let stderr = Stderr::default();
    if let Some(err) = child.stderr.take() {
        let ring = stderr.clone();
        tokio::spawn(async move {
            let mut lines = tokio::io::BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                ring.push(&line);
            }
        });
    }
    if let Some(pid) = pid {
        running()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(pid);
    }
    // Starting is not a use: only a real call marks one (`Hub::open`), so a restart does not
    // reset the idle time.
    let (stop, mut stopped) = tokio::sync::oneshot::channel::<()>();
    let ring = stderr.clone();
    let marked = Arc::new(AtomicBool::new(false));
    let mark = marked.clone();
    let reported = report.clone();
    tokio::spawn(async move {
        enum End {
            Exited(Option<std::process::ExitStatus>),
            Stopped,
        }
        let end = loop {
            let idle_left = {
                let h = lock(&health);
                h.last_used
                    .map(|t| idle.saturating_sub(t.elapsed()))
                    .unwrap_or_default()
            };
            tokio::select! {
                status = child.wait() => break End::Exited(status.ok()),
                _ = &mut stopped => break End::Stopped,
                () = tokio::time::sleep(idle_left) => {
                    if lock(&health).idle_for(idle) {
                        break End::Stopped;
                    }
                }
            }
        };
        if let Some(pid) = pid {
            running()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&pid);
            // Whatever ended the child, what it started goes with it: the group outlives a
            // leader that exited on its own.
            kill_group(pid);
        }
        // The child is gone either way, so its connection is closed from here.
        mark.store(true, Ordering::SeqCst);
        match end {
            End::Stopped => {
                let _ = child.kill().await;
            }
            // Stopped while it was ending on its own: not a crash.
            End::Exited(_)
                if matches!(
                    stopped.try_recv(),
                    Err(tokio::sync::oneshot::error::TryRecvError::Closed)
                ) => {}
            End::Exited(status) => {
                // Let the stderr reader catch the last words.
                tokio::time::sleep(Duration::from_millis(50)).await;
                reported.crash(exit_reason(status, &ring));
            }
        }
    });
    Ok((
        Child {
            _stop: stop,
            stderr,
            stopped: marked,
            report,
        },
        stdout,
        stdin,
    ))
}
