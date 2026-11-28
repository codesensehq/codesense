// SPDX-License-Identifier: MIT
//! The one back-fill of older session records: each record written before records kept their
//! root launcher gets it by its launch chain ([`crate::work_item::walk_root_launcher`]), or the
//! reason it has none. A record with no work item says it predates them; the back-fill never
//! mints one. A marker row makes it run once per store.

use rusqlite::params;

use super::record::SessionRecord;
use super::{db_err, UsageStore};

/// The marker table, one row per back-fill a store has had, and the index the launch-chain walk
/// reads a reused handle's holder by.
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS session_record_backfill (name TEXT PRIMARY KEY);
CREATE INDEX IF NOT EXISTS session_record_by_handle ON session_record (handle);
";

/// The root launcher back-fill's marker row.
const ROOT_LAUNCHER: &str = "root_launcher";

/// Back-fill `store`'s older records once, in one transaction with the marker. Usage rows and
/// prices are not touched.
pub(super) fn run(store: &UsageStore) -> Result<(), String> {
    // A store that has had the back-fill never takes the write lock for it.
    if done(&store.conn)? {
        return Ok(());
    }
    let tx = rusqlite::Transaction::new_unchecked(&store.conn, rusqlite::TransactionBehavior::Immediate)
        .map_err(db_err)?;
    // Another open may have run it while this one waited for the lock.
    if done(&tx)? {
        return Ok(());
    }
    // Oldest first: each record is walked on its own, so the order changes no result.
    let ids: Vec<String> = {
        let mut stmt = rusqlite::Connection::prepare(
            &tx,
            "SELECT session_id FROM session_record
             WHERE (root_launcher IS NULL AND json_extract(unavailable, '$.rootLauncher') IS NULL)
                OR (work_item IS NULL AND json_extract(unavailable, '$.workItem') IS NULL)
             ORDER BY recorded_at_ms, session_id",
        )
        .map_err(db_err)?;
        let rows = stmt.query_map([], |r| r.get(0)).map_err(db_err)?;
        rows.collect::<Result<_, _>>().map_err(db_err)?
    };
    for id in ids {
        let Some(mut record) = UsageStore::read_session_record(store, &id)? else {
            continue;
        };
        if record.session_id != id {
            continue;
        }
        if record.root_launcher.is_none() && !record.unavailable.contains_key("rootLauncher") {
            let root = crate::work_item::walk_root_launcher(store, &record)?;
            crate::work_item::set_root_launcher(&mut record, root);
        }
        if record.work_item.is_none() && !record.unavailable.contains_key("workItem") {
            SessionRecord::unavailable(&mut record, "workItem", crate::work_item::PREDATES_WORK_ITEMS);
        }
        let unavailable = serde_json::to_string(&record.unavailable).map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE session_record SET root_launcher = ?2, unavailable = ?3 WHERE session_id = ?1",
            params![id, record.root_launcher, unavailable],
        )
        .map_err(db_err)?;
    }
    tx.execute(
        "INSERT INTO session_record_backfill (name) VALUES (?1)",
        params![ROOT_LAUNCHER],
    )
    .map_err(db_err)?;
    rusqlite::Transaction::commit(tx).map_err(db_err)
}

/// Whether the store has had the root launcher back-fill.
fn done(conn: &rusqlite::Connection) -> Result<bool, String> {
    rusqlite::Connection::query_row(
        conn,
        "SELECT EXISTS (SELECT 1 FROM session_record_backfill WHERE name = ?1)",
        params![ROOT_LAUNCHER],
        |r| r.get(0),
    )
    .map_err(db_err)
}
