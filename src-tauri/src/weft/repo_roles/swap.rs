// SPDX-License-Identifier: MIT
//! The warm swap of a role's holder, as the repo store records it: a journal per role
//! (`swap: {state, old, new, packetHash, startedAt}`) and the transfer that hands the
//! role from one session to the next.
//!
//! The journal lives in the repo store, beside the registrations, so one transaction
//! can move the role and close the journal. It is not in the role's YAML record: that
//! file is team content, synced between machines, and cannot join a transaction.
//!
//! States: `starting` → `ready` → `transferring` → `done`, or `rolled-back` from any
//! of the first three. While a swap is in one of the first three the role's note is
//! frozen. Launching and stopping sessions is the host's business ([`SwapHost`]); this
//! module decides, records and moves the registration.

use rusqlite::{params, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};

use super::super::role_inbox::{
    release_role, RoleInboxError, RoleInboxResult, REMOTE_REGISTRATION_TTL_SECS,
    SESSION_REGISTRATION_TTL_SECS,
};
use super::super::sqlite::write_audit_public;
use super::{events, mirror, EventKind, RepoRoles, Take, ThreadLine, REG};
use crate::agents::handoff::Handoff;

const SWAP: &str = "wv_role_swap";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SwapState {
    Starting,
    Ready,
    Transferring,
    Done,
    RolledBack,
}

impl SwapState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Ready => "ready",
            Self::Transferring => "transferring",
            Self::Done => "done",
            Self::RolledBack => "rolled-back",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "ready" => Self::Ready,
            "transferring" => Self::Transferring,
            "done" => Self::Done,
            "rolled-back" => Self::RolledBack,
            _ => Self::Starting,
        }
    }

    /// The swap is in flight: the role's note is frozen and no other swap may start.
    pub fn is_active(self) -> bool {
        matches!(self, Self::Starting | Self::Ready | Self::Transferring)
    }
}

/// The holder a swap moves the role away from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwapHolder {
    pub instance: String,
    pub session: Option<String>,
    pub generation: i64,
}

/// One role's journal row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SwapRecord {
    /// The repo role.
    pub role: String,
    pub state: SwapState,
    pub old: SwapHolder,
    /// The successor's session; its instance id is the same.
    pub new: Option<String>,
    /// The role note as it was when the swap started.
    pub packet: String,
    pub packet_hash: String,
    pub started_at: i64,
    pub updated_at: i64,
    /// What the successor said it will do, once it is ready.
    pub goal: Option<String>,
    pub next: Option<String>,
    /// Why a rolled-back swap ended.
    pub reason: Option<String>,
}

/// Why a swap step is refused. `Display` is the plain sentence the agent is told.
#[derive(Debug)]
pub enum SwapError {
    Remote,
    Disabled,
    NeedsGoalNext,
    AlreadyRefreshing(String),
    NotHolder(String),
    NotRefreshing(String),
    NotSuccessor,
    NotReady(String),
    NoteFrozen(String),
    Launch(String),
    /// The host can't carry out a refresh yet; the sentence says why.
    Unsupported(String),
    /// The new session hasn't finished starting, so it can't say it is ready.
    StillStarting(String),
    Store(RoleInboxError),
}

impl std::fmt::Display for SwapError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Remote => f.write_str("Context refresh isn't available on remote machines yet"),
            Self::Disabled => f.write_str("Handoff is off for this agent."),
            Self::NeedsGoalNext => {
                f.write_str("Your role note needs a Goal and a Next action before handing off.")
            }
            Self::AlreadyRefreshing(role) => write!(f, "{role} is already refreshing its context"),
            Self::NotHolder(role) => {
                write!(f, "You don't hold {role}, so there is nothing to hand off.")
            }
            Self::NotRefreshing(role) => write!(f, "{role} isn't refreshing its context."),
            Self::NotSuccessor => f.write_str("Only the new session can say it is ready."),
            Self::NotReady(role) => write!(f, "{role}'s new session isn't ready to take over yet."),
            Self::NoteFrozen(role) => {
                write!(f, "{role}'s note is frozen while it refreshes its context")
            }
            Self::Launch(why) => write!(f, "The context refresh didn't start: {why}"),
            Self::Unsupported(why) => f.write_str(why),
            Self::StillStarting(role) => {
                write!(f, "{role}'s new session is still starting; call handoff_ready once it has")
            }
            Self::Store(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for SwapError {}

impl<E: Into<RoleInboxError>> From<E> for SwapError {
    fn from(e: E) -> Self {
        Self::Store(e.into())
    }
}

/// What the app does for a swap that this module only decides. Tests give it a fake.
pub trait SwapHost {
    /// Launch the hidden successor with its role join deferred; its session id.
    fn launch_successor(
        &self,
        role: &str,
        old: &SwapHolder,
        packet: &str,
    ) -> Result<String, String>;
    /// Stop a successor that will not take over. Stopping a stopped session is fine.
    fn stop_successor(&self, session: &str);
    /// Whether the successor's session still runs.
    fn session_alive(&self, session: &str) -> bool;
    /// Tell the inbox a role was left with no holder by an interrupted swap.
    fn note_role_free(&self, role: &str, reason: &str);
    /// Whether this host can carry a refresh of `old_session` to its end. Checked
    /// before anything launches; the error is the sentence the agent is told.
    fn can_refresh(&self, old_session: &str) -> Result<(), String>;
    /// The successor's start: still on a startup screen, input-ready, or gone.
    fn successor_state(&self, session: &str) -> SuccessorState;
    /// What the old holder is doing, for the drain.
    fn holder_state(&self, old: &SwapHolder) -> HolderState;
    /// Whether the person has typed text into the old holder's prompt and not sent it.
    fn holder_draft(&self, old: &SwapHolder) -> Draft;
    /// Post the successor's goal and next action to the old holder's inbox. It must not
    /// type into the old holder's terminal.
    fn tell_old_holder(&self, role: &str, old: &SwapHolder, goal: &str, next: &str);
    /// Hold back (or release) the guarded recovery that types an inbox notice into the
    /// old holder's terminal. It is held for as long as the old holder is in a swap.
    /// The notice still reaches it through its inbox waiter or hook.
    fn hold_recovery(&self, old: &SwapHolder, held: bool);
    /// How the old holder's tab is known (handle, name, workspace), read before the role
    /// moves; `None` when the host can't say.
    fn holder_label(&self, old: &SwapHolder) -> Option<HolderLabel>;
    /// Close the old session's access to CodeSense: it gets no further tool calls.
    /// Closing a closed session is fine.
    fn retire_old(&self, session: &str);
    /// The successor takes the old tab's place (strip position, grid pane, folder) and the
    /// old tab's entry goes. Repeating it once done is fine; an old tab that is already
    /// gone while the successor is still hidden is an error.
    fn inherit_slot(&self, old: &str, new: &str) -> Result<(), String>;
    /// Show the hidden successor as a normal tab: at the end of `workspace` (the old
    /// tab's) when that is still open, else in its own workspace.
    fn reveal_successor(&self, new: &str, workspace: Option<&str>) -> Result<(), String>;
    /// Stop the old session, by its own id alone. Stopping a stopped session is fine.
    fn stop_old(&self, old: &str) -> Result<(), String>;
    /// The successor answers to the old tab's handle and display name; `old` is the
    /// session that held them.
    fn take_over_identity(&self, label: &HolderLabel, old: &str, new: &str) -> Result<(), String>;
    /// The tokens the successor read of the handoff, when the host knows.
    fn successor_tokens(&self, _session: &str) -> Option<u64> {
        None
    }
    /// A role's session was swapped: tell whoever shows it.
    fn announce_swapped(&self, moved: &SwapMoved);
}

/// How far the successor's start has got.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SuccessorState {
    Starting,
    Ready,
    Gone,
}

/// What the old holder is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HolderState {
    /// Between turns, with nothing waiting on the person.
    Idle,
    /// Mid-turn, or waiting on the person.
    Busy,
    /// Its process ended.
    Gone,
    /// The host can't say.
    Unknown,
}

/// Whether the person has text typed and not sent in the old holder's tab.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Draft {
    Empty,
    Typed,
    Unknown,
}

/// The sections a role note must carry to be handed on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Packet {
    pub goal: String,
    pub next: String,
}

/// Read Goal and Next action from a role note's markdown headings. Both must have text.
pub fn read_packet(note: Option<&str>) -> Result<Packet, SwapError> {
    #[derive(Clone, Copy, PartialEq)]
    enum In {
        Goal,
        Next,
        Other,
    }
    let (mut goal, mut next) = (String::new(), String::new());
    let mut at = In::Other;
    for line in note.unwrap_or_default().lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with('#') {
            let title = trimmed
                .trim_start_matches('#')
                .trim()
                .trim_end_matches(':')
                .to_lowercase();
            at = match title.as_str() {
                "goal" => In::Goal,
                "next action" | "next" => In::Next,
                _ => In::Other,
            };
            continue;
        }
        let into = match at {
            In::Goal => &mut goal,
            In::Next => &mut next,
            In::Other => continue,
        };
        into.push_str(line);
        into.push('\n');
    }
    let (goal, next) = (goal.trim().to_string(), next.trim().to_string());
    if goal.is_empty() || next.is_empty() {
        return Err(SwapError::NeedsGoalNext);
    }
    Ok(Packet { goal, next })
}

/// What a finished transfer left.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transfer {
    pub role: String,
    pub generation: i64,
    pub expires_at: i64,
    pub take: Take,
}

const COLS: &str = "role, state, old_instance, old_session, old_generation, new_session, \
                    packet, packet_hash, started_at, updated_at, goal, next, reason";

fn row(r: &rusqlite::Row) -> rusqlite::Result<SwapRecord> {
    Ok(SwapRecord {
        role: r.get(0)?,
        state: SwapState::parse(&r.get::<_, String>(1)?),
        old: SwapHolder {
            instance: r.get(2)?,
            session: r.get(3)?,
            generation: r.get(4)?,
        },
        new: r.get(5)?,
        packet: r.get(6)?,
        packet_hash: r.get(7)?,
        started_at: r.get(8)?,
        updated_at: r.get(9)?,
        goal: r.get(10)?,
        next: r.get(11)?,
        reason: r.get(12)?,
    })
}

fn read(conn: &rusqlite::Connection, repo_role: &str) -> RoleInboxResult<Option<SwapRecord>> {
    Ok(conn
        .query_row(
            &format!("SELECT {COLS} FROM {SWAP} WHERE role=?1"),
            params![repo_role],
            row,
        )
        .optional()?)
}

/// The packet's hash, as the journal keeps it.
pub fn packet_hash(packet: &str) -> String {
    format!("{:x}", Sha256::digest(packet.as_bytes()))
}

impl RepoRoles {
    fn ensure_swap(&self) -> RoleInboxResult<()> {
        self.repo.conn()?.execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS {SWAP} (
                 role           TEXT PRIMARY KEY,
                 state          TEXT    NOT NULL,
                 old_instance   TEXT    NOT NULL,
                 old_session    TEXT,
                 old_generation INTEGER NOT NULL,
                 new_session    TEXT,
                 packet         TEXT    NOT NULL,
                 packet_hash    TEXT    NOT NULL,
                 started_at     INTEGER NOT NULL,
                 updated_at     INTEGER NOT NULL,
                 goal           TEXT,
                 next           TEXT,
                 reason         TEXT
             );"
        ))?;
        events::ensure(&self.repo)
    }

    /// The journal row of the repo role `role` names.
    pub fn swap_get(&self, role: &str, now: i64) -> Result<Option<SwapRecord>, SwapError> {
        let repo_role = self.repo_role(role, now)?;
        self.ensure_swap()?;
        let conn = self.repo.conn()?;
        Ok(read(&conn, &repo_role)?)
    }

    /// Every swap still in flight, in start order.
    pub fn swaps_in_flight(&self) -> Result<Vec<SwapRecord>, SwapError> {
        self.ensure_swap()?;
        let conn = self.repo.conn()?;
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLS} FROM {SWAP} WHERE state IN ('starting','ready','transferring') \
             ORDER BY started_at, role"
        ))?;
        let rows = stmt
            .query_map([], row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// The swap in flight that `session` is part of: as the old holder (by session or
    /// instance) or as the successor.
    pub fn swap_for_session(&self, session: &str) -> Result<Option<SwapRecord>, SwapError> {
        Ok(self.swaps_in_flight()?.into_iter().find(|s| {
            s.new.as_deref() == Some(session)
                || s.old.instance == session
                || s.old.session.as_deref() == Some(session)
        }))
    }

    /// Refuse a write to the role's note while its swap runs. A write that must not
    /// fail silently calls this first.
    pub fn check_note_writable(&self, role: &str, now: i64) -> Result<(), SwapError> {
        match self.swap_get(role, now)? {
            Some(swap) if swap.state.is_active() => Err(SwapError::NoteFrozen(role.to_string())),
            _ => Ok(()),
        }
    }

    /// Start the swap of `role` away from `instance`: one swap per role, so a role
    /// whose swap is in flight refuses. Snapshots `packet` into the journal; the note
    /// is frozen from here until the swap ends.
    pub fn swap_begin(
        &self,
        role: &str,
        instance: &str,
        packet: &str,
        now: i64,
    ) -> Result<SwapRecord, SwapError> {
        let repo_role = self.repo_role(role, now)?;
        self.ensure_swap()?;
        // The last swap's tab and name are still being settled.
        if self.view_get(&repo_role)?.is_some() {
            return Err(SwapError::AlreadyRefreshing(role.to_string()));
        }
        let mut conn = self.repo.conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if read(&tx, &repo_role)?.is_some_and(|s| s.state.is_active()) {
            return Err(SwapError::AlreadyRefreshing(role.to_string()));
        }
        let held: Option<(i64, Option<String>)> = tx
            .query_row(
                "SELECT generation, session_id FROM wv_role_registration \
                 WHERE role=?1 AND instance_id=?2 AND expires_at > ?3",
                params![repo_role, instance, now],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((generation, session)) = held else {
            return Err(SwapError::NotHolder(role.to_string()));
        };
        let record = SwapRecord {
            role: repo_role,
            state: SwapState::Starting,
            old: SwapHolder {
                instance: instance.to_string(),
                session,
                generation,
            },
            new: None,
            packet: packet.to_string(),
            packet_hash: packet_hash(packet),
            started_at: now,
            updated_at: now,
            goal: None,
            next: None,
            reason: None,
        };
        tx.execute(
            &format!(
                "INSERT OR REPLACE INTO {SWAP} ({COLS}) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, NULL, NULL)"
            ),
            params![
                record.role,
                record.state.as_str(),
                record.old.instance,
                record.old.session,
                record.old.generation,
                record.new,
                record.packet,
                record.packet_hash,
                record.started_at,
                record.updated_at,
            ],
        )?;
        tx.commit()?;
        Ok(record)
    }

    /// Record which session was launched as the successor.
    pub fn swap_set_successor(&self, role: &str, session: &str, now: i64) -> Result<(), SwapError> {
        let repo_role = self.repo_role(role, now)?;
        self.ensure_swap()?;
        let changed = self.repo.conn()?.execute(
            &format!(
                "UPDATE {SWAP} SET new_session=?2, updated_at=?3 WHERE role=?1 AND state='starting'"
            ),
            params![repo_role, session, now],
        )?;
        if changed == 0 {
            return Err(SwapError::NotRefreshing(role.to_string()));
        }
        Ok(())
    }

    /// The successor `session` says it is ready: `starting` → `ready`.
    pub fn swap_mark_ready(
        &self,
        role: &str,
        session: &str,
        goal: &str,
        next: &str,
        now: i64,
    ) -> Result<SwapRecord, SwapError> {
        let repo_role = self.repo_role(role, now)?;
        self.ensure_swap()?;
        let mut conn = self.repo.conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(mut swap) = read(&tx, &repo_role)?.filter(|s| s.state.is_active()) else {
            return Err(SwapError::NotRefreshing(role.to_string()));
        };
        if swap.new.as_deref() != Some(session) {
            return Err(SwapError::NotSuccessor);
        }
        if swap.state == SwapState::Starting {
            tx.execute(
                &format!(
                    "UPDATE {SWAP} SET state='ready', goal=?2, next=?3, updated_at=?4 WHERE role=?1"
                ),
                params![repo_role, goal, next, now],
            )?;
            swap.state = SwapState::Ready;
            swap.goal = Some(goal.to_string());
            swap.next = Some(next.to_string());
            swap.updated_at = now;
        }
        tx.commit()?;
        Ok(swap)
    }

    /// Commit to rolling forward: `ready` → `transferring`. Written before the
    /// transaction that moves the role, so a crash between the two is seen at startup.
    pub fn swap_mark_transferring(&self, role: &str, now: i64) -> Result<SwapRecord, SwapError> {
        let repo_role = self.repo_role(role, now)?;
        self.ensure_swap()?;
        let mut conn = self.repo.conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let swap = read(&tx, &repo_role)?;
        let Some(mut swap) = swap.filter(|s| s.state.is_active()) else {
            return Err(SwapError::NotRefreshing(role.to_string()));
        };
        if swap.state == SwapState::Starting {
            return Err(SwapError::NotReady(role.to_string()));
        }
        tx.execute(
            &format!("UPDATE {SWAP} SET state='transferring', updated_at=?2 WHERE role=?1"),
            params![repo_role, now],
        )?;
        swap.state = SwapState::Transferring;
        swap.updated_at = now;
        tx.commit()?;
        Ok(swap)
    }

    /// End an in-flight swap as `rolled-back`; the note is unfrozen and the old holder
    /// keeps the role. Returns the swap as it was (so the caller can stop its
    /// successor), or `None` when no swap was in flight.
    pub fn swap_rollback(
        &self,
        role: &str,
        reason: &str,
        now: i64,
    ) -> Result<Option<SwapRecord>, SwapError> {
        let repo_role = self.repo_role(role, now)?;
        self.ensure_swap()?;
        let mut conn = self.repo.conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(mut swap) = read(&tx, &repo_role)?.filter(|s| s.state.is_active()) else {
            return Ok(None);
        };
        tx.execute(
            &format!(
                "UPDATE {SWAP} SET state='rolled-back', reason=?2, updated_at=?3 WHERE role=?1"
            ),
            params![repo_role, reason, now],
        )?;
        tx.commit()?;
        swap.state = SwapState::RolledBack;
        swap.reason = Some(reason.to_string());
        swap.updated_at = now;
        Ok(Some(swap))
    }

    /// Hand the role to the successor in one repo-store transaction: the old holder's
    /// registration goes (Released), the successor's comes (Taken) at the next
    /// generation, and the journal reads `done`. The successor's row is written before
    /// the old one is removed, so the role always has a live holder.
    pub fn role_transfer(
        &self,
        role: &str,
        ttl_secs: i64,
        now: i64,
    ) -> Result<Transfer, SwapError> {
        self.role_transfer_probed(role, ttl_secs, now, &mut |_| {})
    }

    /// [`Self::role_transfer`], calling `probe` with the transaction's connection
    /// before the first write and after each one.
    pub fn role_transfer_probed(
        &self,
        role: &str,
        ttl_secs: i64,
        now: i64,
        probe: &mut dyn FnMut(&rusqlite::Connection),
    ) -> Result<Transfer, SwapError> {
        let repo_role = self.repo_role(role, now)?;
        self.ensure_swap()?;
        let mut conn = self.repo.conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(swap) = read(&tx, &repo_role)?.filter(|s| s.state.is_active()) else {
            return Err(SwapError::NotRefreshing(role.to_string()));
        };
        let ready = matches!(swap.state, SwapState::Ready | SwapState::Transferring);
        let Some(new) = swap.new.clone().filter(|_| ready) else {
            return Err(SwapError::NotReady(role.to_string()));
        };
        let old = &swap.old;
        // The old holder's registration must be the one the swap started from: a
        // lapsed and re-made one is another generation, and is not ours to move.
        let held: Option<(i64, i64)> = tx
            .query_row(
                "SELECT generation, exclusive FROM wv_role_registration \
                 WHERE role=?1 AND instance_id=?2",
                params![repo_role, old.instance],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let exclusive = match held {
            Some((generation, exclusive)) if generation == old.generation => exclusive,
            _ => return Err(RoleInboxError::StaleRegistration.into()),
        };
        probe(&tx);

        // The next generation fences the old one: a release or renewal that names the
        // old (instance, generation) matches nothing afterwards.
        let previous: Option<i64> = tx
            .query_row(
                "SELECT generation FROM wv_role_registration WHERE role=?1 AND instance_id=?2",
                params![repo_role, new],
                |r| r.get(0),
            )
            .optional()?;
        let generation = previous.map_or(old.generation, |p| p.max(old.generation)) + 1;
        let expires_at = now + ttl_secs;
        tx.execute(
            "INSERT INTO wv_role_registration \
             (role, instance_id, generation, registered_at, expires_at, last_renewed_at, \
              session_id, exclusive, ttl_secs) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?4, ?2, ?6, ?7) \
             ON CONFLICT(role, instance_id) DO UPDATE SET generation=excluded.generation, \
                 registered_at=excluded.registered_at, expires_at=excluded.expires_at, \
                 last_renewed_at=excluded.last_renewed_at, session_id=excluded.session_id, \
                 exclusive=excluded.exclusive, ttl_secs=excluded.ttl_secs",
            params![repo_role, new, generation, now, expires_at, exclusive, ttl_secs],
        )?;
        write_audit_public(&tx, REG, "mutate", 0)?;
        probe(&tx);

        let workspace: Option<String> = tx
            .query_row(
                "SELECT workspace FROM wv_role_event \
                 WHERE role=?1 AND kind='taken' ORDER BY id DESC LIMIT 1",
                params![repo_role],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
        events::record_on(
            &tx,
            &repo_role,
            EventKind::Released,
            now,
            &old.instance,
            old.session.as_deref(),
            workspace.as_deref(),
        )?;
        probe(&tx);
        let kind = events::line_for_take(events::last_on(&tx, &repo_role)?.as_ref(), now);
        let lease = events::record_on(
            &tx,
            &repo_role,
            EventKind::Taken,
            now,
            &new,
            Some(&new),
            workspace.as_deref(),
        )?;
        probe(&tx);

        if old.instance != new {
            tx.execute(
                "DELETE FROM wv_role_registration WHERE role=?1 AND instance_id=?2 AND generation=?3",
                params![repo_role, old.instance, old.generation],
            )?;
            write_audit_public(&tx, REG, "mutate", 0)?;
            probe(&tx);
        }
        tx.execute(
            &format!("UPDATE {SWAP} SET state='done', updated_at=?2 WHERE role=?1"),
            params![repo_role, now],
        )?;
        probe(&tx);
        tx.commit()?;
        drop(conn);

        // The team stores' mirrors follow the repo store. A failure here leaves a mirror
        // behind that the next claim or register repairs; the transfer has happened.
        match self.targets(&repo_role) {
            Ok(targets) => {
                for (store, local) in targets {
                    if old.instance != new {
                        if let Err(e) = release_role(store, &local, &old.instance, old.generation) {
                            log::warn!(target: "agents::roles", "swap mirror release failed: {e}");
                        }
                    }
                    if let Err(e) = mirror(store, &self.repo, &repo_role, &local, &new, now) {
                        log::warn!(target: "agents::roles", "swap mirror failed: {e}");
                    }
                }
            }
            Err(e) => log::warn!(target: "agents::roles", "swap mirrors not read: {e}"),
        }
        let lines = kind
            .map(|kind| ThreadLine {
                workspace,
                kind,
                at: now,
            })
            .into_iter()
            .collect();
        Ok(Transfer {
            role: repo_role.clone(),
            generation,
            expires_at,
            take: Take {
                role: repo_role,
                lease,
                lines,
            },
        })
    }
}

/// What reconciling one swap at startup did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reconciled {
    /// `starting` or `ready`: rolled back; the old holder carries on.
    RolledBack,
    /// `transferring` with the successor live: the transfer finished.
    Finished,
    /// `transferring` with the successor gone, the old holder alive: rolled back.
    OldKeepsRole,
    /// `transferring` with both gone: the role is free, and the inbox was told.
    RoleLeftFree,
}

/// The swap's steps, with the app's side effects behind [`SwapHost`].
pub struct Swapper<'a> {
    pub roles: &'a RepoRoles,
    pub host: &'a dyn SwapHost,
}

/// One `handoff_start` as the tool layer reads it.
pub struct StartRequest<'a> {
    /// The role as the agent named it.
    pub role: &'a str,
    /// The calling holder's instance id.
    pub instance: &'a str,
    /// The role's note.
    pub note: Option<&'a str>,
    pub settings: &'a Handoff,
    /// The caller came in over a remote machine's relay.
    pub remote: bool,
}

fn ttl(remote: bool) -> i64 {
    if remote {
        REMOTE_REGISTRATION_TTL_SECS
    } else {
        SESSION_REGISTRATION_TTL_SECS
    }
}

impl Swapper<'_> {
    /// `handoff_start`: refuse in plain words, or journal the swap, freeze the note and
    /// launch the successor. A launch that fails rolls the swap back.
    pub fn start(&self, request: &StartRequest, now: i64) -> Result<SwapRecord, SwapError> {
        if request.remote {
            return Err(SwapError::Remote);
        }
        if !request.settings.enabled {
            return Err(SwapError::Disabled);
        }
        read_packet(request.note)?;
        self.host
            .can_refresh(request.instance)
            .map_err(SwapError::Unsupported)?;
        let packet = request.note.unwrap_or_default();
        let swap = self
            .roles
            .swap_begin(request.role, request.instance, packet, now)?;
        match self.host.launch_successor(request.role, &swap.old, packet) {
            Ok(session) => {
                if let Err(e) = self.roles.swap_set_successor(request.role, &session, now) {
                    self.host.stop_successor(&session);
                    let _ = self
                        .roles
                        .swap_rollback(request.role, "journal write failed", now);
                    return Err(e);
                }
                self.host.hold_recovery(&swap.old, true);
                Ok(SwapRecord {
                    new: Some(session),
                    ..swap
                })
            }
            Err(why) => {
                self.roles.swap_rollback(request.role, &why, now)?;
                Err(SwapError::Launch(why))
            }
        }
    }

    /// `handoff_ready`, from the successor `session`.
    pub fn ready(
        &self,
        role: &str,
        session: &str,
        goal: &str,
        next: &str,
        now: i64,
    ) -> Result<SwapRecord, SwapError> {
        if goal.trim().is_empty() || next.trim().is_empty() {
            return Err(SwapError::NeedsGoalNext);
        }
        // The successor must be input-ready before its word counts.
        if self.host.successor_state(session) == SuccessorState::Starting {
            return Err(SwapError::StillStarting(role.to_string()));
        }
        let before = self.roles.swap_get(role, now)?;
        let swap = self
            .roles
            .swap_mark_ready(role, session, goal.trim(), next.trim(), now)?;
        // Say it once: a repeated call finds the journal already `ready`.
        if before.is_some_and(|b| b.state == SwapState::Starting) {
            self.host
                .tell_old_holder(role, &swap.old, goal.trim(), next.trim());
        }
        Ok(swap)
    }

    /// `handoff_reject`, from the old holder `instance`: roll the swap back.
    pub fn reject(
        &self,
        role: &str,
        instance: &str,
        reason: &str,
        now: i64,
    ) -> Result<(), SwapError> {
        let swap = self
            .roles
            .swap_get(role, now)?
            .filter(|s| s.state.is_active())
            .ok_or_else(|| SwapError::NotRefreshing(role.to_string()))?;
        if swap.old.instance != instance {
            return Err(SwapError::NotHolder(role.to_string()));
        }
        self.rollback(role, &format!("rejected: {reason}"), now)
    }

    /// Roll an in-flight swap back and stop its successor. Nothing in flight: nothing to do.
    pub fn rollback(&self, role: &str, reason: &str, now: i64) -> Result<(), SwapError> {
        if let Some(swap) = self.roles.swap_rollback(role, reason, now)? {
            self.roles.view_discard(&swap.role)?;
            self.host.hold_recovery(&swap.old, false);
            if let Some(session) = swap.new {
                self.host.stop_successor(&session);
            }
        }
        Ok(())
    }

    /// Roll forward: journal `transferring`, then move the role. A failure before the
    /// transaction commits rolls the swap back.
    pub fn transfer(&self, role: &str, remote: bool, now: i64) -> Result<Transfer, SwapError> {
        let swap = self
            .roles
            .swap_get(role, now)?
            .filter(|s| s.state.is_active())
            .ok_or_else(|| SwapError::NotRefreshing(role.to_string()))?;
        // What the old tab was known as is read now: after the move it has no holder.
        self.begin_view(&swap, now)?;
        if let Err(e) = self.roles.swap_mark_transferring(role, now) {
            self.roles.view_discard(&swap.role)?;
            return Err(e);
        }
        match self.roles.role_transfer(role, ttl(remote), now) {
            Ok(done) => {
                self.retire_old(&swap.old);
                Ok(done)
            }
            Err(e) => {
                self.rollback(role, &format!("transfer failed: {e}"), now)?;
                Err(e)
            }
        }
    }

    /// At startup, settle every swap an exit left in flight.
    pub fn reconcile(&self, now: i64) -> Result<Vec<(String, Reconciled)>, SwapError> {
        let mut out = Vec::new();
        for swap in self.roles.swaps_in_flight()? {
            let role = swap.role.clone();
            let alive = swap
                .new
                .as_deref()
                .is_some_and(|s| self.host.session_alive(s));
            let what = match swap.state {
                SwapState::Starting | SwapState::Ready => {
                    self.rollback(&role, "the app restarted mid-swap", now)?;
                    Reconciled::RolledBack
                }
                SwapState::Transferring if alive => {
                    self.begin_view(&swap, now)?;
                    match self.roles.role_transfer(&role, ttl(false), now) {
                        Ok(_) => {
                            self.retire_old(&swap.old);
                            Reconciled::Finished
                        }
                        Err(e) => {
                            self.rollback(&role, &format!("transfer failed: {e}"), now)?;
                            Reconciled::OldKeepsRole
                        }
                    }
                }
                SwapState::Transferring => {
                    let old_alive = self
                        .roles
                        .registration_live(&role, &swap.old.instance, now)?;
                    self.rollback(&role, "the successor ended mid-transfer", now)?;
                    if old_alive {
                        Reconciled::OldKeepsRole
                    } else {
                        self.host.note_role_free(
                            &role,
                            "a context refresh was interrupted and no session holds the role",
                        );
                        Reconciled::RoleLeftFree
                    }
                }
                SwapState::Done | SwapState::RolledBack => continue,
            };
            out.push((role, what));
        }
        // A restart can also come after the role moved and before the tab did.
        for role in self.roles.views_pending()? {
            match self.finish_view(&role, &SwapTimers::default(), now) {
                Ok(ViewStep::Waiting(wait)) => {
                    log::info!(target: "agents::roles", "{role}: still settling after a restart ({wait:?})");
                }
                Ok(_) => {}
                Err(e) => log::warn!(target: "agents::roles", "{role}: couldn't settle after a restart: {e}"),
            }
        }
        Ok(out)
    }
}

mod drive;
mod view;
pub use drive::{DrainWait, SwapTimers, Tick, Wait};
pub use view::{HolderLabel, SlotMove, SwapMoved, ViewStep, ViewWait};

#[cfg(test)]
mod tests;
