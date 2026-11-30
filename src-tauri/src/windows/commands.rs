// SPDX-License-Identifier: MIT
//! The window registry's Tauri commands: thin wrappers that name the calling window.
//! Every window may call them but `window_main_state_applied`, `window_returning` and
//! `window_confirm_main_flush`, which `command_acl.json` keeps to `main`; the registry checks what each window may change.

use tauri::State;

use super::item_key::ItemKey;
use super::moves;
use super::persist::{self, MainStateApplied};
use super::registry::{SetLayoutOutcome, WindowRegistry, WindowSlice};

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
