// SPDX-License-Identifier: MIT
//! The window registry's Tauri commands: thin wrappers that name the calling window.
//! Every window may call them but `window_main_state_applied`, `window_returning`,
//! `window_confirm_main_flush`, `window_main_close_action`, `window_return_all`,
//! `window_unfreeze_membership`, `window_remap_item`, `window_rekey_team` and
//! `window_team_removed` and `window_set_repo`, which `command_acl.json` keeps to `main`; the registry checks what
//! each window may change.

use tauri::State;

use crate::domain::Principal;

use super::item_key::ItemKey;
use super::label::is_main;
use super::lifecycle::{self, Lifecycle, MainClose, ReturnRefusal, ReturnedAll};
use super::moves;
use super::persist::{self, MainStateApplied};
use super::registry::{
    LayoutAsk, RemapOutcome, RepoRefusal, SetLayoutOutcome, WindowRegistry, WindowSlice,
};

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
/// target this starts the hand-off; `main`'s starts building the windows a restore seeded,
/// off the main thread.
#[tauri::command]
pub fn window_ready(
    app: tauri::AppHandle,
    window: tauri::Window,
    registry: State<'_, WindowRegistry>,
) -> Result<(), String> {
    moves::window_ready(&app, &registry, window.label())?;
    if is_main(tauri::Window::label(&window)) {
        tauri::async_runtime::spawn(async move {
            let registry = tauri::Manager::state::<WindowRegistry>(&app);
            persist::build_restored(&app, &registry);
        });
    }
    Ok(())
}

/// Sets `label`'s Layout, or names the window that already holds it (focused unless `auto`).
#[tauri::command]
pub fn window_set_layout(
    app: tauri::AppHandle,
    window: tauri::Window,
    registry: State<'_, WindowRegistry>,
    life: State<'_, Lifecycle>,
    label: String,
    layout_ref: Option<String>,
    auto: Option<bool>,
) -> Result<SetLayoutOutcome, String> {
    let ask = LayoutAsk {
        auto: auto.unwrap_or(false),
        closing: life.in_round(&label),
        needs_repo: true,
    };
    registry.set_layout_with(&app, window.label(), &label, layout_ref, ask)
}

/// Sets the context repo `label` is on; refused `repoNotAttached` for a repo that is not a
/// registered attachment. Main-only (`command_acl.json`): `main` syncs its own from the org
/// store.
#[tauri::command]
pub async fn window_set_repo(
    app: tauri::AppHandle,
    label: String,
    repo: String,
) -> Result<Option<RepoRefusal>, String> {
    crate::commands::async_helpers::await_blocking("window_set_repo", move || {
        let registry = tauri::Manager::state::<WindowRegistry>(&app);
        // The sink is taken under the lock and read outside it: the read walks the disk.
        let sink = super::registry::Locked::sink(&registry.locked());
        let attached = persist::PersistSink::attached_repos(&*sink).unwrap_or_default();
        registry.set_repo(&app, &label, repo, &attached)
    })
    .await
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

/// `main` has saved the items of `seqs` in its own state for the profile it names: their
/// saved entries still returning in that profile's section go, and nothing goes when another
/// profile is active or none is named. Main-only (`command_acl.json`).
#[tauri::command]
pub fn window_confirm_main_flush(
    registry: State<'_, WindowRegistry>,
    seqs: Vec<u64>,
    expected_principal: Option<String>,
) -> Result<(), String> {
    let Some(expected) = expected_principal else {
        return Ok(());
    };
    persist::main_flush_confirmed(&registry, &Principal::from(expected), &seqs)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// What closing `main` does now; `main`'s close handler destroys the window only on `quit`.
/// Main-only.
#[tauri::command]
pub fn window_main_close_action(registry: State<'_, WindowRegistry>) -> MainClose {
    lifecycle::main_close_decision(&registry, lifecycle::current_close_action())
}

/// Shows the app and `main` (View → Show Main Window).
#[tauri::command]
pub fn window_show_main(app: tauri::AppHandle) {
    lifecycle::show_main(&app);
}

/// Closes the calling window through its close path. A satellite's `pane.json` grants no
/// `close` on other windows.
#[tauri::command]
pub fn window_close_self(window: tauri::Window) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

/// The calling window's answer to `window:return-check`: whether it holds an unsaved edit.
#[tauri::command]
pub fn window_return_check_ack(
    window: tauri::Window,
    life: State<'_, Lifecycle>,
    dirty: bool,
) -> bool {
    lifecycle::return_check_ack(&life, window.label(), dirty)
}

/// The calling window flushed for the quit.
#[tauri::command]
pub fn window_quit_flush_ack(window: tauri::Window, life: State<'_, Lifecycle>) -> bool {
    lifecycle::quit_flush_ack(&life, window.label())
}

/// The profile switch's return of every satellite's items to `main`. Main-only.
#[tauri::command]
pub async fn window_return_all(
    app: tauri::AppHandle,
    registry: State<'_, WindowRegistry>,
    life: State<'_, Lifecycle>,
) -> Result<ReturnedAll, ReturnRefusal> {
    lifecycle::return_all(&app, &registry, &life, moves::HAND_OFF_MS).await
}

/// Clears the profile switch's freeze when the switch failed after `window_return_all`.
/// Main-only.
#[tauri::command]
pub fn window_unfreeze_membership(registry: State<'_, WindowRegistry>) {
    lifecycle::unfreeze_membership(&registry);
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
