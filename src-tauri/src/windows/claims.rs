// SPDX-License-Identifier: MIT
//! Tile bodies follow the window that shows them. A window in which a tile it does not own
//! becomes visible claims its body (`window_claim_item`): one [`start_move`] with
//! `origin: "claim"`, which reads the owner under the key's lock and refuses with the move's
//! reasons; there is no separate check. The owner's hand-off acks `visible` for a body it shows,
//! so a claim never moves a body the person is looking at. A committed claim is silent: it
//! focuses nothing.
//!
//! [`start_move`]: super::moves::start_move

use std::collections::BTreeSet;

use serde::Serialize;
use tauri::{Manager, Runtime};

use super::item_key::{ItemKey, TILE_ITEM_KIND};
use super::moves::{self, reason, MoveBook, MoveEnd, MoveHost, MoveStart, Origin};
use super::registry::{BodyFacts, Locked, WindowHost, WindowRegistry};

/// How a claim ended: the body is here (`committed`, `already_here`), it cannot move now and the
/// claim waits (`pending`), or it never will from this claim (`refused`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ClaimEnd {
    Committed,
    #[serde(rename = "already_here")]
    AlreadyHere,
    Pending {
        reason: String,
    },
    Refused {
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
}

/// Whether a claim that ended for `why` waits for an event rather than ending: the owner shows
/// or is editing the body (`visible`, `dirty`, which an attaching terminal acks too), another move
/// holds the key (`moving`), the owner did not answer (`no_ack`), or the body is held through a
/// `tab` key (`held`). Any other reason (`frozen`, a remote or old-server terminal, a target
/// that is gone) is a refusal no event heals.
pub fn waits(why: &str) -> bool {
    matches!(
        why,
        reason::VISIBLE | reason::DIRTY | reason::MOVING | reason::NO_ACK | reason::HELD
    )
}

fn ended_for(why: String, text: Option<String>) -> ClaimEnd {
    if waits(&why) {
        ClaimEnd::Pending { reason: why }
    } else {
        ClaimEnd::Refused { reason: why, text }
    }
}

fn refused(why: &str) -> ClaimEnd {
    ClaimEnd::Refused {
        reason: why.to_owned(),
        text: None,
    }
}

/// What a claim waiting on its body's owner or holder watches: the owner, and the key that
/// holds the body (`Locked::seen`).
pub type Seen = (String, ItemKey);

#[derive(Debug, Clone, PartialEq, Eq)]
enum Phase {
    /// Its move is starting or its end is awaited. `marked`: an event that would re-run it came
    /// meanwhile, so it flies once more if it lands pending; `withdrawn`: its claimer stopped
    /// showing the tile, so it is dropped when it lands.
    Flight {
        seen: Seen,
        marked: bool,
        withdrawn: bool,
    },
    /// It waits for an event (the module's table): `reason` is why it ended, `seen` what was
    /// true then, and `kicked` an event that re-runs it.
    Pending {
        reason: String,
        seen: Seen,
        kicked: bool,
    },
}

#[derive(Debug)]
struct Claim {
    claimer: String,
    key: ItemKey,
    facts: BodyFacts,
    phase: Phase,
    /// Which booking this is: a flight lands only into the claim it flew for, never into one
    /// its claimer made again after a reload dropped the first.
    generation: u64,
}

/// The claims in flight or pending, in the order they were made: at most one per window per
/// key. It lives in the registry's state, under its lock; no timer reads it.
#[derive(Debug, Default)]
pub struct ClaimBook {
    claims: Vec<Claim>,
    /// The last generation booked.
    booked: u64,
}

/// The abort reasons that are the body's own state, so a claim waiting for the key's move to
/// end waits on them instead.
const BODY_REASONS: [&str; 3] = [reason::DIRTY, reason::VISIBLE, reason::NO_ACK];

impl ClaimBook {
    pub fn is_empty(&self) -> bool {
        self.claims.is_empty()
    }

    /// Each claim's key and facts: the owners' claimed sets.
    pub fn claimed(&self) -> impl Iterator<Item = (&ItemKey, &BodyFacts)> {
        self.claims.iter().map(|c| (&c.key, &c.facts))
    }

    fn claim_at(&self, claimer: &str, key: &ItemKey) -> Option<usize> {
        Iterator::position(&mut self.claims.iter(), |c| {
            c.claimer == claimer && c.key == *key
        })
    }

    /// `claimer` claims `key` again while its claim of the key is in flight: the claim is
    /// asked for once more (no longer withdrawn) and marked, so it flies again if it lands
    /// pending. False when none is in flight.
    fn rejoin(&mut self, claimer: &str, key: &ItemKey) -> bool {
        let Some(i) = self.claim_at(claimer, key) else {
            return false;
        };
        match &mut self.claims[i].phase {
            Phase::Flight {
                marked, withdrawn, ..
            } => {
                *withdrawn = false;
                *marked = true;
                true
            }
            Phase::Pending { .. } => false,
        }
    }

    /// Books `claimer`'s claim of `key` in flight, once its move has passed every refusal; a
    /// claim of its own pending on the key flies again, and one already in flight is left as
    /// it is (a second claim whose move started before the first booked). Returns the claim's
    /// generation.
    fn book(&mut self, claimer: &str, key: &ItemKey, facts: &BodyFacts, seen: Seen) -> u64 {
        let flight = Phase::Flight {
            seen,
            marked: false,
            withdrawn: false,
        };
        if let Some(i) = self.claim_at(claimer, key) {
            if matches!(self.claims[i].phase, Phase::Flight { .. }) {
                return self.claims[i].generation;
            }
            self.claims[i].facts = facts.clone();
            self.claims[i].phase = flight;
            return self.claims[i].generation;
        }
        self.booked += 1;
        self.claims.push(Claim {
            claimer: claimer.to_owned(),
            key: key.clone(),
            facts: facts.clone(),
            phase: flight,
            generation: self.booked,
        });
        self.booked
    }

    /// The flight of `claimer`'s claim of `key`, booked as `generation`, ended `end`, with
    /// `seen` true now. A claim that waits is kept pending; any other is dropped. True when it
    /// flies again: it ended pending after an event marked it.
    fn land(
        &mut self,
        claimer: &str,
        key: &ItemKey,
        generation: u64,
        end: &ClaimEnd,
        seen: Seen,
    ) -> bool {
        let Some(i) = self.claim_at(claimer, key) else {
            return false;
        };
        if self.claims[i].generation != generation {
            return false;
        }
        let Phase::Flight {
            marked, withdrawn, ..
        } = self.claims[i].phase
        else {
            return false;
        };
        match end {
            ClaimEnd::Pending { reason } if !withdrawn => {
                self.claims[i].phase = if marked {
                    Phase::Flight {
                        seen,
                        marked: false,
                        withdrawn: false,
                    }
                } else {
                    Phase::Pending {
                        reason: reason.clone(),
                        seen,
                        kicked: false,
                    }
                };
                marked
            }
            _ => {
                self.claims.remove(i);
                false
            }
        }
    }

    /// `claimer` stopped showing the tile `key`: a pending claim is dropped; one in flight is
    /// once its move ends.
    pub fn withdraw_claim(&mut self, claimer: &str, key: &ItemKey) {
        let Some(i) = self.claim_at(claimer, key) else {
            return;
        };
        match &mut self.claims[i].phase {
            Phase::Flight { withdrawn, .. } => *withdrawn = true,
            Phase::Pending { .. } => {
                self.claims.remove(i);
            }
        }
    }

    /// `label` closed or reloaded: its claims are dropped. One in flight lands to nothing.
    pub fn drop_claimer(&mut self, label: &str) {
        Vec::retain(&mut self.claims, |c| c.claimer != label);
    }

    /// A move of the holder `holder` ended, aborted for `why` or committed (`None`). A claim
    /// pending `moving` on it is due, unless the abort was the body's own state: then it
    /// waits on that.
    pub fn move_ended(&mut self, holder: &ItemKey, why: Option<&str>) {
        for c in &mut self.claims {
            if let Phase::Pending {
                reason,
                seen,
                kicked,
            } = &mut c.phase
            {
                if &**reason != reason::MOVING || seen.1 != *holder {
                    continue;
                }
                match why.filter(|w| BODY_REASONS.contains(w)) {
                    Some(w) => *reason = w.to_owned(),
                    None => *kicked = true,
                }
            }
        }
    }

    /// An owner's event for the claims `picked` names: those pending on one of `reasons` are
    /// due, and those in flight are marked.
    fn kick(&mut self, picked: &[bool], reasons: &[&str]) {
        for (c, _) in self.claims.iter_mut().zip(picked).filter(|(_, p)| **p) {
            match &mut c.phase {
                Phase::Flight { marked, .. } => *marked = true,
                Phase::Pending { reason, kicked, .. } => {
                    if reasons.contains(&&**reason) {
                        *kicked = true;
                    }
                }
            }
        }
    }
}

/// The claims due a flight now, each put in flight: the first due per key, and none for a key
/// that has one in flight. A claim in flight whose owner or holder changed is marked.
fn take_due(locked: &mut Locked<'_>) -> Vec<(String, ItemKey, BodyFacts, u64)> {
    let now: Vec<(Seen, bool)> = Locked::claims_ref(locked)
        .claims
        .iter()
        .map(|c| {
            let seen = Locked::seen(locked, &c.key, &c.facts);
            let moving = MoveBook::find_key(Locked::book_ref(locked), &seen.1).is_some();
            (seen, moving)
        })
        .collect();
    let book = Locked::claim_book(locked);
    let mut taken: BTreeSet<ItemKey> = book
        .claims
        .iter()
        .filter(|c| matches!(c.phase, Phase::Flight { .. }))
        .map(|c| c.key.clone())
        .collect();
    let mut due = Vec::new();
    for (c, (now, moving)) in book.claims.iter_mut().zip(now) {
        match &mut c.phase {
            Phase::Flight { seen, marked, .. } => {
                if *seen != now {
                    *marked = true;
                }
            }
            Phase::Pending {
                reason,
                seen,
                kicked,
            } => {
                let ready = *kicked
                    || match &**reason {
                        reason::MOVING => !moving,
                        reason::VISIBLE | reason::NO_ACK | reason::HELD => *seen != now,
                        _ => false,
                    };
                if ready && taken.insert(c.key.clone()) {
                    c.phase = Phase::Flight {
                        seen: now,
                        marked: false,
                        withdrawn: false,
                    };
                    due.push((
                        c.claimer.clone(),
                        c.key.clone(),
                        c.facts.clone(),
                        c.generation,
                    ));
                }
            }
        }
    }
    due
}

/// `caller` claims the body of the tile `key`, which it shows and does not own. A key that is not
/// a tile's is refused `not_tile` (the command is satellite-callable, so it must move no `tab` or
/// `layout`), and during the freeze it is refused `frozen` and nothing is kept. A claim of the
/// key the caller has in flight is asked for again ([`ClaimBook::rejoin`]). Otherwise it flies
/// ([`fly`]), and is booked, which puts the key in its owner's claimed set, only once its move
/// has passed every refusal.
pub async fn claim_item(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    caller: &str,
    key: &ItemKey,
    facts: &BodyFacts,
    tiles: bool,
) -> ClaimEnd {
    if !tiles {
        return refused(reason::TILES_OFF);
    }
    if key.kind != TILE_ITEM_KIND {
        return refused(reason::NOT_TILE);
    }
    {
        let mut locked = registry.locked();
        if Locked::frozen(&locked).is_some() {
            return refused(reason::FROZEN);
        }
        if ClaimBook::rejoin(Locked::claim_book(&mut locked), caller, key) {
            return ClaimEnd::Pending {
                reason: reason::MOVING.to_owned(),
            };
        }
    }
    fly(host, registry, caller, key, facts, tiles, None).await
}

/// A booked claim's flight: one [`start_move`] with `origin: "claim"`, which reads the owner
/// under the key's lock and refuses with the move's reasons (the freeze, `held`, `moving`); its
/// end is awaited with the registry's lock free. `generation` is the claim's booking, or None
/// for a new claim, which its move books once it passes the refusals, or which is booked to
/// wait when the refusal is a wait; one refused outright is never booked. A booked claim lands
/// in the book, which runs the claims due then (one may have waited on this flight), and flies
/// again once if an event marked it and it ended pending.
///
/// [`start_move`]: super::moves::start_move
async fn fly(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    caller: &str,
    key: &ItemKey,
    facts: &BodyFacts,
    tiles_on: bool,
    generation: Option<u64>,
) -> ClaimEnd {
    let mut generation = generation;
    loop {
        let end = flight(host, registry, caller, key, facts, tiles_on, &mut generation).await;
        let again = {
            let mut locked = registry.locked();
            let seen = Locked::seen(&locked, key, facts);
            let book = Locked::claim_book(&mut locked);
            let booked = match generation {
                Some(booked) => booked,
                // A new claim whose move was refused with a wait (`held`, `moving`) is booked
                // now, to wait; one refused outright never is.
                None if matches!(end, ClaimEnd::Pending { .. }) => {
                    let booked = ClaimBook::book(book, caller, key, facts, seen.clone());
                    generation = Some(booked);
                    booked
                }
                None => return end,
            };
            let again = ClaimBook::land(book, caller, key, booked, &end, seen);
            let due = !ClaimBook::is_empty(book);
            Locked::claims_changed(&mut locked, host);
            if due {
                WindowHost::claims_due(host);
            }
            again
        };
        if !again {
            return end;
        }
    }
}

async fn flight(
    host: &impl MoveHost,
    registry: &WindowRegistry,
    caller: &str,
    key: &ItemKey,
    facts: &BodyFacts,
    tiles_on: bool,
    generation: &mut Option<u64>,
) -> ClaimEnd {
    let mut ended = None;
    let booked = generation.is_some();
    let mut book = |locked: &mut Locked<'_>| {
        let seen = Locked::seen(locked, key, facts);
        *generation = Some(ClaimBook::book(
            Locked::claim_book(locked),
            caller,
            key,
            facts,
            seen,
        ));
        Locked::claims_changed(locked, host);
    };
    let start = moves::start_move_into(
        host,
        registry,
        caller,
        key,
        facts,
        caller,
        Origin::Claim,
        tiles_on,
        Some(&mut ended),
        if booked { None } else { Some(&mut book) },
    );
    match start {
        MoveStart::Started { .. } => {}
        MoveStart::AlreadyHere => return ClaimEnd::AlreadyHere,
        MoveStart::Refused { reason, text } => return ended_for(reason, text),
    }
    let Some(end) = ended else {
        return refused(reason::GONE);
    };
    match end.await {
        Ok(MoveEnd::Committed) => ClaimEnd::Committed,
        Ok(MoveEnd::Aborted(why)) => ended_for(why, None),
        // The book was dropped with the move in it.
        Err(_) => refused(reason::GONE),
    }
}

/// Flies every claim due now ([`take_due`]) and waits for them all. Hosts call it on
/// `claims_due`; there is no timer.
pub async fn run_due(host: &impl MoveHost, registry: &WindowRegistry, tiles: bool) {
    if !tiles {
        return;
    }
    let due = take_due(&mut registry.locked());
    if Vec::is_empty(&due) {
        return;
    }
    let flights = due
        .iter()
        .map(|(claimer, key, facts, generation)| {
            fly(host, registry, claimer, key, facts, true, Some(*generation))
        });
    futures_util::future::join_all(flights).await;
}

/// [`run_due`] for the app: `WindowHost::claims_due` spawns it.
pub async fn run_due_app<R: Runtime>(app: &tauri::AppHandle<R>) {
    let Some(registry) = Manager::try_state::<WindowRegistry>(app) else {
        return;
    };
    let tiles_on = crate::flags::tiles_enabled(app.state::<crate::flags::TilesFlag>());
    run_due(app, &registry, tiles_on).await;
}

/// The owner of the tile `key`'s body reports it can move: not visible, not dirty and not
/// attaching. Claims of `key` pending on `visible`, `dirty` or `no_ack` are due; one in flight
/// is marked. Each claim's owner is read with that claim's own facts, so a report counts only
/// for the claims whose body `caller` owns; one that counts for none is ignored. True when it
/// counted.
pub fn body_movable(
    host: &impl WindowHost,
    registry: &WindowRegistry,
    caller: &str,
    key: &ItemKey,
) -> bool {
    let mut locked = registry.locked();
    let picked: Vec<bool> = Locked::claims_ref(&locked)
        .claims
        .iter()
        .map(|c| c.key == *key && Locked::owner_of_body(&locked, &key.id, &c.facts) == caller)
        .collect();
    if !Iterator::any(&mut picked.iter(), |p| *p) {
        return false;
    }
    ClaimBook::kick(
        Locked::claim_book(&mut locked),
        &picked,
        &[reason::VISIBLE, reason::DIRTY, reason::NO_ACK],
    );
    WindowHost::claims_due(host);
    true
}

/// `label` turned ready: a reloaded claimer's claims are dropped, and claims pending `no_ack`
/// on it as the owner are due. Under the lock, from `moves::window_ready`.
pub(super) fn window_ready_locked(locked: &mut Locked<'_>, host: &impl WindowHost, label: &str) {
    if Locked::claims_ref(locked).is_empty() {
        return;
    }
    ClaimBook::drop_claimer(Locked::claim_book(locked), label);
    let picked: Vec<bool> = Locked::claims_ref(locked)
        .claims
        .iter()
        .map(|c| Locked::seen(locked, &c.key, &c.facts).0 == label)
        .collect();
    ClaimBook::kick(Locked::claim_book(locked), &picked, &[reason::NO_ACK]);
    Locked::claims_changed(locked, host);
    WindowHost::claims_due(host);
}

/// `label`'s window is gone: its claims are dropped. Under the lock, from `moves::window_gone`.
pub(super) fn window_gone_locked(locked: &mut Locked<'_>, host: &impl WindowHost, label: &str) {
    ClaimBook::drop_claimer(Locked::claim_book(locked), label);
    Locked::claims_changed(locked, host);
}

/// The calling window shows the tile `key` and does not own its body: it claims it. `tab` is
/// the tab item a frame tile shows, as for Bring here.
#[tauri::command]
pub async fn window_claim_item(
    app: tauri::AppHandle,
    window: tauri::Window,
    key: ItemKey,
    tab: Option<ItemKey>,
) -> ClaimEnd {
    let tiles_on = crate::flags::tiles_enabled(app.state::<crate::flags::TilesFlag>());
    let facts = moves::body_facts(&app, &key, tab).await;
    let registry = app.state::<WindowRegistry>();
    claim_item(
        &app,
        &registry,
        tauri::Window::label(&window),
        &key,
        &facts,
        tiles_on,
    )
    .await
}

/// The calling window stopped showing the tile `key`: its claim is withdrawn.
#[tauri::command]
pub fn window_claim_withdraw(app: tauri::AppHandle, window: tauri::Window, key: ItemKey) {
    let registry = app.state::<WindowRegistry>();
    let mut locked = registry.locked();
    ClaimBook::withdraw_claim(Locked::claim_book(&mut locked), tauri::Window::label(&window), &key);
    Locked::claims_changed(&mut locked, &app);
}

/// The calling window owns the tile `key`'s body, which its claimed set names, and reports it
/// can move ([`body_movable`]).
#[tauri::command]
pub fn window_body_movable(app: tauri::AppHandle, window: tauri::Window, key: ItemKey) {
    let registry = app.state::<WindowRegistry>();
    body_movable(&app, &registry, tauri::Window::label(&window), &key);
}

#[cfg(test)]
mod tests {
    use super::super::item_key::TAB_ITEM_KIND;
    use super::super::moves::bench::*;
    use super::super::moves::{hand_off_ack, AckOutcome, HAND_OFF_EVENT};
    use super::super::registry::{Frozen, Locked};
    use super::super::terminal_refusal::TerminalFacts;
    use super::super::MAIN_LABEL;
    use super::*;

    pub(super) fn tile(id: &str) -> ItemKey {
        ItemKey {
            kind: TILE_ITEM_KIND.to_owned(),
            team: "org:team".to_owned(),
            id: id.to_owned(),
        }
    }

    pub(super) const AGENT: &str = "agent:org:team/ada";
    pub(super) const DOC: &str = "doc:org:team/a.md";

    /// The doc tile `DOC` shows the tab `a.md`.
    pub(super) fn facts() -> BodyFacts {
        BodyFacts {
            teams: Default::default(),
            tabs: [(DOC.to_owned(), tab("a.md"))].into(),
            terminal: None,
        }
    }

    /// The move id of the last hand-off sent, and the window it went to.
    pub(super) fn handed_off(rec: &Rec<'_>) -> (String, String) {
        let sent = rec.events(HAND_OFF_EVENT);
        let (to, payload) = sent.last().expect("a hand-off");
        (to.clone(), payload["moveId"].as_str().unwrap().to_owned())
    }

    /// Lets the claim start, checks the registry's lock is free while it waits, then runs `then`.
    pub(super) async fn while_waiting(reg: &WindowRegistry, then: impl FnOnce()) {
        tokio::task::yield_now().await;
        assert!(!reg.is_locked(), "the claim waits with the registry's lock free");
        then();
    }

    fn focused(rec: &Rec<'_>) -> Vec<String> {
        rec.fx
            .borrow()
            .iter()
            .filter_map(|f| match f {
                Fx::Focused { label, .. } => Some(label.clone()),
                _ => None,
            })
            .collect()
    }

    /// `sat-1` owns `AGENT`; `main` claims it and the owner acks `answer`.
    async fn claimed_with(answer: (bool, Option<&str>)) -> (ClaimEnd, String) {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        rec.clear();
        let (key, body) = (tile(AGENT), facts());
        let (end, ()) = tokio::join!(
            claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true),
            while_waiting(&reg, || {
                let (to, id) = handed_off(&rec);
                assert_eq!(to, "sat-1");
                hand_off_ack(&rec, &reg, "sat-1", &ack(&id, answer.0, answer.1));
            })
        );
        let owner = Locked::item_owner(&reg.locked(), &tile(AGENT));
        (end, owner)
    }

    #[tokio::test]
    async fn an_unmounted_or_hidden_body_hands_off_and_commits() {
        // The source acks `ok` at once for a body it never mounted, and after the flush for a
        // hidden one: both reach the registry as `ok`.
        let (end, owner) = claimed_with((true, None)).await;
        assert_eq!(end, ClaimEnd::Committed);
        assert_eq!(owner, MAIN_LABEL);
    }

    #[tokio::test]
    async fn a_visible_body_acks_visible_retires_nothing_and_the_claim_is_pending() {
        let (end, owner) = claimed_with((false, Some(reason::VISIBLE))).await;
        assert_eq!(
            end,
            ClaimEnd::Pending {
                reason: reason::VISIBLE.to_owned()
            }
        );
        assert_eq!(owner, "sat-1");
    }

    #[tokio::test]
    async fn a_body_turned_visible_during_the_flush_acks_visible_and_stays() {
        // The source looks again after its flush; its late `visible` aborts like `dirty`.
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        rec.clear();
        let (key, body) = (tile(AGENT), facts());
        let (end, ()) = tokio::join!(
            claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true),
            while_waiting(&reg, || {
                let (_, id) = handed_off(&rec);
                // The flush runs; the ack comes after it.
                assert!(!reg.is_locked());
                hand_off_ack(&rec, &reg, "sat-1", &ack(&id, false, Some(reason::VISIBLE)));
            })
        );
        assert!(matches!(end, ClaimEnd::Pending { ref reason } if reason == "visible"));
        assert_eq!(Locked::item_owner(&reg.locked(), &tile(AGENT)), "sat-1");
        assert!(rec.events(moves::MOVE_ABORTED_EVENT).is_empty());
    }

    #[tokio::test]
    async fn a_dirty_body_acks_dirty_and_the_claim_is_pending() {
        let (end, owner) = claimed_with((false, Some(reason::DIRTY))).await;
        assert!(matches!(end, ClaimEnd::Pending { ref reason } if reason == "dirty"));
        assert_eq!(owner, "sat-1");
    }

    #[tokio::test]
    async fn a_committed_claim_focuses_nothing() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        rec.clear();
        let (key, body) = (tile(AGENT), facts());
        let (end, ()) = tokio::join!(
            claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true),
            while_waiting(&reg, || {
                let (_, id) = handed_off(&rec);
                hand_off_ack(&rec, &reg, "sat-1", &ack(&id, true, None));
            })
        );
        assert_eq!(end, ClaimEnd::Committed);
        assert!(focused(&rec).is_empty(), "a claim calls no WindowHost::focus");
    }

    #[tokio::test]
    async fn a_body_held_through_a_tab_key_is_pending_held_and_moves_nothing() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        rec.clear();
        let end = claim_item(&rec, &reg, MAIN_LABEL, &tile(DOC), &facts(), true).await;
        assert_eq!(
            end,
            ClaimEnd::Pending {
                reason: reason::HELD.to_owned()
            }
        );
        assert!(rec.events(HAND_OFF_EVENT).is_empty());
    }

    #[tokio::test]
    async fn a_holder_swapped_to_a_tab_key_before_the_move_is_held() {
        // The claim reads nothing before `start_move`: the holder `start_move` reads under the
        // key's lock is the one that counts. Here the tile's own key is with `sat-1` when the
        // claim is asked for, and swapped for the tab key before the move begins.
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(DOC)]);
        reg.return_to_main(&rec, &tile(DOC)).unwrap();
        reg.reassign_item(&rec, &tab("a.md"), "sat-1").unwrap();
        rec.clear();
        let end = claim_item(&rec, &reg, MAIN_LABEL, &tile(DOC), &facts(), true).await;
        assert_eq!(
            end,
            ClaimEnd::Pending {
                reason: reason::HELD.to_owned()
            }
        );
        assert!(rec.events(HAND_OFF_EVENT).is_empty());
        assert_eq!(Locked::item_owner(&reg.locked(), &tab("a.md")), "sat-1");
    }

    #[tokio::test]
    async fn a_body_already_here_is_already_here() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let end = claim_item(&rec, &reg, MAIN_LABEL, &tile(AGENT), &facts(), true).await;
        assert_eq!(end, ClaimEnd::AlreadyHere);
    }

    #[tokio::test]
    async fn a_remote_terminal_is_refused_and_not_kept() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        rec.clear();
        let remote = BodyFacts {
            terminal: Some(TerminalFacts {
                machine: Some("studio".to_owned()),
                can_move_terminals: false,
            }),
            ..facts()
        };
        let end = claim_item(&rec, &reg, MAIN_LABEL, &tile(AGENT), &remote, true).await;
        assert!(
            matches!(end, ClaimEnd::Refused { ref reason, .. } if !waits(reason)),
            "{end:?}"
        );
        assert!(rec.events(HAND_OFF_EVENT).is_empty());
    }

    #[tokio::test]
    async fn a_late_or_non_owner_ack_is_ignored() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        rec.clear();
        let (key, body) = (tile(AGENT), facts());
        let (end, ()) = tokio::join!(
            claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true),
            while_waiting(&reg, || {
                let (_, id) = handed_off(&rec);
                assert_eq!(
                    hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&id, true, None)),
                    AckOutcome::Ignored
                );
                hand_off_ack(&rec, &reg, "sat-1", &ack(&id, true, None));
                assert_eq!(
                    hand_off_ack(&rec, &reg, "sat-1", &ack(&id, false, None)),
                    AckOutcome::Ignored
                );
            })
        );
        assert_eq!(end, ClaimEnd::Committed);
    }

    #[tokio::test]
    async fn a_tab_or_layout_key_is_refused_not_tile_and_nothing_moves() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        rec.clear();
        let layout = ItemKey {
            kind: "layout".to_owned(),
            ..tab("l-1")
        };
        for key in [tab("a.md"), layout] {
            let end = claim_item(&rec, &reg, MAIN_LABEL, &key, &facts(), true).await;
            assert_eq!(end, refused(reason::NOT_TILE), "{}", key.kind);
        }
        assert!(rec.fx.borrow().is_empty());
        assert_eq!(Locked::item_owner(&reg.locked(), &tab("a.md")), "sat-1");
        assert_eq!(tab("a.md").kind, TAB_ITEM_KIND);
    }

    #[tokio::test]
    async fn a_claim_during_the_freeze_is_refused_frozen() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile(AGENT)]);
        Locked::freeze_membership(&mut reg.locked(), Frozen::Switch);
        rec.clear();
        let end = claim_item(&rec, &reg, MAIN_LABEL, &tile(AGENT), &facts(), true).await;
        assert_eq!(end, refused(reason::FROZEN));
        assert!(rec.events(HAND_OFF_EVENT).is_empty());
        assert!(Locked::claims_ref(&reg.locked()).is_empty(), "nothing is kept");
    }
}

/// Pending claims and the one event that re-runs each: a row per cell of the story's table.
#[cfg(test)]
mod pending {
    use super::super::moves::{on_timer, window_gone, window_ready, MoveTimer, HAND_OFF_MS};
    use super::super::moves::bench::*;
    use super::super::moves::{hand_off_ack, HAND_OFF_EVENT};
    use super::super::registry::Locked;
    use super::super::MAIN_LABEL;
    use super::tests::*;
    use super::*;

    /// A doc tile with no tab: its own key holds its body, and it may move into a satellite
    /// (an agent tile is a terminal tile, which this build keeps out of satellites).
    const PAGE: &str = "doc:org:team/b.md";

    type Answer = (bool, Option<&'static str>);
    const OK: Answer = (true, None);
    const VISIBLE: Answer = (false, Some(reason::VISIBLE));
    const DIRTY: Answer = (false, Some(reason::DIRTY));

    thread_local! {
        /// The hand-offs this test has answered.
        static ANSWERED: std::cell::RefCell<BTreeSet<String>> = Default::default();
    }

    /// Forgets the answered hand-offs: a new registry numbers its moves afresh.
    fn fresh() {
        ANSWERED.with(|a| a.borrow_mut().clear());
    }

    /// The owner answers the newest hand-off not yet answered `answer`, once a flight has
    /// sent it.
    async fn answers(rec: &Rec<'_>, reg: &WindowRegistry, answer: Answer) {
        let next = || {
            rec.events(HAND_OFF_EVENT)
                .into_iter()
                .rev()
                .map(|(to, p)| (to, p["moveId"].as_str().unwrap().to_owned()))
                .find(|(_, id)| ANSWERED.with(|a| !a.borrow().contains(id)))
        };
        for _ in 0..8 {
            if next().is_some() {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(!reg.is_locked(), "the claim waits with the registry's lock free");
        let (to, id) = next().expect("a hand-off was sent");
        ANSWERED.with(|a| a.borrow_mut().insert(id.clone()));
        hand_off_ack(rec, reg, &to, &ack(&id, answer.0, answer.1));
    }

    /// `claimer` claims `key` and the owner answers `answer`.
    async fn claim(
        rec: &Rec<'_>,
        reg: &WindowRegistry,
        claimer: &str,
        key: &ItemKey,
        answer: Answer,
    ) -> ClaimEnd {
        let body = facts();
        let (end, ()) = tokio::join!(
            claim_item(rec, reg, claimer, key, &body, true),
            answers(rec, reg, answer)
        );
        end
    }

    /// Runs the due claims, the owner answering `answer`.
    async fn rerun(rec: &Rec<'_>, reg: &WindowRegistry, answer: Answer) {
        tokio::join!(run_due(rec, reg, true), answers(rec, reg, answer));
    }

    /// Runs the due claims and checks none flew.
    async fn none_due(rec: &Rec<'_>, reg: &WindowRegistry) {
        let before = rec.events(HAND_OFF_EVENT).len();
        run_due(rec, reg, true).await;
        assert_eq!(rec.events(HAND_OFF_EVENT).len(), before, "no claim flew");
    }

    fn waiting(reg: &WindowRegistry) -> Vec<(String, String)> {
        Locked::claims_ref(&reg.locked())
            .claims
            .iter()
            .filter_map(|c| match &c.phase {
                Phase::Pending { reason, .. } => Some((c.claimer.clone(), reason.clone())),
                Phase::Flight { .. } => None,
            })
            .collect()
    }

    fn owner(reg: &WindowRegistry) -> String {
        Locked::owner_of_body(&reg.locked(), PAGE, &facts())
    }

    fn pending(claimer: &str, why: &str) -> Vec<(String, String)> {
        vec![(claimer.to_owned(), why.to_owned())]
    }

    /// `sat-1` and `sat-2` are open and `sat-1` owns `PAGE`.
    fn two_satellites(rec: &Rec<'_>) {
        satellite(rec, "sat-1", &[tile(PAGE)]);
        satellite(rec, "sat-2", &[]);
    }

    fn movable(rec: &Rec<'_>, reg: &WindowRegistry, caller: &str) -> bool {
        body_movable(rec, reg, caller, &tile(PAGE))
    }

    /// Today a satellite holds one item, so a claim into one that holds another is refused,
    /// not kept pending: it is never re-run. Multi-item satellites change this row.
    #[tokio::test]
    async fn a_claim_into_an_occupied_satellite_is_refused_and_not_kept() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tile("doc:org:team/c.md")]);
        rec.clear();
        let end = claim_item(&rec, &reg, "sat-1", &tile(PAGE), &facts(), true).await;
        assert_eq!(end, refused(reason::OCCUPIED));
        assert!(rec.events(HAND_OFF_EVENT).is_empty());
        assert!(Locked::claims_ref(&reg.locked()).is_empty());
        assert!(
            !rec.fx.borrow().iter().any(|f| matches!(f, Fx::Slice(_))),
            "a claim refused before its move is never booked, so no claimed set changes"
        );
        assert_eq!(owner(&reg), MAIN_LABEL);
    }

    #[tokio::test]
    async fn a_claim_made_again_after_a_withdraw_in_flight_is_kept() {
        fresh();
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        let body = facts();
        let key = tile(PAGE);
        let (end, ()) = tokio::join!(
            claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true),
            async {
                tokio::task::yield_now().await;
                ClaimBook::withdraw_claim(Locked::claim_book(&mut reg.locked()), MAIN_LABEL, &key);
                let again = claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true).await;
                assert_eq!(
                    again,
                    ClaimEnd::Pending {
                        reason: reason::MOVING.to_owned()
                    }
                );
                // The claim made again marked the flight, so it flies once more.
                answers(&rec, &reg, VISIBLE).await;
                answers(&rec, &reg, VISIBLE).await;
            }
        );
        assert_eq!(
            end,
            ClaimEnd::Pending {
                reason: reason::VISIBLE.to_owned()
            }
        );
        assert_eq!(waiting(&reg), pending(MAIN_LABEL, reason::VISIBLE));
        assert!(movable(&rec, &reg, "sat-1"));
        rerun(&rec, &reg, OK).await;
        assert_eq!(owner(&reg), MAIN_LABEL);
    }

    #[test]
    fn a_flight_lands_only_into_the_claim_it_flew_for() {
        let mut book = ClaimBook::default();
        let key = tile(PAGE);
        let body = facts();
        let seen: Seen = ("sat-1".to_owned(), key.clone());
        let first = ClaimBook::book(&mut book, MAIN_LABEL, &key, &body, seen.clone());
        // The claimer reloaded, and claimed the key again.
        ClaimBook::drop_claimer(&mut book, MAIN_LABEL);
        let second = ClaimBook::book(&mut book, MAIN_LABEL, &key, &body, seen.clone());
        assert_ne!(first, second);
        let gone = refused(reason::GONE);
        assert!(!ClaimBook::land(&mut book, MAIN_LABEL, &key, first, &gone, seen.clone()));
        assert_eq!(book.claims.len(), 1, "the old flight leaves the new claim alone");
        let visible = ClaimEnd::Pending {
            reason: reason::VISIBLE.to_owned(),
        };
        ClaimBook::land(&mut book, MAIN_LABEL, &key, second, &visible, seen);
        assert!(matches!(book.claims[0].phase, Phase::Pending { .. }));
    }

    #[test]
    fn a_second_booking_leaves_a_claim_in_flight_alone() {
        let mut book = ClaimBook::default();
        let key = tile(PAGE);
        let body = facts();
        let seen: Seen = ("sat-1".to_owned(), key.clone());
        // Two claims by one claimer reached the move before either booked.
        let first = ClaimBook::book(&mut book, MAIN_LABEL, &key, &body, seen.clone());
        book.claims[0].phase = Phase::Flight {
            seen: seen.clone(),
            marked: true,
            withdrawn: true,
        };
        let second = ClaimBook::book(&mut book, MAIN_LABEL, &key, &body, seen.clone());
        assert_eq!(first, second);
        assert_eq!(book.claims.len(), 1);
        assert!(matches!(
            book.claims[0].phase,
            Phase::Flight {
                marked: true,
                withdrawn: true,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn a_landing_runs_the_claims_due_it_held_back() {
        fresh();
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        claim(&rec, &reg, "sat-2", &tile(PAGE), VISIBLE).await;
        claim(&rec, &reg, MAIN_LABEL, &tile(PAGE), VISIBLE).await;
        assert!(movable(&rec, &reg, "sat-1"));
        // `sat-2` takes another item, so its claim's flight is refused `occupied` at once,
        // while `main`'s, due too, waited behind it.
        let other = tile("doc:org:team/c.md");
        reg.reassign_item(&rec, &other, "sat-2").unwrap();
        rec.clear();
        run_due(&rec, &reg, true).await;
        assert_eq!(
            waiting(&reg),
            pending(MAIN_LABEL, reason::VISIBLE),
            "sat-2's refused claim is dropped, and main's is still due"
        );
        assert!(rec.fx.borrow().contains(&Fx::ClaimsDue), "the landing ran the claims due");
        rerun(&rec, &reg, OK).await;
        assert_eq!(owner(&reg), MAIN_LABEL);
    }

    #[tokio::test]
    async fn visible_is_re_run_by_the_owners_movable_report() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        let end = claim(&rec, &reg, MAIN_LABEL, &tile(PAGE), VISIBLE).await;
        assert_eq!(end, ClaimEnd::Pending { reason: reason::VISIBLE.to_owned() });
        assert_eq!(waiting(&reg), pending(MAIN_LABEL, reason::VISIBLE));
        assert!(!movable(&rec, &reg, "sat-2"), "only the owner's report counts");
        none_due(&rec, &reg).await;
        assert!(movable(&rec, &reg, "sat-1"));
        rerun(&rec, &reg, OK).await;
        assert_eq!(owner(&reg), MAIN_LABEL);
        assert!(Locked::claims_ref(&reg.locked()).is_empty());
    }

    #[tokio::test]
    async fn visible_is_re_run_by_an_owner_change_and_the_claimed_set_moves() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        claim(&rec, &reg, MAIN_LABEL, &tile(PAGE), VISIBLE).await;
        assert_eq!(slice(&reg, "sat-1").claimed, [PAGE]);
        assert!(slice(&reg, MAIN_LABEL).claimed.is_empty());
        rec.clear();
        reg.reassign_item(&rec, &tile(PAGE), "sat-2").unwrap();
        assert!(rec.fx.borrow().contains(&Fx::ClaimsDue));
        assert!(slice(&reg, "sat-1").claimed.is_empty());
        assert_eq!(slice(&reg, "sat-2").claimed, [PAGE]);
        rerun(&rec, &reg, VISIBLE).await;
        assert_eq!(handed_off(&rec).0, "sat-2");
        assert_eq!(waiting(&reg), pending(MAIN_LABEL, reason::VISIBLE));
    }

    #[tokio::test]
    async fn visible_and_dirty_are_never_re_run_by_their_own_abort() {
        for answer in [VISIBLE, DIRTY] {
            fresh();
            let reg = WindowRegistry::new();
            let rec = Rec::new(&reg);
            two_satellites(&rec);
            claim(&rec, &reg, MAIN_LABEL, &tile(PAGE), answer).await;
            none_due(&rec, &reg).await;
            assert_eq!(waiting(&reg), pending(MAIN_LABEL, answer.1.unwrap()));
        }
    }

    #[tokio::test]
    async fn dirty_is_re_run_by_the_owners_movable_report() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        claim(&rec, &reg, MAIN_LABEL, &tile(PAGE), DIRTY).await;
        assert!(movable(&rec, &reg, "sat-1"));
        rerun(&rec, &reg, OK).await;
        assert_eq!(owner(&reg), MAIN_LABEL);
    }

    #[tokio::test]
    async fn moving_is_re_run_when_the_other_move_commits() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        let body = facts();
        let key = tile(PAGE);
        let (first, ()) = tokio::join!(claim_item(&rec, &reg, "sat-2", &key, &body, true), async {
            tokio::task::yield_now().await;
            let second = claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true).await;
            assert_eq!(second, ClaimEnd::Pending { reason: reason::MOVING.to_owned() });
            answers(&rec, &reg, OK).await;
        });
        assert_eq!(first, ClaimEnd::Committed);
        assert_eq!(waiting(&reg), pending(MAIN_LABEL, reason::MOVING));
        rerun(&rec, &reg, VISIBLE).await;
        assert_eq!(handed_off(&rec).0, "sat-2", "the claim asks the new owner");
    }

    #[tokio::test]
    async fn moving_after_a_dirty_abort_waits_on_dirty() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        let body = facts();
        let key = tile(PAGE);
        let (first, ()) = tokio::join!(claim_item(&rec, &reg, "sat-2", &key, &body, true), async {
            tokio::task::yield_now().await;
            claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true).await;
            answers(&rec, &reg, DIRTY).await;
        });
        assert_eq!(first, ClaimEnd::Pending { reason: reason::DIRTY.to_owned() });
        assert_eq!(
            waiting(&reg),
            vec![
                ("sat-2".to_owned(), reason::DIRTY.to_owned()),
                (MAIN_LABEL.to_owned(), reason::DIRTY.to_owned()),
            ]
        );
        none_due(&rec, &reg).await;
    }

    #[tokio::test(start_paused = true)]
    async fn no_ack_is_re_run_by_the_owners_ready_and_never_by_a_timer() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        let body = facts();
        let key = tile(PAGE);
        let (end, ()) = tokio::join!(claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true), async {
            tokio::task::yield_now().await;
            let (_, id) = handed_off(&rec);
            on_timer(&rec, &reg, &MoveTimer::HandOff(id));
        });
        assert_eq!(end, ClaimEnd::Pending { reason: reason::NO_ACK.to_owned() });
        tokio::time::sleep(std::time::Duration::from_millis(HAND_OFF_MS * 5)).await;
        none_due(&rec, &reg).await;
        window_ready(&rec, &reg, "sat-1").unwrap();
        rerun(&rec, &reg, OK).await;
        assert_eq!(owner(&reg), MAIN_LABEL);
    }

    #[tokio::test]
    async fn held_is_re_run_by_a_holder_change() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        satellite(&rec, "sat-1", &[tab("a.md")]);
        satellite(&rec, "sat-2", &[]);
        let end = claim_item(&rec, &reg, "sat-2", &tile(DOC), &facts(), true).await;
        assert_eq!(end, ClaimEnd::Pending { reason: reason::HELD.to_owned() });
        none_due(&rec, &reg).await;
        reg.return_to_main(&rec, &tab("a.md")).unwrap();
        rerun(&rec, &reg, OK).await;
        assert_eq!(
            Locked::owner_of_body(&reg.locked(), DOC, &facts()),
            "sat-2"
        );
    }

    #[tokio::test]
    async fn one_pending_claim_per_window_per_key() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        claim(&rec, &reg, MAIN_LABEL, &tile(PAGE), VISIBLE).await;
        claim(&rec, &reg, MAIN_LABEL, &tile(PAGE), DIRTY).await;
        assert_eq!(waiting(&reg), pending(MAIN_LABEL, reason::DIRTY));
    }

    #[tokio::test]
    async fn two_claimers_give_one_winner() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        satellite(&rec, "sat-3", &[]);
        claim(&rec, &reg, "sat-2", &tile(PAGE), VISIBLE).await;
        claim(&rec, &reg, "sat-3", &tile(PAGE), VISIBLE).await;
        assert!(movable(&rec, &reg, "sat-1"));
        let before = rec.events(HAND_OFF_EVENT).len();
        rerun(&rec, &reg, OK).await;
        assert_eq!(rec.events(HAND_OFF_EVENT).len(), before + 1, "one flight per key");
        assert_eq!(owner(&reg), "sat-2", "the first claimer wins");
        // The loser's owner changed: it asks the winner, which shows the tile.
        rerun(&rec, &reg, VISIBLE).await;
        assert_eq!(handed_off(&rec).0, "sat-2");
        assert_eq!(waiting(&reg), pending("sat-3", reason::VISIBLE));
    }

    #[tokio::test]
    async fn an_event_during_the_flight_marks_it_and_it_flies_once_more() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        let body = facts();
        let key = tile(PAGE);
        let (end, ()) = tokio::join!(claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true), async {
            tokio::task::yield_now().await;
            assert!(movable(&rec, &reg, "sat-1"));
            answers(&rec, &reg, VISIBLE).await;
            answers(&rec, &reg, OK).await;
        });
        assert_eq!(end, ClaimEnd::Committed);
        assert_eq!(rec.events(HAND_OFF_EVENT).len(), 2);
    }

    #[tokio::test]
    async fn the_claimed_set_stays_while_a_claim_is_pending_or_in_flight() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        let body = facts();
        let key = tile(PAGE);
        tokio::join!(claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true), async {
            tokio::task::yield_now().await;
            assert_eq!(slice(&reg, "sat-1").claimed, [PAGE], "in flight");
            answers(&rec, &reg, VISIBLE).await;
        });
        assert_eq!(slice(&reg, "sat-1").claimed, [PAGE], "pending");
        ClaimBook::withdraw_claim(Locked::claim_book(&mut reg.locked()), MAIN_LABEL, &key);
        Locked::claims_changed(&mut reg.locked(), &rec);
        assert!(slice(&reg, "sat-1").claimed.is_empty());
    }

    #[tokio::test]
    async fn a_withdraw_in_flight_drops_the_claim_once_it_lands() {
        for (answer, owner_after) in [(OK, MAIN_LABEL), (VISIBLE, "sat-1")] {
            fresh();
            let reg = WindowRegistry::new();
            let rec = Rec::new(&reg);
            two_satellites(&rec);
            let body = facts();
            let key = tile(PAGE);
            tokio::join!(claim_item(&rec, &reg, MAIN_LABEL, &key, &body, true), async {
                tokio::task::yield_now().await;
                ClaimBook::withdraw_claim(Locked::claim_book(&mut reg.locked()), MAIN_LABEL, &key);
                answers(&rec, &reg, answer).await;
            });
            assert!(Locked::claims_ref(&reg.locked()).is_empty());
            assert_eq!(owner(&reg), owner_after);
        }
    }

    #[tokio::test]
    async fn a_closed_or_reloaded_claimer_drops_its_claims() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        claim(&rec, &reg, "sat-2", &tile(PAGE), VISIBLE).await;
        claim(&rec, &reg, MAIN_LABEL, &tile(PAGE), VISIBLE).await;
        window_gone(&rec, &reg, "sat-2");
        assert_eq!(waiting(&reg), pending(MAIN_LABEL, reason::VISIBLE));
        window_ready(&rec, &reg, MAIN_LABEL).unwrap();
        assert!(Locked::claims_ref(&reg.locked()).is_empty());
        assert!(slice(&reg, "sat-1").claimed.is_empty());
    }

    #[tokio::test]
    async fn return_to_main_while_a_satellite_shows_it_re_runs_its_claim() {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        two_satellites(&rec);
        claim(&rec, &reg, "sat-2", &tile(PAGE), VISIBLE).await;
        reg.return_to_main(&rec, &tile(PAGE)).unwrap();
        rerun(&rec, &reg, OK).await;
        assert_eq!(handed_off(&rec).0, MAIN_LABEL);
        assert_eq!(owner(&reg), "sat-2");
    }
}
