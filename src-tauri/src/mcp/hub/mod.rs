// SPDX-License-Identifier: MIT
//! The MCP servers hub: the app's own, long-lived connections to the servers a team lists in
//! `config/mcp-servers.yml`, so every agent CodeSense runs can use them through the `codesense`
//! MCP. Owned by the app, not by an agent launch; free of Tauri UI types.
//!
//! The API later slices and the page verbs call:
//! - [`Hub::shared`]`(config_file)` — the app's one hub for that file, over the Keychain;
//!   [`Hub::new`]`(config_file, credentials)` — one over any store (tests).
//! - [`Hub::servers`]`() -> Result<Vec<ServerInfo>, String>` — every entry with its [`Status`].
//! - [`Hub::status`]`(id) -> Option<ServerInfo>` — one entry; `None` for an unknown id.
//! - [`Hub::connection`]`(id) -> Result<Peer, ConnectError>` — the server's rmcp peer, opened on
//!   first use and kept; a closed one is opened again.
//! - [`Hub::credentials`]`() -> &HubCredentials` — the per-server Keychain item (login writes it).
//! - [`Hub::login`]`(id)` — the OAuth login: opens the system browser, stores the token.
//! - [`Hub::tools`]`(caller, id) -> Result<Vec<Tool>, CallError>` — a server's tools.
//! - [`Hub::call`]`(caller, id, tool, args) -> Result<CallToolResult, CallError>` — one tool
//!   call, through [`Hub::admit`], within 30 s.
//! - [`Hub::connected_tools`]`()` — the tools of the servers connected now, from the last list;
//!   it never connects, so a search stays fast.
//!
//! An OAuth token within 60 s of its end is refreshed before a connection uses it, once at a time
//! per server; a server that still answers 401 gets one refresh and one more try. Only a refused
//! refresh token (`invalid_grant`) turns a server to `Needs login`; a network failure or a 5xx is
//! retried, then reported as an error.
//!
//! The list is re-read when the file changes, on the next call (no file watcher in this slice).
//! A bad entry reports its own `Error: <reason>`; the others still work. Only HTTP
//! (streamable-http) servers connect here; a `command` entry reports that stdio comes later.
//! Nothing here returns a token, a header or a full URL.
mod call;
mod connection;
mod credentials;
mod list;
mod login;
mod refresh;
#[cfg(test)]
mod tests;
pub(crate) mod tools;

pub(crate) use call::{CallError, Caller, CALL_TIMEOUT};
pub(crate) use connection::ConnectError;
pub(crate) use credentials::{CredentialKind, HubCredentials, StoredCredential};
pub(crate) use list::AuthKind;
use list::{Entry, Source};
pub(crate) use login::LoginError;

use crate::commands::credential_store::Secret;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::SystemTime,
};

/// What a server is doing, in the words people see.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Status {
    NeedsLogin,
    Connected(usize),
    Error(String),
}

impl std::fmt::Display for Status {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NeedsLogin => f.write_str("Needs login"),
            Self::Connected(tools) => write!(f, "Connected · {tools} tools"),
            Self::Error(reason) => write!(f, "Error: {reason}"),
        }
    }
}

/// One server as `mcp_list` shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ServerInfo {
    pub(crate) id: String,
    pub(crate) name: String,
    /// Without userinfo, query or fragment; `None` for a command entry.
    pub(crate) url: Option<String>,
    pub(crate) auth: AuthKind,
    pub(crate) status: Status,
}

struct Loaded {
    stamp: Option<(SystemTime, u64)>,
    entries: Result<Vec<Entry>, String>,
}

type Slot = Arc<tokio::sync::Mutex<Option<(Entry, connection::Connection)>>>;

pub(crate) struct Hub {
    file: PathBuf,
    credentials: HubCredentials,
    loaded: Mutex<Option<Loaded>>,
    slots: Mutex<HashMap<String, Slot>>,
    /// One refresh at a time per server, so a burst of calls refreshes once.
    refreshes: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    call_timeout: std::time::Duration,
}

impl Hub {
    pub(crate) fn new(file: PathBuf, credentials: HubCredentials) -> Self {
        Self {
            file,
            credentials,
            loaded: Mutex::new(None),
            slots: Mutex::new(HashMap::new()),
            refreshes: Mutex::new(HashMap::new()),
            call_timeout: CALL_TIMEOUT,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_call_timeout(mut self, limit: std::time::Duration) -> Self {
        self.call_timeout = limit;
        self
    }

    /// The app's hub for `file`, over the Keychain. One per file, so its connections are shared.
    pub(crate) fn shared(file: PathBuf) -> Arc<Self> {
        static HUBS: OnceLock<Mutex<HashMap<PathBuf, Arc<Hub>>>> = OnceLock::new();
        let mut hubs = HUBS
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        hubs.entry(file.clone())
            .or_insert_with(|| Arc::new(Self::new(file, HubCredentials::keychain())))
            .clone()
    }

    pub(crate) fn credentials(&self) -> &HubCredentials {
        &self.credentials
    }

    fn entries(&self) -> Result<Vec<Entry>, String> {
        let stamp = std::fs::metadata(&self.file)
            .ok()
            .and_then(|m| Some((m.modified().ok()?, m.len())));
        let mut loaded = self.loaded.lock().unwrap_or_else(|e| e.into_inner());
        if loaded.as_ref().map(|l| l.stamp) != Some(stamp) {
            let entries = match std::fs::read_to_string(&self.file) {
                Ok(text) => list::parse(&text),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
                Err(_) => Err("mcp-servers.yml could not be read".to_string()),
            };
            *loaded = Some(Loaded { stamp, entries });
        }
        loaded.as_ref().map(|l| l.entries.clone()).unwrap()
    }

    /// Entry `id`, `Ok(None)` when the list has none by that id.
    fn entry(&self, id: &str) -> Result<Option<Entry>, String> {
        Ok(self.entries()?.into_iter().find(|e| e.id == id))
    }

    pub(crate) async fn servers(&self) -> Result<Vec<ServerInfo>, String> {
        let entries = self.entries()?;
        Ok(futures_util::future::join_all(entries.iter().map(|e| self.info(e))).await)
    }

    pub(crate) async fn status(&self, id: &str) -> Option<ServerInfo> {
        let entry = self.entries().ok()?.into_iter().find(|e| e.id == id)?;
        Some(self.info(&entry).await)
    }

    async fn info(&self, entry: &Entry) -> ServerInfo {
        let status = match self.open(entry).await {
            Ok(tools) => Status::Connected(tools),
            Err(ConnectError::NeedsLogin) => Status::NeedsLogin,
            Err(ConnectError::Error(reason)) => Status::Error(reason),
        };
        ServerInfo {
            id: entry.id.clone(),
            name: entry.name.clone(),
            url: entry.display_url(),
            auth: entry.auth,
            status,
        }
    }

    async fn stored(&self, id: &str) -> Result<StoredCredential, ConnectError> {
        match self.credentials.read(id).await {
            Ok(Some(credential)) => Ok(credential),
            Ok(None) => Err(ConnectError::NeedsLogin),
            Err(credentials::CredentialsError::Unreadable) => {
                Err(ConnectError::Error("the stored login is unreadable".into()))
            }
            Err(credentials::CredentialsError::Store) => {
                Err(ConnectError::Error("the secret store is unavailable".into()))
            }
        }
    }

    /// The token to send, `Ok(None)` for a server that takes none. An OAuth token that is
    /// near its end, or that the server just `rejected`, is refreshed first.
    async fn token(
        &self,
        entry: &Entry,
        rejected: Option<&Secret>,
    ) -> Result<Option<Secret>, ConnectError> {
        if entry.auth == AuthKind::None {
            return Ok(None);
        }
        let mut credential = self.stored(&entry.id).await?;
        if entry.auth == AuthKind::Oauth && credential.kind == CredentialKind::Oauth {
            credential = self.fresh(entry, credential, rejected).await?;
        }
        Ok(Some(Secret::new(credential.access_token)))
    }

    /// `credential`, refreshed when it needs it. The refresh runs under the server's lock and
    /// the item is read again inside it, so a call that waited finds the new token and does not
    /// refresh a second time.
    async fn fresh(
        &self,
        entry: &Entry,
        credential: StoredCredential,
        rejected: Option<&Secret>,
    ) -> Result<StoredCredential, ConnectError> {
        let needs = |c: &StoredCredential| {
            refresh::near_expiry(c) || rejected.is_some_and(|r| r.expose() == c.access_token)
        };
        if !needs(&credential) {
            return Ok(credential);
        }
        let lock = {
            let mut locks = self.refreshes.lock().unwrap_or_else(|e| e.into_inner());
            locks.entry(entry.id.clone()).or_default().clone()
        };
        let _held = lock.lock().await;
        let current = self.stored(&entry.id).await?;
        if !needs(&current) {
            return Ok(current);
        }
        let Source::Http { url } = &entry.source else {
            return Ok(current);
        };
        match refresh::refresh(&current, url).await {
            Ok(renewed) => {
                self.credentials
                    .write(&entry.id, &renewed)
                    .await
                    .map_err(|_| ConnectError::Error("the secret store is unavailable".into()))?;
                Ok(renewed)
            }
            Err(refresh::RefreshError::LoginRequired) => Err(ConnectError::NeedsLogin),
            Err(refresh::RefreshError::Failed) => {
                Err(ConnectError::Error("could not refresh the login".into()))
            }
        }
    }

    fn slot(&self, id: &str) -> Slot {
        let mut slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        slots.entry(id.to_string()).or_default().clone()
    }

    /// Makes sure `entry` has a live connection and counts its tools. A connection that fails
    /// is dropped, so the next call opens a new one.
    async fn open(&self, entry: &Entry) -> Result<usize, ConnectError> {
        if let Source::Invalid(reason) = &entry.source {
            return Err(ConnectError::Error(reason.clone()));
        }
        let token = self.token(entry, None).await?;
        let first = self.open_with(entry, token.clone()).await;
        if let (Err(ConnectError::NeedsLogin), Some(sent)) = (&first, &token) {
            // The server refused an OAuth token: refresh once, try once more.
            if entry.auth == AuthKind::Oauth {
                let renewed = self.token(entry, Some(sent)).await?;
                return self.open_with(entry, renewed).await;
            }
        }
        first
    }

    async fn open_with(&self, entry: &Entry, token: Option<Secret>) -> Result<usize, ConnectError> {
        let slot = self.slot(&entry.id);
        let mut held = slot.lock().await;
        let stale = held.as_ref().is_some_and(|(made_from, conn)| {
            made_from != entry || conn.token != token || conn.is_closed()
        });
        if stale {
            *held = None;
        }
        if held.is_none() {
            let conn = connection::Connection::open(&entry.source, token).await?;
            *held = Some((entry.clone(), conn));
        }
        let counted = held.as_ref().unwrap().1.tool_count().await;
        if counted.is_err() {
            *held = None;
        }
        counted
    }

    pub(crate) async fn connection(
        &self,
        id: &str,
    ) -> Result<rmcp::service::Peer<rmcp::RoleClient>, ConnectError> {
        let entry = self
            .entry(id)
            .map_err(ConnectError::Error)?
            .ok_or_else(|| ConnectError::Error("unknown server".into()))?;
        self.open(&entry).await?;
        let slot = self.slot(id);
        let held = slot.lock().await;
        held.as_ref()
            .map(|(_, conn)| conn.peer())
            .ok_or_else(|| ConnectError::Error("could not connect".into()))
    }

    /// `entry` connected, with its peer and the tools it just listed.
    async fn ready(
        &self,
        entry: &Entry,
    ) -> Result<(connection::Upstream, Vec<rmcp::model::Tool>), ConnectError> {
        self.open(entry).await?;
        let slot = self.slot(&entry.id);
        let held = slot.lock().await;
        held.as_ref()
            .map(|(_, conn)| (conn.upstream(), conn.cached_tools()))
            .ok_or_else(|| ConnectError::Error("could not connect".into()))
    }

    /// Drops server `id`'s connection, so the next use opens a new one.
    async fn forget(&self, id: &str) {
        *self.slot(id).lock().await = None;
    }

    /// `(server id, tool)` for every tool of every server connected now, as it last listed
    /// them. Never connects or waits: a server being opened is left out of this answer.
    pub(crate) fn connected_tools(&self) -> Vec<(String, rmcp::model::Tool)> {
        let Ok(entries) = self.entries() else {
            return Vec::new();
        };
        let slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
        let mut found = Vec::new();
        for entry in entries {
            let Some(slot) = slots.get(&entry.id) else {
                continue;
            };
            let Ok(held) = slot.try_lock() else {
                continue;
            };
            if let Some((made_from, conn)) = held.as_ref() {
                if *made_from == entry && !conn.is_closed() {
                    found.extend(
                        conn.cached_tools()
                            .into_iter()
                            .map(|t| (entry.id.clone(), t)),
                    );
                }
            }
        }
        found
    }

    /// The OAuth login of server `id`: opens the system browser, waits for the redirect, and
    /// stores the token in the server's Keychain item. Returns the server's status afterwards.
    pub(crate) async fn login(&self, id: &str) -> Result<ServerInfo, LoginError> {
        self.login_with(id, |url| open::that_detached(url).is_ok())
            .await
    }

    async fn login_with(
        &self,
        id: &str,
        open: impl FnOnce(String) -> bool,
    ) -> Result<ServerInfo, LoginError> {
        let entry = self
            .entries()
            .map_err(|_| LoginError("the server list is unusable"))?
            .into_iter()
            .find(|e| e.id == id)
            .ok_or(LoginError("unknown server id"))?;
        let Source::Http { url } = &entry.source else {
            return Err(LoginError("the entry has no usable url"));
        };
        if entry.auth != AuthKind::Oauth {
            return Err(LoginError("the server is not set up for OAuth login"));
        }
        let credential = login::login(url, entry.client_id.as_deref(), open).await?;
        self.credentials
            .write(id, &credential)
            .await
            .map_err(|_| LoginError("the secret store is unavailable"))?;
        Ok(self.info(&entry).await)
    }
}
