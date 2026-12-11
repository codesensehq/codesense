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

/// `mcp_import` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct McpImportParams {
    /// `claude` (the default): the Claude config's servers. `agents`: the servers the active
    /// team's agents name, resolved in the Claude config.
    #[serde(default)]
    pub source: Option<String>,
    /// `true` (the default) only lists what would be imported; `false` writes `ids`.
    #[serde(default)]
    pub dry_run: Option<bool>,
    /// The ids to import, from a dry run's rows. Needed when `dry_run` is `false`.
    #[serde(default)]
    pub ids: Option<Vec<String>>,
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
        // Signed in, needs sign-in, or unknown before any call; and when that was last seen.
        "sign_in": {
            "state": Option::map_or(info.sign_in, "unknown", |(state, _)| super::SignInState::as_str(state)),
            "checked_at": Option::map(info.sign_in, |(_, at)| at),
        },
    });
    // A command server shows everything its approval covers, so the person knows what they
    // approve: the command line, the folder it runs in, and its variables as the list writes
    // them (a `$NAME` reference or a plain value), never what a reference resolves to.
    if let Some(command) = &info.command {
        row["command"] = json!(command);
        row["env"] = json!(info.env);
        row["env_as_written"] = json!(info.env_as_written);
        if let Some(cwd) = &info.cwd {
            row["cwd"] = json!(cwd);
        }
    }
    if let Some(source) = &info.imported_from {
        row["imported_from"] = json!(source);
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
    // A server that runs its own sign-in starts it and opens the browser itself.
    if let Some(started) = hub.own_sign_in(id).await {
        return match started {
            Ok((info, said)) => json!({"status": "ok", "result": row(&info), "sign_in": {
                "started": true,
                "next": "Finish signing in in the browser the server opened, then retry the call.",
                "server_said": said,
            }}),
            Err(reason) => {
                json!({"status": "error", "message": format!("sign-in failed: {}", reason.0)})
            }
        };
    }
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

/// What `mcp_import` reads from: the Claude config and, for `agents`, the server names the
/// team's agents list. Gathered by the caller, so this body is the same in tests.
pub(crate) struct ImportSource {
    pub(crate) claude: serde_json::Value,
    pub(crate) agent_servers: Vec<String>,
    /// Where a bare command is looked up.
    pub(crate) dirs: Vec<std::path::PathBuf>,
}

/// The `mcp_import` body. A dry run returns `{source, servers:[row], unresolved?}`; an apply
/// writes the chosen `ids` to the list file and returns `{written, skipped, notes}`. Never an
/// env or header value.
pub(crate) fn import(hub: &Hub, params: &McpImportParams, from: &ImportSource) -> Value {
    use super::import;
    let source = params.source.as_deref().unwrap_or("claude");
    let (found, unresolved) = match source {
        "claude" => (import::from_claude(&from.claude, &from.dirs), Vec::new()),
        "agents" => import::from_agents(&from.claude, &from.agent_servers, &from.dirs),
        _ => {
            return json!({"status": "error", "message": "source must be claude or agents"});
        }
    };
    let existing = match hub.ids() {
        Ok(ids) => ids,
        Err(message) => return json!({"status": "error", "message": message}),
    };
    if params.dry_run.unwrap_or(true) {
        let rows: Vec<Value> = found
            .iter()
            .map(|f| import::row(f, existing.contains(&f.id)))
            .collect();
        let mut result = json!({"source": source, "servers": rows});
        if !unresolved.is_empty() {
            result["unresolved"] = json!(unresolved);
        }
        return json!({"status": "ok", "result": result});
    }
    let Some(ids) = params.ids.as_ref().filter(|ids| !ids.is_empty()) else {
        return json!({"status": "error", "message": "name the ids to import; run a dry run first to see them"});
    };
    let mut entries = Vec::new();
    let (mut written, mut skipped, mut notes) = (Vec::new(), Vec::new(), Vec::new());
    for id in ids {
        let reason = match found.iter().find(|f| &f.id == id) {
            None => Some("not found in the source".to_string()),
            Some(_) if existing.contains(id) || written.contains(id) => {
                Some("already in the hub".to_string())
            }
            Some(f) => match &f.blocked {
                Some(reason) => Some(reason.clone()),
                None => {
                    let (entry, note) = import::entry(f, source);
                    entries.push(entry);
                    notes.extend(note);
                    written.push(id.clone());
                    None
                }
            },
        };
        if let Some(reason) = reason {
            skipped.push(json!({"id": id, "reason": reason}));
        }
    }
    if !entries.is_empty() {
        let text = match std::fs::read_to_string(hub.file()) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(_) => {
                return json!({"status": "error", "message": "mcp-servers.yml could not be read"})
            }
        };
        let saved = import::append(&text, &entries).and_then(|out| {
            if let Some(dir) = hub.file().parent() {
                std::fs::create_dir_all(dir).map_err(|_| "the config folder could not be made")?;
            }
            let partial = hub.file().with_extension("yml.partial");
            std::fs::write(&partial, out)
                .and_then(|()| std::fs::rename(&partial, hub.file()))
                .map_err(|_| "mcp-servers.yml could not be written".to_string())
        });
        if let Err(message) = saved {
            return json!({"status": "error", "message": message});
        }
    }
    json!({"status": "ok", "result": {
        "written": written,
        "skipped": skipped,
        "notes": notes,
        "file": "config/mcp-servers.yml",
    }})
}

/// `mcp_import` for the active team: reads the Claude config (and, for `agents`, the team's
/// agents) off the async threads, then runs [`import`].
pub(crate) async fn import_active(
    hub: std::sync::Arc<Hub>,
    ctx: crate::commands::route_to_context::ActiveContext,
    params: McpImportParams,
) -> Value {
    let done = crate::commands::await_blocking("mcp import", move || {
        let claude = match super::import::claude_config_path() {
            Some(path) => super::import::read_claude_config(&path)?,
            None => Value::Null,
        };
        let mut agent_servers = Vec::new();
        if params.source.as_deref() == Some("agents") {
            let agents = crate::agents::service::list(&ctx.codesense_home, &ctx.principal(), false)
                .map_err(|_| "the team's agents could not be read".to_string())?;
            for found in agents {
                if found.org == ctx.org_slug && ctx.team_name.as_deref() == Some(&found.team) {
                    agent_servers.extend(found.agent.mcp.servers);
                }
            }
        }
        let from = ImportSource {
            claude,
            agent_servers,
            dirs: super::import::search_dirs(),
        };
        Ok(import(&hub, &params, &from))
    })
    .await;
    done.unwrap_or_else(|message| json!({"status": "error", "message": message}))
}
