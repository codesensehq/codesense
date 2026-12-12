// SPDX-License-Identifier: MIT
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::{routing::post, Json, Router};
use serde::{Deserialize, Serialize};
use tauri::Emitter;
use utoipa::ToSchema;

use codesense_pty_core::agent_cli::permission::PermissionAsk;

use crate::http::AppState;

/// Claude Code hook payload. All hook events share these common fields.
/// Extra fields in the JSON body are silently ignored.
#[derive(Deserialize, ToSchema)]
pub struct HookPayload {
    /// The hook event name (e.g., "Stop", "StopFailure", "PermissionRequest", "UserPromptSubmit").
    pub hook_event_name: Option<String>,
    /// Stop reason — may be present in some events but not used for routing.
    #[allow(dead_code)]
    pub stop_reason: Option<String>,
    /// Present on a subagent's own hook: it is not the tab's agent, so it moves no dot.
    #[schema(value_type = Option<String>)]
    pub agent_id: Option<serde_json::Value>,
    /// The CLI's own session id, which a hook payload carries.
    #[serde(default)]
    pub session_id: Option<String>,
    /// The tool a `PermissionRequest` (or a tool hook) names.
    #[serde(default)]
    pub tool_name: Option<String>,
    /// That tool's input, as the runtime sends it. Only a `PermissionRequest`'s is read: its
    /// bounded preview rides on the emitted event, held in memory and never logged.
    #[serde(default)]
    #[schema(value_type = Option<Object>)]
    pub tool_input: Option<serde_json::Value>,
    /// The choices a `PermissionRequest`'s prompt adds beside allow-once and reject.
    #[serde(default)]
    #[schema(value_type = Option<Vec<Object>>)]
    pub permission_suggestions: Option<serde_json::Value>,
    /// Why a `SessionEnd` ended the session: `clear` keeps the same CLI running.
    #[serde(default)]
    pub reason: Option<String>,
    /// The folder the CLI runs in, which a `PermissionRequest`'s file prompt names its file
    /// from.
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Serialize, ToSchema)]
pub struct StatusResponse {
    /// One of: "updated" (a status change was emitted), "ignored" (the event was
    /// not actionable), "suppressed" (the hook was not emitted: this turn the
    /// agent declared a failed or needs-attention finish or a
    /// `signal_progress(blocked)`, or a validator failed its success, each of
    /// which suppresses every hook; or it declared a success awaiting
    /// validation, which suppresses every hook but `PermissionRequest` and
    /// `StopFailure`; a new turn or `SessionEnd` is never suppressed), or
    /// "unknown-session" (SLW-FX-17: the tab session id
    /// is not a live PTY session — or is a warm-pool placeholder — so nothing
    /// was emitted), or "token-required" (the tab's launch minted a hook token and the post
    /// did not carry it, so nothing was emitted and no ask changed).
    pub action: &'static str,
}

/// SLW-FX-17: the outcome of classifying an inbound terminal-status post. Pure and
/// exhaustively unit-testable (the handler is not — it needs a live `AppHandle`),
/// so the liveness + placeholder + event-mapping logic all live here behind one
/// seam. `is_live` is threaded in by the handler from the terminal boundary's
/// `has_session`.
#[derive(Debug, PartialEq, Eq)]
enum TerminalStatusAction {
    /// Empty/absent session id — HTTP 400.
    BadRequest,
    /// Not a live PTY session, or a warm-pool placeholder id — logged + dropped,
    /// never emitted into a dead slot (mirrors `require_live_session`,
    /// `mcp/handler.rs`).
    UnknownSession,
    /// A recognized, live session but a non-actionable event — `{action:"ignored"}`.
    Ignored,
    /// A recognized, live session with an actionable status — emit + `"updated"`.
    Update(ResolvedHook),
}

/// A mapped hook event: the canonical event name (the frontend's Tier-1 agent
/// input) and the dot wire status it projects to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ResolvedHook {
    event: &'static str,
    status: &'static str,
}

/// SLW-FX-17: classify a post without touching any `AppHandle` — `is_live` is the
/// caller's `has_session` result. A warm-pool placeholder is rejected
/// *regardless* of `is_live`, because a warming member is itself a live PTY
/// session (defense-in-depth for the failure-B correlation race).
fn classify_terminal_status(
    session_id: &str,
    is_live: bool,
    payload: &HookPayload,
) -> TerminalStatusAction {
    if session_id.is_empty() {
        return TerminalStatusAction::BadRequest;
    }
    if crate::terminal::warm_pool::is_warm_pool_id(session_id) || !is_live {
        return TerminalStatusAction::UnknownSession;
    }
    match resolve_hook(payload) {
        Some(hook) => TerminalStatusAction::Update(hook),
        None => TerminalStatusAction::Ignored,
    }
}

#[derive(Clone, Serialize, ToSchema)]
struct TerminalStatusEvent {
    tab_session_id: String,
    /// One of: "running", "done", "error", "needs-permission", "idle".
    status: String,
    /// The status hook event that produced `status` (one of
    /// `agent_state::status_hooks`). The frontend feeds it to the agent-state
    /// resolver, which keeps what the dot flattens: `thinking` vs `working`.
    hook_event: String,
    /// The tool a `PermissionRequest` asks to run; absent on every other hook.
    #[serde(skip_serializing_if = "Option::is_none")]
    tool_name: Option<String>,
    /// A `PermissionRequest`'s ask: the tool, a bounded preview and the runtime's choices.
    /// Only on the host window's event, never on a live-hub topic.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(value_type = Option<Object>)]
    ask: Option<PermissionAsk>,
    /// The CLI's own session id, when the hook carries one: the app binds a tab's asks to it.
    #[serde(skip_serializing_if = "Option::is_none")]
    cli_session: Option<String>,
    /// On the hook that clears an ask an agent answered through `permission_answer`: who
    /// answered, with which choice and when. Only on the host window's event.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(value_type = Option<Object>)]
    answered_by: Option<crate::agent_state::AskAnswer>,
}

const HEADER_TAB_SESSION_ID: &str = "x-codesense-tab-session-id";
const HEADER_HOOK_TOKEN: &str = "x-codesense-hook-token";

/// The action of a post refused for want of its tab's hook token.
const TOKEN_REQUIRED: &str = "token-required";

/// Whether a hook post for `tab` is taken: in a tab whose launch minted a hook token, only one
/// carrying it. Checked before anything else a post does, so a process that knows only the
/// tab's id can't hold, clear or replace its ask.
fn hook_token_admits(headers: &HeaderMap, tab: &str) -> bool {
    let presented = match headers.get(HEADER_HOOK_TOKEN).map(|v| v.to_str()) {
        Some(Ok(token)) => Some(token),
        _ => None,
    };
    crate::agents::hook_token::admits(tab.trim(), presented)
}

/// Maps a hook event to its canonical name and terminal status string, through
/// the canonical agent state (`crate::agent_state`, parity-tested against the TS
/// model): the hook resolves to an `AgentState`, which projects onto the dot
/// wire literal. Returns `None` for unrecognized events (ignored). The status is
/// `"idle"` for events that clear the indicator (e.g., `SessionEnd`).
fn resolve_hook(payload: &HookPayload) -> Option<ResolvedHook> {
    if payload.agent_id.is_some() {
        return None;
    }
    // Stop fires only when Claude's turn is fully complete (not during tool use,
    // and not when the user interrupts the turn). The payload has
    // `last_assistant_message` but no `stop_reason`.
    let name = payload.hook_event_name.as_deref()?;
    let hook = crate::agent_state::status_hooks().find(|hook| hook.event == name)?;
    let state = crate::agent_state::hook_state(hook.event)?;
    Some(ResolvedHook {
        event: hook.event,
        status: state.terminal_dot_wire(),
    })
}

/// Update terminal tab AI status.
///
/// Receives Claude Code hook events and maps them to terminal tab status indicators.
/// The tab is identified by the `X-Codesense-Tab-Session-Id` header (injected into the
/// PTY environment as `CODESENSE_TAB_SESSION_ID`).
///
/// **Supported hook events:**
/// - `Stop` → status: `done` (amber dot — Claude finished, waiting for input)
/// - `StopFailure` → status: `error` (red dot)
/// - `PermissionRequest` → status: `needs-permission` (orange dot)
/// - `UserPromptSubmit` / `PreToolUse` / `PostToolUse` / `PostToolUseFailure` → status: `running` (blue pulsing dot)
/// - `SessionEnd` → status: `idle` (clears indicator — Claude exited)
///
/// Other events, and any subagent's own hook (it carries `agent_id`), return
/// `{ "action": "ignored" }`.
#[utoipa::path(
    post,
    path = "/api/v1/terminal/status",
    tag = "terminal",
    params(
        ("X-Codesense-Tab-Session-Id" = String, Header, description = "Terminal tab session ID (from CODESENSE_TAB_SESSION_ID env var)"),
        ("X-Codesense-Hook-Token" = Option<String>, Header, description = "The tab's hook token, from its launch settings; required in a tab whose launch minted one")
    ),
    request_body(content = HookPayload, description = "Claude Code hook event JSON payload"),
    responses(
        (status = 200, description = "Status updated or ignored", body = StatusResponse),
        (status = 400, description = "Missing X-Codesense-Tab-Session-Id header"),
        (status = 422, description = "Unparseable JSON body")
    )
)]
async fn terminal_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    // Use Json<T> extractor — axum enforces a 2MB default body limit.
    payload_result: Result<Json<HookPayload>, axum::extract::rejection::JsonRejection>,
) -> Result<Json<StatusResponse>, StatusCode> {
    let tab_session_id = tab_of(&headers);
    // SLW-FX-17: liveness guard. A status posted under an id that is not a live
    // session (a stale/mislocated warm-pool post, an exited tab) must NOT be emitted
    // into a dead slot the way it silently was before. The exact probe
    // `require_live_session` uses (mcp/handler.rs): only a session KNOWN gone is
    // refused — one whose terminal host cannot be asked may still be running, and
    // its status belongs on its tab.
    let is_live = async {
        crate::commands::dashboard_launch::session_liveness(&state.app_handle, tab_session_id)
            .await
            .may_be_true()
    };
    let action = status_for(
        &state.app_handle,
        crate::mcp::agent_dot::ledger(),
        &headers,
        payload_result,
        is_live,
        |native| record_hand_started(&state.app_handle, tab_session_id, native),
    )
    .await?;
    Ok(Json(StatusResponse { action }))
}

/// The posting tab's id; absent or non-UTF-8 reads as empty, which the classifier maps to 400.
fn tab_of(headers: &HeaderMap) -> &str {
    headers
        .get(HEADER_TAB_SESSION_ID)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
}

/// The route's work on a post, in order: the tab's hook token before anything else, then the
/// JSON, the liveness probe `is_live` (awaited only for a named tab), the classification and,
/// for an actionable post, its emit through `ledger` after `hand_started` runs with the CLI's
/// own session id. Returns the response action.
async fn status_for<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    ledger: &crate::mcp::agent_dot::DotLedger,
    headers: &HeaderMap,
    payload_result: Result<Json<HookPayload>, axum::extract::rejection::JsonRejection>,
    is_live: impl std::future::Future<Output = bool>,
    hand_started: impl FnOnce(Option<&str>),
) -> Result<&'static str, StatusCode> {
    let tab_session_id = tab_of(headers);
    if !hook_token_admits(headers, tab_session_id) {
        return Ok(TOKEN_REQUIRED);
    }

    let Json(payload) = payload_result.map_err(|_| StatusCode::UNPROCESSABLE_ENTITY)?;
    let is_live = !tab_session_id.is_empty() && is_live.await;

    let action = classify_terminal_status(tab_session_id, is_live, &payload);
    // The ask is built only for a hook the ledger admits, its file read off the async worker.
    let ask = match action {
        TerminalStatusAction::Update(hook) if ledger.admits_hook(tab_session_id, hook.event) => {
            counted_ask(&payload, hook, now_ms()).await
        }
        _ => None,
    };
    let action = post_status(app, ledger, tab_session_id, action, &payload, ask, || {
        hand_started(payload.session_id.as_deref())
    })?;
    Ok(action)
}

/// The route past its liveness probe and its classification: emit an actionable post through
/// the dot ledger with `ask`, the ask a `PermissionRequest` carries. `on_update` runs first for
/// an actionable post. Returns the response action.
fn post_status<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    ledger: &crate::mcp::agent_dot::DotLedger,
    tab_session_id: &str,
    action: TerminalStatusAction,
    payload: &HookPayload,
    ask: Option<PermissionAsk>,
    on_update: impl FnOnce(),
) -> Result<&'static str, StatusCode> {
    match action {
        TerminalStatusAction::BadRequest => Err(StatusCode::BAD_REQUEST),
        TerminalStatusAction::UnknownSession => {
            log::warn!(
                target: "http",
                "terminal-status: dropping post for unknown/placeholder session id {:?} (not a live PTY session)",
                tab_session_id
            );
            Ok("unknown-session")
        }
        TerminalStatusAction::Ignored => Ok("ignored"),
        TerminalStatusAction::Update(hook) => {
            on_update();
            Ok(emit_hook_status(app, ledger, tab_session_id, hook, payload, ask))
        }
    }
}

/// The ask a mapped `PermissionRequest` carries, made by Claude Code's adapter; `None` for
/// every other hook. `matches_in` counts a `replace_all` edit's matches.
fn hook_ask(
    payload: &HookPayload,
    hook: ResolvedHook,
    at_ms: u64,
    matches_in: impl FnOnce(&str, &str) -> Option<usize>,
) -> Option<PermissionAsk> {
    use codesense_pty_core::agent_cli::claude::{permission_ask, PermissionHook};
    if hook.event != "PermissionRequest" {
        return None;
    }
    let hook = PermissionHook {
        tool_name: payload.tool_name.as_deref(),
        tool_input: payload.tool_input.as_ref(),
        permission_suggestions: payload.permission_suggestions.as_ref(),
        cwd: payload.cwd.as_deref(),
    };
    Some(permission_ask(hook, at_ms, matches_in))
}

/// [`hook_ask`], with a `replace_all` edit's matches counted on a blocking thread.
async fn counted_ask(payload: &HookPayload, hook: ResolvedHook, at_ms: u64) -> Option<PermissionAsk> {
    let mut wanted = None;
    let mut ask = hook_ask(payload, hook, at_ms, |path, needle| {
        wanted = Some((path.to_owned(), needle.to_owned()));
        None
    })?;
    if let Some((path, needle)) = wanted {
        let count = tokio::task::spawn_blocking(move || matches_in_file(&path, &needle));
        ask.preview.matches = Result::ok(count.await).flatten();
    }
    Some(ask)
}

/// The largest file a `replace_all` edit's matches are counted in.
const MATCH_COUNT_MAX_BYTES: u64 = 4 * 1024 * 1024;

/// How many times `needle` occurs in the regular file at `path`, as a `replace_all` edit would
/// replace it; `None` for a file that is missing, a symlink, not regular, past the bound or not
/// text. The file is opened once without blocking (a FIFO swapped in opens at once and is
/// refused, never read), then checked and read through that one handle, at most the bound.
fn matches_in_file(path: &str, needle: &str) -> Option<usize> {
    use codesense_platform::fs::open_nofollow_nonblocking;
    if str::is_empty(needle) {
        return None;
    }
    let mut options = std::fs::OpenOptions::new();
    let file = Result::ok(open_nofollow_nonblocking(options.read(true), std::path::Path::new(path)))?;
    let meta = Result::ok(file.metadata())?;
    if !meta.is_file() || meta.len() > MATCH_COUNT_MAX_BYTES {
        return None;
    }
    let mut text = std::string::String::new();
    let mut bounded = std::io::Read::take(file, MATCH_COUNT_MAX_BYTES + 1);
    Result::ok(std::io::Read::read_to_string(&mut bounded, &mut text))?;
    if Result::ok(u64::try_from(text.len()))? > MATCH_COUNT_MAX_BYTES {
        return None;
    }
    Some(str::matches(&text, needle).count())
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// What the reply reminder reads at a Claude `Stop`.
#[derive(Serialize, ToSchema)]
pub struct ReplyCheckResponse {
    /// The id of the oldest message from the person this session took, hasn't answered and
    /// hasn't been reminded of, now marked reminded; `null` when there is none. Only an id,
    /// never the message's text.
    pub block: Option<String>,
}

/// Whether a Claude agent owes the person an answer, at its turn's end.
///
/// The `codesense-bridge hook reply-check` `Stop` hook asks this. The tab is identified as for
/// `/api/v1/terminal/status`, by the `X-Codesense-Tab-Session-Id` header, and only a live
/// session is answered. The body is ignored: the hook sends nothing of the turn. Each message
/// is named once, so a turn the reminder kept going ends at its next `Stop`.
#[utoipa::path(
    post,
    path = "/api/v1/terminal/reply-check",
    tag = "terminal",
    params(
        ("X-Codesense-Tab-Session-Id" = String, Header, description = "Terminal tab session ID (from CODESENSE_TAB_SESSION_ID env var)"),
        ("X-Codesense-Hook-Token" = Option<String>, Header, description = "The tab's hook token, from its launch settings; required in a tab whose launch minted one")
    ),
    responses(
        (status = 200, description = "The message to remind the agent of, or none", body = ReplyCheckResponse),
        (status = 400, description = "Missing X-Codesense-Tab-Session-Id header")
    )
)]
async fn reply_check(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<ReplyCheckResponse>, StatusCode> {
    let tab_session_id = headers
        .get(HEADER_TAB_SESSION_ID)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let app = state.app_handle.clone();
    reply_check_answer(
        crate::commands::reply_owed::replies_owed(),
        tab_session_id,
        &headers,
        move |tab| async move {
            crate::commands::dashboard_launch::session_liveness(&app, &tab)
                .await
                .may_be_true()
        },
    )
    .await
    .map(Json)
}

/// The route's answer for the tab `tab_session_id` names, from `owed`. `live` probes the tab
/// only when it owes something; a session known gone is never answered, nor a check without
/// the tab's hook token in `headers`.
async fn reply_check_answer<F, Fut>(
    owed: &crate::commands::reply_owed::RepliesOwed,
    tab_session_id: &str,
    headers: &HeaderMap,
    live: F,
) -> Result<ReplyCheckResponse, StatusCode>
where
    F: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let tab = tab_session_id.trim();
    if tab.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !hook_token_admits(headers, tab) {
        return Ok(ReplyCheckResponse { block: None });
    }
    let block = if owed.owes(tab) && live(tab.to_string()).await {
        owed.remind(tab).map(|id| id.to_string())
    } else {
        None
    };
    Ok(ReplyCheckResponse { block })
}

/// A CLI started by hand in a CodeSense tab has no launch to record. Its first hook writes a
/// minimal record: the tab, the CLI's own id from the payload, and org and team only when the
/// tab's session has an owner. Every other fact says why it is unknown.
fn record_hand_started(app: &tauri::AppHandle, tab_session_id: &str, native: Option<&str>) {
    use tauri::Manager;
    let Some(state) = app.try_state::<crate::commands::dashboard_launch::DashboardLaunchState>() else {
        return;
    };
    // A launch writes its own record at bind; a terminal the app registered is an ordinary
    // shell and gets the hand-started one.
    if state.is_agent_launch(tab_session_id) {
        return;
    }
    let (org, team) = state.terminal_owner(tab_session_id);
    let record = crate::session_usage::record::hand_started(
        tab_session_id,
        native,
        org.as_deref(),
        team.as_deref(),
    );
    tokio::spawn(crate::session_usage::record::record_hand_started_async(record));
}

/// Emit a live session's mapped hook, unless the dot ledger suppresses it.
/// The ledger gates the whole emit, so a suppressed hook reaches neither the
/// dot nor the frontend's agent-state record. Returns the response action:
/// `"updated"`, or `"suppressed"` (the hook was not emitted).
fn emit_hook_status<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    ledger: &crate::mcp::agent_dot::DotLedger,
    tab_session_id: &str,
    hook: ResolvedHook,
    payload: &HookPayload,
    ask: Option<PermissionAsk>,
) -> &'static str {
    let mut event = terminal_status_event(tab_session_id, hook, hook_tool_name(payload, hook));
    event.ask = ask;
    event.cli_session = payload
        .session_id
        .as_deref()
        .filter(|id| !str::is_empty(id))
        .map(str::to_owned);
    // The tab's own agent (a subagent's hook names its parent's) names the conversation a
    // relaunch after a restart resumes. Only the project-hook CLI posts these hooks.
    if let (Some(conversation), None) = (Option::as_deref(&event.cli_session), &payload.agent_id) {
        use crate::commands::dashboard_launch::{DashboardLaunchState, ResumeFacts};
        if let Some(launch) = tauri::Manager::try_state::<DashboardLaunchState>(app) {
            DashboardLaunchState::note_resume(
                &launch,
                tab_session_id,
                ResumeFacts {
                    cli: codesense_pty_core::agent_cli::project_hook_cli(),
                    cli_session_id: String::from(conversation),
                    cwd: Option::map(Option::as_deref(&payload.cwd), std::path::PathBuf::from),
                },
            );
        }
    }
    let admitted =
        crate::mcp::agent_dot::admit_hook(app, ledger, tab_session_id, hook.event, || {
            // An admitted hook moves the held ask `permission_answer` reads as it moves the
            // card's, and the one that clears an ask an agent answered carries the answer.
            use crate::commands::dashboard_launch::DashboardLaunchState;
            if let Some(launch) = tauri::Manager::try_state::<DashboardLaunchState>(app) {
                event.answered_by = launch.turns().ask_hook(
                    tab_session_id,
                    hook.event,
                    event.cli_session.as_deref(),
                    event.ask.clone(),
                );
            }
            if let Err(e) = app.emit("terminal-status-update", &event) {
                log::warn!(target: "http", "Failed to emit terminal-status-update: {}", e);
            }
        });
    if admitted {
        "updated"
    } else {
        "suppressed"
    }
}

/// The status event an agent's answer that no hook follows (a reject) resolves its card with:
/// the answer alone, with no status or hook.
#[derive(Serialize)]
struct AgentAnswerEvent<'a> {
    tab_session_id: &'a str,
    answered_by: &'a crate::agent_state::AskAnswer,
}

/// Resolve the card of `tab_session_id`'s ask with an agent's `answer`, which no hook reports.
pub(crate) fn emit_agent_answer<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    tab_session_id: &str,
    answer: &crate::agent_state::AskAnswer,
) {
    let event = AgentAnswerEvent {
        tab_session_id,
        answered_by: answer,
    };
    if let Err(e) = app.emit("terminal-status-update", &event) {
        log::warn!(target: "http", "Failed to emit terminal-status-update: {}", e);
    }
}

/// The tool name a hook's event carries: a `PermissionRequest`'s, and no other's.
fn hook_tool_name(payload: &HookPayload, hook: ResolvedHook) -> Option<&str> {
    (hook.event == "PermissionRequest")
        .then_some(payload.tool_name.as_deref())
        .flatten()
}

fn terminal_status_event(
    tab_session_id: &str,
    hook: ResolvedHook,
    tool_name: Option<&str>,
) -> TerminalStatusEvent {
    TerminalStatusEvent {
        tab_session_id: tab_session_id.to_string(),
        status: hook.status.to_string(),
        hook_event: hook.event.to_string(),
        tool_name: tool_name.map(str::to_string),
        ask: None,
        cli_session: None,
        answered_by: None,
    }
}

/// Refuses a hook route to a request that came through a frame or carries an `Origin` header.
/// Claude Code's command hooks post with neither; a dashboard or HTML message frame passes the
/// frame boundary with its own credential, and its hooks would forge a permission card over a
/// real prompt.
pub(crate) async fn refuse_frame_callers(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let framed = request.extensions().get::<crate::dashboard_stream::frame::FrameRecord>();
    if framed.is_some() || request.headers().contains_key(axum::http::header::ORIGIN) {
        return StatusCode::FORBIDDEN.into_response();
    }
    next.run(request).await
}

pub fn router() -> Router<AppState> {
    let hook_only = || axum::middleware::from_fn(refuse_frame_callers);
    Router::new()
        .route("/api/v1/terminal/status", post(terminal_status).layer(hook_only()))
        .route(
            codesense_host_proto::hook::REPLY_CHECK_PATH,
            post(reply_check).layer(hook_only()),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::commands::reply_owed::RepliesOwed;
    use crate::weft::inbox::HUMAN;

    async fn answer(
        owed: &RepliesOwed,
        tab: &str,
        live: bool,
    ) -> Result<Option<String>, StatusCode> {
        answer_with(owed, tab, &HeaderMap::new(), live).await
    }

    async fn answer_with(
        owed: &RepliesOwed,
        tab: &str,
        headers: &HeaderMap,
        live: bool,
    ) -> Result<Option<String>, StatusCode> {
        reply_check_answer(owed, tab, headers, |_| async move { live })
            .await
            .map(|answer| answer.block)
    }

    #[tokio::test]
    async fn reply_check_needs_the_tab_header() {
        let owed = RepliesOwed::default();
        assert_eq!(answer(&owed, "", true).await, Err(StatusCode::BAD_REQUEST));
        assert_eq!(
            answer(&owed, "  ", true).await,
            Err(StatusCode::BAD_REQUEST)
        );
    }

    #[tokio::test]
    async fn reply_check_names_a_live_tabs_message_once() {
        let owed = RepliesOwed::default();
        owed.took("tab-1", "lead", [(7, HUMAN)]);
        assert_eq!(
            answer(&owed, "tab-1", true).await,
            Ok(Some("7".to_string()))
        );
        assert_eq!(answer(&owed, "tab-1", true).await, Ok(None), "never twice");
        assert_eq!(
            answer(&owed, "tab-2", true).await,
            Ok(None),
            "another tab owes nothing"
        );
        let body = serde_json::to_value(ReplyCheckResponse { block: None }).unwrap();
        assert_eq!(
            body,
            serde_json::json!({ "block": null }),
            "the wire field the hook reads"
        );
    }

    #[tokio::test]
    async fn reply_check_never_answers_a_tab_that_is_gone() {
        let owed = RepliesOwed::default();
        owed.took("tab-1", "lead", [(7, HUMAN)]);
        assert_eq!(answer(&owed, "tab-1", false).await, Ok(None));
        assert!(owed.owes("tab-1"), "a gone tab's probe names nothing");
    }

    fn update(event: &'static str, status: &'static str) -> TerminalStatusAction {
        TerminalStatusAction::Update(ResolvedHook { event, status })
    }

    fn resolve_status(payload: &HookPayload) -> Option<&'static str> {
        resolve_hook(payload).map(|hook| hook.status)
    }

    fn payload(event: &str, stop_reason: Option<&str>) -> HookPayload {
        HookPayload {
            hook_event_name: Some(event.to_string()),
            stop_reason: stop_reason.map(|s| s.to_string()),
            agent_id: None,
            session_id: None,
            tool_name: None,
            tool_input: None,
            permission_suggestions: None,
            reason: None,
            cwd: None,
        }
    }

    #[test]
    fn test_stop_resolves_to_done() {
        assert_eq!(resolve_status(&payload("Stop", None)), Some("done"));
    }

    #[test]
    fn test_stop_with_any_stop_reason_still_resolves_to_done() {
        // Stop hook only fires when Claude's turn is complete — stop_reason is irrelevant
        assert_eq!(
            resolve_status(&payload("Stop", Some("end_turn"))),
            Some("done")
        );
        assert_eq!(
            resolve_status(&payload("Stop", Some("tool_use"))),
            Some("done")
        );
    }

    #[test]
    fn test_stop_failure_resolves_to_error() {
        assert_eq!(resolve_status(&payload("StopFailure", None)), Some("error"));
    }

    #[test]
    fn test_permission_request_resolves_to_needs_permission() {
        assert_eq!(
            resolve_status(&payload("PermissionRequest", None)),
            Some("needs-permission")
        );
    }

    #[test]
    fn test_user_prompt_submit_resolves_to_running() {
        assert_eq!(
            resolve_status(&payload("UserPromptSubmit", None)),
            Some("running")
        );
    }

    #[test]
    fn test_post_tool_use_resolves_to_running() {
        assert_eq!(
            resolve_status(&payload("PostToolUse", None)),
            Some("running")
        );
    }

    #[test]
    fn test_post_tool_use_failure_resolves_to_running() {
        assert_eq!(
            resolve_status(&payload("PostToolUseFailure", None)),
            Some("running")
        );
    }

    #[test]
    fn test_pre_tool_use_resolves_to_running() {
        assert_eq!(
            resolve_status(&payload("PreToolUse", None)),
            Some("running")
        );
    }

    #[test]
    fn test_session_end_resolves_to_idle() {
        assert_eq!(resolve_status(&payload("SessionEnd", None)), Some("idle"));
    }

    #[test]
    fn test_unknown_event_is_ignored() {
        assert_eq!(resolve_status(&payload("SomeOtherEvent", None)), None);
    }

    #[test]
    fn test_missing_event_name_is_ignored() {
        let p = HookPayload {
            hook_event_name: None,
            stop_reason: None,
            agent_id: None,
            session_id: None,
            tool_name: None,
            tool_input: None,
            permission_suggestions: None,
            reason: None,
            cwd: None,
        };
        assert_eq!(resolve_status(&p), None);
    }

    #[test]
    fn test_parse_full_hook_payload_ignores_extra_fields() {
        let json = r#"{
            "session_id": "abc123",
            "transcript_path": "/tmp/transcript.jsonl",
            "cwd": "/home/user/project",
            "permission_mode": "default",
            "hook_event_name": "Stop",
            "stop_reason": "end_turn"
        }"#;
        let p: HookPayload = serde_json::from_str(json).unwrap();
        assert_eq!(resolve_status(&p), Some("done"));
    }

    #[test]
    fn a_subagents_own_hook_moves_no_dot() {
        for event in ["PreToolUse", "PostToolUse", "Stop", "PermissionRequest"] {
            for id in [serde_json::json!("a1"), serde_json::json!(7)] {
                let json = serde_json::json!({"hook_event_name": event, "agent_id": id, "agent_type": "general-purpose"});
                let p: HookPayload = serde_json::from_value(json).unwrap();
                assert_eq!(resolve_status(&p), None, "{event}");
            }
        }
        let main: HookPayload = serde_json::from_value(
            serde_json::json!({"hook_event_name": "Stop", "agent_id": null}),
        )
        .unwrap();
        assert_eq!(resolve_status(&main), Some("done"));
        assert_eq!(
            resolve_status(&payload("PreToolUse", None)),
            Some("running")
        );
    }

    #[test]
    fn test_parse_invalid_json_fails() {
        let result = serde_json::from_str::<HookPayload>("not json");
        assert!(result.is_err());
    }

    // ---- SLW-FX-17: classify_terminal_status (the testable liveness seam) ----

    #[test]
    fn test_classify_empty_id_is_bad_request() {
        // Empty/absent header → 400, independent of liveness or event.
        assert_eq!(
            classify_terminal_status("", false, &payload("Stop", None)),
            TerminalStatusAction::BadRequest
        );
        assert_eq!(
            classify_terminal_status("", true, &payload("Stop", None)),
            TerminalStatusAction::BadRequest
        );
    }

    #[test]
    fn test_classify_non_live_id_is_unknown_session() {
        // A well-formed real-shaped id that is not a live PTY session → dropped,
        // never emitted into a dead slot (the failure-B / stale-post guard).
        assert_eq!(
            classify_terminal_status("shell-abc-123", false, &payload("Stop", None)),
            TerminalStatusAction::UnknownSession
        );
    }

    #[test]
    fn test_classify_warm_pool_placeholder_is_unknown_even_when_live() {
        // Defense-in-depth: a warming member IS a live PTY session, so is_live=true,
        // yet the placeholder id must still be rejected — it is never a real tab.
        assert_eq!(
            classify_terminal_status("__warm_pool_3", true, &payload("UserPromptSubmit", None)),
            TerminalStatusAction::UnknownSession
        );
        assert_eq!(
            classify_terminal_status("__warm_pool_3", false, &payload("Stop", None)),
            TerminalStatusAction::UnknownSession
        );
    }

    #[test]
    fn test_classify_live_id_non_actionable_event_is_ignored() {
        assert_eq!(
            classify_terminal_status("shell-abc-123", true, &payload("SomeOtherEvent", None)),
            TerminalStatusAction::Ignored
        );
    }

    #[test]
    fn test_classify_live_id_actionable_event_updates() {
        assert_eq!(
            classify_terminal_status("shell-abc-123", true, &payload("Stop", None)),
            update("Stop", "done")
        );
        assert_eq!(
            classify_terminal_status("shell-abc-123", true, &payload("PermissionRequest", None)),
            update("PermissionRequest", "needs-permission")
        );
        assert_eq!(
            classify_terminal_status("shell-abc-123", true, &payload("SessionEnd", None)),
            update("SessionEnd", "idle")
        );
    }

    // ---- Payloads captured from a real `claude` run (Claude Code 2.1.x). The
    // same files feed `codesense-bridge/tests/hook_commands.rs`, which proves the
    // written hook commands forward them to this route unmodified. ----

    const REAL_HOOK_PAYLOADS: &[(&str, &str)] = &[
        (
            "PermissionRequest",
            include_str!("fixtures/claude-hooks/PermissionRequest.json"),
        ),
        (
            "StopFailure",
            include_str!("fixtures/claude-hooks/StopFailure.json"),
        ),
        ("Stop", include_str!("fixtures/claude-hooks/Stop.json")),
        (
            "PostToolUse",
            include_str!("fixtures/claude-hooks/PostToolUse.json"),
        ),
        (
            "PostToolUseFailure",
            include_str!("fixtures/claude-hooks/PostToolUseFailure.json"),
        ),
        (
            "UserPromptSubmit",
            include_str!("fixtures/claude-hooks/UserPromptSubmit.json"),
        ),
        (
            "SessionEnd",
            include_str!("fixtures/claude-hooks/SessionEnd.json"),
        ),
        (
            "PreToolUse",
            include_str!("fixtures/claude-hooks/PreToolUse.json"),
        ),
    ];

    #[test]
    fn real_claude_payloads_resolve_through_the_receiver_guard() {
        let expected = |event: &'static str| match event {
            "PermissionRequest" => update(event, "needs-permission"),
            "StopFailure" => update(event, "error"),
            "Stop" => update(event, "done"),
            "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "UserPromptSubmit" => {
                update(event, "running")
            }
            "SessionEnd" => update(event, "idle"),
            other => panic!("no expectation for {other}"),
        };
        for (event, raw) in REAL_HOOK_PAYLOADS {
            let p: HookPayload = serde_json::from_str(raw)
                .unwrap_or_else(|e| panic!("{event} fixture must parse as HookPayload: {e}"));
            assert_eq!(p.hook_event_name.as_deref(), Some(*event), "fixture name");
            assert_eq!(
                classify_terminal_status("shell-abc-123", true, &p),
                expected(event),
                "{event}"
            );
            // A post for a dead/placeholder session is still dropped.
            assert_eq!(
                classify_terminal_status("__warm_pool_1", true, &p),
                TerminalStatusAction::UnknownSession,
                "{event} on a placeholder"
            );
        }
    }

    #[test]
    fn every_registered_hook_event_has_a_real_payload_and_a_status() {
        for event in crate::agent_state::status_hooks().map(|hook| hook.event) {
            let (_, raw) = REAL_HOOK_PAYLOADS
                .iter()
                .find(|(e, _)| *e == event)
                .unwrap_or_else(|| panic!("no captured payload for {event}"));
            let p: HookPayload = serde_json::from_str(raw).unwrap();
            assert!(resolve_status(&p).is_some(), "{event} must resolve");
        }
    }

    /// Hook sequences observed in real Claude turns, with the event the receiver
    /// must emit for each step and the agent state it carries. The frontend
    /// seam test (`use-terminal-status-events.agent-turn.test.ts`) replays the
    /// same `emitted` payloads into the real listener and store.
    const TURN_SEQUENCES: &str = include_str!("fixtures/claude-hooks/turns/turn-sequences.json");

    fn real_payload(event: &str) -> HookPayload {
        let (_, raw) = REAL_HOOK_PAYLOADS
            .iter()
            .find(|(e, _)| *e == event)
            .unwrap_or_else(|| panic!("no captured payload for {event}"));
        serde_json::from_str(raw).unwrap()
    }

    #[test]
    fn real_turn_sequences_emit_the_hook_event_and_its_agent_state() {
        let golden: serde_json::Value = serde_json::from_str(TURN_SEQUENCES).unwrap();
        let session = golden["tab_session_id"].as_str().unwrap();
        let turns = golden["turns"].as_object().unwrap();
        assert!(turns.contains_key("silent-turn") && turns.contains_key("tool-turn"));
        for (name, steps) in turns {
            let steps = steps.as_array().unwrap();
            assert_eq!(
                steps.first().unwrap()["hook"],
                "UserPromptSubmit",
                "{name} opens"
            );
            assert_eq!(steps.last().unwrap()["hook"], "Stop", "{name} closes");
            for step in steps {
                let hook = step["hook"].as_str().unwrap();
                let TerminalStatusAction::Update(resolved) =
                    classify_terminal_status(session, true, &real_payload(hook))
                else {
                    panic!("{name}: {hook} must update");
                };
                let emitted =
                    serde_json::to_value(terminal_status_event(session, resolved, None)).unwrap();
                assert_eq!(emitted, step["emitted"], "{name}: {hook} wire event");
                assert_eq!(
                    crate::agent_state::hook_state(hook).map(|s| s.as_wire()),
                    step["agent_state"].as_str(),
                    "{name}: {hook} agent state"
                );
            }
        }
    }

    /// An approval names the tool it asks for (`PermissionRequest` has no tool-use id), so
    /// the frontend can tell an `ask_user` call's own approval from a sibling's. No other
    /// hook carries it, so the turn sequences' wire events are unchanged.
    #[test]
    fn a_permission_request_carries_its_tool_name_and_no_other_hook_does() {
        let event = |name: &str| {
            let payload = real_payload(name);
            let TerminalStatusAction::Update(hook) =
                classify_terminal_status("shell-abc-123", true, &payload)
            else {
                panic!("{name} must update");
            };
            serde_json::to_value(terminal_status_event(
                "shell-abc-123",
                hook,
                hook_tool_name(&payload, hook),
            ))
            .unwrap()
        };
        assert_eq!(real_payload("PermissionRequest").tool_name.as_deref(), Some("Bash"));
        assert_eq!(event("PermissionRequest")["tool_name"], "Bash");
        for other in ["PreToolUse", "PostToolUse", "Stop", "UserPromptSubmit"] {
            assert!(event(other).get("tool_name").is_none(), "{other}");
        }
    }

    /// The route's emit path under a latch or a hold: `"suppressed"`, nothing on
    /// the wire; an unguarded session's hook goes out with its `hook_event`.
    #[test]
    fn a_latched_session_gets_suppressed_and_nothing_is_emitted() {
        use crate::mcp::agent_dot::{on_signal_done, DotLedger};
        use std::sync::{Arc, Mutex};
        use tauri::Listener;

        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        let seen: Arc<Mutex<Vec<serde_json::Value>>> = Arc::default();
        let sink = seen.clone();
        app.listen("terminal-status-update", move |e| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(e.payload()).unwrap());
        });
        let ledger = DotLedger::default();
        let live = |_: &tauri::AppHandle<tauri::test::MockRuntime>, _: &str| true;
        let stop_payload = payload("Stop", None);
        let stop = resolve_hook(&stop_payload).unwrap();

        on_signal_done(app.handle(), &ledger, "latched", "failed", live);
        let before = seen.lock().unwrap().len();
        assert_eq!(
            emit_hook_status(app.handle(), &ledger, "latched", stop, &stop_payload, None),
            "suppressed"
        );
        assert_eq!(seen.lock().unwrap().len(), before, "nothing emitted");

        assert_eq!(
            emit_hook_status(app.handle(), &ledger, "free", stop, &stop_payload, None),
            "updated"
        );
        assert_eq!(
            seen.lock().unwrap().last().unwrap(),
            &serde_json::json!({
                "tab_session_id": "free",
                "status": "done",
                "hook_event": "Stop",
            })
        );

        // The route's emit names an approval's tool on the wire.
        let ask = real_payload("PermissionRequest");
        let TerminalStatusAction::Update(hook) = classify_terminal_status("free", true, &ask)
        else {
            panic!("PermissionRequest must update");
        };
        assert_eq!(
            emit_hook_status(app.handle(), &ledger, "free", hook, &ask, None),
            "updated"
        );
        assert_eq!(seen.lock().unwrap().last().unwrap()["tool_name"], "Bash");
    }

    /// A mock app managing the launch registry, whose turn-state cache `list_sessions`
    /// reads.
    fn app_with_launch_registry() -> tauri::App<tauri::test::MockRuntime> {
        use tauri::Manager;
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("mock app");
        app.manage(crate::commands::dashboard_launch::DashboardLaunchState::new(2));
        app
    }

    fn last_turn_state(
        app: &tauri::App<tauri::test::MockRuntime>,
        session: &str,
    ) -> Option<crate::agent_state::AgentState> {
        use tauri::Manager;
        app.state::<crate::commands::dashboard_launch::DashboardLaunchState>()
            .turns()
            .last(session)
    }

    /// Post `event` for `session` the way the route does: classify, then emit through
    /// the dot ledger when actionable.
    fn post_hook(
        app: &tauri::App<tauri::test::MockRuntime>,
        ledger: &crate::mcp::agent_dot::DotLedger,
        session: &str,
        is_live: bool,
        event: &str,
    ) {
        let payload = real_payload(event);
        if let TerminalStatusAction::Update(hook) =
            classify_terminal_status(session, is_live, &payload)
        {
            emit_hook_status(app.handle(), ledger, session, hook, &payload, None);
        }
    }

    #[test]
    fn terminal_status_updates_turn_state_cache() {
        use crate::agent_state::AgentState;
        let app = app_with_launch_registry();
        let ledger = crate::mcp::agent_dot::DotLedger::default();

        // A real tool turn: each hook leaves the state the list reads.
        for (event, state) in [
            ("UserPromptSubmit", AgentState::Thinking),
            ("PreToolUse", AgentState::Working),
            ("PostToolUse", AgentState::Thinking),
            ("PermissionRequest", AgentState::NeedsPermission),
            ("Stop", AgentState::Done),
            ("StopFailure", AgentState::Errored),
        ] {
            post_hook(&app, &ledger, "shell-a", true, event);
            assert_eq!(last_turn_state(&app, "shell-a"), Some(state), "{event}");
        }

        // SessionEnd drops the entry instead of storing Idle.
        post_hook(&app, &ledger, "shell-a", true, "SessionEnd");
        assert_eq!(last_turn_state(&app, "shell-a"), None);

        // A dropped post (dead session or warm-pool placeholder) records nothing.
        post_hook(&app, &ledger, "shell-dead", false, "Stop");
        post_hook(&app, &ledger, "__warm_pool_1", true, "Stop");
        assert_eq!(last_turn_state(&app, "shell-dead"), None);
        assert_eq!(last_turn_state(&app, "__warm_pool_1"), None);
    }

    /// MCP signals write the dot through the ledger, not the hook route; the
    /// `list_sessions` state follows them, and a hook the ledger suppresses (so the dot
    /// never shows it) does not move it either.
    #[test]
    fn signal_done_updates_list_sessions_state() {
        use crate::agent_state::AgentState;
        use crate::mcp::agent_dot::{
            on_ask_user_open, on_signal_done, on_signal_progress, DotLedger,
        };
        let app = app_with_launch_registry();
        let ledger = DotLedger::default();
        let live = |_: &tauri::AppHandle<tauri::test::MockRuntime>, _: &str| true;
        let sid = "shell-signal";

        post_hook(&app, &ledger, sid, true, "UserPromptSubmit");
        on_signal_done(app.handle(), &ledger, sid, "success", live);
        assert_eq!(last_turn_state(&app, sid), Some(AgentState::Done));

        // A declared failure latches: the turn's trailing `Stop` is suppressed on the
        // dot, so the list keeps `errored` too.
        post_hook(&app, &ledger, sid, true, "UserPromptSubmit");
        on_signal_done(app.handle(), &ledger, sid, "failed", live);
        assert_eq!(last_turn_state(&app, sid), Some(AgentState::Errored));
        post_hook(&app, &ledger, sid, true, "Stop");
        assert_eq!(last_turn_state(&app, sid), Some(AgentState::Errored));

        // `signal_progress(blocked)` and an open `ask_user` wait on a person; the ask's
        // resolution puts the agent back to work.
        post_hook(&app, &ledger, sid, true, "UserPromptSubmit");
        on_signal_progress(
            app.handle(),
            &ledger,
            sid,
            crate::roles::Phase::Blocked,
            live,
        );
        assert_eq!(last_turn_state(&app, sid), Some(AgentState::Blocked));
        on_signal_progress(app.handle(), &ledger, sid, crate::roles::Phase::Dev, live);
        assert_eq!(last_turn_state(&app, sid), Some(AgentState::Working));
        let ask = on_ask_user_open(app.handle(), &ledger, sid, live).expect("ask opens");
        assert_eq!(
            last_turn_state(&app, sid),
            Some(AgentState::NeedsPermission)
        );
        ask.resolve();
        assert_eq!(last_turn_state(&app, sid), Some(AgentState::Working));
    }

    /// The tab dot as the frontend listener folds `terminal-status-update` emits
    /// (`use-terminal-status-events.ts`): a hook that cannot clear a pending permission
    /// (a sibling tool call's `PreToolUse`) leaves `needs-permission` standing.
    fn dot_of(seen: &std::sync::Mutex<Vec<serde_json::Value>>, session: &str) -> Option<String> {
        let mut dot: Option<String> = None;
        for p in seen.lock().unwrap().iter() {
            if p["tab_session_id"] != session {
                continue;
            }
            if let Some(event) = p["hook_event"].as_str() {
                if !crate::agent_state::hook_clears_permission(event)
                    && dot.as_deref() == Some("needs-permission")
                {
                    continue;
                }
            }
            let status = p["status"].as_str().unwrap();
            dot = (status != "idle").then(|| status.to_string());
        }
        dot
    }

    /// A `PreToolUse` admitted while an `ask_user` or a `PermissionRequest` is pending
    /// does not clear `needs-permission` on the dot, so `list_sessions` keeps `needs-you`.
    #[test]
    fn pretooluse_during_pending_ask_keeps_needs_you_in_list_sessions() {
        use crate::agent_state::AgentState;
        use crate::mcp::agent_dot::{on_ask_user_open, DotLedger};
        use crate::mcp::session_list::{session_state, SessionState};
        use tauri::Listener;
        let app = app_with_launch_registry();
        let seen: std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>> =
            std::sync::Arc::default();
        let sink = seen.clone();
        app.listen("terminal-status-update", move |event| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap());
        });
        let ledger = DotLedger::default();
        let live = |_: &tauri::AppHandle<tauri::test::MockRuntime>, _: &str| true;
        let agree = |sid: &str, dot: &str, state: SessionState| {
            assert_eq!(dot_of(&seen, sid).as_deref(), Some(dot), "{sid} dot");
            assert_eq!(
                session_state(true, last_turn_state(&app, sid)),
                state,
                "{sid} list_sessions"
            );
        };

        // An open ask, then a sibling tool call's PreToolUse.
        let sid = "shell-ask";
        post_hook(&app, &ledger, sid, true, "UserPromptSubmit");
        let ask = on_ask_user_open(app.handle(), &ledger, sid, live).expect("ask opens");
        post_hook(&app, &ledger, sid, true, "PreToolUse");
        agree(sid, "needs-permission", SessionState::NeedsYou);
        // A hook that does clear a permission moves both.
        post_hook(&app, &ledger, sid, true, "PostToolUse");
        agree(sid, "running", SessionState::Running);
        ask.resolve();
        agree(sid, "running", SessionState::Running);

        // A pending PermissionRequest, then a PreToolUse.
        let sid = "shell-perm";
        post_hook(&app, &ledger, sid, true, "UserPromptSubmit");
        post_hook(&app, &ledger, sid, true, "PermissionRequest");
        post_hook(&app, &ledger, sid, true, "PreToolUse");
        agree(sid, "needs-permission", SessionState::NeedsYou);
        assert_eq!(
            last_turn_state(&app, sid),
            Some(AgentState::NeedsPermission)
        );
        // Without a pending permission, PreToolUse reads as work on both.
        post_hook(&app, &ledger, sid, true, "PostToolUse");
        post_hook(&app, &ledger, sid, true, "PreToolUse");
        agree(sid, "running", SessionState::Running);
    }

    /// A mock app recording every `terminal-status-update` it emits.
    fn app_recording_status() -> (
        tauri::App<tauri::test::MockRuntime>,
        std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>>,
    ) {
        use tauri::Listener;
        let app = app_with_launch_registry();
        let seen: std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>> =
            std::sync::Arc::default();
        let sink = seen.clone();
        app.listen("terminal-status-update", move |e| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(e.payload()).unwrap());
        });
        (app, seen)
    }

    /// A Claude hook names the tab's conversation, which the launch registry keeps for a relaunch
    /// to resume; a subagent's hook names its parent's and changes nothing.
    #[test]
    fn a_hook_names_the_conversation_a_relaunch_resumes() {
        use crate::commands::dashboard_launch::{DashboardLaunchState, ResumeFacts};
        let (app, _seen) = app_recording_status();
        let ledger = crate::mcp::agent_dot::DotLedger::default();
        let launch = tauri::Manager::state::<DashboardLaunchState>(&app);
        launch.begin("seat").unwrap();
        launch.bind("seat", "shell-seat", None).unwrap();
        let facts = |id: &str| ResumeFacts {
            cli: codesense_pty_core::agent_cli::AgentCli::Claude,
            cli_session_id: id.into(),
            cwd: Some("/work/repo".into()),
        };

        let hook = r#"{"hook_event_name":"Stop","session_id":"conv-1","cwd":"/work/repo"}"#;
        assert_eq!(post_raw(&app, &ledger, "shell-seat", true, hook), "updated");
        assert!(
            !launch.note_resume("shell-seat", facts("conv-1")),
            "already kept"
        );

        let subagent = r#"{"hook_event_name":"Stop","session_id":"conv-2","cwd":"/work/repo","agent_id":"sub"}"#;
        post_raw(&app, &ledger, "shell-seat", true, subagent);
        assert!(
            !launch.note_resume("shell-seat", facts("conv-1")),
            "still the tab's own"
        );
    }

    /// Post `raw` through the route past its liveness probe.
    fn post_raw(
        app: &tauri::App<tauri::test::MockRuntime>,
        ledger: &crate::mcp::agent_dot::DotLedger,
        session: &str,
        is_live: bool,
        raw: &str,
    ) -> &'static str {
        let payload: HookPayload = serde_json::from_str(raw).unwrap();
        let action = classify_terminal_status(session, is_live, &payload);
        let ask = match action {
            TerminalStatusAction::Update(hook) => hook_ask(&payload, hook, 1_000, matches_in_file),
            _ => None,
        };
        post_status(app.handle(), ledger, session, action, &payload, ask, || {}).unwrap()
    }

    const PERMISSION_EDIT: &str = include_str!("fixtures/claude-hooks/PermissionRequest-Edit.json");

    /// The `PermissionRequest` fixture posted for a live session emits its ask beside the
    /// status: the tool, the bounded command preview and the prompt's choices.
    #[test]
    fn a_permission_request_carries_its_ask_to_the_app() {
        let (app, seen) = app_recording_status();
        let ledger = crate::mcp::agent_dot::DotLedger::default();
        let raw = include_str!("fixtures/claude-hooks/PermissionRequest.json");
        assert_eq!(post_raw(&app, &ledger, "shell-ask", true, raw), "updated");
        let event = seen.lock().unwrap().last().cloned().unwrap();
        assert_eq!(event["status"], "needs-permission");
        assert_eq!(
            event["ask"],
            serde_json::json!({
                "runtime": "claude",
                "tool": "Bash",
                "preview": {"kind": "command", "text": "touch created.txt", "cut": false, "lines": 1},
                "choices": [
                    {"id": "allow-once", "label": "Allow once", "keys": "1", "once": true},
                    {"id": "deny", "label": "No, tell it what to do", "keys": "\u{1b}", "once": true},
                ],
                "at_ms": 1_000,
            })
        );

        assert_eq!(post_raw(&app, &ledger, "shell-ask", true, PERMISSION_EDIT), "updated");
        let edit = seen.lock().unwrap().last().cloned().unwrap();
        assert_eq!(edit["ask"]["preview"]["kind"], "diff");
        assert_eq!(edit["ask"]["preview"]["path"], "/tmp/claude-hook-capture/notes.txt");
        assert_eq!(edit["ask"]["preview"]["text"], "-hello\n+goodbye");
        assert_eq!(edit["ask"]["choices"][1]["label"], "Allow edits for this session (accept edits)");
    }

    /// Every hook that names the CLI's own session carries it, so the app can bind the tab's
    /// asks to it; one without it carries none.
    #[test]
    fn a_hook_carries_the_clis_own_session() {
        let (app, seen) = app_recording_status();
        let ledger = crate::mcp::agent_dot::DotLedger::default();
        let raw = include_str!("fixtures/claude-hooks/PermissionRequest-Edit.json");
        post_raw(&app, &ledger, "shell-cli", true, raw);
        let event = seen.lock().unwrap().last().cloned().unwrap();
        assert_eq!(event["cli_session"], "hook-capture-edit");
        let mut bare: serde_json::Value = serde_json::from_str(raw).unwrap();
        bare.as_object_mut().unwrap().remove("session_id");
        post_raw(&app, &ledger, "shell-cli", true, &bare.to_string());
        let event = seen.lock().unwrap().last().cloned().unwrap();
        assert!(event.get("cli_session").is_none());
    }

    /// A `replace_all` edit's matches are counted in a regular file only, within the bound.
    #[test]
    fn matches_are_counted_in_a_regular_file_only() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "ab ab ab").unwrap();
        let path = file.to_str().unwrap();
        assert_eq!(matches_in_file(path, "ab"), Some(3));
        assert_eq!(matches_in_file(path, ""), None, "an empty needle");
        assert_eq!(matches_in_file(dir.path().to_str().unwrap(), "ab"), None, "a directory");
        assert_eq!(matches_in_file(&format!("{path}.gone"), "ab"), None, "a missing file");
    }

    /// A file that can't be counted safely is not opened past its handle: a FIFO opens at once
    /// and is refused (no writer, so a blocking read would never return), as are a symlink and
    /// a file past the bound.
    #[cfg(unix)]
    #[test]
    fn matches_are_never_counted_through_a_fifo_a_symlink_or_past_the_bound() {
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let fifo = dir.path().join("swapped");
        let made = std::process::Command::new("mkfifo").arg(&fifo).status();
        if Result::ok(made).is_some_and(|s| s.success()) {
            let (done, counted) = std::sync::mpsc::channel();
            let path = fifo.to_str().unwrap().to_owned();
            std::thread::spawn(move || done.send(matches_in_file(&path, "ab")));
            let waited = counted.recv_timeout(std::time::Duration::from_secs(5));
            assert_eq!(waited, Ok(None), "a FIFO is refused without waiting");
        }
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "ab ab").unwrap();
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&file, &link).unwrap();
        assert_eq!(matches_in_file(link.to_str().unwrap(), "ab"), None, "a symlink");
        let big = dir.path().join("big.txt");
        let len = usize::try_from(MATCH_COUNT_MAX_BYTES).unwrap() + 1;
        std::fs::write(&big, "a".repeat(len)).unwrap();
        assert_eq!(matches_in_file(big.to_str().unwrap(), "a"), None, "past the bound");
    }

    /// A hook route refuses a request a frame sent and one carrying an `Origin` header; a hook
    /// post, which carries neither, passes.
    #[tokio::test]
    async fn hook_routes_refuse_frame_and_origin_callers() {
        use crate::dashboard_stream::frame::{FrameGrant, FramePolicy, FrameStore};
        use axum::body::Body;
        use tower::ServiceExt;
        let route = || {
            let hook = post(|| async { "ack" }).layer(axum::middleware::from_fn(refuse_frame_callers));
            Router::<()>::new().route("/hook", hook)
        };
        let request = || axum::http::Request::post("/hook");
        let status = |response: axum::response::Response| response.status();

        let plain = route().oneshot(request().body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(status(plain), StatusCode::OK, "a hook post");

        let origin = request().header("origin", "tauri://localhost").body(Body::empty()).unwrap();
        assert_eq!(status(route().oneshot(origin).await.unwrap()), StatusCode::FORBIDDEN);

        let grant = FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "board".into(),
            slot: "message".into(),
            team: None,
            scope: "open".into(),
        };
        let frame = FrameStore::default().mint(
            9321,
            grant,
            String::new(),
            String::new(),
            String::new(),
            FramePolicy::default(),
            None,
        );
        let mut framed = request().body(Body::empty()).unwrap();
        framed.extensions_mut().insert(frame);
        assert_eq!(status(route().oneshot(framed).await.unwrap()), StatusCode::FORBIDDEN);
    }

    /// Only a `PermissionRequest` carries an ask: every other hook's event is as before, even
    /// a `PreToolUse` that names the same tool and input.
    #[test]
    fn no_other_hook_carries_an_ask() {
        let (app, seen) = app_recording_status();
        let ledger = crate::mcp::agent_dot::DotLedger::default();
        for (event, raw) in REAL_HOOK_PAYLOADS.iter().filter(|(e, _)| *e != "PermissionRequest") {
            post_raw(&app, &ledger, "shell-other", true, raw);
            let last = seen.lock().unwrap().last().cloned().unwrap();
            assert_eq!(last["hook_event"], *event);
            assert!(last.get("ask").is_none(), "{event} carries no ask");
        }
    }

    /// A suppressed hook, a subagent's own hook and an unknown session emit nothing, so they
    /// carry no ask.
    #[test]
    fn a_suppressed_subagent_or_unknown_ask_carries_nothing() {
        use crate::mcp::agent_dot::{on_signal_done, DotLedger};
        let (app, seen) = app_recording_status();
        let ledger = DotLedger::default();
        let raw = include_str!("fixtures/claude-hooks/PermissionRequest.json");
        let live = |_: &tauri::AppHandle<tauri::test::MockRuntime>, _: &str| true;

        on_signal_done(app.handle(), &ledger, "latched", "failed", live);
        let before = seen.lock().unwrap().len();
        assert_eq!(post_raw(&app, &ledger, "latched", true, raw), "suppressed");

        let mut sub: serde_json::Value = serde_json::from_str(raw).unwrap();
        sub["agent_id"] = serde_json::json!("sub-1");
        assert_eq!(post_raw(&app, &ledger, "shell-sub", true, &sub.to_string()), "ignored");

        assert_eq!(post_raw(&app, &ledger, "shell-gone", false, raw), "unknown-session");
        assert_eq!(post_raw(&app, &ledger, "__warm_pool_1", true, raw), "unknown-session");
        assert_eq!(seen.lock().unwrap().len(), before, "nothing emitted");
    }

    /// The route holds the ask an admitted `PermissionRequest` carries, bound to the hook's CLI
    /// session: a clearing hook from another session leaves it, one from its own ends it, and
    /// a suppressed request holds nothing.
    #[test]
    fn the_route_holds_an_admitted_ask_for_its_cli_session() {
        use crate::agent_state::{AskDropped, AskLookup};
        use crate::commands::dashboard_launch::DashboardLaunchState;
        use crate::mcp::agent_dot::{on_signal_done, DotLedger};
        use tauri::Manager;
        let (app, _seen) = app_recording_status();
        let ledger = DotLedger::default();
        let raw = include_str!("fixtures/claude-hooks/PermissionRequest.json");
        let lookup = |sid| app.state::<DashboardLaunchState>().turns().ask_lookup(sid);
        let hook = |event: &str, cli: &str| {
            let mut hook: serde_json::Value = serde_json::from_str(raw).unwrap();
            hook["hook_event_name"] = serde_json::json!(event);
            hook["session_id"] = serde_json::json!(cli);
            hook.to_string()
        };

        assert_eq!(post_raw(&app, &ledger, "shell-held", true, raw), "updated");
        let AskLookup::Held(held) = lookup("shell-held") else {
            panic!("not held");
        };
        assert_eq!(held.hold, None);
        post_raw(&app, &ledger, "shell-held", true, &hook("PostToolUse", "another-cli"));
        assert_eq!(lookup("shell-held"), AskLookup::Held(held));
        let fixture: serde_json::Value = serde_json::from_str(raw).unwrap();
        let own = hook("PostToolUse", fixture["session_id"].as_str().unwrap());
        post_raw(&app, &ledger, "shell-held", true, &own);
        assert_eq!(lookup("shell-held"), AskLookup::Dropped(AskDropped::Hook));

        let live = |_: &tauri::AppHandle<tauri::test::MockRuntime>, _: &str| true;
        on_signal_done(app.handle(), &ledger, "latched", "failed", live);
        assert_eq!(post_raw(&app, &ledger, "latched", true, raw), "suppressed");
        assert_eq!(lookup("latched"), AskLookup::None);
    }

    /// Post `raw` for a live `session` through the route's own steps, with `token` as its hook
    /// token header.
    fn post_as_hook(
        app: &tauri::App<tauri::test::MockRuntime>,
        ledger: &crate::mcp::agent_dot::DotLedger,
        session: &str,
        token: Option<&str>,
        raw: &str,
    ) -> &'static str {
        let mut headers = HeaderMap::new();
        headers.insert(HEADER_TAB_SESSION_ID, session.parse().unwrap());
        if let Some(token) = token {
            headers.insert(HEADER_HOOK_TOKEN, token.parse().unwrap());
        }
        let payload = Ok(Json(serde_json::from_str(raw).unwrap()));
        let live = async { true };
        tauri::async_runtime::block_on(status_for(
            app.handle(),
            ledger,
            &headers,
            payload,
            live,
            |_| {},
        ))
        .unwrap()
    }

    /// In a tab whose launch minted a hook token, a post that knows only the tab's id is
    /// refused before it touches the ask: a forged clearing hook and a forged
    /// `PermissionRequest` leave the held ask as it was, and so does a post after the CLI
    /// exited. The launch's own hooks, which carry the token, hold and clear it.
    #[test]
    fn a_post_without_the_tabs_hook_token_changes_no_ask() {
        use crate::agent_state::{AskDropped, AskLookup};
        use crate::agents::hook_token;
        use crate::commands::dashboard_launch::DashboardLaunchState;
        use tauri::Manager;
        let (app, seen) = app_recording_status();
        let ledger = crate::mcp::agent_dot::DotLedger::default();
        let sid = "shell-tokened";
        let raw = include_str!("fixtures/claude-hooks/PermissionRequest.json");
        let fixture: serde_json::Value = serde_json::from_str(raw).unwrap();
        let clear = {
            let mut hook = fixture.clone();
            hook["hook_event_name"] = serde_json::json!("PostToolUse");
            hook.to_string()
        };
        let lookup = || app.state::<DashboardLaunchState>().turns().ask_lookup(sid);
        let settings = std::path::Path::new("/settings/shell-tokened.json");
        let token = hook_token::mint(sid, settings);
        let token = Some(token.as_str());

        assert_eq!(post_as_hook(&app, &ledger, sid, token, raw), "updated");
        let AskLookup::Held(held) = lookup() else {
            panic!("not held");
        };
        let emitted = seen.lock().unwrap().len();
        let forged = Some("0123456789abcdef0123456789abcdef");
        for (forged_token, hook) in [
            (None, clear.as_str()),
            (None, PERMISSION_EDIT),
            (forged, clear.as_str()),
            (forged, PERMISSION_EDIT),
        ] {
            assert_eq!(
                post_as_hook(&app, &ledger, sid, forged_token, hook),
                TOKEN_REQUIRED
            );
            assert_eq!(lookup(), AskLookup::Held(held.clone()));
        }
        assert_eq!(seen.lock().unwrap().len(), emitted, "nothing emitted");

        hook_token::revoke(sid);
        assert_eq!(
            post_as_hook(&app, &ledger, sid, token, &clear),
            TOKEN_REQUIRED
        );
        assert_eq!(
            lookup(),
            AskLookup::Held(held.clone()),
            "an exited tab's token"
        );

        let relaunched = hook_token::mint(sid, settings);
        assert_eq!(
            post_as_hook(&app, &ledger, sid, Some(relaunched.as_str()), &clear),
            "updated"
        );
        assert_eq!(lookup(), AskLookup::Dropped(AskDropped::Hook));
        hook_token::forget(sid, settings);
    }

    /// No `SessionEnd` leaves a launch's tab taking tokenless posts: one its CLI sends, or a
    /// process in the tab sends for it, is followed by a forged ask without the token, which is
    /// refused; the CLI's own tokened posts are still taken.
    #[test]
    fn a_session_end_leaves_the_tabs_hook_token_required() {
        use crate::agent_state::AskLookup;
        use crate::agents::hook_token;
        use crate::commands::dashboard_launch::DashboardLaunchState;
        use tauri::Manager;
        let (app, _seen) = app_recording_status();
        let ledger = crate::mcp::agent_dot::DotLedger::default();
        let end: serde_json::Value =
            serde_json::from_str(include_str!("fixtures/claude-hooks/SessionEnd.json")).unwrap();
        let stop = include_str!("fixtures/claude-hooks/Stop.json");
        let ask = include_str!("fixtures/claude-hooks/PermissionRequest.json");
        let ended = |reason: Option<&str>, subagent: bool| {
            let mut hook = end.clone();
            match reason {
                Some(reason) => hook["reason"] = serde_json::json!(reason),
                None => {
                    hook.as_object_mut().unwrap().remove("reason");
                }
            }
            if subagent {
                hook["agent_id"] = serde_json::json!("sub-1");
            }
            hook.to_string()
        };
        for (reason, subagent) in [
            (Some("clear"), false),
            (None, false),
            (Some("other"), true),
            (Some("other"), false),
            (Some("prompt_input_exit"), false),
            (Some("logout"), false),
        ] {
            let sid = "shell-cli-end";
            let settings = std::path::Path::new("/settings/shell-cli-end.json");
            let token = hook_token::mint(sid, settings);
            let token = Some(token.as_str());
            let hook = ended(reason, subagent);
            assert_ne!(
                post_as_hook(&app, &ledger, sid, token, &hook),
                TOKEN_REQUIRED
            );
            assert_ne!(
                post_as_hook(&app, &ledger, sid, token, stop),
                TOKEN_REQUIRED,
                "the same CLI after {reason:?}"
            );
            for forged in [stop, ask] {
                assert_eq!(
                    post_as_hook(&app, &ledger, sid, None, forged),
                    TOKEN_REQUIRED,
                    "a tokenless post after {reason:?}, subagent {subagent}"
                );
            }
            assert!(
                !matches!(
                    app.state::<DashboardLaunchState>().turns().ask_lookup(sid),
                    AskLookup::Held(_)
                ),
                "no forged ask is held after {reason:?}"
            );
            hook_token::forget(sid, settings);
        }
    }

    /// A tab whose launch minted no token takes its hooks without one, as before.
    #[test]
    fn a_tab_without_a_hook_token_takes_tokenless_hooks() {
        let (app, _seen) = app_recording_status();
        let ledger = crate::mcp::agent_dot::DotLedger::default();
        let raw = include_str!("fixtures/claude-hooks/PermissionRequest.json");
        assert_eq!(
            post_as_hook(&app, &ledger, "shell-untokened", None, raw),
            "updated"
        );
    }

    /// The reply reminder follows the same rule: in a token tab, a tokenless check is answered
    /// with nothing and the owed message stays owed.
    #[tokio::test]
    async fn reply_check_without_the_tabs_hook_token_names_nothing() {
        use crate::agents::hook_token;
        let owed = RepliesOwed::default();
        owed.took("shell-reply-token", "lead", [(7, HUMAN)]);
        let settings = std::path::Path::new("/settings/shell-reply-token.json");
        let token = hook_token::mint("shell-reply-token", settings);
        assert_eq!(answer(&owed, "shell-reply-token", true).await, Ok(None));
        assert!(owed.owes("shell-reply-token"), "still owed");
        let mut headers = HeaderMap::new();
        headers.insert(HEADER_HOOK_TOKEN, token.as_str().parse().unwrap());
        assert_eq!(
            answer_with(&owed, "shell-reply-token", &headers, true).await,
            Ok(Some("7".to_string()))
        );
        hook_token::forget("shell-reply-token", settings);
    }

    /// An input past 8 KB is cut on a line boundary, marked cut, and still counts its lines.
    #[test]
    fn a_large_ask_is_bounded_on_a_line_boundary() {
        let (app, seen) = app_recording_status();
        let ledger = crate::mcp::agent_dot::DotLedger::default();
        let mut hook: serde_json::Value = serde_json::from_str(PERMISSION_EDIT).unwrap();
        let line = "y".repeat(63);
        hook["tool_input"]["new_string"] = serde_json::json!(vec![line.as_str(); 400].join("\n"));
        post_raw(&app, &ledger, "shell-big", true, &hook.to_string());
        let preview = seen.lock().unwrap().last().unwrap()["ask"]["preview"].clone();
        let text = preview["text"].as_str().unwrap();
        let path = preview["path"].as_str().unwrap();
        assert_eq!(preview["cut"], true);
        assert!(text.len() + path.len() <= 8 * 1024, "at most 8 KB carried");
        assert!(text.lines().skip(1).all(|l| l == format!("+{line}")), "whole lines only");
        assert_eq!(preview["lines"], 401);
    }

    #[test]
    fn test_is_warm_pool_id() {
        use crate::terminal::warm_pool::is_warm_pool_id;
        assert!(is_warm_pool_id("__warm_pool_1"));
        assert!(is_warm_pool_id("__warm_pool_999"));
        assert!(!is_warm_pool_id("shell-abc-123"));
        assert!(!is_warm_pool_id(""));
    }
}
