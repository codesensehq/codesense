// SPDX-License-Identifier: MIT
//! The budget a scan runs under, and the partial trees a streaming scan sends
//! while it runs.
//!
//! - [`ScanBudget::Unbounded`]: the internal callers (queries, the sprint
//!   registry, the bench). No clock, and a file or dir that can't be read is
//!   skipped.
//! - [`ScanBudget::Deadline`]: the scan command called without a channel.
//!   Strict: a read failure fails the scan, and a scan the clock cuts short is
//!   an error that keeps the parses it made for the next try.
//! - [`ScanBudget::Stream`]: the scan command called with a channel. Strict,
//!   with no 10 s abort: it stops at [`SCAN_HARD_LIMIT`] and returns what it
//!   has as its final tree.

use std::cell::RefCell;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// How long the scan command called without a channel has.
pub(super) const COMMAND_DEADLINE: Duration = Duration::from_secs(10);
/// When a streaming scan stops and returns what it has.
pub(super) const SCAN_HARD_LIMIT: Duration = Duration::from_secs(120);
/// How long a streaming scan's index refresh has, from when it starts: the
/// stop may already have passed, and the gaps it found still heal.
pub(super) const REINDEX_WINDOW: Duration = Duration::from_secs(10);

/// How far a streaming scan got, on the root of each tree it sends.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    /// Files listed so far.
    pub files_seen: usize,
    /// Listed files not read yet.
    pub files_pending: usize,
    /// Dirs found but not listed yet.
    pub dirs_pending: usize,
    /// Whether the scan stopped at [`SCAN_HARD_LIMIT`]: the tree is final,
    /// and what is pending stays so.
    pub stopped: bool,
}

/// Where a streaming scan sends each partial tree, as JSON. An `Err` means
/// the receiver is gone.
pub(super) type Sink = Box<dyn FnMut(String) -> Result<(), String>>;

/// What a scan may spend, and what it does when that runs out.
pub(super) enum ScanBudget {
    /// No clock; lenient read failures.
    Unbounded,
    /// Complete by this instant, or an error; strict read failures.
    Deadline(Instant),
    /// Partials as it goes, and a stop at `stop`; strict read failures.
    Stream {
        stop: Instant,
        partials: RefCell<Partials>,
    },
}

/// A streaming scan's sink.
pub(super) struct Partials {
    sink: Sink,
}

impl ScanBudget {
    /// The scan command's budget: a stream to `sink` when the caller passed a
    /// channel, else the 10 s deadline every caller had before.
    pub(super) fn for_command(sink: Option<Sink>, now: Instant) -> ScanBudget {
        match sink {
            Some(sink) => ScanBudget::Stream {
                stop: now + SCAN_HARD_LIMIT,
                partials: RefCell::new(Partials { sink }),
            },
            None => ScanBudget::Deadline(now + COMMAND_DEADLINE),
        }
    }

    /// Whether a file or dir that can't be read fails the scan.
    pub(super) fn strict(&self) -> bool {
        !matches!(self, ScanBudget::Unbounded)
    }

    /// Whether running out ends the scan with what it has, rather than with
    /// an error.
    pub(super) fn stops(&self) -> bool {
        matches!(self, ScanBudget::Stream { .. })
    }

    /// The deadline of a [`ScanBudget::Deadline`] scan.
    pub(super) fn deadline(&self) -> Option<Instant> {
        match self {
            ScanBudget::Deadline(deadline) => Some(*deadline),
            ScanBudget::Unbounded | ScanBudget::Stream { .. } => None,
        }
    }

    /// Whether the clock has run out. An unbounded scan reads no clock.
    pub(super) fn out_of_time(&self) -> bool {
        match self {
            ScanBudget::Unbounded => false,
            ScanBudget::Deadline(deadline) => Instant::now() >= *deadline,
            ScanBudget::Stream { stop, .. } => Instant::now() >= *stop,
        }
    }
}

/// When an index refresh that starts at `now` must end: a deadline scan's
/// deadline, else [`REINDEX_WINDOW`] from `now`.
pub(super) fn reindex_until(deadline: Option<Instant>, now: Instant) -> Instant {
    deadline.unwrap_or(now + REINDEX_WINDOW)
}

#[cfg(test)]
mod tests;
