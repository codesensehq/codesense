// SPDX-License-Identifier: MIT
//! The Rust side of the page verbs `mcp.tools` and `mcp.call`. A frame names a `server` and, for
//! a call, a `tool` and its `args`. Admission has already checked the `mcp:call:<server>` grant
//! (`VerbSpec::required_capability`); this module decides what the call may reach.
//!
//! - `codesense` is the app's own MCP, served in-process. Only a read-class tool that is the
//!   twin of a page verb is allowed ([`in_process_verb`]), and it runs as that page verb, so it
//!   answers exactly what the verb does under the same frame. The page bridge runs it (page verbs
//!   live there), through the same admission as a direct call of that verb; the bridge's
//!   `mcp-call.ts` carries the same rule, and a test keeps the two in step. Rust lists those
//!   tools with their descriptions ([`in_process_tools`]).
//! - Any other id is a hub server. Its call goes through ONE function, [`dispatch_hub`], which
//!   calls the hub as a tile ([`Caller::Tile`] with the frame's grants), so a page reaches only
//!   the read-only tools of a server it is granted.
//!
//! Errors are [`McpCallError`]s.

use super::mcp_call_error::McpCallError;
use super::{builtin_registry, Class};
use crate::mcp::hub::{Caller, Hub};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::Duration;

/// The bound on one call, from the frame's side.
pub const TIMEOUT: Duration = Duration::from_secs(30);
/// The server id of the app's own MCP, served in-process.
pub const IN_PROCESS: &str = "codesense";

/// What a hub-backed call asks for.
pub enum HubOp<'a> {
    Tools,
    Call { tool: &'a str, args: &'a Value },
}

/// Whether `verb` is a page verb a `codesense` tool may run as: read-class, not one of the
/// `mcp.*` verbs themselves, and not `commands.run`, which is read-class but runs a command.
fn in_process_target(verb: &super::VerbSpec) -> bool {
    verb.class == Class::Read && !verb.name.starts_with("mcp.") && verb.grant != "commands:run"
}

/// The page verb a `codesense` tool runs as: the registered verb that passes
/// [`in_process_target`] and whose MCP twin is `tool`. `describe_setup` twins two verbs; the
/// first by name (`setup`) wins.
pub fn in_process_verb(tool: &str) -> Option<&'static str> {
    builtin_registry()
        .all()
        .find(|v| in_process_target(v) && v.mcp_twin.as_deref() == Some(tool))
        .map(|v| v.name.as_str())
}

/// `mcp.tools("codesense")`: the tools a page may call in-process, as `{name, description,
/// inputSchema, readOnly}` rows, from the same tool list `codesense_search_tools` reads.
pub fn in_process_tools() -> Value {
    static SERVED: OnceLock<BTreeMap<String, Value>> = OnceLock::new();
    let served = SERVED.get_or_init(|| {
        crate::mcp::handler::CodesenseHandler::served_tool_router()
            .list_all()
            .into_iter()
            .map(|tool| {
                let row = json!({
                    "name": tool.name,
                    "description": tool.description.as_deref().unwrap_or(""),
                    "inputSchema": Value::Object((*tool.input_schema).clone()),
                    "readOnly": true,
                });
                (tool.name.to_string(), row)
            })
            .collect()
    });
    let mut names: Vec<&str> = builtin_registry()
        .all()
        .filter(|v| in_process_target(v))
        .filter_map(|v| v.mcp_twin.as_deref())
        .collect();
    names.sort_unstable();
    names.dedup();
    json!({"tools": names.into_iter().filter_map(|name| served.get(name)).collect::<Vec<_>>()})
}

/// The one door to a hub server: [`Hub::tools`] and [`Hub::call`] as the tile `caller`, so the
/// hub decides access (the `mcp:call:<server>` grant, read-only tools only), the login and its
/// refresh. Nothing here opens `Hub::connection` or calls a tool itself.
///
/// `mcp.tools` answers `{tools:[{name, description, inputSchema, readOnly}]}`, only the tools
/// the caller may call; `mcp.call` answers the server's `CallToolResult` as JSON, the shape
/// `codesense_call_tool` returns to an agent.
pub(crate) async fn dispatch_hub(
    hub: &Hub,
    caller: &Caller,
    server: &str,
    op: HubOp<'_>,
) -> Result<Value, McpCallError> {
    match op {
        HubOp::Tools => {
            let tools = hub.tools(caller, server).await?;
            let rows: Vec<Value> = tools
                .iter()
                .filter(|tool| hub.admit(caller, server, Some(tool)).is_ok())
                .map(|tool| {
                    json!({
                        "name": tool.name,
                        "description": tool.description.as_deref().unwrap_or(""),
                        "inputSchema": Value::Object((*tool.input_schema).clone()),
                        "readOnly": true,
                    })
                })
                .collect();
            Ok(json!({ "tools": rows }))
        }
        HubOp::Call { tool, args } => {
            let args = match args {
                Value::Object(map) => map.clone(),
                Value::Null => serde_json::Map::new(),
                _ => {
                    return Err(McpCallError::Upstream {
                        message: "the arguments must be a JSON object".into(),
                    })
                }
            };
            let result = hub.call(caller, server, tool, args).await?;
            serde_json::to_value(&result).map_err(|_| McpCallError::Upstream {
                message: "the server's result could not be read".into(),
            })
        }
    }
}

/// A hub server's `mcp.call` or `mcp.tools`, bounded by [`TIMEOUT`].
pub(crate) async fn hub_op(
    hub: &Hub,
    caller: &Caller,
    server: &str,
    op: HubOp<'_>,
) -> Result<Value, McpCallError> {
    tokio::time::timeout(TIMEOUT, dispatch_hub(hub, caller, server, op))
        .await
        .unwrap_or(Err(McpCallError::Timeout))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_read_class_twin_of_a_page_verb_runs_in_process() {
        // `list_sessions` twins the `sessions` read verb; a write twin and unknown names do not run.
        assert_eq!(in_process_verb("list_sessions"), Some("sessions"));
        assert_eq!(in_process_verb("send_to_session"), None);
        assert_eq!(in_process_verb("delete_content_file"), None);
        assert_eq!(in_process_verb("codesense_call_tool"), None);
        assert_eq!(in_process_verb("no_such_tool"), None);
        // `commands.run` is read-class but runs a command.
        assert_eq!(in_process_verb("command_run"), None);
    }

    #[test]
    fn the_in_process_tool_list_names_only_read_twins_with_their_descriptions() {
        let list = in_process_tools();
        let rows = list["tools"].as_array().unwrap();
        let names: Vec<&str> = rows.iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert!(names.contains(&"list_sessions"));
        assert!(!names.contains(&"send_to_session"));
        assert!(!names.contains(&"codesense_call_tool"));
        assert!(!names.contains(&"command_run"));
        for row in rows {
            assert!(!row["description"].as_str().unwrap().is_empty(), "{row}");
            assert!(row["inputSchema"].is_object(), "{row}");
            assert_eq!(row["readOnly"], true);
        }
    }

    #[tokio::test]
    async fn an_unknown_hub_server_is_unknown_and_nothing_is_called() {
        let dir = tempfile::tempdir().unwrap();
        let hub = Hub::new(
            dir.path().join("mcp-servers.yml"),
            crate::mcp::hub::HubCredentials::keychain(),
        );
        let caller = Caller::Tile {
            dashboard: "board".into(),
            grants: vec!["mcp:call:nope".into()],
            team_page: false,
        };
        let args = json!({});
        assert_eq!(
            hub_op(
                &hub,
                &caller,
                "nope",
                HubOp::Call {
                    tool: "x",
                    args: &args
                }
            )
            .await,
            Err(McpCallError::UnknownServer)
        );
        assert_eq!(
            hub_op(&hub, &caller, "nope", HubOp::Tools).await,
            Err(McpCallError::UnknownServer)
        );
    }

    #[tokio::test]
    async fn a_tile_without_the_grant_is_refused_before_anything_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let hub = Hub::new(
            dir.path().join("mcp-servers.yml"),
            crate::mcp::hub::HubCredentials::keychain(),
        );
        let caller = Caller::Tile {
            dashboard: "board".into(),
            grants: vec!["mcp:call:other".into()],
            team_page: false,
        };
        assert_eq!(
            hub_op(&hub, &caller, "nope", HubOp::Tools).await,
            Err(McpCallError::NotGranted)
        );
    }

    #[tokio::test]
    async fn call_arguments_that_are_not_an_object_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let hub = Hub::new(
            dir.path().join("mcp-servers.yml"),
            crate::mcp::hub::HubCredentials::keychain(),
        );
        let caller = Caller::Tile {
            dashboard: "board".into(),
            grants: vec!["mcp:call:nope".into()],
            team_page: false,
        };
        let args = json!([1, 2]);
        assert!(matches!(
            hub_op(
                &hub,
                &caller,
                "nope",
                HubOp::Call {
                    tool: "x",
                    args: &args
                }
            )
            .await,
            Err(McpCallError::Upstream { .. })
        ));
    }
}
