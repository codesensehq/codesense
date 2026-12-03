// SPDX-License-Identifier: MIT
//! `WindowRegistry`: one entry per window, `{label, kind, layoutRef, items, pending}`.
//!
//! - **Slices.** Each window reads its own entry as a versioned [`WindowSlice`]. Every
//!   change bumps the affected windows' versions and is sent with `emit_to` to those
//!   labels only; nothing here broadcasts (the `windows_no_broadcast_guard` scans this
//!   file). A booting window pulls its slice once its listeners have mounted, calls
//!   `window_ready`, and ignores any slice older than the version it holds.
//! - **Ownership.** `items` holds satellite items only. The owner of a key is the
//!   satellite whose `items` hold it, else `main`. Every window's slice carries the
//!   satellite-owned map, so a change of owner bumps every window. `items` is private to this file and
//!   changed only by the transaction methods below, so no other module can move an item.
//! - **One Layout per window.** `layoutRef` is an opaque Layout id or `None`; two windows
//!   never hold the same non-null one.
//! - **Numbers.** `main` is window 1; a satellite takes the lowest free number from 2 when
//!   it is added, and keeps it while it is open. An add, a remove and a pending window
//!   turning ready each tell every window, once, that the window list changed.
//! - **Moves.** The move transaction (`moves.rs`) keeps its book here, under the same lock,
//!   and works through [`Locked`]. A window that is a move's target stays `pending` until
//!   the move commits or aborts, even after it reports ready.
//! - **Persistence.** The registry holds the one [`PersistSink`], given at construction, so
//!   every `windows.json` write (`persist.rs`) runs under this lock and reaches the data dir,
//!   the principal and the disk through it. A freeze ([`Frozen`]) stops membership changes
//!   for a quit or a profile switch; the recovery notices wait here for `main` to take them.
//!
//! A few std calls are written as paths (`Iterator::find(..)`, `Vec::is_empty(..)`) or
//! reborrows (`&*label`) so `explicit_sync_unattended_writer_guard`'s call graph resolves
//! them without a ceiling raise.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde::Serialize;
use tauri::{Emitter, Manager, Runtime};

use super::claims::{ClaimBook, Seen};
use super::focus_cmd;
use super::item_key::{ItemKey, LAYOUT_ITEM_KIND};
use super::label::MAIN_LABEL;
use super::moves::{self, MoveBook, MoveHost};
use super::persist::{self, PendingGeometry, PersistSink, Placements};
use super::placement::{self, Placement, RescueReason, RescuedOn, StepWindow, WindowState};
use super::returns::{self, ReturnReason};

/// The event a window's new slice is sent on, to that window only.
pub const SLICE_EVENT: &str = "window:slice";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowKind {
    Main,
    Satellite,
}

/// The item a pending window is waiting for, so it can say what is coming and from where.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Incoming {
    pub key: ItemKey,
    /// The number of the window the item is moving from.
    pub from_number: u32,
    /// What the window will show, when the key's id is no name (a workspace or group file).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// One window's entry. `items` is private: only this file's methods change it.
#[derive(Debug)]
pub struct WindowEntry {
    label: String,
    kind: WindowKind,
    number: u32,
    layout_ref: Option<String>,
    /// The window renders a workspace or group: set on a satellite's first non-null
    /// `layout_ref`, never cleared.
    shell: bool,
    /// The context repo the window is on (the org store's slug); `None` before one is known.
    repo: Option<String>,
    items: BTreeSet<ItemKey>,
    pending: bool,
    incoming: Option<Incoming>,
    version: u64,
    /// Where the window is saved to come back: in no slice, so a change re-renders nothing.
    placement: Option<Placement>,
    /// The monitor a display change moved the window onto, home kept. In memory only.
    rescued_on: Option<RescuedOn>,
    /// The home a person's move replaced, and when: held for [`placement::PREVIOUS_HOME_HOLD`]
    /// so the monitor step can revert a move that was the OS's. In memory only.
    previous_home: Option<(Placement, Instant)>,
    /// Until when the window's events are the last apply's own ([`placement::SETTLE`]).
    settle_until: Option<Instant>,
    /// Whether the window's listeners have mounted: its first `ready`.
    listening: bool,
    /// A rescue notice held until the window is ready to hear it.
    notice_pending: Option<RescueReason>,
    /// Not hidden by the app (`shown::set_shown`): true at creation, and a minimize leaves it.
    shown: bool,
    /// The tiles whose bodies the window owns that a claim waits on or is moving
    /// (`claims::ClaimBook`), sorted; written by `State::take_claimed`.
    claimed: Vec<String>,
}

impl WindowEntry {
    fn new(label: &str, kind: WindowKind, number: u32, pending: bool) -> Self {
        Self {
            label: label.to_owned(),
            kind,
            number,
            layout_ref: None,
            shell: false,
            repo: None,
            items: BTreeSet::new(),
            pending,
            incoming: None,
            version: 1,
            placement: None,
            rescued_on: None,
            previous_home: None,
            settle_until: None,
            listening: false,
            notice_pending: None,
            shown: true,
            claimed: Vec::new(),
        }
    }
}

/// What is known of a tile's body outside the registry: the viewer-state mirror's team of a
/// bare id (leaf id to team key), the `tab` key of a frame tile's content (leaf id to key) and,
/// for a terminal tile, its terminal's Machine and server (`None` for any other tile).
#[derive(Debug, Clone, Default)]
pub struct BodyFacts {
    pub teams: HashMap<String, String>,
    pub tabs: HashMap<String, ItemKey>,
    pub terminal: Option<super::terminal_refusal::TerminalFacts>,
}

/// What a window reads of its own entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSlice {
    pub label: String,
    pub kind: WindowKind,
    /// The window's number: 1 for `main`.
    pub number: u32,
    pub version: u64,
    pub layout_ref: Option<String>,
    /// The window renders a workspace or group (the tile shell) rather than one item.
    pub shell: bool,
    /// The context repo the window is on.
    pub repo: Option<String>,
    /// For the window's own repo: each workspace or group id another window shows, with that
    /// window's label. Derived from the registry, never persisted.
    pub shown_in: BTreeMap<String, String>,
    pub items: Vec<ItemKey>,
    pub pending: bool,
    /// A pending move's target only: the item it is waiting for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub incoming: Option<Incoming>,
    /// Every satellite-owned key (canonical string) → its owner, in every window's slice.
    pub owners: BTreeMap<String, String>,
    /// The app has not hidden the window (`shown::set_shown`); a minimized window is shown.
    pub shown: bool,
    /// The tiles whose bodies this window owns and another window claims: the owner reports
    /// `window_body_movable` for these only.
    pub claimed: Vec<String>,
}

/// A window as the window list names it: its label, kind and window number.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowRef {
    pub label: String,
    pub kind: WindowKind,
    pub number: u32,
}

/// The result of `window_set_layout`: `focused` names the window that already shows the
/// Layout (focused unless the ask was `auto`), `pending` a pending window that holds it (never
/// focused), `refused` why nothing was asked of the registry. All `None`: the Layout was set or
/// already held.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetLayoutOutcome {
    pub focused: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused: Option<LayoutRefusal>,
}

/// Why `window_set_layout` changed nothing without naming a holder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LayoutRefusal {
    /// The window has no context repo yet.
    NoRepo,
    /// The window is a move's source or target.
    Moving,
    /// The window is in a close round.
    Closing,
    /// Membership is frozen for a profile switch or a quit.
    Frozen,
}

/// How `window_set_layout` is asked: `auto` for a show the app makes on its own (a boot
/// announce, a fallback to Home), which focuses nothing; `closing` when the target window is
/// in a close round, which the lifecycle book knows.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LayoutAsk {
    pub auto: bool,
    pub closing: bool,
    /// Refuse `noRepo` for a window with no repo: `window_set_layout` asks it. The groups
    /// store's show path names its repo in the Layout id, so it does not.
    pub needs_repo: bool,
}

/// Why `window_set_repo` changed nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RepoRefusal {
    /// The repo is not a registered context-repo attachment.
    RepoNotAttached,
}

/// The result of `window_remap_item`, as `{status, ...}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum RemapOutcome {
    /// The satellite's item now has the new key, saved.
    Remapped,
    /// No satellite holds the old key and no move carries it: `main`'s own remap covers it.
    NotHeld,
    /// The satellite `label` already holds the new key: the remapped item was closed and
    /// `label` focused.
    Collision { label: String },
}

/// Where the registry's effects land: a slice sent to one window, a window focused.
pub trait WindowHost {
    fn send_slice(&self, slice: &WindowSlice);
    fn focus(&self, label: &str);
    /// Tells the window `label`, and only it, that a display change moved it. A host that
    /// shows no windows ignores it.
    fn emit_rescued(&self, _label: &str, _reason: RescueReason) {}
    /// Tells each window of `to` that the window list changed. A host that shows no windows
    /// ignores it.
    fn list_changed(&self, _to: Vec<String>) {}
    /// A claim may be due a re-run (`claims::run_due`): an owner, holder or move changed. A
    /// host that runs no claims ignores it.
    fn claims_due(&self) {}
}

/// The event every window hears when a window is added, removed or turns ready. Its payload
/// is the window list, `windows_snapshot`'s rows.
pub const LIST_CHANGED_EVENT: &str = "window:list-changed";

/// The event a rescued window hears, once per rescue.
pub const RESCUED_EVENT: &str = "window:rescued";

/// [`RESCUED_EVENT`]'s payload: the reason only; the window names itself.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RescuedNotice {
    pub reason: RescueReason,
}

impl<R: Runtime> WindowHost for tauri::AppHandle<R> {
    fn send_slice(&self, slice: &WindowSlice) {
        if let Err(e) = self.emit_to(&*slice.label, SLICE_EVENT, slice) {
            log::warn!(target: "windows", "slice v{} to {} not sent: {e}", slice.version, slice.label);
        }
    }

    /// Through `focus_cmd::focus_window`, the one way to bring a window forward. Called with
    /// the registry's lock released.
    fn focus(&self, label: &str) {
        match Manager::try_state::<WindowRegistry>(self) {
            Some(registry) => focus_cmd::focus_window_or_log(self, &registry, label),
            None => log::warn!(target: "windows", "focus {label}: no window registry"),
        }
    }

    fn emit_rescued(&self, label: &str, reason: RescueReason) {
        if let Err(e) = Emitter::emit_to(self, label, RESCUED_EVENT, RescuedNotice { reason }) {
            log::warn!(target: "windows", "rescue notice to {label} not sent: {e}");
        }
    }

    /// The list is read once the registry's lock is released: `windows_snapshot` takes the
    /// lock, and reads native titles, which must not wait under it.
    fn list_changed(&self, to: Vec<String>) {
        let app = self.clone();
        tauri::async_runtime::spawn(async move {
            let Some(registry) = Manager::try_state::<WindowRegistry>(&app) else {
                return;
            };
            let rows = super::snapshot::windows_snapshot(&app, &registry);
            for label in &to {
                if let Err(e) = Emitter::emit_to(&app, &**label, LIST_CHANGED_EVENT, &rows) {
                    log::warn!(target: "windows", "window list to {label} not sent: {e}");
                }
            }
        });
    }

    fn claims_due(&self) {
        let app = self.clone();
        tauri::async_runtime::spawn(async move { super::claims::run_due_app(&app).await });
    }
}

/// Why window membership is frozen. A quit is never unfrozen; `main`'s state-applied hook
/// clears a `Switch` freeze only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Frozen {
    Quit,
    /// The profile switch, from its return of every satellite's items until `main` applies
    /// the new profile's state.
    Switch,
}

/// A satellite as `windows.json` records it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SatelliteRecord {
    pub label: String,
    pub layout_ref: Option<String>,
    pub shell: bool,
    pub repo: Option<String>,
    pub items: Vec<ItemKey>,
}

/// What a restored satellite starts with: its saved items, Layout and home placement.
#[derive(Debug, Clone, PartialEq)]
pub struct Seed {
    pub items: Vec<ItemKey>,
    pub layout_ref: Option<String>,
    pub shell: bool,
    /// The saved repo; `None` takes `main`'s.
    pub repo: Option<String>,
    pub placement: Option<Placement>,
}

/// The windows a restore seeded: those still to build, at `main`'s next `window_ready`, and
/// those not yet ready, whose viewers a sweep keeps (`RestoredLabels`).
#[derive(Debug, Default)]
struct Restore {
    to_build: Vec<String>,
    restoring: BTreeSet<String>,
    /// `main` has shown itself once (`State::set_shown`): until then a failed restore never
    /// backgrounds the app (`persist::fail_restore`). Applying its state is not showing it: the
    /// frontend shows `main` only after that.
    main_shown: bool,
}

/// The registry's [`PersistSink`], held so `State` stays `Debug`.
struct Sink(Arc<dyn PersistSink>);

impl std::fmt::Debug for Sink {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PersistSink")
    }
}

#[derive(Debug)]
struct State {
    entries: BTreeMap<String, WindowEntry>,
    moves: MoveBook,
    claims: ClaimBook,
    sink: Sink,
    frozen: Option<Frozen>,
    /// Recovery notices from boot, for `main` to show (`window_main_state_applied`).
    notices: Vec<String>,
    /// The geometry write waiting for its debounce (`persist::geometry_changed`).
    geometry: Option<PendingGeometry>,
    restore: Restore,
    /// A window was added, removed or turned ready since every window was last told.
    list_stale: bool,
    /// The repos whose windows' `shownIn` changed with a removal no slice has carried yet.
    shown_stale: BTreeSet<Option<String>>,
    /// Repos detached while a shell window on them kept an unsaved edit: that window's later
    /// close sends the keys of these repos' teams back as `removed_team`.
    removed_repos: BTreeSet<String>,
    /// Fails the next `reassign_item`, for the move commit's restore row.
    #[cfg(test)]
    fail_next_reassign: bool,
}

impl State {
    /// Whether a test asked the next `reassign_item` to fail, clearing the ask.
    #[cfg(test)]
    fn take_injected_failure(&mut self) -> bool {
        std::mem::take(&mut self.fail_next_reassign)
    }

    #[cfg(not(test))]
    fn take_injected_failure(&mut self) -> bool {
        false
    }

    fn entry(&self, label: &str) -> Result<&WindowEntry, String> {
        self.entries
            .get(label)
            .ok_or_else(|| format!("no window {label:?}"))
    }

    fn owner(&self, key: &ItemKey) -> &str {
        Iterator::find(&mut self.entries.values(), |e| e.items.contains(key))
            .map_or(MAIN_LABEL, |e| e.label.as_str())
    }

    /// The key that holds the body of the tile `tile`: its `tile` key when a satellite holds
    /// it, else its content's `tab` key when a satellite holds that, else its own `tile` key.
    /// `None` for a tile with no key, whose body is `main`'s. The frontend's `bodyHolder` is the
    /// twin, pinned by `fixtures/body-owners.json`.
    fn body_holder(&self, tile: &str, facts: &BodyFacts) -> Option<ItemKey> {
        let own = ItemKey::for_tile(tile, &facts.teams);
        let held = |key: &&ItemKey| self.owner(key) != MAIN_LABEL;
        Option::or_else(
            Option::<&ItemKey>::cloned(own.as_ref().filter(held)),
            || Option::<&ItemKey>::cloned(facts.tabs.get(tile).filter(held)),
        )
        .or(own)
    }

    fn owners(&self) -> BTreeMap<String, String> {
        self.entries
            .values()
            .flat_map(|e| e.items.iter().map(|k| (k.canonical(), e.label.clone())))
            .collect()
    }

    fn slice(&self, label: &str) -> Result<WindowSlice, String> {
        let e = self.entry(label)?;
        Ok(WindowSlice {
            label: e.label.clone(),
            kind: e.kind,
            number: e.number,
            version: e.version,
            layout_ref: e.layout_ref.clone(),
            shell: e.shell,
            repo: e.repo.clone(),
            shown_in: self.shown_in(e),
            items: e.items.iter().cloned().collect(),
            pending: e.pending,
            incoming: e.incoming.clone(),
            owners: self.owners(),
            shown: e.shown,
            claimed: e.claimed.clone(),
        })
    }

    /// For `here`'s repo: each Layout id another window shows there, with that window's label.
    /// A Layout id is `<repo>:<id>` (`groups::shown_in::layout_ref`), so the id is its rest.
    fn shown_in(&self, here: &WindowEntry) -> BTreeMap<String, String> {
        let Some(repo) = here.repo.as_deref() else {
            return BTreeMap::new();
        };
        let prefix = format!("{repo}:");
        self.entries
            .values()
            .filter(|e| e.label != here.label && e.repo.as_deref() == Some(repo))
            .filter_map(|e| {
                let id = e.layout_ref.as_deref()?.strip_prefix(&*prefix)?;
                Some((id.to_owned(), e.label.clone()))
            })
            .collect()
    }

    /// Bumps the windows other than `label` whose `shownIn` reads `repos`: `label`'s Layout or
    /// repo changed.
    fn bump_shown_in(&mut self, host: &impl WindowHost, label: &str, repos: &[Option<String>]) {
        let others: Vec<String> = Iterator::collect(
            self.entries
                .values()
                .filter(|e| e.label != label && e.repo.is_some() && repos.contains(&e.repo))
                .map(|e| e.label.clone()),
        );
        for other in others {
            self.bump_slice(host, &other);
        }
    }

    /// Bumps `label`'s version and sends it its new slice, while the lock is held so
    /// slices reach each window in version order. A window list owed since a removal goes
    /// with it.
    fn bump_slice(&mut self, host: &impl WindowHost, label: &str) {
        if let Some(e) = self.entries.get_mut(label) {
            e.version += 1;
        }
        if let Ok(slice) = self.slice(label) {
            host.send_slice(&slice);
        }
        self.tell_list(host);
    }

    /// Bumps every window's slice once: the owner map, which every slice carries, changed.
    /// `main` goes first.
    /// The claimed sets move with the owners, and a claim waiting on an owner or holder may
    /// be due.
    fn bump_owner_maps(&mut self, host: &impl WindowHost) {
        self.take_claimed();
        let labels: Vec<String> = self.entries.keys().cloned().collect();
        self.bump_slice(host, MAIN_LABEL);
        for label in labels.iter().filter(|l| *l != MAIN_LABEL) {
            self.bump_slice(host, label);
        }
        if !self.claims.is_empty() {
            host.claims_due();
        }
    }

    /// The owner and holder of the tile `key`'s body: what a claim waiting on them watches.
    fn seen(&self, key: &ItemKey, facts: &BodyFacts) -> Seen {
        let holder = self.body_holder(&key.id, facts).unwrap_or_else(|| key.clone());
        (self.owner(&holder).to_owned(), holder)
    }

    /// Writes each window's claimed set from the claim book; the labels whose set changed.
    fn take_claimed(&mut self) -> Vec<String> {
        let mut claimed: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for (key, facts) in self.claims.claimed() {
            let (owner, _) = self.seen(key, facts);
            claimed.entry(owner).or_default().insert(key.id.clone());
        }
        let mut changed = Vec::new();
        for e in self.entries.values_mut() {
            let now: Vec<String> = claimed.remove(&e.label).unwrap_or_default().into_iter().collect();
            if e.claimed != now {
                e.claimed = now;
                changed.push(e.label.clone());
            }
        }
        changed
    }

    /// Tells every window that the window list changed, if it did since they were last told.
    fn tell_list(&mut self, host: &impl WindowHost) {
        // A removed window that showed a Layout: its repo's windows read a new `shownIn`.
        let stale: Vec<Option<String>> = Iterator::collect(std::mem::take(&mut self.shown_stale).into_iter());
        if !Vec::is_empty(&stale) {
            self.bump_shown_in(host, "", &stale);
        }
        if std::mem::take(&mut self.list_stale) {
            WindowHost::list_changed(host, self.entries.keys().cloned().collect());
        }
    }

    /// The lowest window number from 2 that no open window holds.
    fn free_number(&self) -> u32 {
        let taken: BTreeSet<u32> = self.entries.values().map(|e| e.number).collect();
        Iterator::find(&mut (2..), |n| !taken.contains(n))
            .expect("u32 numbers outlast open windows")
    }

    /// The one way an entry is made: pending, with `seed`'s items, Layout and placement when
    /// a restore gives one (an item or a Layout another window holds already stays there). With
    /// items, `main`'s owner map is pushed too.
    fn add_satellite(
        &mut self,
        host: &impl WindowHost,
        label: &str,
        incoming: Option<Incoming>,
        seed: Option<Seed>,
    ) -> Result<WindowSlice, String> {
        if self.entries.contains_key(label) {
            return Err(format!("window {label:?} already exists"));
        }
        let mut entry = WindowEntry::new(label, WindowKind::Satellite, self.free_number(), true);
        entry.incoming = incoming;
        // A window opened with no repo of its own takes `main`'s.
        entry.repo = self.entries.get(MAIN_LABEL).and_then(|m| m.repo.clone());
        if let Some(seed) = seed {
            entry.shell = seed.shell;
            if seed.repo.is_some() {
                entry.repo = seed.repo;
            }
            for key in seed.items {
                if State::owner(self, &key) == MAIN_LABEL {
                    BTreeSet::insert(&mut entry.items, key);
                }
            }
            // A Layout shows in one window: one another window on the same repo already holds
            // stays there. The repo is compared too, as an older save's bare id names no repo.
            let repo = Option::clone(&entry.repo);
            entry.layout_ref = Option::filter(seed.layout_ref, |wanted| {
                !Iterator::any(&mut self.entries.values(), |e| {
                    e.layout_ref.as_deref() == Some(wanted.as_str()) && e.repo == repo
                })
            });
            entry.placement = seed.placement;
        }
        let holds = !BTreeSet::is_empty(&entry.items);
        let shows = entry.layout_ref.as_ref().map(|_| entry.repo.clone());
        self.entries.insert(label.to_owned(), entry);
        self.list_stale = true;
        if let (Some(repo), false) = (shows, holds) {
            self.bump_shown_in(host, label, &[repo]);
        }
        if holds {
            let others: Vec<String> = Iterator::collect(Iterator::cloned(Iterator::filter(
                self.entries.keys(),
                |l| *l != label,
            )));
            for other in others {
                State::bump_slice(self, host, &other);
            }
        }
        let slice = self.slice(label)?;
        host.send_slice(&slice);
        self.tell_list(host);
        Ok(slice)
    }

    fn ready(&mut self, host: &impl WindowHost, label: &str) -> Result<(), String> {
        let held = MoveBook::targets(&self.moves, label);
        let entry = self
            .entries
            .get_mut(label)
            .ok_or_else(|| format!("no window {label:?}"))?;
        entry.listening = true;
        // A move's target stays pending until the move commits or aborts.
        let cleared = entry.pending && !held;
        if cleared {
            entry.pending = false;
            self.list_stale = true;
        }
        // A held rescue notice is sent once the window is no longer pending.
        let notice = if entry.pending {
            None
        } else {
            Option::take(&mut entry.notice_pending)
        };
        if cleared {
            self.bump_slice(host, label);
        }
        if let Some(reason) = notice {
            WindowHost::emit_rescued(host, label, reason);
        }
        Ok(())
    }

    /// Sets whether the app shows `label`. A change pushes that window's slice once.
    fn set_shown(&mut self, host: &impl WindowHost, label: &str, shown: bool) -> Result<(), String> {
        let entry = self
            .entries
            .get_mut(label)
            .ok_or_else(|| format!("no window {label:?}"))?;
        if entry.shown != shown {
            entry.shown = shown;
            self.bump_slice(host, label);
        }
        if shown && label == MAIN_LABEL {
            self.restore.main_shown = true;
        }
        Ok(())
    }

    fn set_pending(
        &mut self,
        host: &impl WindowHost,
        label: &str,
        pending: bool,
    ) -> Result<(), String> {
        let entry = self
            .entries
            .get_mut(label)
            .ok_or_else(|| format!("no window {label:?}"))?;
        let clear_incoming = !pending && entry.incoming.is_some();
        if entry.pending != pending || clear_incoming {
            if entry.pending != pending {
                self.list_stale = true;
            }
            entry.pending = pending;
            if !pending {
                entry.incoming = None;
            }
            self.bump_slice(host, label);
        }
        Ok(())
    }

    fn reassign_item(
        &mut self,
        host: &impl WindowHost,
        key: &ItemKey,
        to: &str,
    ) -> Result<bool, String> {
        self.entry(to)?;
        if State::take_injected_failure(self) {
            return Err("injected reassign failure".to_owned());
        }
        let holders: Vec<String> = self
            .entries
            .values()
            .filter(|e| e.items.contains(key))
            .map(|e| e.label.clone())
            .collect();
        let to_main = to == MAIN_LABEL;
        if (Vec::is_empty(&holders) && to_main) || (holders.len() == 1 && holders[0] == to) {
            return Ok(false);
        }
        for label in &holders {
            if label != to {
                if let Some(e) = self.entries.get_mut(label) {
                    e.items.remove(key);
                }
            }
        }
        if !to_main {
            if let Some(e) = self.entries.get_mut(to) {
                e.items.insert(key.clone());
            }
        }
        self.bump_owner_maps(host);
        Ok(true)
    }

    /// Drops a satellite that holds no item (a move's half-made target). Sends nothing: the
    /// window is destroyed next.
    fn remove_satellite(&mut self, label: &str) -> Result<(), String> {
        let entry = self.entry(label)?;
        if entry.kind != WindowKind::Satellite || !BTreeSet::is_empty(&entry.items) {
            return Err(format!("window {label:?} is not an empty satellite"));
        }
        if let Some(e) = self.entries.remove(label) {
            if e.layout_ref.is_some() && e.repo.is_some() {
                BTreeSet::insert(&mut self.shown_stale, e.repo);
            }
        }
        self.list_stale = true;
        // A seeded satellite removed before it was built is not built, nor waited on.
        BTreeSet::remove(&mut self.restore.restoring, label);
        Vec::retain(&mut self.restore.to_build, |l| l != label);
        Ok(())
    }
}

/// The registry under its lock, for a transaction of several steps (`moves.rs`). It offers
/// the same changes as the methods of [`WindowRegistry`], and the move book.
pub struct Locked<'a> {
    state: std::sync::MutexGuard<'a, State>,
}

impl Locked<'_> {
    pub fn item_owner(&self, key: &ItemKey) -> String {
        State::owner(&self.state, key).to_owned()
    }

    /// See `State::body_holder`.
    pub fn body_holder(&self, tile: &str, facts: &BodyFacts) -> Option<ItemKey> {
        State::body_holder(&self.state, tile, facts)
    }

    /// The label of the window that owns the body of the tile `tile`.
    pub fn owner_of_body(&self, tile: &str, facts: &BodyFacts) -> String {
        Option::map_or_else(
            State::body_holder(&self.state, tile, facts),
            || MAIN_LABEL.to_owned(),
            |key| State::owner(&self.state, &key).to_owned(),
        )
    }

    pub fn has_window(&self, label: &str) -> bool {
        self.state.entries.contains_key(label)
    }

    pub fn is_pending(&self, label: &str) -> bool {
        self.state.entries.get(label).is_some_and(|e| e.pending)
    }

    /// Every registered label, `main` included, sorted.
    pub fn window_labels(&self) -> Vec<String> {
        Iterator::collect(self.state.entries.keys().cloned())
    }

    /// The items `label` holds, sorted; none for an unknown label.
    pub fn items_held_by(&self, label: &str) -> Vec<ItemKey> {
        self.state
            .entries
            .get(label)
            .map(|e| Iterator::collect(e.items.iter().cloned()))
            .unwrap_or_default()
    }

    /// Whether `label`'s entry holds any item.
    pub fn holds_any_item(&self, label: &str) -> bool {
        self.state
            .entries
            .get(label)
            .is_some_and(|e| !BTreeSet::is_empty(&e.items))
    }

    /// `label`'s slice, as `get_slice` reads it.
    pub fn slice_of(&self, label: &str) -> Result<WindowSlice, String> {
        self.state.slice(label)
    }

    pub fn number_of(&self, label: &str) -> Option<u32> {
        self.state.entries.get(label).map(|e| e.number)
    }

    /// Every window that is not pending, by window number: `main` (1) first, then the
    /// satellites. The entries are keyed by label, so this is the one place they are ordered.
    pub fn ready_windows(&self) -> Vec<WindowRef> {
        let mut rows: Vec<WindowRef> = self
            .state
            .entries
            .values()
            .filter(|e| !e.pending)
            .map(|e| WindowRef {
                label: e.label.clone(),
                kind: e.kind,
                number: e.number,
            })
            .collect();
        <[WindowRef]>::sort_by_key(&mut rows, |r| r.number);
        rows
    }

    /// Every ready window on `repo` that shows a workspace or group, minimized ones included,
    /// other than `caller`, by window number, each with the Layout it shows: the windows a
    /// tile of that repo can move to.
    pub fn move_targets(&self, repo: &str, caller: &str) -> Vec<(WindowRef, String)> {
        let mut rows: Vec<(WindowRef, String)> =
            Iterator::collect(self.state.entries.values().filter_map(|e| {
                if e.pending || e.label == caller || e.repo.as_deref() != Some(repo) {
                    return None;
                }
                let shows = e.layout_ref.clone()?;
                let window = WindowRef {
                    label: e.label.clone(),
                    kind: e.kind,
                    number: e.number,
                };
                Some((window, shows))
            }));
        <[(WindowRef, String)]>::sort_by_key(&mut rows, |(w, _)| w.number);
        rows
    }

    /// The labels of the non-pending satellites holding at least one item `pred` accepts,
    /// sorted. Never `main`, and no item leaves this file.
    pub fn satellites_holding(&self, pred: impl Fn(&ItemKey) -> bool) -> Vec<String> {
        self.state
            .entries
            .values()
            .filter(|e| {
                e.kind == WindowKind::Satellite
                    && !e.pending
                    && Iterator::any(&mut e.items.iter(), &pred)
            })
            .map(|e| e.label.clone())
            .collect()
    }

    /// `label`'s Layout: `None` when it holds none or there is no such window.
    pub fn layout_ref_of(&self, label: &str) -> Option<String> {
        self.state
            .entries
            .get(label)
            .and_then(|e| e.layout_ref.clone())
    }

    /// The window that holds `layout`, if one does (at most one window holds a Layout).
    pub fn layout_holder(&self, layout: &str) -> Option<String> {
        Iterator::find(&mut self.state.entries.values(), |e| {
            e.layout_ref.as_deref() == Some(layout)
        })
        .map(|e| e.label.clone())
    }

    /// Whether `label` is a shell window: a satellite that renders a workspace or group.
    pub fn is_shell(&self, label: &str) -> bool {
        self.state.entries.get(label).is_some_and(|e| e.shell)
    }

    /// The commit of an open in a new window, in one transaction: `caller` lets `layout` go if
    /// it shows it, and `target` shows `layout` on `repo` as a shell window. Its state stays
    /// empty, so the satellite's defaults apply. No instant shows `layout` in two windows or in
    /// none: a third window that shows it keeps it, and the commit is refused
    /// [`reason::SHOWN`](super::moves::reason::SHOWN) with no window changed (`gone` when
    /// `target` is). Each satellite's change is written to `windows.json` at once; a failed
    /// write keeps it in memory for the next writer.
    pub fn commit_layout(
        &mut self,
        host: &impl WindowHost,
        caller: &str,
        target: &str,
        repo: &str,
        layout: &str,
    ) -> Result<(), &'static str> {
        let state = &mut self.state;
        if Result::is_err(&state.entry(target)) {
            return Err(super::moves::reason::GONE);
        }
        if Iterator::any(&mut state.entries.values(), |e| {
            e.label != caller && e.label != target && e.layout_ref.as_deref() == Some(layout)
        }) {
            return Err(super::moves::reason::SHOWN);
        }
        let mut repos = vec![Some(repo.to_owned())];
        let left = match state.entries.get_mut(caller) {
            Some(e) if e.layout_ref.as_deref() == Some(layout) => {
                e.layout_ref = None;
                repos.push(e.repo.clone());
                Some(e.kind == WindowKind::Satellite)
            }
            _ => None,
        };
        let entry = state.entries.get_mut(target).expect("checked above");
        repos.push(std::mem::replace(&mut entry.repo, Some(repo.to_owned())));
        entry.layout_ref = Some(layout.to_owned());
        entry.shell = true;
        if left.is_some() {
            state.bump_slice(host, caller);
        }
        state.bump_slice(host, target);
        state.bump_shown_in(host, target, &repos);
        let mut written = vec![target];
        if left == Some(true) {
            written.push(caller);
        }
        for label in written {
            if let Err(e) = super::persist::layout_write(self, label) {
                log::warn!(target: "windows", "{label}'s Layout not saved: {e}");
            }
        }
        Ok(())
    }

    pub fn add_pending_target(
        &mut self,
        host: &impl WindowHost,
        label: &str,
        incoming: Incoming,
    ) -> Result<WindowSlice, String> {
        State::add_satellite(&mut self.state, host, label, Some(incoming), None)
    }

    /// A restored satellite, pending, with its saved items, Layout and home placement. A
    /// membership freeze does not refuse it: the freeze is for moves and window requests.
    pub fn add_seeded_satellite(
        &mut self,
        host: &impl WindowHost,
        label: &str,
        seed: Seed,
    ) -> Result<WindowSlice, String> {
        State::add_satellite(&mut self.state, host, label, None, Some(seed))
    }

    /// Takes a seeded satellite back out after its section was not written: its items return
    /// to `main` in the registry only, and `main`'s owner map is pushed.
    pub fn unseed(&mut self, host: &impl WindowHost, label: &str) {
        let removed = BTreeMap::remove(&mut self.state.entries, label);
        BTreeSet::remove(&mut self.state.restore.restoring, label);
        Vec::retain(&mut self.state.restore.to_build, |l| l != label);
        self.state.list_stale |= removed.is_some();
        if Option::is_some_and(removed, |e| !BTreeSet::is_empty(&e.items)) {
            State::bump_owner_maps(&mut self.state, host);
        }
        State::tell_list(&mut self.state, host);
    }

    /// Queues `labels`, seeded by a restore, to be built at `main`'s next `window_ready`.
    pub fn queue_restore(&mut self, labels: Vec<String>) {
        let restore = &mut self.state.restore;
        BTreeSet::extend(&mut restore.restoring, <[_]>::iter(&labels).cloned());
        Vec::extend(&mut restore.to_build, labels);
    }

    /// The seeded windows still to build, emptied.
    pub fn take_restore_builds(&mut self) -> Vec<String> {
        std::mem::take(&mut self.state.restore.to_build)
    }

    /// Whether `label` was seeded by a restore and has not yet sent `window_ready`.
    pub fn is_restoring(&self, label: &str) -> bool {
        BTreeSet::contains(&self.state.restore.restoring, label)
    }

    /// The seeded windows not yet ready and not failed.
    pub fn restoring_labels(&self) -> Vec<String> {
        Iterator::collect(BTreeSet::iter(&self.state.restore.restoring).cloned())
    }

    /// Whether `main` has shown itself once: `shown::show` on `main`, which the frontend's
    /// `showWindow()` reaches through `window_show_self`, sets it.
    pub fn main_shown(&self) -> bool {
        self.state.restore.main_shown
    }

    /// `label` is restored, or failed: it leaves the restoring set.
    pub fn restored(&mut self, label: &str) {
        BTreeSet::remove(&mut self.state.restore.restoring, label);
    }

    pub fn mark_window_ready(&mut self, host: &impl WindowHost, label: &str) -> Result<(), String> {
        State::ready(&mut self.state, host, label)?;
        BTreeSet::remove(&mut self.state.restore.restoring, label);
        Ok(())
    }

    pub fn clear_target_pending(
        &mut self,
        host: &impl WindowHost,
        label: &str,
    ) -> Result<(), String> {
        State::set_pending(&mut self.state, host, label, false)
    }

    pub fn reassign_item(
        &mut self,
        host: &impl WindowHost,
        key: &ItemKey,
        to: &str,
    ) -> Result<bool, String> {
        State::reassign_item(&mut self.state, host, key, to)
    }

    /// Tells every window that the window list changed, if a window was removed since they
    /// were last told. A removal followed by no slice calls it.
    pub fn tell_list(&mut self, host: &impl WindowHost) {
        State::tell_list(&mut self.state, host);
    }

    /// Drops an empty satellite and, in the same transaction, its saved entry
    /// (`persist::drop_entry`): a key only that entry holds stays, for boot to return. A failed
    /// write is logged; the window goes anyway.
    pub fn remove_empty_satellite(&mut self, label: &str) -> Result<(), String> {
        State::remove_satellite(&mut self.state, label)?;
        if let Err(e) = super::persist::drop_entry(self, label) {
            log::warn!(target: "windows", "saved entry of {label} not dropped: {e}");
        }
        Ok(())
    }

    /// Rekeys the satellite item `old` to `new` and saves it in the same transaction
    /// (`persist::rekey_items`), then bumps `main`'s slice and the owner's. A move holding
    /// `old`, out of a satellite or out of `main`, holds `new` instead, as does its pending
    /// target's incoming item, so the item lands at `new` wherever the move ends. A failed
    /// write changes nothing. When another satellite holds `new`, the remapped item is closed
    /// instead ([`Locked::close_item`]'s drop; out of `main`, only its move ends) and the
    /// outcome names the holder, for the caller to focus once the lock is released. Also
    /// returns the windows to destroy then.
    pub fn remap_item(
        &mut self,
        host: &impl WindowHost,
        old: &ItemKey,
        new: &ItemKey,
    ) -> Result<(RemapOutcome, Vec<String>), String> {
        if old == new {
            return Ok((RemapOutcome::Remapped, vec![]));
        }
        let owner = Locked::item_owner(self, old);
        let moving = Iterator::any(&mut MoveBook::keys(&self.state.moves), |k| k == old);
        if owner == MAIN_LABEL && !moving {
            return Ok((RemapOutcome::NotHeld, vec![]));
        }
        let holder = Locked::item_owner(self, new);
        if holder != MAIN_LABEL {
            // Out of `main`, the item is `main`'s tab: only its move ends here.
            let destroy = if owner == MAIN_LABEL {
                moves::drop_move_locked(self, old)
            } else {
                Locked::drop_held_item(self, host, &owner, old)?
            };
            return Ok((RemapOutcome::Collision { label: holder }, destroy));
        }
        let rekey: BTreeMap<ItemKey, ItemKey> =
            Iterator::collect(std::iter::once((old.clone(), new.clone())));
        if let Err(e) = super::persist::rekey_items(self, &rekey) {
            return Err(format!("remap of {} not saved: {e}", old.id));
        }
        // `main` holds no items in its entry: out of `main`, only the move is rekeyed.
        if owner != MAIN_LABEL {
            if let Some(e) = BTreeMap::get_mut(&mut self.state.entries, &*owner) {
                BTreeSet::remove(&mut e.items, old);
                BTreeSet::insert(&mut e.items, new.clone());
            }
        }
        Locked::rekey_incoming(self, &rekey);
        MoveBook::rekey(&mut self.state.moves, &rekey);
        State::bump_owner_maps(&mut self.state, host);
        Ok((RemapOutcome::Remapped, vec![]))
    }

    /// Each pending target's incoming item with an old key of `rekeys` takes its new key.
    fn rekey_incoming(&mut self, rekeys: &BTreeMap<ItemKey, ItemKey>) {
        for (_, e) in &mut self.state.entries {
            if let Some(incoming) = Option::as_mut(&mut e.incoming) {
                if let Some(new) = rekeys.get(&incoming.key) {
                    incoming.key = new.clone();
                }
            }
        }
    }

    /// A rename of `old_team` (folder `old_name`) to `new_team` (folder `new_name`): every
    /// satellite item, pending target's incoming item, move and `returning` entry of the team
    /// takes its rekeyed key ([`ItemKey::rekeyed_team`]), saved in one transaction
    /// (`persist::rekey_items`) before anything changes in memory. Then every window's slice is
    /// sent. A failed write changes nothing. Returns `main`'s slice,
    /// for `main` to apply before it rekeys its own state.
    pub fn rekey_team(
        &mut self,
        host: &impl WindowHost,
        old_team: &str,
        new_team: &str,
        old_name: &str,
        new_name: &str,
    ) -> Result<WindowSlice, String> {
        let rekey = |key: &ItemKey| ItemKey::rekeyed_team(key, new_team, old_name, new_name);
        let mut pairs: BTreeMap<ItemKey, ItemKey> = BTreeMap::new();
        let mut changed: Vec<String> = vec![];
        let add = |pairs: &mut BTreeMap<ItemKey, ItemKey>, key: &ItemKey| {
            if key.team == old_team {
                pairs.entry(key.clone()).or_insert_with(|| rekey(key));
            }
        };
        for (_, e) in &self.state.entries {
            let incoming = Option::map(Option::as_ref(&e.incoming), |i| &i.key);
            let held = Iterator::any(&mut BTreeSet::iter(&e.items), |k| k.team == old_team);
            if held || Option::is_some_and(incoming, |k| k.team == old_team) {
                changed.push(e.label.clone());
            }
            for key in BTreeSet::iter(&e.items) {
                add(&mut pairs, key);
            }
            if let Some(key) = incoming {
                add(&mut pairs, key);
            }
        }
        for key in MoveBook::keys(&self.state.moves) {
            add(&mut pairs, key);
        }
        for owed in super::persist::returning_owed(self) {
            add(&mut pairs, &owed.key);
        }
        if <BTreeMap<ItemKey, ItemKey>>::is_empty(&pairs) {
            return State::slice(&self.state, MAIN_LABEL);
        }
        if let Err(e) = super::persist::rekey_items(self, &pairs) {
            return Err(format!("team rename of {old_team} not saved: {e}"));
        }
        for (_, e) in &mut self.state.entries {
            e.items = Iterator::collect(Iterator::map(BTreeSet::iter(&e.items), |k| {
                Option::unwrap_or_else(<Option<&ItemKey>>::cloned(pairs.get(k)), || k.clone())
            }));
        }
        Locked::rekey_incoming(self, &pairs);
        MoveBook::rekey(&mut self.state.moves, &pairs);
        if !<[String]>::is_empty(&changed) {
            State::bump_owner_maps(&mut self.state, host);
        }
        State::slice(&self.state, MAIN_LABEL)
    }

    /// The shell satellites on `org`, sorted: the windows a detach of that repo asks.
    pub fn shell_labels_on_repo(&self, org: &str) -> Vec<String> {
        Iterator::collect(
            self.state
                .entries
                .values()
                .filter(|e| {
                    e.kind == WindowKind::Satellite && e.shell && e.repo.as_deref() == Some(org)
                })
                .map(|e| e.label.clone()),
        )
    }

    /// Remembers that `org` was detached while a shell window on it stayed open.
    pub fn note_removed_repo(&mut self, org: &str) {
        BTreeSet::insert(&mut self.state.removed_repos, org.to_owned());
    }

    /// The keys `label` holds whose team belongs to a repo detached while it stayed open.
    pub fn keys_of_removed_repos(&self, label: &str) -> Vec<ItemKey> {
        let Some(e) = self.state.entries.get(label) else {
            return vec![];
        };
        Iterator::collect(
            e.items
                .iter()
                .filter(|k| {
                    let org = k.team.split(':').next().unwrap_or_default();
                    self.state.removed_repos.contains(org)
                })
                .cloned(),
        )
    }

    /// Every satellite-held key whose team `gone` says is gone, sorted. A shell window's keys
    /// are its own to close (`repo_removed`), so they are not listed.
    fn keys_of_teams(&self, gone: impl Fn(&str) -> bool) -> Vec<ItemKey> {
        let mut keys: Vec<ItemKey> = vec![];
        for (_, e) in self.state.entries.iter().filter(|(_, e)| !e.shell) {
            for key in BTreeSet::iter(&e.items) {
                if gone(&key.team) {
                    keys.push(key.clone());
                }
            }
        }
        keys.sort();
        keys
    }

    /// Closes the satellite item `key`: it leaves its entry and the saved file
    /// (`persist::drop_item`) in one transaction, and the satellite stays open, empty. A move
    /// holding `key`, out of a satellite or out of `main`, ends with it
    /// ([`moves::drop_move_locked`]), so its commit puts nothing back. `main` or the owner may
    /// close it; any other window is refused. Returns whether a satellite held it, and the
    /// windows to destroy once the lock is released.
    pub fn close_item(
        &mut self,
        host: &impl WindowHost,
        caller: &str,
        key: &ItemKey,
    ) -> Result<(bool, Vec<String>), String> {
        let owner = Locked::item_owner(self, key);
        if caller != MAIN_LABEL && caller != owner {
            return Err(format!("{caller} cannot close an item of {owner}"));
        }
        if owner == MAIN_LABEL {
            return Ok((false, moves::drop_move_locked(self, key)));
        }
        let destroy = Locked::drop_held_item(self, host, &owner, key)?;
        Ok((true, destroy))
    }

    /// Drops `key` from the file, then from `owner`'s entry and any move holding it, and
    /// bumps every window. Returns the windows to destroy once the lock is released.
    fn drop_held_item(
        &mut self,
        host: &impl WindowHost,
        owner: &str,
        key: &ItemKey,
    ) -> Result<Vec<String>, String> {
        if let Err(e) = super::persist::drop_item(self, key) {
            return Err(format!("close of {} not saved: {e}", key.id));
        }
        if let Some(e) = BTreeMap::get_mut(&mut self.state.entries, owner) {
            BTreeSet::remove(&mut e.items, key);
        }
        let destroy = moves::drop_move_locked(self, key);
        State::bump_owner_maps(&mut self.state, host);
        Ok(destroy)
    }

    /// Makes the next `reassign_item` fail.
    #[cfg(test)]
    pub fn fail_next_reassign(&mut self) {
        self.state.fail_next_reassign = true;
    }

    pub fn book(&mut self) -> &mut MoveBook {
        &mut self.state.moves
    }

    pub fn claim_book(&mut self) -> &mut ClaimBook {
        &mut self.state.claims
    }

    pub fn claims_ref(&self) -> &ClaimBook {
        &self.state.claims
    }

    /// See `State::seen`.
    pub fn seen(&self, key: &ItemKey, facts: &BodyFacts) -> Seen {
        State::seen(&self.state, key, facts)
    }

    /// The claim book changed: each window whose claimed set did gets its slice.
    pub fn claims_changed(&mut self, host: &impl WindowHost) {
        for label in State::take_claimed(&mut self.state) {
            State::bump_slice(&mut self.state, host, &label);
        }
    }

    pub fn book_ref(&self) -> &MoveBook {
        &self.state.moves
    }

    /// The persist sink every `windows.json` write goes through.
    pub fn sink(&self) -> Arc<dyn PersistSink> {
        Arc::clone(&self.state.sink.0)
    }

    /// Freezes window membership for `cause`. A quit upgrades a switch freeze and is never
    /// lowered.
    pub fn freeze_membership(&mut self, cause: Frozen) {
        if self.state.frozen != Some(Frozen::Quit) {
            self.state.frozen = Some(cause);
        }
    }

    pub fn frozen(&self) -> Option<Frozen> {
        self.state.frozen
    }

    /// Clears a `Switch` freeze; a `Quit` freeze stays.
    pub fn unfreeze_switch(&mut self) {
        if self.state.frozen == Some(Frozen::Switch) {
            self.state.frozen = None;
        }
    }

    pub fn push_notice(&mut self, notice: String) {
        Vec::push(&mut self.state.notices, notice);
    }

    /// The waiting notices, each handed out once.
    pub fn take_notices(&mut self) -> Vec<String> {
        std::mem::take(&mut self.state.notices)
    }

    /// Sets `label`'s placement. Bumps no slice: placement is in no window's slice. Returns
    /// whether the window has an entry.
    pub fn set_placement(&mut self, label: &str, placement: Placement) -> bool {
        match BTreeMap::get_mut(&mut self.state.entries, label) {
            Some(entry) => {
                entry.placement = Some(placement);
                true
            }
            None => false,
        }
    }

    pub fn placement_of(&self, label: &str) -> Option<Placement> {
        BTreeMap::get(&self.state.entries, label).and_then(|e| Option::clone(&e.placement))
    }

    /// Opens `label`'s settle window until `until`, replacing any open one.
    pub fn settle(&mut self, label: &str, until: Instant) {
        if let Some(entry) = BTreeMap::get_mut(&mut self.state.entries, label) {
            entry.settle_until = Some(until);
        }
    }

    pub fn rescued_on_of(&self, label: &str) -> Option<RescuedOn> {
        BTreeMap::get(&self.state.entries, label).and_then(|e| Option::clone(&e.rescued_on))
    }

    /// Whether `now` is inside `label`'s settle window.
    pub fn settling(&self, label: &str, now: Instant) -> bool {
        BTreeMap::get(&self.state.entries, label)
            .and_then(|e| e.settle_until)
            .is_some_and(|until| now < until)
    }

    pub fn previous_home_of(&self, label: &str) -> Option<(Placement, Instant)> {
        BTreeMap::get(&self.state.entries, label).and_then(|e| Option::clone(&e.previous_home))
    }

    pub fn set_previous_home(&mut self, label: &str, previous: Option<(Placement, Instant)>) {
        if let Some(entry) = BTreeMap::get_mut(&mut self.state.entries, label) {
            entry.previous_home = previous;
        }
    }

    /// The rescue notice for `label`: `Some` to send now, when the window is ready to hear
    /// it; otherwise held on its entry for its `ready`. `None` drops a held one.
    pub fn notice(&mut self, label: &str, notice: Option<RescueReason>) -> Option<RescueReason> {
        let entry = BTreeMap::get_mut(&mut self.state.entries, label)?;
        if notice.is_some() && entry.listening && !entry.pending {
            return notice;
        }
        entry.notice_pending = notice;
        None
    }

    /// Sets `label`'s rescue state, returning the one it replaces.
    pub fn set_rescued_on(
        &mut self,
        label: &str,
        rescued_on: Option<RescuedOn>,
    ) -> Option<RescuedOn> {
        let entry = BTreeMap::get_mut(&mut self.state.entries, label)?;
        std::mem::replace(&mut entry.rescued_on, rescued_on)
    }

    /// A move the step found was the OS's: `label`'s home is `placement` again, written through
    /// the geometry debounce, its previous home used up and its rescue state untouched. Returns
    /// whether the caller arms the debounce timer.
    pub fn revert_home(&mut self, label: &str, placement: Placement) -> bool {
        if let Some(entry) = BTreeMap::get_mut(&mut self.state.entries, label) {
            entry.previous_home = None;
        }
        persist::geometry_changed(self, label, placement)
    }

    /// `label` as the monitor step reads it, with `state` read before the lock. A previous home
    /// no longer held at `now` is dropped. `None` when the window has no entry.
    pub fn step_window(
        &mut self,
        label: &str,
        state: WindowState,
        now: Instant,
    ) -> Option<StepWindow> {
        let entry = BTreeMap::get_mut(&mut self.state.entries, label)?;
        if Option::is_some_and(Option::as_ref(&entry.previous_home), |(_, at)| {
            !placement::previous_home_held(*at, now)
        }) {
            entry.previous_home = None;
        }
        Some(StepWindow {
            label: Clone::clone(&entry.label),
            home: Option::clone(&entry.placement),
            rescued_on: Option::clone(&entry.rescued_on),
            previous_home: Option::clone(&entry.previous_home),
            state,
        })
    }

    /// Every window's placement: `main`'s and each satellite's that has one.
    pub fn placements(&self) -> Placements {
        let mut placements = <Placements as Default>::default();
        for entry in self.state.entries.values() {
            let Some(placement) = &entry.placement else {
                continue;
            };
            match entry.kind {
                WindowKind::Main => placements.main = Some(placement.clone()),
                WindowKind::Satellite => {
                    BTreeMap::insert(
                        &mut placements.windows,
                        entry.label.clone(),
                        placement.clone(),
                    );
                }
            }
        }
        placements
    }

    /// The geometry write waiting for its debounce.
    pub fn geometry(&mut self) -> &mut Option<PendingGeometry> {
        &mut self.state.geometry
    }

    /// Every satellite with its Layout and items, by label.
    pub fn satellite_records(&self) -> Vec<SatelliteRecord> {
        self.state
            .entries
            .values()
            .filter(|e| e.kind == WindowKind::Satellite)
            .map(|e| SatelliteRecord {
                label: e.label.clone(),
                layout_ref: e.layout_ref.clone(),
                shell: e.shell,
                repo: e.repo.clone(),
                items: Iterator::collect(e.items.iter().cloned()),
            })
            .collect()
    }
}

/// Tauri managed state: every window, created with `main`'s entry.
#[derive(Debug)]
pub struct WindowRegistry {
    state: Mutex<State>,
}

#[cfg(test)]
impl Default for WindowRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl WindowRegistry {
    /// A registry that persists nothing, for tests that do not read `windows.json`.
    #[cfg(test)]
    pub fn new() -> Self {
        Self::with_persist_sink(Arc::new(super::persist::NoPersist))
    }

    /// A registry with only `main`'s entry, persisting through `sink`.
    pub fn with_persist_sink(sink: Arc<dyn PersistSink>) -> Self {
        let main = WindowEntry::new(MAIN_LABEL, WindowKind::Main, 1, false);
        Self {
            state: Mutex::new(State {
                entries: BTreeMap::from([(MAIN_LABEL.to_owned(), main)]),
                moves: <MoveBook as Default>::default(),
                claims: <ClaimBook as Default>::default(),
                sink: Sink(sink),
                frozen: None,
                notices: Vec::new(),
                geometry: None,
                restore: <Restore as Default>::default(),
                list_stale: false,
                shown_stale: BTreeSet::new(),
                removed_repos: BTreeSet::new(),
                #[cfg(test)]
                fail_next_reassign: false,
            }),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// The registry under its lock, for the move transaction.
    pub fn locked(&self) -> Locked<'_> {
        Locked { state: self.lock() }
    }

    /// Whether the lock is held now (a test's check that an effect ran outside it).
    #[cfg(test)]
    pub fn is_locked(&self) -> bool {
        matches!(
            self.state.try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        )
    }

    /// The window that owns `key`: the satellite whose `items` hold it, else `main`.
    pub fn owner(&self, key: &ItemKey) -> String {
        self.lock().owner(key).to_owned()
    }

    /// `label`'s slice, read by that window or by `main`.
    pub fn get_slice(&self, caller: &str, label: &str) -> Result<WindowSlice, String> {
        if caller != label && caller != MAIN_LABEL {
            return Err(format!("{caller} cannot read the slice of {label}"));
        }
        self.lock().slice(label)
    }

    /// The window's listeners have mounted and it holds its slice. Clears `pending`, except
    /// on a move's target, which stays pending until the move commits or aborts.
    #[cfg(test)]
    pub fn ready(&self, host: &impl WindowHost, label: &str) -> Result<(), String> {
        State::ready(&mut self.lock(), host, label)
    }

    /// Sets whether the app shows `label` (`shown::set_shown`, the one caller outside tests).
    pub fn set_shown(&self, host: &impl WindowHost, label: &str, shown: bool) -> Result<(), String> {
        State::set_shown(&mut self.lock(), host, label, shown)
    }

    /// [`Self::set_layout_with`] asked by a person: a holder is focused.
    pub fn set_layout(
        &self,
        host: &impl WindowHost,
        caller: &str,
        label: &str,
        layout_ref: Option<String>,
    ) -> Result<SetLayoutOutcome, String> {
        self.set_layout_with(host, caller, label, layout_ref, LayoutAsk::default())
    }

    /// Sets `label`'s Layout. A window sets only its own; `main` may set any. A Layout id is
    /// `<repo>:<id>`, so comparing ids compares (repo, id) pairs. Refused, changing nothing,
    /// when the window has no repo (`noRepo`), is in a move (`moving`) or a close round
    /// (`closing`), or membership is frozen (`frozen`); when a pending window holds the Layout
    /// or an open of it in a new window is in flight (`pending`, nothing focused); and when
    /// another window shows it (`focused`: that window is focused unless the ask is `auto`). A
    /// satellite's first non-null Layout makes it a shell window for good. A satellite's change
    /// is written to `windows.json` at once; a failed write keeps the change in memory for the
    /// next writer.
    pub fn set_layout_with(
        &self,
        host: &impl WindowHost,
        caller: &str,
        label: &str,
        layout_ref: Option<String>,
        ask: LayoutAsk,
    ) -> Result<SetLayoutOutcome, String> {
        if caller != label && caller != MAIN_LABEL {
            return Err(format!("{caller} cannot set the Layout of {label}"));
        }
        let mut locked = self.locked();
        let state = &mut locked.state;
        let entry = state.entry(label)?;
        let refused = |reason| {
            Ok(SetLayoutOutcome {
                refused: Some(reason),
                ..SetLayoutOutcome::default()
            })
        };
        if ask.needs_repo && entry.repo.is_none() && layout_ref.is_some() {
            return refused(LayoutRefusal::NoRepo);
        }
        if state.frozen.is_some() {
            return refused(LayoutRefusal::Frozen);
        }
        if ask.closing {
            return refused(LayoutRefusal::Closing);
        }
        if MoveBook::involves(&state.moves, label) {
            return refused(LayoutRefusal::Moving);
        }
        if let Some(wanted) = layout_ref.as_deref() {
            // An open of `wanted` in flight holds it for its new window until it commits.
            let opening = Iterator::find(&mut MoveBook::keys(&state.moves), |k| {
                k.kind == LAYOUT_ITEM_KIND && super::open::layout_ref(&k.team, &k.id) == wanted
            });
            if let Some(m) = Option::and_then(opening, |k| MoveBook::find_key(&state.moves, k)) {
                if m.target != label {
                    return Ok(SetLayoutOutcome {
                        pending: Some(String::clone(&m.target)),
                        ..SetLayoutOutcome::default()
                    });
                }
            }
            let holder = Iterator::find(&mut state.entries.values(), |e| {
                e.label != label && e.layout_ref.as_deref() == Some(wanted)
            })
            .map(|e| (e.label.clone(), e.pending));
            match holder {
                Some((holder, true)) => {
                    return Ok(SetLayoutOutcome {
                        pending: Some(holder),
                        ..SetLayoutOutcome::default()
                    });
                }
                Some((holder, false)) => {
                    drop(locked);
                    if !ask.auto {
                        host.focus(&holder);
                    }
                    return Ok(SetLayoutOutcome {
                        focused: Some(holder),
                        ..SetLayoutOutcome::default()
                    });
                }
                None => {}
            }
        }
        let entry = state.entries.get_mut(label).expect("checked above");
        if entry.layout_ref == layout_ref {
            return Ok(SetLayoutOutcome::default());
        }
        entry.layout_ref = layout_ref;
        if entry.kind == WindowKind::Satellite && entry.layout_ref.is_some() {
            entry.shell = true;
        }
        let repo = entry.repo.clone();
        let satellite = entry.kind == WindowKind::Satellite;
        state.bump_slice(host, label);
        state.bump_shown_in(host, label, &[repo]);
        if satellite {
            if let Err(e) = super::persist::layout_write(&mut locked, label) {
                log::warn!(target: "windows", "{label}'s Layout not saved: {e}");
            }
        }
        Ok(SetLayoutOutcome::default())
    }

    /// The window that shows `repo`'s workspace or group `id`, if one does: the groups store's
    /// show path reads it.
    pub fn showing(&self, repo: &str, id: &str) -> Option<String> {
        let wanted = format!("{repo}:{id}");
        Iterator::find(&mut self.lock().entries.values(), |e| {
            e.layout_ref.as_deref() == Some(&*wanted)
        })
        .map(|e| e.label.clone())
    }

    /// Sets the context repo `label` is on. `main`'s follows its org store
    /// (`useMainRepoSync`); a satellite's is chosen when it opens. `attached` is the registered
    /// context-repo attachments: a repo outside them is refused. A change bumps the window and
    /// the windows whose `shownIn` reads either repo. Each satellite whose repo changed is
    /// written at once (`persist::repo_write`); a failed write is logged and left to the next
    /// writer.
    pub fn set_repo(
        &self,
        host: &impl WindowHost,
        label: &str,
        repo: String,
        attached: &BTreeSet<String>,
    ) -> Result<Option<RepoRefusal>, String> {
        if !attached.contains(&repo) {
            return Ok(Some(RepoRefusal::RepoNotAttached));
        }
        let mut locked = self.locked();
        let state = &mut locked.state;
        let entry = state
            .entries
            .get_mut(label)
            .ok_or_else(|| format!("no window {label:?}"))?;
        if entry.repo.as_deref() == Some(&*repo) {
            return Ok(None);
        }
        let old = std::mem::replace(&mut entry.repo, Some(repo.clone()));
        // The satellites whose repo changed, written at once.
        let mut written: Vec<String> = Vec::new();
        if entry.kind == WindowKind::Satellite {
            Vec::push(&mut written, label.to_owned());
        }
        state.bump_slice(host, label);
        state.bump_shown_in(host, label, &[old, Some(repo.clone())]);
        // A satellite with no repo yet (restored from a file that predates it, or opened before
        // `main` knew its own) takes `main`'s first one.
        if label == MAIN_LABEL {
            let unset: Vec<String> = Iterator::collect(
                state
                    .entries
                    .values()
                    .filter(|e| e.kind == WindowKind::Satellite && e.repo.is_none())
                    .map(|e| e.label.clone()),
            );
            for each in unset {
                if let Some(e) = state.entries.get_mut(&each) {
                    e.repo = Some(repo.clone());
                }
                state.bump_slice(host, &each);
                Vec::push(&mut written, each);
            }
        }
        if !Vec::is_empty(&written) {
            if let Err(e) = super::persist::repo_write(&mut locked, &written) {
                let n = Vec::len(&written);
                log::warn!(target: "windows", "the repo of {n} satellites not saved: {e}");
            }
        }
        Ok(None)
    }

    /// Creates a satellite entry with no items, no Layout and `pending` set, and sends it
    /// its first slice. Bumps no other window.
    // A move opens its target with `add_pending_target`; only tests and the webdriver build's
    // `e2e_open_window` open a bare satellite.
    #[cfg(any(test, feature = "e2e-webdriver"))]
    pub fn add_satellite(
        &self,
        host: &impl WindowHost,
        label: &str,
    ) -> Result<WindowSlice, String> {
        State::add_satellite(&mut self.lock(), host, label, None, None)
    }

    /// Sets `label`'s `pending` flag. Bumps only that window.
    #[cfg(test)]
    pub fn set_pending(
        &self,
        host: &impl WindowHost,
        label: &str,
        pending: bool,
    ) -> Result<(), String> {
        State::set_pending(&mut self.lock(), host, label, pending)
    }

    /// Moves `key` from its owner to `to` in one step; with `to` = `main` the key leaves
    /// every satellite. `main`'s new owner map is sent (a bump of `main`'s slice) before
    /// the satellites' slices and before this returns, so an item event a caller sends
    /// afterwards reaches `main` after the map. Returns whether anything changed.
    #[cfg(test)]
    pub fn reassign_item(
        &self,
        host: &impl WindowHost,
        key: &ItemKey,
        to: &str,
    ) -> Result<bool, String> {
        State::reassign_item(&mut self.lock(), host, key, to)
    }

    /// Returns `key` to `main`: it leaves its satellite. Returns whether it was held.
    #[cfg(test)]
    pub fn return_to_main(&self, host: &impl WindowHost, key: &ItemKey) -> Result<bool, String> {
        self.reassign_item(host, key, MAIN_LABEL)
    }

    /// [`Locked::remap_item`], then, outside the lock, the windows it left are destroyed and
    /// the holder is focused on a collision.
    pub fn remap_item(
        &self,
        host: &impl MoveHost,
        old: &ItemKey,
        new: &ItemKey,
    ) -> Result<RemapOutcome, String> {
        let mut locked = self.locked();
        let (outcome, destroy) = Locked::remap_item(&mut locked, host, old, new)?;
        drop(locked);
        moves::destroy_after(host, destroy);
        if let RemapOutcome::Collision { label } = &outcome {
            WindowHost::focus(host, label);
        }
        Ok(outcome)
    }

    /// [`Locked::rekey_team`].
    pub fn rekey_team(
        &self,
        host: &impl WindowHost,
        old_team: &str,
        new_team: &str,
        old_name: &str,
        new_name: &str,
    ) -> Result<WindowSlice, String> {
        Locked::rekey_team(
            &mut WindowRegistry::locked(self),
            host,
            old_team,
            new_team,
            old_name,
            new_name,
        )
    }

    /// The teams `teams` (team keys) were deleted: every satellite item of theirs goes back to
    /// `main` as `removed_team` ([`returns::return_by_kind_locked`]), so `main` opens none of
    /// them and posts one notice per team. The satellites stay open. Sends nothing when no
    /// satellite holds one. Returns the keys.
    pub fn team_removed(&self, host: &impl MoveHost, teams: &[String]) -> Vec<ItemKey> {
        self.return_removed(host, |team| {
            Iterator::any(&mut <[String]>::iter(teams), |t| t == team)
        })
    }

    /// A detach of `org`: `main`'s repo becomes `null` when it was on it, until `main`'s repo
    /// follows its org store again (`useMainRepoSync`).
    pub fn clear_main_repo_if(&self, host: &impl WindowHost, org: &str) {
        let mut state = self.lock();
        let Some(main) = state.entries.get_mut(MAIN_LABEL) else {
            return;
        };
        if main.repo.as_deref() != Some(org) {
            return;
        }
        main.repo = None;
        state.bump_slice(host, MAIN_LABEL);
        state.bump_shown_in(host, MAIN_LABEL, &[Some(org.to_owned())]);
    }

    /// The context repo of `org_slug` was detached: [`WindowRegistry::team_removed`] for
    /// every team of the org (team keys `{org_slug}:...`).
    pub fn team_removed_in_org(&self, host: &impl MoveHost, org_slug: &str) -> Vec<ItemKey> {
        self.return_removed(host, |team| {
            Option::is_some_and(str::strip_prefix(team, org_slug), |rest| {
                str::starts_with(rest, ':')
            })
        })
    }

    fn return_removed(&self, host: &impl MoveHost, gone: impl Fn(&str) -> bool) -> Vec<ItemKey> {
        let mut locked = WindowRegistry::locked(self);
        let keys = Locked::keys_of_teams(&locked, gone);
        if !<[ItemKey]>::is_empty(&keys) {
            returns::return_by_kind_locked(host, &mut locked, &keys, ReturnReason::RemovedTeam);
        }
        keys
    }

    /// [`Locked::close_item`], then the windows it left are destroyed, outside the lock.
    pub fn close_item(
        &self,
        host: &impl MoveHost,
        caller: &str,
        key: &ItemKey,
    ) -> Result<bool, String> {
        let mut locked = WindowRegistry::locked(self);
        let (held, destroy) = Locked::close_item(&mut locked, host, caller, key)?;
        drop(locked);
        moves::destroy_after(host, destroy);
        Ok(held)
    }

    /// Focuses the satellite that owns `key`; a no-op for a key `main` owns. Returns the
    /// focused label.
    pub fn focus_owner(&self, host: &impl WindowHost, key: &ItemKey) -> Option<String> {
        let owner = self.owner(key);
        if owner == MAIN_LABEL {
            return None;
        }
        host.focus(&owner);
        Some(owner)
    }
}

#[cfg(test)]
pub(crate) mod test_host {
    use super::*;
    use std::cell::RefCell;

    /// Records every effect in order.
    #[derive(Default)]
    pub struct Recorder {
        pub effects: RefCell<Vec<Effect>>,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub enum Effect {
        Sent(WindowSlice),
        Focused(String),
        /// `window:list-changed`, to these windows.
        Listed(Vec<String>),
    }

    impl Recorder {
        pub fn sent_to(&self) -> Vec<(String, u64)> {
            self.effects
                .borrow()
                .iter()
                .filter_map(|e| match e {
                    Effect::Sent(s) => Some((s.label.clone(), s.version)),
                    Effect::Focused(_) | Effect::Listed(_) => None,
                })
                .collect()
        }

        pub fn focused(&self) -> Vec<String> {
            self.effects
                .borrow()
                .iter()
                .filter_map(|e| match e {
                    Effect::Focused(l) => Some(l.clone()),
                    Effect::Sent(_) | Effect::Listed(_) => None,
                })
                .collect()
        }

        /// Each `window:list-changed` sent, as the windows it went to.
        pub fn listed(&self) -> Vec<Vec<String>> {
            self.effects
                .borrow()
                .iter()
                .filter_map(|e| match e {
                    Effect::Listed(to) => Some(to.clone()),
                    Effect::Sent(_) | Effect::Focused(_) => None,
                })
                .collect()
        }

        pub fn clear(&self) {
            self.effects.borrow_mut().clear();
        }
    }

    /// A window's receiving side: keeps the newest slice and ignores older ones.
    #[derive(Default)]
    pub struct Holder {
        pub held: Option<WindowSlice>,
    }

    impl Holder {
        pub fn accept(&mut self, slice: WindowSlice) -> bool {
            if self
                .held
                .as_ref()
                .is_some_and(|h| h.version >= slice.version)
            {
                return false;
            }
            self.held = Some(slice);
            true
        }
    }

    impl WindowHost for Recorder {
        fn send_slice(&self, slice: &WindowSlice) {
            self.effects.borrow_mut().push(Effect::Sent(slice.clone()));
        }

        fn focus(&self, label: &str) {
            self.effects
                .borrow_mut()
                .push(Effect::Focused(label.to_owned()));
        }

        fn list_changed(&self, to: Vec<String>) {
            self.effects.borrow_mut().push(Effect::Listed(to));
        }
    }

    /// Slices and focus only: its windows exist, and it sends no event, makes or destroys
    /// no window and arms no timer.
    impl MoveHost for Recorder {
        fn send_event(&self, _: &str, _: &str, _: serde_json::Value) {}

        fn window_exists(&self, _: &str) -> bool {
            true
        }

        fn create_window(
            &self,
            _: &str,
            _: &crate::windows::placement::Placed,
        ) -> Result<(), String> {
            Ok(())
        }

        fn destroy_window(&self, _: &str) {}

        fn schedule(&self, _: u64, _: super::moves::MoveTimer) {}
    }
}

#[cfg(test)]
mod body_owner {
    use super::test_host::Recorder;
    use super::*;
    use crate::windows::item_key::TAB_ITEM_KIND;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Tab {
        team: String,
        path: String,
    }

    #[derive(Deserialize)]
    struct Row {
        name: String,
        tile: String,
        owners: BTreeMap<String, String>,
        owner: String,
    }

    #[derive(Deserialize)]
    struct Fixture {
        teams: HashMap<String, String>,
        tabs: HashMap<String, Tab>,
        rows: Vec<Row>,
    }

    fn fixture() -> (BodyFacts, Vec<Row>) {
        let f: Fixture = serde_json::from_str(include_str!("fixtures/body-owners.json"))
            .expect("fixture parses");
        let tabs = f.tabs.into_iter().map(|(tile, tab)| {
            let key = ItemKey {
                kind: TAB_ITEM_KIND.to_owned(),
                team: tab.team,
                id: tab.path,
            };
            (tile, key)
        });
        let facts = BodyFacts {
            teams: f.teams,
            tabs: tabs.collect(),
            terminal: None,
        };
        (facts, f.rows)
    }

    /// A registry whose satellites hold `owners`' keys.
    fn holding(host: &Recorder, owners: &BTreeMap<String, String>) -> WindowRegistry {
        let reg = WindowRegistry::new();
        let mut by_window: BTreeMap<&str, Vec<ItemKey>> = BTreeMap::new();
        for (canonical, label) in owners {
            let key = ItemKey::from_canonical(canonical).expect("a canonical key");
            by_window.entry(label).or_default().push(key);
        }
        for (label, items) in by_window {
            let seed = Seed {
                items,
                layout_ref: None,
                placement: None,
                shell: false,
                repo: None,
            };
            reg.locked()
                .add_seeded_satellite(host, label, seed)
                .unwrap();
        }
        reg
    }

    #[test]
    fn every_fixture_row_gives_the_frontend_s_owner() {
        let (facts, rows) = fixture();
        assert!(rows.len() >= 8, "{} rows", rows.len());
        for row in rows {
            let reg = holding(&Recorder::default(), &row.owners);
            assert_eq!(
                reg.locked().owner_of_body(&row.tile, &facts),
                row.owner,
                "row {}",
                row.name
            );
        }
    }

    #[test]
    fn the_holder_is_the_tile_s_own_key_when_nobody_holds_it() {
        let (facts, _) = fixture();
        let reg = WindowRegistry::new();
        let holder = reg.locked().body_holder("agent:acme:core/dev", &facts);
        assert_eq!(
            holder,
            ItemKey::for_tile("agent:acme:core/dev", &facts.teams)
        );
        assert_eq!(reg.locked().body_holder("tab_unknown", &facts), None);
    }

    #[test]
    fn a_renamed_team_s_tile_still_resolves_to_its_satellite() {
        let (facts, _) = fixture();
        let host = Recorder::default();
        let key = ItemKey::for_tile("agent:acme:core/dev", &facts.teams).unwrap();
        let owners = BTreeMap::from([(key.canonical(), "pane-2".to_owned())]);
        let reg = holding(&host, &owners);
        reg.rekey_team(&host, "acme:core", "acme:main", "core", "main")
            .unwrap();
        let locked = reg.locked();
        assert_eq!(
            locked.owner_of_body("agent:acme:main/dev", &facts),
            "pane-2"
        );
        assert_eq!(
            locked.owner_of_body("agent:acme:core/dev", &facts),
            MAIN_LABEL
        );
    }
}

#[cfg(test)]
mod slices {
    use super::test_host::{Holder, Recorder};
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};
    use tauri::Listener;

    fn with_satellites(labels: &[&str]) -> WindowRegistry {
        let reg = WindowRegistry::new();
        {
            let mut state = reg.lock();
            for l in labels {
                state.entries.insert(
                    (*l).to_owned(),
                    WindowEntry::new(l, WindowKind::Satellite, 0, true),
                );
            }
        }
        reg
    }

    #[test]
    fn main_exists_at_creation_with_version_one_and_no_items() {
        let reg = WindowRegistry::new();
        let slice = reg.get_slice(MAIN_LABEL, MAIN_LABEL).unwrap();
        assert_eq!(slice.kind, WindowKind::Main);
        assert_eq!(slice.version, 1);
        assert!(slice.items.is_empty());
        assert_eq!(slice.layout_ref, None);
        assert!(!slice.pending);
        assert_eq!(slice.owners, BTreeMap::new());
    }

    #[test]
    fn a_satellite_slice_carries_the_owner_map_too() {
        let reg = with_satellites(&["sat-1"]);
        assert_eq!(
            reg.get_slice("sat-1", "sat-1").unwrap().owners,
            BTreeMap::new()
        );
    }

    #[test]
    fn a_window_reads_only_its_own_slice_and_main_reads_any() {
        let reg = with_satellites(&["sat-1", "sat-2"]);
        assert!(reg.get_slice("sat-1", "sat-2").is_err());
        assert!(reg.get_slice("sat-1", MAIN_LABEL).is_err());
        assert!(reg.get_slice(MAIN_LABEL, "sat-2").is_ok());
        assert!(reg.get_slice(MAIN_LABEL, "nope").is_err());
    }

    #[test]
    fn every_change_bumps_the_version() {
        let host = Recorder::default();
        let reg = with_satellites(&["sat-1"]);
        reg.set_layout(&host, "sat-1", "sat-1", Some("grp_a".into()))
            .unwrap();
        reg.set_layout(&host, "sat-1", "sat-1", None).unwrap();
        assert_eq!(reg.get_slice("sat-1", "sat-1").unwrap().version, 3);
        assert_eq!(
            host.sent_to(),
            vec![("sat-1".into(), 2), ("sat-1".into(), 3)]
        );
    }

    #[test]
    fn a_no_op_change_bumps_nothing() {
        let host = Recorder::default();
        let reg = with_satellites(&["sat-1"]);
        reg.set_layout(&host, "sat-1", "sat-1", None).unwrap();
        reg.ready(&host, MAIN_LABEL).unwrap();
        assert!(host.sent_to().is_empty());
        assert_eq!(reg.get_slice("sat-1", "sat-1").unwrap().version, 1);
    }

    #[test]
    fn a_listener_that_mounts_late_pulls_then_readies() {
        let host = Recorder::default();
        let reg = with_satellites(&["sat-1"]);
        // A change lands before the window's listener exists: the emit is lost.
        reg.set_layout(&host, MAIN_LABEL, "sat-1", Some("grp_a".into()))
            .unwrap();
        let mut window = Holder::default();
        // Listener mounts, then pulls: the pull carries the change.
        assert!(window.accept(reg.get_slice("sat-1", "sat-1").unwrap()));
        assert_eq!(
            window.held.as_ref().unwrap().layout_ref.as_deref(),
            Some("grp_a")
        );
        host.clear();
        reg.ready(&host, "sat-1").unwrap();
        let [(label, version)] = host.sent_to().try_into().unwrap();
        assert_eq!(label, "sat-1");
        let ready = reg.get_slice("sat-1", "sat-1").unwrap();
        assert_eq!(ready.version, version);
        assert!(!ready.pending);
        assert!(window.accept(ready));
    }

    #[test]
    fn a_stale_emit_is_ignored() {
        let host = Recorder::default();
        let reg = with_satellites(&["sat-1"]);
        reg.set_layout(&host, "sat-1", "sat-1", Some("grp_a".into()))
            .unwrap();
        let stale = reg.get_slice("sat-1", "sat-1").unwrap();
        reg.set_layout(&host, "sat-1", "sat-1", Some("grp_b".into()))
            .unwrap();
        let mut window = Holder::default();
        assert!(window.accept(reg.get_slice("sat-1", "sat-1").unwrap()));
        assert!(!window.accept(stale));
        assert_eq!(window.held.unwrap().layout_ref.as_deref(), Some("grp_b"));
    }

    #[test]
    fn in_three_windows_one_change_emits_once_to_the_affected_label() {
        let host = Recorder::default();
        let reg = with_satellites(&["sat-1", "sat-2"]);
        reg.set_layout(&host, MAIN_LABEL, "sat-2", Some("grp_a".into()))
            .unwrap();
        assert_eq!(host.sent_to(), vec![("sat-2".into(), 2)]);
        for other in [MAIN_LABEL, "sat-1"] {
            assert_eq!(reg.get_slice(MAIN_LABEL, other).unwrap().version, 1);
        }
    }

    #[test]
    fn emit_to_reaches_only_the_affected_webview() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let reg = with_satellites(&["sat-1", "sat-2"]);
        let seen: Arc<StdMutex<Vec<(String, u64)>>> = Arc::default();
        for label in [MAIN_LABEL, "sat-1", "sat-2"] {
            let window =
                tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::default())
                    .build()
                    .unwrap();
            let seen = seen.clone();
            let me = label.to_owned();
            window.listen(SLICE_EVENT, move |event| {
                let v: serde_json::Value = serde_json::from_str(event.payload()).unwrap();
                assert_eq!(v["label"], me.as_str());
                seen.lock()
                    .unwrap()
                    .push((me.clone(), v["version"].as_u64().unwrap()));
            });
        }
        reg.set_layout(app.handle(), MAIN_LABEL, "sat-1", Some("grp_a".into()))
            .unwrap();
        assert_eq!(*seen.lock().unwrap(), vec![("sat-1".to_owned(), 2)]);
    }

    #[test]
    fn the_slice_serializes_in_camel_case() {
        let reg = WindowRegistry::new();
        let v = serde_json::to_value(reg.get_slice(MAIN_LABEL, MAIN_LABEL).unwrap()).unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "label": "main", "kind": "main", "number": 1, "version": 1, "layoutRef": null,
                "items": [], "pending": false, "owners": {}, "shown": true, "claimed": [],
                "shell": false, "repo": null, "shownIn": {}
            })
        );
    }

    fn all_windows() -> Vec<String> {
        vec![
            MAIN_LABEL.to_owned(),
            "sat-1".to_owned(),
            "sat-2".to_owned(),
        ]
    }

    fn two_ready(host: &Recorder) -> WindowRegistry {
        let reg = WindowRegistry::new();
        for l in ["sat-1", "sat-2"] {
            reg.add_satellite(host, l).unwrap();
            reg.ready(host, l).unwrap();
        }
        host.clear();
        reg
    }

    #[test]
    fn a_transfer_bumps_every_window_s_slice_with_the_new_map() {
        let host = Recorder::default();
        let reg = two_ready(&host);
        let key = ItemKey {
            kind: "tile".into(),
            team: "acme:core".into(),
            id: "agent:acme:core/dev".into(),
        };
        reg.reassign_item(&host, &key, "sat-1").unwrap();
        let sent: Vec<String> = host.sent_to().into_iter().map(|(l, _)| l).collect();
        assert_eq!(sent, all_windows());
        let map = BTreeMap::from([(key.canonical(), "sat-1".to_owned())]);
        for label in all_windows() {
            assert_eq!(
                reg.get_slice(&label, &label).unwrap().owners,
                map,
                "{label}"
            );
        }
    }

    #[test]
    fn an_add_tells_every_window_once() {
        let host = Recorder::default();
        let reg = two_ready(&host);
        reg.add_satellite(&host, "sat-3").unwrap();
        let mut to = all_windows();
        to.push("sat-3".to_owned());
        assert_eq!(host.listed(), vec![to]);
    }

    #[test]
    fn a_pending_window_turning_ready_tells_every_window_once() {
        let host = Recorder::default();
        let reg = WindowRegistry::new();
        reg.add_satellite(&host, "sat-1").unwrap();
        host.clear();
        reg.ready(&host, "sat-1").unwrap();
        reg.ready(&host, "sat-1").unwrap();
        assert_eq!(
            host.listed(),
            vec![vec![MAIN_LABEL.to_owned(), "sat-1".to_owned()]]
        );
    }

    #[test]
    fn a_remove_tells_every_window_left_once() {
        let host = Recorder::default();
        let reg = two_ready(&host);
        let mut locked = reg.locked();
        locked.remove_empty_satellite("sat-2").unwrap();
        locked.tell_list(&host);
        locked.tell_list(&host);
        assert_eq!(
            host.listed(),
            vec![vec![MAIN_LABEL.to_owned(), "sat-1".to_owned()]]
        );
    }
}

#[cfg(test)]
mod layout {
    use super::test_host::Recorder;
    use super::*;

    fn reg() -> WindowRegistry {
        let reg = WindowRegistry::new();
        {
            let mut state = reg.lock();
            for l in ["sat-1", "sat-2"] {
                state.entries.insert(
                    l.to_owned(),
                    WindowEntry::new(l, WindowKind::Satellite, 0, false),
                );
            }
        }
        reg
    }

    #[test]
    fn a_held_layout_focuses_its_owner_and_changes_nothing() {
        let host = Recorder::default();
        let reg = reg();
        reg.set_layout(&host, "sat-1", "sat-1", Some("grp_a".into()))
            .unwrap();
        host.clear();
        let outcome = reg
            .set_layout(&host, "sat-2", "sat-2", Some("grp_a".into()))
            .unwrap();
        assert_eq!(outcome.focused.as_deref(), Some("sat-1"));
        assert_eq!(host.focused(), vec!["sat-1".to_owned()]);
        assert!(host.sent_to().is_empty());
        let sat2 = reg.get_slice("sat-2", "sat-2").unwrap();
        assert_eq!((sat2.layout_ref, sat2.version), (None, 1));
    }

    #[test]
    fn re_setting_a_window_s_own_layout_is_not_a_clash() {
        let host = Recorder::default();
        let reg = reg();
        reg.set_layout(&host, "sat-1", "sat-1", Some("grp_a".into()))
            .unwrap();
        let again = reg
            .set_layout(&host, "sat-1", "sat-1", Some("grp_a".into()))
            .unwrap();
        assert_eq!(again.focused, None);
        assert!(host.focused().is_empty());
    }

    #[test]
    fn null_is_never_unique() {
        let host = Recorder::default();
        let reg = reg();
        for l in ["sat-1", "sat-2", MAIN_LABEL] {
            let out = reg.set_layout(&host, l, l, None).unwrap();
            assert_eq!(out.focused, None);
        }
        reg.set_layout(&host, "sat-1", "sat-1", Some("grp_a".into()))
            .unwrap();
        let out = reg.set_layout(&host, "sat-1", "sat-1", None).unwrap();
        assert_eq!(out.focused, None);
        assert_eq!(reg.get_slice("sat-1", "sat-1").unwrap().layout_ref, None);
        assert!(host.focused().is_empty());
    }

    #[test]
    fn a_satellite_cannot_set_another_window_s_layout() {
        let host = Recorder::default();
        let reg = reg();
        assert!(reg
            .set_layout(&host, "sat-1", "sat-2", Some("grp_a".into()))
            .is_err());
        assert!(reg
            .set_layout(&host, "sat-1", MAIN_LABEL, Some("grp_a".into()))
            .is_err());
        assert!(host.effects.borrow().is_empty());
    }

    #[test]
    fn main_may_set_any_window_s_layout() {
        let host = Recorder::default();
        let reg = reg();
        reg.set_layout(&host, MAIN_LABEL, "sat-2", Some("grp_a".into()))
            .unwrap();
        assert_eq!(
            reg.get_slice("sat-2", "sat-2")
                .unwrap()
                .layout_ref
                .as_deref(),
            Some("grp_a")
        );
    }

    #[test]
    fn an_unknown_window_is_refused() {
        let host = Recorder::default();
        let reg = reg();
        assert!(reg
            .set_layout(&host, MAIN_LABEL, "nope", Some("grp_a".into()))
            .is_err());
    }
}

#[cfg(test)]
mod owners {
    use super::test_host::{Effect, Holder, Recorder};
    use super::*;

    fn key(id: &str) -> ItemKey {
        ItemKey {
            kind: "tab".into(),
            team: "acme:docs".into(),
            id: id.into(),
        }
    }

    fn reg(host: &Recorder, labels: &[&str]) -> WindowRegistry {
        let reg = WindowRegistry::new();
        for l in labels {
            reg.add_satellite(host, l).unwrap();
            reg.ready(host, l).unwrap();
        }
        host.clear();
        reg
    }

    fn version(reg: &WindowRegistry, label: &str) -> u64 {
        reg.get_slice(MAIN_LABEL, label).unwrap().version
    }

    fn owners(reg: &WindowRegistry) -> BTreeMap<String, String> {
        reg.get_slice(MAIN_LABEL, MAIN_LABEL).unwrap().owners
    }

    #[test]
    fn main_owns_every_key_no_satellite_holds() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1"]);
        assert_eq!(reg.owner(&key("a.md")), MAIN_LABEL);
        reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap();
        assert_eq!(reg.owner(&key("a.md")), "sat-1");
        assert_eq!(reg.owner(&key("A.md")), MAIN_LABEL);
    }

    #[test]
    fn every_window_s_slice_carries_the_map() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1"]);
        reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap();
        assert_eq!(
            owners(&reg),
            BTreeMap::from([(key("a.md").canonical(), "sat-1".to_owned())])
        );
        for effect in host.effects.borrow().iter() {
            let Effect::Sent(slice) = effect else {
                continue;
            };
            assert_eq!(slice.owners, owners(&reg), "{slice:?}");
        }
        let sat = reg.get_slice("sat-1", "sat-1").unwrap();
        assert_eq!((sat.owners, sat.items), (owners(&reg), vec![key("a.md")]));
    }

    #[test]
    fn reassign_from_main_bumps_main_first_then_every_satellite() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1", "sat-2"]);
        assert!(reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap());
        assert_eq!(
            host.sent_to(),
            vec![
                (MAIN_LABEL.into(), 2),
                ("sat-1".into(), 3),
                ("sat-2".into(), 3)
            ]
        );
    }

    #[test]
    fn reassign_between_satellites_changes_only_the_map_in_main_and_bumps_every_window() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1", "sat-2", "sat-3"]);
        reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap();
        let before = reg.get_slice(MAIN_LABEL, MAIN_LABEL).unwrap();
        host.clear();
        assert!(reg.reassign_item(&host, &key("a.md"), "sat-2").unwrap());
        let after = reg.get_slice(MAIN_LABEL, MAIN_LABEL).unwrap();
        assert_eq!(after.version, before.version + 1);
        assert_eq!(
            (&after.items, &after.layout_ref, after.pending),
            (&before.items, &before.layout_ref, before.pending)
        );
        assert_eq!(after.owners[&key("a.md").canonical()], "sat-2");
        let sent: Vec<String> = host.sent_to().into_iter().map(|(l, _)| l).collect();
        assert_eq!(sent, vec![MAIN_LABEL, "sat-1", "sat-2", "sat-3"]);
        assert!(reg.get_slice("sat-1", "sat-1").unwrap().items.is_empty());
        assert_eq!(
            reg.get_slice("sat-2", "sat-2").unwrap().items,
            vec![key("a.md")]
        );
    }

    #[test]
    fn reassign_to_main_takes_the_key_out_of_every_satellite() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1", "sat-2"]);
        reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap();
        host.clear();
        assert!(reg.reassign_item(&host, &key("a.md"), MAIN_LABEL).unwrap());
        assert_eq!(reg.owner(&key("a.md")), MAIN_LABEL);
        assert!(owners(&reg).is_empty());
        let sent: Vec<String> = host.sent_to().into_iter().map(|(l, _)| l).collect();
        assert_eq!(sent, vec![MAIN_LABEL, "sat-1", "sat-2"]);
    }

    #[test]
    fn a_reassign_that_changes_nothing_sends_nothing() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1"]);
        assert!(!reg.reassign_item(&host, &key("a.md"), MAIN_LABEL).unwrap());
        reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap();
        host.clear();
        assert!(!reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap());
        assert!(host.sent_to().is_empty());
        assert!(reg.reassign_item(&host, &key("a.md"), "nope").is_err());
    }

    #[test]
    fn return_to_main_removes_the_key_from_its_satellite() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1", "sat-2"]);
        reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap();
        host.clear();
        assert!(reg.return_to_main(&host, &key("a.md")).unwrap());
        assert_eq!(reg.owner(&key("a.md")), MAIN_LABEL);
        let sent: Vec<String> = host.sent_to().into_iter().map(|(l, _)| l).collect();
        assert_eq!(sent, vec![MAIN_LABEL, "sat-1", "sat-2"]);
        assert!(!reg.return_to_main(&host, &key("a.md")).unwrap());
    }

    #[test]
    fn set_pending_bumps_only_its_own_window() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1", "sat-2"]);
        reg.set_pending(&host, "sat-1", true).unwrap();
        assert_eq!(host.sent_to(), vec![("sat-1".into(), 3)]);
        assert!(reg.get_slice("sat-1", "sat-1").unwrap().pending);
        host.clear();
        reg.set_pending(&host, "sat-1", true).unwrap();
        assert!(host.sent_to().is_empty());
    }

    #[test]
    fn add_satellite_creates_a_pending_entry_and_bumps_no_other_window() {
        let host = Recorder::default();
        let reg = reg(&host, &[]);
        let slice = reg.add_satellite(&host, "sat-1").unwrap();
        assert_eq!(slice.kind, WindowKind::Satellite);
        assert_eq!((slice.layout_ref, slice.pending), (None, true));
        assert!(slice.items.is_empty());
        assert_eq!(host.sent_to(), vec![("sat-1".into(), 1)]);
        assert_eq!(version(&reg, MAIN_LABEL), 1);
        assert!(reg.add_satellite(&host, "sat-1").is_err());
        assert!(reg.add_satellite(&host, MAIN_LABEL).is_err());
    }

    #[test]
    fn add_satellite_then_ready_leaves_it_not_pending() {
        let host = Recorder::default();
        let reg = reg(&host, &[]);
        reg.add_satellite(&host, "sat-1").unwrap();
        reg.ready(&host, "sat-1").unwrap();
        assert!(!reg.get_slice("sat-1", "sat-1").unwrap().pending);
    }

    #[test]
    fn a_stale_hydrate_pull_reply_is_ignored() {
        let host = Recorder::default();
        let reg = reg(&host, &["sat-1"]);
        // `main` pulls; the reply is still in flight when a reassignment pushes a newer map.
        let pulled = reg.get_slice(MAIN_LABEL, MAIN_LABEL).unwrap();
        reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap();
        let pushed = match host.effects.borrow().first() {
            Some(Effect::Sent(slice)) if slice.label == MAIN_LABEL => slice.clone(),
            other => panic!("main's map was not sent first: {other:?}"),
        };
        let mut main = Holder::default();
        assert!(main.accept(pushed));
        assert!(!main.accept(pulled));
        assert_eq!(main.held.unwrap().owners.len(), 1);
    }
}

#[cfg(test)]
mod accessors {
    use super::test_host::Recorder;
    use super::*;

    fn key(id: &str) -> ItemKey {
        ItemKey {
            kind: "tab".into(),
            team: "acme:docs".into(),
            id: id.into(),
        }
    }

    /// `main`, ready satellites `sat-1` (holds `a.md`) and `sat-3` (holds `b.md`), and a
    /// pending `sat-2` (holds `a.md`).
    fn reg(host: &Recorder) -> WindowRegistry {
        let reg = WindowRegistry::new();
        for l in ["sat-1", "sat-2", "sat-3"] {
            reg.add_satellite(host, l).unwrap();
            reg.ready(host, l).unwrap();
        }
        reg.reassign_item(host, &key("/repo/a.md"), "sat-1")
            .unwrap();
        reg.reassign_item(host, &key("/repo/b.md"), "sat-3")
            .unwrap();
        {
            let mut state = reg.lock();
            let sat2 = state.entries.get_mut("sat-2").unwrap();
            sat2.items.insert(key("/repo/a.md"));
            sat2.pending = true;
        }
        reg
    }

    #[test]
    fn satellites_holding_lists_ready_satellites_sorted_never_main_or_pending() {
        let host = Recorder::default();
        let reg = reg(&host);
        let locked = reg.locked();
        assert_eq!(
            locked.satellites_holding(|k| k.id.starts_with("/repo/")),
            vec!["sat-1".to_owned(), "sat-3".to_owned()]
        );
        assert_eq!(
            locked.satellites_holding(|k| k.id == "/repo/a.md"),
            vec!["sat-1".to_owned()]
        );
        assert!(locked.satellites_holding(|_| false).is_empty());
    }

    #[test]
    fn layout_ref_of_is_none_for_null_and_unknown_and_the_ref_when_held() {
        let host = Recorder::default();
        let reg = reg(&host);
        reg.set_layout(&host, MAIN_LABEL, "sat-3", Some("grp_a".into()))
            .unwrap();
        let locked = reg.locked();
        assert_eq!(locked.layout_ref_of("sat-1"), None);
        assert_eq!(locked.layout_ref_of("nope"), None);
        assert_eq!(locked.layout_ref_of("sat-3").as_deref(), Some("grp_a"));
    }

    #[test]
    fn layout_holder_names_the_window_holding_the_layout() {
        let host = Recorder::default();
        let reg = reg(&host);
        reg.set_layout(&host, MAIN_LABEL, "sat-3", Some("grp_a".into()))
            .unwrap();
        let locked = reg.locked();
        assert_eq!(locked.layout_holder("grp_a").as_deref(), Some("sat-3"));
        assert_eq!(locked.layout_holder("grp_b"), None);
    }

    fn shell_seed(layout: &str) -> Seed {
        Seed {
            items: vec![],
            layout_ref: Some(layout.into()),
            shell: true,
            repo: None,
            placement: None,
        }
    }

    fn shell_seed_on(layout: &str, repo: &str) -> Seed {
        Seed {
            repo: Some(repo.into()),
            ..shell_seed(layout)
        }
    }

    #[test]
    fn two_restored_windows_saved_with_one_layout_restore_it_in_the_first_only() {
        let host = Recorder::default();
        let reg = WindowRegistry::new();
        let mut locked = reg.locked();
        locked
            .add_seeded_satellite(&host, "sat-1", shell_seed("grp_a"))
            .unwrap();
        locked
            .add_seeded_satellite(&host, "sat-2", shell_seed("grp_a"))
            .unwrap();
        assert_eq!(locked.layout_ref_of("sat-1").as_deref(), Some("grp_a"));
        assert_eq!(locked.layout_ref_of("sat-2"), None);
        assert_eq!(locked.layout_holder("grp_a").as_deref(), Some("sat-1"));
    }

    #[test]
    fn two_restored_windows_with_one_layout_id_on_two_repos_both_keep_it() {
        let host = Recorder::default();
        let reg = WindowRegistry::new();
        let mut locked = reg.locked();
        locked
            .add_seeded_satellite(&host, "sat-1", shell_seed_on("grp_a", "org-a"))
            .unwrap();
        locked
            .add_seeded_satellite(&host, "sat-2", shell_seed_on("grp_a", "org-b"))
            .unwrap();
        locked
            .add_seeded_satellite(&host, "sat-3", shell_seed_on("grp_a", "org-a"))
            .unwrap();
        assert_eq!(locked.layout_ref_of("sat-1").as_deref(), Some("grp_a"));
        assert_eq!(locked.layout_ref_of("sat-2").as_deref(), Some("grp_a"));
        assert_eq!(locked.layout_ref_of("sat-3"), None);
    }

    #[test]
    fn a_layout_commit_is_refused_shown_while_a_third_window_shows_it_and_changes_nothing() {
        let host = Recorder::default();
        let reg = reg(&host);
        reg.set_layout(&host, MAIN_LABEL, "sat-3", Some("grp_a".into()))
            .unwrap();
        host.clear();
        let err = reg
            .locked()
            .commit_layout(&host, MAIN_LABEL, "sat-1", "acme", "grp_a")
            .unwrap_err();
        assert_eq!(err, moves::reason::SHOWN);
        let locked = reg.locked();
        assert_eq!(locked.layout_ref_of("sat-1"), None);
        assert_eq!(locked.layout_ref_of("sat-3").as_deref(), Some("grp_a"));
        assert!(host.sent_to().is_empty(), "no window was told of a change");
    }
}

#[cfg(test)]
mod focus {
    use super::test_host::Recorder;
    use super::*;

    fn key(id: &str) -> ItemKey {
        ItemKey {
            kind: "tab".into(),
            team: "acme:docs".into(),
            id: id.into(),
        }
    }

    #[test]
    fn focus_owner_focuses_the_satellite_that_holds_the_key() {
        let host = Recorder::default();
        let reg = WindowRegistry::new();
        reg.add_satellite(&host, "sat-1").unwrap();
        reg.reassign_item(&host, &key("a.md"), "sat-1").unwrap();
        host.clear();
        assert_eq!(
            reg.focus_owner(&host, &key("a.md")).as_deref(),
            Some("sat-1")
        );
        assert_eq!(host.focused(), vec!["sat-1".to_owned()]);
        assert!(host.sent_to().is_empty());
    }

    #[test]
    fn focus_owner_is_a_no_op_for_a_key_main_owns() {
        let host = Recorder::default();
        let reg = WindowRegistry::new();
        reg.add_satellite(&host, "sat-1").unwrap();
        host.clear();
        assert_eq!(reg.focus_owner(&host, &key("a.md")), None);
        assert!(host.effects.borrow().is_empty());
    }
}

#[cfg(test)]
mod remap {
    use super::test_host::Recorder;
    use super::*;
    use crate::windows::moves;
    use crate::windows::persist::bench::*;
    use crate::windows::persist::KillPoint;

    fn labels(host: &Recorder) -> Vec<String> {
        host.sent_to().into_iter().map(|(l, _)| l).collect()
    }

    #[test]
    fn a_satellite_key_is_rekeyed_and_persisted_in_one_transaction() {
        let sink = Fake::new("A");
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        let (reg, _) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        let host = Recorder::default();
        let n = sink.write_count();
        assert_eq!(
            reg.remap_item(&host, &a, &a2).unwrap(),
            RemapOutcome::Remapped
        );
        assert_eq!(reg.owner(&a2), "pane-1");
        assert_eq!(reg.owner(&a), MAIN_LABEL);
        assert_eq!(held(&sink.file(), "A")["pane-1"], vec![a2]);
        assert_eq!(
            sink.write_count(),
            n + 2,
            "one write: its .bak and the file"
        );
        assert_eq!(
            labels(&host),
            vec![MAIN_LABEL.to_owned(), "pane-1".to_owned()]
        );
        assert!(host.focused().is_empty());
    }

    #[test]
    fn a_main_owned_key_is_not_held_and_nothing_changes() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("b.md")])]);
        let host = Recorder::default();
        let n = sink.write_count();
        assert_eq!(
            reg.remap_item(&host, &tab("a.md"), &tab("a2.md")).unwrap(),
            RemapOutcome::NotHeld
        );
        assert_eq!(sink.write_count(), n);
        assert!(host.effects.borrow().is_empty());
    }

    #[test]
    fn a_rename_during_a_move_into_main_rewrites_the_pending_key_and_persists_it() {
        let sink = Fake::new("A");
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(&rec, &reg, "pane-1", &a, MAIN_LABEL, true)
        else {
            panic!("the move starts");
        };
        assert_eq!(
            reg.remap_item(&Recorder::default(), &a, &a2).unwrap(),
            RemapOutcome::Remapped
        );
        assert_eq!(reg.owner(&a2), "pane-1");
        assert_eq!(held(&sink.file(), "A")["pane-1"], vec![a2.clone()]);
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, "pane-1", &ack),
            moves::AckOutcome::Committed
        );
        assert_eq!(reg.owner(&a2), MAIN_LABEL);
        let returned = rec.returned();
        assert_eq!(returned.len(), 1);
        assert_eq!(
            returned[0]["items"],
            serde_json::json!([a2]),
            "main opens the new path"
        );
        assert!(!everywhere(&sink.file(), "A").contains(&a));
    }

    #[test]
    fn a_rename_during_a_move_into_a_new_window_commits_the_new_key_there() {
        let sink = Fake::new("A");
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        let moves::MoveStart::Started { move_id, target } =
            moves::move_item(&rec, &reg, "pane-1", &a, moves::NEW_WINDOW, true)
        else {
            panic!("the move starts");
        };
        assert_eq!(
            reg.remap_item(&Recorder::default(), &a, &a2).unwrap(),
            RemapOutcome::Remapped
        );
        let incoming = reg.get_slice(MAIN_LABEL, &target).unwrap().incoming;
        assert_eq!(incoming.map(|i| i.key), Some(a2.clone()));
        moves::window_ready(&rec, &reg, &target).unwrap();
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, "pane-1", &ack),
            moves::AckOutcome::Committed
        );
        assert_eq!(reg.owner(&a2), target);
        assert_eq!(held(&sink.file(), "A")[target.as_str()], vec![a2]);
        assert!(!everywhere(&sink.file(), "A").contains(&a));
    }

    #[test]
    fn a_rename_during_a_move_out_of_main_commits_the_new_key_in_the_target() {
        let sink = Fake::new("A");
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        let (reg, rec) = live(&sink, &[("pane-1", None, &[])]);
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(&rec, &reg, MAIN_LABEL, &a, "pane-1", true)
        else {
            panic!("the move starts");
        };
        assert_eq!(
            reg.remap_item(&Recorder::default(), &a, &a2).unwrap(),
            RemapOutcome::Remapped
        );
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, MAIN_LABEL, &ack),
            moves::AckOutcome::Committed
        );
        assert_eq!(reg.owner(&a2), "pane-1");
        assert_eq!(held(&sink.file(), "A")["pane-1"], vec![a2]);
        assert!(!everywhere(&sink.file(), "A").contains(&a));
    }

    #[test]
    fn a_rename_onto_a_held_key_during_a_move_out_of_main_ends_only_the_move() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        let (reg, rec) = live(
            &sink,
            &[("pane-1", None, &[]), ("pane-2", None, &[b.clone()])],
        );
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(&rec, &reg, MAIN_LABEL, &a, "pane-1", true)
        else {
            panic!("the move starts");
        };
        assert_eq!(
            reg.remap_item(&Recorder::default(), &a, &b).unwrap(),
            RemapOutcome::Collision {
                label: "pane-2".into()
            }
        );
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, MAIN_LABEL, &ack),
            moves::AckOutcome::Ignored
        );
        assert_eq!(reg.owner(&a), MAIN_LABEL);
        let file = sink.file();
        assert_eq!(everywhere(&file, "A"), vec![b.clone()]);
        assert_eq!(held(&file, "A")["pane-2"], vec![b]);
    }

    #[test]
    fn the_replies_are_camel_case() {
        let json = serde_json::to_value(RemapOutcome::Collision {
            label: "pane-2".into(),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({"status": "collision", "label": "pane-2"})
        );
        let json = serde_json::to_value(RemapOutcome::NotHeld).unwrap();
        assert_eq!(json, serde_json::json!({"status": "notHeld"}));
    }

    #[test]
    fn a_failed_write_changes_nothing_and_sends_no_slice() {
        let sink = Fake::new("A");
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        let (reg, _) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        *sink.fail_writes.lock().unwrap() = true;
        let host = Recorder::default();
        assert!(reg.remap_item(&host, &a, &a2).is_err());
        assert_eq!(reg.owner(&a), "pane-1");
        assert_eq!(reg.owner(&a2), MAIN_LABEL);
        assert_eq!(held(&sink.file(), "A")["pane-1"], vec![a]);
        assert!(host.effects.borrow().is_empty());
    }

    #[test]
    fn a_returning_entry_under_the_old_key_is_rewritten() {
        let sink = Fake::new("A");
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        sink.put_file(&file_of(
            3,
            serde_json::json!({ "A": section(&[("pane-1", None, &[a.clone()])], &[(3, a.clone())]) }),
        ));
        let (reg, _) = reg(&sink, &[("pane-1", None, &[a.clone()])]);
        let host = Recorder::default();
        assert_eq!(
            reg.remap_item(&host, &a, &a2).unwrap(),
            RemapOutcome::Remapped
        );
        let file = sink.file();
        assert_eq!(returning(&file, "A"), vec![a2.clone()]);
        assert_eq!(seqs(&file, "A"), vec![3], "the seq stays");
        assert_eq!(held(&file, "A")["pane-1"], vec![a2]);
    }

    #[test]
    fn a_kill_during_the_remap_write_boots_with_the_old_key_or_the_new() {
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        kill_rows(
            || {
                let sink = Fake::new("A");
                let made = live(&sink, &[("pane-1", None, &[a.clone()])]);
                (sink, made)
            },
            |(reg, _): &(WindowRegistry, Rec)| {
                let _ = reg.remap_item(&Recorder::default(), &a, &a2);
            },
            |point, sink| {
                let sink = sink.reboot("A");
                let (_, rec, _) = launch(&sink);
                let expected = if point == KillPoint::AfterRename {
                    a2.clone()
                } else {
                    a.clone()
                };
                assert_eq!(boot_sent(&rec), vec![expected], "{point:?}");
            },
        );
    }

    #[test]
    fn with_no_principal_nothing_is_written_and_the_rekey_stands() {
        let sink = Fake::new("A");
        let (a, a2) = (tab("a.md"), tab("a2.md"));
        let (reg, _) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        *sink.principal.lock().unwrap() = None;
        let n = sink.write_count();
        let host = Recorder::default();
        assert_eq!(
            reg.remap_item(&host, &a, &a2).unwrap(),
            RemapOutcome::Remapped
        );
        assert_eq!(sink.write_count(), n);
        assert_eq!(reg.owner(&a2), "pane-1");
        assert_eq!(
            labels(&host),
            vec![MAIN_LABEL.to_owned(), "pane-1".to_owned()]
        );
    }

    #[test]
    fn a_new_key_another_satellite_holds_closes_the_remapped_item_and_focuses_the_holder() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        let (reg, _) = live(
            &sink,
            &[
                ("pane-1", None, &[a.clone()]),
                ("pane-2", None, &[b.clone()]),
            ],
        );
        let host = Recorder::default();
        assert_eq!(
            reg.remap_item(&host, &a, &b).unwrap(),
            RemapOutcome::Collision {
                label: "pane-2".into()
            }
        );
        assert_eq!(reg.owner(&a), MAIN_LABEL);
        assert_eq!(reg.owner(&b), "pane-2");
        assert!(
            reg.locked().has_window("pane-1"),
            "the emptied satellite stays"
        );
        let file = sink.file();
        assert!(!everywhere(&file, "A").contains(&a));
        assert_eq!(held(&file, "A")["pane-2"], vec![b]);
        assert_eq!(host.focused(), vec!["pane-2".to_owned()]);
        assert!(!reg.is_locked());
    }
}

#[cfg(test)]
mod close_item {
    use super::test_host::Recorder;
    use super::*;
    use crate::windows::moves;
    use crate::windows::persist::bench::*;

    #[test]
    fn main_closes_a_satellite_item_and_drops_it_from_the_file() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, _) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        let host = Recorder::default();
        assert!(reg.close_item(&host, MAIN_LABEL, &a).unwrap());
        assert_eq!(reg.owner(&a), MAIN_LABEL);
        assert!(
            reg.locked().has_window("pane-1"),
            "the satellite stays open"
        );
        assert!(!everywhere(&sink.file(), "A").contains(&a));
        let labels: Vec<String> = host.sent_to().into_iter().map(|(l, _)| l).collect();
        assert_eq!(labels, vec![MAIN_LABEL.to_owned(), "pane-1".to_owned()]);
        let slice = reg.get_slice(MAIN_LABEL, "pane-1").unwrap();
        assert!(
            slice.items.is_empty(),
            "the slice shows the empty placeholder"
        );
    }

    #[test]
    fn the_owner_may_close_its_own_item() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, _) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        assert!(reg.close_item(&Recorder::default(), "pane-1", &a).unwrap());
        assert_eq!(reg.owner(&a), MAIN_LABEL);
    }

    #[test]
    fn a_third_window_is_refused_and_nothing_changes() {
        let sink = Fake::new("A");
        let (a, b) = (tab("a.md"), tab("b.md"));
        let (reg, _) = live(
            &sink,
            &[("pane-1", None, &[a.clone()]), ("pane-2", None, &[b])],
        );
        let host = Recorder::default();
        let n = sink.write_count();
        assert!(reg.close_item(&host, "pane-2", &a).is_err());
        assert_eq!(reg.owner(&a), "pane-1");
        assert_eq!(sink.write_count(), n);
        assert!(host.effects.borrow().is_empty());
    }

    #[test]
    fn a_failed_write_closes_nothing() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, _) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        *sink.fail_writes.lock().unwrap() = true;
        let host = Recorder::default();
        assert!(reg.close_item(&host, MAIN_LABEL, &a).is_err());
        assert_eq!(reg.owner(&a), "pane-1");
        assert!(host.effects.borrow().is_empty());
    }

    #[test]
    fn a_close_during_a_move_into_main_drops_the_move_so_its_commit_adds_nothing() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(&rec, &reg, "pane-1", &a, MAIN_LABEL, true)
        else {
            panic!("the move starts");
        };
        assert!(reg.close_item(&rec, MAIN_LABEL, &a).unwrap());
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, "pane-1", &ack),
            moves::AckOutcome::Ignored
        );
        assert!(
            <[serde_json::Value]>::is_empty(&rec.returned()),
            "main gets nothing back"
        );
        assert!(!everywhere(&sink.file(), "A").contains(&a));
    }

    #[test]
    fn a_close_during_a_move_into_a_new_window_drops_the_move_and_its_window() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[a.clone()])]);
        let moves::MoveStart::Started { move_id, target } =
            moves::move_item(&rec, &reg, "pane-1", &a, moves::NEW_WINDOW, true)
        else {
            panic!("the move starts");
        };
        assert!(reg.close_item(&rec, MAIN_LABEL, &a).unwrap());
        assert!(!reg.locked().has_window(&target));
        assert!(rec.fx.borrow().contains(&Fx::Destroyed(target.clone())));
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, "pane-1", &ack),
            moves::AckOutcome::Ignored
        );
        assert_eq!(reg.owner(&a), MAIN_LABEL);
        assert!(!everywhere(&sink.file(), "A").contains(&a));
    }

    #[test]
    fn a_close_during_a_move_out_of_main_drops_the_move_so_the_target_gets_nothing() {
        let sink = Fake::new("A");
        let a = tab("a.md");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[])]);
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(&rec, &reg, MAIN_LABEL, &a, "pane-1", true)
        else {
            panic!("the move starts");
        };
        assert!(!reg.close_item(&rec, MAIN_LABEL, &a).unwrap());
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, MAIN_LABEL, &ack),
            moves::AckOutcome::Ignored
        );
        assert_eq!(reg.owner(&a), MAIN_LABEL);
        assert!(!everywhere(&sink.file(), "A").contains(&a));
    }

    #[test]
    fn a_main_owned_key_closes_nothing() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[tab("b.md")])]);
        let host = Recorder::default();
        let n = sink.write_count();
        assert!(!reg.close_item(&host, MAIN_LABEL, &tab("a.md")).unwrap());
        assert_eq!(sink.write_count(), n);
        assert!(host.effects.borrow().is_empty());
    }
}

#[cfg(test)]
mod rekey {
    use super::test_host::Recorder;
    use super::*;
    use crate::windows::moves;
    use crate::windows::persist::bench::*;

    fn of(kind: &str, team: &str, id: &str) -> ItemKey {
        ItemKey {
            kind: kind.into(),
            team: team.into(),
            id: id.into(),
        }
    }

    fn old_tab() -> ItemKey {
        of("tab", "acme:old", "/r/acme/old/content/a.md")
    }

    fn new_tab() -> ItemKey {
        of("tab", "acme:new", "/r/acme/new/content/a.md")
    }

    fn rename(reg: &WindowRegistry, host: &impl WindowHost) -> Result<WindowSlice, String> {
        reg.rekey_team(host, "acme:old", "acme:new", "old", "new")
    }

    #[test]
    fn a_tab_and_a_tile_of_the_team_take_the_new_team_and_another_team_is_untouched() {
        let sink = Fake::new("A");
        let tile = of("tile", "acme:old", "agent:old/lead");
        let other = of("tab", "acme:other", "/r/acme/old/content/a.md");
        let (reg, _) = live(
            &sink,
            &[
                ("pane-1", None, &[old_tab(), tile.clone()]),
                ("pane-2", None, &[other.clone()]),
            ],
        );
        let host = Recorder::default();
        rename(&reg, &host).unwrap();
        let new_tile = of("tile", "acme:new", "agent:new/lead");
        assert_eq!(reg.owner(&new_tab()), "pane-1");
        assert_eq!(reg.owner(&new_tile), "pane-1");
        assert_eq!(reg.owner(&old_tab()), MAIN_LABEL);
        assert_eq!(reg.owner(&tile), MAIN_LABEL);
        assert_eq!(reg.owner(&other), "pane-2", "another team keeps its key");
        let file = sink.file();
        let mut saved = held(&file, "A")["pane-1"].clone();
        saved.sort();
        let mut expected = vec![new_tab(), new_tile];
        expected.sort();
        assert_eq!(saved, expected);
        assert_eq!(held(&file, "A")["pane-2"], vec![other]);
        let labels: Vec<String> = host.sent_to().into_iter().map(|(l, _)| l).collect();
        assert_eq!(labels, vec![MAIN_LABEL, "pane-1", "pane-2"]);
    }

    #[test]
    fn main_s_new_map_is_sent_before_the_reply_and_the_reply_is_that_slice() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[old_tab()])]);
        let host = Recorder::default();
        let reply = rename(&reg, &host).unwrap();
        let sent = host.effects.borrow();
        let Some(test_host::Effect::Sent(first)) = sent.first() else {
            panic!("a slice was sent: {sent:?}");
        };
        assert_eq!(first.label, MAIN_LABEL);
        assert_eq!(*first, reply);
        let owners = reply.owners;
        assert_eq!(
            owners.get(&new_tab().canonical()).map(String::as_str),
            Some("pane-1")
        );
        assert!(!owners.contains_key(&old_tab().canonical()));
    }

    #[test]
    fn a_key_in_a_pending_move_commits_under_the_new_key() {
        let sink = Fake::new("A");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[old_tab()])]);
        let moves::MoveStart::Started { move_id, .. } =
            moves::move_item(&rec, &reg, "pane-1", &old_tab(), MAIN_LABEL, true)
        else {
            panic!("the move starts");
        };
        rename(&reg, &Recorder::default()).unwrap();
        rec.clear();
        let ack = moves::HandOffAck {
            move_id,
            ok: true,
            reason: None,
        };
        assert_eq!(
            moves::hand_off_ack(&rec, &reg, "pane-1", &ack),
            moves::AckOutcome::Committed
        );
        assert_eq!(reg.owner(&new_tab()), MAIN_LABEL);
        assert!(reg.locked().items_held_by("pane-1").is_empty());
        let returned = rec.returned();
        assert_eq!(returned.len(), 1, "{returned:?}");
        assert_eq!(returned[0]["items"], serde_json::json!([new_tab()]));
        assert_eq!(returning(&sink.file(), "A"), vec![new_tab()]);
    }

    #[test]
    fn a_pending_target_s_incoming_key_is_rewritten() {
        let sink = Fake::new("A");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[old_tab()])]);
        let moves::MoveStart::Started { target, .. } =
            moves::move_item(&rec, &reg, "pane-1", &old_tab(), moves::NEW_WINDOW, true)
        else {
            panic!("the move starts");
        };
        rename(&reg, &Recorder::default()).unwrap();
        let slice = reg.get_slice(MAIN_LABEL, &target).unwrap();
        assert_eq!(slice.incoming.map(|i| i.key), Some(new_tab()));
    }

    #[test]
    fn return_to_main_gives_back_the_new_key() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[old_tab()])]);
        let host = Recorder::default();
        rename(&reg, &host).unwrap();
        assert!(reg.return_to_main(&host, &new_tab()).unwrap());
        assert!(!reg.return_to_main(&host, &old_tab()).unwrap());
    }

    #[test]
    fn a_failed_write_leaves_the_keys_and_sends_nothing() {
        let sink = Fake::new("A");
        let (reg, _) = live(&sink, &[("pane-1", None, &[old_tab()])]);
        *sink.fail_writes.lock().unwrap() = true;
        let host = Recorder::default();
        assert!(rename(&reg, &host).is_err());
        assert_eq!(reg.owner(&old_tab()), "pane-1");
        assert_eq!(held(&sink.file(), "A")["pane-1"], vec![old_tab()]);
        assert!(host.effects.borrow().is_empty());
    }

    #[test]
    fn a_team_no_satellite_holds_changes_nothing_and_still_replies_with_main_s_slice() {
        let sink = Fake::new("A");
        let other = of("tab", "acme:other", "/r/acme/other/content/a.md");
        let (reg, _) = live(&sink, &[("pane-1", None, &[other])]);
        let host = Recorder::default();
        let n = sink.write_count();
        let reply = rename(&reg, &host).unwrap();
        assert_eq!(reply.label, MAIN_LABEL);
        assert_eq!(sink.write_count(), n);
        assert!(host.effects.borrow().is_empty());
    }
}

#[cfg(test)]
mod team_removed {
    use super::*;
    use crate::windows::persist::bench::*;

    fn of(kind: &str, team: &str, id: &str) -> ItemKey {
        ItemKey {
            kind: kind.into(),
            team: team.into(),
            id: id.into(),
        }
    }

    fn docs_tab() -> ItemKey {
        of("tab", "acme:docs", "/r/acme/docs/content/a.md")
    }

    fn docs_tile() -> ItemKey {
        of("tile", "acme:docs", "agent:docs/lead")
    }

    fn general_tab() -> ItemKey {
        of("tab", "acme:general", "/r/acme/general/content/a.md")
    }

    #[test]
    fn the_team_s_tab_and_tile_return_as_removed_team_and_another_team_s_key_stays() {
        let sink = Fake::new("A");
        let (reg, rec) = live(
            &sink,
            &[("pane-1", None, &[docs_tab(), docs_tile(), general_tab()])],
        );
        let returned = reg.team_removed(&rec, &["acme:docs".to_owned()]);
        let mut expected = vec![docs_tab(), docs_tile()];
        expected.sort();
        assert_eq!(returned, expected);
        assert_eq!(reg.owner(&docs_tab()), MAIN_LABEL);
        assert_eq!(reg.owner(&docs_tile()), MAIN_LABEL);
        assert_eq!(reg.owner(&general_tab()), "pane-1");
        assert!(
            reg.locked().has_window("pane-1"),
            "the satellite stays open"
        );
        let events = rec.returned();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0]["reason"], "removed_team");
        assert_eq!(events[0]["items"], serde_json::json!(expected));
    }

    #[test]
    fn keys_in_two_satellites_return_in_one_event() {
        let sink = Fake::new("A");
        let (reg, rec) = live(
            &sink,
            &[
                ("pane-1", None, &[docs_tab()]),
                ("pane-2", None, &[docs_tile()]),
            ],
        );
        assert_eq!(reg.team_removed(&rec, &["acme:docs".to_owned()]).len(), 2);
        assert_eq!(rec.returned().len(), 1);
    }

    #[test]
    fn a_team_no_satellite_holds_sends_nothing() {
        let sink = Fake::new("A");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[general_tab()])]);
        assert!(reg.team_removed(&rec, &["acme:docs".to_owned()]).is_empty());
        assert!(rec.returned().is_empty());
        assert_eq!(reg.owner(&general_tab()), "pane-1");
    }

    #[test]
    fn a_detached_org_returns_every_team_s_keys_once_and_no_other_org_s() {
        let sink = Fake::new("A");
        let other_org = of("tab", "acme2:docs", "/r/acme2/docs/content/a.md");
        let (reg, rec) = live(
            &sink,
            &[
                ("pane-1", None, &[docs_tab(), general_tab()]),
                ("pane-2", None, &[other_org.clone()]),
            ],
        );
        let mut expected = vec![docs_tab(), general_tab()];
        expected.sort();
        assert_eq!(reg.team_removed_in_org(&rec, "acme"), expected);
        assert_eq!(reg.owner(&other_org), "pane-2");
        assert!(reg.team_removed_in_org(&rec, "acme").is_empty(), "once");
        let events = rec.returned();
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0]["reason"], "removed_team");
    }

    #[test]
    fn a_returned_key_is_journaled_for_main_to_confirm() {
        let sink = Fake::new("A");
        let (reg, rec) = live(&sink, &[("pane-1", None, &[docs_tab()])]);
        reg.team_removed(&rec, &["acme:docs".to_owned()]);
        assert_eq!(returning(&sink.file(), "A"), vec![docs_tab()]);
        assert!(rec.returned()[0]["seqs"][0].is_u64());
    }

    /// The command and the MCP tool share one detach, which returns the org's keys after the
    /// detach succeeds and before the attachments-changed event.
    #[test]
    fn the_shared_detach_returns_the_org_s_keys_for_the_command_and_the_mcp_tool() {
        let detach = include_str!("../commands/context_attachments.rs");
        let body = &detach[detach
            .find("pub async fn detach_context_repository")
            .expect("the shared detach")..];
        let body = &body[..body.find("\n}\n").expect("its end")];
        let after_detach = body
            .find("context_attachments::detach(")
            .expect("the detach");
        let returns = body
            .find("team_removed_in_org(")
            .expect("the return of the org's keys");
        let changed = body
            .find("CONTEXT_ATTACHMENTS_CHANGED_EVENT")
            .expect("the attachments-changed event");
        assert!(after_detach < returns && returns < changed);
        let mcp = include_str!("../mcp/handler.rs");
        assert!(mcp.contains("commands::context_attachments::detach_context_repository("));
    }
}

#[cfg(test)]
#[path = "registry_shell_tests.rs"]
mod shell;

#[cfg(test)]
#[path = "registry_window_state_tests.rs"]
mod window_state;

#[cfg(test)]
#[path = "registry_repo_tests.rs"]
mod repo;
