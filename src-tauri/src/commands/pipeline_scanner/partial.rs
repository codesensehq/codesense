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

use log::warn;
use serde::{Deserialize, Serialize};

use super::MetadataValidityConfig;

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
    /// The files listed so far, with the inherited rows the overlay merged.
    pub files_seen: usize,
    /// Listed files not read yet, inherited rows included.
    pub files_pending: usize,
    /// Dirs found but not listed yet.
    pub dirs_pending: usize,
    /// Whether the scan stopped at [`SCAN_HARD_LIMIT`]: the tree is final,
    /// and what is pending stays so.
    pub stopped: bool,
}

/// When a streaming scan sends its first partial.
pub(super) const FIRST_PARTIAL_MS: u64 = 750;
/// The least time between partials.
pub(super) const PARTIAL_INTERVAL_MS: u64 = 2_000;
/// The most time between partials, however long one takes to build.
pub(super) const MAX_PARTIAL_INTERVAL_MS: u64 = 10_000;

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

/// What a partial shows: the dirs listed, the files resolved and the files
/// the overlay read. A partial that would show the same as the last one isn't
/// sent.
pub(super) type PartialKey = (u32, usize, usize);

/// A streaming scan's sink, and when it next sends.
pub(super) struct Partials {
    sink: Sink,
    /// The scan's metadata config, which `build` checks each doc against.
    meta_cfg: Option<MetadataValidityConfig>,
    cadence: Cadence,
    last_key: Option<PartialKey>,
    sent: usize,
    first_at: Option<Duration>,
    /// The receiver went away, or the final tree is made: no more partials.
    closed: bool,
}

/// When the next partial is due: [`FIRST_PARTIAL_MS`] after the start, then
/// eight times the last one's cost after it, from [`PARTIAL_INTERVAL_MS`] to
/// [`MAX_PARTIAL_INTERVAL_MS`]. A big tree is built less often, so building
/// partials takes at most an eighth of the scan.
pub(super) struct Cadence {
    start: Instant,
    last_sent: Option<Instant>,
    last_cost: Duration,
}

impl Cadence {
    pub(super) fn new(start: Instant) -> Cadence {
        Cadence {
            start,
            last_sent: None,
            last_cost: Duration::ZERO,
        }
    }

    pub(super) fn is_due(&self, now: Instant) -> bool {
        match self.last_sent {
            None => now >= self.start + Duration::from_millis(FIRST_PARTIAL_MS),
            Some(last) => now >= last + partial_interval(self.last_cost),
        }
    }

    fn note_sent(&mut self, at: Instant, cost: Duration) {
        self.last_sent = Some(at);
        self.last_cost = cost;
    }
}

/// The clock partials run on: when one is due, and what it cost.
pub(super) fn partial_now() -> Instant {
    #[cfg(test)]
    if let Some(now) = super::scan_cache::seams::partial_clock() {
        return now;
    }
    Instant::now()
}

/// The time between partials after one that took `cost` to build and send.
pub(super) fn partial_interval(cost: Duration) -> Duration {
    (cost * 8).clamp(
        Duration::from_millis(PARTIAL_INTERVAL_MS),
        Duration::from_millis(MAX_PARTIAL_INTERVAL_MS),
    )
}

impl Partials {
    fn new(sink: Sink, now: Instant) -> Partials {
        Partials {
            sink,
            meta_cfg: None,
            cadence: Cadence::new(now),
            last_key: None,
            sent: 0,
            first_at: None,
            closed: false,
        }
    }

    /// Send the partial `render` makes when one is due and it would show
    /// something new. `now` is when the scan reached this point.
    pub(super) fn offer_partial(
        &mut self,
        now: Instant,
        key: PartialKey,
        render: impl FnOnce(&MetadataValidityConfig) -> Option<String>,
    ) {
        if self.closed || !self.partial_due(now) || self.last_key == Some(key) {
            return;
        }
        let Some(json) = self.meta_cfg.as_ref().and_then(render) else {
            return;
        };
        if let Err(error) = (self.sink)(json) {
            warn!(
                target: "pipeline_scanner",
                "scan_pipeline_tree: the partial tree receiver is gone, so the scan sends no more: {error}"
            );
            self.closed = true;
            return;
        }
        self.cadence
            .note_sent(now, Instant::saturating_duration_since(&partial_now(), now));
        self.last_key = Some(key);
        self.sent += 1;
        self.first_at.get_or_insert(now - self.cadence.start);
    }

    fn partial_due(&self, now: Instant) -> bool {
        #[cfg(test)]
        if let Some(due) = super::scan_cache::seams::partial_due() {
            return due;
        }
        self.cadence.is_due(now)
    }
}

impl ScanBudget {
    /// The scan command's budget: a stream to `sink` when the caller passed a
    /// channel, else the 10 s deadline every caller had before.
    pub(super) fn for_command(sink: Option<Sink>, now: Instant) -> ScanBudget {
        match sink {
            Some(sink) => ScanBudget::Stream {
                stop: now + SCAN_HARD_LIMIT,
                partials: RefCell::new(Partials::new(sink, now)),
            },
            None => ScanBudget::Deadline(now + COMMAND_DEADLINE),
        }
    }

    /// Give a streaming scan's partials the metadata config `build` checks
    /// each doc against.
    pub(super) fn arm_partials(&self, meta_cfg: &MetadataValidityConfig) {
        if let ScanBudget::Stream { partials, .. } = self {
            partials.borrow_mut().meta_cfg = Some(meta_cfg.clone());
        }
    }

    /// The scan has made its final tree: no partial follows it.
    pub(super) fn close_partials(&self) {
        if let ScanBudget::Stream { partials, .. } = self {
            partials.borrow_mut().closed = true;
        }
    }

    /// The partials sent, and how long after the start the first went.
    pub(super) fn partials_sent(&self) -> (usize, Option<Duration>) {
        match self {
            ScanBudget::Stream { partials, .. } => {
                let partials = partials.borrow();
                (partials.sent, partials.first_at)
            }
            ScanBudget::Unbounded | ScanBudget::Deadline(_) => (0, None),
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
/// deadline `until`, else [`REINDEX_WINDOW`] from `now`.
pub(super) fn reindex_until(until: Option<Instant>, now: Instant) -> Instant {
    #[cfg(test)]
    if let Some(window) = super::scan_cache::seams::reindex_window() {
        return now + window;
    }
    until.unwrap_or(now + REINDEX_WINDOW)
}

#[cfg(test)]
mod tests;
