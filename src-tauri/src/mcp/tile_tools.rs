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

/// `tile_list` inputs.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileListParams {
    /// A workspace's name or id (from workspace_list): list the groups of its own tiles. The
    /// focused tiles when omitted.
    #[serde(default)]
    pub workspace: Option<String>,
}

/// `tile_read` inputs: one open app tile by `tile`, or the open tiles of `app`.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileReadParams {
    /// An open app or HTML tile, by the `tile` id this tool lists.
    #[serde(default)]
    pub tile: Option<String>,
    /// An app id: list its open tiles. With neither, every open app tile and HTML page is listed.
    #[serde(default)]
    pub app: Option<String>,
    /// `true`: every published view with all its rows, and each read's answer. Without it, each
    /// view is a summary (`query`, `count`, `selected`, `state`) and reads keep no answer.
    #[serde(default)]
    pub views: Option<bool>,
    /// One collection's rows: a window from `offset`, at most `limit` (default 50, max 200).
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(default)]
    pub limit: Option<usize>,
}

/// `tile_rename` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileRenameParams {
    /// The group's `tileId`, from tile_list.
    pub tile_id: String,
    /// The new name; empty puts the default back.
    pub name: String,
}

/// `presence_pause` and `presence_resume` inputs: the agent, by its session id.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PresenceParams {
    /// The agent's session id.
    pub session: String,
}

/// `present_set` inputs: who may use the person's apps, by role.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PresentSetParams {
    /// The agents, each by its role key (its claimed role, else its handle), handle or session
    /// id, from list_sessions.
    pub roles: Vec<String>,
    /// `replace` (only these are present), `add` (these join) or `remove` (these are no longer
    /// present). Default `replace`.
    #[serde(default)]
    pub mode: crate::apps::present::PresentMode,
}

/// The role key `given` names among the running sessions in `rows`: a role key one of them holds,
/// else a running session's handle or id. An agent that is not running can't be made present.
pub(crate) fn present_role_of(
    rows: &[super::session_list::SessionListRow],
    given: &str,
) -> Result<String, String> {
    use super::session_list::role_key_of;
    let given = given.trim();
    let running =
        |row: &&super::session_list::SessionListRow| super::identity_tools::is_running(row.state);
    if let Some(row) = Iterator::find(&mut rows.iter().filter(running), |row| {
        role_key_of(row) == given
    }) {
        return Ok(role_key_of(row));
    }
    super::identity_tools::running_in(rows, given)
        .map(role_key_of)
        .map_err(|why| format!("{why}; present_set names running agents (list_sessions)"))
}

/// Where `tile_move` puts a tab or a group.
#[derive(Debug, Default, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileMoveTo {
    /// The group to move into or beside, by `tileId` or exact name (from tile_list). A tab with
    /// no `group` goes beside its own group, which splits it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// `center` (join the group as a tab, the default with a `group`), or `left`, `right`, `top`
    /// or `bottom` (a new group on that side of it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<String>,
    /// Move the tab (one tab, not a group) to another workspace of the same team, by name or id
    /// from workspace_list, or `foreground` for the team's own tiles: into `group` while that
    /// workspace shows its own tiles, else as a tab of its workspace tile. Not undoable with layout Undo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// Reorder: put the tab just before this tab of its own group (a key or exact title).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    /// Reorder: put the tab just after this tab of its own group (a key or exact title).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
    /// Reorder: put the tab at this place (0 is first) in its own group.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
    /// Move the whole `group` one step `left`, `right`, `up` or `down`, as the person's
    /// ⌃⌥⌘+arrow does. In a layout of columns, up and down trade places with the group beside it
    /// in its column; left and right join the next column, or at the window's edge split it off
    /// into a new column there (a layout of rows mirrors this). Read the groups' `rect`s from
    /// tile_list to see the layout. A group only; not with `group`, `side`, `workspace`,
    /// `before`, `after` or `index`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
}

/// `tile_move` inputs.
#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileMoveParams {
    /// The tab to move, by key or exact title. Omit it to move the whole `group`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
    /// The group the tab is in, or the group to move, by `tileId` or exact name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// Where it goes.
    pub to: TileMoveTo,
    /// A workspace's name or id (from workspace_list): the groups of its own tiles. The focused
    /// tiles when omitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// A live session (its `sessionId` from list_sessions, your own `$CODESENSE_TAB_SESSION_ID`
    /// to move yourself) that sits in a workspace's terminal strip: it moves into the tiles on
    /// screen as a tab, the same session with no restart. With `to.workspace` alone it moves into
    /// that workspace as its shown terminal tab instead, from a strip or a tile. Give no `tab` or
    /// `group`, only `to`.
    #[serde(default, rename = "sessionId", skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    /// A terminal by its handle (from list_sessions, or a workspace group's `terminals` in
    /// tile_list), in place of `sessionId`: the same session moves, with no restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
}

/// `tile_close` inputs.
#[derive(Debug, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileCloseParams {
    /// The tab to close, by key or exact title. Omit it to close the whole `group`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab: Option<String>,
    /// The group the tab is in, or the group to close, by `tileId` or exact name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// A workspace's name or id (from workspace_list): the groups of its own tiles. The focused
    /// tiles when omitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
}

/// The viewer's request op and arguments for a tile-group tool, or why the call is invalid.
pub fn group_request(
    tool: &str,
    tile_id: Option<&str>,
    name: Option<&str>,
    workspace: Option<&str>,
    session: &str,
) -> Result<(&'static str, Value), String> {
    let has = |v: Option<&str>| v.is_some_and(|v| !v.trim().is_empty());
    match tool {
        "tile_list" => Ok(("tile.list", json!({ "workspace": workspace }))),
        "tile_rename" => {
            if !has(tile_id) {
                return Err("give the tileId of the group to rename".into());
            }
            Ok((
                "tile.rename",
                json!({ "tileId": tile_id, "name": name.unwrap_or(""), "session": session }),
            ))
        }
        other => Err(format!("{other} is not a tile group tool")),
    }
}

/// The viewer's request for `tile_move`: a tab or a group, and where it goes.
pub fn move_request(params: &TileMoveParams) -> Result<(&'static str, Value), String> {
    let has = |v: &Option<String>| v.as_deref().is_some_and(|v| !str::is_empty(str::trim(v)));
    if has(&params.session_id) {
        return strip_session_request(params);
    }
    if !has(&params.tab) && !has(&params.group) {
        return Err("give the tab to move, or the group".into());
    }
    let to = &params.to;
    if has(&to.direction) {
        if has(&params.tab) || !has(&params.group) {
            return Err("to.direction moves a whole group: give the group, not a tab".into());
        }
        if has(&to.group)
            || has(&to.side)
            || has(&to.workspace)
            || has(&to.before)
            || has(&to.after)
            || to.index.is_some()
        {
            return Err(
                "to.direction does not combine with to.group, side, workspace, before, after or index"
                    .into(),
            );
        }
        let way = to.direction.as_deref().unwrap_or("").trim();
        if !matches!(way, "left" | "right" | "up" | "down") {
            return Err("to.direction is left, right, up or down".into());
        }
        let args = serde_json::to_value(params).map_err(|e| e.to_string())?;
        return Ok(("tile.move", args));
    }
    let reorders = has(&to.before) || has(&to.after) || to.index.is_some();
    if reorders && !has(&params.tab) {
        return Err("before, after and index reorder a tab: give the tab".into());
    }
    if reorders
        && [has(&to.before), has(&to.after), to.index.is_some()]
            .iter()
            .filter(|x| **x)
            .count()
            > 1
    {
        return Err("give one of before, after and index".into());
    }
    if has(&to.workspace) && (reorders || !has(&params.tab)) {
        return Err(if reorders {
            "to.workspace moves a tab to another workspace; it does not combine with before, after or index".into()
        } else {
            "a whole group does not move to another workspace; move its tabs one at a time (give the tab)".into()
        });
    }
    if has(&to.workspace) {
        let args = serde_json::to_value(params).map_err(|e| e.to_string())?;
        return Ok(("tile.move", args));
    }
    if !reorders && !has(&params.tab) && !has(&to.group) {
        return Err("say where the group goes: give to.group".into());
    }
    if !reorders && !has(&to.group) && !has(&to.side) {
        return Err("say where it goes: give to.group, or a side to split it out to".into());
    }
    let args = serde_json::to_value(params).map_err(|e| e.to_string())?;
    Ok(("tile.move", args))
}

/// The viewer's request for a `tile_move` with `sessionId`: a strip session into the tiles on
/// screen, by `to.group` and `to.side`, or a session in a strip or a tile into another workspace,
/// by `to.workspace` alone.
fn strip_session_request(params: &TileMoveParams) -> Result<(&'static str, Value), String> {
    let has = |v: &Option<String>| v.as_deref().is_some_and(|v| !str::is_empty(str::trim(v)));
    if has(&params.tab) || has(&params.group) {
        return Err("sessionId moves a strip session: give no tab or group, only to".into());
    }
    let to = &params.to;
    if has(&params.workspace) {
        return Err(
            "sessionId names the session itself; give no workspace, only to.workspace".into(),
        );
    }
    if has(&to.direction) || has(&to.before) || has(&to.after) || Option::is_some(&to.index) {
        return Err("sessionId takes only to.group and to.side, or to.workspace".into());
    }
    if has(&to.workspace) && (has(&to.group) || Option::is_some(&to.side)) {
        return Err(String::from(
            "sessionId with to.workspace moves the session into that workspace as its shown tab; \
             give no to.group or to.side",
        ));
    }
    let mut args = serde_json::to_value(params).map_err(|e| e.to_string())?;
    if let Some(map) = Value::as_object_mut(&mut args) {
        let session = serde_json::Map::remove(map, "sessionId");
        if let Some(session) = session {
            serde_json::Map::insert(map, String::from("stripSession"), session);
        }
    }
    Ok(("tile.move", args))
}

/// The viewer's request for `tile_close`: a tab or a group.
pub fn close_request(params: &TileCloseParams) -> Result<(&'static str, Value), String> {
    let has = |v: &Option<String>| v.as_deref().is_some_and(|v| !str::is_empty(str::trim(v)));
    if !has(&params.tab) && !has(&params.group) {
        return Err("give the tab to close, or the group".into());
    }
    let args = serde_json::to_value(params).map_err(|e| e.to_string())?;
    Ok(("tile.close", args))
}

/// The viewer's request for a `tile_open` that names a group: the ref (checked as the group
/// store checks one) opens in that group.
pub fn open_in_request(
    tile: &str,
    target: &TileOpenTarget,
    view: crate::apps::drive::ViewGrant,
) -> Result<(&'static str, Value), String> {
    let Some(group) = target.group.as_deref().filter(|g| !g.trim().is_empty()) else {
        return Err("target.side and target.workspace need target.group".into());
    };
    if target.window.is_some() {
        return Err("target.group and target.window do not combine".into());
    }
    if tile.starts_with("page:") {
        return Err(
            "A page opens from the app's own menus, not by ref. Open it from CodeSense.".into(),
        );
    }
    if let Some(why) =
        crate::groups::leaf_id::leaf_ref_problem(tile, crate::groups::leaf_id::Layer::Private)
    {
        return Err(why);
    }
    Ok((
        "tile.openIn",
        json!({
            "key": tile,
            "group": group,
            "side": target.side,
            "workspace": target.workspace,
            "focus": view.focus,
            "activate": view.activate,
            "refused": view.refused,
        }),
    ))
}

/// A viewer failure as the tool's reply: `validation` with the viewer's message.
/// `tile_list`'s reply with each workspace group's terminals named by their handle, never by a raw
/// session: `handle_of` gives a tool-opened terminal's own handle, and any other is named by its
/// session, as list_sessions names it.
pub fn terminals_by_handle(mut reply: Value, handle_of: impl Fn(&str) -> Option<String>) -> Value {
    let Some(groups) = reply.get_mut("groups").and_then(Value::as_array_mut) else {
        return reply;
    };
    for group in groups {
        let Some(terminals) = group.get_mut("terminals").and_then(Value::as_array_mut) else {
            continue;
        };
        for terminal in terminals {
            let Some(fields) = terminal.as_object_mut() else {
                continue;
            };
            let Some(Value::String(session)) = fields.remove("session") else {
                continue;
            };
            let handle = handle_of(&session).unwrap_or(session);
            fields.insert("handle".into(), Value::String(handle));
        }
    }
    reply
}

pub fn group_reply(result: Result<Value, String>) -> Value {
    match result {
        Ok(result) => json!({ "status": "ok", "result": result }),
        Err(message) => json!({ "status": "validation", "message": message }),
    }
}

#[cfg(test)]
mod group_tool_tests {
    use super::*;

    #[test]
    fn a_workspace_groups_terminals_are_named_by_handle_never_by_session() {
        let reply = json!({"groups": [
            {"tileId": "ws:a", "kind": "workspace", "terminals": [
                {"session": "pty-1", "name": "Coordinator"},
                {"session": "shell-2", "name": "zsh"},
            ]},
            {"tileId": "doc:o:t/a.md", "tabs": []},
        ]});
        let named = terminals_by_handle(reply, |session| {
            (session == "pty-1").then(|| "term-tab-1-0".to_string())
        });
        assert_eq!(
            named["groups"][0]["terminals"],
            json!([
                {"handle": "term-tab-1-0", "name": "Coordinator"},
                {"handle": "shell-2", "name": "zsh"},
            ])
        );
        assert_eq!(
            named["groups"][1],
            json!({"tileId": "doc:o:t/a.md", "tabs": []})
        );
    }

    #[test]
    fn rename_needs_a_tile_id_and_passes_an_empty_name_through() {
        assert!(group_request("tile_rename", None, Some("x"), None, "s").is_err());
        let (op, args) = group_request("tile_rename", Some("t1"), Some(""), None, "s1").unwrap();
        assert_eq!(op, "tile.rename");
        assert_eq!(args["name"], "");
        assert_eq!(args["session"], "s1");
    }

    #[test]
    fn a_retired_tool_is_not_a_group_tool() {
        assert!(group_request("tile_minimize", Some("t2"), None, None, "s").is_err());
        assert_eq!(
            group_request("tile_list", None, None, None, "s").unwrap().0,
            "tile.list"
        );
    }

    #[test]
    fn the_workspace_rides_along_when_given() {
        let list = group_request("tile_list", None, None, Some("docs"), "s").unwrap();
        assert_eq!(list.1["workspace"], "docs");
    }

    fn move_params(json: Value) -> TileMoveParams {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn a_move_names_what_moves_and_where() {
        let tab = move_params(json!({"tab": "a.md", "to": {"group": "agent", "side": "left"}}));
        let (op, args) = move_request(&tab).unwrap();
        assert_eq!(op, "tile.move");
        assert_eq!(args["to"]["side"], "left");
        assert_eq!(args["tab"], "a.md");
        assert!(args.get("workspace").is_none());
        let split = move_params(json!({"tab": "a.md", "to": {"side": "right"}}));
        assert!(move_request(&split).is_ok());
        let group = move_params(json!({"group": "g", "to": {"group": "h", "side": "top"}}));
        assert!(move_request(&group).is_ok());
    }

    #[test]
    fn a_move_with_nothing_to_move_or_nowhere_to_go_is_invalid() {
        let none = move_params(json!({"to": {"group": "h"}}));
        assert!(move_request(&none).is_err());
        let nowhere = move_params(json!({"tab": "a.md", "to": {}}));
        assert!(move_request(&nowhere).is_err());
        let whole = move_params(json!({"group": "g", "to": {"side": "left"}}));
        assert!(move_request(&whole).is_err());
    }

    #[test]
    fn a_strip_session_moves_into_the_tiles_on_screen_as_strip_session() {
        let own = move_params(json!({"sessionId": "sess-1", "to": {"group": "agent"}}));
        let (op, args) = move_request(&own).unwrap();
        assert_eq!(op, "tile.move");
        assert_eq!(args["stripSession"], "sess-1");
        assert!(args.get("sessionId").is_none());
        let beside =
            move_params(json!({"sessionId": "sess-1", "to": {"group": "g", "side": "right"}}));
        assert!(move_request(&beside).is_ok());
        let anywhere = move_params(json!({"sessionId": "sess-1", "to": {}}));
        assert!(
            move_request(&anywhere).is_ok(),
            "no group: the tile a new tab opens in"
        );
    }

    #[test]
    fn a_strip_session_takes_no_tab_group_workspace_or_order() {
        for bad in [
            json!({"sessionId": "s", "tab": "a.md", "to": {}}),
            json!({"sessionId": "s", "group": "g", "to": {}}),
            json!({"sessionId": "s", "workspace": "docs", "to": {}}),
            json!({"sessionId": "s", "to": {"workspace": "docs", "group": "g"}}),
            json!({"sessionId": "s", "to": {"workspace": "docs", "side": "left"}}),
            json!({"sessionId": "s", "to": {"index": 0}}),
            json!({"sessionId": "s", "group": "g", "to": {"direction": "left"}}),
        ] {
            assert!(move_request(&move_params(bad.clone())).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_session_moves_to_another_workspace_by_to_workspace_alone() {
        let built = move_request(&move_params(
            json!({"sessionId": "s1", "to": {"workspace": "docs"}}),
        ));
        let Ok((op, args)) = built else {
            panic!("a valid move: {built:?}");
        };
        assert_eq!(op, "tile.move");
        assert_eq!(args["stripSession"], "s1");
        assert_eq!(args["to"]["workspace"], "docs");
    }

    #[test]
    fn a_reorder_needs_a_tab_and_one_order() {
        let ok = move_params(json!({"tab": "a.md", "to": {"after": "b.md"}}));
        assert!(move_request(&ok).is_ok());
        let first = move_params(json!({"tab": "a.md", "to": {"index": 0}}));
        assert!(move_request(&first).is_ok());
        let group = move_params(json!({"group": "g", "to": {"before": "b.md"}}));
        assert!(move_request(&group).is_err());
        let both = move_params(json!({"tab": "a.md", "to": {"before": "b", "index": 1}}));
        assert!(move_request(&both).is_err());
    }

    #[test]
    fn a_move_to_another_workspace_is_one_tab() {
        let ok = move_params(json!({"tab": "a.md", "to": {"workspace": "docs", "group": "g"}}));
        let (op, args) = move_request(&ok).unwrap();
        assert_eq!(op, "tile.move");
        assert_eq!(args["to"]["workspace"], "docs");
        let tile_only = move_params(json!({"tab": "a.md", "to": {"workspace": "docs"}}));
        assert!(move_request(&tile_only).is_ok());
        let group = move_params(json!({"group": "g", "to": {"workspace": "docs"}}));
        assert!(move_request(&group).unwrap_err().contains("whole group"));
        let order = move_params(json!({"tab": "a", "to": {"workspace": "docs", "index": 0}}));
        assert!(move_request(&order).is_err());
    }

    #[test]
    fn a_group_moves_by_direction_alone() {
        let right = move_params(json!({"group": "g", "to": {"direction": "right"}}));
        let (op, args) = move_request(&right).unwrap();
        assert_eq!(op, "tile.move");
        assert_eq!(args["to"]["direction"], "right");
        let tab = move_params(json!({"tab": "a.md", "to": {"direction": "up"}}));
        assert!(move_request(&tab).unwrap_err().contains("whole group"));
        let mixed = move_params(json!({"group": "g", "to": {"direction": "up", "side": "left"}}));
        assert!(move_request(&mixed)
            .unwrap_err()
            .contains("does not combine"));
        let odd = move_params(json!({"group": "g", "to": {"direction": "north"}}));
        assert!(move_request(&odd)
            .unwrap_err()
            .contains("left, right, up or down"));
    }

    #[test]
    fn a_move_refuses_a_field_it_does_not_know() {
        let bad: Result<TileMoveParams, _> =
            serde_json::from_value(json!({"tab": "a", "to": {"group": "b"}, "where": 1}));
        assert!(bad.is_err());
    }

    #[test]
    fn a_close_names_a_tab_or_a_group() {
        let none: TileCloseParams = serde_json::from_value(json!({})).unwrap();
        assert!(close_request(&none).is_err());
        let group: TileCloseParams = serde_json::from_value(json!({"group": "g"})).unwrap();
        assert_eq!(close_request(&group).unwrap().0, "tile.close");
    }

    #[test]
    fn an_open_in_a_group_checks_the_ref_and_the_target() {
        use crate::apps::drive::ViewGrant;
        let target = TileOpenTarget {
            group: Some("agent".into()),
            side: Some("left".into()),
            ..Default::default()
        };
        let behind = ViewGrant::default();
        let (op, args) = open_in_request("inbox:acme", &target, behind).unwrap();
        assert_eq!(op, "tile.openIn");
        assert_eq!(args["key"], "inbox:acme");
        assert_eq!(args["group"], "agent");
        assert_eq!(args["focus"], false);
        assert_eq!(args["activate"], false);
        assert_eq!(args["refused"], false);
        let shown = ViewGrant {
            focus: true,
            activate: true,
            refused: false,
        };
        let (_, asked) = open_in_request("inbox:acme", &target, shown).unwrap();
        assert_eq!(asked["focus"], true);
        assert_eq!(asked["activate"], true);
        assert!(open_in_request("doc:acme", &target, behind).is_err());
        assert!(open_in_request("page:x", &target, behind).is_err());
        let with_window = TileOpenTarget {
            window: Some(2),
            ..target
        };
        assert!(open_in_request("inbox:acme", &with_window, behind).is_err());
        let no_group = TileOpenTarget {
            side: Some("left".into()),
            ..Default::default()
        };
        assert!(open_in_request("inbox:acme", &no_group, behind).is_err());
    }

    #[test]
    fn an_open_takes_the_persons_focus_only_when_asked() {
        let params: TileOpenParams =
            serde_json::from_value(json!({ "ref": "inbox:acme" })).unwrap();
        assert_eq!(params.focus, None);
        let params: TileOpenParams =
            serde_json::from_value(json!({ "ref": "inbox:acme", "focus": true })).unwrap();
        assert_eq!(params.focus, Some(true));
    }

    #[test]
    fn a_viewer_failure_is_a_validation_reply() {
        let reply = group_reply(Err("no group named x".into()));
        assert_eq!(reply["status"], "validation");
        assert_eq!(reply["message"], "no group named x");
        assert_eq!(group_reply(Ok(json!({"a": 1})))["status"], "ok");
    }
}

/// Where `tile_open` lands, when the agent names it.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct TileOpenTarget {
    /// A window's number (1 is the main window): it lands in the file that window shows.
    #[serde(default)]
    pub window: Option<u32>,
    /// A tile group of the focused tiles, by `tileId` or exact name (from tile_list): the ref
    /// opens as that group's shown tab. It does not combine with `window`.
    #[serde(default)]
    pub group: Option<String>,
    /// With `group`: `center` (the default, a tab of the group) or `left`, `right`, `top` or
    /// `bottom`, a new group on that side of it.
    #[serde(default)]
    pub side: Option<String>,
    /// With `group`: a workspace's name or id (from workspace_list), for the groups of its own
    /// tiles.
    #[serde(default)]
    pub workspace: Option<String>,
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
    /// With a `file:` ref: `rendered` or `source`, for a Markdown or HTML file.
    #[serde(default)]
    pub mode: Option<String>,
    /// With a `file:` ref: where to scroll to, a line number or, for Markdown, a heading.
    #[serde(default)]
    pub at: Option<String>,
    /// `true` moves the person's keyboard focus to the opened tile. Default `false`: an open
    /// never takes their focus unless they asked to be taken there. Only for the agent the
    /// person is talking to; anyone else's is refused (`activated: false`,
    /// `reason: "not-talking-to"`).
    #[serde(default)]
    pub focus: Option<bool>,
    /// `true` makes the opened tab its group's shown tab; `false` adds it behind the shown one.
    /// Default: shown in a `target.group`, behind by the landing rule. Only the agent the person
    /// is talking to shows a tab; anyone else's tab is added behind, and `activate: true` is
    /// refused (`activated: false`, `reason: "not-talking-to"`).
    #[serde(default)]
    pub activate: Option<bool>,
}

/// `file_rename` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileRenameParams {
    /// The file's absolute path.
    pub path: String,
    /// The new name: a bare file name, in the same folder.
    pub new_name: String,
}

/// `file_duplicate` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileDuplicateParams {
    /// The file's absolute path.
    pub path: String,
}

/// `file_history` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileHistoryParams {
    /// The file's absolute path.
    pub path: String,
    /// How many revisions at most: 30 when omitted, at most 100.
    #[serde(default)]
    pub limit: Option<usize>,
}

/// `file_export` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FileExportParams {
    /// The file's absolute path.
    pub path: String,
    /// `pdf` (any Markdown or HTML file) or `html` (Markdown).
    pub format: String,
    /// The absolute path to write; its folder must exist and the file must not.
    pub dest: String,
}

/// The formats `file_export` writes.
const EXPORT_FORMATS: [&str; 2] = ["pdf", "html"];

/// The viewer's request for a `file_export`, which renders it: `dest` is absolute, in a folder
/// that exists, and not yet a file; `format` is one the viewer writes.
pub fn export_request(params: &FileExportParams) -> Result<(&'static str, Value), String> {
    let format = params.format.trim().to_ascii_lowercase();
    if !EXPORT_FORMATS.contains(&format.as_str()) {
        return Err(format!(
            "format is one of {}, not {:?}",
            EXPORT_FORMATS.join(", "),
            params.format
        ));
    }
    let (path, dest) = (
        std::path::Path::new(&params.path),
        std::path::Path::new(&params.dest),
    );
    if !path.is_absolute() || !dest.is_absolute() {
        return Err("path and dest are absolute paths".into());
    }
    if !path.is_file() {
        return Err(format!("{} is not a file", params.path));
    }
    if dest.exists() {
        return Err(format!("{} already exists", params.dest));
    }
    if !dest.parent().is_some_and(std::path::Path::is_dir) {
        return Err("dest's folder does not exist".into());
    }
    Ok((
        "file.export",
        json!({ "path": params.path, "format": format, "dest": params.dest }),
    ))
}

/// What `tile_open` asked of a `file:` tile's view once it opens.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileView {
    pub mode: Option<String>,
    pub at: Option<String>,
}

/// The view `params` asks for: none when it names no `mode` or `at`, and an error when it names
/// one without a `file:` ref or with a mode that is not one.
pub fn file_view(params: &TileOpenParams) -> Result<Option<FileView>, String> {
    if params.mode.is_none() && params.at.is_none() {
        return Ok(None);
    }
    if !params.tile.starts_with("file:") {
        return Err("`mode` and `at` go with a `file:` ref".into());
    }
    let mode = match params.mode.as_deref().map(str::trim) {
        None => None,
        Some(m @ ("rendered" | "source")) => Some(m.to_owned()),
        Some(other) => return Err(format!("mode is rendered or source, not {other:?}")),
    };
    let at = params
        .at
        .as_deref()
        .map(str::trim)
        .filter(|at| !at.is_empty())
        .map(str::to_owned);
    if at.as_deref().is_some_and(|at| at.chars().count() > 512) {
        return Err("`at` is a line number or a heading, at most 512 characters".into());
    }
    Ok(Some(FileView { mode, at }))
}

/// The viewer's request to show a file tile's `view`.
pub fn file_show_request(tile_key: &str, view: &FileView) -> Value {
    json!({ "tileKey": tile_key, "mode": view.mode, "at": view.at })
}

/// The tile ref of the `file:` ref `tile`'s path: the `doc:` ref of a file in the content of the
/// first of `teams` (`<org>:<team>` with its org's root) that holds it, else the `docpath:` ref of
/// the first team, which opens the file from outside the team's content.
pub fn file_tile_ref(
    path: &str,
    teams: &[(String, std::path::PathBuf)],
    readable: impl Fn(&std::path::Path) -> bool,
) -> Result<String, String> {
    let file = std::path::Path::new(path);
    if !file.is_absolute() {
        return Err("a `file:` ref takes an absolute path".into());
    }
    // Refused up front, not opened as a tile that can't show it.
    if !readable(file) {
        return Err(format!(
            "CodeSense can't open {path}: it is outside every context, attached repo and \
             worktree, and the person hasn't opened it. Add it to a context first."
        ));
    }
    let tile = teams
        .iter()
        .find_map(|(team_key, root)| doc_ref_of_path(root, team_key, file))
        .or_else(|| {
            teams
                .first()
                .map(|(team_key, _)| format!("docpath:{team_key}/{path}"))
        })
        .ok_or_else(|| "no team is active to open the file from".to_string())?;
    match crate::groups::leaf_id::leaf_ref_problem(&tile, crate::groups::leaf_id::Layer::Private) {
        Some(why) => Err(why),
        // An app's page opens as its app's tile, never as a file's.
        None => Ok(crate::apps::tile_key::canonical_key(&tile).unwrap_or(tile)),
    }
}

/// The `doc:` tile a `docpath:` ref names when its path is a file of one of `teams`' content, as
/// a `file:` open of that path makes it; `None` for any other ref or path, which keeps its own
/// identity.
pub fn docpath_as_doc(tile: &str, teams: &[(String, std::path::PathBuf)]) -> Option<String> {
    let (_, _, path) = crate::groups::leaf_id::org_team_rest(tile.strip_prefix("docpath:")?)?;
    let path = std::path::Path::new(path);
    teams
        .iter()
        .find_map(|(team_key, root)| doc_ref_of_path(root, team_key, path))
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
    /// The person asked to be taken to it: the window focuses the opened tile.
    focus: bool,
    /// A joined tab becomes its tile's shown tab; otherwise it is added behind.
    activate: bool,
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
pub(crate) fn agent_name(handle: Option<&str>) -> String {
    handle
        .and_then(|h| h.rsplit('/').next())
        .filter(|name| !str::is_empty(name))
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

/// Whether `session`'s own workspace (its chat room) is the one the person is viewing now.
pub(crate) fn own_workspace_shown<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: &str,
) -> bool {
    if str::is_empty(session) {
        return false;
    }
    match workspaces_of(app, session) {
        (Some(own), Some(current)) => own.leaf == current.leaf && own.team_key == current.team_key,
        _ => false,
    }
}

/// Whether the agent tile of `handle` (`agent:<org>:<team>/<name>`, its terminal and chat) is in
/// the workspace or group a window of the person's shows: a pane or tile they look at.
pub(crate) fn agent_tile_shown<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tiles: bool,
    handle: &str,
) -> bool {
    let Some(key) = crate::groups::landing::agent_key_of_handle(handle) else {
        return false;
    };
    let Some(registry) = app.try_state::<WindowRegistry>() else {
        return false;
    };
    let labels =
        crate::windows::registry::Locked::window_labels(&WindowRegistry::locked(&registry));
    Iterator::any(&mut labels.iter(), |label| {
        let Some(shown) = shown_in_window(&registry, label) else {
            return false;
        };
        let Ok(store) = store_for(app, tiles, &shown.org) else {
            return false;
        };
        let head = Result::ok(crate::groups::store::GroupStore::group_head(
            &store, &shown.id,
        ));
        Option::flatten(head)
            .and_then(|(_, root, _)| root)
            .is_some_and(|root| crate::groups::landing::leaf_holding(&root, &key).is_some())
    })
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
    view: crate::apps::drive::ViewGrant,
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
            focus: view.focus,
            activate: view.activate,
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
    let teams = open_teams(app, session, codesense_home, principal);
    Iterator::find_map(&mut teams.iter(), |(team_key, root)| {
        doc_ref_of_path(root, team_key, path)
    })
}

/// The teams a file opened for `session` may belong to, nearest first, each as `<org>:<team>`
/// with its org's root: the team of the session's workspace, of the current workspace, then the
/// active team. A team whose org has no root here is left out.
pub fn open_teams<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: &str,
    codesense_home: &std::path::Path,
    principal: &crate::domain::Principal,
) -> Vec<(String, std::path::PathBuf)> {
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
    Iterator::collect(Iterator::filter_map(
        Iterator::flatten(teams.into_iter()),
        |team_key| {
            let (org, _) = team_key.split_once(':')?;
            let root = Result::ok(crate::context_repo::path_to_org_root(
                codesense_home,
                principal,
                org,
            ))?;
            Some((team_key, root))
        },
    ))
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

#[cfg(test)]
mod file_tool_tests {
    use super::*;

    fn open(tile: &str, mode: Option<&str>, at: Option<&str>) -> TileOpenParams {
        serde_json::from_value(json!({ "ref": tile, "mode": mode, "at": at })).unwrap()
    }

    #[test]
    fn a_file_ref_takes_its_mode_and_line() {
        assert_eq!(file_view(&open("file:/a/b.md", None, None)), Ok(None));
        let view = file_view(&open("file:/a/b.rs", Some("source"), Some(" 42 ")))
            .unwrap()
            .unwrap();
        assert_eq!(view.mode.as_deref(), Some("source"));
        assert_eq!(view.at.as_deref(), Some("42"));
        let shown = file_show_request("doc:o:t/b.md", &view);
        let wire: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/file-requests.json"))
                .unwrap();
        assert_eq!(shown, wire["show"]["args"]);
        let only_at = file_view(&open("file:/a/b.md", None, Some("Intro")))
            .unwrap()
            .unwrap();
        assert_eq!(
            file_show_request("k", &only_at),
            json!({ "tileKey": "k", "mode": null, "at": "Intro" })
        );
    }

    #[test]
    fn mode_and_at_need_a_file_ref_and_a_known_mode() {
        assert!(file_view(&open("doc:o:t/a.md", Some("source"), None)).is_err());
        assert!(file_view(&open("inbox:o", None, Some("3"))).is_err());
        assert!(file_view(&open("file:/a/b.md", Some("wysiwyg"), None)).is_err());
    }

    #[test]
    fn a_file_of_the_teams_content_opens_as_its_doc_and_any_other_by_path() {
        let org = tempfile::tempdir().unwrap();
        let teams = vec![("acme:docs".to_string(), org.path().to_path_buf())];
        let inside = org.path().join("docs/content/notes/a.md");
        let doc = file_tile_ref(inside.to_str().unwrap(), &teams, |_| true).unwrap();
        assert!(doc.starts_with("doc:acme:docs/"), "{doc}");
        let outside = file_tile_ref("/work/repo/src/lib.rs", &teams, |_| true).unwrap();
        assert_eq!(outside, "docpath:acme:docs//work/repo/src/lib.rs");
    }

    #[test]
    fn every_file_type_in_a_teams_content_opens_as_its_doc_tile() {
        let org = tempfile::tempdir().unwrap();
        let teams = vec![("acme:docs".to_string(), org.path().to_path_buf())];
        for name in [
            "notes.md",
            "board.html",
            "budget.xlsx",
            "plan.docx",
            "sketch.excalidraw",
            "deck.pdf",
            "shot.png",
            "photo.jpg",
        ] {
            let file = org.path().join("docs/content/work").join(name);
            let tile = file_tile_ref(file.to_str().unwrap(), &teams, |_| true).unwrap();
            assert_eq!(tile, format!("doc:acme:docs/work/{name}"), "{name}");
        }
    }

    #[test]
    fn a_docpath_of_a_teams_content_file_is_that_files_doc_tile_and_an_app_page_its_app_tile() {
        let org = tempfile::tempdir().unwrap();
        let teams = vec![("acme:docs".to_string(), org.path().to_path_buf())];
        let page = org
            .path()
            .join("docs/content/apps/starter/tiles/items.html");
        let docpath = format!("docpath:acme:docs/{}", page.to_str().unwrap());
        let doc = docpath_as_doc(&docpath, &teams).unwrap();
        assert_eq!(doc, "doc:acme:docs/apps/starter/tiles/items.html");
        assert_eq!(
            crate::apps::tile_key::canonical_key(&doc).as_deref(),
            Some("app:team:acme:docs/starter/items")
        );
        // A path outside every open team's content keeps its own identity.
        assert_eq!(
            docpath_as_doc(
                "docpath:acme:docs//work/repo/content/apps/x/tiles/y.html",
                &teams
            ),
            None
        );
        assert_eq!(docpath_as_doc("doc:acme:docs/a.md", &teams), None);
    }

    #[test]
    fn a_file_of_an_apps_tiles_opens_as_its_app_tile_however_it_is_named() {
        let org = tempfile::tempdir().unwrap();
        let teams = vec![("acme:docs".to_string(), org.path().to_path_buf())];
        let team_page = org
            .path()
            .join("docs/content/apps/starter/tiles/items.html");
        assert_eq!(
            file_tile_ref(team_page.to_str().unwrap(), &teams, |_| true).unwrap(),
            "app:team:acme:docs/starter/items"
        );
        let private = "/h/users/42/scratch/orgs/acme/content/apps/gmail/tiles/inbox.html";
        assert_eq!(
            file_tile_ref(private, &teams, |_| true).unwrap(),
            "app:private:acme/gmail/inbox"
        );
        // A `file:` open and an `app:` open name one tile.
        assert_eq!(
            crate::apps::tile_key::canonical_key(&format!("docpath:acme:docs/{private}"))
                .as_deref(),
            Some("app:private:acme/gmail/inbox")
        );
    }

    #[test]
    fn a_file_ref_needs_an_absolute_path_and_a_team() {
        let teams = vec![("acme:docs".to_string(), std::path::PathBuf::from("/x"))];
        assert!(file_tile_ref("rel/a.md", &teams, |_| true).is_err());
        assert!(file_tile_ref("/a/b.md", &[], |_| true).is_err());
    }

    #[test]
    fn a_file_the_app_cant_read_is_refused_up_front() {
        let teams = vec![("acme:docs".to_string(), std::path::PathBuf::from("/x"))];
        let why = file_tile_ref("/Volumes/Shared/page.html", &teams, |_| false).unwrap_err();
        assert!(why.contains("outside every context"), "{why}");
        let readable = |p: &std::path::Path| p.starts_with("/Volumes/Shared");
        assert_eq!(
            file_tile_ref("/Volumes/Shared/page.html", &teams, readable).unwrap(),
            "docpath:acme:docs//Volumes/Shared/page.html"
        );
    }

    fn export(path: &str, format: &str, dest: &str) -> FileExportParams {
        serde_json::from_value(json!({ "path": path, "format": format, "dest": dest })).unwrap()
    }

    #[test]
    fn an_export_asks_the_window_to_render_to_a_free_path() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("a.md");
        std::fs::write(&src, "# a").unwrap();
        let (src, out) = (src.to_str().unwrap(), dir.path().join("a.pdf"));
        let out = out.to_str().unwrap();
        let (op, args) = export_request(&export(src, "PDF", out)).unwrap();
        assert_eq!(op, "file.export");
        assert_eq!(args, json!({ "path": src, "format": "pdf", "dest": out }));
        // The fields the viewer's tests read: same names, same format spelling.
        let wire: Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/file-requests.json"))
                .unwrap();
        assert_eq!(wire["export"]["op"], op);
        let keys = |v: &Value| v.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
        assert_eq!(keys(&wire["export"]["args"]), keys(&args));
        assert_eq!(wire["export"]["args"]["format"], args["format"]);
        assert!(export_request(&export(src, "docx", out)).is_err());
        assert!(export_request(&export(src, "pdf", "a.pdf")).is_err());
        assert!(export_request(&export(src, "pdf", src)).is_err());
        assert!(export_request(&export(src, "pdf", "/no/such/dir/a.pdf")).is_err());
        let missing = dir.path().join("none.md");
        assert!(export_request(&export(missing.to_str().unwrap(), "pdf", out)).is_err());
    }
}

/// `tile_act` inputs: one open tile, a generic action (by ref) or one of its app's declared view
/// actions, and its arguments.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileActParams {
    /// An open app or HTML tile, by the `tile` id `tile_read` lists.
    pub tile: String,
    /// A generic action (`click`, `type`, `press`, `select`, `scroll`, `hover`), or a view action
    /// the app declares for that tile, like `gmail.filter`.
    pub action: String,
    /// The action's arguments: for a generic action `{ref, text?, submit?, append?, pace?, key?,
    /// option?, direction?}` as the action takes them; for a declared one, as app_describe
    /// declares them.
    #[serde(default)]
    #[schemars(with = "Option<super::AnyJson>")]
    pub args: Option<serde_json::Value>,
    /// One short line on why you take this action, shown to the person following along.
    #[serde(default)]
    pub why: Option<String>,
}

/// `tile_settings` inputs: one open app tile, and optionally the settings to change.
#[derive(Debug, Default, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileSettingsParams {
    /// An open app tile, by the `tile` id `tile_read` lists.
    pub tile: String,
    /// Setting values to change, as app_describe declares them; `null` clears one to its default.
    /// Omit to read the settings.
    #[serde(default)]
    #[schemars(with = "Option<super::AnyJson>")]
    pub patch: Option<serde_json::Value>,
}
