// SPDX-License-Identifier: MIT
//! The `mcp_list`, `mcp_status`, `mcp_login` and `mcp_approve` tool bodies, and the hub side of
//! `codesense_search_tools`, `codesense_get_tool_schema` and `codesense_call_tool`, which reach a
//! hub server's tool as `<server-id>.<tool>`. Descriptions are fixed text in handler.rs: tool
//! descriptions stay stable for a session so the prompt cache holds. Hub tools never appear in
//! tools/list.
use super::{CallError, Caller, Hub, ServerInfo};
use rmcp::model::CallToolResult;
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

/// `mcp_approve` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct McpApproveParams {
    /// A server id from mcp_list whose status is `Needs approval`.
    pub id: String,
}

/// The active team's hub, over the `config/mcp-servers.yml` of its context repo.
pub(crate) async fn active_hub(
    ctx: crate::commands::route_to_context::ActiveContext,
) -> Result<std::sync::Arc<Hub>, String> {
    crate::commands::await_blocking("mcp hub config file", move || {
        let team = ctx.team_name.clone().ok_or("no active team selected")?;
        let principal = ctx.principal();
        let org_root =
            crate::context_repo::path_to_org_root(&ctx.codesense_home, &principal, &ctx.org_slug)?;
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
    let mut row = json!({
        "id": info.id,
        "name": info.name,
        "url": info.url,
        "auth": info.auth.as_str(),
        "status": info.status.to_string(),
    });
    // A command server shows what it runs, so the person knows what they approve: the command
    // line and the names of the variables it is given, never their values.
    if let Some(command) = &info.command {
        row["command"] = json!(command);
        row["env"] = json!(info.env);
    }
    row
}

pub(crate) async fn list(hub: &Hub) -> Value {
    match hub.servers().await {
        Ok(servers) => {
            json!({"status": "ok", "result": {"servers": servers.iter().map(row).collect::<Vec<_>>()}})
        }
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

pub(crate) async fn approve(hub: &Hub, id: &str) -> Value {
    match hub.approve(id).await {
        Ok(info) => json!({"status": "ok", "result": row(&info)}),
        Err(reason) => json!({"status": "error", "message": format!("approval failed: {reason}")}),
    }
}

/// `<server-id>.<tool>` split on the first `.`; `None` for a name without one (a `codesense`
/// tool: none has a `.` in its name).
pub(crate) fn split_name(name: &str) -> Option<(&str, &str)> {
    name.split_once('.')
        .filter(|(server, tool)| !server.is_empty() && !tool.is_empty())
}

/// One search hit among the connected servers' tools.
pub(crate) struct Hit {
    pub(crate) score: i32,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) server: String,
}

/// The connected servers' tools that `rank` matches, named `<server-id>.<tool>`. Reads the
/// last listed tools only, so a search never connects a server.
pub(crate) fn search(hub: &Hub, rank: impl Fn(&str, &str) -> Option<i32>) -> Vec<Hit> {
    hub.connected_tools()
        .into_iter()
        .filter_map(|(server, tool)| {
            let name = format!("{server}.{}", tool.name);
            let description = tool.description.as_deref().unwrap_or("").to_string();
            let score = rank(&name, &description)?;
            Some(Hit {
                score,
                name,
                description,
                server,
            })
        })
        .collect()
}

fn error(e: &CallError) -> Value {
    json!({"status": "error", "code": e.code(), "message": e.to_string()})
}

/// `codesense_get_tool_schema` for `<server>.<tool>`.
pub(crate) async fn schema(
    hub: &Hub,
    caller: &Caller,
    name: &str,
    server: &str,
    tool: &str,
) -> Value {
    match hub.tools(caller, server).await {
        Ok(tools) => match tools.into_iter().find(|t| t.name == tool) {
            Some(t) => json!({
                "name": name,
                "server": server,
                "description": t.description,
                "inputSchema": t.input_schema,
            }),
            None => json!({"status": "unknown", "name": name}),
        },
        Err(e) => error(&e),
    }
}

/// `codesense_call_tool` for `<server>.<tool>`: the server's result verbatim, or
/// `{status:"error", code, message}` with a [`CallError::code`].
pub(crate) async fn call(
    hub: &Hub,
    caller: &Caller,
    server: &str,
    tool: &str,
    args: serde_json::Map<String, Value>,
) -> Result<CallToolResult, Value> {
    hub.call(caller, server, tool, args)
        .await
        .map_err(|e| error(&e))
}
