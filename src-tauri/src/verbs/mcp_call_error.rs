// SPDX-License-Identifier: MIT
//! The typed errors of the page verbs that call an MCP tool (`mcp.tools`, `mcp.call`).
//! A frame gets `{status:"error", error, message}` with a kebab-case `error` code, plus
//! `server` for `needs-login`. No variant carries a credential, and the text of each fixed
//! variant names none; `Upstream` passes on the server's own message.
use serde_json::{json, Value};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum McpCallError {
    /// The frame does not hold `mcp:call:<server>` for the server it named.
    NotGranted,
    /// No such server is configured.
    UnknownServer,
    /// The server has no credential yet; the person signs in through `mcp_login`.
    NeedsLogin { server: String },
    /// The tool is not one this page may call; `reason` says what to change.
    ToolRefused { reason: String },
    /// The server answered with an error.
    Upstream { message: String },
    /// The server did not answer within the call's bound.
    Timeout,
}

impl McpCallError {
    /// The code a frame sees.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotGranted => "not-granted",
            Self::UnknownServer => "unknown-server",
            Self::NeedsLogin { .. } => "needs-login",
            Self::ToolRefused { .. } => "tool-refused",
            Self::Upstream { .. } => "upstream",
            Self::Timeout => "timeout",
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::NotGranted => "This page does not hold mcp:call for that server: declare it in \
                                 the page's codesense:capabilities meta. Messages and published \
                                 dashboards never hold it."
                .into(),
            Self::UnknownServer => "No MCP server has that id in this team: add it to the \
                                    team's config/mcp-servers.yml, or check the id with mcp_list."
                .into(),
            Self::NeedsLogin { server } => {
                format!("The {server} server needs a sign-in first: sign in with mcp_login, then reload this page.")
            }
            Self::ToolRefused { reason } => reason.clone(),
            Self::Upstream { message } => message.clone(),
            Self::Timeout => "The server did not answer in time; try again shortly.".into(),
        }
    }

    /// The frame's error result: `{status:"error", error, message}`, plus `server` when the
    /// error names one.
    pub fn to_value(&self) -> Value {
        let mut value = json!({
            "status": "error",
            "error": self.code(),
            "message": self.message(),
        });
        if let Self::NeedsLogin { server } = self {
            value["server"] = json!(server);
        }
        value
    }
}

impl From<crate::mcp::hub::CallError> for McpCallError {
    fn from(error: crate::mcp::hub::CallError) -> Self {
        use crate::mcp::hub::CallError;
        match error {
            CallError::NotGranted => Self::NotGranted,
            CallError::UnknownServer => Self::UnknownServer,
            CallError::NeedsLogin { server } => Self::NeedsLogin { server },
            // Pages have no code of their own for it: the person approves on this Mac.
            CallError::NeedsApproval { server } => Self::Upstream {
                message: format!(
                    "{server} runs a command nobody has approved on this Mac yet; approve it \
                     with mcp_approve, then reload this page."
                ),
            },
            CallError::ToolRefused { reason } => Self::ToolRefused { reason },
            CallError::Upstream(message) => Self::Upstream { message },
            CallError::Timeout => Self::Timeout,
        }
    }
}

impl std::fmt::Display for McpCallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}
impl std::error::Error for McpCallError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_error_serialises_with_its_wire_code() {
        let cases = [
            (McpCallError::NotGranted, "not-granted"),
            (McpCallError::UnknownServer, "unknown-server"),
            (
                McpCallError::NeedsLogin {
                    server: "gmail".into(),
                },
                "needs-login",
            ),
            (
                McpCallError::ToolRefused {
                    reason: "add it to read_tools".into(),
                },
                "tool-refused",
            ),
            (
                McpCallError::Upstream {
                    message: "boom".into(),
                },
                "upstream",
            ),
            (McpCallError::Timeout, "timeout"),
        ];
        for (error, code) in cases {
            let value = error.to_value();
            assert_eq!(value["status"], "error");
            assert_eq!(value["error"], code);
            assert_eq!(value["message"], error.message());
            assert_eq!(error.code(), code);
        }
    }

    #[test]
    fn needs_login_names_the_server_and_upstream_carries_the_message() {
        let login = McpCallError::NeedsLogin {
            server: "gmail".into(),
        }
        .to_value();
        assert_eq!(login["server"], "gmail");
        assert!(login["message"].as_str().unwrap().contains("gmail"));
        let upstream = McpCallError::Upstream {
            message: "quota exceeded".into(),
        }
        .to_value();
        assert_eq!(upstream["message"], "quota exceeded");
        assert!(upstream.get("server").is_none());
        assert!(McpCallError::Timeout.to_value().get("server").is_none());
    }

    #[test]
    fn each_hub_call_error_maps_to_the_frame_error_with_the_same_code() {
        use crate::mcp::hub::CallError;
        let cases = [
            CallError::NotGranted,
            CallError::UnknownServer,
            CallError::NeedsLogin {
                server: "gmail".into(),
            },
            CallError::ToolRefused {
                reason: "not read-only".into(),
            },
            CallError::Upstream("quota exceeded".into()),
            CallError::Timeout,
        ];
        for error in cases {
            let code = error.code();
            assert_eq!(McpCallError::from(error).code(), code);
        }
        assert_eq!(
            McpCallError::from(CallError::NeedsLogin {
                server: "gmail".into()
            }),
            McpCallError::NeedsLogin {
                server: "gmail".into()
            }
        );
        assert_eq!(
            McpCallError::from(CallError::Upstream("quota exceeded".into())),
            McpCallError::Upstream {
                message: "quota exceeded".into()
            }
        );
    }
}
