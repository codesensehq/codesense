// SPDX-License-Identifier: MIT
//! The window's two group commands: `group_read` hydrates a layout from its group file and
//! `group_commit` sends the kit ops of a gesture, written by the store as the person at that
//! window, which then publishes the change on the host-only `group` and `groups` topics. Both
//! refuse with the tiles flag off.
//!
//! A window's pins go through `window_pins_read` and `window_pins_write`, over the store's one
//! pins accessor in the active org's group folder, keyed by the calling window's own label.
//!
//! Each command runs its store work (the lock, the fsync, the projection) on the blocking pool,
//! off the command workers.

use serde::{Deserialize, Serialize};

use super::move_tile::{MoveError, Moved, Side, TileMove};
use super::not_found::NotFound;
use super::ops::{parse_op, KitOp};
use super::shape::{ClosedEntry, OwnerKind, SavedNode};
use super::store::{GroupStore, StoreError, StoreWrite, Writer};
use super::verb::Reply;
use crate::commands::async_helpers::await_blocking;
use crate::context_query::index::Snapshot;
use crate::context_query::service::ContextIndexService;

/// Which group file a command names.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupFileRef {
    pub owner: OwnerKind,
    pub id: String,
}

/// A file's head as `group_read` returns it; `tree` is null for a deleted file. `closed` is what
/// closed in it, newest last, and left out when nothing did. `notFound` names the tree's doc refs
/// whose file is gone, and is left out when there are none.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GroupHead {
    pub rev: u64,
    pub tree: Option<SavedNode>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub closed: Vec<ClosedEntry>,
    #[serde(rename = "notFound", skip_serializing_if = "Vec::is_empty")]
    pub not_found: Vec<NotFound>,
}

/// What `group_commit` did: `{rev}` when the ops were written, `{conflict}` when nothing was.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum CommitReply {
    Placed { rev: u64 },
    Conflict { conflict: CommitConflict },
}

/// A refused commit. `collided` is set only when an agent's write touched the op's tile keys:
/// the window reloads the head and drops the op. Without it the window replays on the head.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitConflict {
    pub current_revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collided: Option<Vec<String>>,
}

/// `group_read` on `store`.
pub fn read(
    store: &GroupStore,
    file: &GroupFileRef,
    files: Option<&Snapshot>,
) -> Result<Option<GroupHead>, String> {
    if !GroupStore::tiles(store) {
        return Err(StoreError::TilesOff.to_string());
    }
    let head = GroupStore::group_head(store, &file.id).map_err(|e| e.to_string())?;
    Ok(Option::map(head, |(rev, tree, closed)| GroupHead {
        not_found: GroupStore::not_found(store, Option::as_ref(&tree), files),
        rev,
        tree,
        closed,
    }))
}

/// `group_commit` on `store` from the window labelled `window`.
pub fn commit(
    store: &GroupStore,
    window: &str,
    file: &GroupFileRef,
    base_rev: u64,
    ops: &[serde_json::Value],
) -> Result<CommitReply, String> {
    let ops = ops
        .iter()
        .map(parse_op)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|why| format!("refused: {why}"))?;
    let write = StoreWrite {
        writer: Writer::Person {
            window: window.to_string(),
        },
        base_rev,
        owner: file.owner,
        ops,
    };
    match GroupStore::write(store, &file.id, write) {
        Ok(placed) => Ok(CommitReply::Placed { rev: placed.rev }),
        Err(StoreError::Conflict { current_revision }) => Ok(CommitReply::Conflict {
            conflict: CommitConflict {
                current_revision,
                collided: None,
            },
        }),
        Err(StoreError::Collided(collision)) => Ok(CommitReply::Conflict {
            conflict: CommitConflict {
                current_revision: collision.current_revision,
                collided: Some(collision.keys),
            },
        }),
        Err(error) => Err(error.to_string()),
    }
}

/// What `window_move_tile` did: the new revisions when the move was written, `{conflict}` when
/// a base was stale and nothing was written, `{refused}` when the tile may not move.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum MoveReply {
    Moved(MovedReply),
    Conflict { conflict: MoveConflict },
    Refused { refused: MoveRefusal },
}

/// A written move: the source's revision, the target's unless it already held the tile
/// (`alreadyThere`, so the caller focuses its window).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovedReply {
    pub from_rev: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_rev: Option<u64>,
    pub already_there: bool,
}

/// A stale move: which file is stale (`from` or `to`) and its head, and the tile keys an agent's
/// write took when `collided`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveConflict {
    pub file: &'static str,
    pub current_revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collided: Option<Vec<String>>,
}

/// Why a tile may not move: `reason` is the body check's (`dirty`, `moving`, `no_ack`, the
/// remote or capability reasons) or `otherRepo` or `noWindow`; `text` when the check wrote one.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct MoveRefusal {
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl MoveReply {
    pub fn refused(reason: &str, text: Option<String>) -> Self {
        Self::Refused {
            refused: MoveRefusal {
                reason: reason.to_owned(),
                text,
            },
        }
    }
}

/// `window_move_tile`'s result for a store's `moved`: a stale base is a `{conflict}` to replay or
/// drop, any other refusal an error.
pub fn move_reply(moved: Result<Moved, MoveError>) -> Result<MoveReply, String> {
    let conflict = |file: Side, current_revision: u64, collided: Option<Vec<String>>| {
        Ok(MoveReply::Conflict {
            conflict: MoveConflict {
                file: if file == Side::From { "from" } else { "to" },
                current_revision,
                collided,
            },
        })
    };
    match moved {
        Ok(moved) => Ok(MoveReply::Moved(MovedReply {
            from_rev: moved.from.rev,
            already_there: Option::is_none(&moved.to),
            to_rev: Option::map(moved.to, |placed| placed.rev),
        })),
        Err(MoveError {
            side,
            error: StoreError::Conflict { current_revision },
        }) => conflict(side, current_revision, None),
        Err(MoveError {
            side,
            error: StoreError::Collided(collision),
        }) => conflict(side, collision.current_revision, Some(collision.keys)),
        Err(MoveError { error, .. }) => Err(error.to_string()),
    }
}

/// The move `window_move_tile` asks of the store: the tile `leaf_id` out of `from_file`, written
/// at `from_rev`, into `to_file` at `to_rev` (the head when `None`), beside the `zone` leaf when
/// there is one (a kit op's `target`: `{targetWorkspaceId, axis, side}`).
pub fn tile_move(
    from_file: &GroupFileRef,
    from_rev: u64,
    to_file: &GroupFileRef,
    to_rev: Option<u64>,
    leaf_id: &str,
    zone: Option<&serde_json::Value>,
) -> Result<TileMove, String> {
    let zone = match zone {
        None | Some(serde_json::Value::Null) => None,
        Some(zone) => {
            let op = serde_json::json!({ "op": "move", "leafId": leaf_id, "target": zone });
            match parse_op(&op).map_err(|why| format!("refused: {why}"))? {
                KitOp::Move { target, .. } => Some(target),
                _ => None,
            }
        }
    };
    Ok(TileMove {
        from: from_file.id.clone(),
        from_owner: from_file.owner,
        from_rev,
        to: to_file.id.clone(),
        to_owner: to_file.owner,
        to_rev,
        leaf_id: leaf_id.to_owned(),
        zone,
    })
}

/// What `window_pins_write` did: `{ok: true}`, or `{refused}` with why nothing was written.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum PinsReply {
    Written { ok: bool },
    Refused { refused: PinsRefusal },
}

/// Why a pins write was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PinsRefusal {
    /// The window already holds [`PINS_MAX`](super::store::PINS_MAX) pins.
    Full,
    /// The tiles flag is off.
    FlagOff,
    /// No org is active, so there is no group folder to hold them.
    NoOrg,
}

/// `window_pins_read` on the active org's `store` (`None` with no active org): no pins then.
pub fn read_pins(
    tiles: bool,
    store: Option<&GroupStore>,
    label: &str,
) -> Result<Vec<String>, String> {
    if !tiles {
        return Err(StoreError::TilesOff.to_string());
    }
    match store {
        None => Ok(vec![]),
        Some(store) => GroupStore::window_pins(store, label).map_err(|e| e.to_string()),
    }
}

/// `window_pins_write` on the active org's `store` (`None` with no active org).
pub fn write_pins(
    tiles: bool,
    store: Option<&GroupStore>,
    label: &str,
    keys: Vec<String>,
) -> Result<PinsReply, String> {
    if !tiles {
        return Ok(PinsReply::Refused {
            refused: PinsRefusal::FlagOff,
        });
    }
    let Some(store) = store else {
        return Ok(PinsReply::Refused {
            refused: PinsRefusal::NoOrg,
        });
    };
    match GroupStore::set_window_pins(store, label, keys) {
        Ok(()) => Ok(PinsReply::Written { ok: true }),
        Err(StoreError::TilesOff) => Ok(PinsReply::Refused {
            refused: PinsRefusal::FlagOff,
        }),
        Err(StoreError::PinsFull) => Ok(PinsReply::Refused {
            refused: PinsRefusal::Full,
        }),
        Err(error) => Err(error.to_string()),
    }
}

/// The store of the active org, or `None` when no org is active.
pub(crate) fn active_store<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tiles: bool,
) -> Result<Option<GroupStore>, String> {
    let home = crate::commands::paths::codesense_home_dir()
        .ok_or_else(|| "the CodeSense folder is unavailable".to_string())?;
    match crate::context_repo::scratch_space::active_org(&home) {
        None => Ok(None),
        Some(org) => store_for(app, tiles, &org).map(Some),
    }
}

/// The store of the active profile's private layer for the context repo `org`.
pub(crate) fn store_for<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tiles: bool,
    org: &str,
) -> Result<GroupStore, String> {
    let principal = crate::commands::local_profile::active(app)?.principal;
    let home = crate::commands::paths::codesense_home_dir()
        .ok_or_else(|| "the CodeSense folder is unavailable".to_string())?;
    let store = GroupStore::at(&home, &principal, org, tiles).map_err(|e| e.to_string())?;
    let suppression = tauri::Manager::try_state::<crate::commands::watch::WatcherState>(app)
        .map(|state| state.dispatcher.suppression_handle());
    Ok(match suppression {
        Some(handle) => store.with_suppression(handle),
        None => store,
    })
}

/// The group file `file` of the context repo `org`, as a window hydrates it: null when it
/// doesn't exist.
#[tauri::command]
pub async fn group_read(
    app: tauri::AppHandle,
    flag: tauri::State<'_, crate::flags::TilesFlag>,
    org: String,
    file: GroupFileRef,
) -> Result<Option<GroupHead>, String> {
    let tiles = flag.is_on();
    let files = Option::map(
        tauri::Manager::try_state::<ContextIndexService>(&app),
        |index| ContextIndexService::snapshot(&index),
    );
    await_blocking("group_read", move || {
        read(
            &store_for(&app, tiles, &org)?,
            &file,
            Option::as_deref(&files),
        )
    })
    .await
}

/// Writes a gesture's kit ops to the group file `file` of the context repo `org`, as the person
/// at the calling window, on the `baseRev` the window last read.
#[tauri::command]
pub async fn group_commit(
    app: tauri::AppHandle,
    window: tauri::Window,
    flag: tauri::State<'_, crate::flags::TilesFlag>,
    org: String,
    file: GroupFileRef,
    base_rev: u64,
    ops: Vec<serde_json::Value>,
) -> Result<CommitReply, String> {
    let tiles = flag.is_on();
    let label = String::from(tauri::Window::label(&window));
    await_blocking("group_commit", move || {
        let store = store_for(&app, tiles, &org)?;
        let reply = commit(&store, &label, &file, base_rev, &ops)?;
        if let CommitReply::Placed { .. } = reply {
            // The write is placed whatever the publish does; a window that misses the delta
            // reads the head on its next conflict.
            if let Err(e) = crate::live_hub::groups::publish_change(&app, &store, &file.id) {
                log::warn!(target: "group_store", "could not publish a group change: {e}");
            }
        }
        Ok(reply)
    })
    .await
}

/// Refuses a cross-window move with tiles off, before any window is asked.
fn move_gate(tiles: bool) -> Result<(), String> {
    if !tiles {
        return Err(StoreError::TilesOff.to_string());
    }
    Ok(())
}

/// Moves the tile `leaf_id` out of the group file `from_file` and into `to_file`, both of the
/// context repo `org`, as the person at the calling window: the one write every cross-window
/// move goes through (the Move to ▸ menu and a drop). The body check
/// (`window_can_move_bodies`'s) runs here first, before the store's lock, so an agent's move is
/// refused the same cases; `tab` is the tile's tab item, as that command takes it. A `to_org` of
/// another repo is refused `otherRepo`. A stale base is a `{conflict}` the caller replays once
/// from the heads (a `collided` one never), and nothing is written then.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn window_move_tile(
    app: tauri::AppHandle,
    window: tauri::Window,
    flag: tauri::State<'_, crate::flags::TilesFlag>,
    org: String,
    to_org: Option<String>,
    from_file: GroupFileRef,
    from_rev: u64,
    to_file: GroupFileRef,
    to_rev: Option<u64>,
    leaf_id: String,
    zone: Option<serde_json::Value>,
    tab: Option<crate::windows::item_key::ItemKey>,
) -> Result<MoveReply, String> {
    use crate::windows::item_key::{ItemKey, TerminalTabRow};
    use crate::windows::moves::{body_facts, can_move_bodies, CanMoveChecks};
    use crate::windows::registry::WindowRegistry;
    use tauri::Manager;
    let tiles = flag.is_on();
    move_gate(tiles)?;
    if Option::is_some_and(Option::as_deref(&to_org), |other| other != org) {
        return Ok(MoveReply::refused("otherRepo", None));
    }
    let mv = tile_move(&from_file, from_rev, &to_file, to_rev, &leaf_id, zone.as_ref())?;
    let registry = app.state::<WindowRegistry>();
    let Some(to_window) = WindowRegistry::showing(&registry, &org, &to_file.id) else {
        return Ok(MoveReply::refused("noWindow", None));
    };
    let teams: std::collections::HashMap<String, String> = {
        let mirror = app.state::<crate::mcp::state::McpViewerState>();
        let viewer = crate::mcp::state::McpViewerState::get(&mirror);
        let rows: Vec<TerminalTabRow> =
            serde_json::from_value(viewer["terminalTabs"].clone()).unwrap_or_default();
        rows.into_iter().map(|row| (row.id, row.team)).collect()
    };
    // A tile with no key has its body in `main` and nothing to ask.
    if let Some(key) = ItemKey::for_tile(&leaf_id, &teams) {
        let facts = body_facts(&app, &key, tab).await;
        let checks = app.state::<CanMoveChecks>();
        let answers = can_move_bodies(&app, &registry, &checks, &[(key, facts)], &to_window).await;
        if let Some(no) = answers.into_iter().find(|answer| !answer.ok) {
            return Ok(MoveReply::refused(
                no.reason.as_deref().unwrap_or("refused"),
                no.text,
            ));
        }
    }
    let writer = Writer::Person {
        window: String::from(tauri::Window::label(&window)),
    };
    await_blocking("window_move_tile", move || {
        let store = store_for(&app, tiles, &org)?;
        let reply = move_reply(GroupStore::move_tile(&store, &mv, &writer))?;
        if let MoveReply::Moved(_) = reply {
            for id in [&mv.to, &mv.from] {
                if let Err(e) = crate::live_hub::groups::publish_change(&app, &store, id) {
                    log::warn!(target: "group_store", "could not publish a group change: {e}");
                }
            }
        }
        Ok(reply)
    })
    .await
}

/// The older Notes tile (`notes:scratch`) in `org`'s group files names the note `id` now
/// (`notes:<id>`): tile trees and closed entries, never a window's pins. The front end runs it at
/// every launch with the note that tile showed; once nothing holds the old key it writes nothing.
/// Returns how many groups it wrote: 0 with the tiles flag off.
#[tauri::command]
pub async fn notes_tile_follow(
    app: tauri::AppHandle,
    flag: tauri::State<'_, crate::flags::TilesFlag>,
    org: String,
    id: String,
) -> Result<usize, String> {
    if !crate::records::notes::is_valid_note_id(&id) {
        return Err(String::from("A notes id is a local id."));
    }
    let tiles = crate::flags::TilesFlag::is_on(&flag);
    await_blocking("notes_tile_follow", move || {
        let store = store_for(&app, tiles, &org)?;
        super::rewrite_refs::follow_notes_tile(&app, &store, &id)
    })
    .await
}

/// The calling window's pins, from the active org's group folder: none when no org is active.
/// Refused with tiles off.
#[tauri::command]
pub async fn window_pins_read(
    app: tauri::AppHandle,
    window: tauri::Window,
    flag: tauri::State<'_, crate::flags::TilesFlag>,
) -> Result<Vec<String>, String> {
    let tiles = flag.is_on();
    let label = String::from(tauri::Window::label(&window));
    await_blocking("window_pins_read", move || {
        let store = active_store(&app, tiles)?;
        read_pins(tiles, store.as_ref(), &label)
    })
    .await
}

/// Replaces the calling window's pins with `keys`, in one write.
#[tauri::command]
pub async fn window_pins_write(
    app: tauri::AppHandle,
    window: tauri::Window,
    flag: tauri::State<'_, crate::flags::TilesFlag>,
    keys: Vec<String>,
) -> Result<PinsReply, String> {
    let tiles = flag.is_on();
    let label = String::from(tauri::Window::label(&window));
    await_blocking("window_pins_write", move || {
        let store = active_store(&app, tiles)?;
        write_pins(tiles, store.as_ref(), &label, keys)
    })
    .await
}

/// Where the group file `id` is, for Open file on a group row that can't be read: the existing
/// file the id names, checked by the store. Refused with tiles off.
pub fn reveal_target(
    tiles: bool,
    store: &GroupStore,
    id: &str,
) -> Result<std::path::PathBuf, String> {
    if !tiles {
        return Err("tiles are off".into());
    }
    store.file_to_reveal(id).map_err(|e| e.to_string())
}

/// Selects the group file `id` of the context repo `org` in the file manager. Never opens it and
/// never writes it.
#[tauri::command]
pub async fn group_reveal(
    app: tauri::AppHandle,
    flag: tauri::State<'_, crate::flags::TilesFlag>,
    org: String,
    id: String,
) -> Result<(), String> {
    let tiles = flag.is_on();
    await_blocking("group_reveal", move || {
        let path = reveal_target(tiles, &store_for(&app, tiles, &org)?, &id)?;
        crate::shared::opener::open(crate::shared::opener::Open::Reveal(&path))
            .map_err(|e| format!("failed to open the file manager: {e}"))
    })
    .await
}

/// Shows the group file `file` of the context repo `org` in the calling window. Refused with
/// `shownIn`, naming the window, while another window shows it; refused with tiles off.
#[tauri::command]
pub fn group_show(
    app: tauri::AppHandle,
    window: tauri::Window,
    registry: tauri::State<'_, crate::windows::registry::WindowRegistry>,
    flag: tauri::State<'_, crate::flags::TilesFlag>,
    org: String,
    file: GroupFileRef,
) -> Result<Reply, String> {
    let layout = super::shown_in::layout_ref(&org, &file);
    let tiles = crate::flags::TilesFlag::is_on(&flag);
    super::shown_in::show(
        &registry,
        &app,
        tauri::Window::label(&window),
        layout,
        tiles,
    )
}

#[cfg(test)]
#[path = "commands_tests.rs"]
mod tests;
