// SPDX-License-Identifier: MIT
//! With tiles on, `open_terminal_tab` places the terminal it opened as a tab of a tile: the
//! focused tile, else the one focused last, else the first with room. Tile tabs are window-local
//! frontend state, so the verb asks the main window (`mcp:place-terminal-in-tile`) and waits for
//! its answer through [`TerminalTilePlacements`], the same insert/take oneshot pattern as
//! `CanvasRenderRegistry`. The answer is the verb's `tile` field, saying where it landed. With
//! tiles off nothing is asked and the verb's result is what it always was.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use tauri::{Emitter, Manager};
use tokio::sync::oneshot;

/// How long the verb waits for the window to place the terminal: it waits for the new tab to
/// reach the window and its tile to show it, as + New tab's Terminal row does.
const PLACE_WITHIN: Duration = Duration::from_secs(15);

/// Pending placements, keyed by a process-unique request id.
#[derive(Default)]
pub struct TerminalTilePlacements {
    inner: Mutex<HashMap<String, oneshot::Sender<serde_json::Value>>>,
    seq: AtomicU64,
}

impl TerminalTilePlacements {
    fn register(&self) -> (String, oneshot::Receiver<serde_json::Value>) {
        let id = format!("terminal-tile-{}", self.seq.fetch_add(1, Ordering::Relaxed));
        let (tx, rx) = oneshot::channel();
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.clone(), tx);
        (id, rx)
    }

    /// Consume-once: a late or second answer finds nothing.
    fn take(&self, request_id: &str) -> Option<oneshot::Sender<serde_json::Value>> {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(request_id)
    }
}

/// Tauri command: the main window's answer, `{placed:true, tile, tileName}` or
/// `{placed:false, reason}`. An answer after the verb stopped waiting is dropped.
#[tauri::command]
pub fn resolve_terminal_tile_placement(
    placements: tauri::State<'_, TerminalTilePlacements>,
    request_id: String,
    placement: serde_json::Value,
) -> Result<(), String> {
    if let Some(tx) = placements.take(&request_id) {
        let _ = tx.send(placement);
    }
    Ok(())
}

fn not_placed(reason: &str) -> serde_json::Value {
    serde_json::json!({ "placed": false, "reason": reason })
}

/// Places the terminal `session_id`, just opened in one of `team_key`'s workspaces, as a tab of a
/// tile, and says where: the verb's `tile` field. `None` with `tiles` (the session's tiles flag)
/// off, so the verb's result is today's. With `focus` false it is added behind: its tile keeps
/// its front tab and keyboard focus stays where it is (a hidden or background launch).
pub async fn place_in_tile(
    app: &tauri::AppHandle,
    tiles: bool,
    team_key: &str,
    session_id: &str,
    focus: bool,
) -> Option<serde_json::Value> {
    if !tiles {
        return None;
    }
    let Some(placements) = app.try_state::<TerminalTilePlacements>() else {
        return Some(not_placed("tile placement is not ready"));
    };
    let (request_id, rx) = TerminalTilePlacements::register(&placements);
    let payload = serde_json::json!({
        "requestId": request_id,
        "teamKey": team_key,
        "sessionId": session_id,
        "focus": focus,
    });
    if app.emit("mcp:place-terminal-in-tile", payload).is_err() {
        placements.take(&request_id);
        return Some(not_placed("the app window could not be asked"));
    }
    Some(answer_within(&placements, &request_id, rx, PLACE_WITHIN).await)
}

/// After a launch that opened a terminal, with tiles on: the session `handle` names goes on as a
/// tile tab of its workspace (every launch is a tile tab, never only the workspace's strip). It
/// runs in the background, so the launch never waits on the window. With `focus` false (a hidden
/// launch, a background worker, an unfocused routine) it is added behind and takes no focus. A
/// headless run has no terminal and is left alone.
pub fn place_launch_in_tile(app: &tauri::AppHandle, handle: &str, focus: bool) {
    let tiles = app
        .try_state::<crate::flags::TilesFlag>()
        .is_some_and(|flag| flag.is_on());
    if !tiles {
        return;
    }
    let app = tauri::AppHandle::clone(app);
    let handle = str::to_string(handle);
    tauri::async_runtime::spawn(async move {
        use crate::commands::dashboard_launch::{is_headless_session_id, DashboardLaunchState};
        let Some(launch) = app.try_state::<DashboardLaunchState>() else {
            return;
        };
        let Some(session) = DashboardLaunchState::resolve(&launch, &handle) else {
            return;
        };
        if is_headless_session_id(&session) {
            return;
        }
        let Some(owner) = DashboardLaunchState::owner_for_session(&launch, &session) else {
            return;
        };
        let team_key = crate::commands::pty_layout::team_key(&owner.org, owner.team.as_deref());
        let placed = place_in_tile(&app, true, &team_key, &session, focus).await;
        if let Some(placed) = placed {
            if placed["placed"] != true {
                log::info!("launch {handle} stays in its workspace's terminals: {placed}");
            }
        }
    });
}

/// The window's answer, or not placed when none comes within `within` (no window open).
async fn answer_within(
    placements: &TerminalTilePlacements,
    request_id: &str,
    rx: oneshot::Receiver<serde_json::Value>,
    within: Duration,
) -> serde_json::Value {
    match tokio::time::timeout(within, rx).await {
        Ok(Ok(placement)) => placement,
        _ => {
            placements.take(request_id);
            not_placed("the app window did not answer in time")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_window_answer_is_returned_and_a_silent_window_is_not_placed() {
        let placements = TerminalTilePlacements::default();
        let (id, rx) = placements.register();
        let answer = serde_json::json!({ "placed": true, "tile": "doc:a", "tileName": "Board" });
        placements.take(&id).expect("pending").send(answer.clone()).unwrap();
        assert_eq!(answer_within(&placements, &id, rx, PLACE_WITHIN).await, answer);
        // Answered once: a second answer finds nothing.
        assert!(placements.take(&id).is_none());

        let (id, rx) = placements.register();
        let silent = answer_within(&placements, &id, rx, Duration::from_millis(10)).await;
        assert_eq!(silent["placed"], false);
        assert!(placements.take(&id).is_none(), "a timed-out request is forgotten");
    }
}
