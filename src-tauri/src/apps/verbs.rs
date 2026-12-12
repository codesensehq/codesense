// SPDX-License-Identifier: MIT
//! An app's data verbs, run from its tile with `app.call` (`design/SV-APPS/app-spec.md` 2.3, the
//! first slice of the verb gate). A verb names one write tool on the app's own server; its
//! arguments are checked against the manifest and mapped to the tool's. A `confirm: always` verb
//! is held for the person's confirm sheet by the dispatcher ([`needs_confirm`]), then waits out
//! its `hold` in this process with Cancel ([`Holds`]), so a crash during the hold sends nothing.
use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::{Map, Value};
use tokio::sync::oneshot;

use super::manifest::{FieldDecl, VerbDecl};
use super::Manifest;

/// The verb `name` as `manifest` declares it.
pub(crate) fn declared<'a>(manifest: &'a Manifest, name: &str) -> Result<&'a VerbDecl, String> {
    manifest.verbs.get(name).ok_or_else(|| {
        format!(
            "apps/{}/app.yaml declares no verb {name}; app_describe lists its verbs",
            manifest.app
        )
    })
}

/// Whether a tile's `app.call` with `args` needs the person's confirm: the verb it names is
/// `confirm: always`. A call the engine will refuse anyway (not an app tile, an unknown verb)
/// needs none.
pub(crate) fn needs_confirm(
    frame: &crate::dashboard_stream::frame::FrameRecord,
    args: &Value,
) -> bool {
    let Some(verb) = args["verb"].as_str() else {
        return false;
    };
    super::view::app_tile(frame)
        .ok()
        .and_then(|tile| tile.manifest.verbs.get(verb).map(VerbDecl::confirms))
        .unwrap_or(false)
}

/// The tool and its arguments for one call: `args` checked against the verb's declared
/// arguments (no undeclared one, each of its type, every required one present), then mapped.
pub(crate) fn tool_call(
    name: &str,
    verb: &VerbDecl,
    args: &Value,
) -> Result<(String, Map<String, Value>), String> {
    let tool = verb
        .tool
        .clone()
        .filter(|t| !t.trim().is_empty())
        .ok_or_else(|| format!("{name} names no tool; it cannot run yet"))?;
    let args = match args {
        Value::Null => Map::new(),
        Value::Object(map) => map.clone(),
        _ => return Err(format!("{name}: args must be an object")),
    };
    for (arg, value) in &args {
        let decl = verb
            .args
            .get(arg)
            .ok_or_else(|| format!("{name} takes no argument {arg}"))?;
        if !super::actions::fits(decl, value) {
            return Err(format!("{name}: {arg} must be {}", FieldDecl::kind(decl)));
        }
    }
    for (arg, decl) in &verb.args {
        let required = matches!(decl, FieldDecl::Full { required: true, .. });
        if required && args.get(arg).is_none_or(Value::is_null) {
            return Err(format!("{name}: {arg} is required"));
        }
    }
    let mapped = match &verb.map {
        None => args,
        Some(map) => map
            .iter()
            .filter_map(|(key, value)| {
                let value = match value.as_str().and_then(|v| v.strip_prefix("$args.")) {
                    Some(arg) => args.get(arg).cloned()?,
                    None => value.clone(),
                };
                Some((key.clone(), value))
            })
            .collect(),
    };
    Ok((tool, mapped))
}

/// The calls waiting out their hold, by frame and verb, each with the sender that cancels it.
#[derive(Default)]
pub(crate) struct Holds {
    held: Mutex<HashMap<(String, String), oneshot::Sender<()>>>,
}

impl Holds {
    /// Starts a hold for `verb` in `frame_id`; the receiver fires when it is cancelled. A second
    /// hold for the same verb and frame cancels the first.
    pub(crate) fn start(&self, frame_id: &str, verb: &str) -> oneshot::Receiver<()> {
        let (tx, rx) = oneshot::channel();
        let previous = self
            .held
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert((frame_id.into(), verb.into()), tx);
        if let Some(previous) = previous {
            let _ = previous.send(());
        }
        rx
    }

    /// Ends a hold that ran out, so a late Cancel finds nothing.
    pub(crate) fn finish(&self, frame_id: &str, verb: &str) {
        self.held
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&(frame_id.into(), verb.into()));
    }

    /// Cancels the hold for `verb` in `frame_id`. Returns whether one was waiting.
    pub(crate) fn cancel(&self, frame_id: &str, verb: &str) -> bool {
        let sender = self
            .held
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&(frame_id.into(), verb.into()));
        sender.is_some_and(|tx| tx.send(()).is_ok())
    }

    /// Cancels every hold of a closed frame.
    pub(crate) fn drop_frame(&self, frame_id: &str) {
        let mut held = self.held.lock().unwrap_or_else(|p| p.into_inner());
        let keys: Vec<_> = held
            .keys()
            .filter(|(f, _)| f == frame_id)
            .cloned()
            .collect();
        for key in keys {
            if let Some(tx) = held.remove(&key) {
                let _ = tx.send(());
            }
        }
    }
}

/// One action event for a data verb: the app, the verb, the argument names (never their
/// values: a body or an address stays out of events) and why, at a phase: `confirmed`,
/// `held`, `cancelled`, `sent` or `failed`. The event that ends a call also carries its
/// [`with_result`].
pub(crate) fn verb_event(
    app: &str,
    verb: &str,
    args: &Map<String, Value>,
    why: Option<&str>,
    phase: &str,
    at: u64,
) -> Value {
    serde_json::json!({
        "kind": "app-verb",
        "phase": phase,
        "app": app,
        "what": verb,
        "target": { "args": args.keys().collect::<Vec<_>>() },
        "why": super::actions::why_line(why),
        "at": at,
    })
}

/// How a verb's call ended, by the tool's own answer: `ok`, or `failed` when the call did not
/// complete or the tool answered with `isError` (`sent` only says the call completed).
pub(crate) fn call_result<E>(result: &Result<Value, E>) -> &'static str {
    match result {
        Ok(answer) if answer.get("isError") != Some(&Value::Bool(true)) => "ok",
        _ => "failed",
    }
}

/// `event` with the call's outcome beside its phase: `ok`, `failed` or `cancelled`.
pub(crate) fn with_result(mut event: Value, result: &str) -> Value {
    event["result"] = Value::String(result.to_string());
    event
}

/// What an agent's `app_call` runs: the app's server, the verb's tool and its mapped arguments,
/// found in the binding's packages, Private first. A `confirm: always` verb is not run for an
/// agent; the person's card for it is a later slice.
pub(crate) struct AgentCall {
    pub(crate) app: String,
    pub(crate) verb: String,
    pub(crate) server: String,
    pub(crate) tool: String,
    pub(crate) args: Map<String, Value>,
}

/// The call an agent's `app_call {app, verb, args}` makes, or why it cannot.
pub(crate) fn agent_call(
    binding: &crate::records::binding::Binding,
    app: &str,
    verb: &str,
    args: &Value,
) -> Result<AgentCall, String> {
    let (_, package) = super::packages(binding)
        .into_iter()
        .find(|(_, p)| p.folder == app)
        .ok_or_else(|| format!("no app package apps/{app}/ in your Private or team content"))?;
    let manifest = package.manifest.as_ref().map_err(|findings| {
        format!(
            "apps/{app}/app.yaml has {} problem(s); app_validate lists them",
            findings.len()
        )
    })?;
    let decl = declared(manifest, verb)?;
    if decl.confirms() {
        return Err(format!(
            "confirm-required: {verb} is confirm: always, and an agent's call waits for the \
             person; ask them to run it from the app's tile"
        ));
    }
    let (tool, args) = tool_call(verb, decl, args)?;
    Ok(AgentCall {
        app: app.into(),
        verb: verb.into(),
        server: manifest.server.clone().unwrap_or_default(),
        tool,
        args,
    })
}
