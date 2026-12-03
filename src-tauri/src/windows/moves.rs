// SPDX-License-Identifier: MIT
//! `window_move_item`: the one way an item changes window, as safe as closing its tab.
//!
//! A move is keyed by a `moveId` and lives in the registry's [`MoveBook`], under the
//! registry's one lock, so ownership and the move's state change together.
//!
//! - **pending** (`to:"new"` only): the target's entry exists and its window is booting.
//!   It stays `pending` after `window_ready`; ready only starts the hand-off.
//! - **handing-off:** the source gets `window:hand-off {key, moveId, budgetMs}`, flushes
//!   the item's frame writes within `budgetMs` ([`FLUSH_ACK_MS`]), lets the item go and
//!   answers with `window_hand_off_ack`. Only the source's ack for the current `moveId`
//!   counts.
//! - **committed:** the move is saved first, then ownership moves through the registry's
//!   `reassign_item`, which sends `main`'s owner map first. A satellite target mounts the item
//!   from its next slice; `main` as target gets `window:items-returned`. The target is focused
//!   after the lock is released.
//! - **aborted:** a dirty ack, a source or target that is gone (a target's window is checked
//!   at the move and again at the ack), a failed save (`persist_failed`) or transfer, the
//!   pending timeout or no ack within [`HAND_OFF_MS`]. The source gets `window:move-aborted
//!   {key, moveId, reason}` and keeps or reopens its item; a half-made target is dropped from
//!   the registry and its window destroyed after the lock is released.
//!
//! A ready, an ack and a timer are each one transition under the lock: whichever arrives
//! first decides, and a late one finds its move gone or past its phase and is ignored.
//!
//! Calls on this file's own types are written as paths (`MoveBook::find_key(..)`) so
//! `explicit_sync_unattended_writer_guard`'s call graph resolves them.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::Serialize;
use tauri::{Emitter, Manager, Runtime};

use super::item_key::{
    agent_handle, tile_session, ItemKey, TerminalTabRow, LAYOUT_ITEM_KIND, TAB_ITEM_KIND,
    TILE_ITEM_KIND,
};
use super::label::{self, MAIN_LABEL};
use super::pending_timeout::PENDING_TIMEOUT_MS;
use super::persist;
use super::placement::{self, Anchor, CoordSpace, MonitorInfo, MonitorKey, Placed};
use super::claims::ClaimBook;
use super::registry::{BodyFacts, Incoming, Locked, WindowHost, WindowRegistry};
use super::terminal_refusal;

/// How long the source may take to flush the item's frame writes and let it go.
pub const FLUSH_ACK_MS: u64 = 1_500;

/// How long the registry waits for the source's ack before the move aborts as `no_ack`.
pub const HAND_OFF_MS: u64 = FLUSH_ACK_MS + 500;

/// To the source: flush the item, let it go and ack.
pub const HAND_OFF_EVENT: &str = "window:hand-off";

/// To the source: the move ended without a commit; keep or reopen the item.
pub const MOVE_ABORTED_EVENT: &str = "window:move-aborted";

/// To `main`: items it owns again, to open.
pub const ITEMS_RETURNED_EVENT: &str = "window:items-returned";

/// The `to` that asks for a new window.
pub const NEW_WINDOW: &str = "new";

/// Refusal and abort reasons, sent to callers as written.
pub mod reason {
    pub const STALE: &str = "stale";
    pub const MOVING: &str = "moving";
    pub const PENDING_TARGET: &str = "pending_target";
    pub const SELF: &str = "self";
    pub const UNKNOWN_TARGET: &str = "unknown_target";
    /// The target satellite already holds an item, or one is moving into it: a satellite
    /// shows one item until it has a Layout.
    pub const OCCUPIED: &str = "occupied";
    pub const TILES_OFF: &str = "tiles_off";
    pub const DIRTY: &str = "dirty";
    pub const GONE: &str = "gone";
    pub const TIMEOUT: &str = "timeout";
    pub const NO_ACK: &str = "no_ack";
    pub const WINDOW_FAILED: &str = "window_failed";
    /// Window membership is frozen for a quit or a profile switch.
    pub const FROZEN: &str = "frozen";
    /// A profile switch returned every satellite's items.
    pub const PROFILE_SWITCH: &str = "profile_switch";
    /// The move could not be saved (a write error or no active profile), so nothing moved.
    pub const PERSIST_FAILED: &str = "persist_failed";
    /// A `virtual://` tab whose view needs `main` to render.
    pub const NOT_REHYDRATABLE: &str = "not_rehydratable";
    /// A claim found the tile's body held through its content's `tab` key: nothing moved.
    pub const HELD: &str = "held";
    /// A claim's source shows the body: the person is looking at it, so it stays.
    pub const VISIBLE: &str = "visible";
    /// A claim of a key that is not a tile's: a claim moves tile bodies only.
    pub const NOT_TILE: &str = "not_tile";
    /// A `layout` key: only an open in a new window (`open::window_open`) moves one.
    pub const NOT_MOVABLE: &str = "not_movable";
}

/// Who asked for a move, sent on `window:hand-off`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    /// The owner moves its item away (`window_move_item`).
    Push,
    /// A window pulls a body to itself (Bring here).
    Bring,
    /// A window claims a body it is about to show.
    Claim,
}

/// A per-kind refusal: its reason and, when the check words its own, the text a person sees.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KindRefusal {
    pub reason: &'static str,
    pub text: Option<String>,
}

/// What a kind check reads besides the key: the move's target and the facts gathered
/// before the lock.
pub struct KindAsk<'a> {
    pub to: &'a str,
    pub facts: &'a BodyFacts,
}

/// A per-kind check: `Some` refuses the move before any registry change. It runs under the
/// registry's lock and may read the registry through `Locked`.
pub type KindCheck = fn(&Locked<'_>, &ItemKey, &KindAsk<'_>) -> Option<KindRefusal>;

/// Per-kind checks, by `ItemKey::kind`. Other kinds register theirs here.
const KIND_CHECKS: &[(&str, KindCheck)] = &[
    ("tab", rehydrate_check),
    (TILE_ITEM_KIND, can_move_body_rust),
    (LAYOUT_ITEM_KIND, layout_check),
];

/// The one id scheme that needs `main` to render: a `virtual://` tab.
const VIRTUAL_SCHEME: &str = "virtual://";

/// The `virtual://` prefixes a satellite can render from the path alone. The renderer reads
/// the same file (`src/shared/windows/rehydratable.ts`); a prefix not on it is refused.
static REHYDRATABLE_VIRTUAL: LazyLock<Vec<String>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("fixtures/rehydratable-virtual.json"))
        .expect("rehydratable-virtual.json parses")
});

/// Whether a tab with this id renders in another window: a file, a dashboard or a story page
/// always does, and a `virtual://` tab only when its id is a listed prefix or starts with
/// one followed by `/`.
pub fn rehydratable(id: &str) -> bool {
    if !id.starts_with(VIRTUAL_SCHEME) {
        return true;
    }
    REHYDRATABLE_VIRTUAL.iter().any(|entry: &String| {
        let entry: &str = entry;
        id.strip_prefix(entry)
            .is_some_and(|rest: &str| str::is_empty(rest) || rest.starts_with('/'))
    })
}

/// A `tab` that can't render in another window never leaves `main`.
fn rehydrate_check(_: &Locked<'_>, key: &ItemKey, _: &KindAsk<'_>) -> Option<KindRefusal> {
    (!rehydratable(&key.id)).then_some(KindRefusal {
        reason: reason::NOT_REHYDRATABLE,
        text: None,
    })
}

/// A `tile`'s check. A terminal tile is refused by `terminal_refusal::check` (it runs on
/// another Machine, or its local server can't forget a viewer), and any terminal tile, a
/// shell or an agent, is refused into a satellite while `terminal_refusal::satellite_refused`
/// holds. A tile is a terminal tile by its leaf id's shape, with or without a mirror row: a
/// shell's id has no `kind:` prefix. Any other tile moves.
fn can_move_body_rust(_: &Locked<'_>, key: &ItemKey, ask: &KindAsk<'_>) -> Option<KindRefusal> {
    let terminal = ask.facts.terminal.as_ref();
    let shell = !str::contains(&key.id, ':');
    if terminal.is_none() && !shell && agent_handle(&key.id).is_none() {
        return None;
    }
    if let Some(Err(refusal)) = terminal.map(terminal_refusal::check) {
        return Some(KindRefusal {
            reason: refusal.reason,
            text: Some(refusal.text),
        });
    }
    (ask.to != MAIN_LABEL && terminal_refusal::satellite_refused()).then(|| KindRefusal {
        reason: terminal_refusal::reason::SATELLITE,
        text: Some(terminal_refusal::SATELLITE_TEXT.to_owned()),
    })
}

/// A workspace or group file is never an item a move carries: `window_move_item` and every
/// other move refuse it. Its one way into the move book is `open::window_open`.
fn layout_check(_: &Locked<'_>, _: &ItemKey, _: &KindAsk<'_>) -> Option<KindRefusal> {
    Some(KindRefusal {
        reason: reason::NOT_MOVABLE,
        text: None,
    })
}

/// The refusal, if any, the item's kind gives for a move.
pub fn kind_check(locked: &Locked<'_>, key: &ItemKey, ask: &KindAsk<'_>) -> Option<KindRefusal> {
    kind_check_in(KIND_CHECKS, locked, key, ask)
}

fn kind_check_in(
    checks: &[(&str, KindCheck)],
    locked: &Locked<'_>,
    key: &ItemKey,
    ask: &KindAsk<'_>,
) -> Option<KindRefusal> {
    let (_, check) = Iterator::find(&mut checks.iter(), |(kind, _)| *kind == key.kind)?;
    check(locked, key, ask)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    /// The new target's window is booting.
    Pending,
    /// The source has been asked to let the item go.
    HandingOff,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Move {
    pub id: String,
    pub key: ItemKey,
    pub source: String,
    pub target: String,
    /// The target was made for this move, so an abort drops it.
    pub created: bool,
    pub phase: Phase,
    pub origin: Origin,
    /// A bring of a tile held through a `tab` key: the tile that asked, named on the key's
    /// return to `main` so it mounts there through the tile host.
    pub via_tile: Option<String>,
}

/// How a move ended, for a caller waiting on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MoveEnd {
    Committed,
    Aborted(String),
}

/// The moves in flight, by `moveId`. One per key at a time.
#[derive(Debug, Default)]
pub struct MoveBook {
    next: u64,
    moves: BTreeMap<String, Move>,
    /// Who waits on a move's end, by `moveId`.
    ends: BTreeMap<String, tokio::sync::oneshot::Sender<MoveEnd>>,
}

impl MoveBook {
    /// Whether `label` is the target of a move in flight.
    pub(super) fn targets(&self, label: &str) -> bool {
        self.moves.values().any(|m| m.target == label)
    }

    /// Whether `label` is the source or the target of a move in flight.
    pub(super) fn involves(&self, label: &str) -> bool {
        self.moves.values().any(|m| m.target == label || m.source == label)
    }

    pub(super) fn find_key(&self, key: &ItemKey) -> Option<&Move> {
        Iterator::find(&mut self.moves.values(), |m| m.key == *key)
    }

    /// The key each move in flight holds.
    pub(super) fn keys(&self) -> impl Iterator<Item = &ItemKey> {
        Iterator::map(self.moves.iter(), |(_, m)| &m.key)
    }

    /// Each move holding an old key of `rekeys` holds its new key instead: a rename commits
    /// the move under the new key.
    pub(super) fn rekey(&mut self, rekeys: &BTreeMap<ItemKey, ItemKey>) {
        for (_, m) in &mut self.moves {
            if let Some(new) = rekeys.get(&m.key) {
                m.key = new.clone();
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn open(
        &mut self,
        key: &ItemKey,
        source: &str,
        target: &str,
        created: bool,
        phase: Phase,
        origin: Origin,
        via_tile: Option<String>,
    ) -> Move {
        self.next += 1;
        let m = Move {
            id: format!("mv-{}", self.next),
            key: key.clone(),
            source: source.to_owned(),
            target: target.to_owned(),
            created,
            phase,
            origin,
            via_tile,
        };
        self.moves.insert(m.id.clone(), m.clone());
        m
    }

    pub(super) fn move_by_id(&self, id: &str) -> Option<&Move> {
        self.moves.get(id)
    }

    fn set_phase(&mut self, id: &str, phase: Phase) {
        if let Some(m) = self.moves.get_mut(id) {
            m.phase = phase;
        }
    }

    /// Tells the caller waiting on move `id`, if any, how it ended.
    pub(super) fn wait(&mut self, id: &str) -> tokio::sync::oneshot::Receiver<MoveEnd> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.ends.insert(id.to_owned(), tx);
        rx
    }

    /// Ends move `id` as `end`, telling whoever waits on it.
    pub(super) fn close(&mut self, id: &str, end: MoveEnd) -> Option<Move> {
        if let Some(tx) = self.ends.remove(id) {
            let _ = tx.send(end);
        }
        self.moves.remove(id)
    }

    fn ids(&self) -> Vec<String> {
        BTreeMap::keys(&self.moves).cloned().collect()
    }

    /// Moves whose source or target is `label`.
    fn touching(&self, label: &str) -> Vec<String> {
        self.moves
            .values()
            .filter(|m| m.source == label || m.target == label)
            .map(|m| m.id.clone())
            .collect()
    }

    /// The move waiting for `label` to boot.
    fn pending_for(&self, label: &str) -> Option<String> {
        Iterator::find(&mut self.moves.values(), |m| {
            m.target == label && m.phase == Phase::Pending
        })
        .map(|m| m.id.clone())
    }
}

/// The timers a move arms. Each names its move and the phase it ends.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MoveTimer {
    /// The new target's window has not booted within [`PENDING_TIMEOUT_MS`].
    Pending(String),
    /// The source has not acked within [`HAND_OFF_MS`].
    HandOff(String),
    /// A restored window, keyed by its label, has not booted within [`PENDING_TIMEOUT_MS`]
    /// (`persist::restore_timed_out`).
    Restore(String),
}

/// What a move does outside the registry: events to one window, windows made and
/// destroyed, timers. Slices and focus go through [`WindowHost`].
pub trait MoveHost: WindowHost {
    fn send_event(&self, label: &str, event: &str, payload: serde_json::Value);
    fn window_exists(&self, label: &str) -> bool;
    /// Every attached monitor (`placement::read_monitors`); none by default.
    fn monitors(&self) -> Vec<MonitorInfo> {
        Vec::new()
    }
    /// The monitor `label`'s window is on, the anchor of a window opened from it.
    fn window_monitor(&self, _label: &str) -> Option<MonitorKey> {
        None
    }
    /// Builds `label`'s window at `placed` (`placement::create_satellite_window`).
    fn create_window(&self, label: &str, placed: &Placed) -> Result<(), String>;
    /// [`MoveHost::create_window`] with its native title set at creation.
    fn create_titled_window(&self, label: &str, placed: &Placed, title: &str) -> Result<(), String> {
        let _ = title;
        MoveHost::create_window(self, label, placed)
    }
    fn destroy_window(&self, label: &str);
    fn schedule(&self, ms: u64, timer: MoveTimer);
}

impl<R: Runtime> MoveHost for tauri::AppHandle<R> {
    fn send_event(&self, label: &str, event: &str, payload: serde_json::Value) {
        if let Err(e) = self.emit_to(label, event, payload) {
            log::warn!(target: "windows", "{event} to {label} not sent: {e}");
        }
    }

    fn window_exists(&self, label: &str) -> bool {
        self.get_webview_window(label).is_some()
    }

    fn monitors(&self) -> Vec<MonitorInfo> {
        placement::read_monitors(self)
    }

    fn window_monitor(&self, label: &str) -> Option<MonitorKey> {
        placement::window_monitor(self, label)
    }

    fn create_window(&self, label: &str, placed: &Placed) -> Result<(), String> {
        placement::create_satellite_window(self, label, placed)
    }

    fn create_titled_window(&self, label: &str, placed: &Placed, title: &str) -> Result<(), String> {
        placement::create_titled_satellite_window(self, label, placed, Some(title))
    }

    fn destroy_window(&self, label: &str) {
        if let Some(window) = self.get_webview_window(label) {
            if let Err(e) = window.destroy() {
                log::warn!(target: "windows", "destroy {label} failed: {e}");
            }
        }
    }

    fn schedule(&self, ms: u64, timer: MoveTimer) {
        let app = self.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            let registry = app.state::<WindowRegistry>();
            match &timer {
                MoveTimer::Restore(label) => persist::restore_timed_out(&app, &registry, label),
                _ => on_timer(&app, &registry, &timer),
            }
        });
    }
}

/// The answer to `window_move_item`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum MoveStart {
    /// The move is in flight; its outcome reaches the source as a commit or an abort.
    Started {
        #[serde(rename = "moveId")]
        move_id: String,
        target: String,
    },
    /// Nothing changed. `text` is set when the refusing check wrote its own.
    Refused {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    /// A bring or a claim whose body is already in the target: nothing to move.
    #[serde(rename = "already_here")]
    AlreadyHere,
}

fn refused(reason: &str) -> MoveStart {
    MoveStart::Refused {
        reason: reason.to_owned(),
        text: None,
    }
}

/// What runs after the lock is released.
#[derive(Debug, Default)]
struct After {
    timers: Vec<(u64, MoveTimer)>,
    focus: Option<String>,
    destroy: Vec<String>,
}

fn run_after(host: &impl MoveHost, after: After) {
    destroy_after(host, after.destroy);
    if let Some(label) = after.focus {
        WindowHost::focus(host, &label);
    }
    for (ms, timer) in after.timers {
        MoveHost::schedule(host, ms, timer);
    }
}

/// Destroys the windows an abort left, once the lock is released.
pub(super) fn destroy_after(host: &impl MoveHost, labels: Vec<String>) {
    for label in labels {
        MoveHost::destroy_window(host, &label);
    }
}

/// Starts moving `key` from `caller` to `to` (`"new"`, `"main"` or a window's label), as
/// `window_move_item` does for a key with no facts. `tiles_on` is the launch-time `tiles`
/// flag; with it off no new window opens.
#[cfg(test)]
pub fn move_item(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    caller: &str,
    key: &ItemKey,
    to: &str,
    tiles_on: bool,
) -> MoveStart {
    let facts = BodyFacts::default();
    start_move(
        host,
        registry,
        caller,
        key,
        &facts,
        to,
        Origin::Push,
        tiles_on,
    )
}

/// The key a move of `key` moves: for a `tile` key, the key that holds its body
/// (`Locked::body_holder`); any other key is its own holder.
fn holder_of(locked: &Locked<'_>, key: &ItemKey, facts: &BodyFacts) -> ItemKey {
    if key.kind != TILE_ITEM_KIND {
        return key.clone();
    }
    Option::unwrap_or_else(Locked::body_holder(locked, &key.id, facts), || key.clone())
}

/// The one entry into a move. Under the registry's lock it resolves `key` to its holder and
/// reads the holder's owner as the source, so an owner that changed since the caller looked
/// is the one that hands off. A `push` must come from that owner (`stale` otherwise); a
/// `bring` or `claim` whose source is already `to` is `already_here`, and a `claim` whose
/// body is held through a `tab` key is refused `held`. Then `moving` and the holder kind's
/// check, before any change.
#[allow(clippy::too_many_arguments)]
pub fn start_move(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    caller: &str,
    key: &ItemKey,
    facts: &BodyFacts,
    to: &str,
    origin: Origin,
    tiles_on: bool,
) -> MoveStart {
    start_move_into(
        host, registry, caller, key, facts, to, origin, tiles_on, None, None,
    )
}

/// [`start_move`], and for a started move puts in `ended` what tells how it ends, taken under
/// the lock that opens it so no end is missed. `on_start` runs under that lock once every
/// refusal has passed, before the move opens: a claim is booked there, so a refused one never is.
#[allow(clippy::too_many_arguments)]
pub(super) fn start_move_into(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    caller: &str,
    key: &ItemKey,
    facts: &BodyFacts,
    to: &str,
    origin: Origin,
    tiles_on: bool,
    ended: Option<&mut Option<tokio::sync::oneshot::Receiver<MoveEnd>>>,
    on_start: Option<&mut dyn FnMut(&mut Locked<'_>)>,
) -> MoveStart {
    let mut locked = registry.locked();
    if Locked::frozen(&locked).is_some() {
        return refused(reason::FROZEN);
    }
    let holder = holder_of(&locked, key, facts);
    let via_tile = (origin == Origin::Bring && holder != *key).then(|| key.id.clone());
    let key = &holder;
    let source = Locked::item_owner(&locked, key);
    if origin == Origin::Push {
        if source != caller {
            return refused(reason::STALE);
        }
    } else if source == to {
        return MoveStart::AlreadyHere;
    }
    if origin == Origin::Claim && key.kind == TAB_ITEM_KIND {
        return refused(reason::HELD);
    }
    if MoveBook::find_key(Locked::book_ref(&locked), key).is_some() {
        return refused(reason::MOVING);
    }
    if to == source {
        return refused(reason::SELF);
    }
    let new = to == NEW_WINDOW;
    if new {
        if !tiles_on {
            return refused(reason::TILES_OFF);
        }
    } else if !Locked::has_window(&locked, to) {
        return refused(reason::UNKNOWN_TARGET);
    } else if Locked::is_pending(&locked, to) {
        return refused(reason::PENDING_TARGET);
    } else if !MoveHost::window_exists(host, to) {
        // The entry outlives a closed window until the registry drops it on close.
        return refused(reason::UNKNOWN_TARGET);
    } else if to != MAIN_LABEL
        && (Locked::holds_any_item(&locked, to) || MoveBook::targets(Locked::book_ref(&locked), to))
    {
        return refused(reason::OCCUPIED);
    }
    if let Some(why) = kind_check(&locked, key, &KindAsk { to, facts }) {
        return MoveStart::Refused {
            reason: why.reason.to_owned(),
            text: why.text,
        };
    }
    if let Some(book) = on_start {
        book(&mut locked);
    }

    let mut after = After::default();
    let mut create = None;
    let started = if new {
        let label = label::new_satellite_label();
        let incoming = Incoming {
            key: key.clone(),
            from_number: Locked::number_of(&locked, &source).unwrap_or(1),
            name: None,
        };
        if let Err(e) = Locked::add_pending_target(&mut locked, host, &label, incoming) {
            log::warn!(target: "windows", "move target {label} not added: {e}");
            return refused(reason::WINDOW_FAILED);
        }
        let m = MoveBook::open(
            Locked::book(&mut locked),
            key,
            &source,
            &label,
            true,
            Phase::Pending,
            origin,
            via_tile,
        );
        create = Some(label);
        after
            .timers
            .push((PENDING_TIMEOUT_MS, MoveTimer::Pending(m.id.clone())));
        m
    } else {
        let m = MoveBook::open(
            Locked::book(&mut locked),
            key,
            &source,
            to,
            false,
            Phase::HandingOff,
            origin,
            via_tile,
        );
        send_hand_off(host, &m);
        after
            .timers
            .push((HAND_OFF_MS, MoveTimer::HandOff(m.id.clone())));
        m
    };
    if let Some(slot) = ended {
        *slot = Some(MoveBook::wait(Locked::book(&mut locked), &started.id));
    }
    drop(locked);

    if let Some(label) = create {
        // Next to the source, as every new window opens.
        let placed = placement::place(
            None,
            Anchor::Monitor(MoveHost::window_monitor(host, &source)),
            &MoveHost::monitors(host),
            CoordSpace::native(),
        );
        if let Err(e) = MoveHost::create_window(host, &label, &placed) {
            log::warn!(target: "windows", "move window {label} not built: {e}");
            // The caller gets the refusal; the source never heard of this move, so no
            // `window:move-aborted` follows it.
            let mut locked = registry.locked();
            MoveBook::close(
                Locked::book(&mut locked),
                &started.id,
                MoveEnd::Aborted(reason::WINDOW_FAILED.to_owned()),
            );
            if let Err(e) = Locked::remove_empty_satellite(&mut locked, &label) {
                log::warn!(target: "windows", "move target {label} not removed: {e}");
            }
            Locked::tell_list(&mut locked, host);
            return refused(reason::WINDOW_FAILED);
        }
    }
    run_after(host, after);
    MoveStart::Started {
        move_id: started.id,
        target: started.target,
    }
}

fn send_hand_off(host: &impl MoveHost, m: &Move) {
    MoveHost::send_event(
        host,
        &m.source,
        HAND_OFF_EVENT,
        serde_json::json!({
            "key": m.key,
            "moveId": m.id,
            "budgetMs": FLUSH_ACK_MS,
            "origin": m.origin,
        }),
    );
}

/// `label` has mounted its listeners and holds its slice. Marks it ready; for a move's
/// target this starts the hand-off and leaves `pending` set until the move ends.
pub fn window_ready(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    label: &str,
) -> Result<(), String> {
    let mut locked = registry.locked();
    Locked::mark_window_ready(&mut locked, host, label)?;
    super::claims::window_ready_locked(&mut locked, host, label);
    let Some(id) = MoveBook::pending_for(Locked::book_ref(&locked), label) else {
        return Ok(());
    };
    let mut after = After::default();
    let m = MoveBook::move_by_id(Locked::book_ref(&locked), &id)
        .cloned()
        .expect("pending_for names a move in the book");
    if !MoveHost::window_exists(host, &m.source) {
        after.destroy = abort_locked(&mut locked, host, &id, reason::GONE);
    } else {
        MoveBook::set_phase(Locked::book(&mut locked), &id, Phase::HandingOff);
        send_hand_off(host, &m);
        after.timers.push((HAND_OFF_MS, MoveTimer::HandOff(id)));
    }
    drop(locked);
    run_after(host, after);
    Ok(())
}

/// The source's answer to `window:hand-off`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandOffAck {
    pub move_id: String,
    pub ok: bool,
    #[serde(default)]
    pub reason: Option<String>,
}

/// What an ack did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AckOutcome {
    Committed,
    Aborted,
    /// Not the current move's ack from its source, or the move is past its hand-off.
    Ignored,
}

/// Commits the move on `ok`, else aborts it with the ack's reason (`dirty` by default).
pub fn hand_off_ack(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    caller: &str,
    ack: &HandOffAck,
) -> AckOutcome {
    let mut locked = registry.locked();
    let Some(m) = MoveBook::move_by_id(Locked::book_ref(&locked), &ack.move_id).cloned() else {
        return AckOutcome::Ignored;
    };
    if m.source != caller || m.phase != Phase::HandingOff {
        return AckOutcome::Ignored;
    }
    let mut after = After::default();
    let abort_why = if !ack.ok {
        Some(ack.reason.as_deref().unwrap_or(reason::DIRTY))
    } else if !MoveHost::window_exists(host, &m.target) {
        // The target closed after the move began: the source keeps or reopens the item.
        Some(reason::GONE)
    } else if let Err(why) = commit_locked(&mut locked, host, &m) {
        Some(why)
    } else {
        None
    };
    let outcome = match abort_why {
        None => {
            // A claim is silent: it fires for a window the person may not be using.
            if m.origin != Origin::Claim {
                after.focus = Some(m.target.clone());
            }
            AckOutcome::Committed
        }
        Some(why) => {
            after.destroy = abort_locked(&mut locked, host, &m.id, why);
            AckOutcome::Aborted
        }
    };
    drop(locked);
    run_after(host, after);
    outcome
}

/// Saves the move, transfers the item and closes the move. The section is written first, so
/// a crash after the write finds the item in its target; the target is checked before it.
/// A failed write aborts as `persist_failed` before ownership changes, and a failed transfer
/// after a good write writes the old section back. On an error the move stays open, for the
/// caller to abort with the reason returned.
fn commit_locked(
    locked: &mut Locked<'_>,
    host: &impl MoveHost,
    m: &Move,
) -> Result<(), &'static str> {
    if !Locked::has_window(locked, &m.target) {
        log::warn!(target: "windows", "move {} has no target {}", m.id, m.target);
        return Err(reason::GONE);
    }
    if m.key.kind == LAYOUT_ITEM_KIND {
        return commit_layout_locked(locked, host, m);
    }
    let write = persist::move_write(locked, &m.key, &m.target).map_err(|e| {
        log::warn!(target: "windows", "move {} not saved: {e}", m.id);
        reason::PERSIST_FAILED
    })?;
    let seq = write.seq;
    if let Err(e) = Locked::reassign_item(locked, host, &m.key, &m.target) {
        log::warn!(target: "windows", "move {} not transferred: {e}", m.id);
        match persist::undo_move_write(locked, write) {
            Ok(()) => log::info!(target: "windows", "move {}: saved windows put back", m.id),
            Err(e) => {
                log::warn!(target: "windows", "move {}: saved windows not put back: {e}", m.id)
            }
        }
        return Err(reason::GONE);
    }
    MoveBook::close(Locked::book(locked), &m.id, MoveEnd::Committed);
    ClaimBook::move_ended(Locked::claim_book(locked), &m.key, None);
    if m.target == MAIN_LABEL {
        let mut returned = serde_json::json!({ "items": [m.key], "reason": "move", "seqs": [seq] });
        if let Some(tile) = &m.via_tile {
            returned["viaTile"] = serde_json::json!(tile);
        }
        MoveHost::send_event(host, MAIN_LABEL, ITEMS_RETURNED_EVENT, returned);
    }
    if m.created {
        if let Err(e) = Locked::clear_target_pending(locked, host, &m.target) {
            log::warn!(target: "windows", "move target {} not cleared: {e}", m.target);
        }
    }
    Ok(())
}

/// A `layout` key's commit: the caller lets the file go and the new window shows it, in one
/// registry transaction (`Locked::commit_layout`). No item changes owner, so the owner map never
/// holds a `layout` key and nothing is transferred.
fn commit_layout_locked(
    locked: &mut Locked<'_>,
    host: &impl MoveHost,
    m: &Move,
) -> Result<(), &'static str> {
    let layout = super::open::layout_ref(&m.key.team, &m.key.id);
    if let Err(e) = Locked::commit_layout(locked, host, &m.source, &m.target, &m.key.team, &layout)
    {
        log::warn!(target: "windows", "open {} not committed: {e}", m.id);
        return Err(reason::GONE);
    }
    MoveBook::close(Locked::book(locked), &m.id, MoveEnd::Committed);
    if let Err(e) = Locked::clear_target_pending(locked, host, &m.target) {
        log::warn!(target: "windows", "open target {} not cleared: {e}", m.target);
    }
    Ok(())
}

/// Ends move `id` without a commit, under the lock. Returns the windows to destroy once
/// the lock is released.
fn abort_locked(locked: &mut Locked<'_>, host: &impl MoveHost, id: &str, why: &str) -> Vec<String> {
    let Some(m) = MoveBook::close(Locked::book(locked), id, MoveEnd::Aborted(why.to_owned()))
    else {
        return Vec::new();
    };
    ClaimBook::move_ended(Locked::claim_book(locked), &m.key, Some(why));
    if !Locked::claims_ref(locked).is_empty() {
        WindowHost::claims_due(host);
    }
    let mut destroy = Vec::new();
    if m.created {
        if let Err(e) = Locked::remove_empty_satellite(locked, &m.target) {
            log::warn!(target: "windows", "move target {} not removed: {e}", m.target);
        }
        Locked::tell_list(locked, host);
        destroy.push(m.target.clone());
    }
    // A bring or a claim's source only puts the body back, from its own ack's answer.
    if m.origin == Origin::Push {
        MoveHost::send_event(
            host,
            &m.source,
            MOVE_ABORTED_EVENT,
            serde_json::json!({ "key": m.key, "moveId": m.id, "reason": why }),
        );
    }
    destroy
}

/// The item `key` was closed while a move held it: the move ends without a commit, so it
/// puts nothing back, and a target made for it is dropped. The source hears nothing: its
/// slice no longer holds the item, and its ack finds no move. Returns the windows to destroy
/// once the lock is released.
pub(super) fn drop_move_locked(locked: &mut Locked<'_>, key: &ItemKey) -> Vec<String> {
    let Some(id) = Option::map(MoveBook::find_key(Locked::book_ref(locked), key), |m| {
        m.id.clone()
    }) else {
        return vec![];
    };
    let Some(m) = MoveBook::close(
        Locked::book(locked),
        &id,
        MoveEnd::Aborted(reason::GONE.to_owned()),
    ) else {
        return vec![];
    };
    ClaimBook::move_ended(Locked::claim_book(locked), &m.key, Some(reason::GONE));
    if !m.created {
        return vec![];
    }
    if let Err(e) = Locked::remove_empty_satellite(locked, &m.target) {
        log::warn!(target: "windows", "move target {} not removed: {e}", m.target);
    }
    vec![m.target]
}

/// A move timer fired. It aborts its move only if the move is still in the phase the
/// timer was armed for.
pub fn on_timer(host: &impl MoveHost, registry: &WindowRegistry, timer: &MoveTimer) {
    let (id, phase, why) = match timer {
        MoveTimer::Pending(id) => (id, Phase::Pending, reason::TIMEOUT),
        MoveTimer::HandOff(id) => (id, Phase::HandingOff, reason::NO_ACK),
        // A restore's timer names a window, not a move (`persist::restore_timed_out`).
        MoveTimer::Restore(_) => return,
    };
    let mut locked = registry.locked();
    let current =
        MoveBook::move_by_id(Locked::book_ref(&locked), id).is_some_and(|m| m.phase == phase);
    if !current {
        return;
    }
    let destroy = abort_locked(&mut locked, host, id, why);
    drop(locked);
    destroy_after(host, destroy);
}

/// `label`'s window is gone: every move it is the source or target of aborts as `gone`.
pub fn window_gone(host: &impl MoveHost, registry: &WindowRegistry, label: &str) {
    let mut locked = registry.locked();
    super::claims::window_gone_locked(&mut locked, host, label);
    let mut destroy = Vec::new();
    for id in MoveBook::touching(Locked::book_ref(&locked), label) {
        Vec::extend(
            &mut destroy,
            abort_locked(&mut locked, host, &id, reason::GONE),
        );
    }
    drop(locked);
    destroy_after(host, destroy);
}

/// Aborts every move in flight with `why`, under the caller's lock. Returns the windows
/// to destroy once the caller releases it. Quit and profile switch call it.
pub fn abort_all_moves_locked(
    locked: &mut Locked<'_>,
    host: &impl MoveHost,
    why: &str,
) -> Vec<String> {
    let mut destroy = Vec::new();
    for id in MoveBook::ids(Locked::book_ref(locked)) {
        Vec::extend(&mut destroy, abort_locked(locked, host, &id, why));
    }
    destroy
}

/// Aborts every move in flight with `why`.
// The profile switch calls it.
#[cfg_attr(not(test), allow(dead_code))]
pub fn abort_all_moves(host: &impl MoveHost, registry: &WindowRegistry, why: &str) {
    let mut locked = registry.locked();
    let destroy = abort_all_moves_locked(&mut locked, host, why);
    drop(locked);
    destroy_after(host, destroy);
}

/// To each owner of a body a move would take: answer `window_can_move_check_ack` with
/// whether each key may leave it now (`dirty` when a file in it has an unsaved edit).
pub const CAN_MOVE_CHECK_EVENT: &str = "window:can-move-check";

/// One item's answer from `window_can_move_bodies`. `text` is set when the refusing check
/// wrote its own, as the terminal check does.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct CanMoveResult {
    pub key: ItemKey,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

impl CanMoveResult {
    fn ok(key: &ItemKey) -> Self {
        Self {
            key: key.clone(),
            ok: true,
            reason: None,
            text: None,
        }
    }

    fn refused(key: &ItemKey, reason: &str, text: Option<String>) -> Self {
        Self {
            key: key.clone(),
            ok: false,
            reason: Some(reason.to_owned()),
            text,
        }
    }
}

/// The owner checks in flight, by `checkId`: the window asked and where its answer goes.
#[derive(Default)]
pub struct CanMoveChecks {
    inner: std::sync::Mutex<CheckBook>,
}

#[derive(Default)]
struct CheckBook {
    next: u64,
    waiting: BTreeMap<String, (String, tokio::sync::oneshot::Sender<Vec<CanMoveResult>>)>,
}

impl CanMoveChecks {
    fn open(&self, owner: &str) -> (String, tokio::sync::oneshot::Receiver<Vec<CanMoveResult>>) {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let mut book = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        book.next += 1;
        let id = format!("ck-{}", book.next);
        book.waiting.insert(id.clone(), (owner.to_owned(), tx));
        (id, rx)
    }

    fn drop_check(&self, id: &str) {
        let mut book = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        book.waiting.remove(id);
    }

    /// `caller`'s answer to the check `check_id`. Only the window asked counts; a late or
    /// unknown answer finds nothing and is dropped.
    pub fn ack(&self, caller: &str, check_id: &str, results: Vec<CanMoveResult>) -> bool {
        let mut book = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let asked = book
            .waiting
            .get(check_id)
            .is_some_and(|(owner, _)| owner == caller);
        if !asked {
            return false;
        }
        let Some((_, tx)) = book.waiting.remove(check_id) else {
            return false;
        };
        tx.send(results).is_ok()
    }
}

/// Whether each of `items` (a key and the facts read for it) may move to `to`, before any
/// change. Under the registry's lock each key resolves to its holder, which is refused
/// `moving` when it is in a move, then by its kind's check. The rest are asked of their
/// owners outside the lock, each owner once and all of them in parallel under one
/// [`HAND_OFF_MS`] deadline; an owner that does not answer in time refuses its keys `no_ack`.
/// Answers come back in the order of `items`.
pub async fn can_move_bodies(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    checks: &CanMoveChecks,
    items: &[(ItemKey, BodyFacts)],
    to: &str,
) -> Vec<CanMoveResult> {
    let mut answers: Vec<Option<CanMoveResult>> = vec![None; items.len()];
    let mut asks: BTreeMap<String, Vec<(usize, ItemKey)>> = BTreeMap::new();
    {
        let locked = registry.locked();
        for (i, (key, facts)) in items.iter().enumerate() {
            let holder = holder_of(&locked, key, facts);
            if MoveBook::find_key(Locked::book_ref(&locked), &holder).is_some() {
                answers[i] = Some(CanMoveResult::refused(key, reason::MOVING, None));
            } else if let Some(why) = kind_check(&locked, &holder, &KindAsk { to, facts }) {
                answers[i] = Some(CanMoveResult::refused(key, why.reason, why.text));
            } else {
                let owner = Locked::item_owner(&locked, &holder);
                asks.entry(owner).or_default().push((i, holder));
            }
        }
    }
    let mut asked = Vec::new();
    for (owner, keys) in asks {
        let (check_id, rx) = CanMoveChecks::open(checks, &owner);
        let holders: Vec<&ItemKey> = keys.iter().map(|(_, holder)| holder).collect();
        MoveHost::send_event(
            host,
            &owner,
            CAN_MOVE_CHECK_EVENT,
            serde_json::json!({ "checkId": check_id, "keys": holders }),
        );
        asked.push((check_id, keys, rx));
    }
    let deadline = std::time::Duration::from_millis(HAND_OFF_MS);
    let heard = futures_util::future::join_all(
        asked
            .iter_mut()
            .map(|(_, _, rx)| tokio::time::timeout(deadline, rx)),
    )
    .await;
    for ((check_id, keys, _), heard) in asked.iter().zip(heard) {
        let results = match heard {
            Ok(Ok(results)) => Some(results),
            _ => {
                CanMoveChecks::drop_check(checks, check_id);
                None
            }
        };
        for (i, holder) in keys {
            let key = &items[*i].0;
            let answer = results
                .as_ref()
                .and_then(|results| Iterator::find(&mut results.iter(), |r| r.key == *holder));
            answers[*i] = Some(match answer {
                Some(r) if r.ok => CanMoveResult::ok(key),
                Some(r) => CanMoveResult::refused(
                    key,
                    r.reason.as_deref().unwrap_or(reason::DIRTY),
                    r.text.clone(),
                ),
                None => CanMoveResult::refused(key, reason::NO_ACK, None),
            });
        }
    }
    // Every item was answered under the lock or by its owner.
    answers.into_iter().flatten().collect()
}

/// The facts a move of `key` reads before the registry lock: the viewer-state mirror's
/// `terminalTabs` give each bare id its team and a terminal tile its tab, whose Machine (by
/// its label) and this Mac's server capability are its terminal facts. An agent tile with no
/// running session has no terminal facts. `tab` is the tab item the caller's window shows the
/// tile through (`tabItemOfTile`), so a tile a satellite holds by that tab finds its holder.
pub async fn body_facts(app: &tauri::AppHandle, key: &ItemKey, tab: Option<ItemKey>) -> BodyFacts {
    let mirror = app.state::<crate::mcp::state::McpViewerState>();
    let viewer = crate::mcp::state::McpViewerState::get(&mirror);
    let rows: Vec<TerminalTabRow> =
        serde_json::from_value(viewer["terminalTabs"].clone()).unwrap_or_default();
    use crate::commands::dashboard_launch::DashboardLaunchState;
    let launches = app.try_state::<DashboardLaunchState>();
    let handle_of = |session: &str| {
        launches
            .as_ref()
            .and_then(|state| DashboardLaunchState::handle_for_session(state, session))
    };
    let terminal = match tile_session(key, &rows, handle_of) {
        None => None,
        Some(row) => {
            let remote = row
                .machine_id
                .as_deref()
                .filter(|id| *id != crate::commands::machines::LOCAL_MACHINE_ID);
            Some(match remote {
                Some(id) => {
                    let labels = crate::commands::machines::machine_labels(app).await;
                    terminal_refusal::TerminalFacts {
                        machine: Some(labels.get(id).cloned().unwrap_or_else(|| id.to_owned())),
                        can_move_terminals: false,
                    }
                }
                None => terminal_refusal::TerminalFacts {
                    machine: None,
                    can_move_terminals: crate::commands::pty_backend::local_session_can_move(
                        app, &row.id,
                    ),
                },
            })
        }
    };
    facts_of(rows, key, tab, terminal)
}

/// [`body_facts`] from what it read: each row's team, and `tab` as the tab of a tile `key`.
fn facts_of(
    rows: Vec<TerminalTabRow>,
    key: &ItemKey,
    tab: Option<ItemKey>,
    terminal: Option<terminal_refusal::TerminalFacts>,
) -> BodyFacts {
    let tile = (key.kind == TILE_ITEM_KIND).then_some(&key.id);
    BodyFacts {
        teams: rows.into_iter().map(|row| (row.id, row.team)).collect(),
        tabs: Iterator::collect(Option::zip(tile.cloned(), tab).into_iter()),
        terminal,
    }
}

/// How a bring ended: the body is here (`committed`, `already_here`), or it stayed with its
/// owner and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum BringEnd {
    Committed,
    #[serde(rename = "already_here")]
    AlreadyHere,
    Refused {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
}

/// `caller` brings `key`'s body to itself, whatever its owner shows: [`start_move`] with
/// `bring`, then the move's end, awaited with the registry's lock free.
pub async fn bring_item(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    caller: &str,
    key: &ItemKey,
    facts: &BodyFacts,
    tiles_on: bool,
) -> BringEnd {
    let mut ended = None;
    let start = start_move_into(
        host,
        registry,
        caller,
        key,
        facts,
        caller,
        Origin::Bring,
        tiles_on,
        Some(&mut ended),
        None,
    );
    match start {
        MoveStart::Started { .. } => {}
        MoveStart::AlreadyHere => return BringEnd::AlreadyHere,
        MoveStart::Refused { reason, text } => return BringEnd::Refused { reason, text },
    }
    let Some(end) = ended else {
        return BringEnd::Refused {
            reason: reason::GONE.to_owned(),
            text: None,
        };
    };
    match end.await {
        Ok(MoveEnd::Committed) => BringEnd::Committed,
        Ok(MoveEnd::Aborted(reason)) => BringEnd::Refused { reason, text: None },
        // The book was dropped with the move in it.
        Err(_) => BringEnd::Refused {
            reason: reason::GONE.to_owned(),
            text: None,
        },
    }
}

/// The window holding `key`'s body: the owner of its holder.
pub fn body_owner_label(registry: &WindowRegistry, key: &ItemKey, facts: &BodyFacts) -> String {
    let locked = registry.locked();
    if key.kind == TILE_ITEM_KIND {
        return Locked::owner_of_body(&locked, &key.id, facts);
    }
    Locked::item_owner(&locked, key)
}

/// Bring here: the calling window takes `key`'s body, and the answer waits for the move's end.
#[tauri::command]
pub async fn window_bring_item(
    app: tauri::AppHandle,
    window: tauri::Window,
    key: ItemKey,
    tab: Option<ItemKey>,
) -> BringEnd {
    let tiles_on = crate::flags::tiles_enabled(app.state::<crate::flags::TilesFlag>());
    let facts = body_facts(&app, &key, tab).await;
    let registry = app.state::<WindowRegistry>();
    bring_item(
        &app,
        &registry,
        tauri::Window::label(&window),
        &key,
        &facts,
        tiles_on,
    )
    .await
}

/// Go to window: focuses the window holding `key`'s body, `main` for a body no satellite holds.
#[tauri::command]
pub async fn window_focus_body_owner(
    app: tauri::AppHandle,
    key: ItemKey,
    tab: Option<ItemKey>,
) -> Result<(), String> {
    let facts = body_facts(&app, &key, tab).await;
    let registry = app.state::<WindowRegistry>();
    let owner = body_owner_label(&registry, &key, &facts);
    super::focus_cmd::focus_window(&app, &registry, &owner)
}

/// Moves `key` from the calling window to `to`: `"new"`, `"main"` or a window's label.
#[tauri::command]
pub async fn window_move_item(
    app: tauri::AppHandle,
    window: tauri::Window,
    key: ItemKey,
    to: String,
) -> MoveStart {
    let tiles_on = crate::flags::tiles_enabled(app.state::<crate::flags::TilesFlag>());
    let facts = body_facts(&app, &key, None).await;
    let registry = app.state::<WindowRegistry>();
    start_move(
        &app,
        &registry,
        tauri::Window::label(&window),
        &key,
        &facts,
        &to,
        Origin::Push,
        tiles_on,
    )
}

/// Whether each of `keys` may move to `to` (`"new"`, `"main"` or a window's label) now,
/// before anything changes: [`can_move_bodies`] over the facts read for each. `tabs`, parallel
/// to `keys`, gives a tile key the tab item its window shows it through.
#[tauri::command]
pub async fn window_can_move_bodies(
    app: tauri::AppHandle,
    keys: Vec<ItemKey>,
    tabs: Option<Vec<Option<ItemKey>>>,
    to: String,
) -> Vec<CanMoveResult> {
    let mut items = Vec::with_capacity(keys.len());
    let mut tabs = Option::unwrap_or_default(tabs).into_iter();
    for key in keys {
        let facts = body_facts(&app, &key, Iterator::next(&mut tabs).flatten()).await;
        items.push((key, facts));
    }
    let registry = app.state::<WindowRegistry>();
    let checks = app.state::<CanMoveChecks>();
    can_move_bodies(&app, &registry, &checks, &items, &to).await
}

/// An owner's answer to `window:can-move-check`; `false` when it was not asked or is late.
#[tauri::command]
pub async fn window_can_move_check_ack(
    app: tauri::AppHandle,
    window: tauri::Window,
    check_id: String,
    results: Vec<CanMoveResult>,
) -> bool {
    let checks = app.state::<CanMoveChecks>();
    CanMoveChecks::ack(&checks, tauri::Window::label(&window), &check_id, results)
}

/// The source's answer to `window:hand-off`.
#[tauri::command]
pub async fn window_hand_off_ack(
    app: tauri::AppHandle,
    window: tauri::Window,
    ack: HandOffAck,
) -> AckOutcome {
    let registry = app.state::<WindowRegistry>();
    hand_off_ack(&app, &registry, tauri::Window::label(&window), &ack)
}

#[cfg(test)]
pub(super) mod bench {
    use super::*;
    use crate::windows::registry::WindowSlice;
    use std::cell::RefCell;
    use std::collections::BTreeSet;

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum Fx {
        Slice(WindowSlice),
        Focused {
            label: String,
            under_lock: bool,
        },
        Event {
            label: String,
            event: String,
            payload: serde_json::Value,
        },
        Created(String),
        Destroyed {
            label: String,
            under_lock: bool,
        },
        Scheduled(u64, MoveTimer),
        /// `WindowHost::claims_due`: a claim may be due a re-run.
        ClaimsDue,
    }

    /// Records every effect in order, and which windows exist.
    pub struct Rec<'a> {
        pub reg: &'a WindowRegistry,
        pub fx: RefCell<Vec<Fx>>,
        pub windows: RefCell<BTreeSet<String>>,
        pub fail_create: bool,
        /// The monitors the host reports, and the monitor each window is on.
        pub monitors: Vec<MonitorInfo>,
        pub on: BTreeMap<String, MonitorKey>,
        /// Each window built, with the `Placed` it was built at.
        pub placed: RefCell<Vec<(String, Placed)>>,
        /// Each window built with a title, and the title.
        pub titles: RefCell<Vec<(String, String)>>,
    }

    impl<'a> Rec<'a> {
        pub fn new(reg: &'a WindowRegistry) -> Self {
            Self {
                reg,
                fx: RefCell::default(),
                windows: RefCell::new(BTreeSet::from([MAIN_LABEL.to_owned()])),
                fail_create: false,
                monitors: Vec::new(),
                on: BTreeMap::new(),
                placed: RefCell::default(),
                titles: RefCell::default(),
            }
        }

        pub fn events(&self, event: &str) -> Vec<(String, serde_json::Value)> {
            self.fx
                .borrow()
                .iter()
                .filter_map(|f| match f {
                    Fx::Event {
                        label,
                        event: e,
                        payload,
                    } if e == event => Some((label.clone(), payload.clone())),
                    _ => None,
                })
                .collect()
        }

        pub fn timers(&self) -> Vec<MoveTimer> {
            self.fx
                .borrow()
                .iter()
                .filter_map(|f| match f {
                    Fx::Scheduled(_, t) => Some(t.clone()),
                    _ => None,
                })
                .collect()
        }

        pub fn clear(&self) {
            self.fx.borrow_mut().clear();
        }
    }

    impl WindowHost for Rec<'_> {
        fn send_slice(&self, slice: &WindowSlice) {
            self.fx.borrow_mut().push(Fx::Slice(slice.clone()));
        }

        fn focus(&self, label: &str) {
            let under_lock = self.reg.is_locked();
            self.fx.borrow_mut().push(Fx::Focused {
                label: label.to_owned(),
                under_lock,
            });
        }

        fn claims_due(&self) {
            self.fx.borrow_mut().push(Fx::ClaimsDue);
        }
    }

    impl MoveHost for Rec<'_> {
        fn send_event(&self, label: &str, event: &str, payload: serde_json::Value) {
            self.fx.borrow_mut().push(Fx::Event {
                label: label.to_owned(),
                event: event.to_owned(),
                payload,
            });
        }

        fn window_exists(&self, label: &str) -> bool {
            self.windows.borrow().contains(label)
        }

        fn monitors(&self) -> Vec<MonitorInfo> {
            self.monitors.clone()
        }

        fn window_monitor(&self, label: &str) -> Option<MonitorKey> {
            self.on.get(label).cloned()
        }

        fn create_window(&self, label: &str, placed: &Placed) -> Result<(), String> {
            if self.fail_create {
                return Err("no display".to_owned());
            }
            self.windows.borrow_mut().insert(label.to_owned());
            self.fx.borrow_mut().push(Fx::Created(label.to_owned()));
            self.placed
                .borrow_mut()
                .push((label.to_owned(), placed.clone()));
            Ok(())
        }

        fn create_titled_window(
            &self,
            label: &str,
            placed: &Placed,
            title: &str,
        ) -> Result<(), String> {
            MoveHost::create_window(self, label, placed)?;
            self.titles
                .borrow_mut()
                .push((label.to_owned(), title.to_owned()));
            Ok(())
        }

        fn destroy_window(&self, label: &str) {
            let under_lock = self.reg.is_locked();
            self.windows.borrow_mut().remove(label);
            self.fx.borrow_mut().push(Fx::Destroyed {
                label: label.to_owned(),
                under_lock,
            });
        }

        fn schedule(&self, ms: u64, timer: MoveTimer) {
            self.fx.borrow_mut().push(Fx::Scheduled(ms, timer));
        }
    }

    /// A kind check's ask for a move into `main` with no facts.
    pub fn ask() -> KindAsk<'static> {
        KindAsk {
            to: MAIN_LABEL,
            facts: Box::leak(Box::default()),
        }
    }

    pub fn tab(id: &str) -> ItemKey {
        ItemKey {
            kind: "tab".to_owned(),
            team: "org/team".to_owned(),
            id: id.to_owned(),
        }
    }

    /// Opens a ready satellite `label` holding `items`.
    pub fn satellite(rec: &Rec<'_>, label: &str, items: &[ItemKey]) {
        rec.reg.add_satellite(rec, label).unwrap();
        rec.reg.ready(rec, label).unwrap();
        for key in items {
            rec.reg.reassign_item(rec, key, label).unwrap();
        }
        rec.windows.borrow_mut().insert(label.to_owned());
    }

    pub fn started(outcome: MoveStart) -> (String, String) {
        match outcome {
            MoveStart::Started { move_id, target } => (move_id, target),
            MoveStart::Refused { reason, .. } => panic!("refused: {reason}"),
            MoveStart::AlreadyHere => panic!("already here"),
        }
    }

    pub fn reason_of(outcome: MoveStart) -> String {
        match outcome {
            MoveStart::Refused { reason, .. } => reason,
            MoveStart::Started { move_id, .. } => panic!("started {move_id}"),
            MoveStart::AlreadyHere => panic!("already here"),
        }
    }

    pub fn ack(move_id: &str, ok: bool, reason: Option<&str>) -> HandOffAck {
        HandOffAck {
            move_id: move_id.to_owned(),
            ok,
            reason: reason.map(str::to_owned),
        }
    }

    /// `label`'s slice, as `main` reads it.
    pub fn slice(reg: &WindowRegistry, label: &str) -> WindowSlice {
        reg.get_slice(MAIN_LABEL, label).unwrap()
    }
}

#[cfg(test)]
mod call {
    use super::bench::*;
    use super::*;

    #[test]
    fn to_new_goes_through_place() {
        use crate::windows::placement::fixtures::{a, b};
        let reg = WindowRegistry::new();
        let mut rec = Rec::new(&reg);
        rec.monitors = vec![a(), b()];
        rec.on.insert("sat-1".to_owned(), MonitorInfo::key(&b()));
        satellite(&rec, "sat-1", &[tab("a.md")]);
        let (_, target) = started(move_item(
            &rec,
            &reg,
            "sat-1",
            &tab("a.md"),
            NEW_WINDOW,
            true,
        ));
        let placed = rec.placed.borrow().clone();
        let expected = placement::place(
            None,
            Anchor::Monitor(Some(MonitorInfo::key(&b()))),
            &[a(), b()],
            CoordSpace::native(),
        );
        assert_eq!(placed, vec![(target, expected.clone())]);
        // The new window next to its source on `B`: 60% of its work area, centred.
        assert_eq!(
            expected.position,
            Some(tauri::LogicalPosition::new(384.0, 202.0))
        );
        assert_eq!(expected.size, tauri::LogicalSize::new(1152.0, 648.0));
        assert!(!expected.record);
    }

    #[test]
    fn a_caller_that_does_not_own_the_key_is_refused_as_stale() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[]);
        let out = move_item(&rec, &reg, "sat-1", &key, MAIN_LABEL, true);
        assert_eq!(reason_of(out), reason::STALE);
    }

    #[test]
    fn a_pending_window_is_never_a_target() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        reg.add_satellite(&rec, "sat-1").unwrap();
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("a.md"), "sat-1", true);
        assert_eq!(reason_of(out), reason::PENDING_TARGET);
    }

    #[test]
    fn a_key_already_moving_is_locked() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[]);
        let key = tab("a.md");
        started(move_item(&rec, &reg, MAIN_LABEL, &key, "sat-1", true));
        let out = move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true);
        assert_eq!(reason_of(out), reason::MOVING);
    }

    #[test]
    fn a_move_to_the_caller_s_own_window_is_refused_as_self() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("a.md"), MAIN_LABEL, true);
        assert_eq!(reason_of(out), reason::SELF);
    }

    #[test]
    fn an_unknown_target_is_refused() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("a.md"), "pane-x", true);
        assert_eq!(reason_of(out), reason::UNKNOWN_TARGET);
    }

    #[test]
    fn a_satellite_that_holds_an_item_is_refused_as_occupied() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        rec.clear();
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("b.md"), "sat-1", true);
        assert_eq!(reason_of(out), reason::OCCUPIED);
        assert!(rec.fx.borrow().is_empty());
        assert_eq!(reg.owner(&tab("b.md")), MAIN_LABEL);
    }

    #[test]
    fn a_satellite_an_item_is_moving_into_is_refused_as_occupied() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[]);
        started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("a.md"),
            "sat-1",
            true,
        ));
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("b.md"), "sat-1", true);
        assert_eq!(reason_of(out), reason::OCCUPIED);
    }

    #[test]
    fn main_is_never_occupied() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (a, b) = (tab("a.md"), tab("b.md"));
        satellite(&rec, "sat-1", &[a.clone(), b.clone()]);
        started(move_item(&rec, &reg, "sat-1", &a, MAIN_LABEL, true));
        started(move_item(&rec, &reg, "sat-1", &b, MAIN_LABEL, true));
    }

    #[test]
    fn a_refusal_changes_nothing() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let before = slice(&reg, MAIN_LABEL);
        for to in ["pane-x", MAIN_LABEL] {
            move_item(&rec, &reg, MAIN_LABEL, &tab("a.md"), to, true);
        }
        assert_eq!(slice(&reg, MAIN_LABEL), before);
        assert!(rec.fx.borrow().is_empty());
    }

    #[test]
    fn a_new_window_with_tiles_off_is_refused_before_any_entry_exists() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("a.md"), NEW_WINDOW, false);
        assert_eq!(reason_of(out), reason::TILES_OFF);
        assert!(slice(&reg, MAIN_LABEL).owners.is_empty());
        assert!(
            rec.fx.borrow().is_empty(),
            "no entry, no window: {:?}",
            rec.fx.borrow()
        );
    }

    #[test]
    fn a_move_to_main_with_tiles_off_is_not_refused_for_the_flag() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[key.clone()]);
        started(move_item(&rec, &reg, "sat-1", &key, MAIN_LABEL, false));
    }

    #[test]
    fn a_new_window_creates_one_registered_pending_entry() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        let (move_id, target) = started(move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true));
        assert!(target.starts_with("pane-"), "{target}");
        let s = slice(&reg, &target);
        assert!(s.pending);
        assert!(s.items.is_empty(), "no item until commit");
        assert_eq!(s.number, 2);
        assert_eq!(
            s.incoming,
            Some(Incoming {
                key,
                from_number: 1,
                name: None,
            })
        );
        let created: Vec<_> = rec
            .fx
            .borrow()
            .iter()
            .filter(|f| matches!(f, bench::Fx::Created(_)))
            .cloned()
            .collect();
        assert_eq!(created, vec![bench::Fx::Created(target)]);
        assert_eq!(rec.timers(), vec![MoveTimer::Pending(move_id)]);
        assert!(
            rec.events(HAND_OFF_EVENT).is_empty(),
            "the hand-off waits for ready"
        );
    }

    #[test]
    fn a_new_target_stays_pending_after_ready_and_ready_starts_the_hand_off() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        let (move_id, target) = started(move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true));
        rec.clear();
        window_ready(&rec, &reg, &target).unwrap();
        assert!(slice(&reg, &target).pending);
        assert_eq!(
            rec.events(HAND_OFF_EVENT),
            vec![(
                MAIN_LABEL.to_owned(),
                serde_json::json!({"key": key, "moveId": move_id, "budgetMs": FLUSH_ACK_MS, "origin": "push"})
            )]
        );
        assert_eq!(rec.timers(), vec![MoveTimer::HandOff(move_id)]);
    }

    #[test]
    fn a_move_to_an_existing_window_hands_off_at_once() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[]);
        rec.clear();
        let key = tab("a.md");
        let (move_id, _) = started(move_item(&rec, &reg, MAIN_LABEL, &key, "sat-1", true));
        assert_eq!(rec.events(HAND_OFF_EVENT).len(), 1);
        assert_eq!(rec.timers(), vec![MoveTimer::HandOff(move_id)]);
    }

    #[test]
    fn the_kind_check_refuses_with_its_own_reason_before_any_change() {
        // A check reads the registry under the move's lock.
        fn no_tabs_from_main(
            locked: &Locked<'_>,
            key: &ItemKey,
            _: &KindAsk<'_>,
        ) -> Option<KindRefusal> {
            (Locked::item_owner(locked, key) == MAIN_LABEL).then_some(KindRefusal {
                reason: "tab_refused",
                text: None,
            })
        }
        let reg = WindowRegistry::new();
        let locked = reg.locked();
        let checks: &[(&str, KindCheck)] = &[("tab", no_tabs_from_main)];
        assert_eq!(
            kind_check_in(checks, &locked, &tab("a.md"), &ask()).map(|r| r.reason),
            Some("tab_refused")
        );
        let other = ItemKey {
            kind: "tile".to_owned(),
            ..tab("a.md")
        };
        assert_eq!(kind_check_in(checks, &locked, &other, &ask()), None);
    }

    #[test]
    fn new_windows_take_the_lowest_free_number() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (_, a) = started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("a.md"),
            NEW_WINDOW,
            true,
        ));
        let (_, b) = started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("b.md"),
            NEW_WINDOW,
            true,
        ));
        assert_eq!((slice(&reg, &a).number, slice(&reg, &b).number), (2, 3));
    }

    #[test]
    fn the_answer_serializes_with_its_status() {
        let started = MoveStart::Started {
            move_id: "mv-1".to_owned(),
            target: "pane-x".to_owned(),
        };
        assert_eq!(
            serde_json::to_value(started).unwrap(),
            serde_json::json!({"status": "started", "moveId": "mv-1", "target": "pane-x"})
        );
        assert_eq!(
            serde_json::to_value(refused(reason::STALE)).unwrap(),
            serde_json::json!({"status": "refused", "reason": "stale"})
        );
    }
}

#[cfg(test)]
mod rehydrate {
    use super::bench::*;
    use super::*;

    #[test]
    fn an_unlisted_virtual_tab_is_refused_and_nothing_is_created() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let before = slice(&reg, MAIN_LABEL);
        let out = move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("virtual://settings"),
            NEW_WINDOW,
            true,
        );
        assert_eq!(reason_of(out), reason::NOT_REHYDRATABLE);
        assert_eq!(slice(&reg, MAIN_LABEL), before);
        assert!(rec.fx.borrow().is_empty(), "{:?}", rec.fx.borrow());
    }

    #[test]
    fn an_inbox_message_tab_and_a_file_tab_start() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        for id in [
            "virtual://inbox-message/acme/mail/7",
            "content/mockups.html",
        ] {
            started(move_item(
                &rec,
                &reg,
                MAIN_LABEL,
                &tab(id),
                NEW_WINDOW,
                true,
            ));
        }
    }

    #[test]
    fn a_listed_entry_matches_itself_and_its_slash_children_only() {
        assert!(rehydratable("virtual://inbox-message/acme/mail/7"));
        assert!(rehydratable("virtual://inbox-message"));
        for id in [
            "virtual://inbox-message-search",
            "virtual://inbox-messages",
            "virtual://inbox-message?x",
            "virtual://inbox-message#x",
            "virtual://agents",
        ] {
            assert!(!rehydratable(id), "{id}");
        }
        assert!(rehydratable("team/pages/a.md"));
    }

    #[test]
    fn every_listed_entry_is_a_bare_virtual_prefix() {
        assert!(!REHYDRATABLE_VIRTUAL.is_empty());
        for entry in REHYDRATABLE_VIRTUAL.iter() {
            assert!(entry.starts_with(VIRTUAL_SCHEME), "{entry}");
            assert!(!entry.ends_with('/'), "{entry}");
        }
    }

    #[test]
    fn only_a_tab_is_checked() {
        let reg = WindowRegistry::new();
        let locked = reg.locked();
        let other = ItemKey {
            kind: "tile".to_owned(),
            ..tab("virtual://settings")
        };
        assert_eq!(kind_check(&locked, &other, &ask()), None);
    }
}

#[cfg(test)]
mod commit {
    use super::bench::*;
    use super::*;

    #[test]
    fn a_move_to_a_new_window_commits_on_the_source_s_ack() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        let (move_id, target) = started(move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true));
        window_ready(&rec, &reg, &target).unwrap();
        let out = hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None));
        assert_eq!(out, AckOutcome::Committed);
        assert_eq!(reg.owner(&key), target);
        let s = slice(&reg, &target);
        assert_eq!(s.items, vec![key]);
        assert!(!s.pending);
        assert_eq!(s.incoming, None);
    }

    #[test]
    fn a_move_to_main_returns_the_item_after_the_owner_map() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[key.clone()]);
        let (move_id, _) = started(move_item(&rec, &reg, "sat-1", &key, MAIN_LABEL, true));
        rec.clear();
        hand_off_ack(&rec, &reg, "sat-1", &ack(&move_id, true, None));
        assert_eq!(reg.owner(&key), MAIN_LABEL);
        let fx = rec.fx.borrow();
        let map = fx
            .iter()
            .position(|f| matches!(f, Fx::Slice(s) if s.label == MAIN_LABEL))
            .expect("main's map is sent");
        let returned = fx
            .iter()
            .position(|f| matches!(f, Fx::Event { event, .. } if event == ITEMS_RETURNED_EVENT))
            .expect("main hears the return");
        assert!(map < returned, "{fx:?}");
        assert_eq!(
            rec.events(ITEMS_RETURNED_EVENT),
            vec![(
                MAIN_LABEL.to_owned(),
                serde_json::json!({"items": [key], "reason": "move", "seqs": [null]})
            )]
        );
    }

    #[test]
    fn a_move_between_satellites_leaves_the_source_open_and_empty() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[key.clone()]);
        satellite(&rec, "sat-2", &[]);
        let (move_id, _) = started(move_item(&rec, &reg, "sat-1", &key, "sat-2", true));
        hand_off_ack(&rec, &reg, "sat-1", &ack(&move_id, true, None));
        assert_eq!(reg.owner(&key), "sat-2");
        let source = slice(&reg, "sat-1");
        assert!(source.items.is_empty());
        assert!(
            rec.window_exists("sat-1"),
            "closing it is the person's choice"
        );
        assert!(rec.events(ITEMS_RETURNED_EVENT).is_empty());
    }

    #[test]
    fn an_ack_with_a_wrong_move_id_or_from_another_window_is_ignored() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[]);
        satellite(&rec, "sat-2", &[]);
        let (move_id, _) = started(move_item(&rec, &reg, MAIN_LABEL, &key, "sat-1", true));
        let wrong = hand_off_ack(&rec, &reg, MAIN_LABEL, &ack("mv-99", true, None));
        let other = hand_off_ack(&rec, &reg, "sat-2", &ack(&move_id, true, None));
        assert_eq!((wrong, other), (AckOutcome::Ignored, AckOutcome::Ignored));
        assert_eq!(reg.owner(&key), MAIN_LABEL);
        assert_eq!(
            hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None)),
            AckOutcome::Committed
        );
        assert_eq!(
            hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None)),
            AckOutcome::Ignored
        );
    }

    #[test]
    fn an_ack_before_the_hand_off_is_ignored() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        let (move_id, _) = started(move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true));
        let out = hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None));
        assert_eq!(out, AckOutcome::Ignored);
        assert_eq!(reg.owner(&key), MAIN_LABEL);
    }

    #[test]
    fn the_target_is_focused_after_the_commit_outside_the_lock() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[]);
        let (move_id, _) = started(move_item(&rec, &reg, MAIN_LABEL, &key, "sat-1", true));
        rec.clear();
        hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None));
        let fx = rec.fx.borrow();
        assert_eq!(
            fx.last(),
            Some(&Fx::Focused {
                label: "sat-1".to_owned(),
                under_lock: false
            })
        );
    }

    #[test]
    fn a_ready_but_uncommitted_window_is_refused_as_a_target() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (_, target) = started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("a.md"),
            NEW_WINDOW,
            true,
        ));
        window_ready(&rec, &reg, &target).unwrap();
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("b.md"), &target, true);
        assert_eq!(reason_of(out), reason::PENDING_TARGET);
    }

    #[test]
    fn a_move_builds_and_commits_on_the_mock_runtime() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        tauri::WebviewWindowBuilder::new(&app, MAIN_LABEL, tauri::WebviewUrl::default())
            .build()
            .unwrap();
        app.manage(WindowRegistry::new());
        let handle = app.handle();
        let reg = app.state::<WindowRegistry>();
        let key = tab("a.md");
        let (move_id, target) =
            started(move_item(handle, &reg, MAIN_LABEL, &key, NEW_WINDOW, true));
        assert!(
            handle.get_webview_window(&target).is_some(),
            "the target window is built"
        );
        window_ready(handle, &reg, &target).unwrap();
        let out = hand_off_ack(handle, &reg, MAIN_LABEL, &ack(&move_id, true, None));
        assert_eq!(out, AckOutcome::Committed);
        assert_eq!(reg.owner(&key), target);
    }
}

#[cfg(test)]
mod abort {
    use super::bench::*;
    use super::*;

    fn aborted(rec: &Rec<'_>) -> Vec<(String, serde_json::Value)> {
        rec.events(MOVE_ABORTED_EVENT)
    }

    #[test]
    fn a_dirty_ack_aborts_and_the_source_keeps_the_item() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        let (move_id, target) = started(move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true));
        window_ready(&rec, &reg, &target).unwrap();
        let out = hand_off_ack(
            &rec,
            &reg,
            MAIN_LABEL,
            &ack(&move_id, false, Some(reason::DIRTY)),
        );
        assert_eq!(out, AckOutcome::Aborted);
        assert_eq!(reg.owner(&key), MAIN_LABEL);
        assert_eq!(
            aborted(&rec),
            vec![(
                MAIN_LABEL.to_owned(),
                serde_json::json!({"key": key, "moveId": move_id, "reason": "dirty"})
            )]
        );
        assert!(
            reg.get_slice(MAIN_LABEL, &target).is_err(),
            "the half-made entry is gone"
        );
        assert!(!rec.window_exists(&target), "and its window");
    }

    #[test]
    fn no_ack_aborts_and_the_source_is_told_to_reopen() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[]);
        let (move_id, _) = started(move_item(&rec, &reg, MAIN_LABEL, &key, "sat-1", true));
        on_timer(&rec, &reg, &MoveTimer::HandOff(move_id.clone()));
        assert_eq!(reg.owner(&key), MAIN_LABEL);
        assert_eq!(aborted(&rec)[0].1["reason"], "no_ack");
        assert!(
            rec.window_exists("sat-1"),
            "an existing target is never destroyed"
        );
        let late = hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None));
        assert_eq!(late, AckOutcome::Ignored);
        assert_eq!(reg.owner(&key), MAIN_LABEL);
    }

    #[test]
    fn the_pending_timeout_first_wins_and_a_late_ready_is_ignored() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        let (move_id, target) = started(move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true));
        on_timer(&rec, &reg, &MoveTimer::Pending(move_id));
        assert_eq!(aborted(&rec)[0].1["reason"], "timeout");
        rec.clear();
        assert!(
            window_ready(&rec, &reg, &target).is_err(),
            "the entry is gone"
        );
        assert!(rec.events(HAND_OFF_EVENT).is_empty());
    }

    #[test]
    fn a_ready_first_wins_and_the_late_pending_timeout_is_ignored() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        let (move_id, target) = started(move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true));
        window_ready(&rec, &reg, &target).unwrap();
        on_timer(&rec, &reg, &MoveTimer::Pending(move_id.clone()));
        assert!(aborted(&rec).is_empty());
        assert_eq!(
            hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None)),
            AckOutcome::Committed
        );
    }

    #[test]
    fn a_source_that_is_gone_at_ready_aborts() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[key.clone()]);
        let (_, target) = started(move_item(&rec, &reg, "sat-1", &key, NEW_WINDOW, true));
        rec.windows.borrow_mut().remove("sat-1");
        window_ready(&rec, &reg, &target).unwrap();
        assert_eq!(aborted(&rec)[0].1["reason"], "gone");
        assert!(rec.events(HAND_OFF_EVENT).is_empty());
        assert!(!rec.window_exists(&target));
    }

    #[test]
    fn a_source_that_goes_during_the_hand_off_aborts() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[key.clone()]);
        let (move_id, target) = started(move_item(&rec, &reg, "sat-1", &key, NEW_WINDOW, true));
        window_ready(&rec, &reg, &target).unwrap();
        window_gone(&rec, &reg, "sat-1");
        assert_eq!(aborted(&rec)[0].1["reason"], "gone");
        assert!(!rec.window_exists(&target));
        let late = hand_off_ack(&rec, &reg, "sat-1", &ack(&move_id, true, None));
        assert_eq!(late, AckOutcome::Ignored);
    }

    #[test]
    fn the_half_made_window_is_destroyed_after_the_lock_is_released() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (move_id, target) = started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("a.md"),
            NEW_WINDOW,
            true,
        ));
        window_ready(&rec, &reg, &target).unwrap();
        hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, false, None));
        let destroyed: Vec<_> = rec
            .fx
            .borrow()
            .iter()
            .filter(|f| matches!(f, Fx::Destroyed { .. }))
            .cloned()
            .collect();
        assert_eq!(
            destroyed,
            vec![Fx::Destroyed {
                label: target,
                under_lock: false
            }]
        );
    }

    #[test]
    fn a_target_whose_window_is_gone_is_refused_though_its_entry_remains() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[]);
        rec.windows.borrow_mut().remove("sat-1");
        rec.clear();
        let out = move_item(&rec, &reg, MAIN_LABEL, &tab("a.md"), "sat-1", true);
        assert_eq!(reason_of(out), reason::UNKNOWN_TARGET);
        assert!(rec.fx.borrow().is_empty());
        assert_eq!(reg.owner(&tab("a.md")), MAIN_LABEL);
    }

    #[test]
    fn an_ack_for_a_target_that_closed_aborts_as_gone_and_the_source_keeps_the_item() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[]);
        let (move_id, _) = started(move_item(&rec, &reg, MAIN_LABEL, &key, "sat-1", true));
        rec.windows.borrow_mut().remove("sat-1");
        let out = hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None));
        assert_eq!(out, AckOutcome::Aborted);
        assert_eq!(reg.owner(&key), MAIN_LABEL);
        assert_eq!(aborted(&rec)[0].1["reason"], "gone");
        assert!(slice(&reg, "sat-1").items.is_empty());
        assert!(!rec
            .fx
            .borrow()
            .iter()
            .any(|f| matches!(f, Fx::Focused { .. })));
    }

    #[test]
    fn a_failed_transfer_aborts_the_move_instead_of_reporting_a_commit() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let key = tab("a.md");
        satellite(&rec, "sat-1", &[]);
        let (move_id, _) = started(move_item(&rec, &reg, MAIN_LABEL, &key, "sat-1", true));
        // The window is alive but its entry is gone, so the transfer has no target.
        {
            let mut locked = reg.locked();
            Locked::remove_empty_satellite(&mut locked, "sat-1").unwrap();
        }
        let out = hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None));
        assert_eq!(out, AckOutcome::Aborted);
        assert_eq!(reg.owner(&key), MAIN_LABEL);
        assert_eq!(aborted(&rec)[0].1["reason"], "gone");
        assert_eq!(
            hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&move_id, true, None)),
            AckOutcome::Ignored,
            "the move is closed"
        );
    }

    #[test]
    fn a_window_that_fails_to_build_aborts_the_move() {
        let reg = WindowRegistry::new();
        let mut rec = Rec::new(&reg);
        rec.fail_create = true;
        let key = tab("a.md");
        let out = move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true);
        assert_eq!(reason_of(out), reason::WINDOW_FAILED);
        assert!(slice(&reg, MAIN_LABEL).owners.is_empty());
        assert!(rec.timers().is_empty());
        assert!(
            aborted(&rec).is_empty(),
            "the caller gets the refusal alone; no move-aborted for a move it never heard of"
        );
        let again = move_item(&rec, &reg, MAIN_LABEL, &key, NEW_WINDOW, true);
        assert_eq!(
            reason_of(again),
            reason::WINDOW_FAILED,
            "the key is not left locked"
        );
    }

    #[test]
    fn abort_all_moves_ends_every_move_in_flight() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[]);
        let (_, new) = started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("a.md"),
            NEW_WINDOW,
            true,
        ));
        started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("b.md"),
            "sat-1",
            true,
        ));
        abort_all_moves(&rec, &reg, "quit");
        let reasons: Vec<_> = aborted(&rec)
            .into_iter()
            .map(|(_, p)| p["reason"].clone())
            .collect();
        assert_eq!(reasons, vec!["quit", "quit"]);
        assert!(!rec.window_exists(&new));
        assert!(rec.window_exists("sat-1"));
        assert!(reg.get_slice(MAIN_LABEL, &new).is_err());
        started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("a.md"),
            "sat-1",
            true,
        ));
    }

    #[test]
    fn abort_all_moves_locked_leaves_the_destroys_to_the_caller() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (_, new) = started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("a.md"),
            NEW_WINDOW,
            true,
        ));
        let destroy = {
            let mut locked = reg.locked();
            abort_all_moves_locked(&mut locked, &rec, "profile_switch")
        };
        assert_eq!(destroy, vec![new.clone()]);
        assert!(
            rec.window_exists(&new),
            "nothing is destroyed under the lock"
        );
    }
}

#[cfg(test)]
mod tile {
    use super::bench::*;
    use super::*;

    fn tile(id: &str) -> ItemKey {
        ItemKey {
            kind: TILE_ITEM_KIND.to_owned(),
            team: "org:team".to_owned(),
            id: id.to_owned(),
        }
    }

    const AGENT: &str = "agent:org:team/ada";
    const DOC: &str = "doc:org:team/a.md";

    /// The doc tile `DOC` shows the tab `a.md`.
    fn facts() -> BodyFacts {
        BodyFacts {
            teams: Default::default(),
            tabs: [(DOC.to_owned(), tab("a.md"))].into(),
            terminal: None,
        }
    }

    fn bring(rec: &Rec<'_>, key: &ItemKey, to: &str, origin: Origin) -> MoveStart {
        start_move(rec, rec.reg, to, key, &facts(), to, origin, true)
    }

    fn hand_offs(rec: &Rec<'_>) -> Vec<(String, serde_json::Value)> {
        rec.events(HAND_OFF_EVENT)
    }

    #[test]
    fn a_push_from_a_window_that_does_not_own_the_tile_is_stale() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        let out = start_move(
            &rec,
            &reg,
            MAIN_LABEL,
            &tile(AGENT),
            &facts(),
            "sat-1",
            Origin::Push,
            true,
        );
        assert_eq!(reason_of(out), reason::STALE);
        assert!(hand_offs(&rec).is_empty());
    }

    #[test]
    fn a_bring_moves_the_holder_from_the_body_s_owner() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        satellite(&rec, "sat-2", &[]);
        rec.clear();
        let (_, target) = started(bring(&rec, &tile(DOC), "sat-2", Origin::Bring));
        assert_eq!(target, "sat-2");
        let sent = hand_offs(&rec);
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].0, "sat-1");
        assert_eq!(sent[0].1["key"]["kind"], "tab");
        assert_eq!(sent[0].1["key"]["id"], "a.md");
        assert_eq!(sent[0].1["origin"], "bring");
    }

    #[test]
    fn an_owner_that_changed_since_the_caller_looked_is_the_source() {
        for origin in [Origin::Bring, Origin::Claim] {
            let reg = WindowRegistry::new();
            let rec = Rec::new(&reg);
            satellite(&rec, "sat-1", &[tile(AGENT)]);
            satellite(&rec, "sat-2", &[]);
            // The caller saw sat-1; the tile went to sat-2 before the bring.
            reg.reassign_item(&rec, &tile(AGENT), "sat-2").unwrap();
            rec.clear();
            started(bring(&rec, &tile(AGENT), MAIN_LABEL, origin));
            let sent = hand_offs(&rec);
            assert_eq!(sent.len(), 1, "{origin:?}");
            assert_eq!(sent[0].0, "sat-2", "{origin:?}");
            assert_eq!(sent[0].1["key"]["kind"], "tile", "{origin:?}");
        }
    }

    #[test]
    fn a_bring_or_claim_of_a_body_already_in_the_target_is_already_here() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        for origin in [Origin::Bring, Origin::Claim] {
            assert_eq!(
                bring(&rec, &tile(AGENT), "sat-1", origin),
                MoveStart::AlreadyHere
            );
            // A bare id with no mirror row has no holder: its body is main's.
            assert_eq!(
                bring(&rec, &tile("tab-9"), MAIN_LABEL, origin),
                MoveStart::AlreadyHere
            );
        }
        assert!(hand_offs(&rec).is_empty());
    }

    #[test]
    fn a_claim_of_a_body_held_through_its_tab_key_is_held_and_moves_nothing() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        satellite(&rec, "sat-2", &[]);
        let before = slice(&reg, "sat-1");
        rec.clear();
        let out = bring(&rec, &tile(DOC), "sat-2", Origin::Claim);
        assert_eq!(reason_of(out), reason::HELD);
        assert!(hand_offs(&rec).is_empty());
        assert_eq!(slice(&reg, "sat-1"), before);
    }

    #[test]
    fn a_locked_holder_is_moving_before_any_window_is_asked() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        satellite(&rec, "sat-2", &[]);
        started(move_item(
            &rec,
            &reg,
            "sat-1",
            &tab("a.md"),
            MAIN_LABEL,
            true,
        ));
        rec.clear();
        let out = bring(&rec, &tile(DOC), "sat-2", Origin::Bring);
        assert_eq!(reason_of(out), reason::MOVING);
        assert!(hand_offs(&rec).is_empty());
    }

    #[test]
    fn a_push_s_hand_off_says_push() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[]);
        started(move_item(
            &rec,
            &reg,
            MAIN_LABEL,
            &tab("a.md"),
            "sat-1",
            true,
        ));
        assert_eq!(hand_offs(&rec)[0].1["origin"], "push");
    }

    fn terminal(machine: Option<&str>, can_move_terminals: bool) -> BodyFacts {
        BodyFacts {
            terminal: Some(terminal_refusal::TerminalFacts {
                machine: machine.map(str::to_owned),
                can_move_terminals,
            }),
            ..facts()
        }
    }

    fn push(rec: &Rec<'_>, key: &ItemKey, facts: &BodyFacts, from: &str, to: &str) -> MoveStart {
        start_move(rec, rec.reg, from, key, facts, to, Origin::Push, true)
    }

    #[test]
    fn a_terminal_on_another_machine_is_refused_with_its_text_and_nothing_changes() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile("shell-1")]);
        let before = slice(&reg, "sat-1");
        rec.clear();
        // The tab's Machine is read from its mirror row, so a tab with no live session on
        // that Machine reads the same and is refused the same.
        let out = push(
            &rec,
            &tile("shell-1"),
            &terminal(Some("Studio"), false),
            "sat-1",
            MAIN_LABEL,
        );
        assert_eq!(
            out,
            MoveStart::Refused {
                reason: terminal_refusal::reason::OTHER_MACHINE.to_owned(),
                text: Some(terminal_refusal::other_machine_text("Studio")),
            }
        );
        assert!(hand_offs(&rec).is_empty());
        assert_eq!(slice(&reg, "sat-1"), before);
    }

    #[test]
    fn a_terminal_on_an_old_server_is_refused_with_the_update_text() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile("shell-1")]);
        let out = push(
            &rec,
            &tile("shell-1"),
            &terminal(None, false),
            "sat-1",
            MAIN_LABEL,
        );
        assert_eq!(
            out,
            MoveStart::Refused {
                reason: terminal_refusal::reason::OLD_SERVER.to_owned(),
                text: Some(terminal_refusal::OLD_SERVER_TEXT.to_owned()),
            }
        );
    }

    #[test]
    fn a_clean_local_terminal_moves() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile("shell-1")]);
        started(push(
            &rec,
            &tile("shell-1"),
            &terminal(None, true),
            "sat-1",
            MAIN_LABEL,
        ));
    }

    #[test]
    fn a_terminal_tile_is_refused_into_a_satellite_until_the_refusal_is_lifted() {
        for (key, facts) in [
            (tile("shell-1"), terminal(None, true)),
            // A shell tile with no mirror row is a terminal tile by its id.
            (tile("shell-1"), facts()),
            (tile(AGENT), facts()),
        ] {
            let reg = WindowRegistry::new();
            let rec = Rec::new(&reg);
            satellite(&rec, "sat-1", &[]);
            let out = push(&rec, &key, &facts, MAIN_LABEL, "sat-1");
            assert_eq!(
                out,
                MoveStart::Refused {
                    reason: terminal_refusal::reason::SATELLITE.to_owned(),
                    text: Some(terminal_refusal::SATELLITE_TEXT.to_owned()),
                },
                "{key:?}"
            );
            let out = push(&rec, &key, &facts, MAIN_LABEL, NEW_WINDOW);
            assert_eq!(reason_of(out), terminal_refusal::reason::SATELLITE);
            terminal_refusal::without_satellite_refusal(|| {
                started(push(&rec, &key, &facts, MAIN_LABEL, "sat-1"));
            });
        }
    }

    #[test]
    fn a_doc_tile_moves_into_a_satellite() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[]);
        started(push(&rec, &tile(DOC), &facts(), MAIN_LABEL, "sat-1"));
    }

    fn asked(rec: &Rec<'_>) -> Vec<(String, String, Vec<ItemKey>)> {
        rec.events(CAN_MOVE_CHECK_EVENT)
            .into_iter()
            .map(|(label, payload)| {
                let id = payload["checkId"].as_str().unwrap().to_owned();
                let keys = serde_json::from_value(payload["keys"].clone()).unwrap();
                (label, id, keys)
            })
            .collect()
    }

    /// Answers every check `rec` sent with `answer(label, key)`, except `silent`'s.
    async fn answer_all(
        rec: &Rec<'_>,
        checks: &CanMoveChecks,
        silent: &str,
        answer: impl Fn(&str, &ItemKey) -> CanMoveResult,
    ) {
        tokio::task::yield_now().await;
        for (label, id, keys) in asked(rec) {
            if label != silent {
                let results = keys.iter().map(|key| answer(&label, key)).collect();
                assert!(checks.ack(&label, &id, results));
            }
        }
    }

    fn clean(_: &str, key: &ItemKey) -> CanMoveResult {
        CanMoveResult::ok(key)
    }

    #[tokio::test(start_paused = true)]
    async fn the_check_asks_each_owner_once_and_returns_a_dirty_owner_s_answer() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let checks = CanMoveChecks::default();
        satellite(&rec, "sat-1", &[tab("a.md")]);
        satellite(&rec, "sat-2", &[tile(AGENT)]);
        rec.clear();
        let items = vec![
            (tile(DOC), facts()),
            (tile(AGENT), facts()),
            (tab("b.md"), facts()),
            (tab("c.md"), facts()),
        ];
        let dirty_a = |_: &str, key: &ItemKey| {
            if key.id == "a.md" {
                CanMoveResult::refused(key, reason::DIRTY, None)
            } else {
                CanMoveResult::ok(key)
            }
        };
        let (out, ()) = tokio::join!(
            can_move_bodies(&rec, &reg, &checks, &items, MAIN_LABEL),
            answer_all(&rec, &checks, "", dirty_a)
        );
        let mut owners: Vec<_> = asked(&rec).into_iter().map(|(l, _, k)| (l, k)).collect();
        owners.sort();
        assert_eq!(
            owners,
            vec![
                (MAIN_LABEL.to_owned(), vec![tab("b.md"), tab("c.md")]),
                ("sat-1".to_owned(), vec![tab("a.md")]),
                ("sat-2".to_owned(), vec![tile(AGENT)]),
            ]
        );
        assert_eq!(
            out,
            vec![
                CanMoveResult::refused(&tile(DOC), reason::DIRTY, None),
                CanMoveResult::ok(&tile(AGENT)),
                CanMoveResult::ok(&tab("b.md")),
                CanMoveResult::ok(&tab("c.md")),
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn an_owner_that_never_answers_is_no_ack_under_one_deadline_and_its_late_ack_is_dropped()
    {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let checks = CanMoveChecks::default();
        satellite(&rec, "sat-1", &[tab("a.md")]);
        satellite(&rec, "sat-2", &[tab("b.md")]);
        rec.clear();
        let items = vec![(tab("a.md"), facts()), (tab("b.md"), facts())];
        let start = tokio::time::Instant::now();
        let (out, ()) = tokio::join!(
            can_move_bodies(&rec, &reg, &checks, &items, MAIN_LABEL),
            answer_all(&rec, &checks, "sat-2", clean)
        );
        assert_eq!(
            start.elapsed(),
            std::time::Duration::from_millis(HAND_OFF_MS)
        );
        assert_eq!(
            out,
            vec![
                CanMoveResult::ok(&tab("a.md")),
                CanMoveResult::refused(&tab("b.md"), reason::NO_ACK, None),
            ]
        );
        let (_, late, _) = asked(&rec)
            .into_iter()
            .find(|(l, _, _)| l == "sat-2")
            .unwrap();
        assert!(!checks.ack("sat-2", &late, vec![CanMoveResult::ok(&tab("b.md"))]));
    }

    #[tokio::test(start_paused = true)]
    async fn an_answer_from_a_window_not_asked_is_ignored() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let checks = CanMoveChecks::default();
        satellite(&rec, "sat-1", &[tab("a.md")]);
        satellite(&rec, "sat-2", &[]);
        rec.clear();
        let items = vec![(tab("a.md"), facts())];
        let imposter = async {
            tokio::task::yield_now().await;
            let (_, id, keys) = asked(&rec).remove(0);
            let results = vec![CanMoveResult::ok(&keys[0])];
            assert!(!checks.ack("sat-2", &id, results));
        };
        let (out, ()) = tokio::join!(
            can_move_bodies(&rec, &reg, &checks, &items, MAIN_LABEL),
            imposter
        );
        assert_eq!(
            out,
            vec![CanMoveResult::refused(&tab("a.md"), reason::NO_ACK, None)]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_moving_holder_and_a_kind_refusal_are_answered_before_any_window_is_asked() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let checks = CanMoveChecks::default();
        satellite(&rec, "sat-1", &[tab("a.md")]);
        started(move_item(
            &rec,
            &reg,
            "sat-1",
            &tab("a.md"),
            MAIN_LABEL,
            true,
        ));
        rec.clear();
        let items = vec![
            (tile(DOC), facts()),
            (tile("shell-1"), terminal(Some("Studio"), false)),
        ];
        let out = can_move_bodies(&rec, &reg, &checks, &items, MAIN_LABEL).await;
        assert_eq!(
            out,
            vec![
                CanMoveResult::refused(&tile(DOC), reason::MOVING, None),
                CanMoveResult::refused(
                    &tile("shell-1"),
                    terminal_refusal::reason::OTHER_MACHINE,
                    Some(terminal_refusal::other_machine_text("Studio")),
                ),
            ]
        );
        assert!(asked(&rec).is_empty());
    }
}

#[cfg(test)]
mod bring {
    use super::bench::*;
    use super::*;

    fn tile(id: &str) -> ItemKey {
        ItemKey {
            kind: TILE_ITEM_KIND.to_owned(),
            team: "org:team".to_owned(),
            id: id.to_owned(),
        }
    }

    const AGENT: &str = "agent:org:team/ada";
    const DOC: &str = "doc:org:team/a.md";
    const BOARD: &str = "dashboard:team:org:team/board";

    /// The doc tile `DOC` shows the tab `a.md`.
    fn facts() -> BodyFacts {
        BodyFacts {
            teams: Default::default(),
            tabs: [(DOC.to_owned(), tab("a.md"))].into(),
            terminal: None,
        }
    }

    /// The move id of the last hand-off sent.
    fn handed_off(rec: &Rec<'_>) -> String {
        let sent = rec.events(HAND_OFF_EVENT);
        let (_, payload) = sent.last().expect("a hand-off");
        payload["moveId"].as_str().unwrap().to_owned()
    }

    /// Lets the bring start, checks the registry's lock is free while it waits, then runs `then`.
    async fn while_waiting(reg: &WindowRegistry, then: impl FnOnce()) {
        tokio::task::yield_now().await;
        assert!(
            !reg.is_locked(),
            "the bring waits with the registry's lock free"
        );
        then();
    }

    #[tokio::test]
    async fn a_dirty_ack_refuses_the_bring_and_the_source_hears_no_abort() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (agent, f) = (tile(AGENT), facts());
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        rec.clear();
        let (end, ()) = tokio::join!(
            bring_item(&rec, &reg, MAIN_LABEL, &agent, &f, true),
            while_waiting(&reg, || {
                let id = handed_off(&rec);
                hand_off_ack(&rec, &reg, "sat-1", &ack(&id, false, Some(reason::DIRTY)));
            })
        );
        assert_eq!(
            end,
            BringEnd::Refused {
                reason: reason::DIRTY.to_owned(),
                text: None
            }
        );
        assert!(rec.events(MOVE_ABORTED_EVENT).is_empty());
        assert_eq!(Locked::item_owner(&reg.locked(), &agent), "sat-1");
    }

    #[tokio::test]
    async fn a_silent_source_refuses_the_bring_no_ack() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (agent, f) = (tile(AGENT), facts());
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        rec.clear();
        let (end, ()) = tokio::join!(
            bring_item(&rec, &reg, MAIN_LABEL, &agent, &f, true),
            while_waiting(&reg, || {
                let id = handed_off(&rec);
                on_timer(&rec, &reg, &MoveTimer::HandOff(id));
            })
        );
        assert_eq!(
            end,
            BringEnd::Refused {
                reason: reason::NO_ACK.to_owned(),
                text: None
            }
        );
        assert!(rec.events(MOVE_ABORTED_EVENT).is_empty());
    }

    #[tokio::test]
    async fn a_bring_from_a_satellite_moves_the_body_its_owner_shows() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let f = facts();
        // A frame tile: a terminal tile is refused into a satellite.
        let board = tile(BOARD);
        satellite(&rec, "sat-1", std::slice::from_ref(&board));
        satellite(&rec, "sat-2", &[]);
        rec.clear();
        let (end, ()) = tokio::join!(
            bring_item(&rec, &reg, "sat-2", &board, &f, true),
            while_waiting(&reg, || {
                let id = handed_off(&rec);
                hand_off_ack(&rec, &reg, "sat-1", &ack(&id, true, None));
            })
        );
        assert_eq!(end, BringEnd::Committed);
        assert_eq!(Locked::item_owner(&reg.locked(), &board), "sat-2");
    }

    #[tokio::test]
    async fn a_bring_during_a_move_in_flight_is_refused_moving() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (agent, f) = (tile(AGENT), facts());
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        satellite(&rec, "sat-2", &[]);
        started(start_move(
            &rec,
            &reg,
            "sat-1",
            &tile(AGENT),
            &facts(),
            MAIN_LABEL,
            Origin::Push,
            true,
        ));
        let end = bring_item(&rec, &reg, "sat-2", &agent, &f, true).await;
        assert_eq!(
            end,
            BringEnd::Refused {
                reason: reason::MOVING.to_owned(),
                text: None
            }
        );
    }

    #[tokio::test]
    async fn a_bring_already_here_answers_at_once() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let f = facts();
        let end = bring_item(&rec, &reg, MAIN_LABEL, &tile("tab-9"), &f, true).await;
        assert_eq!(end, BringEnd::AlreadyHere);
    }

    #[tokio::test]
    async fn a_bring_of_a_tab_held_tile_moves_the_key_and_names_the_tile_on_its_return() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let (doc, f) = (tile(DOC), facts());
        satellite(&rec, "sat-1", &[tab("a.md")]);
        rec.clear();
        let (end, ()) = tokio::join!(
            bring_item(&rec, &reg, MAIN_LABEL, &doc, &f, true),
            while_waiting(&reg, || {
                let id = handed_off(&rec);
                hand_off_ack(&rec, &reg, "sat-1", &ack(&id, true, None));
            })
        );
        assert_eq!(end, BringEnd::Committed);
        let returned = rec.events(ITEMS_RETURNED_EVENT);
        assert_eq!(returned.len(), 1);
        assert_eq!(returned[0].1["items"][0]["id"], "a.md");
        assert_eq!(returned[0].1["viaTile"], DOC);
        // The satellite stays open, holding nothing.
        assert!(rec.windows.borrow().contains("sat-1"));
        assert!(slice(&reg, "sat-1").items.is_empty());
    }

    #[test]
    fn a_push_returned_to_main_names_no_tile() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        rec.clear();
        let (id, _) = started(start_move(
            &rec,
            &reg,
            "sat-1",
            &tab("a.md"),
            &facts(),
            MAIN_LABEL,
            Origin::Push,
            true,
        ));
        hand_off_ack(&rec, &reg, "sat-1", &ack(&id, true, None));
        let returned = rec.events(ITEMS_RETURNED_EVENT);
        assert!(returned[0].1.get("viaTile").is_none());
    }

    #[test]
    fn the_body_owner_is_main_for_a_tile_no_satellite_holds() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        assert_eq!(body_owner_label(&reg, &tile("tab-9"), &facts()), MAIN_LABEL);
        assert_eq!(body_owner_label(&reg, &tile(DOC), &facts()), "sat-1");
    }

    /// The facts the commands build for the doc tile `DOC` when its window shows it through the
    /// tab `a.md`, read through `body_facts`'s own path.
    fn read_facts(tab_sent: bool) -> BodyFacts {
        facts_of(Vec::new(), &tile(DOC), tab_sent.then(|| tab("a.md")), None)
    }

    #[tokio::test]
    async fn the_commands_facts_find_a_doc_tile_a_satellite_holds_by_its_tab() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        let (doc, f) = (tile(DOC), read_facts(true));
        assert_eq!(body_owner_label(&reg, &doc, &f), "sat-1", "Go to window");
        assert_eq!(
            body_owner_label(&reg, &doc, &read_facts(false)),
            MAIN_LABEL,
            "without the tab, the holder is not found"
        );
        rec.clear();
        let (end, ()) = tokio::join!(
            bring_item(&rec, &reg, MAIN_LABEL, &doc, &f, true),
            while_waiting(&reg, || {
                let id = handed_off(&rec);
                hand_off_ack(&rec, &reg, "sat-1", &ack(&id, true, None));
            })
        );
        assert_eq!(end, BringEnd::Committed, "Bring here");
        assert_eq!(reg.owner(&tab("a.md")), MAIN_LABEL);
    }

    #[tokio::test(start_paused = true)]
    async fn the_up_front_check_of_a_tab_held_doc_tile_asks_the_satellite() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let checks = CanMoveChecks::default();
        satellite(&rec, "sat-2", &[]);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        rec.clear();
        let items = vec![(tile(DOC), read_facts(true))];
        can_move_bodies(&rec, &reg, &checks, &items, "sat-2").await;
        let asked: Vec<_> = rec
            .events(CAN_MOVE_CHECK_EVENT)
            .into_iter()
            .map(|(label, payload)| (label, payload["keys"][0]["id"].clone()))
            .collect();
        assert_eq!(asked, vec![("sat-1".to_owned(), serde_json::json!("a.md"))]);
    }

    #[tokio::test(start_paused = true)]
    async fn the_up_front_check_waits_with_the_registry_s_lock_free() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let checks = CanMoveChecks::default();
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        let items = vec![(tile(AGENT), facts())];
        let (out, ()) = tokio::join!(
            can_move_bodies(&rec, &reg, &checks, &items, MAIN_LABEL),
            while_waiting(&reg, || {})
        );
        assert_eq!(out[0].reason.as_deref(), Some(reason::NO_ACK));
    }
}

/// A workspace or group file's `layout` key: no move carries it, and an open in a new window
/// runs through the book like any move into a new window.
#[cfg(test)]
mod layout {
    use super::bench::*;
    use super::*;
    use crate::windows::open::{self, OpenAsk};

    fn ask(caller: &str) -> OpenAsk<'_> {
        OpenAsk {
            caller,
            repo: "acme",
            id: "fg-morning",
            name: "Morning triage",
            tiles_on: true,
        }
    }

    fn key() -> ItemKey {
        open::layout_key("acme", "fg-morning")
    }

    #[test]
    fn a_move_of_a_layout_key_is_refused_not_movable() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[]);
        for to in [NEW_WINDOW, "sat-1"] {
            let why = reason_of(move_item(&rec, &reg, MAIN_LABEL, &key(), to, true));
            assert_eq!(why, reason::NOT_MOVABLE, "{to}");
        }
        assert!(rec.events(HAND_OFF_EVENT).is_empty());
    }

    #[test]
    fn ready_hands_off_to_the_caller_and_ok_commits_with_no_owner() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let begun = open::begin(&rec, &reg, &ask(MAIN_LABEL)).unwrap();
        window_ready(&rec, &reg, &begun.label).unwrap();
        let offs = rec.events(HAND_OFF_EVENT);
        assert_eq!(offs.len(), 1);
        assert_eq!(offs[0].0, MAIN_LABEL);
        assert_eq!(offs[0].1["key"], serde_json::json!(key()));
        assert_eq!(offs[0].1["origin"], "push");
        let id = offs[0].1["moveId"].as_str().unwrap().to_owned();
        let out = hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&id, true, None));
        assert_eq!(out, AckOutcome::Committed);
        assert_eq!(reg.owner(&key()), MAIN_LABEL);
        assert!(slice(&reg, MAIN_LABEL).owners.is_empty());
        let s = slice(&reg, &begun.label);
        assert!(s.items.is_empty());
        assert!(!s.pending);
        assert_eq!(s.incoming, None);
        assert!(MoveBook::find_key(Locked::book_ref(&reg.locked()), &key()).is_none());
    }

    #[test]
    fn a_dirty_ack_aborts_and_drops_the_new_window() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let begun = open::begin(&rec, &reg, &ask(MAIN_LABEL)).unwrap();
        window_ready(&rec, &reg, &begun.label).unwrap();
        let id = rec.events(HAND_OFF_EVENT)[0].1["moveId"]
            .as_str()
            .unwrap()
            .to_owned();
        let out = hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&id, false, None));
        assert_eq!(out, AckOutcome::Aborted);
        assert!(reg.get_slice(MAIN_LABEL, &begun.label).is_err());
        let aborted = rec.events(MOVE_ABORTED_EVENT);
        assert_eq!(aborted.len(), 1);
        assert_eq!(aborted[0].1["reason"], reason::DIRTY);
    }

    #[test]
    fn the_pending_timer_ends_the_open_as_timeout() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let begun = open::begin(&rec, &reg, &ask(MAIN_LABEL)).unwrap();
        let timers = rec.timers();
        let [MoveTimer::Pending(id)] = timers.as_slice() else {
            panic!("{timers:?}");
        };
        on_timer(&rec, &reg, &MoveTimer::Pending(id.clone()));
        let aborted = rec.events(MOVE_ABORTED_EVENT);
        assert_eq!(aborted.len(), 1);
        assert_eq!(aborted[0].0, MAIN_LABEL);
        assert_eq!(aborted[0].1["reason"], reason::TIMEOUT);
        assert!(reg.get_slice(MAIN_LABEL, &begun.label).is_err());
    }
}

/// A tile's move never ends its terminal: the source's `terminal_detach_view` on a live session
/// leaves the child running, the session in the layout and its whole scrollback in the snapshot a
/// second viewer's attach reads. The host is a real one, with a real PTY child, behind a recorder
/// of the calls that end a session or drop it from the layout; the control row ends one through
/// the recorder, so the rows can fail.
#[cfg(test)]
#[cfg(unix)]
mod terminal_survives {
    use std::sync::{Arc, Mutex};

    use codesense_pty_core::domain::{
        ClientBootId, PtySessionId, TerminalDomain, ViewerId, ViewportId, WorkspaceKey,
    };
    use codesense_pty_core::emulator::TextMode;
    use codesense_pty_core::layout::{
        CloseMode, EntryState, OpenTab, Placement, Tags, WorkspaceDescriptor,
    };
    use codesense_pty_core::runner::{LocalPtyRunner, PtyRunner, PtySpec};
    use codesense_pty_core::TerminalHost;
    use codesense_session_server::testing::{registration, wait_until, RecordingSink};
    use portable_pty::{CommandBuilder, PtySize};

    use crate::commands::pty_viewer::{detach_view, ViewerHost};

    /// The host, and every call made through it that ends a session or drops it.
    struct Recorder {
        host: TerminalHost,
        ended: Mutex<Vec<&'static str>>,
        _runtime: tokio::runtime::Runtime,
    }

    impl Recorder {
        fn new() -> Self {
            let runtime = tokio::runtime::Runtime::new().unwrap();
            let host = TerminalHost::new(
                codesense_pty_core::layout::ServerIdentity::ephemeral("survives"),
                Arc::new(RecordingSink::default()),
                runtime.handle().clone(),
            );
            // The emulator in-process, as the host's own tests run it.
            host.attach_echo_emulator();
            Self {
                host,
                ended: Mutex::new(Vec::new()),
                _runtime: runtime,
            }
        }

        fn ended(&self) -> Vec<&'static str> {
            self.ended.lock().unwrap().clone()
        }

        fn record(&self, call: &'static str) {
            self.ended.lock().unwrap().push(call);
        }

        fn close_tab(&self, viewer: &ViewerId, session: &PtySessionId) {
            self.record("terminal_close_tab");
            TerminalDomain::close_tab(&self.host, viewer, session, CloseMode::Kill).unwrap();
        }

        fn close_workspace(&self, workspace: &WorkspaceKey) {
            self.record("terminal_close_workspace");
            TerminalDomain::close_workspace(&self.host, workspace).unwrap();
        }

        fn kill_session(&self, session: &PtySessionId) {
            self.record("kill_session");
            TerminalDomain::kill(&self.host, session).unwrap();
        }

        /// Opens `session` running `cat` in `viewer`'s `workspace`.
        fn open(&self, viewer: &ViewerId, workspace: &str, session: &str) -> PtySessionId {
            let id = PtySessionId::new(session);
            let request = OpenTab {
                cwd: None,
                viewer: viewer.clone(),
                workspace: WorkspaceKey::new(workspace),
                session: id.clone(),
                descriptor: Some(WorkspaceDescriptor {
                    display_name: "ws".into(),
                    kind: "cli".into(),
                    ..WorkspaceDescriptor::default()
                }),
                name: None,
                role: None,
                tags: Tags::new(),
                placement: Placement::Tab,
                index: None,
                activate: true,
            };
            let spawn = || {
                let pty = self
                    ._runtime
                    .block_on(LocalPtyRunner.spawn(PtySpec {
                        command: CommandBuilder::new("cat"),
                        size: PtySize::default(),
                    }))
                    .map_err(String::from)?;
                self.host.register(pty, registration(session, None, false))
            };
            TerminalDomain::open_tab(&self.host, request, Box::new(spawn)).unwrap();
            id
        }

        /// Writes `chunk` to `session`'s `cat` and waits for its echo in the emulator.
        fn chunk(&self, session: &PtySessionId, chunk: &str) {
            TerminalDomain::write(
                &self.host,
                session,
                format!("{chunk}\n").as_bytes(),
                codesense_pty_core::domain::InputOrigin::Person,
            )
            .unwrap();
            assert!(
                wait_until(|| self.text(session).contains(chunk)),
                "{chunk} never reached the emulator"
            );
        }

        fn text(&self, session: &PtySessionId) -> String {
            TerminalDomain::read_terminal_text(&self.host, session, u32::MAX, TextMode::Normal)
                .unwrap()
                .text
        }

        /// What a viewer attaching now is built from.
        fn snapshot(&self, session: &PtySessionId) -> String {
            TerminalDomain::subscribe(&self.host, session, &ViewportId::new("vp-b"))
                .unwrap()
                .snapshot
                .vt
        }

        /// Whether the layout lists `session` live, as `viewer` sees it.
        fn listed_live(&self, viewer: &ViewerId, session: &PtySessionId) -> bool {
            TerminalDomain::layout_snapshot(&self.host, viewer, &ClientBootId::new("boot"))
                .unwrap()
                .workspaces
                .values()
                .flat_map(|ws| ws.tabs.iter())
                .any(|t| t.session == *session && t.state == EntryState::Live)
        }

        fn alive(&self, session: &PtySessionId) -> bool {
            TerminalDomain::has_session(&self.host, session).unwrap()
        }
    }

    impl ViewerHost for Recorder {
        fn forgets_viewers(&self) -> bool {
            true
        }

        fn forget_viewer(&self, viewer: &ViewerId) -> Result<(), String> {
            ViewerHost::forget_viewer(&self.host, viewer)
        }

        fn forget_viewers_but(&self, keep: &[ViewerId], prefix: &str) -> Result<(), String> {
            ViewerHost::forget_viewers_but(&self.host, keep, prefix)
        }

        fn forget_view(&self, viewer: &ViewerId, session: &PtySessionId) -> Result<(), String> {
            ViewerHost::forget_view(&self.host, viewer, session)
        }
    }

    #[test]
    fn a_detached_view_leaves_the_session_running_listed_and_whole() {
        let host = Recorder::new();
        let (a, b) = (ViewerId::new("satellite-a"), ViewerId::new("main-b"));
        let session = host.open(&a, "ws", "tab-7");
        for chunk in ["one", "two", "three"] {
            host.chunk(&session, chunk);
        }

        detach_view(&host, &a, &session).unwrap();
        for chunk in ["four", "five"] {
            host.chunk(&session, chunk);
        }

        assert!(host.alive(&session), "the child still runs");
        assert!(host.listed_live(&b, &session), "the layout still lists it");
        let replay = host.snapshot(&session);
        for chunk in ["one", "two", "three", "four", "five"] {
            assert!(replay.contains(chunk), "{chunk} is missing from the replay");
        }
        assert_eq!(host.ended(), Vec::<&str>::new());
    }

    /// Ends a session through each recorded call in turn.
    #[test]
    fn control_each_ending_call_is_recorded_and_ends_its_session() {
        type End = fn(&Recorder, &ViewerId, &PtySessionId);
        let ends: [(&str, End); 3] = [
            ("terminal_close_tab", |h, v, s| h.close_tab(v, s)),
            ("terminal_close_workspace", |h, _, _| {
                h.close_workspace(&WorkspaceKey::new("ws-2"))
            }),
            ("kill_session", |h, _, s| h.kill_session(s)),
        ];
        for (call, end) in ends {
            let host = Recorder::new();
            let a = ViewerId::new("satellite-a");
            let kept = host.open(&a, "ws", "tab-7");
            let ended = host.open(&a, "ws-2", "tab-8");

            end(&host, &a, &ended);

            assert_eq!(host.ended(), vec![call]);
            assert!(wait_until(|| !host.alive(&ended)), "{call} ends the child");
            assert!(!host.listed_live(&a, &ended), "{call}");
            assert!(host.alive(&kept), "{call} ends only its own");
        }
    }
}
