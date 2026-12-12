// SPDX-License-Identifier: MIT
//! Generic agent control: the params each action takes, which frames may be driven, who drove
//! a page when it called a verb, the confirm policy and its audit row, and the action event.
use serde_json::{json, Value};

use super::drive::{
    attributed, confirm_audit_line, drivable, generic_event, generic_op, is_generic,
    may_click_confirm_under, ConfirmCtx, ConfirmPolicy, Driver, Driving, CONFIRM_POLICY, SETTLE_MS,
};
use crate::dashboard_stream::frame::{FrameGrant, FrameMessage, FramePolicy, FrameStore};

fn grant(team: bool) -> FrameGrant {
    FrameGrant {
        frame_id: String::new(),
        principal: "42".into(),
        dashboard: "/ctx/content/page.html".into(),
        slot: "centre".into(),
        team: team.then(|| crate::dashboard_stream::frame::FrameTeam {
            org: "acme".into(),
            team: "dev".into(),
        }),
        scope: "open".into(),
    }
}

fn op(action: &str, args: Value) -> Result<serde_json::Map<String, Value>, String> {
    generic_op(action, &args)
}

#[test]
fn generic_names_never_collide_with_declared_actions() {
    for action in [
        "click", "type", "press", "select", "scroll", "hover", "show",
    ] {
        assert!(is_generic(action));
    }
    assert!(!is_generic("gmail.filter"));
    assert!(!is_generic("Click"));
}

#[test]
fn each_action_takes_its_own_arguments() {
    let typed = op(
        "type",
        json!({"ref": "e12", "text": "invoice", "submit": true, "pace": "instant"}),
    )
    .unwrap();
    assert_eq!(typed["kind"], "act");
    assert_eq!(typed["action"], "type");
    assert_eq!(typed["text"], "invoice");
    assert!(op("click", json!({"ref": "e3"})).is_ok());
    assert!(op("hover", json!({"ref": "e3"})).is_ok());
    // Pointing the person at something: a ref, nothing else.
    assert!(op("show", json!({"ref": "e3"})).is_ok());
    assert!(op("show", json!({})).unwrap_err().contains("needs a ref"));
    assert!(op("show", json!({"ref": "e3", "text": "x"}))
        .unwrap_err()
        .contains("takes no argument text"));
    assert!(op("press", json!({"key": "Enter"})).is_ok());
    assert!(op("press", json!({"ref": "e1", "key": "Shift+Tab"})).is_ok());
    assert!(op("select", json!({"ref": "e4", "option": "Oldest"})).is_ok());
    assert!(op("scroll", json!({"direction": "down"})).is_ok());
    assert!(op("scroll", json!({"ref": "e9"})).is_ok());

    let refused = |action: &str, args: Value| op(action, args).unwrap_err();
    assert!(refused("click", json!({})).contains("needs a ref"));
    assert!(refused("click", json!({"ref": "#send"})).contains("like e12"));
    assert!(refused("click", json!({"ref": "e1", "text": "x"})).contains("takes no argument text"));
    assert!(refused("type", json!({"ref": "e1"})).contains("needs text"));
    assert!(refused("type", json!({"ref": "e1", "text": "x", "pace": "slow"})).contains("pace"));
    assert!(refused("type", json!({"ref": "e1", "text": "x", "submit": "yes"})).contains("submit"));
    let long = "x".repeat(super::drive::MAX_TEXT + 1);
    assert!(refused("type", json!({"ref": "e1", "text": long})).contains("at most"));
    assert!(refused("press", json!({})).contains("needs a key"));
    assert!(refused("select", json!({"ref": "e1", "option": " "})).contains("needs an option"));
    assert!(refused("scroll", json!({"direction": "left"})).contains("up or down"));
    assert!(refused("scroll", json!({})).contains("needs a ref"));
    assert!(refused("click", json!(["e1"])).contains("must be an object"));
    assert!(refused("gmail.filter", json!({})).contains("not a generic action"));
}

#[test]
fn only_top_level_private_or_team_frames_are_drivable() {
    let store = FrameStore::default();
    let mint = |document: &str, team: bool, message: Option<FrameMessage>| {
        store.mint(
            9321,
            grant(team),
            "/ctx".into(),
            document.into(),
            "/ctx".into(),
            FramePolicy::default(),
            message,
        )
    };
    assert!(drivable(&mint("/ctx/content/page.html", false, None)).is_ok());
    let team = mint("/ctx/content/apps/mail/tiles/inbox.html", true, None);
    assert!(drivable(&team).is_ok());
    assert!(drivable(&mint("builtin:inbox", false, None)).is_err());
    let message = FrameMessage {
        org: "acme".into(),
        team: "dev".into(),
        message_id: 7,
    };
    assert!(drivable(&mint("/ctx/content/page.html", false, Some(message))).is_err());
}

#[test]
fn a_verb_called_while_an_agent_drives_the_page_is_the_agents() {
    let driving = Driving::default();
    let driver = Driver {
        session: "tab-1".into(),
        agent: "Helper".into(),
    };
    assert_eq!(driving.driver_of("frame-1", 0), None);
    driving.begin("frame-1", driver.clone());
    // While the action runs, however long it takes.
    assert_eq!(
        driving.driver_of("frame-1", 1_000_000),
        Some(driver.clone())
    );
    driving.settle("frame-1", 100);
    assert_eq!(
        driving.driver_of("frame-1", 100 + SETTLE_MS),
        Some(driver.clone())
    );
    assert_eq!(driving.driver_of("frame-1", 101 + SETTLE_MS), None);
    // Another frame was never driven.
    assert_eq!(driving.driver_of("frame-2", 0), None);

    let event = json!({"kind": "app-verb", "phase": "sent", "what": "mail.draft"});
    let by = attributed(event.clone(), Some(&driver));
    assert_eq!(by["by"], json!({"agent": "Helper", "session": "tab-1"}));
    assert_eq!(attributed(event.clone(), None), event);
}

/// Every action event an agent causes names it: a declared view action and an agent's own verb
/// call carry the same `by` as a generic action, so presence reads one actor for all three.
#[test]
fn declared_view_actions_and_agent_verbs_name_their_agent() {
    let driver = Driver {
        session: "tab-1".into(),
        agent: "Helper".into(),
    };
    let args = serde_json::Map::new();
    let view = super::actions::action_event(
        "frame-1",
        "mail",
        "tiles/inbox.html",
        "open",
        &args,
        Some("opening Dana's thread"),
        "started",
        None,
        7,
    );
    let by = attributed(view.clone(), Some(&driver));
    assert_eq!(by["by"], json!({"agent": "Helper", "session": "tab-1"}));
    for key in [
        "kind", "phase", "tile", "app", "target", "what", "why", "at",
    ] {
        assert_eq!(by[key], view[key], "{key} is kept");
    }

    let verb = super::verbs::verb_event("mail", "draft", &args, Some("replying"), "sent", 9);
    let by = attributed(verb, Some(&driver));
    assert_eq!(by["by"]["session"], "tab-1");
    assert_eq!(by["kind"], "app-verb");
}

fn ctx<'a>(control: &'a Value, chat_agent: bool) -> ConfirmCtx<'a> {
    ConfirmCtx {
        session: if chat_agent {
            "tab-chat"
        } else {
            "tab-routine"
        },
        agent: if chat_agent { "Helper" } else { "Nightly" },
        chat_agent,
        control,
        tile: "frame-1",
    }
}

#[test]
fn the_confirm_policy_lets_only_the_chat_agent_act_on_a_confirm_control() {
    assert_eq!(CONFIRM_POLICY, ConfirmPolicy::ChatAgentOnly);
    let approve = json!({"ref": "e7", "role": "button", "name": "Approve", "request": "req-9"});
    // The agent the person is chatting with: allowed, with no timing condition.
    assert_eq!(
        may_click_confirm_under(ConfirmPolicy::ChatAgentOnly, &ctx(&approve, true)),
        Ok(())
    );
    // A background agent (a routine, a seat, a remote task) clicking Approve: refused.
    assert_eq!(
        may_click_confirm_under(ConfirmPolicy::ChatAgentOnly, &ctx(&approve, false)),
        Err("needs-person")
    );
    // The open switch lets anyone that may drive the tile.
    assert_eq!(
        may_click_confirm_under(ConfirmPolicy::Anyone, &ctx(&approve, false)),
        Ok(())
    );
}

#[test]
fn an_agent_click_on_a_confirm_is_attributed_and_audited_either_way() {
    let approve = json!({"ref": "e7", "role": "button", "name": "Approve", "request": "req-9"});
    let allowed = confirm_audit_line(
        &ctx(&approve, true),
        Some("the person asked me to approve it"),
        Ok(()),
        "2026-01-01T00:00:00Z",
    );
    assert_eq!(
        allowed,
        json!({
            "ts": "2026-01-01T00:00:00Z",
            "verb": "tile_act.confirm",
            "tile": "frame-1",
            "session": "tab-chat",
            "agent": "Helper",
            "chatAgent": true,
            "target": {"ref": "e7", "role": "button", "name": "Approve"},
            "request": "req-9",
            "why": "the person asked me to approve it",
            "decision": "allow",
            "reason": "chat-agent",
        })
    );
    let refused = confirm_audit_line(
        &ctx(&approve, false),
        None,
        Err("needs-person"),
        "2026-01-01T00:00:00Z",
    );
    assert_eq!(refused["decision"], "deny");
    assert_eq!(refused["reason"], "needs-person");
    assert_eq!(refused["session"], "tab-routine");
    let unnamed = json!({"ref": "e8", "role": "button", "name": "Allow"});
    assert_eq!(
        confirm_audit_line(&ctx(&unnamed, true), None, Ok(()), "t")["request"],
        Value::Null
    );
}

/// The event `tile_act` sends as it starts a click is the one the cursors are tested with
/// (`agent-cursors.test.tsx` reads the same file): a change to its shape fails here first.
#[test]
fn a_tile_act_start_is_the_event_the_cursors_follow() {
    let driver = Driver {
        session: "tab-1".into(),
        agent: "Mira".into(),
    };
    let click = generic_op("click", &json!({"ref": "e4"})).unwrap();
    let started = generic_event(
        "doc:a",
        "doc.html",
        None,
        &click,
        None,
        &driver,
        Some("Opening the venue thread"),
        "started",
        None,
        5,
    );
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../src/features/presence/lib/fixtures/tile-act-started.json"
    ))
    .unwrap();
    assert_eq!(started, fixture);
}

#[test]
fn a_generic_action_event_names_the_target_and_never_the_typed_text() {
    let driver = Driver {
        session: "tab-1".into(),
        agent: "Helper".into(),
    };
    let typed = generic_op("type", &json!({"ref": "e4", "text": "private words"})).unwrap();
    let started = generic_event(
        "frame-1",
        "tiles/inbox.html",
        Some("gmail"),
        &typed,
        None,
        &driver,
        Some("search for the invoice"),
        "started",
        None,
        5,
    );
    assert_eq!(
        started,
        json!({"kind": "view-action", "generic": true, "phase": "started", "tile": "frame-1",
               "app": "gmail", "target": {"file": "tiles/inbox.html", "ref": "e4"},
               "what": "type", "why": "search for the invoice",
               "by": {"agent": "Helper", "session": "tab-1"}, "at": 5, "chars": 13})
    );
    assert!(!started.to_string().contains("private words"));
    let target = json!({"ref": "e4", "role": "searchbox", "name": "Search mail"});
    let done = generic_event(
        "frame-1",
        "tiles/inbox.html",
        Some("gmail"),
        &typed,
        Some(&target),
        &driver,
        None,
        "finished",
        Some(&Ok("yielded".into())),
        9,
    );
    assert_eq!(done["target"]["name"], "Search mail");
    assert_eq!(done["target"]["role"], "searchbox");
    assert_eq!(done["ok"], true);
    assert_eq!(done["status"], "yielded");
    let failed = generic_event(
        "frame-1",
        "page.html",
        None,
        &generic_op("click", &json!({"ref": "e1"})).unwrap(),
        None,
        &driver,
        None,
        "finished",
        Some(&Err("timeout".into())),
        9,
    );
    assert_eq!(failed["ok"], false);
    assert_eq!(failed["reason"], "timeout");
    assert_eq!(failed["app"], Value::Null);
}

#[test]
fn a_generic_reply_routes_each_outcome_to_its_shape() {
    use super::drive::generic_reply;
    let target = json!({"ref": "e4", "role": "searchbox", "name": "Search mail"});
    let done = generic_reply(
        "frame-1",
        "type",
        Ok(json!({"status": "ok", "target": target, "typed": 7, "elements": [{"ref": "e1"}]})),
    );
    assert_eq!(
        done,
        json!({"status": "ok", "data": {"ok": true, "tile": "frame-1", "action": "type",
               "target": target, "typed": 7, "elements": [{"ref": "e1"}]}})
    );
    let yielded = generic_reply(
        "frame-1",
        "type",
        Ok(json!({"status": "yielded", "reason": "person-editing", "target": target, "typed": 3})),
    );
    assert_eq!(yielded["status"], "yielded");
    assert_eq!(yielded["reason"], "person-editing");
    assert_eq!(yielded["typed"], 3);
    // A scroll from an agent the person is not talking to is refused as such, not as a confirm.
    let background = generic_reply(
        "frame-1",
        "scroll",
        Ok(json!({"status": "refused", "reason": "not-talking-to", "target": target})),
    );
    assert_eq!(background["status"], "refused");
    assert_eq!(background["reason"], "not-talking-to");
    assert!(Option::is_some_and(
        serde_json::Value::as_str(&background["message"]),
        |m| str::contains(m, "background")
    ));
    // A scroll that waited for the person's hand in the tile says so, and scrolled nothing.
    let waited = generic_reply(
        "frame-1",
        "scroll",
        Ok(json!({"status": "yielded", "reason": "person-active", "target": target})),
    );
    assert_eq!(waited["status"], "yielded");
    assert_eq!(waited["reason"], "person-active");
    assert_eq!(waited["action"], "scroll");
    assert!(Option::is_some_and(
        serde_json::Value::as_str(&waited["message"]),
        |m| str::contains(m, "not scrolled")
    ));
    assert_eq!(
        generic_reply(
            "frame-1",
            "click",
            Ok(json!({"status": "stale", "message": "x"}))
        ),
        json!({"status": "stale", "message": "stale: re-read"})
    );
    let refused = generic_reply(
        "frame-1",
        "click",
        Ok(json!({"status": "refused", "reason": "needs-person", "target": target})),
    );
    assert_eq!(refused["status"], "refused");
    assert_eq!(refused["reason"], "needs-person");
    assert_eq!(refused["target"], target);
    // A control that takes text only focused, while the person's focus is elsewhere: refused,
    // saying why, and nothing about approve controls.
    let unfocused = generic_reply(
        "frame-1",
        "type",
        Ok(json!({"status": "refused", "reason": "needs-focus", "target": target})),
    );
    assert_eq!(unfocused["reason"], "needs-focus");
    assert!(
        matches!(Value::as_str(&unfocused["message"]), Some(m) if str::contains(m, "keyboard focus"))
    );
    // A confirm the engine never cleared is a refusal too, never a click.
    assert_eq!(
        generic_reply(
            "frame-1",
            "click",
            Ok(json!({"status": "confirm", "target": target}))
        )["status"],
        "refused"
    );
    assert_eq!(
        generic_reply(
            "frame-1",
            "select",
            Ok(json!({"status": "invalid", "message": "no option Top"}))
        ),
        json!({"status": "validation", "data": {"message": "no option Top"}})
    );
    assert_eq!(
        generic_reply("frame-1", "click", Err("timeout".into())),
        json!({"status": "validation", "data": {"message": "timeout"}})
    );
    assert_eq!(
        generic_reply("frame-1", "click", Ok(json!({"status": "weird"})))["status"],
        "validation"
    );
}

#[test]
fn the_chat_agent_is_one_on_screen_or_the_one_the_person_last_wrote_to() {
    use super::drive::ChatSignals;
    // A routine or a background seat: none of the host's signals.
    assert!(!ChatSignals::default().chat_agent());
    // The lead of the workspace the person views.
    assert!(ChatSignals {
        workspace_shown: true,
        ..Default::default()
    }
    .chat_agent());
    // A pane agent in no workspace: its agent tile is on screen, or the person last wrote to it.
    assert!(ChatSignals {
        tile_shown: true,
        ..Default::default()
    }
    .chat_agent());
    assert!(ChatSignals {
        last_messaged: true,
        ..Default::default()
    }
    .chat_agent());
}

#[test]
fn a_pane_agent_is_the_chat_agent_for_a_confirm_and_a_background_routine_is_refused() {
    use super::drive::{may_click_confirm, ChatSignals};
    let approve = json!({"ref": "e7", "role": "button", "name": "Approve"});
    let pane = ChatSignals {
        last_messaged: true,
        ..Default::default()
    };
    let pane_ctx = ConfirmCtx {
        session: "tab-pane",
        agent: "Coordinator",
        chat_agent: pane.chat_agent(),
        control: &approve,
        tile: "frame-1",
    };
    assert_eq!(may_click_confirm(&pane_ctx), Ok(()));
    let routine_ctx = ConfirmCtx {
        session: "tab-routine",
        agent: "Nightly",
        chat_agent: ChatSignals::default().chat_agent(),
        control: &approve,
        tile: "frame-1",
    };
    assert_eq!(may_click_confirm(&routine_ctx), Err("needs-person"));
}

#[test]
fn a_pane_agent_in_no_workspace_may_read_and_type_into_a_private_app_tile() {
    use crate::context_repo::caller_scope::CallerScope;
    // The person's Private content: a package outside any org checkout.
    let home = tempfile::tempdir().unwrap();
    let tile = home
        .path()
        .join("private/content/apps/gmail/tiles/inbox.html");
    std::fs::create_dir_all(tile.parent().unwrap()).unwrap();
    std::fs::write(&tile, "<p>inbox</p>").unwrap();
    // A pane session is either unplaced (a known handle with no team or worktree) or, outside
    // CodeSense's own launches, the person's own; both admit the person's Private page.
    for scope in [CallerScope::Unknown, CallerScope::Human] {
        let may_read = crate::apps::view::may_read(&scope, "42");
        assert!(may_read("42", &tile), "{scope:?}");
        // As the window opens it: the person's own frame, granted to `human`.
        assert!(may_read("human", &tile), "{scope:?}");
        // Never another principal's tile.
        assert!(!may_read("7", &tile), "{scope:?}");
    }
    // And the generic type it then sends is a valid one.
    let op = generic_op("type", &json!({"ref": "e3", "text": "invoice"})).unwrap();
    assert_eq!(op["action"], "type");
}

#[test]
fn a_tile_key_names_a_host_tile_or_an_app_tiles_frame_and_a_frame_id_does_not() {
    use super::drive::{frame_of_key, is_tile_key};
    for key in [
        "doc:acme:core/notes/plan.md",
        "inbox:acme",
        "app:private:acme/gmail/inbox",
        "notes:scratch",
        "story-page:DEMO-63",
    ] {
        assert!(is_tile_key(key), "{key}");
    }
    // A frame id is looked up first; these name nothing at all.
    for id in ["", "doc:", "inbox:a/b/c", "ws 1"] {
        assert!(!is_tile_key(id), "{id}");
    }
    let store = FrameStore::default();
    let mint = |document: &str| {
        store.mint(
            9321,
            grant(false),
            "/ctx".into(),
            document.into(),
            "/ctx".into(),
            FramePolicy::default(),
            None,
        )
    };
    let gmail = mint("/ctx/content/apps/gmail/tiles/inbox.html");
    store.set_instance(&gmail.frame_id, "app:private:acme/gmail/inbox@ws:demo");
    let other = mint("/ctx/content/apps/gmail/tiles/inbox.html");
    store.set_instance(&other.frame_id, "app:private:acme/gmail/inbox-2@ws:demo");
    let found = frame_of_key(store.all(), "app:private:acme/gmail/inbox").unwrap();
    assert_eq!(found.frame_id, gmail.frame_id);
    assert!(frame_of_key(store.all(), "app:private:acme/gmail/sent").is_none());
}

#[test]
fn only_the_agent_the_person_is_talking_to_or_made_present_may_drive() {
    use super::drive::may_drive;
    assert!(may_drive(true, false));
    assert!(may_drive(false, true));
    assert!(!may_drive(false, false));
}

#[test]
fn an_open_moves_the_view_only_for_an_agent_that_may_drive() {
    use super::drive::{grant_view, ViewGrant};
    // The talking-to agent gets what it asked, else the open's own default.
    assert_eq!(
        grant_view(true, true, None, true),
        ViewGrant {
            focus: true,
            activate: true,
            refused: false
        }
    );
    assert!(!grant_view(true, false, None, false).activate);
    assert!(!grant_view(true, false, Some(false), true).activate);
    // Anyone else's is added behind: never focused or shown, refused only when it asked.
    assert_eq!(grant_view(false, false, None, true), ViewGrant::default());
    assert_eq!(
        grant_view(false, false, Some(true), false),
        ViewGrant {
            focus: false,
            activate: false,
            refused: true
        }
    );
    assert!(grant_view(false, true, None, false).refused);
}

#[test]
fn an_opens_reply_says_whether_it_was_shown_and_why_not() {
    use super::drive::{tell_view, ViewGrant};
    let mut shown = json!({"tileKey": "doc:a"});
    tell_view(
        &mut shown,
        ViewGrant {
            focus: false,
            activate: true,
            refused: false,
        },
    );
    assert_eq!(shown, json!({"tileKey": "doc:a", "activated": true}));
    let mut behind = json!({"tileKey": "doc:a"});
    tell_view(
        &mut behind,
        ViewGrant {
            focus: false,
            activate: false,
            refused: true,
        },
    );
    assert_eq!(
        behind,
        json!({"tileKey": "doc:a", "activated": false, "reason": "not-talking-to"})
    );
    let mut not_an_object = json!(null);
    tell_view(&mut not_an_object, ViewGrant::default());
    assert_eq!(not_an_object, json!(null));
}

#[tokio::test(start_paused = true)]
async fn a_paused_agent_waits_until_resumed_and_another_agent_never_waits() {
    use super::drive::Paused;
    use std::sync::Arc;
    use std::time::Duration;
    let paused = Arc::new(Paused::new());
    assert!(paused.pause("sess-a"));
    assert!(!paused.pause("sess-a"), "pausing twice changes nothing");
    // The other agent's action runs at once.
    assert!(paused.wait_resumed("sess-b", Duration::from_secs(60)).await);
    // The paused one's waits, and resume releases it.
    let held = tokio::spawn({
        let paused = paused.clone();
        async move {
            paused
                .wait_resumed("sess-a", Duration::from_secs(300))
                .await
        }
    });
    tokio::time::sleep(Duration::from_secs(30)).await;
    assert!(!held.is_finished());
    assert!(paused.resume("sess-a"));
    assert!(held.await.unwrap());
    assert!(
        !paused.resume("sess-a"),
        "resuming an agent not paused changes nothing"
    );
    // Still paused when the hold runs out: the action answers paused.
    paused.pause("sess-a");
    assert!(!paused.wait_resumed("sess-a", Duration::from_secs(5)).await);
}

#[test]
fn a_pause_is_an_action_event_naming_its_agent_and_a_paused_action_says_so() {
    use super::drive::{generic_reply, pause_event};
    assert_eq!(
        pause_event("sess-a", Some("Helper"), "paused", 9),
        json!({"kind": "view-action", "generic": true, "phase": "paused",
               "by": {"agent": "Helper", "session": "sess-a"}, "at": 9})
    );
    let target = json!({"ref": "e4", "role": "textbox", "name": "Message"});
    let reply = generic_reply(
        "frame-1",
        "type",
        Ok(json!({"status": "paused", "target": target, "typed": 2, "elements": []})),
    );
    assert_eq!(reply["status"], "paused");
    assert_eq!(reply["typed"], 2);
    assert!(matches!(Value::as_str(&reply["message"]), Some(m) if str::contains(m, "paused you")));
}

mod open_step {
    use super::super::drive::{open_event, opened_file, Driver};

    fn driver() -> Driver {
        Driver {
            session: "sid-atlas".into(),
            agent: "Atlas".into(),
        }
    }

    #[test]
    fn a_drawn_agent_opening_a_file_gets_one_step_in_that_tile() {
        let tile = "doc:acme:core/plan.md";
        let event = open_event(true, tile, tile, &driver(), 7)
            .expect("a present agent with its face shown gets the step");
        assert_eq!(event["kind"], "view-action");
        assert_eq!(event["phase"], "finished");
        assert_eq!(event["tile"], tile);
        assert_eq!(event["what"], "open");
        assert_eq!(event["ok"], true);
        assert_eq!(event["by"]["session"], "sid-atlas");
        assert_eq!(event["by"]["agent"], "Atlas");
        assert_eq!(event["at"], 7);
    }

    #[test]
    fn a_hidden_or_absent_agent_opening_a_file_gets_none() {
        let tile = "doc:acme:core/plan.md";
        assert!(open_event(false, tile, tile, &driver(), 7).is_none());
    }

    /// `tile_open` draws an open by the cursor's own rule, present with its face shown, so the
    /// agent the person is talking to moves its cursor too once they let it use their apps. The
    /// handler reads the session list and the present set, so its rule is pinned in its source.
    #[test]
    fn an_open_is_drawn_by_the_cursors_rule_alone_the_chat_agent_included() {
        let source: String = std::fs::read_to_string(
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/mcp/handler.rs"),
        )
        .unwrap()
        .split_whitespace()
        .collect();
        assert!(source.contains("letdrawn=self.caller_drawn(session).await;"));
        assert!(!source.contains("!chat_agent&&self.caller_drawn"));
    }

    #[test]
    fn only_a_file_ref_is_a_file() {
        assert_eq!(opened_file("file:/tmp/a.md").as_deref(), Some("/tmp/a.md"));
        assert_eq!(
            opened_file("doc:acme:core/a.md").as_deref(),
            Some("doc:acme:core/a.md")
        );
        assert_eq!(
            opened_file("docpath:core/a.md").as_deref(),
            Some("docpath:core/a.md")
        );
        for other in [
            "agent:acme:core/atlas",
            "inbox:acme",
            "browser:x1",
            "notes:n1",
        ] {
            assert_eq!(opened_file(other), None, "{other}");
        }
    }
}
