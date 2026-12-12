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

/// Shows `session`'s cursor over a Browser tab's page as the web cursor decided it, or takes it
/// off (`view` null). The page is a native view the web cursor can't draw over, so its overlay
/// draws the same cursor; one redraw loop per tab keeps it moving, pressing or fading.
#[tauri::command]
pub fn browser_pointer(
    app: tauri::AppHandle,
    tile: String,
    session: String,
    view: Option<crate::apps::browser_pointer::PointerView>,
) {
    #[cfg(all(target_os = "macos", feature = "browser-engine"))]
    {
        let key = tile.clone();
        let shown = app.run_on_main_thread(move || {
            crate::browser::pointer::show(&key, &session, view);
        });
        if shown.is_ok() {
            redraw_while_animating(app, tile);
        }
    }
    #[cfg(not(all(target_os = "macos", feature = "browser-engine")))]
    {
        let _ = (app, tile, session, view);
    }
}

/// Redraws `tile`'s cursors at about 60 a second until nothing on it moves: one loop per tab, so
/// a burst of moves never stacks loops.
#[cfg(all(target_os = "macos", feature = "browser-engine"))]
fn redraw_while_animating(app: tauri::AppHandle, tile: String) {
    use std::collections::HashSet;
    use std::sync::Mutex;
    static TICKING: Mutex<Option<HashSet<String>>> = std::sync::Mutex::new(None);
    let started = TICKING
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .get_or_insert_with(HashSet::new)
        .insert(tile.clone());
    if !started {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(16)).await;
            // Awaited, never blocked on: the loop shares the async runtime's threads.
            let (tx, rx) = tokio::sync::oneshot::channel();
            let key = tile.clone();
            let posted = app.run_on_main_thread(move || {
                let _ = tx.send(crate::browser::pointer::tick(&key));
            });
            let animating = posted.is_ok()
                && matches!(
                    tokio::time::timeout(std::time::Duration::from_millis(250), rx).await,
                    Ok(Ok(true))
                );
            if !animating {
                break;
            }
        }
        if let Some(ticking) = TICKING.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            ticking.remove(&tile);
        }
    });
}

/// The agent's cursor reached its target over a Browser tab: the action waiting on it goes ahead
/// (arrive, settle, press).
#[tauri::command]
pub fn browser_cursor_arrived(drives: tauri::State<'_, Arc<BrowserDrives>>, tile: String) {
    drives.arrived(&tile);
}
