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

/// Shows an agent's cursor over a Browser tab's page as the web cursor decided it, or takes it off
/// (`view` null). The page is a native view the web cursor can't draw over, so its overlay draws
/// the same cursor; this keeps it redrawn while it moves, presses or fades.
#[tauri::command]
pub fn browser_pointer(
    app: tauri::AppHandle,
    tile: String,
    view: Option<crate::apps::browser_pointer::PointerView>,
) {
    #[cfg(all(target_os = "macos", feature = "browser-engine"))]
    {
        let session = view.as_ref().map(|v| v.session.clone());
        let key = tile.clone();
        let shown = app.run_on_main_thread(move || match session {
            Some(session) => {
                crate::browser::pointer::show(&key, &session, view);
            }
            None => crate::browser::pointer::forget(&key),
        });
        if shown.is_ok() {
            // Redraw at about 60 a second until nothing on it moves; at most a few seconds.
            tauri::async_runtime::spawn(async move {
                for _ in 0..240 {
                    tokio::time::sleep(std::time::Duration::from_millis(16)).await;
                    let (tx, rx) = std::sync::mpsc::channel();
                    let key = tile.clone();
                    if app
                        .run_on_main_thread(move || {
                            let _ = tx.send(crate::browser::pointer::tick(&key));
                        })
                        .is_err()
                    {
                        return;
                    }
                    if !rx
                        .recv_timeout(std::time::Duration::from_millis(250))
                        .unwrap_or(false)
                    {
                        return;
                    }
                }
            });
        }
    }
    #[cfg(not(all(target_os = "macos", feature = "browser-engine")))]
    {
        let _ = (app, tile, view);
    }
}

/// The agent's cursor reached its target over a Browser tab: the action waiting on it goes ahead
/// (arrive, settle, press).
#[tauri::command]
pub fn browser_cursor_arrived(drives: tauri::State<'_, Arc<BrowserDrives>>, tile: String) {
    drives.arrived(&tile);
}
