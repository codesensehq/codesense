// SPDX-License-Identifier: MIT
//! The agent's tile reads and opens: `group_list` and `group_get` read the group store (not
//! gated), and `tile_open` lands a tile by the landing rule (`groups::landing`) and tells the
//! landing window, which marks the tile and posts the status line. `pane_open` is its alias with
//! the tiles flag on. Nothing here moves keyboard focus or raises a window.

use rmcp::schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{Emitter, EventTarget, Manager};

use crate::groups::commands::{active_store, store_for};
use crate::groups::landing::{
    arrangement, current_workspace_leaf, note_placed_by, open_tile, shown_in_window,
    workspace_leaf, Caller, Landing, Shown, WorkspaceLeaf,
};
use crate::groups::shape::OwnerKind;
use crate::groups::store::StoreError;
use crate::groups::verb::{resolve_window, RefusalReason, Reply};
use crate::windows::registry::WindowRegistry;

/// Told to the landing window when an agent's open lands: it marks the tile and posts the line.
pub const AGENT_OPENED_EVENT: &str = "tiles:agent-opened";
/// Told to the landing window when an open is refused pin-first: it asks the person to pin.
pub const PIN_FIRST_EVENT: &str = "tiles:pin-first";

/// `group_list` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupListParams {
    /// The context repo; the active one when omitted.
    #[serde(default)]
    pub org: Option<String>,
    /// Only files of this kind: `workspace`, `group` or `starter`.
    #[serde(default)]
    pub owner: Option<String>,
}

/// `group_get` inputs: a file by `id` (and `org`), or the file a window shows.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GroupGetParams {
    /// The group file's id, from group_list.
    #[serde(default)]
    pub id: Option<String>,
    /// The context repo of `id`; the active one when omitted.
    #[serde(default)]
    pub org: Option<String>,
    /// A window's number (1 is the main window): the file it shows. With neither `id` nor
    /// `window`, the focused window's.
    #[serde(default)]
    pub window: Option<u32>,
}

/// `tile_list` inputs: none.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileListParams {}

/// `tile_rename` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileRenameParams {
    /// The group's `tileId`, from tile_list.
    pub tile_id: String,
    /// The new name; empty puts the default back.
    pub name: String,
}

/// `tile_minimize` and `tile_restore` inputs: a group by `tileId` or by its exact `name`.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileGroupParams {
    /// The group's `tileId`, from tile_list.
    #[serde(default)]
    pub tile_id: Option<String>,
    /// The group's exact name, as tile_list shows it.
    #[serde(default)]
    pub name: Option<String>,
}

/// The viewer's request op and arguments for a tile-group tool, or why the call is invalid.
pub fn group_request(
    tool: &str,
    tile_id: Option<&str>,
    name: Option<&str>,
    session: &str,
) -> Result<(&'static str, Value), String> {
    let has = |v: Option<&str>| v.is_some_and(|v| !v.trim().is_empty());
    match tool {
        "tile_list" => Ok(("tile.list", json!({}))),
        "tile_rename" => {
            if !has(tile_id) {
                return Err("give the tileId of the group to rename".into());
            }
            Ok((
                "tile.rename",
                json!({ "tileId": tile_id, "name": name.unwrap_or(""), "session": session }),
            ))
        }
        "tile_minimize" | "tile_restore" => {
            if !has(tile_id) && !has(name) {
                return Err("give a tileId or a name".into());
            }
            let op = if tool == "tile_minimize" {
                "tile.minimize"
            } else {
                "tile.restore"
            };
            Ok((op, json!({ "tileId": tile_id, "name": name })))
        }
        other => Err(format!("{other} is not a tile group tool")),
    }
}

/// A viewer failure as the tool's reply: `validation` with the viewer's message.
pub fn group_reply(result: Result<Value, String>) -> Value {
    match result {
        Ok(result) => json!({ "status": "ok", "result": result }),
        Err(message) => json!({ "status": "validation", "message": message }),
    }
}

#[cfg(test)]
mod file_area_tool_tests {
    use super::*;

    #[test]
    fn an_open_in_the_file_area_needs_a_ref() {
        assert!(file_area_request("tile_open", None, None).is_err());
        assert!(file_area_request("tile_open", Some(" "), None).is_err());
        let (op, args) = file_area_request("tile_open", Some("doc:a:b/x.md"), None).unwrap();
        assert_eq!(op, "tile.openInFileArea");
        assert_eq!(args["ref"], "doc:a:b/x.md");
    }

    #[test]
    fn a_send_needs_a_workspace_and_takes_a_ref_or_the_shown_tab() {
        assert!(file_area_request("tile_send", Some("doc:a:b/x.md"), None).is_err());
        let (op, args) = file_area_request("tile_send", None, Some("Review")).unwrap();
        assert_eq!(op, "tile.send");
        assert_eq!(args["workspace"], "Review");
        assert!(args["ref"].is_null());
        let named = file_area_request("tile_send", Some("page:settings"), Some("Review")).unwrap();
        assert_eq!(named.1["ref"], "page:settings");
    }

    #[test]
    fn the_area_target_reads_as_file_area_and_refuses_anything_else() {
        let target: TileOpenTarget = serde_json::from_value(json!({ "area": "fileArea" })).unwrap();
        assert_eq!(target.area, Some(TileOpenArea::FileArea));
        assert!(serde_json::from_value::<TileOpenTarget>(json!({ "area": "bottom" })).is_err());
    }

    #[test]
    fn a_send_params_ref_is_named_ref() {
        let params: TileSendParams =
            serde_json::from_value(json!({ "ref": "doc:a:b/x.md", "workspace": "Sprint" }))
                .unwrap();
        assert_eq!(params.tile.as_deref(), Some("doc:a:b/x.md"));
        assert!(serde_json::from_value::<TileSendParams>(json!({ "ref": "x" })).is_err());
    }
}

#[cfg(test)]
mod group_tool_tests {
    use super::*;

    #[test]
    fn rename_needs_a_tile_id_and_passes_an_empty_name_through() {
        assert!(group_request("tile_rename", None, Some("x"), "s").is_err());
        let (op, args) = group_request("tile_rename", Some("t1"), Some(""), "s1").unwrap();
        assert_eq!(op, "tile.rename");
        assert_eq!(args["name"], "");
        assert_eq!(args["session"], "s1");
    }

    #[test]
    fn minimize_and_restore_take_an_id_or_a_name() {
        assert!(group_request("tile_minimize", None, None, "s").is_err());
        assert!(group_request("tile_restore", Some(" "), None, "s").is_err());
        let by_name = group_request("tile_minimize", None, Some("calm-fox"), "s").unwrap();
        assert_eq!(by_name.0, "tile.minimize");
        let by_id = group_request("tile_restore", Some("t2"), None, "s").unwrap();
        assert_eq!(by_id.0, "tile.restore");
        assert_eq!(
            group_request("tile_list", None, None, "s").unwrap().0,
            "tile.list"
        );
    }

    #[test]
    fn a_viewer_failure_is_a_validation_reply() {
        let reply = group_reply(Err("no group named x".into()));
        assert_eq!(reply["status"], "validation");
        assert_eq!(reply["message"], "no group named x");
        assert_eq!(group_reply(Ok(json!({"a": 1})))["status"], "ok");
    }
}

/// A place `tile_open` can land other than a window's file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum TileOpenArea {
    /// The main window's file area, to the right of its workspace, where a nav file click opens.
    FileArea,
}

/// Where `tile_open` lands, when the agent names it.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TileOpenTarget {
    /// A window's number (1 is the main window): it lands in the file that window shows.
    #[serde(default)]
    pub window: Option<u32>,
    /// `fileArea`: open the file in the file area instead, as a tab there (a file or an agent
    /// only). Not with `window`.
    #[serde(default)]
    pub area: Option<TileOpenArea>,
}

/// `tile_send` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileSendParams {
    /// The tile key of the file area's tab to send; the shown tab when omitted.
    #[serde(default, rename = "ref")]
    pub tile: Option<String>,
    /// The workspace to send it to, by the name its pill shows (`Right · name` and `Bottom · name`
    /// for the open slots), as the person's Send list names it.
    pub workspace: String,
}

/// The viewer's request op and arguments for a file-area tool, or why the call is invalid:
/// `tile_open` with the file-area placement (`tile.openInFileArea`), and `tile_send`
/// (`tile.send`), which the viewer runs through the person's own Send.
pub fn file_area_request(
    tool: &str,
    tile: Option<&str>,
    workspace: Option<&str>,
) -> Result<(&'static str, Value), String> {
    let has = |v: Option<&str>| v.is_some_and(|v| !v.trim().is_empty());
    match tool {
        "tile_open" => {
            if !has(tile) {
                return Err("give the ref of the file to open".into());
            }
            Ok(("tile.openInFileArea", json!({ "ref": tile })))
        }
        "tile_send" => {
            if !has(workspace) {
                return Err("give the name of the workspace to send it to".into());
            }
            Ok(("tile.send", json!({ "ref": tile, "workspace": workspace })))
        }
        other => Err(format!("{other} is not a file area tool")),
    }
}

/// `tile_open` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TileOpenParams {
    /// The tile ref to open, e.g. `doc:<org>:<team>/<path>`, `dashboard:team:<org>:<team>/<id>`,
    /// `agent:<org>:<team>/<name>`, `story-page:<id>` or `inbox:<org>`.
    #[serde(rename = "ref")]
    pub tile: String,
    /// Omit to land by the landing rule.
    #[serde(default)]
    pub target: Option<TileOpenTarget>,
}

/// What the landing window is told of an agent's open.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentOpened<'a> {
    org: &'a str,
    group_id: &'a str,
    tile_key: &'a str,
    landing: crate::groups::landing::Landing,
    agent: &'a str,
    rev: u64,
    /// The window adds the tab itself, to `cell` (its focused tile when `None`) of `team_key`.
    join: bool,
    cell: Option<&'a str>,
    team_key: Option<&'a str>,
}

/// What the landing window is told of a pin-first refusal.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PinFirstAsk<'a> {
    org: &'a str,
    group_id: &'a str,
    tile_key: &'a str,
    repo: &'a str,
    agent: &'a str,
}

fn reply_json(reply: &Reply) -> Value {
    serde_json::to_value(reply).unwrap_or(Value::Null)
}

fn org_or_active(org: Option<String>) -> Result<Option<String>, String> {
    if org.is_some() {
        return Ok(org);
    }
    let home = crate::commands::paths::codesense_home_dir()
        .ok_or_else(|| "the CodeSense folder is unavailable".to_string())?;
    Ok(crate::context_repo::scratch_space::active_org(&home))
}

/// `group_list`: the context repo's group files, each `{id, owner, rev, cells}`, or
/// `{id, unreadable: true}`.
pub fn group_list<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tiles: bool,
    params: GroupListParams,
) -> Result<Value, String> {
    if !tiles {
        return Ok(reply_json(&Reply::refused(RefusalReason::FlagOff, None)));
    }
    let owner: Option<OwnerKind> = match params.owner {
        Some(owner) => match serde_json::from_value(Value::String(owner)) {
            Ok(owner) => Some(owner),
            Err(_) => {
                return Ok(reply_json(&Reply::validation(
                    "owner is workspace, group or starter",
                )))
            }
        },
        None => None,
    };
    let store = match org_or_active(params.org)? {
        Some(org) => store_for(app, tiles, &org)?,
        None => match active_store(app, tiles)? {
            Some(store) => store,
            None => return Ok(reply_json(&Reply::validation("no context repo is active"))),
        },
    };
    let mut groups = Vec::new();
    for listed in store.list().map_err(|e| e.to_string())? {
        match listed.file {
            Ok(file) if owner.is_none_or(|owner| owner == file.owner) => {
                let read = arrangement(store.org(), &listed.id, &file);
                groups.push(json!({
                    "id": listed.id,
                    "owner": file.owner,
                    "rev": file.rev,
                    "cells": read["cells"].as_array().map_or(0, Vec::len),
                }));
            }
            Ok(_) => {}
            Err(_) if owner.is_none() => {
                groups.push(json!({ "id": listed.id, "unreadable": true }));
            }
            Err(_) => {}
        }
    }
    Ok(reply_json(&Reply::Ok {
        result: json!({ "org": store.org(), "groups": groups }),
    }))
}

/// The file a `group_get` with no id reads: the window `window` names, else the focused one.
fn shown_for<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    window: Option<u32>,
) -> Result<Option<Shown>, Reply> {
    let Some(registry) = app.try_state::<WindowRegistry>() else {
        return Ok(None);
    };
    let label = match window {
        Some(number) => resolve_window(&registry, &crate::windows::target::MainOnly, {
            Some(number.into())
        })?,
        None => match app.try_state::<crate::windows::focus::FocusTracker>() {
            Some(focus) => resolve_window(&registry, &*focus, None)?,
            None => resolve_window(&registry, &crate::windows::target::MainOnly, None)?,
        },
    };
    Ok(shown_in_window(&registry, &label))
}

/// `group_get`: one file's arrangement, its cells in reading order.
pub fn group_get<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tiles: bool,
    params: GroupGetParams,
) -> Result<Value, String> {
    if !tiles {
        return Ok(reply_json(&Reply::refused(RefusalReason::FlagOff, None)));
    }
    let (org, id) = match params.id {
        Some(id) => match org_or_active(params.org)? {
            Some(org) => (org, id),
            None => return Ok(reply_json(&Reply::validation("no context repo is active"))),
        },
        None => match shown_for(app, params.window) {
            Ok(Some(shown)) => (shown.org, shown.id),
            Ok(None) => {
                return Ok(reply_json(&Reply::validation(
                    "that window shows no workspace or group",
                )))
            }
            Err(reply) => return Ok(reply_json(&reply)),
        },
    };
    let store = store_for(app, tiles, &org)?;
    match store.load(&id) {
        Ok(loaded) => Ok(reply_json(&Reply::Ok {
            result: arrangement(&org, &id, &loaded.file),
        })),
        Err(StoreError::NotFound) => Ok(reply_json(&Reply::validation(format!(
            "no group file {id:?} in {org}"
        )))),
        Err(error) => Err(error.to_string()),
    }
}

/// `get_viewer_state`'s `group`: the focused window's arrangement, as `group_get` returns it;
/// null with the tiles flag off or when it shows none.
pub fn viewer_group<R: tauri::Runtime>(app: &tauri::AppHandle<R>, tiles: bool) -> Value {
    if !tiles {
        return Value::Null;
    }
    let Ok(Some(shown)) = shown_for(app, None) else {
        return Value::Null;
    };
    store_for(app, tiles, &shown.org)
        .ok()
        .and_then(|store| store.load(&shown.id).ok())
        .map_or(Value::Null, |loaded| {
            arrangement(&shown.org, &shown.id, &loaded.file)
        })
}

/// The agent's display name: the last segment of its handle.
fn agent_name(handle: Option<&str>) -> String {
    handle
        .and_then(|h| h.rsplit('/').next())
        .filter(|name| !name.is_empty())
        .unwrap_or("An agent")
        .to_owned()
}

/// Where `session` works: its own workspace and the current one, as foreground leaves, by the
/// viewer mirror. Its workspace follows the rule a click on the agent does (its chat room).
fn workspaces_of<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: &str,
) -> (Option<WorkspaceLeaf>, Option<WorkspaceLeaf>) {
    let Some(viewer) = app.try_state::<super::state::McpViewerState>() else {
        return (None, None);
    };
    let viewer = super::state::McpViewerState::get(&viewer);
    let active = app
        .try_state::<super::state::ActiveTeamState>()
        .and_then(|state| super::state::ActiveTeamState::get(&state))
        .map(|team| format!("{}:{}", team.org_slug, team.team_name));
    let room = app
        .try_state::<crate::commands::dashboard_launch::DashboardLaunchState>()
        .and_then(|launch| {
            crate::commands::dashboard_launch::DashboardLaunchState::workspace_for_session(
                &launch, session,
            )
        });
    let own = room.and_then(|room| workspace_leaf(&viewer, &room, active.as_deref()));
    let current = current_workspace_leaf(&viewer, active.as_deref());
    (own, current)
}

/// `tile_open` of `tile` for `session`, whose verified handle is `handle`. Publishes the group
/// change, and tells the landing window what landed or that the person must pin first.
pub fn tile_open<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tiles: bool,
    session: &str,
    handle: Option<&str>,
    tile: &str,
    window: Option<u32>,
) -> Result<Reply, String> {
    let registry = app
        .try_state::<WindowRegistry>()
        .ok_or_else(|| "the window registry is not ready".to_string())?;
    let agent_tile = handle.and_then(crate::groups::landing::agent_key_of_handle);
    let (own, current) = workspaces_of(app, session);
    let caller = Caller {
        tile: agent_tile.as_deref(),
        workspace: own.as_ref().map(|ws| String::as_str(&ws.leaf)),
        current: current.as_ref().map(|ws| String::as_str(&ws.leaf)),
    };
    let home_of = own.as_ref().or(current.as_ref());
    let outcome = open_tile(
        &registry,
        |org| store_for(app, tiles, org),
        tiles,
        session,
        caller,
        home_of.and_then(WorkspaceLeaf::main_foreground),
        tile,
        window.map(Into::into),
    )?;
    let agent = agent_name(handle);
    if let Some(opened) = &outcome.opened {
        note_placed_by(&opened.shown.org, &opened.shown.id, &opened.tile, &agent);
        let store = store_for(app, tiles, &opened.shown.org)?;
        // The write is placed whatever the publish does; the window reads the head on its
        // next conflict.
        if let Err(e) = crate::live_hub::groups::publish_change(app, &store, &opened.shown.id) {
            log::warn!(target: "group_store", "could not publish an agent's open: {e}");
        }
        let told = AgentOpened {
            org: &opened.shown.org,
            group_id: &opened.shown.id,
            tile_key: &opened.tile,
            landing: opened.landing,
            agent: &agent,
            rev: opened.rev,
            join: opened.landing.joins(),
            cell: opened.cell.as_deref(),
            team_key: match opened.landing {
                Landing::AgentTile => own.as_ref(),
                Landing::FocusedTile => current.as_ref(),
                _ => None,
            }
            .map(|ws| String::as_str(&ws.team_key)),
        };
        let target = EventTarget::labeled(opened.shown.window.as_str());
        if let Err(e) = app.emit_to(target, AGENT_OPENED_EVENT, told) {
            log::warn!(target: "group_store", "could not tell the window of an agent's open: {e}");
        }
    }
    if let Some(shown) = &outcome.pin_first {
        let ask = PinFirstAsk {
            org: &shown.org,
            group_id: &shown.id,
            tile_key: tile,
            repo: crate::groups::landing::ref_org(tile).unwrap_or_default(),
            agent: &agent,
        };
        let target = EventTarget::labeled(shown.window.as_str());
        if let Err(e) = app.emit_to(target, PIN_FIRST_EVENT, ask) {
            log::warn!(target: "group_store", "could not ask the window to pin: {e}");
        }
    }
    Ok(outcome.reply)
}

/// The `doc:` ref of `path` when it is a file of the content of `team_key` (`<org>:<team>`),
/// whose org is rooted at `org_root`, as the team's own content admits it; `None` for a path
/// outside it.
pub fn doc_ref_of_path(
    org_root: &std::path::Path,
    team_key: &str,
    path: &std::path::Path,
) -> Option<String> {
    use crate::context_repo::inheritance::{team_view, ContentRoot, TeamView};
    let (org, team) = team_key.split_once(':')?;
    let view = team_view(org_root, org, team);
    let rel = ContentRoot::relative(&TeamView::own_content(&view), path)?;
    let parts: Option<Vec<&str>> = Iterator::collect(rel.components().map(|part| match part {
        std::path::Component::Normal(name) => name.to_str(),
        _ => None,
    }));
    let parts = parts?;
    let tile = format!("doc:{org}:{team}/{}", parts.join("/"));
    crate::groups::leaf_id::leaf_ref_problem(&tile, crate::groups::leaf_id::Layer::Shared)
        .is_none()
        .then_some(tile)
}

/// The `doc:` ref of the canvas `apply_canvas` wrote at `path` for `session`: a file of the
/// content of the team of the session's workspace, the current workspace or the active team, in
/// that order. `None` with the tiles flag off or a path in none of them (a source repo's).
pub fn canvas_ref<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tiles: bool,
    session: &str,
    codesense_home: &std::path::Path,
    principal: &crate::domain::Principal,
    path: &std::path::Path,
) -> Option<String> {
    if !tiles {
        return None;
    }
    let (own, current) = workspaces_of(app, session);
    let active = app
        .try_state::<super::state::ActiveTeamState>()
        .and_then(|state| super::state::ActiveTeamState::get(&state))
        .map(|team| format!("{}:{}", team.org_slug, team.team_name));
    let teams = [
        own.map(|ws| ws.team_key),
        current.map(|ws| ws.team_key),
        active,
    ];
    Iterator::find_map(&mut Iterator::flatten(teams.into_iter()), |team_key| {
        let (org, _) = team_key.split_once(':')?;
        let root = Result::ok(crate::context_repo::path_to_org_root(
            codesense_home,
            principal,
            org,
        ))?;
        doc_ref_of_path(&root, &team_key, path)
    })
}

/// The dashboard tile ref of a pane's panel id (`pane:<org>:<team>/<id>` or
/// `pane:private:<org>/<id>`).
pub fn dashboard_ref_of_panel(panel_id: &str) -> Option<String> {
    let rest = panel_id.strip_prefix("pane:")?;
    Some(match rest.strip_prefix("private:") {
        Some(private) => format!("dashboard:private:{private}"),
        None => format!("dashboard:team:{rest}"),
    })
}

/// `pane_open`'s reply as `tile_open`'s alias: the pane's `panelId` and `path`, `placed` when it
/// landed or was already open, and the tile reply's `tileKey` and `landing`, with the alias marks.
pub fn pane_alias_reply(panel_id: &str, path: &str, tile: &str, reply: &Reply) -> Value {
    let mut out = reply_json(reply);
    let (placed, landing) = match reply {
        Reply::Ok { result } => (true, result.get("landing").cloned()),
        _ => (false, None),
    };
    if let Some(object) = out.as_object_mut() {
        object.insert(
            "data".into(),
            json!({
                "panelId": panel_id,
                "path": path,
                "placed": placed,
                "tileKey": tile,
                "landing": landing,
            }),
        );
        object.insert("alias".into(), json!(true));
        object.insert("tool".into(), json!("tile_open"));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_canvas_in_a_teams_content_is_that_teams_doc() {
        let root = std::path::Path::new("/home/u/orgs/acme");
        let content = crate::context_repo::path_to_team_content_dir(root, "core");
        assert_eq!(
            doc_ref_of_path(root, "acme:core", &content.join("design/flow.excalidraw")).as_deref(),
            Some("doc:acme:core/design/flow.excalidraw")
        );
        assert_eq!(
            doc_ref_of_path(root, "acme:ops", &content.join("flow.excalidraw")),
            None
        );
        assert_eq!(
            doc_ref_of_path(
                root,
                "acme:core",
                std::path::Path::new("/src/app/flow.excalidraw")
            ),
            None
        );
    }

    #[test]
    fn a_panel_id_names_its_dashboard_ref() {
        assert_eq!(
            dashboard_ref_of_panel("pane:acme:core/board").as_deref(),
            Some("dashboard:team:acme:core/board")
        );
        assert_eq!(
            dashboard_ref_of_panel("pane:private:acme/board").as_deref(),
            Some("dashboard:private:acme/board")
        );
        assert_eq!(dashboard_ref_of_panel("files"), None);
    }

    #[test]
    fn the_alias_reply_keeps_the_pane_fields_and_marks_the_alias() {
        let reply = Reply::Ok {
            result: json!({"tileKey": "dashboard:team:acme:core/board", "landing": "besideAgent"}),
        };
        let got = pane_alias_reply(
            "pane:acme:core/board",
            "/p/board.html",
            "dashboard:team:acme:core/board",
            &reply,
        );
        assert_eq!(got["status"], "ok");
        assert_eq!(got["alias"], true);
        assert_eq!(got["tool"], "tile_open");
        assert_eq!(got["data"]["panelId"], "pane:acme:core/board");
        assert_eq!(got["data"]["placed"], true);
        assert_eq!(got["data"]["tileKey"], "dashboard:team:acme:core/board");
        assert_eq!(got["data"]["landing"], "besideAgent");

        let refused = pane_alias_reply(
            "pane:acme:core/board",
            "/p/board.html",
            "dashboard:team:acme:core/board",
            &Reply::refused(RefusalReason::FlagOff, None),
        );
        assert_eq!(refused["status"], "refused");
        assert_eq!(refused["data"]["placed"], false);
        assert_eq!(refused["alias"], true);
    }

    #[test]
    fn an_agent_is_named_by_its_handles_last_segment() {
        assert_eq!(agent_name(Some("_worker/acme/core/dev")), "dev");
        assert_eq!(agent_name(None), "An agent");
    }
}
