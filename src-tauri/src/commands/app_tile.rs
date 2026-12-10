// SPDX-License-Identifier: MIT
//! The host side of the page verbs `app.read` and `app.view`, for a tile inside an app package
//! (`crate::apps::view::app_tile`). The page bridge calls these after admission.
//!
//! - `app.read {tool, args}` calls the app's own server through the hub as
//!   `Caller::App`, so a tile reaches only the manifest's `read_tools` that the server marks
//!   read-only or its hub entry lists. The answer is kept for `tile_read`.
//! - `app.view {collection, rows, query?, selected?, state?}` says what the tile shows. It is
//!   kept for `tile_read`, and a `cache: files` collection's rows are written to the app's file
//!   cache.
//!
//! A refusal is an answer (`{status:"error", error, message}`), not a command failure, as for
//! `mcp.call`.
use std::sync::Arc;

use serde_json::{json, Value};
use tauri::Manager;

use crate::apps::verbs::Holds;
use crate::apps::view::{app_tile, AppTile, ViewStore};
use crate::dashboard_stream::frame::{FrameRecord, FrameStore};
use crate::verbs::mcp_call::{self, HubOp};
use crate::verbs::mcp_call_error::McpCallError;

/// The frame, when it holds the verb's grant and shows an app tile; the error value otherwise.
fn tile_frame<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    frame_id: Option<&str>,
    verb: &str,
) -> Result<(FrameRecord, AppTile), Value> {
    let frame = frame_id
        .and_then(|id| {
            app.try_state::<Arc<FrameStore>>()
                .and_then(|store| store.by_id(id))
        })
        .ok_or_else(|| McpCallError::NotGranted.to_value())?;
    crate::verbs::check_frame_capability(&frame, verb, &json!({}))
        .map_err(|_| McpCallError::NotGranted.to_value())?;
    let tile = app_tile(&frame).map_err(
        |message| json!({"status": "error", "error": "not-granted", "message": message}),
    )?;
    Ok((frame, tile))
}

fn views<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Arc<ViewStore>> {
    app.try_state::<Arc<ViewStore>>().map(|s| s.inner().clone())
}

/// `app.read(tool, args)`: one of the app's read tools, answered as `mcp.call` answers.
/// The person pauses one agent from its bubble: its next `tile_act` waits until
/// [`presence_resume`], and an action in flight stops at its next character or step. True when
/// that changed anything.
#[tauri::command]
pub async fn presence_pause<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    session: String,
    agent: Option<String>,
) -> Result<bool, String> {
    presence_set(&app, &session, agent.as_deref(), true)
}

/// The person resumes an agent they paused (▶ Continue). True when it was paused.
#[tauri::command]
pub async fn presence_resume<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    session: String,
    agent: Option<String>,
) -> Result<bool, String> {
    presence_set(&app, &session, agent.as_deref(), false)
}

fn present_state(app: &tauri::AppHandle) -> Result<Arc<crate::apps::present::PresentSet>, String> {
    app.try_state::<Arc<crate::apps::present::PresentSet>>()
        .map(|s| s.inner().clone())
        .ok_or_else(|| "the present set is not running".into())
}

/// Who may use the person's apps and whose face is hidden, per role: `{byRole: {<role>:
/// {present, hidden}}}`. Read against the session list, so an agent that ended is no longer
/// present.
#[tauri::command]
pub async fn presence_present_get(app: tauri::AppHandle) -> Result<Value, String> {
    let set = present_state(&app)?;
    crate::apps::present::read_live(&app, &set).await;
    Ok(crate::apps::present::PresentSet::snapshot(&set))
}

/// The person lets an agent's role use their apps or takes it back (`present`), or hides or shows
/// its face (`hidden`); each only when given. Answers the whole setting, as the event does.
#[tauri::command]
pub async fn presence_control_set(
    app: tauri::AppHandle,
    role: String,
    present: Option<bool>,
    hidden: Option<bool>,
) -> Result<Value, String> {
    let set = present_state(&app)?;
    if set.set(&role, present, hidden) {
        crate::apps::present::emit_changed(&app, &set);
    }
    Ok(crate::apps::present::PresentSet::snapshot(&set))
}

/// Take back all: no agent may use the person's apps; hidden faces stay hidden.
#[tauri::command]
pub async fn presence_take_back_all(app: tauri::AppHandle) -> Result<Value, String> {
    let set = present_state(&app)?;
    if set.take_back_all() {
        crate::apps::present::emit_changed(&app, &set);
    }
    Ok(crate::apps::present::PresentSet::snapshot(&set))
}

fn presence_set<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    session: &str,
    agent: Option<&str>,
    pause: bool,
) -> Result<bool, String> {
    let session = str::trim(session);
    if str::is_empty(session) {
        return Err("session is required".into());
    }
    let paused = app
        .try_state::<Arc<crate::apps::drive::Paused>>()
        .ok_or("the pause registry is not running")?;
    Ok(crate::apps::drive::set_paused(
        app, &paused, session, agent, pause,
    ))
}

#[tauri::command]
pub async fn app_read<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    tool: String,
    args: Option<Value>,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let (frame, tile) = match tile_frame(&app, frame_id.as_deref(), "app.read") {
        Ok(found) => found,
        Err(refusal) => return Ok(refusal),
    };
    let args = args.unwrap_or_else(|| json!({}));
    let server = tile.manifest.server.clone().unwrap_or_default();
    let caller = crate::mcp::hub::Caller::App {
        app: tile.app.clone(),
        server: server.clone(),
        read_tools: tile.manifest.read_tools.clone(),
    };
    let result = match super::mcp_call::frame_hub(&app, &frame).await {
        Ok(hub) => {
            mcp_call::hub_op(
                &hub,
                &caller,
                &server,
                HubOp::Call {
                    tool: &tool,
                    args: &args,
                },
            )
            .await
        }
        Err(error) => Err(error),
    };
    Ok(match result {
        Ok(answer) => {
            if let Some(store) = views(&app) {
                store.record_read(
                    &frame.frame_id,
                    &tile,
                    &frame.grant.principal,
                    &tool,
                    &args,
                    &answer,
                    crate::records::notes::now_millis(),
                );
            }
            answer
        }
        Err(error) => error.to_value(),
    })
}

/// `app.view(view)`: what the tile shows now, for `tile_read` and the file cache.
#[tauri::command]
pub async fn app_view<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    view: Value,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let (frame, tile) = match tile_frame(&app, frame_id.as_deref(), "app.view") {
        Ok(found) => found,
        Err(refusal) => return Ok(refusal),
    };
    let Some(store) = views(&app) else {
        return Err("the view store is not running".into());
    };
    let published = store.publish(
        &frame.frame_id,
        &tile,
        &frame.grant.principal,
        &view,
        crate::records::notes::now_millis(),
    );
    let (collection, rows) = match published {
        Ok(accepted) => accepted,
        Err(message) => {
            return Ok(json!({"status": "error", "error": "invalid-view", "message": message}))
        }
    };
    let (home, user_id) = super::route_to_context::resolve_ambient(&app).await?;
    let count = rows.len();
    let cached = super::await_blocking("app.view", move || {
        crate::apps::view::cache_rows(&tile, &collection, &rows, &home, user_id)
    })
    .await?;
    Ok(json!({"status": "ok", "rows": count, "cached": cached}))
}

fn holds<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<Arc<Holds>> {
    app.try_state::<Arc<Holds>>().map(|s| s.inner().clone())
}

/// The answer for a refused call: `{status:"error", error, message}`.
fn refusal(error: &str, message: String) -> Value {
    json!({"status": "error", "error": error, "message": message})
}

/// `app.call(verb, args, why?)`: one of the app's declared data verbs, through the hub as
/// `Caller::AppVerb`, admitted only for the tool the verb names. A `confirm: always` verb has
/// already passed the person's confirm sheet in the dispatcher; its `hold` runs here, and
/// `app.cancel` ends it with nothing sent.
#[tauri::command]
pub async fn app_call<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    verb: String,
    args: Option<Value>,
    why: Option<String>,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let (frame, tile) = match tile_frame(&app, frame_id.as_deref(), "app.call") {
        Ok(found) => found,
        Err(refusal) => return Ok(refusal),
    };
    let decl = match crate::apps::verbs::declared(&tile.manifest, &verb) {
        Ok(decl) => decl.clone(),
        Err(message) => return Ok(refusal("unknown-verb", message)),
    };
    let (tool, tool_args) =
        match crate::apps::verbs::tool_call(&verb, &decl, args.as_ref().unwrap_or(&Value::Null)) {
            Ok(call) => call,
            Err(message) => return Ok(refusal("invalid-args", message)),
        };
    let names = tool_args.clone();
    // A verb the page calls while an agent drives it (tile_act's generic actions) is that
    // agent's: its events say so. The gate it passed is the page's own, so a `confirm: always`
    // verb asked the person first.
    let driver = app
        .try_state::<Arc<crate::apps::drive::Driving>>()
        .and_then(|d| d.driver_of(&frame.frame_id, crate::records::notes::now_millis()));
    let event = |phase: &str| {
        crate::apps::drive::attributed(
            crate::apps::verbs::verb_event(
                &tile.app,
                &verb,
                &names,
                why.as_deref(),
                phase,
                crate::records::notes::now_millis(),
            ),
            driver.as_ref(),
        )
    };
    if let (Some(hold), Some(holds)) = (decl.hold().filter(|_| decl.confirms()), holds(&app)) {
        crate::apps::actions::emit_action_event(&app, event("held"));
        let cancelled = holds.start(&frame.frame_id, &verb);
        tokio::select! {
            _ = tokio::time::sleep(hold) => holds.finish(&frame.frame_id, &verb),
            _ = cancelled => {
                let ended = crate::apps::verbs::with_result(event("cancelled"), "cancelled");
                if driver.is_some() {
                    log::info!(target: "dashboard-action", "{}", ended);
                }
                crate::apps::actions::emit_action_event(&app, ended);
                return Ok(json!({"status": "cancelled"}));
            }
        }
    }
    let server = tile.manifest.server.clone().unwrap_or_default();
    let caller = crate::mcp::hub::Caller::AppVerb {
        app: tile.app.clone(),
        verb: verb.clone(),
        server: server.clone(),
        tool: tool.clone(),
    };
    let call_args = Value::Object(tool_args);
    let result = match super::mcp_call::frame_hub(&app, &frame).await {
        Ok(hub) => {
            mcp_call::hub_op(
                &hub,
                &caller,
                &server,
                HubOp::Call {
                    tool: &tool,
                    args: &call_args,
                },
            )
            .await
        }
        Err(error) => Err(error),
    };
    let ended = crate::apps::verbs::with_result(
        event(if result.is_ok() { "sent" } else { "failed" }),
        crate::apps::verbs::call_result(&result),
    );
    if driver.is_some() {
        log::info!(target: "dashboard-action", "{}", ended);
    }
    crate::apps::actions::emit_action_event(&app, ended);
    Ok(match result {
        Ok(answer) => json!({"status": "ok", "result": answer}),
        Err(error) => error.to_value(),
    })
}

/// `app.cancel(verb)`: ends this tile's held call of `verb`, which then answers `cancelled`.
#[tauri::command]
pub async fn app_cancel<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    verb: String,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let (frame, _) = match tile_frame(&app, frame_id.as_deref(), "app.cancel") {
        Ok(found) => found,
        Err(refusal) => return Ok(refusal),
    };
    let cancelled = holds(&app).is_some_and(|h| h.cancel(&frame.frame_id, &verb));
    Ok(json!({"status": "ok", "cancelled": cancelled}))
}

/// `app.settings()`: this tile instance's effective settings (`crate::apps::settings`).
#[tauri::command]
pub async fn app_settings<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let (frame, tile) = match tile_frame(&app, frame_id.as_deref(), "app.settings") {
        Ok(found) => found,
        Err(refusal) => return Ok(refusal),
    };
    let instance = crate::apps::settings::Instance {
        frame: &frame,
        tile: &tile,
    };
    Ok(match instance.read(&app).await {
        Ok(settings) => json!({"status": "ok", "settings": settings}),
        Err(message) => json!({"status": "error", "error": "unavailable", "message": message}),
    })
}

/// `app.setSettings(patch)`: changes this instance's settings; every open frame of it hears
/// the change through `onSettings`.
#[tauri::command]
pub async fn app_set_settings<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    patch: Value,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let (frame, tile) = match tile_frame(&app, frame_id.as_deref(), "app.setSettings") {
        Ok(found) => found,
        Err(refusal) => return Ok(refusal),
    };
    let instance = crate::apps::settings::Instance {
        frame: &frame,
        tile: &tile,
    };
    Ok(match instance.change(&app, &patch).await {
        Ok(settings) => json!({"status": "ok", "settings": settings}),
        Err(message) => json!({"status": "error", "error": "invalid-settings", "message": message}),
    })
}

/// The servers an app tile reads: today the manifest's one `server`.
fn sources(tile: &AppTile) -> Vec<String> {
    Iterator::collect(Option::into_iter(Option::clone(&tile.manifest.server)))
}

/// `app.sources()`: each of the tile's sources with its sign-in state, as its last call or login
/// showed it (`signed-in`, `needs-sign-in` or `unknown`), so a tile knows which one to offer
/// Sign in again for. Reading it never connects a server.
#[tauri::command]
pub async fn app_sources<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let (frame, tile) = match tile_frame(&app, frame_id.as_deref(), "app.sources") {
        Ok(found) => found,
        Err(refusal) => return Ok(refusal),
    };
    let hub: Arc<crate::mcp::hub::Hub> = match super::mcp_call::frame_hub(&app, &frame).await {
        Ok(hub) => hub,
        Err(error) => return Ok(McpCallError::to_value(&error)),
    };
    let mut rows: Vec<Value> = Vec::new();
    for server in sources(&tile) {
        let seen = crate::mcp::hub::Hub::sign_in_state(&hub, &server);
        let state = Option::map_or(seen, "unknown", |(state, _)| {
            crate::mcp::hub::SignInState::as_str(state)
        });
        let checked_at = Option::map(seen, |(_, at)| at);
        Vec::push(
            &mut rows,
            json!({"server": server, "signIn": {"state": state, "checkedAt": checked_at}}),
        );
    }
    Ok(json!({"status": "ok", "sources": rows}))
}

/// `app.signIn({server?})`: signs the person in again to one of the tile's sources, after a
/// read or verb answered `needs-login` (which names its `server`). With no server it is the
/// tile's only source; a tile with several must name one. A server the hub logs in to (OAuth) opens the sign-in page and waits
/// for the person (`signedIn: true`); a server that runs its own sign-in (its hub entry's
/// `sign_in`) has it started and opens the browser itself (`started: true`), and the tile tries
/// its read again once the person finishes there.
#[tauri::command]
pub async fn app_sign_in<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    server: Option<String>,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let (frame, tile) = match tile_frame(&app, frame_id.as_deref(), "app.signIn") {
        Ok(found) => found,
        Err(refusal) => return Ok(refusal),
    };
    let own: Vec<String> = sources(&tile);
    let server: String = match server {
        Some(named) if <[String]>::contains(&own, &named) => named,
        Some(named) => {
            return Ok(refusal(
                "unknown-source",
                format!("{named} is not one of this tile's sources"),
            ))
        }
        None if Vec::len(&own) == 1 => String::clone(&own[0]),
        None => {
            return Ok(refusal(
                "which-source",
                String::from("this tile reads several sources: name the server to sign in to"),
            ))
        }
    };
    let hub: Arc<crate::mcp::hub::Hub> = match super::mcp_call::frame_hub(&app, &frame).await {
        Ok(hub) => hub,
        Err(error) => return Ok(McpCallError::to_value(&error)),
    };
    let failed =
        |error: crate::mcp::hub::LoginError| refusal("sign-in-failed", String::from(error.0));
    if let Some(started) = crate::mcp::hub::Hub::own_sign_in(&hub, &server).await {
        return Ok(match started {
            Ok(_) => json!({"status": "ok", "started": true, "signedIn": false}),
            Err(error) => failed(error),
        });
    }
    Ok(match crate::mcp::hub::Hub::login(&hub, &server).await {
        Ok(_) => json!({"status": "ok", "started": true, "signedIn": true}),
        Err(error) => failed(error),
    })
}
