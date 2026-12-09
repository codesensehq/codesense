// SPDX-License-Identifier: MIT
//! The host side of the page verbs `mcp.tools` and `mcp.call`. The page bridge calls these after
//! admission. Each re-checks the frame's `mcp:call:<server>` grant, so a call from a frame
//! that lacks it answers `not-granted` and runs nothing. A reply is the verb's result, or an
//! `McpCallError` value (`{status:"error", error, message}`): a refusal is an answer, not a
//! command failure.
//!
//! `codesense` calls never come here: the bridge runs the twinned page verb itself.
use crate::dashboard_stream::frame::FrameTeam;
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

/// Whether the frame shows team content, which reaches only its own team's hub and, there,
/// only the tools `read_tools` names.
fn team_page(frame: &crate::dashboard_stream::frame::FrameRecord) -> bool {
    frame.kind == crate::dashboard_stream::frame::FrameCallerKind::Team
}

const NO_SERVERS_FILE: &str = "this context repo has no MCP servers file";

/// The team whose hub serves a frame: its own team, else (a Private page has none) the
/// active context repo's team, which must be in the page's org when the page knows it. A
/// team page only ever reaches its own team's hub.
fn hub_team(
    team_page: bool,
    frame_team: Option<&FrameTeam>,
    frame_org: Option<&str>,
    active: Option<FrameTeam>,
) -> Result<FrameTeam, String> {
    if let Some(team) = frame_team {
        return Ok(team.clone());
    }
    if team_page {
        return Err("this shared page has no team; open it from its team's content".into());
    }
    let active = active.ok_or_else(|| NO_SERVERS_FILE.to_owned())?;
    match frame_org {
        Some(org) if org != active.org => {
            Err("this page's org is not the active context repo's org".into())
        }
        _ => Ok(active),
    }
}

/// The hub of the team the frame is bound to, or of the active team for a Private page.
pub(crate) async fn frame_hub<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    frame: &crate::dashboard_stream::frame::FrameRecord,
) -> Result<std::sync::Arc<crate::mcp::hub::Hub>, McpCallError> {
    let upstream = |message: String| McpCallError::Upstream { message };
    let active = match frame.grant.team {
        Some(_) => None,
        None => super::route_to_context::derive_active_context(app)
            .await
            .ok()
            .and_then(|ctx| {
                Some(FrameTeam {
                    org: ctx.org_slug,
                    team: ctx.team_name?,
                })
            }),
    };
    let team = hub_team(
        team_page(frame),
        frame.grant.team.as_ref(),
        frame.records_binding.as_ref().map(|b| b.org.as_str()),
        active,
    )
    .map_err(upstream)?;
    let (home, user_id) = super::route_to_context::resolve_ambient(app)
        .await
        .map_err(upstream)?;
    let ctx = super::route_to_context::ActiveContext::for_team(home, user_id, team.org, team.team);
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
                team_page: team_page(&frame),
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

#[cfg(test)]
mod tests {
    use super::*;

    fn team(org: &str, team: &str) -> FrameTeam {
        FrameTeam {
            org: org.into(),
            team: team.into(),
        }
    }

    #[test]
    fn a_private_page_reaches_the_active_repos_hub() {
        let active = Some(team("acme", "shared"));
        assert_eq!(
            hub_team(false, None, None, active.clone()),
            Ok(team("acme", "shared"))
        );
        assert_eq!(
            hub_team(false, None, Some("acme"), active),
            Ok(team("acme", "shared"))
        );
    }

    #[test]
    fn a_team_page_keeps_its_own_team() {
        let own = team("acme", "web");
        assert_eq!(
            hub_team(
                false,
                Some(&own),
                Some("acme"),
                Some(team("other", "shared"))
            ),
            Ok(own)
        );
    }

    #[test]
    fn a_private_page_never_reaches_another_orgs_hub() {
        assert!(hub_team(false, None, Some("acme"), Some(team("other", "shared"))).is_err());
    }

    #[test]
    fn a_team_page_never_falls_back_to_the_active_team() {
        assert!(hub_team(true, None, None, Some(team("acme", "shared"))).is_err());
        let own = team("acme", "web");
        assert_eq!(
            hub_team(true, Some(&own), None, Some(team("acme", "shared"))),
            Ok(own)
        );
    }

    #[test]
    fn no_active_team_says_there_is_no_servers_file() {
        assert_eq!(
            hub_team(false, None, None, None),
            Err(NO_SERVERS_FILE.to_owned())
        );
    }
}
