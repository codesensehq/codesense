// SPDX-License-Identifier: MIT
//! What a swap leaves to do once the role has moved: the successor takes the old tab's
//! place, the old process is stopped, and the successor answers to the old name.
//!
//! The role moves in one repo-store transaction. The tab and the name are the app's, so
//! they can't join it. A row in `wv_role_swap_view` records what is still owed, written
//! before the role moves, so a restart finishes the work: each step can run again.

use rusqlite::{params, OptionalExtension};

use super::{SwapError, SwapHolder, SwapRecord, Swapper};
use crate::weft::repo_roles::RepoRoles;
use crate::weft::role_inbox::RoleInboxResult;

const VIEW: &str = "wv_role_swap_view";

/// What the old holder's tab was known as, taken before it is released.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HolderLabel {
    /// The handle other sessions send to.
    pub handle: String,
    /// The display name its tab showed.
    pub name: String,
    /// The workspace its tab was in.
    pub workspace: Option<String>,
}

/// How the successor came to show in the old tab's place.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SlotMove {
    /// It took the old tab's strip position, grid pane and folder.
    Inherited,
    /// The old tab was gone: it became a plain visible tab.
    Revealed,
}

/// A finished swap, as the app announces it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwapMoved {
    pub role: String,
    pub old_session: String,
    pub new_session: String,
    pub at: i64,
    /// The tokens the successor read of the handoff, when the host knows.
    pub tokens: Option<u64>,
    pub slot: SlotMove,
}

/// Where the work after the transfer stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ViewStep {
    /// Nothing is owed for the role.
    Nothing,
    /// Still owed; the next look tries again.
    Waiting(ViewWait),
    Finished(SwapMoved),
}

/// What the work after the transfer waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewWait {
    /// The successor couldn't be shown in a tab yet.
    Slot,
    /// The old process hasn't exited.
    OldExit,
    /// The successor couldn't take the old name yet.
    Name,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// The tab hasn't moved yet.
    Pending,
    /// The tab moved and the old process was told to stop.
    Stopping,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ViewRow {
    pub role: String,
    pub old_session: String,
    pub new_session: String,
    pub label: Option<HolderLabel>,
    phase: Phase,
    pub begun_at: i64,
    pub slot: Option<SlotMove>,
}

impl RepoRoles {
    fn ensure_view(&self) -> RoleInboxResult<()> {
        self.ensure_swap()?;
        self.repo.conn()?.execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS {VIEW} (
                 role        TEXT PRIMARY KEY,
                 old_session TEXT    NOT NULL,
                 new_session TEXT    NOT NULL,
                 handle      TEXT,
                 name        TEXT,
                 workspace   TEXT,
                 phase       TEXT    NOT NULL,
                 begun_at    INTEGER NOT NULL,
                 slot        TEXT
             );"
        ))?;
        Ok(())
    }

    /// Record the work a transfer of `swap` leaves, once. Repeating it keeps the first.
    pub(super) fn view_begin(
        &self,
        swap: &SwapRecord,
        label: Option<&HolderLabel>,
        now: i64,
    ) -> Result<(), SwapError> {
        let (Some(old), Some(new)) = (swap.old.session.as_deref(), swap.new.as_deref()) else {
            return Ok(());
        };
        self.ensure_view()?;
        self.repo.conn()?.execute(
            &format!(
                "INSERT OR IGNORE INTO {VIEW} \
                 (role, old_session, new_session, handle, name, workspace, phase, begun_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7)"
            ),
            params![
                swap.role,
                old,
                new,
                label.map(|l| l.handle.as_str()),
                label.map(|l| l.name.as_str()),
                label.and_then(|l| l.workspace.as_deref()),
                now
            ],
        )?;
        Ok(())
    }

    /// The work still owed for the repo role `repo_role`.
    pub(super) fn view_get(&self, repo_role: &str) -> Result<Option<ViewRow>, SwapError> {
        self.ensure_view()?;
        let conn = self.repo.conn()?;
        Ok(conn
            .query_row(
                &format!(
                    "SELECT role, old_session, new_session, handle, name, workspace, phase, \
                     begun_at, slot FROM {VIEW} WHERE role=?1"
                ),
                params![repo_role],
                |r| {
                    let handle: Option<String> = r.get(3)?;
                    let name: Option<String> = r.get(4)?;
                    Ok(ViewRow {
                        role: r.get(0)?,
                        old_session: r.get(1)?,
                        new_session: r.get(2)?,
                        label: handle.zip(name).map(|(handle, name)| HolderLabel {
                            handle,
                            name,
                            workspace: r.get::<_, Option<String>>(5).ok().flatten(),
                        }),
                        phase: if r.get::<_, String>(6)? == "stopping" {
                            Phase::Stopping
                        } else {
                            Phase::Pending
                        },
                        begun_at: r.get(7)?,
                        slot: match r.get::<_, Option<String>>(8)?.as_deref() {
                            Some("inherited") => Some(SlotMove::Inherited),
                            Some("revealed") => Some(SlotMove::Revealed),
                            _ => None,
                        },
                    })
                },
            )
            .optional()?)
    }

    /// The roles with work still owed, in the order it began.
    pub fn views_pending(&self) -> Result<Vec<String>, SwapError> {
        self.ensure_view()?;
        let conn = self.repo.conn()?;
        let mut stmt = conn.prepare(&format!("SELECT role FROM {VIEW} ORDER BY begun_at, role"))?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    fn view_stopping(&self, repo_role: &str, slot: SlotMove) -> Result<(), SwapError> {
        self.ensure_view()?;
        self.repo.conn()?.execute(
            &format!("UPDATE {VIEW} SET phase='stopping', slot=?2 WHERE role=?1"),
            params![
                repo_role,
                match slot {
                    SlotMove::Inherited => "inherited",
                    SlotMove::Revealed => "revealed",
                }
            ],
        )?;
        Ok(())
    }

    /// Forget the work owed for `repo_role`: it was done, or the transfer never happened.
    pub(super) fn view_discard(&self, repo_role: &str) -> Result<(), SwapError> {
        self.ensure_view()?;
        self.repo
            .conn()?
            .execute(&format!("DELETE FROM {VIEW} WHERE role=?1"), params![repo_role])?;
        Ok(())
    }
}

impl Swapper<'_> {
    /// Record the work owed after `swap`'s role moves, with the old tab's label read
    /// while it still has one.
    pub(super) fn begin_view(&self, swap: &SwapRecord, now: i64) -> Result<(), SwapError> {
        if self.roles.view_get(&swap.role)?.is_some() {
            return Ok(());
        }
        let label = self.host.holder_label(&swap.old);
        self.roles.view_begin(swap, label.as_ref(), now)
    }

    /// Close the old session's access to CodeSense. Called as the role moves, and again
    /// by every look after it, so a restart closes it too.
    pub(super) fn retire_old(&self, old: &SwapHolder) {
        if let Some(session) = old.session.as_deref() {
            self.host.retire_old(session);
        }
    }

    /// Carry the work after the transfer of `role` as far as it goes: the successor takes
    /// the old tab's place, the old process is stopped, and once it has exited the
    /// successor takes the old name and the move is announced. Every step can run again.
    pub fn finish_view(
        &self,
        role: &str,
        timers: &super::SwapTimers,
        now: i64,
    ) -> Result<ViewStep, SwapError> {
        let repo_role = self.roles.repo_role(role, now)?;
        let Some(view) = self.roles.view_get(&repo_role)? else {
            return Ok(ViewStep::Nothing);
        };
        let (old, new) = (view.old_session.as_str(), view.new_session.as_str());
        self.host.retire_old(old);
        let mut slot = view.slot;
        if view.phase == Phase::Pending {
            let moved = match self.host.inherit_slot(old, new) {
                Ok(()) => SlotMove::Inherited,
                Err(why) => {
                    log::info!(target: "agents::roles",
                        "slot not inherited (old tab gone): {why}");
                    let workspace = view.label.as_ref().and_then(|l| l.workspace.as_deref());
                    match self.host.reveal_successor(new, workspace) {
                        Ok(()) => SlotMove::Revealed,
                        Err(e) => {
                            log::warn!(target: "agents::roles",
                                "the new session couldn't be shown in a tab: {e}");
                            return Ok(ViewStep::Waiting(ViewWait::Slot));
                        }
                    }
                }
            };
            if let Err(e) = self.host.stop_old(old) {
                // The role has moved: a stop that fails doesn't undo the swap.
                log::warn!(target: "agents::roles",
                    "the old session for {role} couldn't be stopped: {e}");
            }
            self.roles.view_stopping(&repo_role, moved)?;
            slot = Some(moved);
        }
        if self.host.session_alive(old) && now - view.begun_at < timers.old_exit_wait {
            return Ok(ViewStep::Waiting(ViewWait::OldExit));
        }
        if let Some(label) = view.label.as_ref() {
            if let Err(e) = self.host.take_over_identity(label, old, new) {
                log::warn!(target: "agents::roles",
                    "the new session for {role} couldn't take the old name: {e}");
                return Ok(ViewStep::Waiting(ViewWait::Name));
            }
        }
        let moved = SwapMoved {
            role: repo_role.clone(),
            old_session: old.to_string(),
            new_session: new.to_string(),
            at: now,
            tokens: self.host.successor_tokens(new),
            slot: slot.unwrap_or(SlotMove::Inherited),
        };
        self.host.announce_swapped(&moved);
        self.roles.view_discard(&repo_role)?;
        Ok(ViewStep::Finished(moved))
    }
}
