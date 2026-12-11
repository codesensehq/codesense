// SPDX-License-Identifier: MIT
//! Where an agent's `tile_open` lands, and the read of an arrangement `group_get` returns.
//!
//! [`land`] is the landing rule, the twin of `landTile` in `src/features/groups/landing.ts`; one
//! table, `tests/fixtures/tile-landing.json`, holds the cases both sides must agree on. In order:
//!
//! 0. a ref from another context repo that the window hasn't pinned is refused `pinFirst`;
//! 1. a ref already in the tree, as a tile or a tab, is `existing` and nothing is written;
//! 2. a ref the window has pinned is placed (`pinned`);
//! 3. beside the calling agent's own tile, as a split after it (`besideAgent`);
//! 4. with the agent's workspace in the tree as a tab of a tile group, a tab in that group
//!    (`agentTile`, nothing written: the window adds the tab); with the workspace a tile of its
//!    own (not a tile group: an agent in a pane, or its workspace's own tile), or the only tile,
//!    a split after it (`besideAgent`), so the tile is a group of its own that the other tile
//!    tools can name;
//! 5. with the current workspace in the tree, a tab in the window's focused tile (`focusedTile`,
//!    nothing written);
//! 6. else at the end of the arrangement, in the background (`backgroundTab`).
//!
//! [`landing_window`] picks the window: the one whose shown file holds the agent's workspace or
//! its tile, else `main`. It never focuses or raises a window. [`workspace_leaf`] finds the
//! agent's workspace from its session's chat room, by the rule a click on the agent follows.
//!
//! [`landed_group`] names the tile group the ref is in after the open, by the `tileId` that
//! `tile_list`, `tile_move`, `tile_close` and `tile_open`'s `target.group` take: `tile_open`
//! returns it as `groupId`, and the group file it wrote as `fileId`.
//!
//! An agent's opens are remembered per file in memory ([`placed_by`]), so a read can say which
//! tiles an agent placed; the group file itself doesn't hold it.

use std::collections::{BTreeMap, BTreeSet};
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
    /// A tab in the tile group holding the agent's workspace as a tab; the window adds it, the
    /// file is unchanged.
    AgentTile,
    /// A tab in the window's focused tile; the window adds it, the file is unchanged.
    FocusedTile,
    BackgroundTab,
}

impl Landing {
    /// Whether the window adds the tab itself, with nothing written to the file.
    pub fn joins(self) -> bool {
        matches!(self, Landing::AgentTile | Landing::FocusedTile)
    }
}

/// Who opens: the calling agent's tile key, the leaf of its own workspace, and the leaf of the
/// current workspace, each `None` when unknown.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Caller<'a> {
    pub tile: Option<&'a str>,
    pub workspace: Option<&'a str>,
    pub current: Option<&'a str>,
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

fn leaf_count(node: &SavedNode) -> usize {
    match node {
        SavedNode::Leaf { .. } => 1,
        SavedNode::Split { children, .. } => children.iter().map(leaf_count).sum(),
    }
}

/// The landing rule: where `tile` lands in `tree`, a file of the context repo `file_org`, for
/// `caller`, in a window that has pinned `pins`.
pub fn land(
    tree: Option<&SavedNode>,
    tile: &str,
    file_org: &str,
    caller: Caller<'_>,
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
    let split_after = |target: &str| {
        vec![KitOp::SplitAt {
            target_leaf_id: target.to_owned(),
            axis: Axis::Row,
            side: Side::After,
            leaf_id: tile.to_owned(),
        }]
    };
    if let Some(beside) = caller.tile.and_then(holding) {
        return Ok((Landing::BesideAgent, split_after(beside)));
    }
    if let Some(home) = caller.workspace.and_then(holding) {
        // A workspace that is a tile of its own is not a tile group: a tab joined to it could
        // not be named back by the other tile tools, so the ref opens as a group beside it.
        let own_tile = caller.workspace == Some(home);
        if own_tile || tree.is_some_and(|root| leaf_count(root) == 1) {
            return Ok((Landing::BesideAgent, split_after(home)));
        }
        return Ok((Landing::AgentTile, vec![]));
    }
    if caller.current.and_then(holding).is_some() {
        return Ok((Landing::FocusedTile, vec![]));
    }
    Ok((Landing::BackgroundTab, vec![place()]))
}

/// The `tileId` of the tile group `tile` is in once it has landed as `landing` in `tree` (the
/// file's head before the open), as `tile_list` names a group: the ref's own leaf for a placed
/// or split tile, the leaf holding it for an `existing` one, the group holding the agent's
/// workspace for `agentTile`. `None` for `focusedTile`, whose group the window picks.
pub fn landed_group(
    tree: Option<&SavedNode>,
    tile: &str,
    caller: Caller<'_>,
    landing: Landing,
) -> Option<String> {
    let holding = |key: &str| tree.and_then(|root| leaf_holding(root, key));
    match landing {
        Landing::Pinned | Landing::BesideAgent | Landing::BackgroundTab => Some(tile),
        Landing::Existing => holding(tile),
        Landing::AgentTile => caller.workspace.and_then(holding),
        Landing::FocusedTile => None,
    }
    .map(str::to_owned)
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

/// The window an open lands in: the ready window whose shown file holds the first of `keys` one
/// does (the calling agent's tile, then its workspace's leaf), else `main`, with the file it
/// shows; `None` when that window shows none. `tree` reads a file's tree. The registry's lock is
/// released before any file is read.
pub fn landing_window(
    registry: &WindowRegistry,
    keys: &[&str],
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
    if !<[&str]>::is_empty(keys) {
        let trees: Vec<Option<SavedNode>> = Iterator::collect(windows.iter().map(&tree));
        for key in keys {
            let holder = Iterator::find(&mut windows.iter().zip(&trees), |(_, root)| {
                Option::as_ref(root).is_some_and(|root| leaf_holding(root, key).is_some())
            });
            if let Some((holder, _)) = holder {
                return Some(holder.clone());
            }
        }
    }
    windows.into_iter().find(|shown| shown.window == MAIN_LABEL)
}

/// An open workspace as a leaf of its team's foreground: the team key (`<org>:<team>`) and the
/// leaf id (the workspace's id).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceLeaf {
    pub team_key: String,
    pub leaf: String,
}

impl WorkspaceLeaf {
    /// The flat foreground file of the workspace's team, in `main`: where an open lands when no
    /// window says which file it shows.
    pub fn main_foreground(&self) -> Option<Shown> {
        let (org, _) = self.team_key.split_once(':')?;
        Some(Shown {
            window: MAIN_LABEL.to_owned(),
            org: org.to_owned(),
            id: super::file_id::foreground_file_id(&self.team_key, None),
        })
    }
}

/// The team keys of the viewer mirror's `workspaces`, `active` first.
fn teams_of<'a>(viewer: &'a Value, active: Option<&'a str>) -> Vec<&'a str> {
    let mut teams: Vec<&str> = viewer
        .get("workspaces")
        .and_then(Value::as_object)
        .map(|by_team| Iterator::collect(serde_json::Map::keys(by_team).map(String::as_str)))
        .unwrap_or_default();
    if let Some(active) = active {
        if let Some(at) = Iterator::position(&mut teams.iter(), |team| *team == active) {
            let team = teams.remove(at);
            teams.insert(0, team);
        }
    }
    teams
}

/// The open workspace a session's chat room `room` names, from the viewer mirror `viewer`: the
/// named (`ws:<slug>`) or folder (`generic:<dir>`) workspace of that id, or the story workspace
/// of the story `story:<id>` names. The room is the session's own workspace, by the rule a click
/// on the agent follows (`workspace_for_session`). The active team's workspace comes first.
pub fn workspace_leaf(viewer: &Value, room: &str, active: Option<&str>) -> Option<WorkspaceLeaf> {
    let story = room.strip_prefix("story:");
    if story.is_none() && !room.starts_with("ws:") && !room.starts_with("generic:") {
        return None;
    }
    Iterator::find_map(&mut teams_of(viewer, active).into_iter(), |team| {
        let list = Value::as_array(&viewer["workspaces"][team])?;
        Iterator::find_map(&mut list.iter(), |ws| {
            let id = ws.get("id").and_then(Value::as_str)?;
            let hit = match story {
                Some(story) => {
                    ws.get("kind").and_then(Value::as_str) == Some("story")
                        && ws.get("storyId").and_then(Value::as_str).unwrap_or(id) == story
                }
                None => id == room,
            };
            hit.then(|| WorkspaceLeaf {
                team_key: team.to_owned(),
                leaf: id.to_owned(),
            })
        })
    })
}

/// The active team's current workspace, from the viewer mirror's `activeWorkspace`.
pub fn current_workspace_leaf(viewer: &Value, active: Option<&str>) -> Option<WorkspaceLeaf> {
    let team = active?;
    let leaf = Option::filter(Value::as_str(&viewer["activeWorkspace"][team]), |id| {
        !str::is_empty(id)
    })?;
    Some(WorkspaceLeaf {
        team_key: team.to_owned(),
        leaf: leaf.to_owned(),
    })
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

/// The agents that placed the tiles the file `id` of `org` still holds, by tile key. A tile it no
/// longer holds was closed since: it is forgotten, so the book keeps only what files show.
pub fn placed_by(org: &str, id: &str, file: &GroupFile) -> BTreeMap<String, String> {
    let mut held = BTreeSet::new();
    if let Some(root) = &file.root {
        tile_keys(root, &mut held);
    }
    let mut book = placed_by_book()
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let key = format!("{org}:{id}");
    let Some(placed) = book.get_mut(&key) else {
        return BTreeMap::new();
    };
    placed.retain(|tile, _| held.contains(tile.as_str()));
    let placed = placed.clone();
    if placed.is_empty() {
        book.remove(&key);
    }
    placed
}

/// Every tile key `node` holds: its leaves and their tabs.
fn tile_keys<'a>(node: &'a SavedNode, into: &mut BTreeSet<&'a str>) {
    match node {
        SavedNode::Leaf { id, tabs, .. } => {
            into.insert(id.as_str());
            into.extend(tabs.iter().map(String::as_str));
        }
        SavedNode::Split { children, .. } => {
            for child in children {
                tile_keys(child, into);
            }
        }
    }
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
    let placed = placed_by(org, id, file);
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

/// A `tile_open` that landed: the window and file, the tile, where it landed, the file's `rev`
/// after it, and for a landing the window joins ([`Landing::joins`]) the tile to add the tab to
/// (`None`: the window's focused tile).
#[derive(Debug, Clone, PartialEq)]
pub struct Opened {
    pub shown: Shown,
    pub tile: String,
    pub landing: Landing,
    pub rev: u64,
    pub cell: Option<String>,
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

/// Why `tile_open` refuses a page: as the app's `parseTileRef` says it.
const PAGE_REF_REASON: &str =
    "A page opens from the app's own menus, not by ref. Open it from CodeSense.";

/// `tile_open` of `tile` for the MCP session `session`, opened by `caller`. With no `window` it
/// lands by [`landing_window`] and [`land`], in `home` (the agent's workspace's file, else the
/// current one's) when no window says which file it shows; a named window lands in the file it
/// shows. `store_for` opens an org's group store. It writes as `Writer::Agent` and never
/// focuses or raises a window. `tiles` is the session's tiles flag.
#[allow(clippy::too_many_arguments)]
pub fn open_tile(
    registry: &WindowRegistry,
    store_for: impl Fn(&str) -> Result<GroupStore, String>,
    tiles: bool,
    session: &str,
    caller: Caller<'_>,
    home: Option<Shown>,
    tile: &str,
    window: Option<WindowChoice>,
) -> Result<OpenOutcome, String> {
    if !tiles {
        return Ok(OpenOutcome::reply(Reply::refused(
            RefusalReason::FlagOff,
            None,
        )));
    }
    if tile.starts_with("page:") {
        return Ok(OpenOutcome::reply(Reply::validation(PAGE_REF_REASON)));
    }
    if let Some(why) = leaf_ref_problem(tile, Layer::Private) {
        return Ok(OpenOutcome::reply(Reply::validation(why)));
    }
    let shown = match window {
        Some(choice) => match resolve_window(registry, &MainOnly, Some(choice)) {
            Ok(label) => shown_in_window(registry, &label),
            Err(reply) => return Ok(OpenOutcome::reply(reply)),
        },
        None => {
            let keys: Vec<&str> = Iterator::collect(Iterator::flatten(
                [caller.tile, caller.workspace].into_iter(),
            ));
            landing_window(registry, &keys, |shown| {
                let store = Result::ok(store_for(&shown.org))?;
                Result::ok(GroupStore::group_head(&store, &shown.id))??.1
            })
            .or(home)
        }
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
    let mut group: Option<String> = None;
    let written = agent_write(&store, session, &file, |head| {
        match land(head, tile, &shown.org, caller, &pins) {
            Err(PinFirst) => Err(Reply::refused(RefusalReason::PinFirst, None)),
            Ok((landing, ops)) => {
                landed = landing;
                group = landed_group(head, tile, caller, landing);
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
            "groupId": group,
            "fileId": shown.id,
            "rev": rev,
            "landing": landed,
        })
    };
    let cell = match landed {
        Landing::AgentTile => Option::clone(&group),
        _ => None,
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
                cell,
            }),
            pin_first: None,
        },
        Err(Reply::Ok { .. }) => {
            let rev = store
                .group_head(&shown.id)
                .ok()
                .flatten()
                .map_or(0, |(rev, _, _)| rev);
            OpenOutcome {
                reply: Reply::Ok {
                    result: result(rev),
                },
                // A joined tab is the window's to add: it is told, as for a written open.
                opened: landed.joins().then(|| Opened {
                    shown: shown.clone(),
                    tile: tile.to_owned(),
                    landing: landed,
                    rev,
                    cell,
                }),
                pin_first: None,
            }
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
