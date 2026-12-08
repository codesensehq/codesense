// SPDX-License-Identifier: MIT
//! One long-lived rmcp client connection to one HTTP server, over the relay's bounded client.
use super::list::Source;
use crate::commands::credential_store::Secret;
use crate::mcp::local_mcp_relay::{http::BoundedHttp, Failures};
use rmcp::{
    service::RunningService,
    transport::{
        common::client_side_sse::NeverRetry,
        streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport,
    },
    RoleClient, ServiceExt,
};
use std::{sync::Arc, time::Duration};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const DEADLINE: Duration = Duration::from_secs(30);

/// Why a connection could not be opened. Reasons are fixed words: a URL, a header or a server's
/// own text could carry a secret, so none is passed on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ConnectError {
    NeedsLogin,
    Error(String),
}

pub(crate) struct Connection {
    service: RunningService<RoleClient, ()>,
    failures: Failures,
    /// The token this connection was opened with, to tell when a new login replaces it.
    pub(super) token: Option<Secret>,
}

impl Connection {
    pub(crate) async fn open(source: &Source, token: Option<Secret>) -> Result<Self, ConnectError> {
        let Source::Http { url } = source else {
            return Err(ConnectError::Error("stdio comes in a later slice".into()));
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
            }),
            _ if rejected(&failures) => Err(ConnectError::NeedsLogin),
            Ok(Err(_)) => Err(ConnectError::Error("could not connect".into())),
            Err(_) => Err(ConnectError::Error("server did not answer in time".into())),
        }
    }

    /// How many tools the server lists.
    pub(crate) async fn tool_count(&self) -> Result<usize, ConnectError> {
        match tokio::time::timeout(DEADLINE, self.service.peer().list_all_tools()).await {
            Ok(Ok(tools)) => Ok(tools.len()),
            _ if rejected(&self.failures) => Err(ConnectError::NeedsLogin),
            Ok(Err(_)) | Err(_) => Err(ConnectError::Error("could not list tools".into())),
        }
    }

    pub(crate) fn peer(&self) -> rmcp::service::Peer<RoleClient> {
        self.service.peer().clone()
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
