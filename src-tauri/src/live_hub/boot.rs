// SPDX-License-Identifier: MIT
//! How long the Agents list takes to be ready at launch, and the retry that keeps a boot-time
//! failure from leaving it loading.
//!
//! - **Timing:** each stage is logged once (`boot` target), as milliseconds since the app
//!   started (`started`, the first thing `run` does): setup registered, the session server
//!   connected, the main window's layout read, the hub's first pass and first terminal-host read,
//!   the agent list's roster read, and the first agents listed. The window adds the list's first paint. The log rotates quickly, so these few lines are what's left of a slow boot.
//! - **Retry:** a rebuild that couldn't read the roster asks again after a short wait, doubling
//!   up to [`Backoff::MAX`], and starts from [`Backoff::MIN`] again once a read succeeds.
use std::collections::BTreeSet;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

static STARTED: OnceLock<Instant> = OnceLock::new();
static MARKED: Mutex<BTreeSet<&'static str>> = Mutex::new(BTreeSet::new());

/// The app started: the clock every stage is measured from. Called first thing in `run`.
pub fn started() {
    STARTED.get_or_init(Instant::now);
}

/// Time since the app started.
pub(crate) fn elapsed() -> Duration {
    STARTED.get_or_init(Instant::now).elapsed()
}

/// Logs `stage` with its time since the app started, the first time it is reached.
pub(crate) fn mark(stage: &'static str) {
    if MARKED
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .insert(stage)
    {
        log::info!(target: "boot", "{stage}: {} ms after launch", elapsed().as_millis());
    }
}

/// The wait before the next try after a failed roster read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Backoff {
    next: Duration,
}

impl Default for Backoff {
    fn default() -> Self {
        Self { next: Self::MIN }
    }
}

impl Backoff {
    pub(crate) const MIN: Duration = Duration::from_millis(100);
    pub(crate) const MAX: Duration = Duration::from_secs(5);

    /// A read failed: how long to wait before the next try.
    pub(crate) fn failed(&mut self) -> Duration {
        let wait = self.next;
        self.next = (self.next * 2).min(Self::MAX);
        wait
    }

    /// A read succeeded: the next failure waits the least again.
    pub(crate) fn succeeded(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retries_start_quick_and_stay_bounded() {
        let mut b = Backoff::default();
        let waits: Vec<_> = (0..8).map(|_| b.failed()).collect();
        assert_eq!(waits[0], Duration::from_millis(100));
        assert_eq!(waits[1], Duration::from_millis(200));
        assert!(waits.iter().all(|w| *w <= Backoff::MAX));
        assert_eq!(*waits.last().unwrap(), Backoff::MAX);
        b.succeeded();
        assert_eq!(b.failed(), Backoff::MIN, "a success starts the waits over");
    }

    /// The list's time budget: when the team state is registered late at boot, the roster's
    /// failed reads must not hold the list back long. Three failures in a row (the team state
    /// takes longer than any boot has) cost at most 700 ms of waiting before the read that
    /// succeeds, well inside a one-second budget.
    #[test]
    fn a_late_team_state_costs_the_list_under_a_second() {
        let mut b = Backoff::default();
        let waited: Duration = (0..3).map(|_| b.failed()).sum();
        assert!(waited <= Duration::from_millis(700), "{waited:?}");
        assert!(waited < Duration::from_secs(1));
    }

    #[test]
    fn a_stage_is_logged_once() {
        mark("test stage");
        assert!(MARKED.lock().unwrap().contains("test stage"));
        mark("test stage");
        assert_eq!(
            MARKED
                .lock()
                .unwrap()
                .iter()
                .filter(|s| **s == "test stage")
                .count(),
            1
        );
    }
}
