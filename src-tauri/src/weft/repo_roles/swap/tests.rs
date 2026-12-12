// SPDX-License-Identifier: MIT
use std::cell::RefCell;
use std::collections::BTreeSet;

use tempfile::TempDir;

use super::*;
use crate::weft::repo_roles::LineKind;
use crate::weft::role_inbox::{
    renew_session_registrations, RegisterOptions, RoleInboxError, SessionLiveness,
};
use crate::weft::store::WeftStore;

pub(super) const NOW: i64 = 1_000;
pub(super) const NOTE: &str =
    "# Goal\nShip the thing\n\n## Done so far\nA lot\n\n## Next action\nRun the tests\n";

pub(super) struct Org {
    dir: TempDir,
}

impl Org {
    pub(super) fn new() -> Self {
        Self {
            dir: TempDir::new().unwrap(),
        }
    }

    pub(super) fn store(&self, name: &str) -> WeftStore {
        WeftStore::open(self.dir.path().join(format!("{name}.sqlite3"))).unwrap()
    }

    pub(super) fn roles(&self) -> RepoRoles {
        RepoRoles::new(
            self.store("repo"),
            "alpha",
            vec![("alpha".into(), self.store("alpha"))],
        )
    }
}

#[derive(Default)]
pub(super) struct FakeHost {
    pub(super) launched: RefCell<Vec<(String, String)>>,
    pub(super) stopped: RefCell<Vec<String>>,
    pub(super) alive: RefCell<BTreeSet<String>>,
    pub(super) freed: RefCell<Vec<String>>,
    pub(super) fail_launch: RefCell<Option<String>>,
    /// Refuses `can_refresh` with this sentence.
    pub(super) refuse_refresh: RefCell<Option<String>>,
    /// Overrides the successor's state; absent, a live session is ready.
    pub(super) successor: RefCell<Option<SuccessorState>>,
    /// The old holder's state and prompt line; absent, idle and empty.
    pub(super) holder: RefCell<Option<HolderState>>,
    pub(super) draft: RefCell<Option<Draft>>,
    /// What the old holder was told in its inbox: (role, goal, next).
    pub(super) told: RefCell<Vec<(String, String, String)>>,
    /// Every input the swap wrote to the old holder's terminal. Nothing should.
    pub(super) old_pty_input: RefCell<Vec<String>>,
    /// Each `hold_recovery(instance, held)` the swap asked for.
    pub(super) recovery: RefCell<Vec<(String, bool)>>,
    /// The old tab's label; absent, the usual one.
    pub(super) label: RefCell<Option<Option<HolderLabel>>>,
    /// What the swap did after the role moved, in order.
    pub(super) calls: RefCell<Vec<String>>,
    pub(super) retired: RefCell<Vec<String>>,
    pub(super) inherited: RefCell<Vec<(String, String)>>,
    /// The old tab is gone: `inherit_slot` is refused.
    pub(super) old_tab_gone: RefCell<bool>,
    pub(super) revealed: RefCell<Vec<(String, Option<String>)>>,
    pub(super) fail_reveal: RefCell<bool>,
    pub(super) stopped_old: RefCell<Vec<String>>,
    pub(super) fail_stop_old: RefCell<bool>,
    /// The old process outlives its stop.
    pub(super) old_survives_stop: RefCell<bool>,
    pub(super) renamed: RefCell<Vec<(HolderLabel, String)>>,
    pub(super) fail_rename: RefCell<bool>,
    pub(super) swapped: RefCell<Vec<SwapMoved>>,
    pub(super) tokens: RefCell<Option<u64>>,
}

pub(super) fn lead_label() -> HolderLabel {
    HolderLabel {
        handle: "_worker/acme/web/lead".into(),
        name: "Lead".into(),
        workspace: Some("w1".into()),
    }
}

impl SwapHost for FakeHost {
    fn launch_successor(
        &self,
        role: &str,
        old: &SwapHolder,
        _packet: &str,
    ) -> Result<String, String> {
        if let Some(why) = self.fail_launch.borrow().clone() {
            return Err(why);
        }
        let session = format!("new-{}", self.launched.borrow().len() + 1);
        self.launched
            .borrow_mut()
            .push((role.to_string(), old.instance.clone()));
        self.alive.borrow_mut().insert(session.clone());
        Ok(session)
    }

    fn stop_successor(&self, session: &str) {
        self.stopped.borrow_mut().push(session.to_string());
        self.alive.borrow_mut().remove(session);
    }

    fn session_alive(&self, session: &str) -> bool {
        self.alive.borrow().contains(session)
    }

    fn note_role_free(&self, role: &str, _reason: &str) {
        self.freed.borrow_mut().push(role.to_string());
    }

    fn can_refresh(&self, _old_session: &str) -> Result<(), String> {
        match self.refuse_refresh.borrow().clone() {
            Some(why) => Err(why),
            None => Ok(()),
        }
    }

    fn successor_state(&self, session: &str) -> SuccessorState {
        if let Some(state) = *self.successor.borrow() {
            return state;
        }
        if self.alive.borrow().contains(session) {
            SuccessorState::Ready
        } else {
            SuccessorState::Gone
        }
    }

    fn holder_state(&self, _old: &SwapHolder) -> HolderState {
        self.holder.borrow().unwrap_or(HolderState::Idle)
    }

    fn holder_draft(&self, _old: &SwapHolder) -> Draft {
        self.draft.borrow().unwrap_or(Draft::Empty)
    }

    fn tell_old_holder(&self, role: &str, _old: &SwapHolder, goal: &str, next: &str) {
        self.told
            .borrow_mut()
            .push((role.to_string(), goal.to_string(), next.to_string()));
    }

    fn hold_recovery(&self, old: &SwapHolder, held: bool) {
        self.recovery.borrow_mut().push((old.instance.clone(), held));
    }

    fn holder_label(&self, _old: &SwapHolder) -> Option<HolderLabel> {
        match self.label.borrow().clone() {
            Some(label) => label,
            None => Some(lead_label()),
        }
    }

    fn retire_old(&self, session: &str) {
        self.calls.borrow_mut().push("retire".into());
        self.retired.borrow_mut().push(session.to_string());
    }

    fn inherit_slot(&self, old: &str, new: &str) -> Result<(), String> {
        self.calls.borrow_mut().push("inherit".into());
        if *self.old_tab_gone.borrow() {
            return Err(format!("no such session: {old}"));
        }
        self.inherited
            .borrow_mut()
            .push((old.to_string(), new.to_string()));
        Ok(())
    }

    fn reveal_successor(&self, new: &str, workspace: Option<&str>) -> Result<(), String> {
        self.calls.borrow_mut().push("reveal".into());
        if *self.fail_reveal.borrow() {
            return Err("no tab".into());
        }
        self.revealed
            .borrow_mut()
            .push((new.to_string(), workspace.map(str::to_string)));
        Ok(())
    }

    fn stop_old(&self, old: &str) -> Result<(), String> {
        self.calls.borrow_mut().push("stop".into());
        self.stopped_old.borrow_mut().push(old.to_string());
        if *self.fail_stop_old.borrow() {
            return Err("the host didn't answer".into());
        }
        if !*self.old_survives_stop.borrow() {
            self.alive.borrow_mut().remove(old);
        }
        Ok(())
    }

    fn take_over_identity(&self, label: &HolderLabel, _old: &str, new: &str) -> Result<(), String> {
        self.calls.borrow_mut().push("identity".into());
        if *self.fail_rename.borrow() {
            return Err("the host didn't answer".into());
        }
        self.renamed
            .borrow_mut()
            .push((label.clone(), new.to_string()));
        Ok(())
    }

    fn successor_tokens(&self, _session: &str) -> Option<u64> {
        *self.tokens.borrow()
    }

    fn announce_swapped(&self, moved: &SwapMoved) {
        self.calls.borrow_mut().push("announce".into());
        self.swapped.borrow_mut().push(moved.clone());
    }
}

pub(super) fn hold(roles: &RepoRoles, instance: &str, exclusive: bool) -> i64 {
    let options = RegisterOptions {
        session_id: Some(instance.to_string()),
        exclusive,
        ttl_secs: 15,
    };
    roles
        .register("coordinator", instance, &options, NOW)
        .unwrap()
        .generation
}

pub(super) fn on() -> Handoff {
    Handoff::default()
}

pub(super) fn start<'a>(settings: &'a Handoff, note: Option<&'a str>, remote: bool) -> StartRequest<'a> {
    StartRequest {
        role: "coordinator",
        instance: "old",
        note,
        settings,
        remote,
    }
}

pub(super) fn live_holders(conn: &rusqlite::Connection, now: i64) -> Vec<String> {
    let mut stmt = conn
        .prepare(
            "SELECT instance_id FROM wv_role_registration \
             WHERE role='coordinator' AND expires_at > ?1 ORDER BY instance_id",
        )
        .unwrap();
    let rows = stmt
        .query_map([now], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    rows
}

/// A swap taken as far as `ready`, with its successor live.
pub(super) fn ready_swap(roles: &RepoRoles, host: &FakeHost) -> SwapRecord {
    hold(roles, "old", false);
    let swapper = Swapper { roles, host };
    let settings = on();
    let started = swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();
    let new = started.new.clone().unwrap();
    swapper
        .ready("coordinator", &new, "Ship it", "Run the tests", NOW + 1)
        .unwrap()
}

// plain-word refusals
#[test]
fn handoff_off_and_an_empty_goal_or_next_are_refused_in_plain_words() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };

    let off = Handoff {
        enabled: false,
        ..Handoff::default()
    };
    let e = swapper
        .start(&start(&off, Some(NOTE), false), NOW)
        .unwrap_err();
    assert_eq!(e.to_string(), "Handoff is off for this agent.");

    let settings = on();
    for note in [
        None,
        Some(""),
        Some("# Goal\n\n# Next action\nGo\n"),
        Some("# Goal\nShip\n\n# Next action\n   \n"),
        Some("# Goal\nShip\n"),
        Some("# Next action\nGo\n"),
        Some("No headings, only prose"),
    ] {
        let e = swapper
            .start(&start(&settings, note, false), NOW)
            .unwrap_err();
        assert_eq!(
            e.to_string(),
            "Your role note needs a Goal and a Next action before handing off.",
            "{note:?}"
        );
    }
    // None of them journaled, froze or launched anything.
    assert_eq!(roles.swap_get("coordinator", NOW).unwrap(), None);
    assert!(host.launched.borrow().is_empty());
    roles.check_note_writable("coordinator", NOW).unwrap();
}

#[test]
fn the_remote_refusal_is_plain_and_changes_nothing() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    let e = swapper
        .start(&start(&settings, Some(NOTE), true), NOW)
        .unwrap_err();
    assert_eq!(
        e.to_string(),
        "Context refresh isn't available on remote machines yet"
    );
    assert_eq!(roles.swap_get("coordinator", NOW).unwrap(), None);
    assert!(host.launched.borrow().is_empty());
}

#[test]
fn a_caller_that_does_not_hold_the_role_cannot_start_a_swap() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    let e = swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap_err();
    assert!(matches!(e, SwapError::NotHolder(_)), "{e}");
    assert!(host.launched.borrow().is_empty());
}

// snapshot and freeze
#[test]
fn start_snapshots_the_note_into_the_journal_and_freezes_note_writes() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    let started = swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();

    assert_eq!(started.state, SwapState::Starting);
    assert_eq!(started.new.as_deref(), Some("new-1"));
    assert_eq!(
        host.launched.borrow().as_slice(),
        [("coordinator".to_string(), "old".to_string())]
    );

    let journal = roles.swap_get("coordinator", NOW).unwrap().unwrap();
    assert_eq!(journal.state, SwapState::Starting);
    assert_eq!(journal.packet, NOTE);
    assert_eq!(journal.packet_hash, packet_hash(NOTE));
    assert_eq!(journal.old.instance, "old");
    assert_eq!(journal.new.as_deref(), Some("new-1"));
    assert_eq!(journal.started_at, NOW);

    let frozen = roles.check_note_writable("coordinator", NOW).unwrap_err();
    assert_eq!(
        frozen.to_string(),
        "coordinator's note is frozen while it refreshes its context"
    );
}

// one swap per role
#[test]
fn a_second_trigger_while_a_swap_is_in_flight_is_refused() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();

    let e = swapper
        .start(&start(&settings, Some(NOTE), false), NOW + 1)
        .unwrap_err();
    assert_eq!(
        e.to_string(),
        "coordinator is already refreshing its context"
    );
    assert_eq!(host.launched.borrow().len(), 1, "no second successor");

    // Also while ready, and while transferring.
    swapper
        .ready("coordinator", "new-1", "g", "n", NOW + 2)
        .unwrap();
    let e = swapper
        .start(&start(&settings, Some(NOTE), false), NOW + 3)
        .unwrap_err();
    assert_eq!(
        e.to_string(),
        "coordinator is already refreshing its context"
    );
    roles
        .swap_mark_transferring("coordinator", NOW + 4)
        .unwrap();
    let e = swapper
        .start(&start(&settings, Some(NOTE), false), NOW + 5)
        .unwrap_err();
    assert_eq!(
        e.to_string(),
        "coordinator is already refreshing its context"
    );
}

#[test]
fn a_finished_or_rolled_back_swap_does_not_block_the_next_one() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();
    swapper
        .reject("coordinator", "old", "not yet", NOW + 1)
        .unwrap();
    let again = swapper
        .start(&start(&settings, Some(NOTE), false), NOW + 2)
        .unwrap();
    assert_eq!(again.state, SwapState::Starting);
    assert_eq!(again.new.as_deref(), Some("new-2"));
}

// journal and rollback
#[test]
fn a_rejected_swap_ends_rolled_back_stops_the_successor_and_unfreezes_the_note() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = ready_swap(&roles, &host);
    assert_eq!(swap.state, SwapState::Ready);
    assert_eq!(swap.goal.as_deref(), Some("Ship it"));
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };

    swapper
        .reject("coordinator", "old", "that goal is wrong", NOW + 2)
        .unwrap();

    let journal = roles.swap_get("coordinator", NOW + 2).unwrap().unwrap();
    assert_eq!(journal.state, SwapState::RolledBack);
    assert_eq!(
        journal.reason.as_deref(),
        Some("rejected: that goal is wrong")
    );
    assert_eq!(host.stopped.borrow().as_slice(), ["new-1".to_string()]);
    roles.check_note_writable("coordinator", NOW + 2).unwrap();
    // The old holder still holds, at its own generation; nothing moved.
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 2),
        vec!["old"]
    );
    assert_eq!(journal.old.generation, swap.old.generation);
    // A transfer after the rollback is refused.
    assert!(matches!(
        roles.role_transfer("coordinator", 15, NOW + 3).unwrap_err(),
        SwapError::NotRefreshing(_)
    ));
}

#[test]
fn only_the_old_holder_can_reject_and_only_the_successor_can_say_ready() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();

    assert!(matches!(
        swapper
            .reject("coordinator", "someone-else", "x", NOW)
            .unwrap_err(),
        SwapError::NotHolder(_)
    ));
    assert!(matches!(
        swapper
            .ready("coordinator", "imposter", "g", "n", NOW)
            .unwrap_err(),
        SwapError::NotSuccessor
    ));
    assert!(matches!(
        swapper
            .ready("coordinator", "new-1", "g", "  ", NOW)
            .unwrap_err(),
        SwapError::NeedsGoalNext
    ));
    assert_eq!(
        roles.swap_get("coordinator", NOW).unwrap().unwrap().state,
        SwapState::Starting
    );
}

#[test]
fn a_launch_that_fails_rolls_the_swap_back_at_once() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.fail_launch.borrow_mut() = Some("no room for another session".into());
    hold(&roles, "old", false);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    let e = swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap_err();
    assert_eq!(
        e.to_string(),
        "The context refresh didn't start: no room for another session"
    );
    let journal = roles.swap_get("coordinator", NOW).unwrap().unwrap();
    assert_eq!(journal.state, SwapState::RolledBack);
    roles.check_note_writable("coordinator", NOW).unwrap();
}

// the transfer
#[test]
fn the_transfer_never_leaves_the_role_without_a_live_holder() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_swap(&roles, &host);

    let mut probes = 0;
    let mut seen = Vec::new();
    let done = roles
        .role_transfer_probed("coordinator", 15, NOW + 5, &mut |conn| {
            probes += 1;
            let holders = live_holders(conn, NOW + 5);
            assert!(!holders.is_empty(), "probe {probes} saw no live holder");
            seen.push(holders);
        })
        .unwrap();
    assert!(probes >= 5, "the probe ran after each write, ran {probes}");
    assert_eq!(seen.first().unwrap(), &vec!["old".to_string()]);
    assert_eq!(seen.last().unwrap(), &vec!["new-1".to_string()]);

    // The same, from a second connection, after the commit.
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 5),
        vec!["new-1"]
    );
    assert_eq!(done.expires_at, NOW + 5 + 15);
    assert_eq!(
        roles
            .swap_get("coordinator", NOW + 5)
            .unwrap()
            .unwrap()
            .state,
        SwapState::Done
    );
    roles.check_note_writable("coordinator", NOW + 5).unwrap();
}

// the transfer
#[test]
fn the_new_registration_is_the_next_generation_with_ttl_15_and_is_renewed() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = ready_swap(&roles, &host);
    let done = Swapper {
        roles: &roles,
        host: &host,
    }
    .transfer("coordinator", false, NOW + 5)
    .unwrap();
    assert_eq!(done.generation, swap.old.generation + 1);

    let (generation, session, ttl, expires): (i64, Option<String>, i64, i64) = roles
        .repo
        .conn()
        .unwrap()
        .query_row(
            "SELECT generation, session_id, ttl_secs, expires_at FROM wv_role_registration \
             WHERE role='coordinator' AND instance_id='new-1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(
        (generation, session.as_deref(), ttl),
        (done.generation, Some("new-1"), 15)
    );
    assert_eq!(expires, NOW + 5 + 15);

    // The renewer keeps a live session's registration alive, at the same generation.
    let report = renew_session_registrations(&roles.repo, NOW + 10, |s| {
        if s == "new-1" {
            SessionLiveness::Live
        } else {
            SessionLiveness::Unknown
        }
    })
    .unwrap();
    assert_eq!(report.renewed, 1);
    let renewed: (i64, i64) = roles
        .repo
        .conn()
        .unwrap()
        .query_row(
            "SELECT generation, expires_at FROM wv_role_registration WHERE role='coordinator' AND instance_id='new-1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(renewed, (done.generation, NOW + 10 + 15));
}

#[test]
fn a_remote_transfer_gets_the_180_second_ttl() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_swap(&roles, &host);
    let done = Swapper {
        roles: &roles,
        host: &host,
    }
    .transfer("coordinator", true, NOW + 5)
    .unwrap();
    assert_eq!(done.expires_at, NOW + 5 + 180);
}

// the fence
#[test]
fn the_old_holders_later_release_leaves_the_new_holder_registered() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = ready_swap(&roles, &host);
    let done = Swapper {
        roles: &roles,
        host: &host,
    }
    .transfer("coordinator", false, NOW + 5)
    .unwrap();

    // 1. The app's session release (what `release_session_roles` runs): the old
    //    session ended. The repo store and the team store's mirror both.
    for store in [&roles.repo, &roles.teams[0].1] {
        renew_session_registrations(store, NOW + 6, |s| {
            if s == "old" {
                SessionLiveness::Ended
            } else {
                SessionLiveness::Unknown
            }
        })
        .unwrap();
    }
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 6),
        vec!["new-1"]
    );
    assert_eq!(
        live_holders(&roles.teams[0].1.conn().unwrap(), NOW + 6),
        vec!["new-1"]
    );

    // 2. The old process's own release_role, at its old generation.
    assert_eq!(
        roles
            .release("coordinator", "old", swap.old.generation, NOW + 7)
            .unwrap(),
        0
    );
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 7),
        vec!["new-1"]
    );

    // 3. The old instance cannot claim any more; the new one can.
    assert!(matches!(
        roles.claim("coordinator", "old", swap.old.generation, 1, NOW + 7, 60),
        Err(RoleInboxError::StaleRegistration)
    ));
    roles
        .claim("coordinator", "new-1", done.generation, 1, NOW + 7, 60)
        .unwrap();
    assert!(roles.has_live_holder("coordinator", NOW + 7).unwrap());
}

#[test]
fn a_successor_that_shares_the_old_instance_id_is_fenced_by_generation() {
    let org = Org::new();
    let roles = org.roles();
    hold(&roles, "old", false);
    // Journal by hand with the successor under the same instance id.
    roles.swap_begin("coordinator", "old", NOTE, NOW).unwrap();
    roles.swap_set_successor("coordinator", "old", NOW).unwrap();
    roles
        .swap_mark_ready("coordinator", "old", "g", "n", NOW)
        .unwrap();
    let done = roles.role_transfer("coordinator", 15, NOW + 1).unwrap();
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 1),
        vec!["old"]
    );
    // The old generation's release matches nothing; the registration stays.
    assert_eq!(
        roles
            .release("coordinator", "old", done.generation - 1, NOW + 2)
            .unwrap(),
        0
    );
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 2),
        vec!["old"]
    );
}

#[test]
fn peer_holders_of_a_shared_role_are_untouched() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "peer", false);
    ready_swap(&roles, &host);
    let before: (i64, i64) = roles
        .repo
        .conn()
        .unwrap()
        .query_row(
            "SELECT generation, expires_at FROM wv_role_registration WHERE role='coordinator' AND instance_id='peer'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    Swapper {
        roles: &roles,
        host: &host,
    }
    .transfer("coordinator", false, NOW + 5)
    .unwrap();
    let after: (i64, i64) = roles
        .repo
        .conn()
        .unwrap()
        .query_row(
            "SELECT generation, expires_at FROM wv_role_registration WHERE role='coordinator' AND instance_id='peer'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(before, after);
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 5),
        vec!["new-1", "peer"]
    );
}

#[test]
fn the_transfer_writes_released_then_taken_and_the_lease_is_the_taken_event() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_swap(&roles, &host);
    let old_lease = events::lease(&roles.repo, "coordinator", "old").unwrap();
    let done = Swapper {
        roles: &roles,
        host: &host,
    }
    .transfer("coordinator", false, NOW + 5)
    .unwrap();

    let last = events::last(&roles.repo, "coordinator").unwrap().unwrap();
    assert_eq!(
        (last.kind, last.instance.as_str()),
        (EventKind::Taken, "new-1")
    );
    assert_eq!(done.take.lease, last.id);
    assert!(
        done.take.lease > old_lease,
        "a later take has a larger lease"
    );
    assert_eq!(
        events::lease(&roles.repo, "coordinator", "new-1").unwrap(),
        done.take.lease
    );
    // The event before it is the old holder's release.
    let released: (String, String) = roles
        .repo
        .conn()
        .unwrap()
        .query_row(
            "SELECT kind, instance FROM wv_role_event WHERE id=?1",
            [last.id - 1],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(released, ("released".to_string(), "old".to_string()));
    // The chat reads it as a handoff.
    assert_eq!(done.take.lines.len(), 1);
    assert_eq!(done.take.lines[0].kind, LineKind::HandedOff);
    // The session's holds name the new lease and both sessions.
    let holds = roles.holds_of_session("new-1", NOW + 5).unwrap();
    assert_eq!(holds.len(), 1);
    assert_eq!(holds[0].lease, done.take.lease);
    assert_eq!(
        holds[0].former_sessions,
        vec!["old".to_string(), "new-1".to_string()]
    );
}

#[test]
fn a_transfer_with_a_changed_old_registration_fails_whole_and_rolls_back() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_swap(&roles, &host);
    // The old registration lapsed and was re-made: another generation.
    hold_after_lapse(&roles);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let e = swapper
        .transfer("coordinator", false, NOW + 100)
        .unwrap_err();
    assert!(
        matches!(e, SwapError::Store(RoleInboxError::StaleRegistration)),
        "{e}"
    );
    assert_eq!(
        roles
            .swap_get("coordinator", NOW + 100)
            .unwrap()
            .unwrap()
            .state,
        SwapState::RolledBack
    );
    assert_eq!(host.stopped.borrow().as_slice(), ["new-1".to_string()]);
    // Nothing of the new holder was written.
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 100),
        vec!["old"]
    );
    assert_eq!(
        events::last(&roles.repo, "coordinator")
            .unwrap()
            .unwrap()
            .instance,
        "old"
    );
}

fn hold_after_lapse(roles: &RepoRoles) {
    let options = RegisterOptions {
        session_id: Some("old".into()),
        exclusive: false,
        ttl_secs: 15,
    };
    roles
        .register("coordinator", "old", &options, NOW + 100)
        .unwrap();
}

// startup reconcile
#[test]
fn startup_rolls_back_a_swap_left_at_starting_or_ready() {
    for stage in ["starting", "ready"] {
        let org = Org::new();
        let roles = org.roles();
        let host = FakeHost::default();
        hold(&roles, "old", false);
        let swapper = Swapper {
            roles: &roles,
            host: &host,
        };
        let settings = on();
        swapper
            .start(&start(&settings, Some(NOTE), false), NOW)
            .unwrap();
        if stage == "ready" {
            swapper
                .ready("coordinator", "new-1", "g", "n", NOW)
                .unwrap();
        }
        // The app quit: a fresh process reconciles, with the successor gone or not.
        let fresh = FakeHost::default();
        fresh.alive.borrow_mut().insert("new-1".into());
        let out = Swapper {
            roles: &roles,
            host: &fresh,
        }
        .reconcile(NOW + 60)
        .unwrap();
        assert_eq!(
            out,
            vec![("coordinator".to_string(), Reconciled::RolledBack)],
            "{stage}"
        );
        let journal = roles.swap_get("coordinator", NOW + 60).unwrap().unwrap();
        assert_eq!(journal.state, SwapState::RolledBack, "{stage}");
        assert_eq!(
            fresh.stopped.borrow().as_slice(),
            ["new-1".to_string()],
            "{stage}"
        );
        roles.check_note_writable("coordinator", NOW + 60).unwrap();
        assert!(roles.swaps_in_flight().unwrap().is_empty());
    }
}

// startup reconcile
#[test]
fn startup_finishes_a_transfer_whose_successor_is_live() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = ready_swap(&roles, &host);
    roles
        .swap_mark_transferring("coordinator", NOW + 2)
        .unwrap();
    // Crash before the transaction: the journal says transferring.
    let out = Swapper {
        roles: &roles,
        host: &host,
    }
    .reconcile(NOW + 3)
    .unwrap();
    assert_eq!(out, vec![("coordinator".to_string(), Reconciled::Finished)]);
    assert_eq!(
        roles
            .swap_get("coordinator", NOW + 3)
            .unwrap()
            .unwrap()
            .state,
        SwapState::Done
    );
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 3),
        vec!["new-1"]
    );
    let generation: i64 = roles
        .repo
        .conn()
        .unwrap()
        .query_row(
            "SELECT generation FROM wv_role_registration WHERE role='coordinator' AND instance_id='new-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(generation, swap.old.generation + 1);
    assert!(host.stopped.borrow().is_empty());
    // A second startup finds nothing in flight.
    assert!(Swapper {
        roles: &roles,
        host: &host
    }
    .reconcile(NOW + 4)
    .unwrap()
    .is_empty());
}

// startup reconcile
#[test]
fn startup_leaves_the_role_with_the_old_holder_when_the_successor_died_mid_transfer() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_swap(&roles, &host);
    roles
        .swap_mark_transferring("coordinator", NOW + 2)
        .unwrap();
    host.alive.borrow_mut().clear();

    let out = Swapper {
        roles: &roles,
        host: &host,
    }
    .reconcile(NOW + 3)
    .unwrap();
    assert_eq!(
        out,
        vec![("coordinator".to_string(), Reconciled::OldKeepsRole)]
    );
    assert_eq!(
        roles
            .swap_get("coordinator", NOW + 3)
            .unwrap()
            .unwrap()
            .state,
        SwapState::RolledBack
    );
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 3),
        vec!["old"]
    );
    assert!(host.freed.borrow().is_empty());
}

// startup reconcile
#[test]
fn startup_leaves_the_role_free_and_tells_the_inbox_when_both_are_gone() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_swap(&roles, &host);
    roles
        .swap_mark_transferring("coordinator", NOW + 2)
        .unwrap();
    host.alive.borrow_mut().clear();

    // The old holder's registration lapsed while the app was down.
    let out = Swapper {
        roles: &roles,
        host: &host,
    }
    .reconcile(NOW + 500)
    .unwrap();
    assert_eq!(
        out,
        vec![("coordinator".to_string(), Reconciled::RoleLeftFree)]
    );
    assert_eq!(
        roles
            .swap_get("coordinator", NOW + 500)
            .unwrap()
            .unwrap()
            .state,
        SwapState::RolledBack
    );
    assert_eq!(host.freed.borrow().as_slice(), ["coordinator".to_string()]);
    assert!(!roles.has_live_holder("coordinator", NOW + 500).unwrap());
    roles.check_note_writable("coordinator", NOW + 500).unwrap();
}

#[test]
fn a_swap_of_one_role_does_not_touch_another_roles_journal_or_note() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    roles
        .register(
            "reviewer",
            "r1",
            &RegisterOptions {
                session_id: Some("r1".into()),
                exclusive: false,
                ttl_secs: 15,
            },
            NOW,
        )
        .unwrap();
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();
    roles.check_note_writable("reviewer", NOW).unwrap();
    assert_eq!(roles.swap_get("reviewer", NOW).unwrap(), None);
    assert_eq!(roles.swaps_in_flight().unwrap().len(), 1);
}

#[test]
fn the_packet_is_read_from_goal_and_next_action_headings() {
    let packet = read_packet(Some(
        "## Goal:\nA\nB\n\n### Open threads\nx\n\n# Next Action\nC\n",
    ))
    .unwrap();
    assert_eq!(
        packet,
        Packet {
            goal: "A\nB".into(),
            next: "C".into()
        }
    );
    assert!(read_packet(Some("# Goal\nA\n## Open threads\nNext action: C")).is_err());
}

// ---- after the role moves: the successor's tab, the old process, the old name ----

fn view_timers() -> SwapTimers {
    SwapTimers {
        ready_timeout: 180,
        reject_window: 3,
        drain_timeout: 600,
        poll: 2,
        old_exit_wait: 30,
    }
}

/// A swap whose role has moved: the successor is `new-1` and the old holder `old`.
fn moved_swap(roles: &RepoRoles, host: &FakeHost) -> SwapRecord {
    let swap = ready_swap(roles, host);
    let tick = Swapper { roles, host }
        .tick("coordinator", &view_timers(), NOW + 10)
        .unwrap();
    assert!(matches!(tick, Tick::Transferred(_)), "{tick:?}");
    swap
}

fn look(roles: &RepoRoles, host: &FakeHost, at: i64) -> Tick {
    Swapper { roles, host }
        .tick("coordinator", &view_timers(), at)
        .unwrap()
}

#[test]
fn the_successor_takes_the_old_slot_and_name_once_the_role_has_moved() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.tokens.borrow_mut() = Some(4_200);
    host.alive.borrow_mut().insert("old".into());
    moved_swap(&roles, &host);

    // The old process is cut off from CodeSense as the role moves, before anything else.
    assert_eq!(host.calls.borrow().as_slice(), ["retire"]);
    assert_eq!(live_holders(&roles.repo.conn().unwrap(), NOW + 10), vec!["new-1"]);

    let Tick::Completed(moved) = look(&roles, &host, NOW + 12) else {
        panic!("the swap should finish");
    };
    assert_eq!(
        host.calls.borrow().as_slice(),
        ["retire", "retire", "inherit", "stop", "identity", "announce"],
        "fence, then the slot, then the stop; the name once the old one is gone"
    );
    assert_eq!(
        host.inherited.borrow().as_slice(),
        [("old".to_string(), "new-1".to_string())]
    );
    assert_eq!(host.stopped_old.borrow().as_slice(), ["old"]);
    assert_eq!(
        host.renamed.borrow().as_slice(),
        [(lead_label(), "new-1".to_string())]
    );
    assert_eq!(moved.old_session, "old");
    assert_eq!(moved.new_session, "new-1");
    assert_eq!(moved.role, "coordinator");
    assert_eq!(moved.at, NOW + 12);
    assert_eq!(moved.tokens, Some(4_200));
    assert_eq!(moved.slot, SlotMove::Inherited);
    assert_eq!(host.swapped.borrow().as_slice(), [moved]);
    assert!(roles.views_pending().unwrap().is_empty());
    assert_eq!(look(&roles, &host, NOW + 14), Tick::Nothing);
    assert_eq!(host.swapped.borrow().len(), 1, "announced once");
    assert!(host.old_pty_input.borrow().is_empty());
}

#[test]
fn the_new_name_waits_for_the_old_process_to_exit_and_never_forever() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    host.alive.borrow_mut().insert("old".into());
    *host.old_survives_stop.borrow_mut() = true;
    moved_swap(&roles, &host);

    assert_eq!(
        look(&roles, &host, NOW + 12),
        Tick::Waiting(Wait::Settling(ViewWait::OldExit))
    );
    assert!(host.renamed.borrow().is_empty());
    // The slot moved and the stop was asked for once, however often it is looked at.
    look(&roles, &host, NOW + 14);
    assert_eq!(host.stopped_old.borrow().len(), 1);
    assert_eq!(host.inherited.borrow().len(), 1);

    // It exits: the successor takes the name.
    host.alive.borrow_mut().remove("old");
    assert!(matches!(look(&roles, &host, NOW + 16), Tick::Completed(_)));
    assert_eq!(host.renamed.borrow().len(), 1);
}

#[test]
fn an_old_process_that_will_not_exit_does_not_hold_the_name_forever() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    host.alive.borrow_mut().insert("old".into());
    *host.old_survives_stop.borrow_mut() = true;
    moved_swap(&roles, &host);
    assert!(matches!(look(&roles, &host, NOW + 12), Tick::Waiting(_)));
    assert!(matches!(look(&roles, &host, NOW + 10 + 30), Tick::Completed(_)));
}

#[test]
fn a_stop_that_fails_leaves_the_swap_done() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.fail_stop_old.borrow_mut() = true;
    moved_swap(&roles, &host);
    assert!(matches!(look(&roles, &host, NOW + 12), Tick::Completed(_)));
    assert_eq!(host.stopped_old.borrow().as_slice(), ["old"], "it was tried");
    assert_eq!(live_holders(&roles.repo.conn().unwrap(), NOW + 12), vec!["new-1"]);
    assert_eq!(host.swapped.borrow().len(), 1);
}

#[test]
fn an_old_tab_that_is_gone_falls_back_to_a_plain_reveal_in_its_workspace() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.old_tab_gone.borrow_mut() = true;
    moved_swap(&roles, &host);
    let Tick::Completed(moved) = look(&roles, &host, NOW + 12) else {
        panic!("the swap should finish");
    };
    assert_eq!(moved.slot, SlotMove::Revealed);
    assert_eq!(
        host.revealed.borrow().as_slice(),
        [("new-1".to_string(), Some("w1".to_string()))]
    );
    assert_eq!(host.renamed.borrow().len(), 1, "it still takes the old name");
}

#[test]
fn a_reveal_without_a_known_old_workspace_uses_the_successors_own() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.old_tab_gone.borrow_mut() = true;
    *host.label.borrow_mut() = Some(Some(HolderLabel {
        workspace: None,
        ..lead_label()
    }));
    moved_swap(&roles, &host);
    assert!(matches!(look(&roles, &host, NOW + 12), Tick::Completed(_)));
    assert_eq!(
        host.revealed.borrow().as_slice(),
        [("new-1".to_string(), None)]
    );
}

#[test]
fn a_successor_that_cannot_be_shown_is_tried_again_not_left_hidden() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.old_tab_gone.borrow_mut() = true;
    *host.fail_reveal.borrow_mut() = true;
    moved_swap(&roles, &host);
    assert_eq!(
        look(&roles, &host, NOW + 12),
        Tick::Waiting(Wait::Settling(ViewWait::Slot))
    );
    assert!(host.stopped_old.borrow().is_empty(), "the old one stays until it is shown");
    *host.fail_reveal.borrow_mut() = false;
    assert!(matches!(look(&roles, &host, NOW + 14), Tick::Completed(_)));
}

#[test]
fn a_rename_that_fails_is_retried_and_announced_once() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.fail_rename.borrow_mut() = true;
    moved_swap(&roles, &host);
    assert_eq!(
        look(&roles, &host, NOW + 12),
        Tick::Waiting(Wait::Settling(ViewWait::Name))
    );
    assert!(host.swapped.borrow().is_empty());
    *host.fail_rename.borrow_mut() = false;
    assert!(matches!(look(&roles, &host, NOW + 14), Tick::Completed(_)));
    assert_eq!(host.swapped.borrow().len(), 1);
    assert_eq!(host.inherited.borrow().len(), 1, "the slot moved once");
}

#[test]
fn an_old_tab_with_no_known_label_still_moves_the_slot() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.label.borrow_mut() = Some(None);
    moved_swap(&roles, &host);
    assert!(matches!(look(&roles, &host, NOW + 12), Tick::Completed(_)));
    assert!(host.renamed.borrow().is_empty());
    assert_eq!(host.inherited.borrow().len(), 1);
}

#[test]
fn a_new_swap_waits_while_the_last_one_settles() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    moved_swap(&roles, &host);
    let settings = on();
    let e = Swapper {
        roles: &roles,
        host: &host,
    }
    .start(
        &StartRequest {
            instance: "new-1",
            ..start(&settings, Some(NOTE), false)
        },
        NOW + 11,
    )
    .unwrap_err();
    assert_eq!(e.to_string(), "coordinator is already refreshing its context");
    look(&roles, &host, NOW + 12);
}

#[test]
fn the_old_holders_guarded_recovery_is_held_for_the_whole_swap_and_freed_on_rollback() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = ready_swap(&roles, &host);
    assert_eq!(host.recovery.borrow().as_slice(), [("old".to_string(), true)]);
    Swapper {
        roles: &roles,
        host: &host,
    }
    .reject("coordinator", "old", "not yet", NOW + 3)
    .unwrap();
    assert_eq!(
        host.recovery.borrow().as_slice(),
        [("old".to_string(), true), ("old".to_string(), false)]
    );
    assert!(host.old_pty_input.borrow().is_empty());
    let _ = swap;
}

#[test]
fn the_hold_stays_through_the_transfer() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    moved_swap(&roles, &host);
    assert_eq!(host.recovery.borrow().as_slice(), [("old".to_string(), true)]);
}

// restart

#[test]
fn startup_finishes_the_slot_move_and_the_rename_of_a_transfer_the_exit_cut_short() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_swap(&roles, &host);
    roles.swap_mark_transferring("coordinator", NOW + 5).unwrap();

    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settled = swapper.reconcile(NOW + 20).unwrap();
    assert_eq!(settled, vec![("coordinator".to_string(), Reconciled::Finished)]);
    assert_eq!(live_holders(&roles.repo.conn().unwrap(), NOW + 20), vec!["new-1"]);
    assert_eq!(
        host.inherited.borrow().as_slice(),
        [("old".to_string(), "new-1".to_string())]
    );
    assert_eq!(host.renamed.borrow().len(), 1);
    assert_eq!(host.swapped.borrow().len(), 1);
    assert!(host.retired.borrow().contains(&"old".to_string()));

    // Again: nothing is owed, nothing repeats.
    let calls = host.calls.borrow().len();
    assert!(swapper.reconcile(NOW + 30).unwrap().is_empty());
    assert_eq!(host.calls.borrow().len(), calls);
    assert_eq!(host.swapped.borrow().len(), 1);
}

#[test]
fn startup_finishes_a_move_whose_role_transferred_before_the_exit() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    host.alive.borrow_mut().insert("old".into());
    *host.old_survives_stop.borrow_mut() = true;
    moved_swap(&roles, &host);
    // The app exits with the old process still running; it is back later, the old one
    // gone, and the swap journal already `done`.
    assert!(roles.swaps_in_flight().unwrap().is_empty());
    host.alive.borrow_mut().remove("old");
    let calls_before = host.inherited.borrow().len();
    let settled = Swapper {
        roles: &roles,
        host: &host,
    }
    .reconcile(NOW + 500)
    .unwrap();
    assert!(settled.is_empty());
    assert_eq!(host.inherited.borrow().len(), calls_before + 1);
    assert_eq!(host.renamed.borrow().len(), 1);
    assert_eq!(host.swapped.borrow().len(), 1);
}

#[test]
fn a_successor_gone_mid_transfer_leaves_no_move_owed() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    let swap = ready_swap_again(&roles, &host);
    roles.swap_mark_transferring("coordinator", NOW + 5).unwrap();
    host.alive.borrow_mut().remove(swap.new.as_deref().unwrap());
    Swapper {
        roles: &roles,
        host: &host,
    }
    .reconcile(NOW + 20)
    .unwrap();
    assert!(roles.views_pending().unwrap().is_empty());
    assert!(host.inherited.borrow().is_empty());
    assert_eq!(
        host.recovery.borrow().last(),
        Some(&("old".to_string(), false)),
        "the old holder is freed to be woken the usual way"
    );
}

fn ready_swap_again(roles: &RepoRoles, host: &FakeHost) -> SwapRecord {
    let swapper = Swapper { roles, host };
    let settings = on();
    let started = swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();
    let new = started.new.clone().unwrap();
    swapper
        .ready("coordinator", &new, "g", "n", NOW + 1)
        .unwrap()
}

// Codex starts and goes quiet its own way, but the swap after the transfer is the same.
#[test]
fn a_codex_swap_finishes_through_the_same_steps() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    hold(&roles, "old", false);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let settings = on();
    let started = swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();
    let new = started.new.clone().unwrap();
    // The engine hasn't reported the successor's start: it can't say it is ready.
    *host.successor.borrow_mut() = Some(SuccessorState::Starting);
    assert!(matches!(
        swapper.ready("coordinator", &new, "g", "n", NOW + 1),
        Err(SwapError::StillStarting(_))
    ));
    *host.successor.borrow_mut() = Some(SuccessorState::Ready);
    swapper.ready("coordinator", &new, "g", "n", NOW + 2).unwrap();
    // The old Codex is mid-turn, then quiet.
    *host.holder.borrow_mut() = Some(HolderState::Busy);
    assert_eq!(
        swapper.tick("coordinator", &view_timers(), NOW + 6).unwrap(),
        Tick::Waiting(Wait::Drain(DrainWait::Busy))
    );
    *host.holder.borrow_mut() = Some(HolderState::Idle);
    assert!(matches!(
        swapper.tick("coordinator", &view_timers(), NOW + 8).unwrap(),
        Tick::Transferred(_)
    ));
    assert!(matches!(
        swapper.tick("coordinator", &view_timers(), NOW + 10).unwrap(),
        Tick::Completed(_)
    ));
    assert_eq!(
        host.calls.borrow().as_slice(),
        ["retire", "retire", "inherit", "stop", "identity", "announce"]
    );
    assert!(host.old_pty_input.borrow().is_empty());
}
