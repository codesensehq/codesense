// SPDX-License-Identifier: MIT
//! What happened to a repo role's holder, kept in the repo store: a session took it, a
//! session let go of it, or its holder lapsed without letting go. The three thread lines
//! ("handed off to a fresh session", "went quiet", "is back") and each take's lease are
//! read from here.
//!
//! The lease of a take is the id of its event. Ids only grow, so a later take always has
//! a larger lease than every earlier one, whichever instance holds it: that is the
//! fence a chat cursor checks a write against.

use rusqlite::{params, OptionalExtension};

use super::super::role_inbox::RoleInboxResult;
use super::super::store::WeftStore;

/// A release followed by a take of the same role within this long is a handoff.
pub const HANDOFF_WINDOW_SECS: i64 = 5 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EventKind {
    Taken,
    Released,
    Quiet,
}

impl EventKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Taken => "taken",
            Self::Released => "released",
            Self::Quiet => "quiet",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "released" => Self::Released,
            "quiet" => Self::Quiet,
            _ => Self::Taken,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleEvent {
    pub id: i64,
    pub role: String,
    pub kind: EventKind,
    /// Epoch seconds.
    pub at: i64,
    pub instance: String,
    pub session: Option<String>,
    /// The chat the holder spoke in when it took the role, where the role's thread lines go.
    pub workspace: Option<String>,
}

/// What a thread line says about a role.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineKind {
    HandedOff,
    WentQuiet,
    Back,
}

/// A thread line to write to `workspace`'s chat, if the holder named one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThreadLine {
    pub workspace: Option<String>,
    pub kind: LineKind,
    pub at: i64,
}

impl ThreadLine {
    /// The line as the thread shows it for a role shown as `name`.
    pub fn text(&self, name: &str) -> String {
        match self.kind {
            LineKind::HandedOff => {
                let time = chrono::DateTime::from_timestamp(self.at, 0)
                    .map(|t| t.with_timezone(&chrono::Local).format("%H:%M").to_string())
                    .unwrap_or_default();
                format!("{name} handed off to a fresh session · {time}")
            }
            LineKind::WentQuiet => format!("{name} went quiet"),
            LineKind::Back => format!("{name} is back"),
        }
    }
}

/// What a new take of a role is told about the role's last event: a handoff when the
/// role was released a moment ago, "back" when its holder had gone quiet.
pub fn line_for_take(prev: Option<&RoleEvent>, now: i64) -> Option<LineKind> {
    match prev? {
        e if e.kind == EventKind::Released && now - e.at <= HANDOFF_WINDOW_SECS => {
            Some(LineKind::HandedOff)
        }
        e if e.kind == EventKind::Quiet => Some(LineKind::Back),
        _ => None,
    }
}

pub(super) fn ensure(store: &WeftStore) -> RoleInboxResult<()> {
    store.conn()?.execute_batch(
        "CREATE TABLE IF NOT EXISTS wv_role_event (
             id        INTEGER PRIMARY KEY AUTOINCREMENT,
             role      TEXT    NOT NULL,
             kind      TEXT    NOT NULL,
             at        INTEGER NOT NULL,
             instance  TEXT    NOT NULL,
             session   TEXT,
             workspace TEXT
         );
         CREATE INDEX IF NOT EXISTS wv_role_event_by_role ON wv_role_event (role, id);",
    )?;
    Ok(())
}

fn row(r: &rusqlite::Row) -> rusqlite::Result<RoleEvent> {
    Ok(RoleEvent {
        id: r.get(0)?,
        role: r.get(1)?,
        kind: EventKind::parse(&r.get::<_, String>(2)?),
        at: r.get(3)?,
        instance: r.get(4)?,
        session: r.get(5)?,
        workspace: r.get(6)?,
    })
}

const COLS: &str = "id, role, kind, at, instance, session, workspace";

pub(super) fn record(
    store: &WeftStore,
    role: &str,
    kind: EventKind,
    at: i64,
    instance: &str,
    session: Option<&str>,
    workspace: Option<&str>,
) -> RoleInboxResult<i64> {
    let conn = store.conn()?;
    record_on(&conn, role, kind, at, instance, session, workspace)
}

/// [`record`] on the caller's connection, so a transaction can write its events.
pub(super) fn record_on(
    conn: &rusqlite::Connection,
    role: &str,
    kind: EventKind,
    at: i64,
    instance: &str,
    session: Option<&str>,
    workspace: Option<&str>,
) -> RoleInboxResult<i64> {
    conn.execute(
        "INSERT INTO wv_role_event (role, kind, at, instance, session, workspace) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![role, kind.as_str(), at, instance, session, workspace],
    )?;
    Ok(conn.last_insert_rowid())
}

pub(super) fn last(store: &WeftStore, role: &str) -> RoleInboxResult<Option<RoleEvent>> {
    let conn = store.conn()?;
    last_on(&conn, role)
}

/// [`last`] on the caller's connection.
pub(super) fn last_on(
    conn: &rusqlite::Connection,
    role: &str,
) -> RoleInboxResult<Option<RoleEvent>> {
    Ok(conn
        .query_row(
            &format!("SELECT {COLS} FROM wv_role_event WHERE role=?1 ORDER BY id DESC LIMIT 1"),
            params![role],
            row,
        )
        .optional()?)
}

/// The lease of `instance`'s current take of `role`; 0 for a registration that predates
/// the events.
pub(super) fn lease(store: &WeftStore, role: &str, instance: &str) -> RoleInboxResult<i64> {
    Ok(store
        .conn()?
        .query_row(
            "SELECT COALESCE(MAX(id), 0) FROM wv_role_event \
             WHERE role=?1 AND instance=?2 AND kind='taken'",
            params![role, instance],
            |r| r.get(0),
        )?)
}

/// The workspace `role`'s most recent take named.
pub(super) fn last_workspace(store: &WeftStore, role: &str) -> RoleInboxResult<Option<String>> {
    Ok(store
        .conn()?
        .query_row(
            "SELECT workspace FROM wv_role_event \
             WHERE role=?1 AND kind='taken' ORDER BY id DESC LIMIT 1",
            params![role],
            |r| r.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten())
}

/// Every session that has taken `role`, in the order each first took it.
pub(super) fn sessions(store: &WeftStore, role: &str) -> RoleInboxResult<Vec<String>> {
    let conn = store.conn()?;
    let mut stmt = conn.prepare(
        "SELECT session FROM wv_role_event \
         WHERE role=?1 AND kind='taken' AND session IS NOT NULL \
         GROUP BY session ORDER BY MIN(id)",
    )?;
    let rows = stmt
        .query_map(params![role], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// The role `session` took last, if it ever took one.
pub(super) fn last_taken_by(store: &WeftStore, session: &str) -> RoleInboxResult<Option<String>> {
    Ok(store
        .conn()?
        .query_row(
            "SELECT role FROM wv_role_event \
             WHERE session=?1 AND kind='taken' ORDER BY id DESC LIMIT 1",
            params![session],
            |r| r.get(0),
        )
        .optional()?)
}

/// Roles whose last event is a take: the ones a lapse or a release may have ended.
pub(super) fn open_takes(store: &WeftStore) -> RoleInboxResult<Vec<RoleEvent>> {
    let conn = store.conn()?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM wv_role_event e WHERE kind='taken' \
         AND id = (SELECT MAX(id) FROM wv_role_event WHERE role=e.role)"
    ))?;
    let rows = stmt
        .query_map([], row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}
