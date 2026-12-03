// SPDX-License-Identifier: MIT
//! Where an agent's `tile_open` lands, and the read of an arrangement `group_get` returns.
//!
//! [`land`] is the landing rule, the twin of `landTile` in `src/features/groups/landing.ts`; one
//! table, `tests/fixtures/tile-landing.json`, holds the cases both sides must agree on. In order:
//!
//! 0. a ref from another context repo that the window hasn't pinned is refused `pinFirst`;
//! 1. a ref already in the tree, as a tile or a tab, is `existing` and nothing is written;
//! 2. a ref the window has pinned is placed (`pinned`);
//! 3. beside the calling agent's tile, as a split after it (`besideAgent`);
//! 4. else at the end of the arrangement, in the background (`backgroundTab`).
//!
//! [`landing_window`] picks the window: the one whose shown file holds the calling agent's tile,
//! else `main`. It never focuses or raises a window.
//!
//! An agent's opens are remembered per file in memory ([`placed_by`]), so a read can say which
//! tiles an agent placed; the group file itself doesn't hold it.

use std::collections::BTreeMap;
use std::sync::{Mutex, OnceLock, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::commands::GroupFileRef;
use super::leaf_id::{leaf_ref_problem, Layer};
use super::ops::{KitOp, Side};
use super::shape::{Axis, GroupFile, OwnerKind, SavedNode};
use super::store::GroupStore;
use super::verb::{agent_write, resolve_window, RefusalReason, Reply, WindowChoice};
use crate::windows::label::MAIN_LABEL;
use crate::windows::registry::{Locked, WindowRegistry};
use crate::windows::target::MainOnly;

/// Where a `tile_open` landed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Landing {
    Existing,
    Pinned,
    BesideAgent,
    BackgroundTab,
}

/// Why a `tile_open` can't land: the one refusal the rule itself makes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PinFirst;

/// The context repo a tile ref belongs to, or `None` for a machine-local ref, which names none.
pub fn ref_org(tile: &str) -> Option<&str> {
    let (kind, rest) = tile.split_once(':')?;
    match kind {
        "agent" | "doc" => rest.split_once(':').map(|(org, _)| org),
        "inbox" => Some(rest),
        "dashboard" => {
            let (scope, rest) = rest.split_once(':')?;
            match scope {
                "team" => rest.split_once(':').map(|(org, _)| org),
                _ => rest.split_once('/').map(|(org, _)| org),
            }
        }
        _ => None,
    }
    .filter(|org| !org.is_empty())
}

/// The id of the leaf in `node` that is `tile` or holds it as a tab.
pub fn leaf_holding<'a>(node: &'a SavedNode, tile: &str) -> Option<&'a str> {
    match node {
        SavedNode::Leaf { id, tabs, .. } => {
            (id == tile || tabs.iter().any(|tab| tab == tile)).then_some(id.as_str())
        }
        SavedNode::Split { children, .. } => children.iter().find_map(|c| leaf_holding(c, tile)),
    }
}

/// The landing rule: where `tile` lands in `tree`, a file of the context repo `file_org`, for the
/// agent whose tile key is `caller`, in a window that has pinned `pins`.
pub fn land(
    tree: Option<&SavedNode>,
    tile: &str,
    file_org: &str,
    caller: Option<&str>,
    pins: &[String],
) -> Result<(Landing, Vec<KitOp>), PinFirst> {
    let pinned = pins.iter().any(|pin| pin == tile);
    if ref_org(tile).is_some_and(|org| org != file_org) && !pinned {
        return Err(PinFirst);
    }
    let holding = |key: &str| tree.and_then(|root| leaf_holding(root, key));
    if holding(tile).is_some() {
        return Ok((Landing::Existing, vec![]));
    }
    let place = || KitOp::Place {
        leaf_id: tile.to_owned(),
    };
    if pinned {
        return Ok((Landing::Pinned, vec![place()]));
    }
    if let Some(beside) = caller.and_then(holding) {
        return Ok((
            Landing::BesideAgent,
            vec![KitOp::SplitAt {
                target_leaf_id: beside.to_owned(),
                axis: Axis::Row,
                side: Side::After,
                leaf_id: tile.to_owned(),
            }],
        ));
    }
    Ok((Landing::BackgroundTab, vec![place()]))
}

/// The agent tile key a session handle names (`_worker/<org>/<team>/<name>` is
/// `agent:<org>:<team>/<name>`), or `None` for a handle no agent has. The twin of
/// `agentKeyOfHandle` in `src/features/viewer/lib/session-of-agent-key.ts`.
pub fn agent_key_of_handle(handle: &str) -> Option<String> {
    let parts: Vec<&str> = handle.split('/').collect();
    if parts.first() != Some(&"_worker") || parts.len() < 4 {
        return None;
    }
    let (org, rest) = parts[1..].split_at(parts.len() - 3);
    let [team, name] = rest else { return None };
    Some(format!("agent:{}:{team}/{name}", org.join("/")))
}

/// A window's shown file: its label, and the org and file id its `layoutRef`
/// (`<org>:<file id>`) names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shown {
    pub window: String,
    pub org: String,
    pub id: String,
}

fn shown(locked: &Locked<'_>, label: &str) -> Option<Shown> {
    let layout = Locked::layout_ref_of(locked, label)?;
    let (org, id) = layout.split_once(':')?;
    Some(Shown {
        window: label.to_owned(),
        org: org.to_owned(),
        id: id.to_owned(),
    })
}

/// The file the window `label` shows, if it shows one.
pub fn shown_in_window(registry: &WindowRegistry, label: &str) -> Option<Shown> {
    shown(&WindowRegistry::locked(registry), label)
}

/// The window an open lands in: the ready window whose shown file holds `caller`'s tile, else
/// `main`, with the file it shows; `None` when that window shows none. `tree` reads a file's
/// tree. The registry's lock is released before any file is read.
pub fn landing_window(
    registry: &WindowRegistry,
    caller: Option<&str>,
    tree: impl Fn(&Shown) -> Option<SavedNode>,
) -> Option<Shown> {
    let windows: Vec<Shown> = {
        let locked = WindowRegistry::locked(registry);
        Locked::window_labels(&locked)
            .iter()
            .filter(|label| !Locked::is_pending(&locked, label))
            .filter_map(|label| shown(&locked, label))
            .collect()
    };
    if let Some(caller) = caller {
        let holder = windows
            .iter()
            .find(|shown| tree(shown).is_some_and(|root| leaf_holding(&root, caller).is_some()));
        if let Some(holder) = holder {
            return Some(holder.clone());
        }
    }
    windows.into_iter().find(|shown| shown.window == MAIN_LABEL)
}

type PlacedBy = BTreeMap<String, BTreeMap<String, String>>;

fn placed_by_book() -> &'static Mutex<PlacedBy> {
    static BOOK: OnceLock<Mutex<PlacedBy>> = OnceLock::new();
    BOOK.get_or_init(Mutex::default)
}

/// Remembers that the agent `agent` placed `tile` in the file `id` of `org`.
pub fn note_placed_by(org: &str, id: &str, tile: &str, agent: &str) {
    placed_by_book()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .entry(format!("{org}:{id}"))
        .or_default()
        .insert(tile.to_owned(), agent.to_owned());
}

/// The agents that placed tiles in the file `id` of `org`, by tile key.
pub fn placed_by(org: &str, id: &str) -> BTreeMap<String, String> {
    placed_by_book()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(&format!("{org}:{id}"))
        .cloned()
        .unwrap_or_default()
}

fn cells(node: &SavedNode, placed: &BTreeMap<String, String>, out: &mut Vec<Value>) {
    match node {
        SavedNode::Leaf {
            id, tabs, active, ..
        } => {
            let keys: Vec<&String> = if tabs.is_empty() {
                vec![id]
            } else {
                tabs.iter().collect()
            };
            let front = if active.is_empty() { id } else { active };
            let tiles: Vec<Value> = keys
                .into_iter()
                .map(|key| json!({ "tileKey": key, "placedBy": placed.get(key) }))
                .collect();
            out.push(json!({ "id": id, "tiles": tiles, "front": front }));
        }
        SavedNode::Split { children, .. } => {
            for child in children {
                cells(child, placed, out);
            }
        }
    }
}

/// The arrangement of the file `id` of `org`, as `group_get` returns it: its cells in reading
/// order, each with its tiles, the front one, and which agent placed each tile (`null` for one no
/// agent opened in this session of the app).
pub fn arrangement(org: &str, id: &str, file: &GroupFile) -> Value {
    let placed = placed_by(org, id);
    let mut out = Vec::new();
    if let Some(root) = &file.root {
        cells(root, &placed, &mut out);
    }
    json!({
        "org": org,
        "id": id,
        "owner": file.owner,
        "rev": file.rev,
        "cells": out,
    })
}

/// A `tile_open` that landed: the window and file, the tile, where it landed and the file's
/// `rev` after it.
#[derive(Debug, Clone, PartialEq)]
pub struct Opened {
    pub shown: Shown,
    pub tile: String,
    pub landing: Landing,
    pub rev: u64,
}

/// What a `tile_open` did: its reply, what landed (none for `existing` or a refusal), and the
/// window a `pinFirst` refusal asks the person in.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenOutcome {
    pub reply: Reply,
    pub opened: Option<Opened>,
    pub pin_first: Option<Shown>,
}

impl OpenOutcome {
    fn reply(reply: Reply) -> Self {
        OpenOutcome {
            reply,
            opened: None,
            pin_first: None,
        }
    }
}

/// `tile_open` of `tile` for the MCP session `session`, whose agent tile key is `caller`. With
/// no `window` it lands by [`landing_window`] and [`land`]; a named window lands in the file it
/// shows. `store_for` opens an org's group store. It writes as `Writer::Agent` and never
/// focuses or raises a window. `tiles` is the session's tiles flag.
pub fn open_tile(
    registry: &WindowRegistry,
    store_for: impl Fn(&str) -> Result<GroupStore, String>,
    tiles: bool,
    session: &str,
    caller: Option<&str>,
    tile: &str,
    window: Option<WindowChoice>,
) -> Result<OpenOutcome, String> {
    if !tiles {
        return Ok(OpenOutcome::reply(Reply::refused(
            RefusalReason::FlagOff,
            None,
        )));
    }
    if let Some(why) = leaf_ref_problem(tile, Layer::Private) {
        return Ok(OpenOutcome::reply(Reply::validation(why)));
    }
    let shown = match window {
        Some(choice) => match resolve_window(registry, &MainOnly, Some(choice)) {
            Ok(label) => shown_in_window(registry, &label),
            Err(reply) => return Ok(OpenOutcome::reply(reply)),
        },
        None => landing_window(registry, caller, |shown| {
            store_for(&shown.org).ok()?.group_head(&shown.id).ok()??.1
        }),
    };
    let Some(shown) = shown else {
        return Ok(OpenOutcome::reply(Reply::validation(
            "no window shows a workspace or group to open it in; open one first",
        )));
    };
    let store = store_for(&shown.org)?;
    let pins = store
        .window_pins(&shown.window)
        .map_err(|e| e.to_string())?;
    let owner = store
        .load(&shown.id)
        .map_or(OwnerKind::Workspace, |loaded| loaded.file.owner);
    let file = GroupFileRef {
        owner,
        id: shown.id.clone(),
    };
    let mut landed = Landing::Existing;
    let written = agent_write(&store, session, &file, |head| {
        match land(head, tile, &shown.org, caller, &pins) {
            Err(PinFirst) => Err(Reply::refused(RefusalReason::PinFirst, None)),
            Ok((landing, ops)) => {
                landed = landing;
                if ops.is_empty() {
                    Err(Reply::Ok {
                        result: Value::Null,
                    })
                } else {
                    Ok(ops)
                }
            }
        }
    })?;
    let result = |rev: u64| {
        json!({
            "tileKey": tile,
            "org": shown.org,
            "groupId": shown.id,
            "rev": rev,
            "landing": landed,
        })
    };
    Ok(match written {
        Ok(placed) => OpenOutcome {
            reply: Reply::Ok {
                result: result(placed.rev),
            },
            opened: Some(Opened {
                shown,
                tile: tile.to_owned(),
                landing: landed,
                rev: placed.rev,
            }),
            pin_first: None,
        },
        Err(Reply::Ok { .. }) => {
            let rev = store
                .group_head(&shown.id)
                .ok()
                .flatten()
                .map_or(0, |(rev, _, _)| rev);
            OpenOutcome::reply(Reply::Ok {
                result: result(rev),
            })
        }
        Err(
            reply @ Reply::Refused {
                reason: RefusalReason::PinFirst,
                ..
            },
        ) => OpenOutcome {
            reply,
            opened: None,
            pin_first: Some(shown),
        },
        Err(reply) => OpenOutcome::reply(reply),
    })
}

#[cfg(test)]
#[path = "landing_tests.rs"]
mod tests;
