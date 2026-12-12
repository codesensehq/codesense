// SPDX-License-Identifier: MIT
//! Process trees: start a command as the root of a tree that is ended as a
//! whole, ask the tree to stop, kill it, and check whether a pid still runs.
//! Process identities ([`Identity`]): a pid with its start time and parent.
//!
//! Unix: the root leads a fresh process group (its pgid is its pid) and the
//! tree is signalled through the group, SIGTERM to ask and SIGKILL to end, as
//! the pty runner and the capture runner do. Windows: the root is assigned to
//! a Job Object that kills every process in it when it closes. It starts
//! suspended and runs only once it is in the job, so nothing it starts escapes
//! (this replaces the command's creation flags). A process with no console has
//! no polite stop there, so [`terminate`] ends the job too.
//!
//! A [`ProcessGroup`] is the same group for a process something else started
//! (a pty child), adopted from its pid and never signalled on drop.

use std::io;
use std::process::{Child, Command, ExitStatus};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

mod identity;
#[cfg(unix)]
mod unix;
#[cfg(unix)]
use self::unix as sys;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use self::windows as sys;

pub use self::identity::{agent_of_shell, still_attached, Identity};

/// A process id.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Pid(u32);

impl Pid {
    pub const fn from_raw(raw: u32) -> Self {
        Self(raw)
    }

    pub const fn as_raw(self) -> u32 {
        self.0
    }
}

impl From<u32> for Pid {
    fn from(raw: u32) -> Self {
        Self(raw)
    }
}

impl std::fmt::Display for Pid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

/// A child process and everything it starts. Dropping the tree kills it
/// and reaps the root.
///
/// The tree lives as long as its root: once the root's exit is seen
/// ([`ProcessTree::try_wait`], [`ProcessTree::wait`]), whatever it left
/// running is killed then, so the group id is never signalled after it
/// could name someone else's processes. When the root's exit cannot be read
/// (either returns `Err`), the tree signals nothing from then on, not even
/// on drop: the root may already be reaped, and its pid and group reused.
/// (On Windows the job still ends what is in it when the tree drops: a job
/// holds processes, never ids that could be reused.)
pub struct ProcessTree {
    child: Child,
    group: sys::Group,
    /// Set once the tree was killed, its root's exit was seen, or that exit
    /// could not be read.
    closed: AtomicBool,
    /// Set once the root's exit could not be read: its state is unknown.
    lost: bool,
}

impl ProcessTree {
    /// Spawn `command` as the root of a new tree.
    pub fn spawn(command: &mut Command) -> io::Result<Self> {
        sys::prepare(command);
        Self::start(command)
    }

    /// [`ProcessTree::spawn`] with no console window: on Windows a console
    /// program started from a windowed one would otherwise open one. The same
    /// as `spawn` on unix.
    pub fn spawn_hidden(command: &mut Command) -> io::Result<Self> {
        sys::prepare_hidden(command);
        Self::start(command)
    }

    fn start(command: &mut Command) -> io::Result<Self> {
        let mut child = command.spawn()?;
        match sys::Group::adopt(&child) {
            Ok(group) => Ok(Self {
                child,
                group,
                closed: AtomicBool::new(false),
                lost: false,
            }),
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(error)
            }
        }
    }

    /// The root's pid.
    pub fn pid(&self) -> Pid {
        Pid(self.child.id())
    }

    /// The root, for its stdio. Waiting on it directly skips the tree's
    /// cleanup; use [`ProcessTree::try_wait`] and [`ProcessTree::wait`].
    pub fn child(&mut self) -> &mut Child {
        &mut self.child
    }

    /// The root's exit status if it has exited; then the rest of the tree is
    /// killed. An `Err` (the exit cannot be read, as when something else
    /// reaped the root) leaves the tree signalling nothing from then on.
    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let status = match self.child.try_wait() {
            Ok(status) => status,
            Err(error) => return Err(self.lose(error)),
        };
        if status.is_some() {
            self.close();
        }
        Ok(status)
    }

    /// [`ProcessTree::try_wait`], except that once the root has exited, what
    /// it left running is left running: never signalled, then or when the
    /// tree drops. For a root whose helpers are meant to outlive it, such as
    /// a proxy ssh started in its group for a connection it handed off. On
    /// Windows the job then loses kill-on-close, so closing it ends nothing.
    /// Before the root exits, [`kill_hard`] still ends the whole tree.
    pub fn try_wait_leaving_rest(&mut self) -> io::Result<Option<ExitStatus>> {
        let status = match self.child.try_wait() {
            Ok(status) => status,
            Err(error) => return Err(self.lose(error)),
        };
        if status.is_some() && !self.closed.swap(true, Ordering::AcqRel) {
            // Best effort: a job that keeps kill-on-close ends the rest when
            // the tree drops, as an ordinary tree's would.
            let _ = self.group.release();
        }
        Ok(status)
    }

    /// Wait for the root to exit; then the rest of the tree is killed. An
    /// `Err` leaves the tree signalling nothing from then on, as for
    /// [`ProcessTree::try_wait`].
    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        let status = match self.child.wait() {
            Ok(status) => status,
            Err(error) => return Err(self.lose(error)),
        };
        self.close();
        Ok(status)
    }

    /// The root's exit could not be read (`error`), so its pid and group may
    /// already name someone else's processes: never signal them again.
    fn lose(&mut self, error: io::Error) -> io::Error {
        self.closed.store(true, Ordering::Release);
        self.lost = true;
        error
    }

    fn close(&self) {
        if !self.closed.swap(true, Ordering::AcqRel) {
            let _ = self.group.kill();
        }
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        self.close();
        if !self.lost {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

/// Ask every process in `tree` to stop: SIGTERM to the group on unix, which
/// a process may ignore; on Windows the job is ended, as by [`kill_hard`].
pub fn terminate(tree: &ProcessTree) -> io::Result<()> {
    if tree.closed.load(Ordering::Acquire) {
        return Ok(());
    }
    tree.group.terminate()
}

/// Kill every process in `tree`: SIGKILL to the group on unix, the job ended
/// on Windows.
pub fn kill_hard(tree: &ProcessTree) -> io::Result<()> {
    if tree.closed.load(Ordering::Acquire) {
        return Ok(());
    }
    tree.group.kill()?;
    tree.closed.store(true, Ordering::Release);
    Ok(())
}

/// The process group of a process something else started (a pty child), to
/// signal as a whole. Unlike a [`ProcessTree`] it owns no child and never
/// signals by itself: dropping it sends nothing.
///
/// Unix: the group the process is in, signalled with `kill(-pgid, …)`.
/// Windows: a Job Object the process is assigned to on adoption, without
/// kill-on-close, so what it starts from then on is in the group too.
pub struct ProcessGroup(sys::Group);

impl ProcessGroup {
    /// The group of the running process `pid`. Unix: `None` when it is in
    /// this process's own group, which is never ours to signal, or its group
    /// cannot be read. Windows: always a group.
    pub fn adopt(pid: Pid) -> io::Result<Option<Self>> {
        Ok(sys::Group::adopt_pid(pid.0)?.map(Self))
    }

    /// Ask every process in the group to stop: SIGTERM on unix, which a
    /// process may ignore; on Windows the job is ended, as by
    /// [`ProcessGroup::kill`]. A group that is gone is not an error.
    pub fn terminate(&self) -> io::Result<()> {
        self.0.terminate()
    }

    /// Kill every process in the group: SIGKILL on unix, the job ended on
    /// Windows. A group that is gone is not an error.
    pub fn kill(&self) -> io::Result<()> {
        self.0.kill()
    }
}

/// A process's exit, to wait for without polling.
///
/// Windows: a handle to the process opened with `SYNCHRONIZE` alone, as
/// [`is_alive`] opens one; while it is open the process object stays, so the
/// wait reads its exit even after something else reaped it. Unix has no such
/// handle to a process this one did not start: [`ExitWaiter::open`] is
/// [`io::ErrorKind::Unsupported`] there.
pub struct ExitWaiter(sys::ExitWaiter);

impl ExitWaiter {
    /// A waiter on the running process `pid`; an error when it cannot be
    /// opened (gone, not this user's, or on unix).
    pub fn open(pid: Pid) -> io::Result<Self> {
        sys::ExitWaiter::open(pid.0).map(Self)
    }

    /// Wait up to `timeout` for the process to exit: `Ok(true)` once it has
    /// (at once when it already had), `Ok(false)` while it still runs after
    /// `timeout`, and `Err` when the wait itself fails.
    pub fn wait(&self, timeout: Duration) -> io::Result<bool> {
        self.0.wait(timeout)
    }
}

/// Start `command`'s child as the leader of a fresh process group (its pgid
/// is its pid), so [`kill_led_group`] can end what it starts, for a child the
/// caller owns and waits on itself (a tokio child, through
/// `Command::as_std_mut`). Nothing on Windows, which has no such groups.
pub fn lead_own_group(command: &mut Command) {
    sys::lead_own_group(command);
}

/// Kill the process group `leader` led (see [`lead_own_group`]): SIGKILL to
/// the group on unix, which outlives a leader that exited, so what it started
/// goes too. A group that is gone is not an error. Nothing on Windows.
pub fn kill_led_group(leader: Pid) -> io::Result<()> {
    sys::kill_led_group(leader.0)
}

/// Ask the one process `pid` to stop, never its group or what it started:
/// SIGTERM on unix, `TerminateProcess` on Windows. Pid 0 is refused.
pub fn terminate_pid(pid: Pid) -> io::Result<()> {
    if pid.0 == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "pid 0 names no single process",
        ));
    }
    sys::terminate_pid(pid.0)
}

/// Whether `child` has exited, without reaping it: until it is reaped its pid
/// (and the group it leads) cannot be reused, so its group can still be
/// signalled safely. Unix: `waitid` with `WNOWAIT`. Windows: whether its
/// handle is signalled.
pub fn exited_unreaped(child: &Child) -> io::Result<bool> {
    sys::exited_unreaped(child)
}

/// The process `pid`'s `(process group, terminal foreground process group)`,
/// raw and signed as the OS reports them (a tpgid of -1: no terminal). Read
/// from the process table on macOS and Linux; `None` when the process is gone
/// and on other OSes, which have no such groups.
/// How many threads this process runs now; `None` where the OS can't say.
pub fn own_thread_count() -> Option<usize> {
    sys::own_thread_count()
}

pub fn group_and_foreground(pid: Pid) -> Option<(i32, i32)> {
    sys::group_and_foreground(pid.0)
}

/// Whether `pid` names a running process. One this user may not inspect
/// counts as running, never as gone. Pid 0 never does.
pub fn is_alive(pid: Pid) -> bool {
    sys::is_alive(pid.0)
}

/// Whether process `pid` has the file at `path` open. Read through lsof on
/// macOS and `/proc/<pid>/fd` on Linux; anything that can't be read, and every
/// other OS, is no.
pub fn has_file_open(pid: Pid, path: &std::path::Path) -> bool {
    let Ok(canonical) = std::fs::canonicalize(path) else {
        return false;
    };
    sys::has_file_open(pid.0, path, &canonical)
}

/// Whether a pty master still accepts writes after its child exits: Linux
/// buffers them, where Darwin's write fails. A writer that must refuse input
/// to an exited child checks the child first where this is true.
pub const PTY_ACCEPTS_WRITES_AFTER_EXIT: bool = sys::PTY_ACCEPTS_WRITES_AFTER_EXIT;
