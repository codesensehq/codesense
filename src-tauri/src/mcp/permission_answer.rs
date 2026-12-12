// SPDX-License-Identifier: MIT
//! `permission_ask_read` and `permission_answer`: an agent reads another agent's held
//! permission ask and answers it with one of its one-shot choices, writing the keystroke the
//! permission card writes for that choice.
//!
//! Who may answer: an agent in a tab CodeSense launched or registered, of the asker's team, that
//! is neither the asker nor in its launch chain, nor has the asker in its own chain. A chain that
//! can't be followed refuses. Both sessions are on this Mac, and the asker is an agent launch, not
//! a person's own CLI in a tab they opened. Each check refuses with a typed
//! [`RefusalReason`] in the tile verbs' [`Reply`] envelope, and nothing is written.
//!
//! The ask, its preview and the answer record stay in memory; nothing here is logged or published
//! on a live-hub topic.

use std::future::Future;

use serde_json::{json, Value};

use codesense_pty_core::agent_cli::permission::{AskChoice, PermissionAsk, PreviewKind};

use crate::agent_state::{AskAnswer, AskDropped, AskLookup, HeldAsk, PermissionAnswerWrite};
use crate::commands::dashboard_launch::DashboardLaunchState;
use crate::groups::verb::{Fix, RefusalReason, Reply};

/// Who calls, as the MCP connection proves it.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Caller<'a> {
    /// A connection from another machine.
    Remote,
    /// A connection on this Mac, with the tab session it is bound to, if any.
    Local(Option<&'a str>),
}

/// The read's text with the tiles flag off.
const READ_OFF: &str = "Tiles are turned off, so a permission ask can't be read over MCP. \
    Answer it on its card or in its CLI.";
/// The answer's text with the tiles flag off.
const ANSWER_OFF: &str = "Tiles are turned off, so a permission ask can't be answered over MCP. \
    Answer it on its card or in its CLI.";

/// What an answer wrote, for the caller's reply and the asker's conversation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Answered {
    /// The asker's handle, which the conversation line is logged to.
    pub handle: String,
    /// The asker's session.
    pub session: String,
    pub answer: AskAnswer,
    /// No hook follows this answer (a reject), so the caller resolves the ask's card with it.
    pub resolves_card: bool,
}

/// Why an answer wrote nothing: refused before or at its write, which never reports ok.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum AnswerError {
    Refused(Reply),
}

/// Why an answer's keystroke wasn't written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WriteError {
    /// The asking session takes no automatic input now: it is held, or over its spend cap.
    Refused(String),
    /// The answer no longer holds the ask: a person answered it, or it moved on.
    Stale,
    /// The asker's screen doesn't show the held ask, so an allow isn't typed.
    Mismatch,
    /// The write failed.
    Failed(String),
}

fn refused(reason: RefusalReason) -> Reply {
    Reply::refused(reason, None)
}

fn refused_with(reason: RefusalReason, message: String) -> Reply {
    Reply::Refused {
        reason,
        message,
        fix: None,
    }
}

/// The asker's session and the caller's handle, once the caller may read or answer its ask.
fn asker_session(
    launch: &DashboardLaunchState,
    caller: Caller<'_>,
    handle: &str,
) -> Result<(String, String), Reply> {
    let caller_session = match caller {
        Caller::Remote => return Err(refused(RefusalReason::RemoteSession)),
        Caller::Local(session) => session,
    };
    let (caller_session, caller_handle) = caller_session
        .and_then(|session| Some((session, launch.handle_for_session(session)?)))
        .ok_or_else(|| refused(RefusalReason::NoCallerTab))?;
    if launch.remote_shell_by_handle(handle).is_some()
        || launch.remote_shell_by_handle(&caller_handle).is_some()
    {
        return Err(refused(RefusalReason::RemoteSession));
    }
    // The opaque handle resolved trusted-side: a raw session id names no handle.
    let asker = launch.resolve(handle).ok_or_else(|| Reply::Validation {
        message: format!("no live session for handle '{handle}'"),
    })?;
    // Sessions, not handles, are compared: a handle may be reused or bound twice.
    if caller_handle == handle || asker == caller_session {
        return Err(refused(RefusalReason::OwnLaunchChain));
    }
    if !launch.handle_is_agent_launch(handle) {
        return Err(refused(RefusalReason::NotAgentLaunch));
    }
    let chain = |of: &str| {
        launch.launch_chain(of).map_err(|hop| {
            let past = hop.launcher.map(|l| format!(" to {l}")).unwrap_or_default();
            refused_with(
                RefusalReason::OwnLaunchChain,
                format!(
                    "{} {}'s launch chain can't be followed{past}.",
                    RefusalReason::OwnLaunchChain.refusal_text(),
                    hop.from
                ),
            )
        })
    };
    let (asker_chain, caller_chain) = (chain(handle)?, chain(&caller_handle)?);
    let caller_in_asker_chain = asker_chain.iter().any(|hop| hop.session == caller_session);
    if caller_in_asker_chain || caller_chain.iter().any(|hop| hop.session == asker) {
        return Err(refused(RefusalReason::OwnLaunchChain));
    }
    // Both teams recorded at launch, org and team alike; the handles are never parsed.
    match (
        launch.launch_team(handle),
        launch.launch_team(&caller_handle),
    ) {
        (Some(asks), Some(calls)) if asks == calls => Ok((asker, caller_handle)),
        _ => Err(refused(RefusalReason::OtherTeam)),
    }
}

/// The refusal for a session with no held ask, naming who or what answered its last one.
fn no_open_ask(lookup: &AskLookup) -> Reply {
    let text = RefusalReason::NoOpenAsk.refusal_text();
    let message = match lookup {
        AskLookup::Answered(answer) => format!(
            "{text} {} answered its last one: {}.",
            answer.by, answer.choice_label
        ),
        AskLookup::Dropped(AskDropped::Input) => {
            format!("{text} Its last one was answered in its terminal.")
        }
        AskLookup::Dropped(AskDropped::Hook) => {
            format!("{text} Its last one was answered in its CLI.")
        }
        AskLookup::Dropped(AskDropped::Exit) => format!("{text} Its session ended."),
        AskLookup::Held(_) | AskLookup::None => text.to_owned(),
    };
    refused_with(RefusalReason::NoOpenAsk, message)
}

/// The held ask an agent may answer from its card's choices, or the refusal. An ask whose
/// runtime's menu its adapter can't derive has no choices, and is answered only in its CLI.
fn answerable(lookup: AskLookup) -> Result<HeldAsk, Reply> {
    let AskLookup::Held(held) = lookup else {
        return Err(no_open_ask(&lookup));
    };
    if held.hold.is_some() || matches!(held.ask.choices.as_slice(), []) {
        return Err(refused(RefusalReason::CliOnly));
    }
    Ok(held)
}

/// Whether an agent may pick `choice` of `ask`, or the refusal: a choice that holds past the
/// ask, or one whose effect the adapter doesn't know, and an allow of a call the agent can't
/// see in full (no preview, or one cut to its bound), are left to a person. A reject always
/// may be picked.
fn agent_may_pick(ask: &PermissionAsk, choice: &AskChoice) -> Result<(), Reply> {
    if choice.rejects {
        return Ok(());
    }
    let person = |why: String| {
        refused_with(
            RefusalReason::PersonOnly,
            format!("Only a person can allow this call: {why}; use the card or the CLI."),
        )
    };
    if !ask.menu_known {
        return Err(person(format!(
            "what its prompt's options do for {} isn't known here",
            ask.tool
        )));
    }
    if !choice.once {
        return Err(refused(RefusalReason::PersonOnly));
    }
    if ask.preview.kind == PreviewKind::None {
        return Err(person("its call has no preview to read".to_owned()));
    }
    if ask.preview.cut {
        return Err(person(format!(
            "its preview is cut and shows only part of its {} lines",
            ask.preview.lines
        )));
    }
    Ok(())
}

/// `permission_ask_read`: the open ask of `handle`'s session as its card shows it, with the id
/// an answer names.
pub(crate) fn read_ask(
    tiles: bool,
    launch: &DashboardLaunchState,
    caller: Caller<'_>,
    handle: &str,
) -> Reply {
    if !tiles {
        return refused_with(RefusalReason::FlagOff, READ_OFF.to_owned());
    }
    let asker = match asker_session(launch, caller, handle) {
        Ok((asker, _)) => asker,
        Err(reply) => return reply,
    };
    match answerable(launch.turns().ask_lookup(&asker)) {
        Ok(held) => Reply::Ok {
            result: ask_json(&held),
        },
        Err(reply) => reply,
    }
}

/// What the read returns of a held ask: no keys, which only the verb writes, and `once` only
/// for a choice an agent may pick.
fn ask_json(held: &HeldAsk) -> Value {
    let choices: Vec<Value> = held
        .ask
        .choices
        .iter()
        .map(|c| {
            let once = c.once && agent_may_pick(&held.ask, c).is_ok();
            json!({ "id": c.id, "label": c.label, "once": once })
        })
        .collect();
    json!({
        "askId": held.ask_id,
        "tool": held.ask.tool,
        "preview": held.ask.preview,
        "choices": choices,
    })
}

/// `permission_answer`: answer `handle`'s held ask `ask_id` with `choice`, writing its keys once
/// through `write(token, keys)`, which writes only under the token's check. The ask is marked as
/// being answered before the write, so a second answer refuses; the answer replaces it once the
/// write lands, unless a person typed meanwhile. A refused or failed write opens it to an answer
/// again, reports `staleAsk` (or `sessionHeld` for a held or capped asker) and is never the
/// agent's answer.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn answer<W, F>(
    tiles: bool,
    launch: &DashboardLaunchState,
    caller: Caller<'_>,
    handle: &str,
    ask_id: &str,
    choice: &str,
    at_ms: u64,
    write: W,
) -> Result<Answered, AnswerError>
where
    W: FnOnce(PermissionAnswerWrite, &'static str) -> F,
    F: Future<Output = Result<(), WriteError>>,
{
    if !tiles {
        return Err(AnswerError::Refused(refused_with(
            RefusalReason::FlagOff,
            ANSWER_OFF.to_owned(),
        )));
    }
    let (asker, by) = asker_session(launch, caller, handle).map_err(AnswerError::Refused)?;
    let ((keys, rejects, answer), token) = launch
        .turns()
        .answer_ask(&asker, |lookup| {
            let held = answerable(lookup)?;
            if held.ask_id != ask_id {
                return Err(refused(RefusalReason::StaleAsk));
            }
            let Some(picked) = held.ask.choice(choice) else {
                let choices = held.ask.choices.iter().map(|c| c.id.to_owned()).collect();
                let ids = held.ask.choices.iter().map(|c| c.id).collect::<Vec<_>>();
                return Err(Reply::Refused {
                    reason: RefusalReason::UnknownChoice,
                    message: format!(
                        "{} Its choices: {}.",
                        RefusalReason::UnknownChoice.refusal_text(),
                        ids.join(", ")
                    ),
                    fix: Some(Fix::Choices { choices }),
                });
            };
            agent_may_pick(&held.ask, picked)?;
            let answer = AskAnswer {
                ask_id: held.ask_id.clone(),
                ask_at_ms: held.ask.at_ms,
                by: by.clone(),
                choice_id: picked.id.to_owned(),
                choice_label: picked.label.to_string(),
                at_ms,
            };
            Ok(((picked.keys, picked.rejects, answer.clone()), answer))
        })
        .map_err(AnswerError::Refused)?;
    if let Err(error) = write(token, keys).await {
        launch.turns().unanswer(&asker, &answer);
        let stale = RefusalReason::StaleAsk.refusal_text();
        return Err(AnswerError::Refused(match error {
            WriteError::Refused(why) => refused_with(
                RefusalReason::SessionHeld,
                format!("{} {why}", RefusalReason::SessionHeld.refusal_text()),
            ),
            WriteError::Stale => refused(RefusalReason::StaleAsk),
            WriteError::Mismatch => refused(RefusalReason::AskMismatch),
            WriteError::Failed(error) => refused_with(
                RefusalReason::StaleAsk,
                format!("{stale} The answer didn't reach the CLI: {error}"),
            ),
        }));
    }
    let resolves_card = launch.turns().commit_answer(&asker, &answer, rejects);
    Ok(Answered {
        handle: handle.to_owned(),
        session: asker,
        answer,
        resolves_card,
    })
}

/// The line the asker's conversation gets for an agent's answer.
pub(crate) fn answer_line(answer: &AskAnswer) -> String {
    format!("{} answered: {}", answer.by, answer.choice_label)
}

#[cfg(test)]
#[path = "permission_answer_tests.rs"]
mod tests;
