// SPDX-License-Identifier: MIT
//! One long-lived rmcp client connection to one server: an HTTP server over the relay's bounded
//! client, or a command server's child process over its stdin and stdout.
use super::list::{Command, Source};
use super::stdio;
use crate::commands::credential_store::Secret;
use crate::mcp::local_mcp_relay::{http::BoundedHttp, Failures};
use rmcp::{
    model::{CallToolRequestParams, CallToolResult, JsonObject, Tool},
    service::RunningService,
    service::{Peer, ServiceError},
    transport::{
        common::client_side_sse::NeverRetry,
        streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport,
    },
    RoleClient, ServiceExt,
};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const DEADLINE: Duration = Duration::from_secs(30);

/// Why a connection could not be opened. Reasons are fixed words: a URL, a header or a server's
/// own text could carry a secret, so none is passed on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ConnectError {
    NeedsLogin,
    /// A command server the person has not approved yet; it was not started.
    NeedsApproval,
    Error(String),
}

pub(crate) struct Connection {
    service: RunningService<RoleClient, ()>,
    failures: Failures,
    /// The token this connection was opened with, to tell when a new login replaces it.
    pub(super) token: Option<Secret>,
    /// The tools the server listed last, kept for search so a search never connects.
    tools: Mutex<Vec<Tool>>,
    /// A command server's child; dropping the connection stops it.
    child: Option<stdio::Child>,
}

/// What a tool call to the server can end in, short of a result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Failed {
    /// The server answered 401: the token needs a refresh or a new login.
    Rejected,
    Timeout,
    Upstream(String),
}

/// A connection's peer, cloned out of its slot so a long call does not hold the slot.
#[derive(Clone)]
pub(crate) struct Upstream {
    peer: Peer<RoleClient>,
    failures: Failures,
}

impl Upstream {
    pub(crate) async fn call(
        &self,
        tool: &str,
        args: JsonObject,
        limit: Duration,
    ) -> Result<CallToolResult, Failed> {
        let params = CallToolRequestParams::new(tool.to_string()).with_arguments(args);
        match tokio::time::timeout(limit, self.peer.call_tool(params)).await {
            Ok(Ok(result)) => Ok(result),
            Err(_) => Err(Failed::Timeout),
            _ if rejected(&self.failures) => Err(Failed::Rejected),
            // The server's own error is passed on, like its result would be; a transport
            // error could carry a URL or a header, so it is not.
            Ok(Err(ServiceError::McpError(e))) => Err(Failed::Upstream(e.message.to_string())),
            Ok(Err(ServiceError::Timeout { .. })) => Err(Failed::Timeout),
            Ok(Err(_)) => Err(Failed::Upstream("the server did not answer".into())),
        }
    }
}

impl Connection {
    pub(crate) async fn open(source: &Source, token: Option<Secret>) -> Result<Self, ConnectError> {
        let Source::Http { url } = source else {
            return Err(ConnectError::Error("the entry has no usable url".into()));
        };
        let failures = Failures::default();
        let client = reqwest_mcp::Client::builder()
            .retry(reqwest_mcp::retry::never())
            .redirect(reqwest_mcp::redirect::Policy::none())
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .map_err(|_| ConnectError::Error("HTTP client unavailable".into()))?;
        let mut config = StreamableHttpClientTransportConfig::with_uri(url.clone())
            .reinit_on_expired_session(false);
        config.retry_config = Arc::new(NeverRetry::default());
        if let Some(token) = &token {
            config = config.auth_header(token.expose());
        }
        let transport = StreamableHttpClientTransport::with_client(
            BoundedHttp {
                client,
                valid: Arc::new(|| Box::pin(async { Ok(()) })),
                cancel: Default::default(),
                failures: failures.clone(),
                stream: Default::default(),
                owns_stream: false,
            },
            config,
        );
        let served = tokio::time::timeout(DEADLINE, ().serve(transport)).await;
        match served {
            Ok(Ok(service)) => Ok(Self {
                service,
                failures,
                token,
                tools: Mutex::default(),
                child: None,
            }),
            _ if rejected(&failures) => Err(ConnectError::NeedsLogin),
            Ok(Err(_)) => Err(ConnectError::Error("could not connect".into())),
            Err(_) => Err(ConnectError::Error("server did not answer in time".into())),
        }
    }

    /// Starts `command` and opens MCP over its stdin and stdout. A failure's reason is fixed
    /// words, or the child's last stderr line, redacted.
    pub(crate) async fn open_stdio(
        command: &Command,
        health: stdio::SharedHealth,
        idle: Duration,
        on_crash: Box<dyn FnOnce() + Send>,
    ) -> Result<Self, ConnectError> {
        let (child, stdout, stdin) =
            stdio::spawn(command, health, idle, on_crash).map_err(ConnectError::Error)?;
        let served = tokio::time::timeout(DEADLINE, ().serve((stdout, stdin))).await;
        let failed = |child: &stdio::Child, what: &str| {
            ConnectError::Error(match child.stderr.last() {
                Some(line) => format!("{what}: {line}"),
                None => what.to_string(),
            })
        };
        match served {
            Ok(Ok(service)) => Ok(Self {
                service,
                failures: Failures::default(),
                token: None,
                tools: Mutex::default(),
                child: Some(child),
            }),
            Ok(Err(_)) => {
                // Let the stderr reader catch why it ended.
                tokio::time::sleep(Duration::from_millis(100)).await;
                Err(failed(&child, "the server did not start"))
            }
            Err(_) => Err(failed(&child, "the server did not answer in time")),
        }
    }

    /// How many tools the server lists; the list is kept for [`Self::cached_tools`].
    pub(crate) async fn tool_count(&self) -> Result<usize, ConnectError> {
        match tokio::time::timeout(DEADLINE, self.service.peer().list_all_tools()).await {
            Ok(Ok(tools)) => {
                let count = tools.len();
                *self.tools.lock().unwrap_or_else(|e| e.into_inner()) = tools;
                Ok(count)
            }
            _ if rejected(&self.failures) => Err(ConnectError::NeedsLogin),
            Ok(Err(_)) | Err(_) => Err(ConnectError::Error("could not list tools".into())),
        }
    }

    pub(crate) fn peer(&self) -> rmcp::service::Peer<RoleClient> {
        self.service.peer().clone()
    }

    pub(crate) fn upstream(&self) -> Upstream {
        Upstream {
            peer: self.peer(),
            failures: self.failures.clone(),
        }
    }

    /// The tools the server listed when this connection last counted them.
    pub(crate) fn cached_tools(&self) -> Vec<Tool> {
        self.tools.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.service.is_closed()
    }
}

fn rejected(failures: &Failures) -> bool {
    failures
        .authentication_required
        .lock()
        .map(|rejected| rejected.is_some())
        .unwrap_or(false)
}
