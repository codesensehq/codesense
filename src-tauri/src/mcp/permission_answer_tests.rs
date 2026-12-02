// SPDX-License-Identifier: MIT
//! The permission verbs over a launch registry and a held ask from a captured hook, with a PTY
//! write spy: who may read and answer, what an answer writes, and every refusal writing nothing.

use std::sync::{Arc, Mutex};

use codesense_pty_core::agent_cli::claude::{permission_ask, PermissionHook};
use codesense_pty_core::agent_cli::permission::{AskScreen, PermissionAsk};

use super::*;
use crate::agent_state::{AnswerWriteError, AskHold};
use crate::commands::dashboard_launch::{LaunchMeta, LaunchRecord, LaunchTeam};

const PERMISSION_BASH: &str =
    include_str!("../http/routes/fixtures/claude-hooks/PermissionRequest.json");
const PERMISSION_EDIT: &str =
    include_str!("../http/routes/fixtures/claude-hooks/PermissionRequest-Edit.json");

/// The ask a captured hook makes, as the hook route makes it.
fn ask_of(raw: &str) -> PermissionAsk {
    let hook: Value = serde_json::from_str(raw).unwrap();
    let hook = PermissionHook {
        tool_name: hook.get("tool_name").and_then(Value::as_str),
        tool_input: hook.get("tool_input"),
        permission_suggestions: hook.get("permission_suggestions"),
        cwd: hook.get("cwd").and_then(Value::as_str),
    };
    permission_ask(hook, 7, |_, _| None)
}

fn team(name: &str) -> Option<LaunchTeam> {
    Some(LaunchTeam {
        org: "acme".into(),
        team: name.into(),
    })
}

/// Launch `handle` bound to `session`, launched by the session `by` (a person when `None`).
fn launch(
    state: &DashboardLaunchState,
    handle: &str,
    session: &str,
    by: Option<&str>,
    team: Option<LaunchTeam>,
) {
    let record = LaunchRecord {
        meta: LaunchMeta {
            launched_by: by.map(str::to_owned),
            team,
            ..Default::default()
        },
        ..Default::default()
    };
    assert!(state.begin_with_provenance(handle, None, record).unwrap());
    state.bind(handle, session, Some("codesense")).unwrap();
}

/// A person launched `coord`; it launched `lead` and `lead-b`; `lead` launched `w1` and `w2`.
/// All in team `core`.
fn team_tree() -> DashboardLaunchState {
    let state = DashboardLaunchState::new(16);
    launch(&state, "coord", "s-coord", None, team("core"));
    launch(&state, "lead", "s-lead", Some("s-coord"), team("core"));
    launch(&state, "lead-b", "s-lead-b", Some("s-coord"), team("core"));
    launch(&state, "w1", "s-w1", Some("s-lead"), team("core"));
    launch(&state, "w2", "s-w2", Some("s-lead"), team("core"));
    state
}

/// The captured Claude Code prompt for an ask of `tool`, as its tab's screen shows it.
fn captured_screen(tool: &str) -> String {
    const MENU: &str = include_str!("../http/routes/fixtures/claude-hooks/permission-menu.json");
    let menu: Value = serde_json::from_str(MENU).unwrap();
    let rows = menu["prompts"][tool]["rendered"].as_array().unwrap();
    rows.iter()
        .map(|row| row.as_str().unwrap())
        .collect::<Vec<_>>()
        .join("\n")
}

/// `screen` as an answer's check reads it, with nothing above it.
fn read_of(screen: String) -> AskScreen {
    AskScreen {
        above: screen.clone(),
        screen,
    }
}

/// The asker's screen as an answer's check reads it: the captured prompt of the held ask.
fn shows_held(token: &PermissionAnswerWrite) -> impl FnOnce(&str) -> Result<AskScreen, String> {
    let screen = token
        .allowed_tool()
        .map(captured_screen)
        .unwrap_or_default();
    move |_| Ok(read_of(screen))
}

/// The asker's screen showing the captured Bash prompt.
fn bash_screen(_: &str) -> Result<AskScreen, String> {
    Ok(read_of(captured_screen("Bash")))
}

/// Every PTY write an answer makes, through its token's check as the app's write makes it, and
/// the screen it reads before an allow: the held ask's captured prompt unless a test sets one.
#[derive(Clone, Default)]
struct Spy(
    Arc<Mutex<Vec<(String, Vec<u8>)>>>,
    Arc<Mutex<Option<String>>>,
);

impl Spy {
    fn write<'a>(
        &self,
        state: &'a DashboardLaunchState,
    ) -> impl FnOnce(PermissionAnswerWrite, &'static str) -> std::future::Ready<Result<(), WriteError>>
           + 'a {
        let spy = self.clone();
        move |token, keys| std::future::ready(spy.write_now(state, token, keys))
    }

    /// Write `keys` under `token` now, as the app's write does after its spend-cap check.
    fn write_now(
        &self,
        state: &DashboardLaunchState,
        token: PermissionAnswerWrite,
        keys: &str,
    ) -> Result<(), WriteError> {
        let set = self.1.lock().unwrap().clone();
        let held = shows_held(&token);
        state
            .turns()
            .write_answer(
                token,
                |session| set.map_or_else(|| held(session), |screen| Ok(read_of(screen))),
                |session| {
                    self.0
                        .lock()
                        .unwrap()
                        .push((session.to_owned(), keys.as_bytes().to_vec()));
                    Ok(())
                },
            )
            .map_err(|error| match error {
                AnswerWriteError::Stale => WriteError::Stale,
                AnswerWriteError::Mismatch => WriteError::Mismatch,
                AnswerWriteError::Failed(error) => WriteError::Failed(error),
            })
    }

    /// The asker's screen shows `screen` from now on.
    fn show(&self, screen: &str) {
        *self.1.lock().unwrap() = Some(screen.to_owned());
    }

    fn written(&self) -> Vec<(String, Vec<u8>)> {
        self.0.lock().unwrap().clone()
    }
}

fn caller(session: &str) -> Caller<'_> {
    Caller::Local(Some(session))
}

async fn answer_as(
    state: &DashboardLaunchState,
    caller: Caller<'_>,
    handle: &str,
    ask_id: &str,
    choice: &str,
    spy: &Spy,
) -> Result<Answered, AnswerError> {
    answer(
        true,
        state,
        caller,
        handle,
        ask_id,
        choice,
        99,
        spy.write(state),
    )
    .await
}

fn reason_of(reply: &Reply) -> RefusalReason {
    match reply {
        Reply::Refused { reason, .. } => *reason,
        other => panic!("not refused: {other:?}"),
    }
}

/// The refusal of an answer that must have written nothing.
fn refusal(outcome: Result<Answered, AnswerError>, spy: &Spy) -> Reply {
    assert!(spy.written().is_empty(), "a refused answer writes nothing");
    match outcome {
        Err(AnswerError::Refused(reply)) => reply,
        other => panic!("not refused: {other:?}"),
    }
}

/// AC 1: a sibling reads the held ask as its card shows it, with no keys.
#[test]
fn a_sibling_reads_the_held_ask() {
    let state = team_tree();
    let ask = ask_of(PERMISSION_BASH);
    let ask_id = state.turns().hold_ask("s-w1", ask.clone());
    let reply = read_ask(true, &state, caller("s-w2"), "w1");
    let Reply::Ok { result } = reply else {
        panic!("not ok: {reply:?}");
    };
    assert_eq!(
        result,
        json!({
            "askId": ask_id,
            "tool": "Bash",
            "preview": serde_json::to_value(&ask.preview).unwrap(),
            "choices": [
                { "id": "allow-once", "label": "Allow once", "once": true },
                { "id": "deny", "label": "No, tell it what to do", "once": true },
            ],
        })
    );
}

/// AC 2 and 3: a one-shot answer writes the card's keys for that choice once, from the same
/// fixture, and keeps who answered; the asker's conversation line names them.
#[tokio::test]
async fn an_answer_writes_the_cards_keys_and_keeps_who_answered() {
    let state = team_tree();
    let ask = ask_of(PERMISSION_BASH);
    let card_keys = ask
        .choices
        .iter()
        .find(|c| c.id == "allow-once")
        .unwrap()
        .keys;
    let ask_id = state.turns().hold_ask("s-w1", ask);
    let spy = Spy::default();
    let answered = answer_as(&state, caller("s-w2"), "w1", &ask_id, "allow-once", &spy)
        .await
        .unwrap();
    assert!(
        !answered.resolves_card,
        "the clearing hook resolves an allow's card"
    );
    assert_eq!(
        spy.written(),
        [("s-w1".to_owned(), card_keys.as_bytes().to_vec())]
    );
    let record = AskAnswer {
        ask_id: ask_id.clone(),
        ask_at_ms: 7,
        by: "w2".into(),
        choice_id: "allow-once".into(),
        choice_label: "Allow once".into(),
        at_ms: 99,
    };
    assert_eq!(
        answered,
        Answered {
            handle: "w1".into(),
            session: "s-w1".into(),
            answer: record.clone(),
            resolves_card: false,
        }
    );
    assert_eq!(answer_line(&record), "w2 answered: Allow once");
    assert_eq!(
        state.turns().ask_lookup("s-w1"),
        AskLookup::Answered(record.clone())
    );
    // The clearing hook's status event carries it once; a sibling tool call's doesn't.
    let hook = |event| state.turns().ask_hook("s-w1", event, None, None);
    assert_eq!(hook("PreToolUse"), None);
    assert_eq!(hook("PostToolUse"), Some(record));
    assert_eq!(hook("PostToolUse"), None);

    // A second answer to the same ask names who answered it.
    let spy = Spy::default();
    let again = answer_as(&state, caller("s-lead-b"), "w1", &ask_id, "deny", &spy).await;
    let reply = refusal(again, &spy);
    assert_eq!(reason_of(&reply), RefusalReason::NoOpenAsk);
    let Reply::Refused { message, .. } = reply else {
        unreachable!()
    };
    assert!(
        message.contains("w2 answered its last one: Allow once"),
        "{message}"
    );
}

/// A deny writes the card's Esc; another lead outside the chain (no `_worker/` handle) may
/// answer, since they share only the person-launched coordinator.
#[tokio::test]
async fn a_lead_outside_the_chain_denies_with_the_cards_esc() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let spy = Spy::default();
    let answered = answer_as(&state, caller("s-lead-b"), "w1", &ask_id, "deny", &spy)
        .await
        .unwrap();
    assert_eq!(spy.written(), [("s-w1".to_owned(), b"\x1b".to_vec())]);
    // No hook follows a reject, so the answer resolves its card itself, once: the record is
    // kept, and no later hook reports it again.
    assert!(answered.resolves_card);
    assert_eq!(answered.answer.choice_label, "No, tell it what to do");
    assert_eq!(
        state.turns().ask_lookup("s-w1"),
        AskLookup::Answered(answered.answer)
    );
    assert_eq!(
        state.turns().ask_hook("s-w1", "PostToolUse", None, None),
        None
    );
}

/// A deny's card resolves from the answer alone: the status event it emits carries the tab and
/// the answer, and no hook or status, which is the shape the card's listener reads as an
/// agent's answer.
#[tokio::test]
async fn a_denys_answer_resolves_its_card_with_an_event_of_its_own() {
    use tauri::Listener;
    let app = tauri::test::mock_builder()
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("mock app");
    let seen: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = seen.clone();
    app.listen("terminal-status-update", move |event| {
        sink.lock()
            .unwrap()
            .push(serde_json::from_str(event.payload()).unwrap());
    });

    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let spy = Spy::default();
    let answered = answer_as(&state, caller("s-lead-b"), "w1", &ask_id, "deny", &spy)
        .await
        .unwrap();
    assert!(answered.resolves_card);
    crate::http::routes::terminal::emit_agent_answer(
        app.handle(),
        &answered.session,
        &answered.answer,
    );
    let events = seen.lock().unwrap().clone();
    assert_eq!(
        events,
        [serde_json::json!({
            "tab_session_id": "s-w1",
            "answered_by": {
                "askId": ask_id,
                "askAtMs": answered.answer.ask_at_ms,
                "by": "lead-b",
                "choiceId": "deny",
                "choiceLabel": "No, tell it what to do",
                "atMs": 99,
            },
        })]
    );
    assert!(events[0].get("hook_event").is_none() && events[0].get("status").is_none());
}

/// A failed write reports `staleAsk`, never ok, and holds the ask again, so it can still be
/// answered.
#[tokio::test]
async fn a_failed_write_holds_the_ask_again() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let failing = |_: PermissionAnswerWrite, _: &'static str| {
        std::future::ready(Err(WriteError::Failed("gone".to_owned())))
    };
    let failed = answer(
        true,
        &state,
        caller("s-w2"),
        "w1",
        &ask_id,
        "allow-once",
        99,
        failing,
    );
    let Err(AnswerError::Refused(Reply::Refused {
        reason, message, ..
    })) = failed.await
    else {
        panic!("a failed write isn't refused");
    };
    assert_eq!(reason, RefusalReason::StaleAsk);
    assert!(message.ends_with("gone"), "{message}");
    let spy = Spy::default();
    answer_as(&state, caller("s-w2"), "w1", &ask_id, "allow-once", &spy)
        .await
        .unwrap();
    assert_eq!(spy.written().len(), 1);
}

/// An asker that takes no automatic input now, held or over its spend cap, refuses
/// `sessionHeld` with why, and its ask is held again.
#[tokio::test]
async fn a_held_or_capped_asker_refuses_typed() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let capped = |_: PermissionAnswerWrite, _: &'static str| {
        std::future::ready(Err(WriteError::Refused(
            "This session is over its spend cap.".to_owned(),
        )))
    };
    let outcome = answer(
        true,
        &state,
        caller("s-w2"),
        "w1",
        &ask_id,
        "allow-once",
        99,
        capped,
    )
    .await;
    let Err(AnswerError::Refused(Reply::Refused {
        reason, message, ..
    })) = outcome
    else {
        panic!("not refused: {outcome:?}");
    };
    assert_eq!(reason, RefusalReason::SessionHeld);
    assert!(
        message.starts_with(RefusalReason::SessionHeld.refusal_text())
            && message.ends_with("This session is over its spend cap."),
        "{message}"
    );
    assert!(matches!(
        read_ask(true, &state, caller("s-w2"), "w1"),
        Reply::Ok { .. }
    ));
}

/// An ask id read before an app restart names no ask after it, though the asker's PTY lived
/// on and its new ask is that run's first too.
#[tokio::test]
async fn an_ask_id_from_a_previous_run_is_stale() {
    let before = team_tree();
    let old = before.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let after = team_tree();
    let new = after.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    assert_ne!(old, new);
    let spy = Spy::default();
    let outcome = answer_as(&after, caller("s-w2"), "w1", &old, "allow-once", &spy).await;
    assert_eq!(reason_of(&refusal(outcome, &spy)), RefusalReason::StaleAsk);
}

/// A tab a person opened in the team, with a CLI started there by hand, isn't an agent
/// launch: its ask is read and answered only by a person. A tab an agent opened is one.
#[tokio::test]
async fn a_persons_own_tab_is_not_answerable() {
    let state = team_tree();
    let core = team("core").unwrap();
    state.register("mine", "s-mine", Some("codesense"));
    state.set_launch_team_if_absent("mine", core.clone());
    let ask_id = state.turns().hold_ask("s-mine", ask_of(PERMISSION_BASH));
    assert_eq!(
        reason_of(&read_ask(true, &state, caller("s-w2"), "mine")),
        RefusalReason::NotAgentLaunch
    );
    let spy = Spy::default();
    let outcome = answer_as(&state, caller("s-w2"), "mine", &ask_id, "deny", &spy).await;
    assert_eq!(
        reason_of(&refusal(outcome, &spy)),
        RefusalReason::NotAgentLaunch
    );

    state.register("opened", "s-opened", Some("codesense"));
    state.set_launch_team_if_absent("opened", core);
    state.set_launched_by_if_absent("opened", "s-lead");
    state.turns().hold_ask("s-opened", ask_of(PERMISSION_BASH));
    assert!(matches!(
        read_ask(true, &state, caller("s-lead-b"), "opened"),
        Reply::Ok { .. }
    ));
}

/// AC 4: each launch-chain refusal, both directions, and a chain that can't be followed.
#[tokio::test]
async fn the_asker_and_its_launch_chain_are_refused() {
    let state = team_tree();
    launch(
        &state,
        "r1",
        "s-r1",
        Some("routine:acme/core/nightly"),
        team("core"),
    );
    for (asker, asker_session, by) in [
        ("w1", "s-w1", "s-w1"),     // itself
        ("w1", "s-w1", "s-lead"),   // its launcher
        ("w1", "s-w1", "s-coord"),  // its launcher's launcher
        ("lead", "s-lead", "s-w1"), // a worker it launched
        ("r1", "s-r1", "s-w2"),     // a routine launched it
        ("w2", "s-w2", "s-r1"),     // the caller's chain ends at a routine
    ] {
        let ask_id = state
            .turns()
            .hold_ask(asker_session, ask_of(PERMISSION_BASH));
        let read = read_ask(true, &state, caller(by), asker);
        assert_eq!(
            reason_of(&read),
            RefusalReason::OwnLaunchChain,
            "{by} reads {asker}"
        );
        let spy = Spy::default();
        let outcome = answer_as(&state, caller(by), asker, &ask_id, "allow-once", &spy).await;
        let reply = refusal(outcome, &spy);
        assert_eq!(
            reason_of(&reply),
            RefusalReason::OwnLaunchChain,
            "{by} answers {asker}"
        );
    }
}

/// A middle hop that exited and was cleared leaves the chain unresolved: refused, fail closed.
#[tokio::test]
async fn an_exited_middle_hop_refuses() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    state.release_for_session("s-lead");
    let spy = Spy::default();
    let outcome = answer_as(
        &state,
        caller("s-lead-b"),
        "w1",
        &ask_id,
        "allow-once",
        &spy,
    )
    .await;
    assert_eq!(
        reason_of(&refusal(outcome, &spy)),
        RefusalReason::OwnLaunchChain
    );
}

/// Two teams of one org, or no team on one side, refuse `otherTeam`.
#[tokio::test]
async fn another_team_or_none_refuses() {
    let state = team_tree();
    launch(&state, "x", "s-x", None, team("design"));
    launch(&state, "n", "s-n", None, None);
    for by in ["s-x", "s-n"] {
        let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
        let spy = Spy::default();
        let outcome = answer_as(&state, caller(by), "w1", &ask_id, "allow-once", &spy).await;
        assert_eq!(
            reason_of(&refusal(outcome, &spy)),
            RefusalReason::OtherTeam,
            "{by}"
        );
    }
}

/// No verified caller, or one in no registered tab, refuses `noCallerTab`; a remote connection
/// or a remote asker refuses `remoteSession`; a raw session id names no handle.
#[tokio::test]
async fn the_caller_and_the_asker_must_be_local_tabs() {
    let state = team_tree();
    let record: crate::commands::pty_layout::RemoteShellRecord = serde_json::from_value(json!({
        "handle": "remote", "owner_id": 41, "request_id": uuid::Uuid::new_v4(),
        "machine_id": "box", "team_key": "acme:core", "workspace_id": "w",
        "workspace": "acme:core|w", "cwd": "/home/dev", "name": null, "launch": "claude",
        "hooks": true,
        "target": {"member":{"machineId":"box","slot":"remote"},"admissionRevision":"1",
            "namespace":{"serverId":"s","epoch":"e","generation":"1"}, "session": "s-remote"}
    }))
    .unwrap();
    state.reserve_remote_shell(record).unwrap();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    for (who, handle, reason) in [
        (Caller::Local(None), "w1", RefusalReason::NoCallerTab),
        (caller("s-hand-started"), "w1", RefusalReason::NoCallerTab),
        (Caller::Remote, "w1", RefusalReason::RemoteSession),
        (caller("s-w2"), "remote", RefusalReason::RemoteSession),
    ] {
        assert_eq!(
            reason_of(&read_ask(true, &state, who, handle)),
            reason,
            "{who:?}"
        );
        let spy = Spy::default();
        let outcome = answer_as(&state, who, handle, &ask_id, "allow-once", &spy).await;
        assert_eq!(
            reason_of(&refusal(outcome, &spy)),
            reason,
            "{who:?} {handle}"
        );
    }
    let spy = Spy::default();
    let raw = answer_as(&state, caller("s-w2"), "s-w1", &ask_id, "allow-once", &spy).await;
    assert!(matches!(refusal(raw, &spy), Reply::Validation { .. }));
}

/// The ask's own refusals: none held, a stale id, an unknown choice with the valid ones, a
/// choice that holds past the ask, and an ask answered only in its CLI.
#[tokio::test]
async fn the_ask_and_the_choice_are_checked() {
    let state = team_tree();
    let spy = Spy::default();
    let none = answer_as(&state, caller("s-w2"), "w1", "ask-0", "allow-once", &spy).await;
    assert_eq!(reason_of(&refusal(none, &spy)), RefusalReason::NoOpenAsk);
    assert_eq!(
        reason_of(&read_ask(true, &state, caller("s-w2"), "w1")),
        RefusalReason::NoOpenAsk
    );

    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_EDIT));
    let stale = answer_as(&state, caller("s-w2"), "w1", "ask-0", "allow-once", &spy).await;
    assert_eq!(reason_of(&refusal(stale, &spy)), RefusalReason::StaleAsk);

    let unknown = answer_as(&state, caller("s-w2"), "w1", &ask_id, "always", &spy).await;
    let Reply::Refused {
        reason,
        message,
        fix,
    } = refusal(unknown, &spy)
    else {
        unreachable!()
    };
    assert_eq!(reason, RefusalReason::UnknownChoice);
    let ids = ["allow-once", "allow-suggested", "deny"]
        .map(String::from)
        .to_vec();
    assert_eq!(fix, Some(Fix::Choices { choices: ids }));
    assert!(
        message.ends_with("Its choices: allow-once, allow-suggested, deny."),
        "{message}"
    );

    let persistent = answer_as(
        &state,
        caller("s-w2"),
        "w1",
        &ask_id,
        "allow-suggested",
        &spy,
    )
    .await;
    let reply = refusal(persistent, &spy);
    assert_eq!(reason_of(&reply), RefusalReason::PersonOnly);
    let Reply::Refused { message, .. } = reply else {
        unreachable!()
    };
    assert_eq!(
        message,
        "Only a person can allow this for the future; use the card or the CLI."
    );

    // A hook with no tool names no menu: only its CLI answers it.
    let bare = state.turns().hold_ask(
        "s-w2",
        permission_ask(PermissionHook::default(), 8, |_, _| None),
    );
    let cli = answer_as(&state, caller("s-w1"), "w2", &bare, "allow-once", &spy).await;
    assert_eq!(reason_of(&refusal(cli, &spy)), RefusalReason::CliOnly);
    assert_eq!(
        reason_of(&read_ask(true, &state, caller("s-w1"), "w2")),
        RefusalReason::CliOnly
    );
}

/// With the tiles flag off both verbs refuse `flagOff` in words about permission asks.
#[tokio::test]
async fn the_flag_off_refuses_in_its_own_words() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let read = read_ask(false, &state, caller("s-w2"), "w1");
    let spy = Spy::default();
    let outcome = answer(
        false,
        &state,
        caller("s-w2"),
        "w1",
        &ask_id,
        "allow-once",
        1,
        spy.write(&state),
    );
    for reply in [read, refusal(outcome.await, &spy)] {
        let Reply::Refused {
            reason, message, ..
        } = reply
        else {
            panic!("not refused");
        };
        assert_eq!(reason, RefusalReason::FlagOff);
        assert_ne!(message, RefusalReason::FlagOff.refusal_text());
        assert!(message.contains("permission ask"), "{message}");
    }
}

/// AC 5: a person's keystroke drops the held ask, and the answer after names where it went.
#[tokio::test]
async fn a_persons_keystroke_drops_the_ask() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    state.turns().person_typed("s-w1");
    let spy = Spy::default();
    let outcome = answer_as(&state, caller("s-w2"), "w1", &ask_id, "allow-once", &spy).await;
    let Reply::Refused {
        reason, message, ..
    } = refusal(outcome, &spy)
    else {
        unreachable!()
    };
    assert_eq!(reason, RefusalReason::NoOpenAsk);
    assert!(message.ends_with("answered in its terminal."), "{message}");
}

/// AC 5: a clearing hook drops the held ask and a later ask gets a new id, so the old id is
/// stale; an ask over one still held is answered only in its CLI, as its card holds it.
#[tokio::test]
async fn a_newer_ask_supersedes_the_held_one() {
    let state = team_tree();
    let first = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    state.turns().ask_hook("s-w1", "PreToolUse", None, None);
    assert!(matches!(
        state.turns().ask_lookup("s-w1"),
        AskLookup::Held(_)
    ));
    state.turns().ask_hook("s-w1", "PostToolUse", None, None);
    assert_eq!(
        state.turns().ask_lookup("s-w1"),
        AskLookup::Dropped(AskDropped::Hook)
    );
    let second = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    assert_ne!(first, second);
    let spy = Spy::default();
    let stale = answer_as(&state, caller("s-w2"), "w1", &first, "allow-once", &spy).await;
    assert_eq!(reason_of(&refusal(stale, &spy)), RefusalReason::StaleAsk);

    let third = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let replaced = answer_as(&state, caller("s-w2"), "w1", &third, "allow-once", &spy).await;
    assert_eq!(reason_of(&refusal(replaced, &spy)), RefusalReason::CliOnly);
}

/// AC 5: `UserPromptSubmit`, `Stop` and `forget` drop the held ask too.
#[test]
fn a_new_turn_a_stop_or_forget_drops_the_ask() {
    let state = team_tree();
    for event in ["UserPromptSubmit", "Stop"] {
        state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
        state.turns().ask_hook("s-w1", event, None, None);
        assert_eq!(
            state.turns().ask_lookup("s-w1"),
            AskLookup::Dropped(AskDropped::Hook),
            "{event}"
        );
    }
    state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    state.turns().forget("s-w1");
    assert_eq!(state.turns().ask_lookup("s-w1"), AskLookup::None);
}

/// The ask a hook for `tool` with `input` makes.
fn ask_for(tool: &str, input: Value) -> PermissionAsk {
    let hook = PermissionHook {
        tool_name: Some(tool),
        tool_input: Some(&input),
        permission_suggestions: None,
        cwd: None,
    };
    permission_ask(hook, 7, |_, _| None)
}

/// The read's `once` for each choice of `handle`'s held ask, read by the session `by`.
fn read_once(state: &DashboardLaunchState, by: &str, handle: &str) -> Vec<(String, bool)> {
    let Reply::Ok { result } = read_ask(true, state, caller(by), handle) else {
        panic!("not ok");
    };
    let choices = result["choices"].as_array().unwrap().clone();
    choices
        .into_iter()
        .map(|c| {
            (
                c["id"].as_str().unwrap().to_owned(),
                c["once"] == json!(true),
            )
        })
        .collect()
}

/// An agent never allows a call it can't see in full or whose prompt isn't captured: an MCP
/// tool's, the plan prompt's (whose first option switches the mode) and a cut preview's
/// allow-once refuse `personOnly` with the reason, writing nothing; the read shows it as not
/// once; a reject still may be picked.
#[tokio::test]
async fn allow_once_needs_a_captured_menu_and_a_whole_preview() {
    let long = "echo ok\n".repeat(2_000);
    for (ask, why) in [
        (
            ask_for("mcp__acme__records_delete", json!({ "id": "x" })),
            "isn't known here",
        ),
        (
            ask_for("ExitPlanMode", json!({ "plan": "1. ship it" })),
            "isn't known here",
        ),
        (ask_for("Bash", json!({ "command": long })), "is cut"),
        (ask_for("Bash", json!({})), "no preview"),
    ] {
        let state = team_tree();
        let tool = ask.tool.clone();
        let ask_id = state.turns().hold_ask("s-w1", ask);
        let once = read_once(&state, "s-w2", "w1");
        assert_eq!(
            once,
            [("allow-once".to_owned(), false), ("deny".to_owned(), true)],
            "{tool}"
        );
        let spy = Spy::default();
        let allow = answer_as(&state, caller("s-w2"), "w1", &ask_id, "allow-once", &spy).await;
        let Reply::Refused {
            reason, message, ..
        } = refusal(allow, &spy)
        else {
            unreachable!()
        };
        assert_eq!(reason, RefusalReason::PersonOnly, "{tool}");
        assert!(message.contains(why), "{tool}: {message}");
        assert!(matches!(
            state.turns().ask_lookup("s-w1"),
            AskLookup::Held(_)
        ));
        answer_as(&state, caller("s-w2"), "w1", &ask_id, "deny", &spy)
            .await
            .unwrap();
        assert_eq!(spy.written(), [("s-w1".to_owned(), b"\x1b".to_vec())]);
    }
}

/// The held ask is bound to the tab's CLI session as its card is: a hook from another CLI
/// session neither clears nor replaces it, an ask from another session is held for its CLI,
/// and only a clearing hook from the ask's own session ends it.
#[tokio::test]
async fn the_held_ask_is_bound_to_the_tabs_cli_session() {
    let state = team_tree();
    let turns = state.turns();
    let bash = || Some(ask_of(PERMISSION_BASH));
    turns.ask_hook("s-w1", "UserPromptSubmit", Some("cli-a"), None);
    turns.ask_hook("s-w1", "PermissionRequest", Some("cli-a"), bash());
    let AskLookup::Held(real) = turns.ask_lookup("s-w1") else {
        panic!("not held");
    };
    // A clearing hook from another session moves nothing.
    for event in ["PostToolUse", "Stop", "UserPromptSubmit"] {
        turns.ask_hook("s-w1", event, Some("cli-b"), None);
        assert_eq!(
            turns.ask_lookup("s-w1"),
            AskLookup::Held(real.clone()),
            "{event}"
        );
    }
    // An ask from another session over it holds the real one for its CLI.
    turns.ask_hook("s-w1", "PermissionRequest", Some("cli-b"), bash());
    let AskLookup::Held(held) = turns.ask_lookup("s-w1") else {
        panic!("not held");
    };
    assert_eq!(held.ask_id, real.ask_id);
    assert_eq!(held.hold, Some(AskHold::Replaced));
    assert_eq!(
        reason_of(&read_ask(true, &state, caller("s-w2"), "w1")),
        RefusalReason::CliOnly
    );
    // Only the person's keystroke ends a replaced ask.
    turns.ask_hook("s-w1", "PostToolUse", Some("cli-a"), None);
    assert!(matches!(turns.ask_lookup("s-w1"), AskLookup::Held(_)));
    turns.person_typed("s-w1");

    // With nothing open, an ask from another session is held for its CLI: answering refuses.
    turns.ask_hook("s-w1", "PermissionRequest", Some("cli-b"), bash());
    let AskLookup::Held(other) = turns.ask_lookup("s-w1") else {
        panic!("not held");
    };
    assert_eq!(other.hold, Some(AskHold::OtherSession));
    let spy = Spy::default();
    let outcome = answer_as(
        &state,
        caller("s-w2"),
        "w1",
        &other.ask_id,
        "allow-once",
        &spy,
    )
    .await;
    assert_eq!(reason_of(&refusal(outcome, &spy)), RefusalReason::CliOnly);
    // The bound session's own ask after a person's keystroke is answerable, and only its own
    // clearing hook ends it.
    turns.person_typed("s-w1");
    turns.ask_hook("s-w1", "PermissionRequest", Some("cli-a"), bash());
    assert!(matches!(
        read_ask(true, &state, caller("s-w2"), "w1"),
        Reply::Ok { .. }
    ));
    turns.ask_hook("s-w1", "PostToolUse", Some("cli-b"), None);
    assert!(matches!(turns.ask_lookup("s-w1"), AskLookup::Held(_)));
    turns.ask_hook("s-w1", "PostToolUse", Some("cli-a"), None);
    assert_eq!(
        turns.ask_lookup("s-w1"),
        AskLookup::Dropped(AskDropped::Hook)
    );
}

/// The ask stays held while an answer is admitted and written, and a second answer refuses
/// then. A person's keystroke between the verb's admit and its write wins, also across the
/// spend-cap read before the write: the agent's write refuses `staleAsk`, writes nothing and
/// isn't the answer.
#[tokio::test]
async fn a_person_typing_before_an_answers_write_wins() {
    for across_the_cap_read in [false, true] {
        let state = team_tree();
        let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
        let spy = Spy::default();
        let during = |token: PermissionAnswerWrite, keys: &'static str| {
            let second = state.turns().ask_lookup("s-w1");
            assert!(matches!(second, AskLookup::Answered(_)), "{second:?}");
            let (state, spy) = (&state, spy.clone());
            async move {
                if across_the_cap_read {
                    tokio::task::yield_now().await;
                }
                state.turns().person_typed("s-w1");
                if across_the_cap_read {
                    tokio::task::yield_now().await;
                }
                spy.write_now(state, token, keys)
            }
        };
        let outcome = answer(
            true,
            &state,
            caller("s-w2"),
            "w1",
            &ask_id,
            "allow-once",
            99,
            during,
        )
        .await;
        let reply = refusal(outcome, &spy);
        assert_eq!(reason_of(&reply), RefusalReason::StaleAsk, "{reply:?}");
        assert_eq!(
            state.turns().ask_lookup("s-w1"),
            AskLookup::Dropped(AskDropped::Input),
            "across the cap read: {across_the_cap_read}"
        );
    }
}

/// A clearing hook between the verb's admit and its write moves the CLI on: the agent's write
/// refuses `staleAsk`, writes nothing, and the ask ends as the hook's, not the agent's answer;
/// no later hook credits the agent.
#[tokio::test]
async fn a_clearing_hook_before_an_answers_write_is_not_the_agents_answer() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let spy = Spy::default();
    let during = |token: PermissionAnswerWrite, keys: &'static str| {
        assert_eq!(
            state.turns().ask_hook("s-w1", "PostToolUse", None, None),
            None,
            "an answer not yet written is never reported"
        );
        std::future::ready(spy.write_now(&state, token, keys))
    };
    let outcome = answer(
        true,
        &state,
        caller("s-w2"),
        "w1",
        &ask_id,
        "allow-once",
        99,
        during,
    )
    .await;
    assert_eq!(reason_of(&refusal(outcome, &spy)), RefusalReason::StaleAsk);
    assert_eq!(
        state.turns().ask_lookup("s-w1"),
        AskLookup::Dropped(AskDropped::Hook)
    );
    assert_eq!(
        state.turns().ask_hook("s-w1", "PostToolUse", None, None),
        None
    );
}

/// An agent's write into the asker waits for an answer's check and write to finish, so it can't
/// move the prompt between the screen check and the keystroke.
#[test]
fn an_agents_write_waits_for_an_answer_under_way() {
    let state = team_tree();
    let turns = state.turns();
    let ask_id = turns.hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let answer = AskAnswer {
        ask_id,
        ask_at_ms: 7,
        by: "w2".into(),
        choice_id: "allow-once".into(),
        choice_label: "Allow once".into(),
        at_ms: 99,
    };
    let ((), token) = turns
        .answer_ask("s-w1", |_| Ok::<_, ()>(((), answer)))
        .unwrap();
    let order = &Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        let written = turns.write_answer(token, bash_screen, |_| {
            let (started, ran) = std::sync::mpsc::channel();
            scope.spawn(move || {
                started.send(()).unwrap();
                turns.agent_writing("s-w1", || order.lock().unwrap().push("agent"));
            });
            ran.recv().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(50));
            order.lock().unwrap().push("answer");
            Ok(())
        });
        assert_eq!(written, Ok(()));
    });
    assert_eq!(*order.lock().unwrap(), ["answer", "agent"]);
}

/// A write whose keystroke fails after it was admitted holds the ask again and is never the
/// agent's answer; a clearing hook after a landed write reports nothing itself, and the verb
/// resolves the card with its answer once.
#[test]
fn an_answer_is_the_agents_only_once_its_write_lands() {
    let state = team_tree();
    let turns = state.turns();
    let ask_id = turns.hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let admit = |by: &str| {
        let answer = AskAnswer {
            ask_id: ask_id.clone(),
            ask_at_ms: 7,
            by: by.into(),
            choice_id: "allow-once".into(),
            choice_label: "Allow once".into(),
            at_ms: 99,
        };
        let ((), token) = turns
            .answer_ask("s-w1", |_| Ok::<_, ()>(((), answer.clone())))
            .unwrap();
        (answer, token)
    };
    let (first, token) = admit("w2");
    assert_eq!(
        turns.write_answer(token, bash_screen, |_| Err("gone".into())),
        Err(AnswerWriteError::Failed("gone".into()))
    );
    turns.unanswer("s-w1", &first);

    // A screen that can't be read with the rows above it types no allow.
    let (unread, token) = admit("w2");
    let unreadable = |_: &str| Err("no rows above".to_owned());
    assert_eq!(
        turns.write_answer(token, unreadable, |_| panic!("an allow typed unchecked")),
        Err(AnswerWriteError::Failed("no rows above".into()))
    );
    turns.unanswer("s-w1", &unread);
    assert!(matches!(turns.ask_lookup("s-w1"), AskLookup::Held(_)));

    // A token admitted for one answer doesn't write another's.
    let (_, stale) = admit("w2");
    let (second, _) = {
        let held = turns.ask_lookup("s-w1");
        assert!(matches!(held, AskLookup::Answered(_)), "{held:?}");
        turns.unanswer("s-w1", &first);
        admit("lead-b")
    };
    assert_eq!(
        turns.write_answer(stale, bash_screen, |_| Ok(())),
        Err(AnswerWriteError::Stale)
    );
    turns.unanswer("s-w1", &second);

    let (third, token) = admit("lead-b");
    assert_eq!(turns.write_answer(token, bash_screen, |_| Ok(())), Ok(()));
    assert_eq!(turns.ask_hook("s-w1", "PostToolUse", None, None), None);
    assert!(turns.commit_answer("s-w1", &third, false));
    assert_eq!(turns.ask_lookup("s-w1"), AskLookup::Answered(third));
    assert_eq!(turns.ask_hook("s-w1", "PostToolUse", None, None), None);
}

/// A launcher's handle reused by a later session doesn't stand for the launch that held it:
/// the chain can't be followed past it, so the grand-launcher is refused.
#[tokio::test]
async fn a_reused_launcher_handle_refuses() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    state.release_for_session("s-lead");
    launch(&state, "lead", "s-lead-2", None, team("core"));
    let spy = Spy::default();
    let outcome = answer_as(&state, caller("s-coord"), "w1", &ask_id, "allow-once", &spy).await;
    assert_eq!(
        reason_of(&refusal(outcome, &spy)),
        RefusalReason::OwnLaunchChain
    );
}

/// The self check compares sessions: the asker's session bound under a second handle is
/// still the asker.
#[tokio::test]
async fn the_asker_under_another_handle_is_refused() {
    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    launch(&state, "w1-again", "s-w1", None, team("core"));
    assert_eq!(
        state.handle_for_session("s-w1").as_deref(),
        Some("w1-again")
    );
    let spy = Spy::default();
    let outcome = answer_as(&state, caller("s-w1"), "w1", &ask_id, "allow-once", &spy).await;
    assert_eq!(
        reason_of(&refusal(outcome, &spy)),
        RefusalReason::OwnLaunchChain
    );
}

/// An answer's keystroke write blocks only its own session: a person typing into another
/// session, and any read of the asks, go on while it is written, and a person typing into the
/// answered session waits for it.
#[test]
fn an_answer_being_written_holds_up_only_its_own_session() {
    use std::sync::mpsc::{channel, RecvTimeoutError};
    use std::time::Duration;
    let turns = Arc::new(crate::agent_state::SessionTurnState::default());
    turns.hold_ask("s-a", ask_of(PERMISSION_BASH));
    turns.hold_ask("s-b", ask_of(PERMISSION_BASH));
    let ((), token) = turns
        .answer_ask("s-a", |lookup| {
            let AskLookup::Held(held) = lookup else {
                panic!("not held: {lookup:?}");
            };
            Ok::<_, ()>((
                (),
                AskAnswer {
                    ask_id: held.ask_id,
                    ask_at_ms: 0,
                    by: "w2".into(),
                    choice_id: "allow-once".into(),
                    choice_label: "Yes".into(),
                    at_ms: 0,
                },
            ))
        })
        .unwrap();
    let (started, write_started) = channel();
    let (release, released) = channel::<()>();
    let writer = {
        let turns = turns.clone();
        std::thread::spawn(move || {
            turns.write_answer(token, bash_screen, |_| {
                started.send(()).unwrap();
                released.recv().unwrap();
                Ok(())
            })
        })
    };
    write_started.recv().unwrap();
    let typed_in = |session: &'static str| {
        let (done, typed) = channel();
        let turns = turns.clone();
        std::thread::spawn(move || {
            turns.person_typed(session);
            done.send(()).unwrap();
        });
        typed
    };
    typed_in("s-b")
        .recv_timeout(Duration::from_secs(5))
        .expect("another session's keystroke waits on no answer");
    assert_eq!(
        turns.ask_lookup("s-b"),
        AskLookup::Dropped(AskDropped::Input)
    );
    assert!(matches!(turns.ask_lookup("s-a"), AskLookup::Answered(_)));
    let typed_a = typed_in("s-a");
    assert_eq!(
        typed_a.recv_timeout(Duration::from_millis(200)),
        Err(RecvTimeoutError::Timeout),
        "the answered session's keystroke waits for the answer's write"
    );
    release.send(()).unwrap();
    assert!(writer.join().unwrap().is_ok());
    typed_a.recv_timeout(Duration::from_secs(5)).unwrap();
}

/// The held ask comes from a hook a process in the asking session could forge, so an allow is
/// typed only when the asker's screen shows that same call: one it doesn't show refuses
/// `askMismatch`, writes nothing and leaves the ask open; a deny is typed whatever it shows.
#[tokio::test]
async fn an_allow_is_typed_only_when_the_screen_shows_the_held_call() {
    let other_command = captured_screen("Bash").replace("touch created.txt", "rm -rf ~/work");
    for screen in [
        captured_screen("Edit"),
        other_command.clone(),
        String::new(),
    ] {
        let state = team_tree();
        let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
        let spy = Spy::default();
        spy.show(&screen);
        let outcome = answer_as(&state, caller("s-w2"), "w1", &ask_id, "allow-once", &spy).await;
        let reply = refusal(outcome, &spy);
        assert_eq!(reason_of(&reply), RefusalReason::AskMismatch, "{screen}");
        assert!(
            matches!(state.turns().ask_lookup("s-w1"), AskLookup::Held(held) if held.ask_id == ask_id),
            "the ask is open to an answer again"
        );
    }

    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let spy = Spy::default();
    spy.show(&other_command);
    answer_as(&state, caller("s-w2"), "w1", &ask_id, "deny", &spy)
        .await
        .unwrap();
    assert_eq!(spy.written(), [("s-w1".to_owned(), b"\x1b".to_vec())]);

    let state = team_tree();
    let ask_id = state.turns().hold_ask("s-w1", ask_of(PERMISSION_BASH));
    let spy = Spy::default();
    spy.show(&captured_screen("Bash"));
    answer_as(&state, caller("s-w2"), "w1", &ask_id, "allow-once", &spy)
        .await
        .unwrap();
    assert_eq!(spy.written(), [("s-w1".to_owned(), b"1".to_vec())]);
}
