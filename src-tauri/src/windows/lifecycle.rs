// SPDX-License-Identifier: MIT
//! The windows' lifecycle: closing `main`, showing it again, closing a satellite, the profile
//! switch and the quit flush.
//!
//! Closing `main` hides it while a satellite is open, so the satellites' items keep a window to
//! return to; with none open it backgrounds or quits as before ([`main_close_action`]). A quit
//! with satellites open first asks each one for unsaved edits ([`main_close_check`]). A
//! satellite's close asks it the same, then returns its items as `close` ([`close_satellite`]);
//! a window that is destroyed without that returns them as `crash` ([`window_destroyed`]). The
//! last satellite to go from a hidden `main` backgrounds the app ([`on_satellite_removed`]).
//! The profile switch returns every satellite's items in one transaction under a `Switch`
//! freeze ([`return_all`]); the quit flush waits for every window's ack ([`quit_flush`]).
//!
//! A return check is one round per window: the window answers `dirty` or clean through
//! `window_return_check_ack`, and no answer within the wait counts as unresponsive. No lock is
//! held across a wait, and windows are destroyed only once the registry's lock is released.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tauri::{Manager, Runtime};
use tokio::sync::oneshot;

use crate::commands::background_mode::{CloseAction, BACKGROUND_MODE_ENTERED_EVENT};

use super::item_key::ItemKey;
use super::label::{is_main, MAIN_LABEL};
use super::moves::{self, MoveHost};
use super::persist;
use super::registry::{Frozen, Locked, WindowHost, WindowRegistry, WindowSlice};
use super::returns::{return_and_remove_locked, return_by_kind_locked, ReturnReason};

/// To a satellite: say whether it holds an unsaved edit, and if not, save what it shows.
pub const RETURN_CHECK_EVENT: &str = "window:return-check";

/// To a satellite asked by [`RETURN_CHECK_EVENT`]: the round ended without closing it.
pub const RETURN_CHECK_CANCEL_EVENT: &str = "window:return-check-cancel";

/// To `main`: its close did not quit, because a satellite is mid-round (`{reason: "busy"}`).
pub const QUIT_REFUSED_EVENT: &str = "window:quit-refused";

/// What closing `main` does now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MainClose {
    /// No satellite is open: background as before (hide `main` and the app).
    Default,
    /// A satellite is open: hide `main` only, so its items have a window to return to.
    HideMain,
    /// No satellite is open: quit.
    Quit,
    /// Quit once no satellite holds an unsaved edit ([`main_close_check`]).
    CheckThenQuit,
}

/// The close of `main` for `action` with `satellites` open.
pub fn main_close_action(satellites: usize, action: CloseAction) -> MainClose {
    match (satellites, action) {
        (0, CloseAction::Background) => MainClose::Default,
        (_, CloseAction::Background) => MainClose::HideMain,
        (0, CloseAction::Quit) => MainClose::Quit,
        (_, CloseAction::Quit) => MainClose::CheckThenQuit,
    }
}

/// The satellites the registry holds, pending ones included.
pub fn satellite_count(registry: &WindowRegistry) -> usize {
    satellite_labels(registry).len()
}

fn satellite_labels(registry: &WindowRegistry) -> Vec<String> {
    let labels = Locked::window_labels(&WindowRegistry::locked(registry));
    Iterator::collect(labels.into_iter().filter(|l| !is_main(l)))
}

/// [`main_close_action`] for the registry's satellites now.
pub fn main_close_decision(registry: &WindowRegistry, action: CloseAction) -> MainClose {
    main_close_action(satellite_count(registry), action)
}

/// What closing `main` does on this OS now: background where the capability is on and the
/// window can be brought back (`background_mode::close_action`), else quit.
pub fn current_close_action() -> CloseAction {
    #[cfg(cap_background_on_close)]
    {
        use crate::commands::background_mode::{close_action, quit_on_close, Restore};
        let tray_visible = crate::commands::terminal_server_tray::tray_visible();
        close_action(quit_on_close(), tray_visible, Restore::current())
    }
    #[cfg(not(cap_background_on_close))]
    {
        CloseAction::Quit
    }
}

/// Whether the app backgrounds: no satellite is left and `main` is hidden.
pub fn enters_background(left: usize, main_hidden: bool) -> bool {
    left == 0 && main_hidden
}

/// What the lifecycle does to the app and `main`, beyond a move's effects.
pub trait LifecycleHost: MoveHost {
    fn main_hidden(&self) -> bool;
    fn hide_main(&self);
    /// Shows and focuses `main`.
    fn show_main_window(&self);
    /// Shows or hides the whole app (macOS; nothing elsewhere).
    fn set_app_visible(&self, visible: bool);
    fn exit(&self);
}

impl<R: Runtime> LifecycleHost for tauri::AppHandle<R> {
    fn main_hidden(&self) -> bool {
        super::main_window(self).is_some_and(|w| !w.is_visible().unwrap_or(true))
    }

    fn hide_main(&self) {
        if let Some(window) = super::main_window(self) {
            if let Err(e) = super::shown::hide(&window) {
                log::warn!(target: "windows", "hide main failed: {e}");
            }
        }
    }

    fn show_main_window(&self) {
        match super::main_window(self) {
            Some(window) => {
                let _ = super::shown::show(&window);
                let _ = window.set_focus();
            }
            None => log::warn!(target: "system", "no 'main' window to show"),
        }
    }

    fn set_app_visible(&self, visible: bool) {
        crate::set_app_visible(self, visible);
    }

    fn exit(&self) {
        tauri::AppHandle::exit(self, 0);
    }
}

/// Applies `decision` to a close of `main`. Returns whether the close is prevented.
pub fn on_main_close(host: &impl LifecycleHost, decision: MainClose) -> bool {
    match decision {
        MainClose::Default => {
            host.hide_main();
            // Off-screen and App-Nap-eligible; the MCP socket stays responsive.
            host.set_app_visible(false);
            // One-time explainer: the frontend shows it once as a toast.
            MoveHost::send_event(host, MAIN_LABEL, BACKGROUND_MODE_ENTERED_EVENT, Value::Null);
            true
        }
        MainClose::HideMain => {
            host.hide_main();
            true
        }
        MainClose::Quit => {
            // On macOS closing the last window does not quit, so exit explicitly:
            // `ExitRequested` runs the teardown.
            host.exit();
            false
        }
        MainClose::CheckThenQuit => true,
    }
}

/// `main`'s close arm: decides, applies, and for [`MainClose::CheckThenQuit`] runs the check
/// off the event loop. Returns whether the close is prevented.
pub fn main_close_requested<R: Runtime>(app: &tauri::AppHandle<R>, action: CloseAction) -> bool {
    let decision = main_close_decision(&app.state::<WindowRegistry>(), action);
    if decision == MainClose::CheckThenQuit {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let registry = app.state::<WindowRegistry>();
            let life = app.state::<Lifecycle>();
            main_close_check(&app, &registry, &life, moves::HAND_OFF_MS).await;
        });
    }
    on_main_close(app, decision)
}

/// Shows the app, then `main`: the one way back to a hidden `main` (the Dock, the tray, the
/// View menu).
pub fn show_main(host: &impl LifecycleHost) {
    host.set_app_visible(true);
    host.show_main_window();
}

/// A satellite went: with none left and `main` hidden, the app backgrounds and says so once.
pub fn on_satellite_removed(host: &impl LifecycleHost, registry: &WindowRegistry) {
    if enters_background(satellite_count(registry), host.main_hidden()) {
        host.set_app_visible(false);
        MoveHost::send_event(host, MAIN_LABEL, BACKGROUND_MODE_ENTERED_EVENT, Value::Null);
    }
}

// ── Return checks ────────────────────────────────────────────────────────────────────────

/// Why a window is asked for unsaved edits; on the wire as `reason`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RoundReason {
    Close,
    MainClose,
    ProfileSwitch,
    RepoRemoved,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Clean,
    Dirty,
    Silent,
}

struct Round {
    id: u64,
    answer: Option<oneshot::Sender<bool>>,
}

#[derive(Default)]
struct Rounds {
    next: u64,
    by_label: BTreeMap<String, Round>,
}

struct QuitWait {
    owed: BTreeSet<String>,
    done: Option<oneshot::Sender<()>>,
}

/// Tauri managed state: the return-check round of each window, and the quit flush's wait.
#[derive(Default)]
pub struct Lifecycle {
    rounds: Mutex<Rounds>,
    quit: Mutex<Option<QuitWait>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|p| p.into_inner())
}

/// One window's round: its id, and the answer it waits on.
struct Asked {
    label: String,
    id: u64,
    answer: oneshot::Receiver<bool>,
}

/// Starts a round on `label` and asks it. `None` when a round on it is already running.
fn begin_round(
    host: &impl MoveHost,
    life: &Lifecycle,
    label: &str,
    reason: RoundReason,
) -> Option<Asked> {
    let (send, answer) = oneshot::channel();
    let id = {
        let mut rounds = lock(&life.rounds);
        if rounds.by_label.contains_key(label) {
            return None;
        }
        rounds.next += 1;
        let id = rounds.next;
        let round = Round {
            id,
            answer: Some(send),
        };
        rounds.by_label.insert(label.to_owned(), round);
        id
    };
    MoveHost::send_event(
        host,
        label,
        RETURN_CHECK_EVENT,
        serde_json::json!({ "reason": reason, "budgetMs": moves::FLUSH_ACK_MS }),
    );
    Some(Asked {
        label: label.to_owned(),
        id,
        answer,
    })
}

impl Lifecycle {
    /// Whether `label` is in a close round now.
    pub fn in_round(&self, label: &str) -> bool {
        lock(&self.rounds).by_label.contains_key(label)
    }
}

fn end_round(life: &Lifecycle, label: &str, id: u64) {
    let mut rounds = lock(&life.rounds);
    if rounds.by_label.get(label).is_some_and(|r| r.id == id) {
        rounds.by_label.remove(label);
    }
}

/// `caller`'s answer to its return check. `false` for a window with no round waiting, or one
/// that already answered.
pub fn return_check_ack(life: &Lifecycle, caller: &str, dirty: bool) -> bool {
    let sender = lock(&life.rounds)
        .by_label
        .get_mut(caller)
        .and_then(|r| r.answer.take());
    sender.is_some_and(|s| s.send(dirty).is_ok())
}

/// Every asked window's answer within one shared `wait`; each round then ends.
async fn answers(life: &Lifecycle, asked: Vec<Asked>, wait: u64) -> Vec<(String, Outcome)> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(wait);
    let mut outcomes = Vec::new();
    for Asked { label, id, answer } in asked {
        let outcome = match tokio::time::timeout_at(deadline, answer).await {
            Ok(Ok(true)) => Outcome::Dirty,
            Ok(Ok(false)) => Outcome::Clean,
            _ => Outcome::Silent,
        };
        end_round(life, &label, id);
        outcomes.push((label, outcome));
    }
    outcomes
}

fn cancel<'a>(host: &impl MoveHost, labels: impl IntoIterator<Item = &'a String>) {
    for label in labels {
        MoveHost::send_event(host, label, RETURN_CHECK_CANCEL_EVENT, Value::Null);
    }
}

/// Asks every one of `labels` for unsaved edits at once and waits for the answers. `Err` with
/// the first label already in a round (its own close, say): nothing after it is asked, the
/// rounds begun end, and only those windows hear the cancel, never the busy one.
async fn ask_all(
    host: &impl MoveHost,
    life: &Lifecycle,
    labels: &[String],
    reason: RoundReason,
    wait: u64,
) -> Result<Vec<(String, Outcome)>, String> {
    let mut asked = Vec::new();
    for label in labels {
        match begin_round(host, life, label, reason) {
            Some(round) => asked.push(round),
            None => {
                for round in &asked {
                    end_round(life, &round.label, round.id);
                }
                cancel(host, asked.iter().map(|r| &r.label));
                return Err(label.clone());
            }
        }
    }
    Ok(answers(life, asked, wait).await)
}

/// The first window in `outcomes` that answered `outcome`.
fn first(outcomes: &[(String, Outcome)], outcome: Outcome) -> Option<String> {
    Iterator::find(&mut outcomes.iter(), |(_, o)| *o == outcome).map(|(label, _)| label.clone())
}

fn quit_frozen(registry: &WindowRegistry) -> bool {
    Locked::frozen(&WindowRegistry::locked(registry)) == Some(Frozen::Quit)
}

// ── Closing ──────────────────────────────────────────────────────────────────────────────

/// What a quit from `main`'s close did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MainCloseCheck {
    Exited,
    /// `label` holds an unsaved edit: nothing quit, and it is focused.
    Refused {
        label: String,
    },
    /// `label` is mid-round (its own close, or a switch): nothing quit, and `main` says so.
    Busy {
        label: String,
    },
}

/// Asks every satellite for unsaved edits at once. A dirty one keeps the app open and is
/// focused, and every asked window hears the cancel; one already mid-round keeps it open and
/// `main` says why. Clean or unresponsive ones let the quit go on, whose flush asks each
/// window to save.
pub async fn main_close_check(
    host: &impl LifecycleHost,
    registry: &WindowRegistry,
    life: &Lifecycle,
    wait: u64,
) -> MainCloseCheck {
    let labels = satellite_labels(registry);
    match ask_all(host, life, &labels, RoundReason::MainClose, wait).await {
        Err(label) => {
            log::info!(target: "windows", "quit refused: {label} is mid-round");
            MoveHost::send_event(
                host,
                MAIN_LABEL,
                QUIT_REFUSED_EVENT,
                serde_json::json!({ "reason": "busy" }),
            );
            MainCloseCheck::Busy { label }
        }
        Ok(outcomes) => match first(&outcomes, Outcome::Dirty) {
            Some(label) => {
                log::info!(target: "windows", "quit refused: {label} holds an unsaved edit");
                cancel(host, outcomes.iter().map(|(label, _)| label));
                WindowHost::focus(host, &label);
                MainCloseCheck::Refused { label }
            }
            None => {
                host.exit();
                MainCloseCheck::Exited
            }
        },
    }
}

/// What a satellite's close did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SatelliteClose {
    /// Its items returned to `main` and the window is gone.
    Closed,
    /// It holds an unsaved edit: it stays.
    Kept,
    /// A round on it is already running.
    Ignored,
    /// The app is quitting: the window stays saved for the next launch.
    Suppressed,
    /// The registry no longer holds it.
    Gone,
}

/// Closes satellite `label`: asks it for unsaved edits when it holds an item, then returns its
/// items to `main` (`close`, or `crash` when it did not answer) and drops it in one
/// transaction, and destroys it once the lock is released.
pub async fn close_satellite(
    host: &impl LifecycleHost,
    registry: &WindowRegistry,
    life: &Lifecycle,
    label: &str,
    wait: u64,
) -> SatelliteClose {
    if quit_frozen(registry) {
        return SatelliteClose::Suppressed;
    }
    // A satellite that shows nothing (its item moved out) holds no edit to ask about.
    let holds = Locked::holds_any_item(&WindowRegistry::locked(registry), label);
    let outcome = if holds {
        let Some(round) = begin_round(host, life, label, RoundReason::Close) else {
            return SatelliteClose::Ignored;
        };
        answers(life, vec![round], wait)
            .await
            .pop()
            .map_or(Outcome::Silent, |(_, o)| o)
    } else {
        Outcome::Clean
    };
    if outcome == Outcome::Dirty {
        cancel(host, [&label.to_owned()]);
        WindowHost::focus(host, label);
        return SatelliteClose::Kept;
    }
    let reason = if outcome == Outcome::Clean {
        ReturnReason::Close
    } else {
        ReturnReason::Crash
    };
    let closed = {
        let mut locked = WindowRegistry::locked(registry);
        if Locked::frozen(&locked) == Some(Frozen::Quit) {
            SatelliteClose::Suppressed
        } else if !Locked::has_window(&locked, label) {
            SatelliteClose::Gone
        } else {
            // Keys of a repo detached while this window kept an edit are closed, not landed.
            let gone = Locked::keys_of_removed_repos(&locked, label);
            if !Vec::is_empty(&gone) {
                return_by_kind_locked(host, &mut locked, &gone, ReturnReason::RemovedTeam);
            }
            let removed = return_and_remove_locked(host, &mut locked, &[label.to_owned()], reason);
            if Vec::is_empty(&removed.not_removed) {
                SatelliteClose::Closed
            } else {
                SatelliteClose::Gone
            }
        }
    };
    match closed {
        SatelliteClose::Suppressed => cancel(host, [&label.to_owned()]),
        SatelliteClose::Closed => {
            MoveHost::destroy_window(host, label);
            on_satellite_removed(host, registry);
        }
        _ => MoveHost::destroy_window(host, label),
    }
    closed
}

/// What a detach did to the shell windows on the repo.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct RepoRemoved {
    /// The windows that returned their items (a window that did not answer, as `crash`).
    pub closed: Vec<String>,
    /// The windows that kept an unsaved edit: they stay, with their keys.
    pub kept: Vec<String>,
}

/// The context repo `org` was detached: its shell windows run the close round
/// ([`RoundReason::RepoRemoved`]) at once, and `main`'s repo becomes `null` when it was on it.
/// A clean window returns its keys to `main` as `repo_removed`; one that did not answer returns
/// them as `crash` (the detach cannot be refused, so its edit is lost); a dirty one stays with
/// its keys, and its later close sends them as `removed_team`. Call it once, before
/// `WindowRegistry::team_removed_in_org`.
pub async fn repo_removed(
    host: &impl LifecycleHost,
    registry: &WindowRegistry,
    life: &Lifecycle,
    org: &str,
    wait: u64,
) -> RepoRemoved {
    registry.clear_main_repo_if(host, org);
    let labels = Locked::shell_labels_on_repo(&WindowRegistry::locked(registry), org);
    let mut out = RepoRemoved::default();
    if Vec::is_empty(&labels) {
        return out;
    }
    let outcomes = match ask_all(host, life, &labels, RoundReason::RepoRemoved, wait).await {
        Ok(outcomes) => outcomes,
        // A window mid-round (its own close) cannot be asked: it finishes that round.
        Err(_) => return out,
    };
    let mut asked: Vec<(String, ReturnReason)> = vec![];
    for (label, outcome) in outcomes {
        match outcome {
            Outcome::Dirty => out.kept.push(label),
            Outcome::Clean => asked.push((label, ReturnReason::RepoRemoved)),
            Outcome::Silent => asked.push((label, ReturnReason::Crash)),
        }
    }
    if !Vec::is_empty(&out.kept) {
        cancel(host, &out.kept);
        let mut locked = WindowRegistry::locked(registry);
        Locked::note_removed_repo(&mut locked, org);
    }
    for (label, reason) in asked {
        let removed = {
            let mut locked = WindowRegistry::locked(registry);
            if !Locked::has_window(&locked, &label) {
                continue;
            }
            return_and_remove_locked(host, &mut locked, &[label.clone()], reason)
        };
        if Vec::is_empty(&removed.not_removed) {
            out.closed.push(label.clone());
        }
        MoveHost::destroy_window(host, &label);
    }
    if !Vec::is_empty(&out.closed) {
        on_satellite_removed(host, registry);
    }
    out
}

/// Whether the close arm prevents `label`'s close: every registered satellite's, whose close
/// goes through [`close_satellite`] (which keeps it during a quit).
pub fn prevents_satellite_close(registry: &WindowRegistry, label: &str) -> bool {
    !is_main(label) && Locked::has_window(&WindowRegistry::locked(registry), label)
}

/// A satellite's close arm: the close waits for [`close_satellite`], off the event loop.
pub fn satellite_close_requested<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) {
    let app = app.clone();
    let label = label.to_owned();
    tauri::async_runtime::spawn(async move {
        let registry = app.state::<WindowRegistry>();
        let life = app.state::<Lifecycle>();
        close_satellite(&app, &registry, &life, &label, moves::HAND_OFF_MS).await;
    });
}

/// `label`'s window is gone without the close path: its items return to `main` as `crash` and
/// its entry goes. Nothing for `main`, an unknown label, or during a quit, whose saved entries
/// are restored at the next launch.
pub fn window_destroyed(host: &impl LifecycleHost, registry: &WindowRegistry, label: &str) {
    if is_main(label) {
        return;
    }
    let removed = {
        let mut locked = WindowRegistry::locked(registry);
        if Locked::frozen(&locked) == Some(Frozen::Quit) || !Locked::has_window(&locked, label) {
            return;
        }
        return_and_remove_locked(host, &mut locked, &[label.to_owned()], ReturnReason::Crash)
    };
    if Vec::is_empty(&removed.not_removed) {
        on_satellite_removed(host, registry);
    }
}

// ── Profile switch ───────────────────────────────────────────────────────────────────────

/// What [`return_all`] gave back to `main`, for it to save before the switch.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReturnedAll {
    pub items: Vec<ItemKey>,
    /// Each item's journal seq, in `items`' order.
    pub seqs: Vec<Option<u64>>,
    pub main_slice: WindowSlice,
}

/// Why [`return_all`] returned nothing: `dirty` or `unresponsive` with the satellite (now
/// focused), `busy` with one already mid-round, or `frozen` during a quit. `gone` comes after
/// the return, when `main`'s slice could not be read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReturnRefusal {
    pub reason: &'static str,
    pub label: Option<String>,
}

/// The profile switch's return: freezes membership (`Switch`) and aborts every move, asks
/// every satellite for unsaved edits at once, then returns all their items to `main` as
/// `profile_switch` in one transaction that drops every satellite. A dirty or unresponsive
/// satellite refuses the switch with nothing returned: the freeze clears and it is focused (a
/// busy one, already mid-round, refuses the same way and is not).
/// On success the freeze stays until `main` applies the new profile's state, or
/// [`unfreeze_membership`].
pub async fn return_all(
    host: &impl LifecycleHost,
    registry: &WindowRegistry,
    life: &Lifecycle,
    wait: u64,
) -> Result<ReturnedAll, ReturnRefusal> {
    // Step 0 of the switch: a geometry write still waiting goes to the profile it was made in,
    // before any return writes the section.
    persist::flush_geometry(registry);
    let (labels, destroy) = {
        let mut locked = WindowRegistry::locked(registry);
        if Locked::frozen(&locked) == Some(Frozen::Quit) {
            return Err(ReturnRefusal {
                reason: moves::reason::FROZEN,
                label: None,
            });
        }
        Locked::freeze_membership(&mut locked, Frozen::Switch);
        let destroy =
            moves::abort_all_moves_locked(&mut locked, host, moves::reason::PROFILE_SWITCH);
        let labels = Locked::window_labels(&locked);
        (labels, destroy)
    };
    for label in &destroy {
        MoveHost::destroy_window(host, label);
    }
    let labels: Vec<String> = Iterator::collect(
        labels
            .into_iter()
            .filter(|l| !is_main(l) && !destroy.contains(l)),
    );
    let refusal = match ask_all(host, life, &labels, RoundReason::ProfileSwitch, wait).await {
        Err(label) => Some(("busy", label)),
        Ok(outcomes) => {
            let refusal = first(&outcomes, Outcome::Dirty)
                .map(|label| ("dirty", label))
                .or_else(|| first(&outcomes, Outcome::Silent).map(|label| ("unresponsive", label)));
            if refusal.is_some() {
                cancel(host, outcomes.iter().map(|(label, _)| label));
            }
            refusal
        }
    };
    if let Some((reason, label)) = refusal {
        Locked::unfreeze_switch(&mut WindowRegistry::locked(registry));
        // A busy window is mid-close and may be gone: `main` keeps the focus for its notice.
        if reason != "busy" {
            WindowHost::focus(host, &label);
        }
        return Err(ReturnRefusal {
            reason,
            label: Some(label),
        });
    }
    let returned = {
        let mut locked = WindowRegistry::locked(registry);
        // A quit began during the round: its write keeps every satellite for the next launch.
        if Locked::frozen(&locked) == Some(Frozen::Quit) {
            drop(locked);
            cancel(host, &labels);
            return Err(ReturnRefusal {
                reason: moves::reason::FROZEN,
                label: None,
            });
        }
        let removed =
            return_and_remove_locked(host, &mut locked, &labels, ReturnReason::ProfileSwitch);
        Locked::slice_of(&locked, MAIN_LABEL).map(|main_slice| ReturnedAll {
            items: removed.items,
            seqs: removed.seqs,
            main_slice,
        })
    };
    for label in &labels {
        MoveHost::destroy_window(host, label);
    }
    on_satellite_removed(host, registry);
    returned.map_err(|e| {
        log::warn!(target: "windows", "main's slice not read after the switch return: {e}");
        ReturnRefusal {
            reason: moves::reason::GONE,
            label: None,
        }
    })
}

/// Clears a `Switch` freeze when the switch failed after [`return_all`].
pub fn unfreeze_membership(registry: &WindowRegistry) {
    Locked::unfreeze_switch(&mut WindowRegistry::locked(registry));
}

// ── Quit flush ───────────────────────────────────────────────────────────────────────────

/// Starts the quit flush's wait on `labels`: the receiver fires once every one has acked.
pub fn begin_quit_wait(life: &Lifecycle, labels: &[String]) -> oneshot::Receiver<()> {
    let (done, answer) = oneshot::channel();
    let owed: BTreeSet<String> = Iterator::collect(labels.iter().cloned());
    let wait = if BTreeSet::is_empty(&owed) {
        let _ = done.send(());
        None
    } else {
        Some(QuitWait {
            owed,
            done: Some(done),
        })
    };
    *lock(&life.quit) = wait;
    answer
}

/// `caller` flushed for the quit. `false` for a window that owes no ack (a stray or repeated
/// one).
pub fn quit_flush_ack(life: &Lifecycle, caller: &str) -> bool {
    let mut quit = lock(&life.quit);
    let Some(wait) = quit.as_mut() else {
        return false;
    };
    if !wait.owed.remove(caller) {
        return false;
    }
    if BTreeSet::is_empty(&wait.owed) {
        if let Some(done) = wait.done.take() {
            let _ = done.send(());
        }
    }
    true
}

/// Ends the quit flush's wait: the labels that never acked.
pub fn end_quit_wait(life: &Lifecycle) -> Vec<String> {
    lock(&life.quit)
        .take()
        .map(|w| Iterator::collect(w.owed.into_iter()))
        .unwrap_or_default()
}

/// The quit's flush step over `labels`: asks each to flush, waits for all their acks under the
/// one 500 ms cap, and logs the ones that did not answer, which it returns.
pub async fn quit_flush(host: &impl MoveHost, life: &Lifecycle, labels: &[String]) -> Vec<String> {
    let answer = begin_quit_wait(life, labels);
    persist::quit_flush_step(host, labels, answer).await;
    let missing = end_quit_wait(life);
    for label in &missing {
        if is_main(label) {
            log::warn!(target: "windows", "main did not flush before the quit");
        } else {
            log::info!(target: "windows", "{label} did not flush before the quit");
        }
    }
    missing
}

#[cfg(test)]
pub(crate) mod bench {
    use super::*;
    use crate::windows::item_key::ItemKey;
    use crate::windows::moves::MoveTimer;
    use crate::windows::registry::{WindowHost, WindowSlice};
    use std::cell::{Cell, RefCell};
    use std::collections::{BTreeMap, BTreeSet};

    /// How a scripted satellite answers `window:return-check`.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Answer {
        Clean,
        Dirty,
        Silent,
    }

    #[derive(Debug, Clone, PartialEq)]
    pub enum Fx {
        Event {
            label: String,
            event: String,
            payload: serde_json::Value,
        },
        Focused(String),
        Created(String),
        Destroyed {
            label: String,
            under_lock: bool,
        },
        MainHidden,
        MainShown,
        AppHidden,
        AppShown,
        Exited,
    }

    /// Records every effect in order. A satellite answers its return check from `answers`
    /// as the event is sent (no answer is silent).
    pub struct Host<'a> {
        pub reg: &'a WindowRegistry,
        pub life: &'a Lifecycle,
        pub fx: RefCell<Vec<Fx>>,
        pub answers: RefCell<BTreeMap<String, Answer>>,
        pub main_hidden: Cell<bool>,
        pub windows: RefCell<BTreeSet<String>>,
    }

    impl<'a> Host<'a> {
        pub fn new(reg: &'a WindowRegistry, life: &'a Lifecycle) -> Self {
            Self {
                reg,
                life,
                fx: RefCell::default(),
                answers: RefCell::default(),
                main_hidden: Cell::new(false),
                windows: RefCell::new(BTreeSet::from([MAIN_LABEL.to_owned()])),
            }
        }

        pub fn answer(&self, label: &str, answer: Answer) {
            self.answers.borrow_mut().insert(label.to_owned(), answer);
        }

        pub fn events(&self, event: &str) -> Vec<(String, serde_json::Value)> {
            Iterator::collect(self.fx.borrow().iter().filter_map(|f| match f {
                Fx::Event {
                    label,
                    event: e,
                    payload,
                } if e == event => Some((label.clone(), payload.clone())),
                _ => None,
            }))
        }

        pub fn destroyed(&self) -> Vec<String> {
            Iterator::collect(self.fx.borrow().iter().filter_map(|f| match f {
                Fx::Destroyed { label, under_lock } => {
                    assert!(!under_lock, "{label} destroyed under the registry lock");
                    Some(label.clone())
                }
                _ => None,
            }))
        }

        pub fn focused(&self) -> Vec<String> {
            Iterator::collect(self.fx.borrow().iter().filter_map(|f| match f {
                Fx::Focused(label) => Some(label.clone()),
                _ => None,
            }))
        }

        pub fn count(&self, fx: &Fx) -> usize {
            Iterator::count(self.fx.borrow().iter().filter(|f| *f == fx))
        }

        /// The `window:items-returned` payloads sent to `main`.
        pub fn returned(&self) -> Vec<serde_json::Value> {
            Iterator::collect(
                self.events(moves::ITEMS_RETURNED_EVENT)
                    .into_iter()
                    .filter(|(label, _)| label == MAIN_LABEL)
                    .map(|(_, payload)| payload),
            )
        }

        /// The background-mode events sent to `main`.
        pub fn backgrounded(&self) -> usize {
            self.events(BACKGROUND_MODE_ENTERED_EVENT).len()
        }

        pub fn clear(&self) {
            self.fx.borrow_mut().clear();
        }
    }

    impl WindowHost for Host<'_> {
        fn send_slice(&self, _: &WindowSlice) {}

        fn focus(&self, label: &str) {
            self.fx.borrow_mut().push(Fx::Focused(label.to_owned()));
        }
    }

    impl MoveHost for Host<'_> {
        fn send_event(&self, label: &str, event: &str, payload: serde_json::Value) {
            self.fx.borrow_mut().push(Fx::Event {
                label: label.to_owned(),
                event: event.to_owned(),
                payload,
            });
            if event == RETURN_CHECK_EVENT {
                let answer = self.answers.borrow().get(label).copied();
                match answer {
                    Some(Answer::Clean) => {
                        return_check_ack(self.life, label, false);
                    }
                    Some(Answer::Dirty) => {
                        return_check_ack(self.life, label, true);
                    }
                    Some(Answer::Silent) | None => {}
                }
            }
        }

        fn window_exists(&self, label: &str) -> bool {
            self.windows.borrow().contains(label)
        }

        fn create_window(
            &self,
            label: &str,
            _: &crate::windows::placement::Placed,
        ) -> Result<(), String> {
            self.windows.borrow_mut().insert(label.to_owned());
            self.fx.borrow_mut().push(Fx::Created(label.to_owned()));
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

        fn schedule(&self, _: u64, _: MoveTimer) {}
    }

    impl LifecycleHost for Host<'_> {
        fn main_hidden(&self) -> bool {
            self.main_hidden.get()
        }

        fn hide_main(&self) {
            self.main_hidden.set(true);
            self.fx.borrow_mut().push(Fx::MainHidden);
        }

        fn show_main_window(&self) {
            self.main_hidden.set(false);
            self.fx.borrow_mut().push(Fx::MainShown);
        }

        fn set_app_visible(&self, visible: bool) {
            self.fx
                .borrow_mut()
                .push(if visible { Fx::AppShown } else { Fx::AppHidden });
        }

        fn exit(&self) {
            self.fx.borrow_mut().push(Fx::Exited);
        }
    }

    /// The tests' stand-in for `HAND_OFF_MS`.
    pub const WAIT: u64 = 80;

    pub fn tab(id: &str) -> ItemKey {
        ItemKey {
            kind: "tab".to_owned(),
            team: "acme:docs".to_owned(),
            id: id.to_owned(),
        }
    }

    /// Opens a ready satellite `label` holding `items`.
    pub fn satellite(host: &Host<'_>, label: &str, items: &[ItemKey]) {
        host.reg.add_satellite(host, label).unwrap();
        host.reg.ready(host, label).unwrap();
        for key in items {
            host.reg.reassign_item(host, key, label).unwrap();
        }
        host.windows.borrow_mut().insert(label.to_owned());
    }

    pub fn has(reg: &WindowRegistry, label: &str) -> bool {
        Locked::has_window(&reg.locked(), label)
    }

    pub fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }
}

#[cfg(test)]
mod close {
    use super::bench::*;
    use super::*;
    use crate::commands::background_mode::CloseAction;

    #[test]
    fn each_close_action_with_and_without_satellites() {
        for (satellites, action, expected) in [
            (0, CloseAction::Background, MainClose::Default),
            (1, CloseAction::Background, MainClose::HideMain),
            (3, CloseAction::Background, MainClose::HideMain),
            (0, CloseAction::Quit, MainClose::Quit),
            (1, CloseAction::Quit, MainClose::CheckThenQuit),
        ] {
            assert_eq!(
                main_close_action(satellites, action),
                expected,
                "{satellites} {action:?}"
            );
        }
    }

    #[test]
    fn the_decision_is_sent_snake_case() {
        for (decision, wire) in [
            (MainClose::Default, "default"),
            (MainClose::HideMain, "hide_main"),
            (MainClose::Quit, "quit"),
            (MainClose::CheckThenQuit, "check_then_quit"),
        ] {
            assert_eq!(serde_json::to_value(decision).unwrap(), wire);
        }
    }

    #[test]
    fn enters_background_only_when_the_last_satellite_leaves_a_hidden_main() {
        for (left, hidden, expected) in [
            (0, true, true),
            (0, false, false),
            (1, true, false),
            (2, false, false),
        ] {
            assert_eq!(enters_background(left, hidden), expected, "{left} {hidden}");
        }
    }

    #[test]
    fn background_with_no_satellites_hides_main_and_the_app_and_says_so() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        assert!(
            on_main_close(&host, MainClose::Default),
            "the close is prevented"
        );
        assert_eq!(host.count(&Fx::MainHidden), 1);
        assert_eq!(host.count(&Fx::AppHidden), 1);
        assert_eq!(host.backgrounded(), 1);
        assert_eq!(host.events(BACKGROUND_MODE_ENTERED_EVENT)[0].0, MAIN_LABEL);
        assert_eq!(host.count(&Fx::Exited), 0);
        assert!(host.destroyed().is_empty(), "main is never destroyed");
    }

    #[test]
    fn background_with_a_satellite_hides_main_only() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let decision = main_close_decision(&reg, CloseAction::Background);
        assert_eq!(decision, MainClose::HideMain);
        assert!(on_main_close(&host, decision));
        assert_eq!(host.count(&Fx::MainHidden), 1);
        assert_eq!(host.count(&Fx::AppHidden), 0, "no app hide");
        assert_eq!(host.backgrounded(), 0, "no background event");
        assert!(host.destroyed().is_empty());
    }

    #[test]
    fn quit_with_no_satellites_exits_and_prevents_nothing() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        assert!(!on_main_close(&host, MainClose::Quit));
        assert_eq!(host.count(&Fx::Exited), 1);
        assert_eq!(host.count(&Fx::MainHidden), 0);
    }

    #[test]
    fn quit_with_satellites_prevents_the_close_and_waits_for_the_round() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        assert!(on_main_close(&host, MainClose::CheckThenQuit));
        assert_eq!(host.count(&Fx::Exited), 0, "the round decides");
        assert_eq!(host.count(&Fx::MainHidden), 0);
    }

    #[test]
    fn quit_with_a_dirty_satellite_keeps_main_open_and_focuses_it() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md")]);
        host.answer("pane-1", Answer::Clean);
        host.answer("pane-2", Answer::Dirty);
        let outcome = run(main_close_check(&host, &reg, &life, WAIT));
        assert_eq!(
            outcome,
            MainCloseCheck::Refused {
                label: "pane-2".to_owned()
            }
        );
        let asked = host.events(RETURN_CHECK_EVENT);
        assert_eq!(asked.len(), 2, "every satellite is asked");
        for (_, payload) in &asked {
            assert_eq!(payload["reason"], "main_close");
            assert_eq!(payload["budgetMs"], moves::FLUSH_ACK_MS);
        }
        assert_eq!(host.count(&Fx::Exited), 0);
        assert_eq!(host.focused(), vec!["pane-2".to_owned()]);
        let cancelled: Vec<String> = Iterator::collect(
            host.events(RETURN_CHECK_CANCEL_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        );
        assert_eq!(cancelled, vec!["pane-1".to_owned(), "pane-2".to_owned()]);
        assert!(host.destroyed().is_empty(), "nothing is closed");
        assert!(host.returned().is_empty(), "nothing is returned");
        assert!(has(&reg, "pane-1") && has(&reg, "pane-2"));
    }

    #[test]
    fn quit_with_a_busy_satellite_keeps_main_open_and_says_why() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md")]);
        satellite(&host, "pane-3", &[tab("c.md")]);
        host.answer("pane-1", Answer::Clean);
        let _closing = begin_round(&host, &life, "pane-2", RoundReason::Close).unwrap();
        host.clear();
        let outcome = run(main_close_check(&host, &reg, &life, WAIT));
        assert_eq!(
            outcome,
            MainCloseCheck::Busy {
                label: "pane-2".to_owned()
            }
        );
        assert_eq!(
            host.events(QUIT_REFUSED_EVENT),
            vec![(
                MAIN_LABEL.to_owned(),
                serde_json::json!({ "reason": "busy" })
            )],
            "main says why nothing quit"
        );
        let asked: Vec<String> = Iterator::collect(
            host.events(RETURN_CHECK_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        );
        assert_eq!(
            asked,
            vec!["pane-1".to_owned()],
            "nothing after the busy one"
        );
        let cancelled: Vec<String> = Iterator::collect(
            host.events(RETURN_CHECK_CANCEL_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        );
        assert_eq!(
            cancelled,
            vec!["pane-1".to_owned()],
            "the busy window's own round is left alone"
        );
        assert!(
            host.focused().is_empty(),
            "main keeps the focus for its notice"
        );
        assert_eq!(host.count(&Fx::Exited), 0);
        assert!(host.destroyed().is_empty());
    }

    #[test]
    fn quit_with_clean_or_silent_satellites_exits() {
        for answer in [Answer::Clean, Answer::Silent] {
            let reg = WindowRegistry::new();
            let life = Lifecycle::default();
            let host = Host::new(&reg, &life);
            satellite(&host, "pane-1", &[tab("a.md")]);
            satellite(&host, "pane-2", &[]);
            host.answer("pane-1", answer);
            host.answer("pane-2", Answer::Clean);
            assert_eq!(
                run(main_close_check(&host, &reg, &life, WAIT)),
                MainCloseCheck::Exited,
                "{answer:?}"
            );
            assert_eq!(host.count(&Fx::Exited), 1, "{answer:?}");
        }
    }

    #[test]
    fn a_move_to_main_never_creates_main() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        host.main_hidden.set(true);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let started = moves::move_item(&host, &reg, "pane-1", &tab("a.md"), MAIN_LABEL, true);
        assert!(matches!(started, moves::MoveStart::Started { .. }));
        let _ = moves::move_item(
            &host,
            &reg,
            MAIN_LABEL,
            &tab("b.md"),
            moves::NEW_WINDOW,
            true,
        );
        assert!(
            !host
                .fx
                .borrow()
                .contains(&Fx::Created(MAIN_LABEL.to_owned())),
            "main is never created"
        );
        assert_eq!(host.count(&Fx::MainShown), 0, "a return never shows main");
    }

    #[test]
    fn show_main_shows_the_app_then_main() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        host.main_hidden.set(true);
        show_main(&host);
        assert_eq!(*host.fx.borrow(), vec![Fx::AppShown, Fx::MainShown]);
        assert!(!host.main_hidden.get());
    }

    /// A hidden `main` and one satellite: after `remove` the app hides and says so, once.
    fn last_satellite_gone_backgrounds(
        remove: impl FnOnce(&Host<'_>, &WindowRegistry, &Lifecycle),
    ) {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.main_hidden.set(true);
        host.answer("pane-1", Answer::Clean);
        remove(&host, &reg, &life);
        assert!(!has(&reg, "pane-1"));
        assert_eq!(host.count(&Fx::AppHidden), 1);
        assert_eq!(host.backgrounded(), 1);
        assert_eq!(
            host.count(&Fx::MainShown),
            0,
            "a return into hidden main never shows it"
        );
    }

    #[test]
    fn the_satellite_close_reaches_on_satellite_removed() {
        last_satellite_gone_backgrounds(|host, reg, life| {
            run(close_satellite(host, reg, life, "pane-1", WAIT));
        });
    }

    #[test]
    fn return_all_reaches_on_satellite_removed() {
        last_satellite_gone_backgrounds(|host, reg, life| {
            run(return_all(host, reg, life, WAIT)).unwrap();
        });
    }

    #[test]
    fn the_watchdog_give_up_reaches_on_satellite_removed() {
        last_satellite_gone_backgrounds(|host, reg, _| {
            assert!(crate::renderer_watchdog::give_up_satellite(
                host, reg, "pane-1"
            ));
        });
    }

    #[test]
    fn a_bare_destroyed_returns_the_items_as_crash_and_reaches_on_satellite_removed() {
        last_satellite_gone_backgrounds(|host, reg, _| {
            window_destroyed(host, reg, "pane-1");
            let returned = host.returned();
            assert_eq!(returned.len(), 1);
            assert_eq!(returned[0]["reason"], "crash");
        });
    }

    #[test]
    fn destroyed_after_the_close_path_is_a_no_op() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.main_hidden.set(true);
        host.answer("pane-1", Answer::Clean);
        run(close_satellite(&host, &reg, &life, "pane-1", WAIT));
        window_destroyed(&host, &reg, "pane-1");
        assert_eq!(host.returned().len(), 1, "returned once, as close");
        assert_eq!(host.returned()[0]["reason"], "close");
        assert_eq!(host.backgrounded(), 1, "said once");
        assert_eq!(host.count(&Fx::AppHidden), 1);
    }

    #[test]
    fn destroyed_of_main_or_an_unknown_window_does_nothing() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        host.main_hidden.set(true);
        window_destroyed(&host, &reg, MAIN_LABEL);
        window_destroyed(&host, &reg, "pane-9");
        assert!(host.fx.borrow().is_empty());
        assert!(has(&reg, MAIN_LABEL));
    }
}

#[cfg(test)]
mod quit_flush {
    use super::bench::*;
    use super::*;
    use tokio::time::{sleep, Instant};

    fn labels(names: &[&str]) -> Vec<String> {
        Iterator::collect(names.iter().map(|n| (*n).to_owned()))
    }

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn the_quit_asks_every_registered_window() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[]);
        let asked = persist::quit_freeze(&host, &reg);
        assert_eq!(asked, labels(&[MAIN_LABEL, "pane-1", "pane-2"]));
        host.clear();
        let (send, answer) = oneshot::channel();
        send.send(()).unwrap();
        run(persist::quit_flush_step(&host, &asked, answer));
        let sent: Vec<String> = Iterator::collect(
            host.events(persist::QUIT_FLUSH_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        );
        assert_eq!(sent, asked);
    }

    #[tokio::test(start_paused = true)]
    async fn a_satellite_acking_first_waits_for_a_late_main() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        let started = Instant::now();
        let asked = labels(&[MAIN_LABEL, "pane-1"]);
        let (missing, ()) = tokio::join!(quit_flush(&host, &life, &asked), async {
            sleep(ms(20)).await;
            assert!(quit_flush_ack(&life, "pane-1"));
            sleep(ms(200)).await;
            assert!(quit_flush_ack(&life, MAIN_LABEL));
        });
        let took = started.elapsed();
        assert!(missing.is_empty(), "{missing:?}");
        assert!(took >= ms(220), "{took:?}");
        assert!(took < ms(500), "{took:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn main_acking_first_waits_for_a_satellite_still_flushing() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        let started = Instant::now();
        let asked = labels(&[MAIN_LABEL, "pane-1"]);
        let (missing, ()) = tokio::join!(quit_flush(&host, &life, &asked), async {
            tokio::task::yield_now().await;
            assert!(quit_flush_ack(&life, MAIN_LABEL));
            sleep(ms(300)).await;
            assert!(quit_flush_ack(&life, "pane-1"));
        });
        let took = started.elapsed();
        assert!(missing.is_empty(), "{missing:?}");
        assert!(took >= ms(300), "{took:?}");
        assert!(took < ms(500), "{took:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn three_silent_satellites_end_the_wait_at_the_cap() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        let started = Instant::now();
        let asked = labels(&[MAIN_LABEL, "pane-1", "pane-2", "pane-3"]);
        let (missing, ()) = tokio::join!(quit_flush(&host, &life, &asked), async {
            tokio::task::yield_now().await;
            assert!(quit_flush_ack(&life, MAIN_LABEL));
        });
        let took = started.elapsed();
        assert_eq!(missing, labels(&["pane-1", "pane-2", "pane-3"]));
        assert!(took >= ms(500), "{took:?}");
        assert!(took < ms(600), "{took:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn no_main_ack_ends_the_wait_at_the_cap() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        let started = Instant::now();
        let asked = labels(&[MAIN_LABEL, "pane-1"]);
        let (missing, ()) = tokio::join!(quit_flush(&host, &life, &asked), async {
            tokio::task::yield_now().await;
            assert!(quit_flush_ack(&life, "pane-1"));
        });
        let took = started.elapsed();
        assert_eq!(missing, labels(&[MAIN_LABEL]));
        assert!(took >= ms(500), "{took:?}");
        assert!(took < ms(600), "{took:?}");
    }

    #[test]
    fn an_ack_counts_only_for_its_caller() {
        let life = Lifecycle::default();
        let mut answer = begin_quit_wait(&life, &labels(&[MAIN_LABEL, "pane-1"]));
        assert!(quit_flush_ack(&life, "pane-1"));
        assert!(
            answer.try_recv().is_err(),
            "a satellite's ack does not stand for main's"
        );
        assert!(quit_flush_ack(&life, MAIN_LABEL));
        assert!(answer.try_recv().is_ok());
        assert!(end_quit_wait(&life).is_empty());
    }

    #[test]
    fn stray_and_repeat_acks_are_ignored() {
        let life = Lifecycle::default();
        assert!(
            !quit_flush_ack(&life, MAIN_LABEL),
            "an ack outside a quit is ignored"
        );
        let _answer = begin_quit_wait(&life, &labels(&[MAIN_LABEL, "pane-1"]));
        assert!(quit_flush_ack(&life, "pane-1"));
        assert!(!quit_flush_ack(&life, "pane-1"), "a repeat is ignored");
        assert!(!quit_flush_ack(&life, "pane-9"), "a window not asked");
        assert_eq!(end_quit_wait(&life), labels(&[MAIN_LABEL]));
        assert!(!quit_flush_ack(&life, MAIN_LABEL), "after the wait ended");
    }
}

#[cfg(test)]
mod return_check {
    use super::bench::*;
    use super::*;

    fn cancelled(host: &Host<'_>) -> Vec<String> {
        Iterator::collect(
            host.events(RETURN_CHECK_CANCEL_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        )
    }

    #[test]
    fn dirty_keeps_the_window_and_its_items() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Dirty);
        host.clear();
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Kept
        );
        let asked = host.events(RETURN_CHECK_EVENT);
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].0, "pane-1");
        assert_eq!(asked[0].1["reason"], "close");
        assert_eq!(asked[0].1["budgetMs"], moves::FLUSH_ACK_MS);
        assert!(has(&reg, "pane-1"));
        assert_eq!(
            Locked::items_held_by(&reg.locked(), "pane-1"),
            vec![tab("a.md")]
        );
        assert!(host.returned().is_empty());
        assert!(host.destroyed().is_empty());
        assert_eq!(host.focused(), vec!["pane-1".to_owned()]);
        assert_eq!(cancelled(&host), vec!["pane-1".to_owned()]);
    }

    #[test]
    fn clean_returns_as_close_and_destroys_outside_the_lock() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md"), tab("b.md")]);
        host.answer("pane-1", Answer::Clean);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        let returned = host.returned();
        assert_eq!(returned.len(), 1);
        assert_eq!(returned[0]["reason"], "close");
        assert_eq!(returned[0]["items"].as_array().unwrap().len(), 2);
        assert_eq!(host.destroyed(), vec!["pane-1".to_owned()]);
        assert!(!has(&reg, "pane-1"));
        assert!(cancelled(&host).is_empty());
    }

    #[test]
    fn no_ack_returns_as_crash() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        let returned = host.returned();
        assert_eq!(returned.len(), 1);
        assert_eq!(returned[0]["reason"], "crash");
        assert_eq!(host.destroyed(), vec!["pane-1".to_owned()]);
    }

    #[test]
    fn an_empty_satellite_closes_without_a_round() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[]);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        assert!(host.events(RETURN_CHECK_EVENT).is_empty());
        assert!(host.returned().is_empty());
        assert_eq!(host.destroyed(), vec!["pane-1".to_owned()]);
    }

    #[test]
    fn an_ack_from_another_window_is_ignored() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md")]);
        let (closed, ()) = run(async {
            tokio::join!(close_satellite(&host, &reg, &life, "pane-1", WAIT), async {
                tokio::task::yield_now().await;
                assert!(
                    !return_check_ack(&life, "pane-2", false),
                    "pane-2 was not asked"
                );
            })
        });
        assert_eq!(closed, SatelliteClose::Closed);
        assert_eq!(
            host.returned()[0]["reason"],
            "crash",
            "pane-1 never answered"
        );
        assert!(has(&reg, "pane-2"));
    }

    #[test]
    fn a_repeat_ack_is_ignored() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let (closed, ()) = run(async {
            tokio::join!(close_satellite(&host, &reg, &life, "pane-1", WAIT), async {
                tokio::task::yield_now().await;
                assert!(return_check_ack(&life, "pane-1", false));
                assert!(!return_check_ack(&life, "pane-1", true), "a repeat");
            })
        });
        assert_eq!(closed, SatelliteClose::Closed);
        assert_eq!(
            host.returned()[0]["reason"],
            "close",
            "the first answer stands"
        );
        assert!(!return_check_ack(&life, "pane-1", false), "after the round");
    }

    #[test]
    fn a_second_close_during_the_round_sends_one_event() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.clear();
        let (first, second) = run(async {
            tokio::join!(close_satellite(&host, &reg, &life, "pane-1", WAIT), async {
                tokio::task::yield_now().await;
                close_satellite(&host, &reg, &life, "pane-1", WAIT).await
            })
        });
        assert_eq!(first, SatelliteClose::Closed);
        assert_eq!(second, SatelliteClose::Ignored);
        assert_eq!(host.events(RETURN_CHECK_EVENT).len(), 1);
        assert_eq!(host.returned().len(), 1);
    }

    #[test]
    fn a_new_close_after_a_dirty_round_starts_a_new_round() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Dirty);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Kept
        );
        host.answer("pane-1", Answer::Clean);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        assert_eq!(host.events(RETURN_CHECK_EVENT).len(), 2);
        assert_eq!(host.returned()[0]["reason"], "close");
    }

    #[test]
    fn a_close_during_a_quit_starts_no_round_and_keeps_the_entry() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        persist::quit_freeze(&host, &reg);
        host.clear();
        assert!(
            prevents_satellite_close(&reg, "pane-1"),
            "the close arm calls prevent_close"
        );
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Suppressed
        );
        assert!(host.events(RETURN_CHECK_EVENT).is_empty());
        assert!(host.destroyed().is_empty());
        assert!(host.returned().is_empty());
        assert!(has(&reg, "pane-1"));
        assert_eq!(
            Locked::items_held_by(&reg.locked(), "pane-1"),
            vec![tab("a.md")]
        );
    }

    #[test]
    fn a_quit_during_the_round_keeps_the_entry_and_cancels() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let (closed, ()) = run(async {
            tokio::join!(close_satellite(&host, &reg, &life, "pane-1", WAIT), async {
                tokio::task::yield_now().await;
                persist::quit_freeze(&host, &reg);
                assert!(return_check_ack(&life, "pane-1", false));
            })
        });
        assert_eq!(closed, SatelliteClose::Suppressed);
        assert!(has(&reg, "pane-1"));
        assert!(host.returned().is_empty());
        assert!(host.destroyed().is_empty());
        assert_eq!(cancelled(&host), vec!["pane-1".to_owned()]);
    }

    #[test]
    fn only_a_registered_window_s_close_is_prevented() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[]);
        assert!(prevents_satellite_close(&reg, "pane-1"));
        assert!(!prevents_satellite_close(&reg, "pane-9"));
        assert!(!prevents_satellite_close(&reg, MAIN_LABEL));
    }
}

#[cfg(test)]
mod return_all {
    use super::bench::*;
    use super::*;
    use crate::windows::moves::{move_item, MoveStart, NEW_WINDOW};
    use crate::windows::persist::bench::{returning, Fake};
    use std::sync::Arc;

    fn frozen(reg: &WindowRegistry) -> Option<Frozen> {
        Locked::frozen(&reg.locked())
    }

    fn refused_frozen(host: &Host<'_>, reg: &WindowRegistry) -> bool {
        move_item(host, reg, MAIN_LABEL, &tab("z.md"), NEW_WINDOW, true)
            == MoveStart::Refused {
                reason: moves::reason::FROZEN.to_owned(),
                text: None,
            }
    }

    #[test]
    fn success_holds_the_freeze_until_main_applies_its_state() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        run(return_all(&host, &reg, &life, WAIT)).unwrap();
        assert_eq!(frozen(&reg), Some(Frozen::Switch));
        persist::main_state_applied(&host, &reg);
        assert_eq!(frozen(&reg), None);
    }

    #[test]
    fn a_pending_move_is_rolled_back() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        let MoveStart::Started { target, .. } =
            move_item(&host, &reg, "pane-1", &tab("a.md"), NEW_WINDOW, true)
        else {
            panic!("the move starts");
        };
        host.clear();
        let returned = run(return_all(&host, &reg, &life, WAIT)).unwrap();
        let aborted: Vec<serde_json::Value> = Iterator::collect(
            host.events(moves::MOVE_ABORTED_EVENT)
                .into_iter()
                .map(|(_, p)| p["reason"].clone()),
        );
        assert!(!aborted.is_empty());
        assert!(Iterator::all(&mut aborted.iter(), |r| r == "profile_switch"));
        assert!(host.destroyed().contains(&target));
        assert!(
            Iterator::all(&mut host.events(RETURN_CHECK_EVENT).iter(), |(l, _)| *l
                != target),
            "the half-made window is not asked"
        );
        assert_eq!(returned.items, vec![tab("a.md")], "back in main");
        assert!(!has(&reg, &target));
    }

    #[test]
    fn a_dirty_satellite_refuses_with_nothing_closed() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md")]);
        host.answer("pane-1", Answer::Clean);
        host.answer("pane-2", Answer::Dirty);
        host.clear();
        let refusal = run(return_all(&host, &reg, &life, WAIT)).unwrap_err();
        assert_eq!(
            refusal,
            ReturnRefusal {
                reason: "dirty",
                label: Some("pane-2".to_owned())
            }
        );
        let asked = host.events(RETURN_CHECK_EVENT);
        assert_eq!(asked.len(), 2);
        assert!(Iterator::all(&mut asked.iter(), |(_, p)| p["reason"] == "profile_switch"));
        assert!(has(&reg, "pane-1") && has(&reg, "pane-2"));
        assert_eq!(
            Locked::items_held_by(&reg.locked(), "pane-1"),
            vec![tab("a.md")]
        );
        assert!(host.returned().is_empty());
        assert!(host.destroyed().is_empty());
        assert_eq!(host.focused(), vec!["pane-2".to_owned()]);
        assert_eq!(host.events(RETURN_CHECK_CANCEL_EVENT).len(), 2);
        assert_eq!(frozen(&reg), None, "the refusal unfreezes");
    }

    #[test]
    fn a_silent_satellite_refuses_as_unresponsive_and_is_not_destroyed() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let refusal = run(return_all(&host, &reg, &life, WAIT)).unwrap_err();
        assert_eq!(
            refusal,
            ReturnRefusal {
                reason: "unresponsive",
                label: Some("pane-1".to_owned())
            }
        );
        assert!(has(&reg, "pane-1"));
        assert!(host.returned().is_empty(), "never treated as crashed");
        assert!(host.destroyed().is_empty());
        assert_eq!(frozen(&reg), None);
    }

    #[test]
    fn a_busy_satellite_refuses_and_only_the_asked_windows_hear_the_cancel() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md")]);
        satellite(&host, "pane-3", &[tab("c.md")]);
        host.answer("pane-1", Answer::Clean);
        host.answer("pane-3", Answer::Clean);
        let _closing = begin_round(&host, &life, "pane-2", RoundReason::Close).unwrap();
        host.clear();
        let refusal = run(return_all(&host, &reg, &life, WAIT)).unwrap_err();
        assert_eq!(
            refusal,
            ReturnRefusal {
                reason: "busy",
                label: Some("pane-2".to_owned())
            }
        );
        let cancelled: Vec<String> = Iterator::collect(
            host.events(RETURN_CHECK_CANCEL_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        );
        assert_eq!(
            cancelled,
            vec!["pane-1".to_owned()],
            "neither the busy window nor the unasked one hears the cancel"
        );
        assert!(host.returned().is_empty());
        assert!(host.destroyed().is_empty());
        assert!(has(&reg, "pane-1") && has(&reg, "pane-2") && has(&reg, "pane-3"));
        assert_eq!(frozen(&reg), None, "the refusal unfreezes");
    }

    #[test]
    fn all_clean_returns_every_item_and_closes_every_satellite() {
        let sink = Fake::new("A");
        let reg =
            WindowRegistry::with_persist_sink(Arc::clone(&sink) as Arc<dyn persist::PersistSink>);
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md"), tab("c.md")]);
        host.answer("pane-1", Answer::Clean);
        host.answer("pane-2", Answer::Clean);
        host.clear();
        let returned = run(return_all(&host, &reg, &life, WAIT)).unwrap();
        let mut items = returned.items.clone();
        items.sort();
        assert_eq!(items, vec![tab("a.md"), tab("b.md"), tab("c.md")]);
        assert_eq!(returned.seqs.len(), 3);
        assert!(
            Iterator::all(&mut returned.seqs.iter(), Option::is_some),
            "{:?}",
            returned.seqs
        );
        assert_eq!(returned.main_slice.label, MAIN_LABEL);
        assert!(returned.main_slice.owners.is_empty());
        let wire = serde_json::to_value(&returned).unwrap();
        assert!(wire.get("mainSlice").is_some() && wire.get("seqs").is_some());
        let mut journal = returning(&sink.file(), "A");
        journal.sort();
        assert_eq!(journal, items, "journaled in the old profile's section");
        assert_eq!(host.returned()[0]["reason"], "profile_switch");
        assert!(!has(&reg, "pane-1") && !has(&reg, "pane-2"));
        let mut destroyed = host.destroyed();
        destroyed.sort();
        assert_eq!(destroyed, vec!["pane-1".to_owned(), "pane-2".to_owned()]);
    }

    #[tokio::test(start_paused = true)]
    async fn n_satellites_wait_once() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        for label in ["pane-1", "pane-2", "pane-3"] {
            satellite(&host, label, &[tab(&format!("{label}.md"))]);
        }
        let started = tokio::time::Instant::now();
        let refusal = return_all(&host, &reg, &life, 1_000).await.unwrap_err();
        let took = started.elapsed();
        assert_eq!(refusal.reason, "unresponsive");
        assert!(took >= std::time::Duration::from_millis(1_000), "{took:?}");
        assert!(took < std::time::Duration::from_millis(1_500), "{took:?}");
        assert_eq!(host.events(RETURN_CHECK_EVENT).len(), 3);
    }

    #[test]
    fn a_move_begun_during_the_freeze_is_refused_frozen() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        run(return_all(&host, &reg, &life, WAIT)).unwrap();
        host.clear();
        assert!(refused_frozen(&host, &reg));
        assert!(!Iterator::any(&mut host.fx.borrow().iter(), |f| matches!(
            f,
            Fx::Created(_)
        )));
    }

    #[test]
    fn a_move_begun_during_the_round_is_refused_frozen() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let (out, ()) = run(async {
            tokio::join!(return_all(&host, &reg, &life, WAIT), async {
                tokio::task::yield_now().await;
                assert!(refused_frozen(&host, &reg));
                assert!(return_check_ack(&life, "pane-1", false));
            })
        });
        assert!(out.is_ok());
    }

    #[test]
    fn a_quit_during_the_switch_upgrades_the_freeze_and_returns_nothing() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let (out, ()) = run(async {
            tokio::join!(return_all(&host, &reg, &life, WAIT), async {
                tokio::task::yield_now().await;
                persist::quit_freeze(&host, &reg);
                assert!(return_check_ack(&life, "pane-1", false));
            })
        });
        assert_eq!(
            out.unwrap_err(),
            ReturnRefusal {
                reason: moves::reason::FROZEN,
                label: None
            }
        );
        assert_eq!(frozen(&reg), Some(Frozen::Quit));
        assert!(has(&reg, "pane-1"), "the quit saves it for the next launch");
        assert!(host.returned().is_empty());
        persist::main_state_applied(&host, &reg);
        assert_eq!(
            frozen(&reg),
            Some(Frozen::Quit),
            "main's hook leaves a quit"
        );
    }

    #[test]
    fn a_switch_during_a_quit_is_refused_frozen() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        persist::quit_freeze(&host, &reg);
        host.clear();
        let refusal = run(return_all(&host, &reg, &life, WAIT)).unwrap_err();
        assert_eq!(refusal.reason, moves::reason::FROZEN);
        assert!(host.events(RETURN_CHECK_EVENT).is_empty());
        assert_eq!(frozen(&reg), Some(Frozen::Quit));
    }

    #[test]
    fn unfreeze_after_success_clears_the_switch_but_never_a_quit() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        run(return_all(&host, &reg, &life, WAIT)).unwrap();
        unfreeze_membership(&reg);
        assert_eq!(frozen(&reg), None);
        assert!(!refused_frozen(&host, &reg));
        unfreeze_membership(&reg);
        assert_eq!(frozen(&reg), None, "a no-op when not frozen");
        persist::quit_freeze(&host, &reg);
        unfreeze_membership(&reg);
        assert_eq!(frozen(&reg), Some(Frozen::Quit));
    }

    #[test]
    fn with_tiles_off_the_new_profile_s_saved_windows_return_to_main_after_the_switch() {
        let sink = Fake::new("A");
        let reg =
            WindowRegistry::with_persist_sink(Arc::clone(&sink) as Arc<dyn persist::PersistSink>);
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        persist::quit_write(&reg);
        let reg =
            WindowRegistry::with_persist_sink(Arc::clone(&sink) as Arc<dyn persist::PersistSink>);
        *sink.principal.lock().unwrap() = Some(crate::domain::Principal::from("B"));
        persist::restore_active_section(&host, &reg, false);
        assert!(returning(&sink.file(), "B").is_empty(), "B saved nothing");
        *sink.principal.lock().unwrap() = Some(crate::domain::Principal::from("A"));
        persist::restore_active_section(&host, &reg, false);
        assert_eq!(returning(&sink.file(), "A"), vec![tab("a.md")]);
    }
}

#[cfg(test)]
mod repo_removed {
    use super::bench::*;
    use super::*;

    fn attached() -> BTreeSet<String> {
        BTreeSet::from(["acme".to_owned(), "other".to_owned()])
    }

    /// A shell satellite `label` on `repo` holding `items`; `main` is on `acme`.
    fn shell_on(host: &Host<'_>, label: &str, repo: &str, items: &[ItemKey]) {
        satellite(host, label, items);
        host.reg.set_repo(host, label, repo.into(), &attached()).unwrap();
        host.reg
            .set_layout(host, label, label, Some(format!("{repo}:grp")))
            .unwrap();
    }

    fn setup<'a>(reg: &'a WindowRegistry, life: &'a Lifecycle) -> Host<'a> {
        let host = Host::new(reg, life);
        reg.set_repo(&host, MAIN_LABEL, "acme".into(), &attached()).unwrap();
        host
    }

    #[test]
    fn a_clean_window_returns_its_keys_as_repo_removed_and_a_window_of_another_repo_is_untouched() {
        let (reg, life) = (WindowRegistry::new(), Lifecycle::default());
        let host = setup(&reg, &life);
        shell_on(&host, "pane-1", "acme", &[tab("a.md")]);
        shell_on(&host, "pane-2", "other", &[tab("b.md")]);
        host.answer("pane-1", Answer::Clean);
        host.clear();
        let out = run(repo_removed(&host, &reg, &life, "acme", WAIT));
        assert_eq!(out.closed, vec!["pane-1".to_owned()]);
        assert!(!has(&reg, "pane-1") && has(&reg, "pane-2"));
        assert_eq!(host.events(RETURN_CHECK_EVENT).len(), 1);
        assert_eq!(host.events(RETURN_CHECK_EVENT)[0].1["reason"], "repo_removed");
        assert_eq!(host.returned()[0]["reason"], "repo_removed");
        assert_eq!(host.destroyed(), vec!["pane-1".to_owned()]);
        assert_eq!(reg.get_slice(MAIN_LABEL, MAIN_LABEL).unwrap().repo, None);
    }

    #[test]
    fn a_dirty_window_stays_with_its_keys_and_its_later_close_closes_them() {
        let (reg, life) = (WindowRegistry::new(), Lifecycle::default());
        let host = setup(&reg, &life);
        shell_on(&host, "pane-1", "acme", &[tab("a.md")]);
        host.answer("pane-1", Answer::Dirty);
        let out = run(repo_removed(&host, &reg, &life, "acme", WAIT));
        assert_eq!(out.kept, vec!["pane-1".to_owned()]);
        assert!(has(&reg, "pane-1") && host.returned().is_empty());
        assert_eq!(host.events(RETURN_CHECK_CANCEL_EVENT).len(), 1);
        // `team_removed_in_org` skips the shell window's key.
        assert!(reg.team_removed_in_org(&host, "acme").is_empty());
        assert_eq!(Locked::items_held_by(&reg.locked(), "pane-1"), vec![tab("a.md")]);
        // The person finishes the edit and closes: the key is closed, not landed.
        host.answer("pane-1", Answer::Clean);
        host.clear();
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        let returned = host.returned();
        assert_eq!(returned[0]["reason"], "removed_team");
        assert_eq!(returned[0]["items"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn a_window_that_never_answers_is_returned_as_crashed() {
        let (reg, life) = (WindowRegistry::new(), Lifecycle::default());
        let host = setup(&reg, &life);
        shell_on(&host, "pane-1", "acme", &[tab("a.md")]);
        let out = run(repo_removed(&host, &reg, &life, "acme", WAIT));
        assert_eq!(out.closed, vec!["pane-1".to_owned()]);
        assert_eq!(host.returned()[0]["reason"], "crash");
        assert!(!has(&reg, "pane-1"));
    }

    #[test]
    fn a_detach_detaches_a_window_once_and_a_repeat_call_changes_nothing() {
        let (reg, life) = (WindowRegistry::new(), Lifecycle::default());
        let host = setup(&reg, &life);
        shell_on(&host, "pane-1", "acme", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        host.clear();
        // The detach command's order: `repo_removed`, then `team_removed_in_org`.
        let first = run(repo_removed(&host, &reg, &life, "acme", WAIT));
        assert_eq!(first.closed, vec!["pane-1".to_owned()]);
        assert!(reg.team_removed_in_org(&host, "acme").is_empty());
        assert_eq!(host.events(RETURN_CHECK_EVENT).len(), 1);
        assert_eq!(host.returned().len(), 1);
        assert_eq!(host.returned()[0]["reason"], "repo_removed");
        assert_eq!(host.destroyed(), vec!["pane-1".to_owned()]);
        // A second call for the same repo, as a second call site would make, finds no window.
        host.clear();
        let again = run(repo_removed(&host, &reg, &life, "acme", WAIT));
        assert!(again.closed.is_empty() && again.kept.is_empty());
        assert!(host.events(RETURN_CHECK_EVENT).is_empty());
        assert!(host.returned().is_empty() && host.destroyed().is_empty());
    }
}
