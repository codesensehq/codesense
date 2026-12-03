// SPDX-License-Identifier: MIT
//! `window_open`: Open in New Window for a workspace or group file, Home included.
//!
//! The open is one move of the file's `layout` key in the registry's [`MoveBook`]: the new
//! window is the move's pending target, `window_ready` hands off to the caller, and the caller's
//! `ok` ack commits in one registry transaction (`Locked::commit_layout`): the caller lets the
//! file go if it shows it, and the new window shows it as a shell window. The registry changes
//! only there, so the file is never shown in two windows or in none, and every other ending
//! (a `dirty` ack, the pending timeout, no ack, a window gone, `abort_all_moves`) leaves the
//! caller showing it.
//!
//! Before the move, in order: the `tiles` flag; one read under the lock that answers at once
//! (`frozen`, `{focused}` when another window shows the file, `{pending}` when a move already
//! holds it); then, outside the lock, the repo, the file's tiles (`group_get`'s serializer) and
//! the up-front check of every tile's body (`moves::can_move_bodies`). A refusal changes nothing.

use std::collections::{BTreeSet, HashMap};
use std::future::Future;

use serde::Serialize;
use tauri::Manager;

use super::item_key::{ItemKey, TerminalTabRow, LAYOUT_ITEM_KIND};
use super::label;
use super::moves::{self, reason, CanMoveResult, MoveBook, MoveEnd, MoveHost, MoveTimer, Origin};
use super::pending_timeout::PENDING_TIMEOUT_MS;
use super::placement::{self, Anchor, CoordSpace};
use super::registry::{BodyFacts, Incoming, Locked, WindowRegistry};

/// A workspace or group file's Layout id, as a window's `layoutRef` holds it: `<repo>:<id>`.
pub fn layout_ref(repo: &str, id: &str) -> String {
    format!("{repo}:{id}")
}

/// The `layout` key of the file `id` of the context repo `repo`.
pub fn layout_key(repo: &str, id: &str) -> ItemKey {
    ItemKey {
        kind: LAYOUT_ITEM_KIND.to_owned(),
        team: repo.to_owned(),
        id: id.to_owned(),
    }
}

/// The answer to `window_open`. Every answer but `opened` leaves no new window and the caller
/// as it was.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OpenResult {
    /// The new window shows the file.
    Opened(String),
    /// Another window shows the file: it was brought forward.
    Focused(String),
    /// An open of the file is already in flight, into this window.
    Pending(String),
    Refused {
        #[serde(skip_serializing_if = "Option::is_none")]
        key: Option<ItemKey>,
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    TimedOut {
        reason: String,
    },
    /// A quit, a profile switch, or the new window or the caller closed mid-move.
    Aborted {
        reason: String,
    },
    RepoNotAttached,
    NotFound,
    /// Window membership is frozen for a quit or a profile switch.
    Frozen,
    FlagOff,
}

fn refused(key: Option<ItemKey>, why: &str, text: Option<String>) -> OpenResult {
    OpenResult::Refused {
        key,
        reason: why.to_owned(),
        text,
    }
}

/// What is asked: open the file `id` of `repo`, called `name`, from the window `caller`.
#[derive(Debug, Clone, Copy)]
pub struct OpenAsk<'a> {
    pub caller: &'a str,
    pub repo: &'a str,
    pub id: &'a str,
    pub name: &'a str,
    pub tiles_on: bool,
}

impl OpenAsk<'_> {
    fn key(&self) -> ItemKey {
        layout_key(self.repo, self.id)
    }

    fn layout(&self) -> String {
        layout_ref(self.repo, self.id)
    }

    /// The new window's native title: "‹name› · ‹repo›", "Window" for no name.
    pub fn title(&self) -> String {
        let name = self.name.trim();
        if name.is_empty() {
            return "Window".to_owned();
        }
        format!("{name} · {}", self.repo)
    }
}

/// The answers read under the lock, before any check: `frozen`, `{pending}`, or the window
/// that shows the file (to focus once the lock is released).
enum Early {
    Frozen,
    Pending(String),
    ShownIn(String),
}

fn early_locked(locked: &Locked<'_>, ask: &OpenAsk<'_>) -> Option<Early> {
    if Locked::frozen(locked).is_some() {
        return Some(Early::Frozen);
    }
    if let Some(m) = MoveBook::find_key(Locked::book_ref(locked), &ask.key()) {
        return Some(Early::Pending(m.target.clone()));
    }
    let holder = Locked::layout_holder(locked, &ask.layout()).filter(|h| h != ask.caller)?;
    Some(if Locked::is_pending(locked, &holder) {
        Early::Pending(holder)
    } else {
        Early::ShownIn(holder)
    })
}

/// [`early_locked`] under its own short lock; a window that shows the file is focused after it
/// is released.
fn answer_early(host: &impl MoveHost, registry: &WindowRegistry, ask: &OpenAsk<'_>) -> Option<OpenResult> {
    let early = early_locked(&WindowRegistry::locked(registry), ask)?;
    Some(settle_early(host, early))
}

fn settle_early(host: &impl MoveHost, early: Early) -> OpenResult {
    match early {
        Early::Frozen => OpenResult::Frozen,
        Early::Pending(label) => OpenResult::Pending(label),
        Early::ShownIn(label) => {
            super::registry::WindowHost::focus(host, &label);
            OpenResult::Focused(label)
        }
    }
}

/// An open in flight: its new window and what tells how it ends.
#[derive(Debug)]
pub struct Begun {
    pub label: String,
    pub key: ItemKey,
    ended: tokio::sync::oneshot::Receiver<MoveEnd>,
}

/// Opens the move: under the lock it asks the early answers again (a freeze, a move or a show
/// that began during the check), adds the pending target and the `layout`-key move with its
/// pending timer; then, with the lock released, builds the window next to the caller with its
/// title. A window that fails to build ends the move `window_failed` and drops its entry.
pub fn begin(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    ask: &OpenAsk<'_>,
) -> Result<Begun, OpenResult> {
    let key = ask.key();
    let mut locked = WindowRegistry::locked(registry);
    if let Some(early) = early_locked(&locked, ask) {
        drop(locked);
        return Err(settle_early(host, early));
    }
    let label = label::new_satellite_label();
    let incoming = Incoming {
        key: key.clone(),
        from_number: Locked::number_of(&locked, ask.caller).unwrap_or(1),
        name: Some(ask.name.to_owned()).filter(|n| !n.trim().is_empty()),
    };
    if let Err(e) = Locked::add_pending_target(&mut locked, host, &label, incoming) {
        log::warn!(target: "windows", "open target {label} not added: {e}");
        return Err(refused(Some(key), reason::WINDOW_FAILED, None));
    }
    let m = MoveBook::open(
        Locked::book(&mut locked),
        &key,
        ask.caller,
        &label,
        true,
        moves::Phase::Pending,
        Origin::Push,
        None,
    );
    let ended = MoveBook::wait(Locked::book(&mut locked), &m.id);
    drop(locked);

    let placed = placement::place(
        None,
        Anchor::Monitor(MoveHost::window_monitor(host, ask.caller)),
        &MoveHost::monitors(host),
        CoordSpace::native(),
    );
    if let Err(e) = MoveHost::create_titled_window(host, &label, &placed, &ask.title()) {
        log::warn!(target: "windows", "open window {label} not built: {e}");
        // The caller never heard of this move, so no `window:move-aborted` follows it.
        let mut locked = WindowRegistry::locked(registry);
        MoveBook::close(
            Locked::book(&mut locked),
            &m.id,
            MoveEnd::Aborted(reason::WINDOW_FAILED.to_owned()),
        );
        if let Err(e) = Locked::remove_empty_satellite(&mut locked, &label) {
            log::warn!(target: "windows", "open target {label} not removed: {e}");
        }
        Locked::tell_list(&mut locked, host);
        drop(locked);
        moves::destroy_after(host, vec![label]);
        return Err(refused(Some(key), reason::WINDOW_FAILED, None));
    }
    MoveHost::schedule(host, PENDING_TIMEOUT_MS, MoveTimer::Pending(m.id));
    Ok(Begun { label, key, ended })
}

/// Waits, with the lock free, for the move's end and answers it.
pub async fn finish(begun: Begun) -> OpenResult {
    let Begun { label, key, ended } = begun;
    let why = match ended.await {
        Ok(MoveEnd::Committed) => return OpenResult::Opened(label),
        Ok(MoveEnd::Aborted(why)) => why,
        // The book was dropped with the move in it.
        Err(_) => reason::GONE.to_owned(),
    };
    match &*why {
        reason::TIMEOUT | reason::NO_ACK => OpenResult::TimedOut { reason: why },
        reason::DIRTY | reason::WINDOW_FAILED | reason::PERSIST_FAILED => {
            refused(Some(key), &why, None)
        }
        _ => OpenResult::Aborted { reason: why },
    }
}

/// Why the file can't be read for its tiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadRefusal {
    RepoNotAttached,
    NotFound,
}

/// The whole open: the flag, the early answers, then `read` (the repo and the file's tiles with
/// their facts) and `check` (the up-front check of their bodies), each awaited with the lock
/// free, then [`begin`] and [`finish`]. A refusing check answers with the first refused tile.
pub async fn open_with<R, C, CF>(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    ask: &OpenAsk<'_>,
    read: R,
    check: C,
) -> OpenResult
where
    R: Future<Output = Result<Vec<(ItemKey, BodyFacts)>, ReadRefusal>>,
    C: FnOnce(Vec<(ItemKey, BodyFacts)>) -> CF,
    CF: Future<Output = Vec<CanMoveResult>>,
{
    if !ask.tiles_on {
        return OpenResult::FlagOff;
    }
    if let Some(answer) = answer_early(host, registry, ask) {
        return answer;
    }
    let tiles = match read.await {
        Ok(tiles) => tiles,
        Err(ReadRefusal::RepoNotAttached) => return OpenResult::RepoNotAttached,
        Err(ReadRefusal::NotFound) => return OpenResult::NotFound,
    };
    if !tiles.is_empty() {
        let answers = check(tiles).await;
        if let Some(no) = Iterator::find(&mut answers.into_iter(), |r| !r.ok) {
            let why = no.reason.as_deref().unwrap_or(reason::DIRTY);
            return refused(Some(no.key), why, no.text);
        }
    }
    match begin(host, registry, ask) {
        Ok(begun) => finish(begun).await,
        Err(answer) => answer,
    }
}

/// The tile keys of every cell of a `group_get` arrangement, mounted or not.
pub fn arrangement_tiles(arrangement: &serde_json::Value) -> Vec<String> {
    let cells = arrangement["cells"].as_array().map(Vec::as_slice).unwrap_or_default();
    let mut tiles = Vec::new();
    for cell in cells {
        for tile in cell["tiles"].as_array().map(Vec::as_slice).unwrap_or_default() {
            if let Some(key) = tile["tileKey"].as_str() {
                if !tiles.iter().any(|t: &String| t == key) {
                    tiles.push(key.to_owned());
                }
            }
        }
    }
    tiles
}

/// The repo and the tiles of its file `id`, each with the facts a move reads: refused
/// `repoNotAttached` for a repo outside the attachments, `notFound` for a file that can't be
/// read. A tile with no key has its body in `main` and nothing to check.
async fn read_tiles(
    app: &tauri::AppHandle,
    repo: &str,
    id: &str,
    tiles_on: bool,
) -> Result<Vec<(ItemKey, BodyFacts)>, ReadRefusal> {
    let attached = {
        let registry = app.state::<WindowRegistry>();
        // The sink is taken under the lock and read outside it: the read walks the disk.
        let sink = Locked::sink(&WindowRegistry::locked(&registry));
        super::persist::PersistSink::attached_repos(&*sink).unwrap_or_default()
    };
    if !BTreeSet::contains(&attached, repo) {
        return Err(ReadRefusal::RepoNotAttached);
    }
    let arrangement = {
        let (app, repo, id) = (app.clone(), repo.to_owned(), id.to_owned());
        crate::commands::async_helpers::await_blocking("window_open", move || {
            let store = crate::groups::commands::store_for(&app, tiles_on, &repo)?;
            let loaded = store.load(&id).map_err(|e| e.to_string())?;
            Ok(crate::groups::landing::arrangement(&repo, &id, &loaded.file))
        })
        .await
        .map_err(|e: String| {
            log::warn!(target: "windows", "open: file not read: {e}");
            ReadRefusal::NotFound
        })?
    };
    let teams: HashMap<String, String> = {
        let mirror = app.state::<crate::mcp::state::McpViewerState>();
        let viewer = crate::mcp::state::McpViewerState::get(&mirror);
        let rows: Vec<TerminalTabRow> =
            serde_json::from_value(viewer["terminalTabs"].clone()).unwrap_or_default();
        rows.into_iter().map(|row| (row.id, row.team)).collect()
    };
    let mut out = Vec::new();
    for tile in arrangement_tiles(&arrangement) {
        let Some(key) = ItemKey::for_tile(&tile, &teams) else {
            continue;
        };
        let facts = moves::body_facts(app, &key, None).await;
        out.push((key, facts));
    }
    Ok(out)
}

/// Open in New Window: the calling window opens the workspace or group file `layoutRef` (its
/// file id) of the context repo `repo` in a new window. `name` titles it.
#[tauri::command]
pub async fn window_open(
    app: tauri::AppHandle,
    window: tauri::Window,
    repo: String,
    layout_ref: String,
    name: Option<String>,
) -> OpenResult {
    let tiles_on = crate::flags::tiles_enabled(app.state::<crate::flags::TilesFlag>());
    let name = name.unwrap_or_default();
    let ask = OpenAsk {
        caller: tauri::Window::label(&window),
        repo: &repo,
        id: &layout_ref,
        name: &name,
        tiles_on,
    };
    let registry = app.state::<WindowRegistry>();
    let checks = app.state::<moves::CanMoveChecks>();
    open_with(
        &app,
        &registry,
        &ask,
        read_tiles(&app, &repo, &layout_ref, tiles_on),
        |items| async {
            let items = items;
            moves::can_move_bodies(&app, &registry, &checks, &items, moves::NEW_WINDOW).await
        },
    )
    .await
}

#[cfg(test)]
#[path = "open_tests.rs"]
mod tests;
