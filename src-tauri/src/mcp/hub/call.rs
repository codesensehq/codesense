// SPDX-License-Identifier: MIT
//! The one way into a hub server's tools: [`Hub::tools`] lists them and [`Hub::call`] calls one,
//! for an agent (through `codesense_call_tool`), a dashboard tile, or an app's headless sync.
//! Every call passes [`Hub::admit`] first.
use super::{connection::Failed, ConnectError, Hub, SignInState};
use rmcp::model::{CallToolResult, Tool};
use serde_json::Value;
use std::time::Duration;

/// How long one tool call may take before it ends as [`CallError::Timeout`].
pub(crate) const CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// Who is calling.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Caller {
    /// An agent, through the `codesense` MCP.
    Agent { session: String },
    /// A dashboard tile, with the grants its page declares. A page in team content
    /// (`team_page`) may call only the tools the entry lists in `read_tools`.
    Tile {
        dashboard: String,
        grants: Vec<String>,
        team_page: bool,
    },
    /// An app's headless sync (`crate::apps`), run with no agent or tile. It reaches only its
    /// own `server`, and there only a tool its manifest lists in `read_tools` that the server
    /// marks read-only or the entry lists in its own `read_tools`.
    App {
        app: String,
        server: String,
        read_tools: Vec<String>,
    },
    /// One of an app's data verbs (`crate::apps::verbs`), called by its tile after the gate. It
    /// reaches only its own `server`, and there only the one tool the verb declares, whatever
    /// the server marks: a verb exists to write.
    AppVerb {
        app: String,
        verb: String,
        server: String,
        tool: String,
    },
}

impl Caller {
    /// The session or dashboard, for the log.
    fn who(&self) -> String {
        match self {
            Self::Agent { session } => format!("agent {session}"),
            Self::Tile { dashboard, .. } => format!("tile on {dashboard}"),
            Self::App { app, .. } => format!("app:{app}"),
            Self::AppVerb { app, verb, .. } => format!("app:{app} verb {verb}"),
        }
    }
}

/// Why a call did not reach a result. Reasons never carry a token, a header or a URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CallError {
    NotGranted,
    UnknownServer,
    NeedsLogin { server: String },
    NeedsApproval { server: String },
    ToolRefused { reason: String },
    Upstream(String),
    Timeout,
}

impl CallError {
    /// A stable code for callers to match on.
    pub(crate) fn code(&self) -> &'static str {
        match self {
            Self::NotGranted => "not-granted",
            Self::UnknownServer => "unknown-server",
            Self::NeedsLogin { .. } => "needs-login",
            Self::NeedsApproval { .. } => "needs-approval",
            Self::ToolRefused { .. } => "tool-refused",
            Self::Upstream(_) => "upstream",
            Self::Timeout => "timeout",
        }
    }
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotGranted => f.write_str("this caller has no grant for the server"),
            Self::UnknownServer => f.write_str("unknown server id; see mcp_list"),
            Self::NeedsLogin { server } => write!(f, "{server} needs a login; see mcp_login"),
            Self::NeedsApproval { server } => write!(
                f,
                "{server} starts a command the person has not approved; see mcp_approve"
            ),
            Self::ToolRefused { reason } => write!(f, "the tool was refused: {reason}"),
            Self::Upstream(reason) => write!(f, "the server failed: {reason}"),
            Self::Timeout => f.write_str("the server did not answer in time"),
        }
    }
}

/// The grant a tile needs to call server `server`.
pub(crate) fn grant_for(server: &str) -> String {
    format!("mcp:call:{server}")
}

fn connect_error(server: &str, error: ConnectError) -> CallError {
    match error {
        ConnectError::NeedsLogin => CallError::NeedsLogin {
            server: server.to_string(),
        },
        ConnectError::NeedsApproval => CallError::NeedsApproval {
            server: server.to_string(),
        },
        ConnectError::Error(reason) => CallError::Upstream(reason),
    }
}

/// Whether a command server's error says it failed to import its own modules: Python's
/// "No module named …", Node's "Cannot find module …".
fn cannot_load(reason: &str) -> bool {
    [
        "No module named",
        "ModuleNotFoundError",
        "Cannot find module",
    ]
    .iter()
    .any(|said| reason.contains(said))
}

/// Whether `caller` may only read, so its call can safely be tried twice.
fn reads_only(caller: &Caller) -> bool {
    matches!(caller, Caller::Tile { .. } | Caller::App { .. })
}

/// A tool result's text parts, joined.
pub(crate) fn text_of(result: &CallToolResult) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for content in &result.content {
        if let rmcp::model::ContentBlock::Text(text) = content {
            parts.push(&text.text[..]);
        }
    }
    <[&str]>::join(&parts, "\n")
}

/// A server's own sign-in error: logged as the server said it (the person's log), passed on as
/// needs-login.
fn signs_in_again(server: &str, said: &str) -> CallError {
    let said: String = Iterator::collect(Iterator::take(str::chars(said), 300));
    log::info!("mcp hub: {server} asks to sign in again: {said}");
    CallError::NeedsLogin {
        server: server.to_string(),
    }
}

fn read_only(tool: &Tool) -> bool {
    tool.annotations
        .as_ref()
        .and_then(|a| a.read_only_hint)
        .unwrap_or(false)
}

impl Hub {
    /// Whether `caller` may use `server`, and `tool` when it is known. The one place access is
    /// decided; per-agent rules come here later. An agent may call any tool for now; a tile
    /// needs `mcp:call:<server>`. A private tile only calls tools the server marks read-only,
    /// or that the entry's `read_tools` names (many servers set no readOnlyHint). A team page
    /// only calls tools `read_tools` names: the team chose them, not the server.
    pub(crate) fn admit(
        &self,
        caller: &Caller,
        server: &str,
        tool: Option<&Tool>,
    ) -> Result<(), CallError> {
        match caller {
            Caller::Agent { .. } => Ok(()),
            Caller::Tile {
                grants, team_page, ..
            } => {
                let grant = grant_for(server);
                if !grants.iter().any(|g| *g == grant) {
                    return Err(CallError::NotGranted);
                }
                let Some(tool) = tool else { return Ok(()) };
                let listed = self.listed_read(server, &tool.name);
                if *team_page && !listed {
                    return Err(CallError::ToolRefused {
                        reason: format!(
                            "Pages in shared content can call only the tools listed in \
                             read_tools for {server}; add {} there or move the page to your \
                             Private content.",
                            tool.name
                        ),
                    });
                }
                if !listed && !read_only(tool) {
                    return Err(CallError::ToolRefused {
                        reason: format!(
                            "{} is not marked read-only by {server}; add it to read_tools \
                             for {server} in config/mcp-servers.yml if it only reads.",
                            tool.name
                        ),
                    });
                }
                Ok(())
            }
            Caller::AppVerb {
                verb,
                server: own,
                tool: declared,
                ..
            } => {
                if own != server {
                    return Err(CallError::NotGranted);
                }
                match tool {
                    Some(tool) if tool.name != *declared => Err(CallError::ToolRefused {
                        reason: format!(
                            "{verb} calls only {declared}; {} is another tool",
                            tool.name
                        ),
                    }),
                    _ => Ok(()),
                }
            }
            Caller::App {
                app,
                server: own,
                read_tools,
            } => {
                if own != server {
                    return Err(CallError::NotGranted);
                }
                let Some(tool) = tool else { return Ok(()) };
                if !read_tools.iter().any(|t| *t == tool.name) {
                    return Err(CallError::ToolRefused {
                        reason: format!(
                            "{} is not in read_tools in apps/{app}/app.yaml; an app's sync calls \
                             only the tools listed there.",
                            tool.name
                        ),
                    });
                }
                if !self.listed_read(server, &tool.name) && !read_only(tool) {
                    return Err(CallError::ToolRefused {
                        reason: format!(
                            "{} is not marked read-only by {server}; add it to read_tools for \
                             {server} in config/mcp-servers.yml if it only reads.",
                            tool.name
                        ),
                    });
                }
                Ok(())
            }
        }
    }

    /// Whether entry `server` lists `tool` in its `read_tools`.
    fn listed_read(&self, server: &str, tool: &str) -> bool {
        matches!(self.entry(server), Ok(Some(entry)) if entry.read_tools.iter().any(|t| t == tool))
    }

    /// The tools server `server` lists, connecting it when it is not connected.
    pub(crate) async fn tools(
        &self,
        caller: &Caller,
        server: &str,
    ) -> Result<Vec<Tool>, CallError> {
        self.admit(caller, server, None)?;
        let entry = self.entry(server).map_err(CallError::Upstream)?;
        let entry = entry.ok_or(CallError::UnknownServer)?;
        let (_, tools) = self
            .ready(&entry)
            .await
            .map_err(|e| connect_error(server, e))?;
        Ok(tools.to_vec())
    }

    /// Calls `tool` on server `server` with `args`. A token near its end is refreshed first; a
    /// server that answers 401 gets one refresh and one more try. One call may take
    /// [`CALL_TIMEOUT`]. A server that runs its own login (its entry's `sign_in`) and answers
    /// with one of its sign-in errors is [`CallError::NeedsLogin`]. Each answer is noted as the
    /// server's sign-in state.
    pub(crate) async fn call(
        &self,
        caller: &Caller,
        server: &str,
        tool: &str,
        args: serde_json::Map<String, Value>,
    ) -> Result<CallToolResult, CallError> {
        let result = self.call_once(caller, server, tool, args).await;
        let Ok(Some(entry)) = self.entry(server) else {
            return result;
        };
        let sign_in: Option<&super::list::SignIn> = Option::as_ref(&entry.sign_in);
        let asks =
            |said: &str| Option::is_some_and(sign_in, |s| super::list::SignIn::asked_by(s, said));
        let result = match result {
            Ok(answer) if answer.is_error == Some(true) && asks(&text_of(&answer)) => {
                Err(signs_in_again(server, &text_of(&answer)))
            }
            Err(CallError::Upstream(reason)) if asks(&reason) => {
                Err(signs_in_again(server, &reason))
            }
            other => other,
        };
        let own_sign_in = Option::is_some_and(sign_in, |s| s.tool == tool);
        match &result {
            Err(CallError::NeedsLogin { .. }) => {
                self.note_sign_in(server, SignInState::NeedsSignIn)
            }
            Ok(answer) if answer.is_error != Some(true) && !own_sign_in => {
                self.note_sign_in(server, SignInState::SignedIn)
            }
            _ => {}
        }
        result
    }

    async fn call_once(
        &self,
        caller: &Caller,
        server: &str,
        tool: &str,
        args: serde_json::Map<String, Value>,
    ) -> Result<CallToolResult, CallError> {
        self.admit(caller, server, None)?;
        let entry = self.entry(server).map_err(CallError::Upstream)?;
        let entry = entry.ok_or(CallError::UnknownServer)?;
        // Never the arguments: they may carry what the caller should not leave in a log.
        log::debug!("mcp hub: {} calls {server}.{tool}", caller.who());
        let (upstream, tools) = self
            .ready(&entry)
            .await
            .map_err(|e| connect_error(server, e))?;
        match Iterator::find(&mut tools.iter(), |t| t.name == tool) {
            Some(listed) => self.admit(caller, server, Some(listed))?,
            // An agent may still try a tool the server does not list; the server decides.
            None if matches!(
                caller,
                Caller::Tile { .. } | Caller::App { .. } | Caller::AppVerb { .. }
            ) =>
            {
                return Err(CallError::ToolRefused {
                    reason: format!(
                        "{server} has no tool named {tool}; mcp.tools lists the ones this \
                         page may call."
                    ),
                })
            }
            None => {}
        }
        let retry_args = args.clone();
        let first = upstream.call(tool, args.clone(), self.call_timeout).await;
        let result = match first {
            Err(Failed::Rejected) => {
                // The server refused the token before it ran the tool: open again, which
                // refreshes an OAuth login once, and try once more.
                self.forget(&entry.id).await;
                let (upstream, _) = self
                    .ready(&entry)
                    .await
                    .map_err(|e| connect_error(server, e))?;
                upstream.call(tool, args, self.call_timeout).await
            }
            other => other,
        };
        let hung = matches!(result, Err(Failed::Timeout)) && entry.command().is_some();
        if hung || matches!(result, Err(Failed::Rejected)) {
            // Still refused, or a child that never answered and may hang every call after it:
            // the next call opens again rather than reuse this connection.
            self.forget(&entry.id).await;
        }
        let result = match result {
            Err(Failed::Upstream(reason))
                if super::list::Entry::command(&entry).is_some() && cannot_load(&reason) =>
            {
                // The child runs but can no longer load its own code: its install changed under
                // it (a package cache cleared). It would look connected and fail every call, so
                // it is stopped and a new one started; a read is tried once more on it.
                log::warn!("mcp hub: {server} cannot load its own code; restarting it");
                self.forget(&entry.id).await;
                if !reads_only(caller) {
                    return Err(CallError::Upstream(reason));
                }
                let (upstream, _) = self
                    .ready(&entry)
                    .await
                    .map_err(|e| connect_error(server, e))?;
                upstream.call(tool, retry_args, self.call_timeout).await
            }
            other => other,
        };
        result.map_err(|failed| match failed {
            Failed::Rejected => connect_error(
                server,
                super::refused_without_login(&entry, ConnectError::NeedsLogin),
            ),
            Failed::Timeout => CallError::Timeout,
            Failed::Upstream(reason) => CallError::Upstream(reason),
        })
    }
}
