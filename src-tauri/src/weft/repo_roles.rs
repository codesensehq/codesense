// SPDX-License-Identifier: MIT
//! Role mailboxes keyed by the context repo: `(user, repo, role)`.
//!
//! A role's holders are registered once per repo, in the repo store (the `_repo` team's
//! store). Role mail itself stays in the per-team stores it was sent to, so the human
//! inbox, `role_state`, unread counts and wake keep reading it where they always did;
//! each store carries a mirror of the repo registration under the role's local name so
//! those readers see the holder too. Until the root-path work lands the repo is the
//! org and the shim team is [`REPO_TEAM`].
//!
//! Two teams may use one role id. Their mail is never merged: the first team to use the
//! id keeps it, the others are addressed `<team>/<role>` (shown "role (team)"). A pass
//! over every team's pending mail, run once, settles the ids already in use; a role id
//! first used later is settled the first time a holder asks for it. The settled names
//! are the ledger in `wv_role_repo_map`.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{params, OptionalExtension, TransactionBehavior};

use super::role_inbox::{
    accept_role_message, ack_role_message, claim_role_messages_with_ttl, release_role,
    role_snapshot, stored_role, AcceptKind, ClaimedDelivery, RegisterOptions, RegistrationOutcome,
    RoleInboxError, RoleInboxResult,
};
use super::sqlite::write_audit_public;
use super::store::WeftStore;

/// The shim team whose store holds the repo's role registrations.
pub const REPO_TEAM: &str = "_repo";

/// A role's chat across its handoffs ([`RepoRoles::role_history`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleHistory {
    /// Every session that has held it, in the order each first took it.
    pub sessions: Vec<String>,
    /// `(team, local name)`: where its queued mail waits, each name in its own team's store only.
    pub queues: Vec<(String, String)>,
}

mod events;
pub mod swap;
pub use events::{EventKind, LineKind, RoleEvent, ThreadLine, HANDOFF_WINDOW_SECS};

const MAP: &str = "wv_role_repo_map";
const REG: &str = "wv_role_registration";

/// What [`RepoRoles::migrate`] settled.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct MigrationReport {
    /// Teams settled by this call; empty once every team was settled earlier.
    pub teams: Vec<String>,
    /// `(team, local role, repo role)` for every role id the pass named.
    pub mapped: Vec<(String, String, String)>,
}

/// What a take of a role left: the repo role, its lease and the thread lines to write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Take {
    pub role: String,
    pub lease: i64,
    pub lines: Vec<ThreadLine>,
}

/// A live registration of a session, as a chat reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionHold {
    /// The repo role.
    pub role: String,
    pub instance: String,
    pub generation: i64,
    /// Grows with every take of the role, across holders.
    pub lease: i64,
    /// The chat the role last took its place in.
    pub workspace: Option<String>,
    /// Every session that has held the role, this one included.
    pub former_sessions: Vec<String>,
}

/// The repo's role stores: the repo store and each team store of the org.
pub struct RepoRoles {
    repo: WeftStore,
    /// The team the caller acts for; a bare role id names this team's mail first.
    team: String,
    teams: Vec<(String, WeftStore)>,
}

fn ensure_tables(repo: &WeftStore) -> RoleInboxResult<()> {
    let conn = repo.conn()?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS wv_role_repo_map (
             team       TEXT    NOT NULL,
             local_role TEXT    NOT NULL,
             repo_role  TEXT    NOT NULL,
             settled_at INTEGER NOT NULL,
             UNIQUE(team, local_role)
         );
         CREATE INDEX IF NOT EXISTS wv_role_repo_map_by_repo_role ON wv_role_repo_map (repo_role);
         CREATE TABLE IF NOT EXISTS wv_role_repo_migration (
             team       TEXT    PRIMARY KEY,
             settled_at INTEGER NOT NULL
         );",
    )?;
    drop(conn);
    events::ensure(repo)
}

/// Role ids with live work in a store: a delivery nobody finished, or a live holder.
fn active_roles(store: &WeftStore, now: i64) -> RoleInboxResult<BTreeSet<String>> {
    let conn = store.conn()?;
    let mut stmt = conn.prepare(
        "SELECT role FROM wv_role_delivery WHERE state != 'acknowledged' \
         UNION SELECT role FROM wv_role_registration WHERE expires_at > ?1",
    )?;
    let rows = stmt
        .query_map(params![now], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<BTreeSet<_>>>()?;
    Ok(rows)
}

/// The repo role names for `candidates` (team -> role ids in use there), given the repo
/// roles already named. A role id used by one team keeps its id. Used by several, no team
/// keeps it, unless an earlier pass already gave it to one team: then that team keeps it
/// and the rest are prefixed.
fn name_roles(
    owners: &BTreeMap<String, BTreeSet<String>>,
    candidates: &BTreeMap<String, BTreeSet<String>>,
) -> Vec<(String, String, String)> {
    let mut by_role: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (team, roles) in candidates {
        for role in roles {
            by_role.entry(role).or_default().push(team);
        }
    }
    let mut out = Vec::new();
    for (role, teams) in by_role {
        let owned = owners.get(role).is_some_and(|o| !o.is_empty());
        for team in &teams {
            let keeps = !owned && teams.len() == 1;
            let repo_role = if keeps {
                role.to_string()
            } else {
                format!("{team}/{role}")
            };
            out.push(((*team).to_string(), role.to_string(), repo_role));
        }
    }
    out
}

impl RepoRoles {
    pub fn new(repo: WeftStore, team: &str, mut teams: Vec<(String, WeftStore)>) -> Self {
        teams.sort_by(|a, b| a.0.cmp(&b.0));
        Self {
            repo,
            team: team.to_string(),
            teams,
        }
    }

    fn store_of(&self, team: &str) -> Option<&WeftStore> {
        self.teams.iter().find(|(t, _)| t == team).map(|(_, s)| s)
    }

    /// Every store whose registrations and mail a renewer or reader may need.
    pub fn stores(&self) -> impl Iterator<Item = &WeftStore> {
        std::iter::once(&self.repo).chain(self.teams.iter().map(|(_, s)| s))
    }

    /// Settle role ids already in use across the org's teams, once. A team settled by an
    /// earlier call is skipped, so a rerun changes nothing. Pending mail stays where it
    /// is; what changes is the name each team's role answers to.
    pub fn migrate(&self, now: i64) -> RoleInboxResult<MigrationReport> {
        ensure_tables(&self.repo)?;
        let settled: BTreeSet<String> = {
            let conn = self.repo.conn()?;
            let mut stmt = conn.prepare("SELECT team FROM wv_role_repo_migration")?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<BTreeSet<_>>>()?;
            rows
        };
        let todo: Vec<&(String, WeftStore)> = self
            .teams
            .iter()
            .filter(|(team, _)| !settled.contains(team))
            .collect();
        if todo.is_empty() {
            return Ok(MigrationReport::default());
        }
        let mut candidates = BTreeMap::new();
        for (team, store) in &todo {
            candidates.insert(team.clone(), active_roles(store, now)?);
        }
        let mut conn = self.repo.conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // Another caller may have settled some of them since the read above.
        let settled_now: BTreeSet<String> = {
            let mut stmt = tx.prepare("SELECT team FROM wv_role_repo_migration")?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<BTreeSet<_>>>()?;
            rows
        };
        candidates.retain(|team, _| !settled_now.contains(team));
        let owners = owners_in(&tx)?;
        let mapped = name_roles(&owners, &candidates);
        for (team, local, repo_role) in &mapped {
            tx.execute(
                "INSERT OR IGNORE INTO wv_role_repo_map (team, local_role, repo_role, settled_at) \
                 VALUES (?1, ?2, ?3, ?4)",
                params![team, local, repo_role, now],
            )?;
        }
        // Holders that registered under a team key keep holding: copy each live
        // registration to the repo store under its repo role.
        for (team, local, repo_role) in &mapped {
            let Some(store) = self.store_of(team) else {
                continue;
            };
            let source = store.conn()?;
            let mut stmt = source.prepare(
                "SELECT instance_id, generation, registered_at, expires_at, last_renewed_at, \
                        session_id, exclusive, ttl_secs \
                 FROM wv_role_registration WHERE role=?1 AND expires_at > ?2",
            )?;
            let rows = stmt
                .query_map(params![local, now], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (instance, generation, registered, expires, renewed, session, exclusive, ttl) in
                rows
            {
                tx.execute(
                    "INSERT OR IGNORE INTO wv_role_registration \
                     (role, instance_id, generation, registered_at, expires_at, last_renewed_at, \
                      session_id, exclusive, ttl_secs) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        repo_role, instance, generation, registered, expires, renewed, session,
                        exclusive, ttl
                    ],
                )?;
                write_audit_public(&tx, REG, "append", 0)?;
            }
        }
        for team in candidates.keys() {
            tx.execute(
                "INSERT OR IGNORE INTO wv_role_repo_migration (team, settled_at) VALUES (?1, ?2)",
                params![team, now],
            )?;
        }
        tx.commit()?;
        Ok(MigrationReport {
            teams: candidates.into_keys().collect(),
            mapped,
        })
    }

    /// The repo role the caller's team's `role` answers to. A role id no team has settled
    /// yet is settled now, against every team's live work, so an id two teams use is
    /// never shared between them.
    pub fn repo_role(&self, role: &str, now: i64) -> RoleInboxResult<String> {
        let local = stored_role(role)?;
        ensure_tables(&self.repo)?;
        if let Some(found) = self.lookup(&self.team, local)? {
            return Ok(found);
        }
        // The caller's team uses the id, and so does any other team with live work under
        // it that no one has settled yet.
        let mut candidates: BTreeMap<String, BTreeSet<String>> =
            BTreeMap::from([(self.team.clone(), BTreeSet::from([local.to_string()]))]);
        for (team, store) in &self.teams {
            if team != &self.team
                && self.lookup(team, local)?.is_none()
                && active_roles(store, now)?.contains(local)
            {
                candidates.insert(team.clone(), BTreeSet::from([local.to_string()]));
            }
        }
        let mut conn = self.repo.conn()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let owners = owners_in(&tx)?;
        for (team, role, repo_role) in name_roles(&owners, &candidates) {
            tx.execute(
                "INSERT OR IGNORE INTO wv_role_repo_map (team, local_role, repo_role, settled_at) \
                 VALUES (?1, ?2, ?3, ?4)",
                params![team, role, repo_role, now],
            )?;
        }
        let named: Option<String> = tx
            .query_row(
                "SELECT repo_role FROM wv_role_repo_map WHERE team=?1 AND local_role=?2",
                params![self.team, local],
                |r| r.get(0),
            )
            .optional()?;
        tx.commit()?;
        Ok(named.unwrap_or_else(|| local.to_string()))
    }

    fn lookup(&self, team: &str, local: &str) -> RoleInboxResult<Option<String>> {
        Ok(self
            .repo
            .conn()?
            .query_row(
                "SELECT repo_role FROM wv_role_repo_map WHERE team=?1 AND local_role=?2",
                params![team, local],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// What a role's chat is across its handoffs, for the role `session` took last: every
    /// session that has held it (`session` among them: it took it) and where the role's queued
    /// mail waits. `None` for a session that never took a role.
    pub fn role_history(&self, session: &str) -> RoleInboxResult<Option<RoleHistory>> {
        ensure_tables(&self.repo)?;
        let Some(role) = events::last_taken_by(&self.repo, session)? else {
            return Ok(None);
        };
        let conn = self.repo.conn()?;
        let mut stmt =
            conn.prepare("SELECT team, local_role FROM wv_role_repo_map WHERE repo_role=?1")?;
        let mut queues = stmt
            .query_map(params![role], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<(String, String)>>>()?;
        if queues.is_empty() {
            // Not yet mapped: the role is the caller's team's own.
            queues.push((self.team.clone(), role.clone()));
        }
        Ok(Some(RoleHistory {
            sessions: events::sessions(&self.repo, &role)?,
            queues,
        }))
    }

    /// The `(store, local name)` pairs whose mail belongs to `repo_role`.
    fn targets(&self, repo_role: &str) -> RoleInboxResult<Vec<(&WeftStore, String)>> {
        let conn = self.repo.conn()?;
        let mut stmt =
            conn.prepare("SELECT team, local_role FROM wv_role_repo_map WHERE repo_role=?1")?;
        let rows = stmt
            .query_map(params![repo_role], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .filter_map(|(team, local)| self.store_of(&team).map(|s| (s, local)))
            .collect())
    }

    /// Where mail for `role` goes when it is named `<team>/<role>`: that team and the
    /// role's local name there. `None` for any other spelling, which the caller's own
    /// team's store keeps as sent.
    pub fn send_target(&self, role: &str) -> RoleInboxResult<Option<(String, String)>> {
        let role = stored_role(role)?;
        if !role.contains('/') {
            return Ok(None);
        }
        ensure_tables(&self.repo)?;
        Ok(self
            .repo
            .conn()?
            .query_row(
                "SELECT team, local_role FROM wv_role_repo_map WHERE repo_role=?1 AND team != ?1 LIMIT 1",
                params![role],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }

    /// Whether a live registration holds the repo role `role` names, as of `now`.
    pub fn has_live_holder(&self, role: &str, now: i64) -> RoleInboxResult<bool> {
        let repo_role = self.repo_role(role, now)?;
        let live: i64 = self.repo.conn()?.query_row(
            "SELECT COUNT(*) FROM wv_role_registration WHERE role=?1 AND expires_at > ?2",
            params![repo_role, now],
            |r| r.get(0),
        )?;
        Ok(live > 0)
    }

    /// Register `instance` for the repo role `role` names. Who holds it, and whether
    /// exclusively, is decided once in the repo store; each team store that carries the
    /// role's mail gets a mirror of the registration so its readers see the holder.
    pub fn register(
        &self,
        role: &str,
        instance: &str,
        options: &RegisterOptions,
        now: i64,
    ) -> RoleInboxResult<RegistrationOutcome> {
        Ok(self.register_noted(role, instance, options, None, now)?.0)
    }

    /// [`Self::register`], also telling what the take was: a registration that was not
    /// live a moment ago is a take, with its lease and the thread lines it earns.
    /// `workspace` is the chat the taker speaks in, where those lines go.
    pub fn register_noted(
        &self,
        role: &str,
        instance: &str,
        options: &RegisterOptions,
        workspace: Option<&str>,
        now: i64,
    ) -> RoleInboxResult<(RegistrationOutcome, Option<Take>)> {
        self.migrate(now)?;
        let repo_role = self.repo_role(role, now)?;
        let mut lines = self.settle(&repo_role, now)?;
        let was_live = self.registration_live(&repo_role, instance, now)?;
        let mut outcome =
            super::role_inbox::register_role_as(&self.repo, &repo_role, instance, options, now)?;
        outcome.pending_count = 0;
        outcome.accepted_unacked = Vec::new();
        for (store, local) in self.targets(&repo_role)? {
            mirror(store, &self.repo, &repo_role, &local, instance, now)?;
            let (pending, accepted) = role_snapshot(&*store.conn()?, &local)?;
            outcome.pending_count += pending;
            outcome.accepted_unacked.extend(accepted);
        }
        if was_live {
            return Ok((outcome, None));
        }
        if let Some(kind) = events::line_for_take(events::last(&self.repo, &repo_role)?.as_ref(), now)
        {
            lines.push(ThreadLine {
                workspace: workspace.map(str::to_string),
                kind,
                at: now,
            });
        }
        let lease = events::record(
            &self.repo,
            &repo_role,
            EventKind::Taken,
            now,
            instance,
            options.session_id.as_deref(),
            workspace,
        )?;
        let take = Take {
            role: repo_role,
            lease,
            lines,
        };
        Ok((outcome, Some(take)))
    }

    fn registration_live(&self, repo_role: &str, instance: &str, now: i64) -> RoleInboxResult<bool> {
        let live: i64 = self.repo.conn()?.query_row(
            "SELECT COUNT(*) FROM wv_role_registration \
             WHERE role=?1 AND instance_id=?2 AND expires_at > ?3",
            params![repo_role, instance, now],
            |r| r.get(0),
        )?;
        Ok(live > 0)
    }

    /// Bring the role's events up to what the registrations say: a role whose holders
    /// are all gone was released (its session ended), and one whose holders only lapsed
    /// went quiet. Returns the "went quiet" line when this call is the one that notices.
    fn settle(&self, repo_role: &str, now: i64) -> RoleInboxResult<Vec<ThreadLine>> {
        let Some(last) = events::last(&self.repo, repo_role)? else {
            return Ok(Vec::new());
        };
        if last.kind != EventKind::Taken {
            return Ok(Vec::new());
        }
        // A registration lapsed past the handoff window is a holder that is gone, not one gone
        // quiet: drop it, so a later holder's release reads as a release (and the next take as a
        // handoff), and lapsed rows never pile up. One that comes back registers anew, under a
        // new generation, which still fences its old claim tokens.
        self.repo.conn()?.execute(
            "DELETE FROM wv_role_registration WHERE role=?1 AND expires_at <= ?2",
            params![repo_role, now - HANDOFF_WINDOW_SECS],
        )?;
        let (live, any): (i64, i64) = self.repo.conn()?.query_row(
            "SELECT COALESCE(SUM(expires_at > ?2), 0), COUNT(*) FROM wv_role_registration WHERE role=?1",
            params![repo_role, now],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if live > 0 {
            return Ok(Vec::new());
        }
        let (kind, line) = if any > 0 {
            (EventKind::Quiet, Some(LineKind::WentQuiet))
        } else {
            (EventKind::Released, None)
        };
        events::record(
            &self.repo,
            repo_role,
            kind,
            now,
            &last.instance,
            last.session.as_deref(),
            last.workspace.as_deref(),
        )?;
        Ok(line
            .map(|kind| ThreadLine {
                workspace: last.workspace.clone(),
                kind,
                at: now,
            })
            .into_iter()
            .collect())
    }

    /// Settle every role the events name; the "went quiet" lines this call noticed, with
    /// the repo role each is about.
    pub fn sweep(&self, now: i64) -> RoleInboxResult<Vec<(String, ThreadLine)>> {
        events::ensure(&self.repo)?;
        let mut out = Vec::new();
        for take in events::open_takes(&self.repo)? {
            for line in self.settle(&take.role, now)? {
                out.push((take.role.clone(), line));
            }
        }
        Ok(out)
    }

    /// `(session, role, lease)` of every live session-held registration in the repo.
    pub fn live_holds(&self, now: i64) -> RoleInboxResult<Vec<(String, String, i64)>> {
        events::ensure(&self.repo)?;
        let rows: Vec<(String, String, String)> = {
            let conn = self.repo.conn()?;
            let mut stmt = conn.prepare(
                "SELECT session_id, role, instance_id FROM wv_role_registration \
                 WHERE session_id IS NOT NULL AND expires_at > ?1",
            )?;
            let rows = stmt
                .query_map(params![now], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        rows.into_iter()
            .map(|(session, role, instance)| {
                let lease = events::lease(&self.repo, &role, &instance)?;
                Ok((session, role, lease))
            })
            .collect()
    }

    /// The live registrations `session` holds in the repo, with what a chat needs to
    /// key a cursor by each: the lease, and every session that has held the role.
    pub fn holds_of_session(&self, session: &str, now: i64) -> RoleInboxResult<Vec<SessionHold>> {
        events::ensure(&self.repo)?;
        let rows: Vec<(String, String, i64)> = {
            let conn = self.repo.conn()?;
            let mut stmt = conn.prepare(
                "SELECT role, instance_id, generation FROM wv_role_registration \
                 WHERE session_id=?1 AND expires_at > ?2 ORDER BY registered_at, role",
            )?;
            let rows = stmt
                .query_map(params![session, now], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            rows
        };
        rows.into_iter()
            .map(|(role, instance, generation)| {
                let mut former = events::sessions(&self.repo, &role)?;
                if !former.iter().any(|s| s == session) {
                    former.push(session.to_string());
                }
                Ok(SessionHold {
                    lease: events::lease(&self.repo, &role, &instance)?,
                    workspace: events::last_workspace(&self.repo, &role)?,
                    role,
                    instance,
                    generation,
                    former_sessions: former,
                })
            })
            .collect()
    }

    /// Claim up to `limit` pending deliveries of the repo role, oldest first, from each
    /// store that carries its mail. A delivery lives in one store, so one claim never
    /// takes it twice.
    pub fn claim(
        &self,
        role: &str,
        instance: &str,
        generation: i64,
        limit: u32,
        now: i64,
        claim_ttl_secs: i64,
    ) -> RoleInboxResult<Vec<ClaimedDelivery>> {
        self.migrate(now)?;
        let repo_role = self.repo_role(role, now)?;
        check_registration(&self.repo, &repo_role, instance, generation, now)?;
        // The holder a swap is moving the role away from takes nothing new: mail that
        // arrives meanwhile stays pending, for the new holder.
        if self.claims_held_back(&repo_role, instance)? {
            return Ok(Vec::new());
        }
        let mut remaining = limit.clamp(1, super::role_inbox::MAX_CLAIM_LIMIT);
        let mut out = Vec::new();
        for (store, local) in self.targets(&repo_role)? {
            if remaining == 0 {
                break;
            }
            mirror(store, &self.repo, &repo_role, &local, instance, now)?;
            let mut rows = claim_role_messages_with_ttl(
                store,
                &local,
                instance,
                generation,
                remaining,
                now,
                claim_ttl_secs,
            )?;
            remaining = remaining.saturating_sub(rows.len() as u32);
            for row in &mut rows {
                row.role = repo_role.clone();
            }
            out.extend(rows);
        }
        out.sort_by_key(|d| d.created_at_ms);
        Ok(out)
    }

    /// Accept a claimed delivery. The claim token names the delivery's store: only the
    /// store that issued it accepts it.
    #[allow(clippy::too_many_arguments)]
    pub fn accept(
        &self,
        delivery_id: i64,
        claim_token: &str,
        instance: &str,
        generation: i64,
        kind: AcceptKind,
        note_or_reason: &str,
        now: i64,
    ) -> RoleInboxResult<String> {
        self.in_issuing_store(|store| {
            accept_role_message(
                store,
                delivery_id,
                claim_token,
                instance,
                generation,
                kind,
                note_or_reason,
                now,
            )
        })
    }

    /// Acknowledge an accepted delivery, in the store that issued its claim.
    pub fn ack(
        &self,
        delivery_id: i64,
        claim_token: &str,
        instance: &str,
        generation: i64,
        receipt_id: &str,
        now: i64,
    ) -> RoleInboxResult<()> {
        self.in_issuing_store(|store| {
            ack_role_message(
                store,
                delivery_id,
                claim_token,
                instance,
                generation,
                receipt_id,
                now,
            )
        })
    }

    /// Run `op` on each store until one recognises the claim. Delivery ids repeat from
    /// store to store, but a claim token is unique, so at most one store accepts it.
    fn in_issuing_store<T>(
        &self,
        mut op: impl FnMut(&WeftStore) -> RoleInboxResult<T>,
    ) -> RoleInboxResult<T> {
        for (_, store) in &self.teams {
            match op(store) {
                Ok(v) => return Ok(v),
                Err(RoleInboxError::DeliveryNotFound | RoleInboxError::StaleClaim) => {}
                Err(e) => return Err(e),
            }
        }
        Err(RoleInboxError::StaleClaim)
    }

    /// Release the instance's registration of the repo role, in the repo store and every
    /// mirror. Claimed, unaccepted deliveries return to pending. Returns how many did.
    pub fn release(
        &self,
        role: &str,
        instance: &str,
        generation: i64,
        now: i64,
    ) -> RoleInboxResult<u64> {
        self.migrate(now)?;
        let repo_role = self.repo_role(role, now)?;
        events::ensure(&self.repo)?;
        let held = self.repo.conn()?.query_row(
            "SELECT session_id FROM wv_role_registration WHERE role=?1 AND instance_id=?2 AND generation=?3",
            params![repo_role, instance, generation],
            |r| r.get::<_, Option<String>>(0),
        ).optional()?;
        let mut released = release_role(&self.repo, &repo_role, instance, generation)?;
        if let Some(session) = held {
            let workspace = events::last_workspace(&self.repo, &repo_role)?;
            events::record(
                &self.repo,
                &repo_role,
                EventKind::Released,
                now,
                instance,
                session.as_deref(),
                workspace.as_deref(),
            )?;
        }
        for (store, local) in self.targets(&repo_role)? {
            released += release_role(store, &local, instance, generation)?;
        }
        Ok(released)
    }
}

/// The repo roles some team already holds under their own id.
fn owners_in(tx: &rusqlite::Transaction) -> RoleInboxResult<BTreeMap<String, BTreeSet<String>>> {
    let mut stmt = tx.prepare(&format!(
        "SELECT local_role, team FROM {MAP} WHERE repo_role = local_role"
    ))?;
    let mut out: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (role, team) = row?;
        out.entry(role).or_default().insert(team);
    }
    Ok(out)
}

/// The registration is live in the repo store at this generation.
fn check_registration(
    repo: &WeftStore,
    repo_role: &str,
    instance: &str,
    generation: i64,
    now: i64,
) -> RoleInboxResult<()> {
    let row: Option<(i64, i64)> = repo
        .conn()?
        .query_row(
            "SELECT generation, expires_at FROM wv_role_registration WHERE role=?1 AND instance_id=?2",
            params![repo_role, instance],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match row {
        Some((g, exp)) if g == generation && exp > now => Ok(()),
        _ => Err(RoleInboxError::StaleRegistration),
    }
}

/// Make the team store's registration of `local` match the repo store's row for
/// `repo_role`. A row already equal is left alone.
fn mirror(
    store: &WeftStore,
    repo: &WeftStore,
    repo_role: &str,
    local: &str,
    instance: &str,
    now: i64,
) -> RoleInboxResult<()> {
    type Row = (i64, i64, i64, i64, Option<String>, i64, i64);
    let source: Option<Row> = repo
        .conn()?
        .query_row(
            "SELECT generation, registered_at, expires_at, last_renewed_at, session_id, exclusive, ttl_secs \
             FROM wv_role_registration WHERE role=?1 AND instance_id=?2",
            params![repo_role, instance],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )
        .optional()?;
    let Some((generation, registered, expires, renewed, session, exclusive, ttl)) = source else {
        return Ok(());
    };
    let _ = now;
    let mut conn = store.conn()?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let current: Option<(i64, i64)> = tx
        .query_row(
            "SELECT generation, expires_at FROM wv_role_registration WHERE role=?1 AND instance_id=?2",
            params![local, instance],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if current == Some((generation, expires)) {
        return Ok(());
    }
    tx.execute(
        "INSERT INTO wv_role_registration \
         (role, instance_id, generation, registered_at, expires_at, last_renewed_at, \
          session_id, exclusive, ttl_secs) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) \
         ON CONFLICT(role, instance_id) DO UPDATE SET generation=excluded.generation, \
             expires_at=excluded.expires_at, last_renewed_at=excluded.last_renewed_at, \
             session_id=excluded.session_id, exclusive=excluded.exclusive, \
             ttl_secs=excluded.ttl_secs",
        params![local, instance, generation, registered, expires, renewed, session, exclusive, ttl],
    )?;
    write_audit_public(&tx, REG, "mutate", 0)?;
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests;
