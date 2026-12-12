// SPDX-License-Identifier: MIT
//! Generic agent control of a tile: an agent sees any app or HTML tile's UI with `tile_read`
//! (`elements`, an accessibility snapshot with refs) and uses it with `tile_act` by ref: `click`,
//! `type`, `press`, `select`, `scroll`, `hover`. No app code is needed; an app's declared view
//! actions (`super::actions`) stay as shortcuts. The tile driver the host injects into the frame
//! (`/kit/v1/tile-driver.js`, built from `src/features/dashboard/lib/tile-driver/`) does the
//! reading and the acting; this module checks a request before it reaches the frame, keeps who
//! is driving which frame, and holds the confirm policy.
//!
//! - **Who may drive a tile**: the same rule as declared actions. The caller's scope must admit
//!   the tile's page file, and the tile is a top-level frame of the person's Private or team
//!   content ([`drivable`]); a message frame or a built-in never is.
//! - **Attribution**: while an agent's generic action runs on a frame, and for [`SETTLE_MS`]
//!   after it, a verb the page calls (`codesense.app.call`) is attributed to that agent
//!   ([`Driving`]). The verb still passes the page's verb gate as any tile call does: a
//!   `confirm: always` verb (send) always asks the person.
//! - **Confirm controls**: a control marked `data-cs-confirm` (approve, send, allow) is acted on
//!   only when [`may_click_confirm`] allows it: the acting agent is the one the person is
//!   chatting with. Every attempt is audited ([`audit_confirm`]), allowed or refused.
//! - **Pause**: the person can pause one agent ([`Paused`]). Its next `tile_act` waits until
//!   it is resumed, and an action in flight ends at its next character or step with `paused`,
//!   keeping what it typed. Other agents keep going.
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::dashboard_stream::frame::{FrameCallerKind, FrameRecord};

/// The generic actions, by name. Declared view actions are namespaced (`<app>.<name>`), so the
/// two never collide.
pub(crate) const GENERIC_ACTIONS: [&str; 7] = [
    "click", "type", "press", "select", "scroll", "hover", "show",
];
/// How long after a generic action a verb the page calls is still the agent's.
pub(crate) const SETTLE_MS: u64 = 2_000;
/// The longest text one `type` enters.
pub(crate) const MAX_TEXT: usize = 10_000;
/// How long the engine waits for the frame: paced typing of a long text takes a few seconds.
pub(crate) const DRIVE_TIMEOUT_MS: u64 = 20_000;

/// Whether `action` is a generic action rather than an app's declared one.
pub(crate) fn is_generic(action: &str) -> bool {
    GENERIC_ACTIONS.contains(&action)
}

/// What an agent drives: an app or HTML tile's frame, a host-rendered tile (a docs, code or file
/// viewer, a story page, Notes, a page like Settings) by its tile key, in the main window, or a
/// Browser tab.
#[derive(Debug, Clone)]
pub(crate) enum Target {
    Frame(FrameRecord),
    Host {
        key: String,
        /// The file the tile shows, as the window reported it, for the scope check.
        file: Option<String>,
    },
    /// A Browser tab (`browser:<id>`), driven by the engine over the browser's in-process
    /// DevTools protocol (`super::browser_drive`), never by a script in the page.
    Browser { key: String },
}

/// Whether `tile` is a tile key (`doc:…`, `inbox:…`, `page:…`, `app:…`), not a frame id.
pub(crate) fn is_tile_key(tile: &str) -> bool {
    use crate::groups::leaf_id::{leaf_ref_problem, Layer};
    leaf_ref_problem(tile, Layer::Private).is_none()
        || leaf_ref_problem(tile, Layer::Shared).is_none()
}

/// The drivable frame an app tile key names: the frame minted for that tile's instance
/// (`<key>@<workspace>`, `crate::apps::settings::instance_of`).
pub(crate) fn frame_of_key(frames: Vec<FrameRecord>, key: &str) -> Option<FrameRecord> {
    let prefix = format!("{key}@");
    Iterator::find(&mut frames.into_iter(), |f| {
        drivable(f).is_ok()
            && crate::apps::settings::instance_of(f).is_some_and(|i| str::starts_with(i, &prefix))
    })
}

/// Whether an agent may drive the frame at all: a top-level frame showing a page of the
/// person's Private or team content. The page file's scope is checked by the caller.
pub(crate) fn drivable(frame: &FrameRecord) -> Result<(), String> {
    match frame.kind {
        FrameCallerKind::Private | FrameCallerKind::Team if frame.parent_frame.is_none() => Ok(()),
        _ => Err("only an app or HTML tile of your Private or team content can be driven".into()),
    }
}

fn is_ref(value: &str) -> bool {
    value.len() > 1
        && value.len() <= 12
        && value.starts_with('e')
        && Iterator::all(&mut str::bytes(&value[1..]), |b| b.is_ascii_digit())
}

/// The op the frame runs for a generic `action` with `args`, or why the args do not fit.
pub(crate) fn generic_op(action: &str, args: &Value) -> Result<Map<String, Value>, String> {
    if !is_generic(action) {
        return Err(format!("{action} is not a generic action"));
    }
    let args = match args {
        Value::Null => Map::new(),
        Value::Object(map) => map.clone(),
        _ => return Err(format!("{action}: args must be an object")),
    };
    let allowed: &[&str] = match action {
        "click" | "hover" | "show" => &["ref"],
        "type" => &["ref", "text", "submit", "append", "pace"],
        "press" => &["ref", "key"],
        "select" => &["ref", "option"],
        "scroll" => &["ref", "direction"],
        _ => &[],
    };
    if let Some(extra) = Iterator::find(&mut Map::keys(&args), |k| {
        !Iterator::any(&mut allowed.iter(), |a| *a == **k)
    }) {
        return Err(format!(
            "{action} takes no argument {extra}; it takes {}",
            allowed.join(", ")
        ));
    }
    let text = |key: &str| args.get(key).and_then(Value::as_str);
    let has = |key: &str| args.get(key).is_some_and(|v| !v.is_null());
    if has("ref") && !text("ref").is_some_and(is_ref) {
        return Err(format!(
            "{action}: ref must be a ref from tile_read's elements, like e12"
        ));
    }
    let needs_ref = match action {
        "press" => false,
        "scroll" => !has("direction"),
        _ => true,
    };
    if needs_ref && !has("ref") {
        return Err(format!("{action} needs a ref from tile_read's elements"));
    }
    for flag in ["submit", "append"] {
        if has(flag) && !args[flag].is_boolean() {
            return Err(format!("{action}: {flag} must be true or false"));
        }
    }
    match action {
        "type" => {
            let value = text("text").ok_or("type needs text")?;
            if Iterator::count(value.chars()) > MAX_TEXT {
                return Err(format!("type enters at most {MAX_TEXT} characters at once"));
            }
            if has("pace") && !matches!(text("pace"), Some("human" | "instant")) {
                return Err("type: pace is human or instant".into());
            }
        }
        "press" => {
            let key = text("key").ok_or("press needs a key, like Enter or ArrowDown")?;
            if str::is_empty(key.trim()) || Iterator::count(key.chars()) > 40 {
                return Err("press: key is one key, like Enter, ArrowDown or Shift+Tab".into());
            }
        }
        "select" => {
            if !text("option").is_some_and(|o| !str::is_empty(o.trim())) {
                return Err("select needs an option, by its label or value".into());
            }
        }
        "scroll" => {
            if has("direction") && !matches!(text("direction"), Some("up" | "down")) {
                return Err("scroll: direction is up or down".into());
            }
        }
        _ => {}
    }
    let mut op = args;
    op.insert("kind".into(), json!("act"));
    op.insert("action".into(), json!(action));
    Ok(op)
}

/// How long a paused agent's `tile_act` waits to be resumed before it answers `paused`, so the
/// agent can try again later rather than hold its call open indefinitely.
pub(crate) const PAUSE_HOLD: Duration = Duration::from_secs(5 * 60);

/// The agents the person has paused, by session id. Tauri-managed; in memory only.
#[derive(Default)]
pub(crate) struct Paused {
    by_session: Mutex<HashSet<String>>,
    resumed: tokio::sync::Notify,
}

impl Paused {
    /// Nobody paused.
    pub(crate) fn new() -> Self {
        Self {
            by_session: Mutex::new(HashSet::new()),
            resumed: tokio::sync::Notify::new(),
        }
    }

    fn with<T>(&self, f: impl FnOnce(&mut HashSet<String>) -> T) -> T {
        f(&mut self.by_session.lock().unwrap_or_else(|p| p.into_inner()))
    }

    /// Pauses `session`; true when it was not paused already.
    pub(crate) fn pause(&self, session: &str) -> bool {
        self.with(|sessions| sessions.insert(session.to_string()))
    }

    /// Resumes `session`, releasing a `tile_act` it holds; true when it was paused.
    pub(crate) fn resume(&self, session: &str) -> bool {
        let was = self.with(|sessions| sessions.remove(session));
        if was {
            self.resumed.notify_waiters();
        }
        was
    }

    pub(crate) fn is_paused(&self, session: &str) -> bool {
        self.with(|sessions| sessions.contains(session))
    }

    /// Waits while `session` is paused, up to `hold`. True once it is not paused; false when it
    /// is still paused after `hold`.
    pub(crate) async fn wait_resumed(&self, session: &str, hold: Duration) -> bool {
        let deadline = tokio::time::Instant::now() + hold;
        loop {
            let notified = self.resumed.notified();
            tokio::pin!(notified);
            // Registered before the check, so a resume between the check and the wait is heard.
            notified.as_mut().enable();
            if !self.is_paused(session) {
                return true;
            }
            if tokio::time::timeout_at(deadline, notified).await.is_err() {
                return !self.is_paused(session);
            }
        }
    }
}

/// The action event for a pause or a resume (`phase` `paused` or `resumed`): which agent, so
/// presence shows its state.
pub(crate) fn pause_event(session: &str, agent: Option<&str>, phase: &str, at: u64) -> Value {
    json!({
        "kind": "view-action",
        "generic": true,
        "phase": phase,
        "by": {"agent": agent, "session": session},
        "at": at,
    })
}

/// Pauses (`paused`) or resumes `session` for the person or an agent: the registry, the action
/// event, and the main window, which stops an action in flight at its next yield point. Returns
/// whether that changed anything.
pub(crate) fn set_paused<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    paused: &Paused,
    session: &str,
    agent: Option<&str>,
    pause: bool,
) -> bool {
    let changed = if pause {
        paused.pause(session)
    } else {
        paused.resume(session)
    };
    if changed {
        let at = crate::records::notes::now_millis();
        let phase = if pause { "paused" } else { "resumed" };
        super::actions::emit_action_event(app, pause_event(session, agent, phase, at));
        let notice = if pause {
            "app:drive-pause"
        } else {
            "app:drive-resume"
        };
        if crate::windows::emit_to_owner(app, notice, json!({ "session": session })).is_err() {
            log::debug!(target: "apps", "{notice} not emitted: no main window");
        }
    }
    changed
}

/// The agent driving a frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Driver {
    /// The agent's session id.
    pub(crate) session: String,
    /// What the person sees it called.
    pub(crate) agent: String,
}

/// Who is driving which frame now. Tauri-managed; in memory only.
#[derive(Default)]
pub(crate) struct Driving {
    frames: Mutex<HashMap<String, (Driver, Option<u64>)>>,
}

impl Driving {
    /// An empty record: no frame is driven.
    pub(crate) fn new() -> Self {
        Self {
            frames: Mutex::new(HashMap::new()),
        }
    }

    fn with<T>(&self, f: impl FnOnce(&mut HashMap<String, (Driver, Option<u64>)>) -> T) -> T {
        f(&mut self.frames.lock().unwrap_or_else(|p| p.into_inner()))
    }

    /// `driver` starts an action on `frame_id`.
    pub(crate) fn begin(&self, frame_id: &str, driver: Driver) {
        self.with(|frames| frames.insert(frame_id.into(), (driver, None)));
    }

    /// The action on `frame_id` ended at `now`: its driver keeps the frame for [`SETTLE_MS`].
    pub(crate) fn settle(&self, frame_id: &str, now: u64) {
        self.with(|frames| {
            if let Some((_, until)) = frames.get_mut(frame_id) {
                *until = Some(now + SETTLE_MS);
            }
        });
    }

    /// The agent driving `frame_id` at `now`, if any.
    pub(crate) fn driver_of(&self, frame_id: &str, now: u64) -> Option<Driver> {
        self.with(|frames| {
            let (driver, until) = frames.get(frame_id)?;
            if until.is_some_and(|until| now > until) {
                frames.remove(frame_id);
                return None;
            }
            Some(driver.clone())
        })
    }

    pub(crate) fn drop_frame(&self, frame_id: &str) {
        self.with(|frames| frames.remove(frame_id));
    }
}

/// Adds who drove the page to a verb event, when an agent did.
pub(crate) fn attributed(mut event: Value, driver: Option<&Driver>) -> Value {
    if let Some(driver) = driver {
        event["by"] = json!({"agent": driver.agent, "session": driver.session});
    }
    event
}

/// Which agents may act on a confirm control.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ConfirmPolicy {
    /// Only the agent the person is chatting with; background agents (routines, seats,
    /// workers, remote tasks) never.
    ChatAgentOnly,
    /// Any agent that may drive the tile.
    Anyone,
}

/// The one switch for the confirm policy.
pub(crate) const CONFIRM_POLICY: ConfirmPolicy = ConfirmPolicy::ChatAgentOnly;

/// Who may drive the person's tiles and move their view (scroll a target into view, scroll a
/// tile): the agent they are talking to (its chat in front of them, else the last one that was)
/// and the agents they made present. Every other agent works in the background, through app verbs.
pub(crate) const DRIVE_POLICY: ConfirmPolicy = ConfirmPolicy::ChatAgentOnly;

/// Whether an agent may drive the person's tiles and move their view, under [`DRIVE_POLICY`].
/// `chat_agent` and `present` are the host's own answers ("is the person talking to this agent",
/// "did they make it present"), never the agent's.
pub(crate) fn may_drive(chat_agent: bool, present: bool) -> bool {
    match DRIVE_POLICY {
        ConfirmPolicy::Anyone => true,
        ConfirmPolicy::ChatAgentOnly => chat_agent || present,
    }
}

/// What an agent's open may do to the person's view, as the host decides it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ViewGrant {
    /// The opened tile takes the keyboard focus.
    pub focus: bool,
    /// The opened tab becomes its group's shown tab (or the opened workspace the shown one).
    pub activate: bool,
    /// The agent asked to focus or activate and may not drive: it was added behind instead.
    pub refused: bool,
}

/// The view an agent's open gets. One that may drive ([`may_drive`]) gets what it asked:
/// `focus`, and `activate`, else the open's own default (`shown_by_default`). Any other agent's
/// open moves nothing: the tile or workspace is added behind the person, and `refused` says when
/// it had asked for more.
pub(crate) fn grant_view(
    may_drive: bool,
    focus: bool,
    activate: Option<bool>,
    shown_by_default: bool,
) -> ViewGrant {
    ViewGrant {
        focus: focus && may_drive,
        activate: Option::unwrap_or(activate, shown_by_default) && may_drive,
        refused: !may_drive && (focus || activate == Some(true)),
    }
}

/// Adds the grant to an open's result: `activated`, and `reason: "not-talking-to"` when the
/// agent asked to be shown and was not.
pub(crate) fn tell_view(result: &mut Value, grant: ViewGrant) {
    let Some(result) = Value::as_object_mut(result) else {
        return;
    };
    Map::insert(result, "activated".into(), json!(grant.activate));
    if grant.refused {
        Map::insert(result, "reason".into(), json!("not-talking-to"));
    }
}

/// What `tile_act` answers an agent that may not drive the person's tiles: nothing was done, and
/// the app's verbs are the way to work.
pub(crate) fn not_present_reply(tile: &str, action: &str) -> Value {
    json!({
        "status": "refused",
        "reason": "not-present",
        "tile": tile,
        "action": action,
        "message": "you are not present: the person has not let you use their apps, and they \
                    are not talking to you, so nothing was done. Use the app's verbs (app_call) \
                    or files instead; ask the person to let you in (ask_user) only when nothing \
                    else works",
    })
}

/// What the host itself knows about whether the person is chatting with an agent session.
/// Every signal comes from the host's own state, never from the agent's arguments.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct ChatSignals {
    /// The session's own workspace (its chat room) is the one the person is viewing.
    pub(crate) workspace_shown: bool,
    /// The session's agent tile (its terminal and chat) is in what a window of the person's
    /// shows: a pane or a tile of the workspace or group on screen.
    pub(crate) tile_shown: bool,
    /// The person's newest message went to this session's handle.
    pub(crate) last_messaged: bool,
}

impl ChatSignals {
    /// The agent the person is chatting with: its terminal or chat is shown in the person's
    /// window, or it is the one they last wrote to. A routine, a seat or worker in the
    /// background, or a remote task has none of these.
    pub(crate) fn chat_agent(self) -> bool {
        self.workspace_shown || self.tile_shown || self.last_messaged
    }
}

/// What the confirm policy is asked about.
#[derive(Debug, Clone)]
pub(crate) struct ConfirmCtx<'a> {
    pub(crate) session: &'a str,
    pub(crate) agent: &'a str,
    /// Whether this agent is the one the person is chatting with: its own workspace is the
    /// one the person is viewing. The host decides it, never the agent's arguments.
    pub(crate) chat_agent: bool,
    /// The control, as the frame named it: `{ref, role, name, request?}`.
    pub(crate) control: &'a Value,
    pub(crate) tile: &'a str,
}

/// Whether the agent may act on the confirm control, under [`CONFIRM_POLICY`]. The refusal
/// reason is `needs-person`.
pub(crate) fn may_click_confirm(ctx: &ConfirmCtx<'_>) -> Result<(), &'static str> {
    may_click_confirm_under(CONFIRM_POLICY, ctx)
}

pub(crate) fn may_click_confirm_under(
    policy: ConfirmPolicy,
    ctx: &ConfirmCtx<'_>,
) -> Result<(), &'static str> {
    match policy {
        ConfirmPolicy::Anyone => Ok(()),
        ConfirmPolicy::ChatAgentOnly if ctx.chat_agent => Ok(()),
        ConfirmPolicy::ChatAgentOnly => Err("needs-person"),
    }
}

/// The audit row for an agent's attempt on a confirm control: who, which control, the request
/// it answers when the page named one, why, and the outcome with its reason.
pub(crate) fn confirm_audit_line(
    ctx: &ConfirmCtx<'_>,
    why: Option<&str>,
    outcome: Result<(), &str>,
    ts: &str,
) -> Value {
    json!({
        "ts": ts,
        "verb": "tile_act.confirm",
        "tile": ctx.tile,
        "session": ctx.session,
        "agent": ctx.agent,
        "chatAgent": ctx.chat_agent,
        "target": {
            "ref": ctx.control["ref"],
            "role": ctx.control["role"],
            "name": ctx.control["name"],
        },
        "request": ctx.control.get("request").cloned().unwrap_or(Value::Null),
        "why": why,
        "decision": if outcome.is_ok() { "allow" } else { "deny" },
        "reason": match outcome {
            Ok(()) => "chat-agent".to_string(),
            Err(reason) => reason.to_string(),
        },
    })
}

/// Writes the row to the dashboard action audit, where the verb gate writes its decisions.
pub(crate) fn audit_confirm(ctx: &ConfirmCtx<'_>, why: Option<&str>, outcome: Result<(), &str>) {
    let line = confirm_audit_line(ctx, why, outcome, &chrono::Utc::now().to_rfc3339());
    log::info!(target: "dashboard-action", "{}", line);
}

/// The file a `tile_open` ref names, for presence: a `file:` path, or a `doc:` or `docpath:`
/// ref as given. Other tiles (an agent, the Inbox, a Browser tab) are not a file's.
pub(crate) fn opened_file(tile_ref: &str) -> Option<String> {
    if let Some(path) = tile_ref.strip_prefix("file:") {
        return Some(path.to_string());
    }
    ["doc:", "docpath:"]
        .iter()
        .any(|p| tile_ref.starts_with(p))
        .then(|| tile_ref.to_string())
}

/// The action event for an agent opening a file's tile: where its cursor goes, in that tile, as
/// a step of the same kind its actions there are. Only an agent drawn for the person (present,
/// its face shown) gets one; anyone else's open moves no cursor.
pub(crate) fn open_event(
    drawn: bool,
    tile: &str,
    file: &str,
    driver: &Driver,
    at: u64,
) -> Option<Value> {
    if !drawn {
        return None;
    }
    let mut op = Map::new();
    op.insert("action".into(), json!("open"));
    Some(generic_event(
        tile,
        file,
        None,
        &op,
        None,
        driver,
        None,
        "finished",
        Some(&Ok(String::new())),
        at,
    ))
}

/// One action event for a generic action, for follow mode: the tile, the target by ref and
/// name, what was done and why, the agent, and once it ended its outcome. A typed text is never
/// in the event, only its length.
#[allow(clippy::too_many_arguments)]
pub(crate) fn generic_event(
    tile: &str,
    file: &str,
    app: Option<&str>,
    op: &Map<String, Value>,
    target: Option<&Value>,
    driver: &Driver,
    why: Option<&str>,
    phase: &str,
    outcome: Option<&Result<String, String>>,
    at: u64,
) -> Value {
    let mut target_json =
        json!({ "file": file, "ref": op.get("ref").cloned().unwrap_or(Value::Null) });
    if let Some(target) = target {
        for key in ["role", "name"] {
            if let Some(value) = target.get(key) {
                target_json[key] = value.clone();
            }
        }
    }
    let mut event = json!({
        "kind": "view-action",
        "generic": true,
        "phase": phase,
        "tile": tile,
        "app": app,
        "target": target_json,
        "what": op["action"],
        "why": why,
        "by": {"agent": driver.agent, "session": driver.session},
        "at": at,
    });
    if let Some(text) = op.get("text").and_then(Value::as_str) {
        event["chars"] = json!(Iterator::count(text.chars()));
    }
    if let Some(outcome) = outcome {
        event["ok"] = json!(outcome.is_ok());
        match outcome {
            Ok(status) => event["status"] = json!(status),
            Err(reason) => event["reason"] = json!(reason),
        }
    }
    event
}

/// What `tile_act` answers for a generic action, from the frame's answer (or the engine's
/// refusal): `{status:"ok", data:{ok, tile, action, target, typed?, elements}}` once done;
/// `{status:"yielded", reason:"person-editing", …}` when the person took over the field, or
/// `reason:"person-active"` when a scroll waited for the person's hand in the tile;
/// `{status:"stale", message:"stale: re-read"}` for a ref that names nothing now;
/// `{status:"refused", reason, message, target}` when the confirm policy refused, with
/// `needs-focus` when the control takes text only with the person's focus, or with
/// `not-talking-to` when an agent the person is not talking to asked to scroll;
/// `{status:"validation", data:{message}}` otherwise.
pub(crate) fn generic_reply(tile: &str, action: &str, answer: Result<Value, String>) -> Value {
    let validation =
        |message: String| json!({"status": "validation", "data": {"message": message}});
    let answer = match answer {
        Ok(answer) => answer,
        Err(message) => return validation(message),
    };
    let field = |key: &str| answer.get(key).cloned().unwrap_or(Value::Null);
    let mut done = json!({"tile": tile, "action": action, "target": field("target")});
    for key in ["typed", "elements"] {
        if let Some(value) = answer.get(key) {
            done[key] = value.clone();
        }
    }
    match Value::as_str(&answer["status"]) {
        Some("ok") => {
            done["ok"] = json!(true);
            json!({"status": "ok", "data": done})
        }
        Some("yielded") if answer["reason"] == "person-active" => {
            done["status"] = json!("yielded");
            done["reason"] = json!("person-active");
            done["message"] = json!(
                "the person is scrolling, typing or clicking in this tile, so it was not \
                 scrolled; their view stays theirs. Try again once they stop, or work without \
                 scrolling"
            );
            done
        }
        Some("yielded") => {
            done["status"] = json!("yielded");
            done["reason"] = json!("person-editing");
            done["message"] = json!(
                "the person is editing this field; what was typed stays, and nothing of theirs \
                 was overwritten. Read the tile again before you continue"
            );
            done
        }
        Some("paused") => {
            done["status"] = json!("paused");
            done["message"] = json!(
                "the person paused you; what was typed stays. Wait until they resume you, then \
                 read the tile again before you continue"
            );
            done
        }
        Some("stale") => json!({"status": "stale", "message": "stale: re-read"}),
        Some("refused") if answer["reason"] == "not-talking-to" => json!({
            "status": "refused",
            "reason": "not-talking-to",
            "message": "only the agent the person is talking to may scroll their view; you work \
                        in the background. Read the whole tile instead (tile_read lists every \
                        element, in view or not), or act on the element by its ref",
            "target": field("target"),
        }),
        Some("refused") if answer["reason"] == "needs-focus" => json!({
            "status": "refused",
            "reason": "needs-focus",
            "message": "this control takes text only with the keyboard focus, which is the \
                        person's and elsewhere; it is never taken from them. Ask the person to \
                        click into the tile, or use a plain text field",
            "target": field("target"),
        }),
        Some("refused") | Some("confirm") => json!({
            "status": "refused",
            "reason": answer.get("reason").cloned().unwrap_or(json!("needs-person")),
            "message": "this is an approve or send control; only the agent the person is chatting \
                        with may use it. Ask the person to use it",
            "target": field("target"),
        }),
        Some("invalid") => validation(
            Value::as_str(&answer["message"])
                .unwrap_or("the tile could not take that action")
                .to_string(),
        ),
        _ => validation("the tile answered something unexpected; read it again".into()),
    }
}
