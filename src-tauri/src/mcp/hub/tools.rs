// SPDX-License-Identifier: MIT
//! The `mcp_list`, `mcp_status` and `mcp_login` tool bodies. Their descriptions are fixed text in handler.rs:
//! tool descriptions stay stable for a session so the prompt cache holds.
use super::{Hub, ServerInfo};
use rmcp::schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Value};

/// `mcp_status` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct McpStatusParams {
    /// A server id from mcp_list.
    pub id: String,
}

/// `mcp_login` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct McpLoginParams {
    /// A server id from mcp_list whose `auth` is `oauth`.
    pub id: String,
}

/// The active team's hub, over the `config/mcp-servers.yml` of its context repo.
pub(crate) async fn active_hub(
    ctx: crate::commands::route_to_context::ActiveContext,
) -> Result<std::sync::Arc<Hub>, String> {
    crate::commands::await_blocking("mcp hub config file", move || {
        let team = ctx.team_name.clone().ok_or("no active team selected")?;
        let principal = ctx.principal();
        let org_root = crate::context_repo::path_to_org_root(
            &ctx.codesense_home,
            &principal,
            &ctx.org_slug,
        )?;
        let dir = crate::routines::service::config_dir_of(
            &ctx.codesense_home,
            &principal,
            &ctx.org_slug,
            &org_root,
            &team,
        )
        .map_err(|e| e.to_string())?;
        Ok::<_, String>(Hub::shared(dir.join("mcp-servers.yml")))
    })
    .await
}

fn row(info: &ServerInfo) -> Value {
    json!({
        "id": info.id,
        "name": info.name,
        "url": info.url,
        "auth": info.auth.as_str(),
        "status": info.status.to_string(),
    })
}

pub(crate) async fn list(hub: &Hub) -> Value {
    match hub.servers().await {
        Ok(servers) => json!({"status": "ok", "result": {"servers": servers.iter().map(row).collect::<Vec<_>>()}}),
        Err(message) => json!({"status": "error", "message": message}),
    }
}

pub(crate) async fn status(hub: &Hub, id: &str) -> Value {
    match hub.status(id).await {
        Some(info) => json!({"status": "ok", "result": row(&info)}),
        None => json!({"status": "error", "message": "unknown server id; see mcp_list"}),
    }
}

pub(crate) async fn login(hub: &Hub, id: &str) -> Value {
    match hub.login(id).await {
        Ok(info) => json!({"status": "ok", "result": row(&info)}),
        Err(reason) => json!({"status": "error", "message": format!("login failed: {}", reason.0)}),
    }
}
