// SPDX-License-Identifier: MIT
//! The host side of the page verbs `mcp.tools` and `mcp.call`. The page bridge calls these after
//! admission. Each re-checks the frame's `mcp:call:<server>` grant, so a call from a frame
//! that lacks it answers `not-granted` and runs nothing. A reply is the verb's result, or an
//! `McpCallError` value (`{status:"error", error, message}`): a refusal is an answer, not a
//! command failure.
//!
//! `codesense` calls never come here: the bridge runs the twinned page verb itself.
use crate::verbs::mcp_call::{self, HubOp};
use crate::verbs::mcp_call_error::McpCallError;
use serde_json::{json, Value};
use tauri::Manager;

/// The frame, when it holds the grant for `server`; the error value to answer with when not.
fn granted_frame<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    frame_id: Option<&str>,
    verb: &str,
    args: &Value,
) -> Result<crate::dashboard_stream::frame::FrameRecord, Value> {
    let frame = frame_id
        .and_then(|id| {
            app.try_state::<std::sync::Arc<crate::dashboard_stream::frame::FrameStore>>()
                .and_then(|store| store.by_id(id))
        })
        .ok_or_else(|| McpCallError::NotGranted.to_value())?;
    crate::verbs::check_frame_capability(&frame, verb, args)
        .map_err(|_| McpCallError::NotGranted.to_value())?;
    Ok(frame)
}

/// The hub of the team the frame is bound to.
async fn frame_hub<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    frame: &crate::dashboard_stream::frame::FrameRecord,
) -> Result<std::sync::Arc<crate::mcp::hub::Hub>, McpCallError> {
    let upstream = |message: String| McpCallError::Upstream { message };
    let team = frame
        .grant
        .team
        .as_ref()
        .ok_or_else(|| upstream("this page has no team to hold MCP servers".into()))?;
    let (home, user_id) = super::route_to_context::resolve_ambient(app)
        .await
        .map_err(upstream)?;
    let ctx = super::route_to_context::ActiveContext::for_team(
        home,
        user_id,
        team.org.clone(),
        team.team.clone(),
    );
    crate::mcp::hub::tools::active_hub(ctx)
        .await
        .map_err(upstream)
}

async fn run<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    frame_id: Option<String>,
    verb: &str,
    args: Value,
    op: HubOp<'_>,
) -> Result<Value, String> {
    let server = args["server"].as_str().unwrap_or_default().to_owned();
    let frame = match granted_frame(&app, frame_id.as_deref(), verb, &args) {
        Ok(frame) => frame,
        Err(refusal) => return Ok(refusal),
    };
    if server == mcp_call::IN_PROCESS {
        return Err("codesense calls run in the page bridge".into());
    }
    let result = match frame_hub(&app, &frame).await {
        Ok(hub) => {
            let caller = crate::mcp::hub::Caller::Tile {
                dashboard: frame.grant.dashboard.clone(),
                grants: frame.effective_grant.clone(),
            };
            mcp_call::hub_op(&hub, &caller, &server, op).await
        }
        Err(error) => Err(error),
    };
    Ok(result.unwrap_or_else(|error| error.to_value()))
}

/// `mcp.tools(server)` for a hub server.
#[tauri::command]
pub async fn mcp_tools<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    server: String,
    frame_id: Option<String>,
) -> Result<Value, String> {
    run(
        app,
        frame_id,
        "mcp.tools",
        json!({"server": server}),
        HubOp::Tools,
    )
    .await
}

/// `mcp.call(server, tool, args)` for a hub server.
#[tauri::command]
pub async fn mcp_call<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    server: String,
    tool: String,
    args: Option<Value>,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let args = args.unwrap_or_else(|| json!({}));
    run(
        app,
        frame_id,
        "mcp.call",
        json!({"server": server, "tool": tool}),
        HubOp::Call {
            tool: &tool,
            args: &args,
        },
    )
    .await
}

/// `mcp.tools("codesense")`: the tools a page may call in-process, with their descriptions.
#[tauri::command]
pub async fn mcp_in_process_tools<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    frame_id: Option<String>,
) -> Result<Value, String> {
    let args = json!({"server": mcp_call::IN_PROCESS});
    Ok(
        match granted_frame(&app, frame_id.as_deref(), "mcp.tools", &args) {
            Ok(_) => mcp_call::in_process_tools(),
            Err(refusal) => refusal,
        },
    )
}
