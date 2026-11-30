// SPDX-License-Identifier: MIT
//! The window registry's Tauri commands: thin wrappers that name the calling window.
//! Every window may call them but `window_main_state_applied`, `window_returning`,
//! `window_confirm_main_flush`, `window_remap_item`, `window_rekey_team` and
//! `window_team_removed`, which `command_acl.json` keeps to `main`; the registry checks what
//! each window may change.

use tauri::State;

use super::item_key::ItemKey;
use super::moves;
use super::persist::{self, MainStateApplied};
use super::registry::{RemapOutcome, SetLayoutOutcome, WindowRegistry, WindowSlice};

/// `label`'s slice. A window reads its own; `main` reads any.
#[tauri::command]
pub fn window_get_slice(
    window: tauri::Window,
    registry: State<'_, WindowRegistry>,
    label: String,
) -> Result<WindowSlice, String> {
    registry.get_slice(window.label(), &label)
}

/// The calling window's listeners have mounted and it holds its slice. For a move's
/// target this starts the hand-off.
#[tauri::command]
pub fn window_ready(
    app: tauri::AppHandle,
    window: tauri::Window,
    registry: State<'_, WindowRegistry>,
) -> Result<(), String> {
    moves::window_ready(&app, &registry, window.label())
}

/// Sets `label`'s Layout, or focuses the window that already holds it.
#[tauri::command]
pub fn window_set_layout(
    app: tauri::AppHandle,
    window: tauri::Window,
    registry: State<'_, WindowRegistry>,
    label: String,
    layout_ref: Option<String>,
) -> Result<SetLayoutOutcome, String> {
    registry.set_layout(&app, window.label(), &label, layout_ref)
}

/// Focuses the satellite that owns `key`; returns its label, or `None` when `main` owns it.
#[tauri::command]
pub fn window_focus_owner(
    app: tauri::AppHandle,
    registry: State<'_, WindowRegistry>,
    key: ItemKey,
) -> Option<String> {
    registry.focus_owner(&app, &key)
}

/// `main` has applied its persisted state, or failed to: sends it the saved items still
/// returning, and the recovery notices to show. Main-only (`command_acl.json`).
#[tauri::command]
pub fn window_main_state_applied(
    app: tauri::AppHandle,
    registry: State<'_, WindowRegistry>,
) -> MainStateApplied {
    persist::main_state_applied(&app, &registry)
}

/// The saved items still returning to `main`, with their seqs: `main` keeps an event's seq
/// only when this names it for that item. Main-only (`command_acl.json`).
#[tauri::command]
pub fn window_returning(registry: State<'_, WindowRegistry>) -> Vec<persist::Owed> {
    persist::returning_entries(&registry)
}

/// `main` has saved the items of `seqs` in its own state: their saved entries still returning
/// go. Main-only (`command_acl.json`).
#[tauri::command]
pub fn window_confirm_main_flush(
    registry: State<'_, WindowRegistry>,
    seqs: Vec<u64>,
) -> Result<(), String> {
    persist::main_flush_confirmed(&registry, &seqs)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// The file nav renamed or moved the tab `old_id` of `team` to `new_id` (`TabState.path`, exact):
/// the satellite holding it follows, and so does a move carrying it. Main-only
/// (`command_acl.json`).
#[tauri::command]
pub fn window_remap_item(
    app: tauri::AppHandle,
    registry: State<'_, WindowRegistry>,
    team: String,
    old_id: String,
    new_id: String,
) -> Result<RemapOutcome, String> {
    let tab = |id: String| ItemKey {
        kind: "tab".to_owned(),
        team: team.clone(),
        id,
    };
    registry.remap_item(&app, &tab(old_id), &tab(new_id))
}

/// `main` renamed `old_team` (folder `old_name`) to `new_team` (folder `new_name`): every
/// satellite item of the team takes its new key, before `main` rekeys its own state. Returns
/// `main`'s new slice. Main-only (`command_acl.json`).
#[tauri::command]
pub fn window_rekey_team(
    app: tauri::AppHandle,
    registry: State<'_, WindowRegistry>,
    old_team: String,
    new_team: String,
    old_name: String,
    new_name: String,
) -> Result<WindowSlice, String> {
    WindowRegistry::rekey_team(&registry, &app, &old_team, &new_team, &old_name, &new_name)
}

/// `main` deleted the teams `teams` (team keys): their satellite items come back to `main` as
/// `removed_team`, before `main` closes the teams. Returns the keys. Main-only
/// (`command_acl.json`).
#[tauri::command]
pub fn window_team_removed(
    app: tauri::AppHandle,
    registry: State<'_, WindowRegistry>,
    teams: Vec<String>,
) -> Vec<ItemKey> {
    WindowRegistry::team_removed(&registry, &app, &teams)
}

/// The file nav deleted `key`'s file or moved it out of view: the satellite holding it closes
/// it and stays open, and a move carrying it ends without putting it back. `main` or the key's
/// owner may call it; the registry refuses any other.
#[tauri::command]
pub fn window_close_item(
    app: tauri::AppHandle,
    window: tauri::Window,
    registry: State<'_, WindowRegistry>,
    key: ItemKey,
) -> Result<bool, String> {
    registry.close_item(&app, window.label(), &key)
}
