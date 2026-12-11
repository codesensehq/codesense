// SPDX-License-Identifier: MIT
//! The person's side of an agent driving a Browser tab (`crate::apps::browser_drive`).
use std::sync::Arc;

use crate::apps::browser_drive::BrowserDrives;

/// The person takes a Browser tab back (its Take over): the agent's op in flight stops at its
/// next step with `yielded`.
#[tauri::command]
pub fn browser_take_over(drives: tauri::State<'_, Arc<BrowserDrives>>, tile: String) {
    drives.take_over(&tile);
}
