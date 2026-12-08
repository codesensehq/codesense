// SPDX-License-Identifier: MIT
//! The bodies of the page verbs `mcp.tools` and `mcp.call`. A frame names a `server` and, for a
//! call, a `tool` and its `args`. Admission has already checked the `mcp:call:<server>` grant
//! (`VerbSpec::required_capability`); this module decides what the call may reach.
//!
//! - `codesense` is the app's own MCP, dispatched in-process. Only a read-class tool that is the
//!   twin of a page verb is allowed, and it runs as that page verb, so it answers exactly what
//!   the verb does under the same frame. Any other tool is refused `tool-refused`.
//! - Any other id is a hub server. Its call goes through ONE private function, [`dispatch_hub`].
//!
//! Results are `{content, structuredContent?, isError}`. Errors are [`McpCallError`]s.
#![allow(dead_code)] // Called from the verb's host entry once it is wired.

use super::mcp_call_error::McpCallError;
use super::{builtin_registry, Class};
use crate::mcp::hub::{Hub, Status};
use serde_json::{json, Value};
use std::future::Future;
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

/// The `{content, structuredContent, isError}` result of a call that succeeded with `value`.
pub fn tool_result(value: Value) -> Value {
    let text = match &value {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let mut result = json!({"content": [{"type": "text", "text": text}], "isError": false});
    if value.is_object() {
        result["structuredContent"] = value;
    }
    result
}

/// A call to a `codesense` tool: runs the twinned read verb with `run(verb, args)` and wraps what
/// it returns. A verb that fails is a tool result with `isError`, as an MCP tool's failure is.
pub async fn call_in_process<F, Fut>(tool: &str, args: Value, run: F) -> Result<Value, McpCallError>
where
    F: FnOnce(&'static str, Value) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let verb = in_process_verb(tool).ok_or(McpCallError::ToolRefused)?;
    Ok(match run(verb, args).await {
        Ok(value) => tool_result(value),
        Err(message) => json!({"content": [{"type": "text", "text": message}], "isError": true}),
    })
}

/// `mcp.tools("codesense")`: the tools a page may call in-process, as `{name, description,
/// inputSchema, readOnly}` rows, from the registry's read-class twins.
pub fn in_process_tools() -> Value {
    let mut names: Vec<&str> = builtin_registry()
        .all()
        .filter(|v| in_process_target(v))
        .filter_map(|v| v.mcp_twin.as_deref())
        .collect();
    names.sort_unstable();
    names.dedup();
    json!({"tools": names.into_iter().map(|name| json!({
        "name": name,
        "description": "",
        "inputSchema": {"type": "object"},
        "readOnly": true,
    })).collect::<Vec<_>>()})
}

/// The one door to a hub server.
///
/// TODO(hub::call): swap this body for
/// `hub::call(Caller::Tile { dashboard, grants }, server, tool, args)` when the hub's call
/// slice lands. The access checks (token, login, `read_only`, allow/deny, the readOnlyHint
/// default) belong there, so nothing here opens `Hub::connection` or calls a tool itself.
/// Until then a known, logged-in server answers `upstream`: no call is made.
pub(crate) async fn dispatch_hub(
    hub: &Hub,
    _dashboard: &str,
    server: &str,
    _op: HubOp<'_>,
) -> Result<Value, McpCallError> {
    match hub.status(server).await {
        None => Err(McpCallError::UnknownServer),
        Some(info) if info.status == Status::NeedsLogin => Err(McpCallError::NeedsLogin {
            server: server.to_owned(),
        }),
        Some(_) => Err(McpCallError::Upstream {
            message: "calls to this server are not available yet".into(),
        }),
    }
}

/// `mcp.call`: one call, bounded by [`TIMEOUT`].
pub(crate) async fn call<F, Fut>(
    hub: &Hub,
    dashboard: &str,
    server: &str,
    tool: &str,
    args: Value,
    run_verb: F,
) -> Result<Value, McpCallError>
where
    F: FnOnce(&'static str, Value) -> Fut,
    Fut: Future<Output = Result<Value, String>>,
{
    let work = async {
        if server == IN_PROCESS {
            call_in_process(tool, args.clone(), run_verb).await
        } else {
            dispatch_hub(hub, dashboard, server, HubOp::Call { tool, args: &args }).await
        }
    };
    tokio::time::timeout(TIMEOUT, work)
        .await
        .unwrap_or(Err(McpCallError::Timeout))
}

/// `mcp.tools`: the server's tools, bounded by [`TIMEOUT`].
pub(crate) async fn tools(hub: &Hub, dashboard: &str, server: &str) -> Result<Value, McpCallError> {
    let work = async {
        if server == IN_PROCESS {
            Ok(in_process_tools())
        } else {
            dispatch_hub(hub, dashboard, server, HubOp::Tools).await
        }
    };
    tokio::time::timeout(TIMEOUT, work)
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

    #[tokio::test]
    async fn a_refused_tool_never_runs_a_verb() {
        let ran = std::cell::Cell::new(false);
        let out = call_in_process("send_to_session", json!({}), |_, _| async {
            ran.set(true);
            Ok(json!({}))
        })
        .await;
        assert_eq!(out, Err(McpCallError::ToolRefused));
        assert!(!ran.get());
    }

    #[tokio::test]
    async fn a_twinned_read_tool_returns_its_verbs_result_in_the_passthrough_shape() {
        let out = call_in_process("list_sessions", json!({}), |verb, args| async move {
            assert_eq!((verb, args), ("sessions", json!({})));
            Ok(json!({"rows": []}))
        })
        .await
        .unwrap();
        assert_eq!(out["isError"], false);
        assert_eq!(out["structuredContent"], json!({"rows": []}));
        assert_eq!(out["content"][0]["type"], "text");
        let failed = call_in_process("list_sessions", json!({}), |_, _| async {
            Err("boom".to_owned())
        })
        .await
        .unwrap();
        assert_eq!(failed["isError"], true);
        assert!(failed.get("structuredContent").is_none());
    }

    #[test]
    fn the_in_process_tool_list_names_only_read_twins() {
        let list = in_process_tools();
        let names: Vec<&str> = list["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert!(names.contains(&"list_sessions"));
        assert!(!names.contains(&"send_to_session"));
        assert!(!names.contains(&"codesense_call_tool"));
        assert!(!names.contains(&"command_run"));
    }
}
