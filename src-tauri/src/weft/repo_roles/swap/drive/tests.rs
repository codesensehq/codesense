// SPDX-License-Identifier: MIT
use super::super::tests::{hold, live_holders, on, ready_swap, start, FakeHost, Org, NOTE, NOW};
use super::*;
use crate::weft::role_inbox::{role_snapshot, send_role_message_commit, AcceptKind};

fn timers() -> SwapTimers {
    SwapTimers {
        ready_timeout: 180,
        reject_window: 3,
        drain_timeout: 600,
        poll: 2,
        old_exit_wait: 30,
    }
}

fn send(roles: &RepoRoles, text: &str) {
    send_role_message_commit(
        &roles.teams[0].1,
        "sender",
        "coordinator",
        text,
        None,
        None,
        None,
        "h",
        NOW,
        None,
        None,
        None,
    )
    .unwrap();
}

fn pending(roles: &RepoRoles) -> i64 {
    role_snapshot(&roles.teams[0].1.conn().unwrap(), "coordinator")
        .unwrap()
        .0
}

fn started(roles: &RepoRoles, host: &FakeHost) -> SwapRecord {
    hold(roles, "old", false);
    let settings = on();
    Swapper { roles, host }
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap()
}

/// A swap where the successor said it is ready at `NOW + 2`; the reject window ends at `NOW + 5`.
fn ready_at_2(roles: &RepoRoles, host: &FakeHost) -> SwapRecord {
    let swap = started(roles, host);
    Swapper { roles, host }
        .ready("coordinator", swap.new.as_deref().unwrap(), "g", "n", NOW + 2)
        .unwrap()
}

// A started swap: the successor is launched but holds nothing, the note is frozen,
// the old holder keeps the role, and nothing is typed into the old terminal.
#[test]
fn a_started_swap_leaves_the_role_with_the_old_holder_and_types_nothing() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = started(&roles, &host);

    assert_eq!(swap.state, SwapState::Starting);
    assert_eq!(host.launched.borrow().len(), 1);
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW),
        vec!["old"],
        "the successor registers nothing until the transfer"
    );
    assert!(roles.check_note_writable("coordinator", NOW).is_err());
    Swapper {
        roles: &roles,
        host: &host,
    }
    .tick("coordinator", &timers(), NOW + 1)
    .unwrap();
    assert!(host.old_pty_input.borrow().is_empty());
    assert!(host.told.borrow().is_empty(), "nothing is said until ready");
}

#[test]
fn a_host_that_cannot_refresh_refuses_before_anything_launches() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    *host.refuse_refresh.borrow_mut() =
        Some("Context refresh needs an updated terminal server".into());
    hold(&roles, "old", false);
    let settings = on();
    let err = Swapper {
        roles: &roles,
        host: &host,
    }
    .start(&start(&settings, Some(NOTE), false), NOW)
    .unwrap_err();
    assert_eq!(
        err.to_string(),
        "Context refresh needs an updated terminal server"
    );
    assert!(host.launched.borrow().is_empty());
    assert!(roles.swap_get("coordinator", NOW).unwrap().is_none());
    assert!(roles.check_note_writable("coordinator", NOW).is_ok());
}

// The ready check
#[test]
fn a_successor_that_never_says_ready_rolls_the_swap_back_at_three_minutes() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = started(&roles, &host);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };

    assert_eq!(
        swapper.tick("coordinator", &timers(), NOW + 179).unwrap(),
        Tick::Waiting(Wait::Successor)
    );
    let Tick::RolledBack(why) = swapper.tick("coordinator", &timers(), NOW + 180).unwrap() else {
        panic!("the swap should roll back at the timeout");
    };
    assert!(why.contains("in time"));
    let journal = roles.swap_get("coordinator", NOW + 180).unwrap().unwrap();
    assert_eq!(journal.state, SwapState::RolledBack);
    assert_eq!(host.stopped.borrow().as_slice(), [swap.new.unwrap()]);
    assert!(roles.check_note_writable("coordinator", NOW + 180).is_ok());
    // The old holder's registration is untouched (its short ttl has lapsed by now,
    // as nothing renewed it in this test).
    assert_eq!(live_holders(&roles.repo.conn().unwrap(), NOW), vec!["old"]);
}

#[test]
fn a_successor_that_dies_before_ready_rolls_the_swap_back_at_once() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = started(&roles, &host);
    host.alive.borrow_mut().remove(swap.new.as_deref().unwrap());
    assert!(matches!(
        Swapper {
            roles: &roles,
            host: &host
        }
        .tick("coordinator", &timers(), NOW + 1)
        .unwrap(),
        Tick::RolledBack(_)
    ));
}

#[test]
fn a_successor_still_on_a_startup_screen_cannot_say_ready() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = started(&roles, &host);
    let new = swap.new.unwrap();
    *host.successor.borrow_mut() = Some(SuccessorState::Starting);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let refused = swapper.ready("coordinator", &new, "g", "n", NOW + 1);
    assert!(matches!(refused, Err(SwapError::StillStarting(_))));
    assert_eq!(
        roles.swap_get("coordinator", NOW + 1).unwrap().unwrap().state,
        SwapState::Starting
    );
    *host.successor.borrow_mut() = None;
    swapper.ready("coordinator", &new, "g", "n", NOW + 2).unwrap();
}

#[test]
fn ready_posts_the_successors_goal_and_next_to_the_old_holder_once() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = started(&roles, &host);
    let new = swap.new.unwrap();
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    swapper
        .ready("coordinator", &new, "Ship it", "Run the tests", NOW + 1)
        .unwrap();
    swapper
        .ready("coordinator", &new, "Ship it", "Run the tests", NOW + 2)
        .unwrap();
    assert_eq!(
        host.told.borrow().as_slice(),
        [(
            "coordinator".to_string(),
            "Ship it".to_string(),
            "Run the tests".to_string()
        )]
    );
    assert!(host.old_pty_input.borrow().is_empty());
}

#[test]
fn the_old_holder_can_reject_inside_the_window_and_the_swap_rolls_back() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let swap = ready_at_2(&roles, &host);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    assert_eq!(
        swapper.tick("coordinator", &timers(), NOW + 4).unwrap(),
        Tick::Waiting(Wait::RejectWindow)
    );
    swapper
        .reject("coordinator", "old", "that's the wrong goal", NOW + 4)
        .unwrap();
    let journal = roles.swap_get("coordinator", NOW + 4).unwrap().unwrap();
    assert_eq!(journal.state, SwapState::RolledBack);
    assert_eq!(
        journal.reason.as_deref(),
        Some("rejected: that's the wrong goal")
    );
    assert_eq!(host.stopped.borrow().as_slice(), [swap.new.unwrap()]);
    assert!(roles.check_note_writable("coordinator", NOW + 4).is_ok());
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 4),
        vec!["old"]
    );
    assert_eq!(
        swapper.tick("coordinator", &timers(), NOW + 9).unwrap(),
        Tick::Nothing
    );
}

// The drain: it waits, and never interrupts.
#[test]
fn the_swap_waits_while_the_agent_is_mid_turn() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_at_2(&roles, &host);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    *host.holder.borrow_mut() = Some(HolderState::Busy);
    for at in [5, 8, 11] {
        assert_eq!(
            swapper.tick("coordinator", &timers(), NOW + at).unwrap(),
            Tick::Waiting(Wait::Drain(DrainWait::Busy))
        );
    }
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 11),
        vec!["old"]
    );
    *host.holder.borrow_mut() = None;
    assert!(matches!(
        swapper.tick("coordinator", &timers(), NOW + 12).unwrap(),
        Tick::Transferred(_)
    ));
    assert!(host.old_pty_input.borrow().is_empty());
    assert!(host.stopped.borrow().is_empty(), "nothing was stopped");
}

#[test]
fn the_swap_waits_while_text_is_typed_and_not_sent() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_at_2(&roles, &host);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    *host.draft.borrow_mut() = Some(Draft::Typed);
    assert_eq!(
        swapper.tick("coordinator", &timers(), NOW + 6).unwrap(),
        Tick::Waiting(Wait::Drain(DrainWait::Typing))
    );
    // A host that can't say keeps the swap waiting too.
    *host.draft.borrow_mut() = Some(Draft::Unknown);
    assert_eq!(
        swapper.tick("coordinator", &timers(), NOW + 7).unwrap(),
        Tick::Waiting(Wait::Drain(DrainWait::Unreadable))
    );
    *host.draft.borrow_mut() = Some(Draft::Empty);
    assert!(matches!(
        swapper.tick("coordinator", &timers(), NOW + 8).unwrap(),
        Tick::Transferred(_)
    ));
    assert!(host.old_pty_input.borrow().is_empty());
}

#[test]
fn an_old_holder_that_exits_during_the_drain_rolls_the_swap_back() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_at_2(&roles, &host);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    *host.holder.borrow_mut() = Some(HolderState::Busy);
    swapper.tick("coordinator", &timers(), NOW + 6).unwrap();
    *host.holder.borrow_mut() = Some(HolderState::Gone);
    assert!(matches!(
        swapper.tick("coordinator", &timers(), NOW + 7).unwrap(),
        Tick::RolledBack(_)
    ));
    assert_eq!(host.stopped.borrow().len(), 1);
}

#[test]
fn a_drain_that_never_ends_rolls_back_so_the_note_is_not_frozen_for_good() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_at_2(&roles, &host);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    *host.holder.borrow_mut() = Some(HolderState::Busy);
    assert!(matches!(
        swapper.tick("coordinator", &timers(), NOW + 604).unwrap(),
        Tick::Waiting(_)
    ));
    assert!(matches!(
        swapper.tick("coordinator", &timers(), NOW + 605).unwrap(),
        Tick::RolledBack(_)
    ));
    assert!(roles.check_note_writable("coordinator", NOW + 605).is_ok());
}

// Mail
#[test]
fn claimed_and_accepted_mail_finish_before_the_transfer_and_new_mail_goes_to_the_successor() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let generation = hold(&roles, "old", false);
    for text in ["m1", "m2", "m3"] {
        send(&roles, text);
    }
    // m1 accepted, m2 claimed, m3 still pending.
    let taken = roles
        .claim("coordinator", "old", generation, 2, NOW, 60)
        .unwrap();
    assert_eq!(taken.len(), 2);
    let receipt = roles
        .accept(
            taken[0].delivery_id,
            &taken[0].claim_token,
            "old",
            generation,
            AcceptKind::Work,
            "",
            NOW,
        )
        .unwrap();

    let settings = on();
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    let swap = swapper
        .start(&start(&settings, Some(NOTE), false), NOW + 1)
        .unwrap();
    swapper
        .ready("coordinator", swap.new.as_deref().unwrap(), "g", "n", NOW + 2)
        .unwrap();

    // Mail sent now, and the pending m3, are not for the old holder.
    send(&roles, "m4");
    assert!(roles
        .claim("coordinator", "old", generation, 10, NOW + 3, 60)
        .unwrap()
        .is_empty());
    assert_eq!(pending(&roles), 2);

    assert_eq!(
        swapper.tick("coordinator", &timers(), NOW + 6).unwrap(),
        Tick::Waiting(Wait::Drain(DrainWait::Mail(2)))
    );
    // The accepted one is acknowledged; the claimed one is still held.
    roles
        .ack(
            taken[0].delivery_id,
            &taken[0].claim_token,
            "old",
            generation,
            &receipt,
            NOW + 7,
        )
        .unwrap();
    assert_eq!(
        swapper.tick("coordinator", &timers(), NOW + 8).unwrap(),
        Tick::Waiting(Wait::Drain(DrainWait::Mail(1)))
    );
    let receipt = roles
        .accept(
            taken[1].delivery_id,
            &taken[1].claim_token,
            "old",
            generation,
            AcceptKind::NoWork,
            "not mine",
            NOW + 9,
        )
        .unwrap();
    roles
        .ack(
            taken[1].delivery_id,
            &taken[1].claim_token,
            "old",
            generation,
            &receipt,
            NOW + 9,
        )
        .unwrap();
    let Tick::Transferred(done) = swapper.tick("coordinator", &timers(), NOW + 10).unwrap() else {
        panic!("both finished, so the role moves");
    };

    // The new holder gets exactly the mail the old one never took.
    let new = swap.new.unwrap();
    let mut texts: Vec<String> = roles
        .claim("coordinator", &new, done.generation, 10, NOW + 11, 60)
        .unwrap()
        .into_iter()
        .map(|d| d.text)
        .collect();
    texts.sort();
    assert_eq!(texts, ["m3", "m4"]);
    assert!(roles
        .claim("coordinator", &new, done.generation, 10, NOW + 12, 60)
        .unwrap()
        .is_empty());
    assert_eq!(pending(&roles), 0);
}

#[test]
fn a_rolled_back_swap_lets_the_old_holder_claim_again() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    let generation = hold(&roles, "old", false);
    send(&roles, "m1");
    let settings = on();
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    swapper
        .start(&start(&settings, Some(NOTE), false), NOW)
        .unwrap();
    assert!(roles
        .claim("coordinator", "old", generation, 10, NOW + 1, 60)
        .unwrap()
        .is_empty());
    swapper.rollback("coordinator", "test", NOW + 2).unwrap();
    assert_eq!(
        roles
            .claim("coordinator", "old", generation, 10, NOW + 3, 60)
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn a_finished_transfer_registers_the_successor_with_a_live_ttl() {
    let org = Org::new();
    let roles = org.roles();
    let host = FakeHost::default();
    ready_swap(&roles, &host);
    let swapper = Swapper {
        roles: &roles,
        host: &host,
    };
    // ready_swap readied at NOW + 1, so the window ends at NOW + 4.
    assert_eq!(
        swapper.tick("coordinator", &timers(), NOW + 2).unwrap(),
        Tick::Waiting(Wait::RejectWindow)
    );
    let Tick::Transferred(done) = swapper.tick("coordinator", &timers(), NOW + 4).unwrap() else {
        panic!("quiet holder, so the role moves");
    };
    assert_eq!(done.expires_at, NOW + 4 + 15);
    assert_eq!(
        live_holders(&roles.repo.conn().unwrap(), NOW + 5),
        vec!["new-1"]
    );
}
