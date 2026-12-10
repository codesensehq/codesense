// SPDX-License-Identifier: MIT
//! A held verb as the person's question. When a `confirm: always` verb waits on the person's
//! confirm sheet while an agent drives the page, the agent is waiting on the person just as if it
//! had called `ask_user`: the engine opens the same structured ask (`mcp:ask-user`, built by
//! [`crate::mcp::ask_structured::add_structured`]), so the needs-you set and the "catch me up"
//! briefing show it with its question, its Approve and Decline, the agent's why and the tile.
//!
//! One decision, two places to give it, and the first answer wins:
//! - answered in the ask, the engine tells the sheet (`verb:confirm-answer`), which settles as if
//!   clicked: it runs the call if allowed, once;
//! - answered on the sheet (`verb_answer`), the ask closes as `handled`.
//!
//! The question names the verb and its argument names, never their values.
use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::{json, Map, Value};
use tauri::{Emitter, Manager};

use crate::mcp::ask_structured::{add_structured, AskEvidence, AskOption};
use crate::mcp::state::{AskUserAction, AskUserRegistry};

/// The event that settles an open confirm sheet from the ask: `{confirmId, allow}`.
pub(crate) const CONFIRM_ANSWER_EVENT: &str = "verb:confirm-answer";
/// The ask's two choices.
const APPROVE: &str = "Approve";
const DECLINE: &str = "Decline";

/// Open asks by the confirm sheet they stand for: `(correlation id, session)`. Tauri-managed.
#[derive(Default)]
pub(crate) struct HeldAsks {
    by_confirm: Mutex<HashMap<String, (String, String)>>,
}

impl HeldAsks {
    pub(crate) fn new() -> Self {
        Self {
            by_confirm: Mutex::new(HashMap::new()),
        }
    }

    fn with<T>(&self, f: impl FnOnce(&mut HashMap<String, (String, String)>) -> T) -> T {
        f(&mut self.by_confirm.lock().unwrap_or_else(|p| p.into_inner()))
    }

    fn open(&self, confirm_id: &str, correlation: &str, session: &str) {
        self.with(|asks| asks.insert(confirm_id.into(), (correlation.into(), session.into())));
    }

    /// The ask for `confirm_id`, taken: whoever takes it answers, and nobody else.
    fn take(&self, confirm_id: &str) -> Option<(String, String)> {
        self.with(|asks| asks.remove(confirm_id))
    }
}

/// What the ask says: the agent waits to run `verb` in `app` with `arg_names`, for `why`, in the
/// tile `tile`.
pub(crate) struct HeldVerb<'a> {
    pub(crate) agent: &'a str,
    pub(crate) app: &'a str,
    pub(crate) verb: &'a str,
    pub(crate) arg_names: &'a [String],
    pub(crate) why: Option<&'a str>,
    pub(crate) tile: &'a str,
}

/// The `mcp:ask-user` payload for a held verb.
pub(crate) fn ask_payload(
    correlation: &str,
    session: &str,
    held: &HeldVerb<'_>,
) -> Result<Value, String> {
    let question = match held.arg_names {
        [] => format!("Let {} run \"{}\" in {}?", held.agent, held.verb, held.app),
        names => format!(
            "Let {} run \"{}\" in {} with {}?",
            held.agent,
            held.verb,
            held.app,
            names.join(", ")
        ),
    };
    let mut payload = json!({
        "correlationId": correlation,
        "sessionId": session,
        "question": question,
        "category": "approval",
        "source": "held-verb",
    });
    let options = [
        AskOption::Detailed {
            label: APPROVE.into(),
            consequence: Some(format!("{} runs \"{}\" now, once.", held.app, held.verb)),
            next: Some(format!("{} carries on with its task.", held.agent)),
        },
        AskOption::Detailed {
            label: DECLINE.into(),
            consequence: Some("Nothing is run.".into()),
            next: Some(format!("{} is told you declined.", held.agent)),
        },
    ];
    let evidence = [AskEvidence {
        kind: "tile".into(),
        reference: held.tile.into(),
        label: Some(held.app.into()),
    }];
    add_structured(
        &mut payload,
        held.why,
        Some(&options),
        None,
        Some(&evidence),
    )?;
    Ok(payload)
}

/// Whether an ask's answer allows the verb: Approve does; Decline, or any other answer, does
/// not. None when the ask ended without an answer (dismissed, timed out): the sheet stays.
pub(crate) fn allows(action: AskUserAction, content: Option<&str>) -> Option<bool> {
    match action {
        AskUserAction::Accept => Some(content.map(str::trim) == Some(APPROVE)),
        AskUserAction::Decline => Some(false),
        AskUserAction::Cancel | AskUserAction::Handled => None,
    }
}

/// Opens the ask for the confirm sheet `confirm_id`, held for the agent `session`, and settles
/// the sheet when the person answers it there first.
pub(crate) fn open<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    confirm_id: &str,
    session: &str,
    held: &HeldVerb<'_>,
) {
    let (Some(registry), Some(asks)) = (
        app.try_state::<AskUserRegistry>(),
        app.try_state::<std::sync::Arc<HeldAsks>>(),
    ) else {
        return;
    };
    let asks = asks.inner().clone();
    let (correlation, reply) = registry.register(session);
    let payload = match ask_payload(&correlation, session, held) {
        Ok(payload) => payload,
        Err(error) => {
            registry.take(&correlation);
            log::warn!(target: "apps", "held verb ask not opened: {error}");
            return;
        }
    };
    asks.open(confirm_id, &correlation, session);
    if let Err(error) = app.emit("mcp:ask-user", payload) {
        asks.take(confirm_id);
        registry.take(&correlation);
        log::warn!(target: "apps", "held verb ask not emitted: {error}");
        return;
    }
    let app = app.clone();
    let confirm_id = confirm_id.to_string();
    tauri::async_runtime::spawn(async move {
        let Ok(outcome) = reply.await else { return };
        // Answered on the sheet first: the sheet took the ask, and this answer is `handled`.
        if asks.take(&confirm_id).is_none() {
            return;
        }
        let Some(allow) = allows(outcome.action, outcome.content.as_deref()) else {
            return;
        };
        let answer = json!({ "confirmId": confirm_id, "allow": allow });
        if let Err(error) = app.emit(CONFIRM_ANSWER_EVENT, answer) {
            log::warn!(target: "apps", "held verb answer not delivered: {error}");
        }
    });
}

/// The person answered the confirm sheet `confirm_id` itself: its ask, if one is open, closes as
/// `handled`, and a later answer to the ask finds nothing.
pub(crate) fn settled_on_sheet<R: tauri::Runtime>(app: &tauri::AppHandle<R>, confirm_id: &str) {
    let Some(asks) = app.try_state::<std::sync::Arc<HeldAsks>>() else {
        return;
    };
    let Some((correlation, session)) = asks.take(confirm_id) else {
        return;
    };
    if let Some(registry) = app.try_state::<AskUserRegistry>() {
        if let Some(reply) = registry.take(&correlation) {
            let _ = reply.send(crate::mcp::state::AskUserOutcome::handled());
        }
    }
    let closed = json!({
        "sessionId": session,
        "correlationId": correlation,
        "reason": "handled",
    });
    if let Err(error) = app.emit(crate::mcp::handler::ASK_USER_CLOSED_EVENT, closed) {
        log::warn!(target: "apps", "held verb ask not closed: {error}");
    }
}

/// The argument names of an `app.call`'s `args`, sorted; never their values.
pub(crate) fn arg_names(args: &Value) -> Vec<String> {
    let mut names: Vec<String> = args
        .get("args")
        .and_then(Value::as_object)
        .map(Map::keys)
        .map(|keys| keys.cloned().collect())
        .unwrap_or_default();
    names.sort();
    names
}
