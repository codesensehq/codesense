// SPDX-License-Identifier: MIT
//! Moving a swap along: the app calls [`Swapper::tick`] for a swap in flight, and the
//! swap either waits, rolls back, or hands the role over.
//!
//! The app owns every timer. [`SwapTimers`] holds the limits and `tick` takes the
//! current time, so a test drives a whole swap without sleeping.
//!
//! The drain never interrupts the old holder. The role moves only when the old
//! holder is idle, its prompt line is empty and it holds no claimed or accepted role
//! mail. A holder that is busy, or has text typed and not sent, is waited for.

use super::view::{SwapMoved, ViewStep, ViewWait};
use super::{Draft, HolderState, SuccessorState, SwapError, SwapHolder, SwapState, Swapper};
use super::{SwapRecord, Transfer};
use crate::weft::repo_roles::RepoRoles;
use crate::weft::role_inbox::held_deliveries;

/// The limits of one swap, in seconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SwapTimers {
    /// How long the successor has to call `handoff_ready` after it launches.
    pub ready_timeout: i64,
    /// How long the old holder has to reject once the successor is ready.
    pub reject_window: i64,
    /// How long the drain waits for the old holder to go quiet, after the reject window.
    pub drain_timeout: i64,
    /// How often the app looks at a swap in flight.
    pub poll: i64,
    /// How long, after the role moves, the old session has to exit before the new one
    /// takes its name anyway.
    pub old_exit_wait: i64,
}

impl Default for SwapTimers {
    fn default() -> Self {
        Self {
            ready_timeout: 180,
            reject_window: 30,
            drain_timeout: 30 * 60,
            poll: 2,
            old_exit_wait: 30,
        }
    }
}

/// What the drain is waiting for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DrainWait {
    /// The old holder is mid-turn, or waiting on the person.
    Busy,
    /// The person has typed text in its tab and not sent it.
    Typing,
    /// The old holder holds this many claimed or accepted role messages.
    Mail(u64),
    /// The host can't say whether the old holder is idle or has typed text.
    Unreadable,
}

/// Why a swap in flight isn't moving yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wait {
    /// The successor hasn't said it is ready.
    Successor,
    /// The old holder may still reject.
    RejectWindow,
    Drain(DrainWait),
    /// The role moved; the new session's tab and name are being settled.
    Settling(ViewWait),
}

/// What one look at a swap did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Tick {
    /// No swap in flight for the role.
    Nothing,
    Waiting(Wait),
    /// The role moved to the successor.
    Transferred(Transfer),
    /// The swap ended `rolled-back`, for this reason.
    RolledBack(String),
    /// The role moved and the new session now shows in the old tab's place.
    Completed(SwapMoved),
}

impl RepoRoles {
    /// How many role messages the old holder still holds unfinished, in every team
    /// store that carries the role's mail.
    pub fn held_mail(&self, role: &str, old: &SwapHolder, now: i64) -> Result<u64, SwapError> {
        let repo_role = self.repo_role(role, now)?;
        let mut held = 0;
        for (store, local) in self.targets(&repo_role)? {
            held += held_deliveries(store, &local, &old.instance, old.generation, now)?;
        }
        Ok(held)
    }

    /// Whether `instance` is the old holder of a swap in flight for `repo_role`. Its
    /// claims are held back, so mail that arrives meanwhile stays pending for the
    /// role and the new holder takes it.
    pub(crate) fn claims_held_back(
        &self,
        repo_role: &str,
        instance: &str,
    ) -> crate::weft::role_inbox::RoleInboxResult<bool> {
        self.ensure_swap()?;
        let conn = self.repo.conn()?;
        Ok(super::read(&conn, repo_role)?
            .is_some_and(|swap| swap.state.is_active() && swap.old.instance == instance))
    }
}

impl Swapper<'_> {
    /// Look at the swap of `role` once, and move it as far as it can go.
    pub fn tick(&self, role: &str, timers: &SwapTimers, now: i64) -> Result<Tick, SwapError> {
        let Some(swap) = self
            .roles
            .swap_get(role, now)?
            .filter(|s| s.state.is_active())
        else {
            // The role has moved, or no swap ran: what is left is the tab and the name.
            return Ok(match self.finish_view(role, timers, now)? {
                ViewStep::Nothing => Tick::Nothing,
                ViewStep::Waiting(wait) => Tick::Waiting(Wait::Settling(wait)),
                ViewStep::Finished(moved) => Tick::Completed(moved),
            });
        };
        let rolled = |why: &str| -> Result<Tick, SwapError> {
            self.rollback(role, why, now)?;
            Ok(Tick::RolledBack(why.to_string()))
        };
        let successor = swap
            .new
            .as_deref()
            .map_or(SuccessorState::Gone, |s| self.host.successor_state(s));
        match swap.state {
            SwapState::Starting => {
                if successor == SuccessorState::Gone {
                    return rolled("the new session ended before it was ready");
                }
                if now - swap.started_at >= timers.ready_timeout {
                    return rolled("the new session didn't say it was ready in time");
                }
                Ok(Tick::Waiting(Wait::Successor))
            }
            SwapState::Ready => {
                if successor == SuccessorState::Gone {
                    return rolled("the new session ended before taking over");
                }
                let drain_from = swap.updated_at + timers.reject_window;
                if now < drain_from {
                    return Ok(Tick::Waiting(Wait::RejectWindow));
                }
                let state = self.host.holder_state(&swap.old);
                if state == HolderState::Gone {
                    return rolled("the old session ended before the new one took over");
                }
                match self.drain_wait(&swap, state, now)? {
                    None => Ok(Tick::Transferred(self.transfer(role, false, now)?)),
                    Some(_) if now - drain_from >= timers.drain_timeout => {
                        rolled("the old session didn't go quiet in time")
                    }
                    Some(wait) => Ok(Tick::Waiting(Wait::Drain(wait))),
                }
            }
            // Journaled `transferring` is the start of the move itself: finish it.
            SwapState::Transferring => Ok(Tick::Transferred(self.transfer(role, false, now)?)),
            SwapState::Done | SwapState::RolledBack => Ok(Tick::Nothing),
        }
    }

    /// What the drain still waits for, in the order a person would see it; `None` when
    /// the old holder is quiet.
    fn drain_wait(
        &self,
        swap: &SwapRecord,
        state: HolderState,
        now: i64,
    ) -> Result<Option<DrainWait>, SwapError> {
        match state {
            HolderState::Busy => return Ok(Some(DrainWait::Busy)),
            HolderState::Unknown | HolderState::Gone => return Ok(Some(DrainWait::Unreadable)),
            HolderState::Idle => {}
        }
        match self.host.holder_draft(&swap.old) {
            Draft::Typed => return Ok(Some(DrainWait::Typing)),
            Draft::Unknown => return Ok(Some(DrainWait::Unreadable)),
            Draft::Empty => {}
        }
        let held = self.roles.held_mail(&swap.role, &swap.old, now)?;
        Ok((held > 0).then_some(DrainWait::Mail(held)))
    }
}

#[cfg(test)]
mod tests;
