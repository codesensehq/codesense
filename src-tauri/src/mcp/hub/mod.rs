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
//!
//! The list is re-read when the file changes, on the next call (no file watcher in this slice).
//! A bad entry reports its own `Error: <reason>`; the others still work. Only HTTP
//! (streamable-http) servers connect here; a `command` entry reports that stdio comes later.
//! Nothing here returns a token, a header or a full URL.
mod connection;
mod credentials;
mod list;
pub(crate) mod tools;
#[cfg(test)]
mod tests;

pub(crate) use connection::ConnectError;
pub(crate) use credentials::{CredentialKind, HubCredentials, StoredCredential};
pub(crate) use list::AuthKind;
use list::{Entry, Source};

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
}

impl Hub {
    pub(crate) fn new(file: PathBuf, credentials: HubCredentials) -> Self {
        Self {
            file,
            credentials,
            loaded: Mutex::new(None),
            slots: Mutex::new(HashMap::new()),
        }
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

    /// The token to send, `Ok(None)` for a server that takes none.
    async fn token(&self, entry: &Entry) -> Result<Option<Secret>, ConnectError> {
        if entry.auth == AuthKind::None {
            return Ok(None);
        }
        match self.credentials.read(&entry.id).await {
            Ok(Some(credential)) => Ok(Some(Secret::new(credential.access_token))),
            Ok(None) => Err(ConnectError::NeedsLogin),
            Err(credentials::CredentialsError::Unreadable) => {
                Err(ConnectError::Error("the stored login is unreadable".into()))
            }
            Err(credentials::CredentialsError::Store) => {
                Err(ConnectError::Error("the secret store is unavailable".into()))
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
        let token = self.token(entry).await?;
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
            .entries()
            .map_err(ConnectError::Error)?
            .into_iter()
            .find(|e| e.id == id)
            .ok_or_else(|| ConnectError::Error("unknown server".into()))?;
        self.open(&entry).await?;
        let slot = self.slot(id);
        let held = slot.lock().await;
        held.as_ref()
            .map(|(_, conn)| conn.peer())
            .ok_or_else(|| ConnectError::Error("could not connect".into()))
    }
}
