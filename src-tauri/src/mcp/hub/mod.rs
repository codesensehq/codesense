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
//! - [`Hub::credentials`]`() -> &HubCredentials` — the per-server Keychain item (login writes it).
//! - [`Hub::login`]`(id)` — the OAuth login: opens the system browser, stores the token.
//! - [`Hub::tools`]`(caller, id) -> Result<Vec<Tool>, CallError>` — a server's tools. Its
//!   connection is opened on first use and kept; a closed one is opened again.
//! - [`Hub::call`]`(caller, id, tool, args) -> Result<CallToolResult, CallError>` — one tool
//!   call, through [`Hub::admit`], within 30 s.
//!   A live connection serves calls as it is: its tools are listed when it opens, when the
//!   server says they changed or after a call lost the server, and the stored token is read
//!   only to open one. A url server's status ([`Hub::servers`], [`Hub::status`]) still reads
//!   the token and lists them again; a command server's never starts it.
//! - [`Hub::connected_tools`]`()` — the tools of the servers connected now, from the last list;
//!   it never connects, so a search stays fast.
//! - [`Hub::approve`]`(id)` — the person's approval of a command server's command line.
//!
//! An OAuth token within 60 s of its end is refreshed before a connection uses it, once at a time
//! per server; a server that still answers 401 gets one refresh and one more try. Only a refused
//! refresh token (`invalid_grant`) turns a server to `Needs login`; a network failure or a 5xx is
//! retried, then reported as an error.
//!
//! The list is re-read when the file changes, on the next call (no file watcher in this slice).
//! A bad entry reports its own `Error: <reason>`; the others still work. Nothing here returns a
//! token, a header or a full URL.
//!
//! A `url` entry is a streamable-HTTP server. A `command` entry is a child process speaking MCP
//! on stdio ([`stdio`]): it starts only once the person approved its exact command line
//! (`Needs approval` until then, see [`approvals`]), on the first use after that, and stops after
//! ten minutes unused. A crash restarts it after 1 s, 2 s, 4 s .. at most 60 s; its last stderr
//! line, redacted, is the `Error:` reason meanwhile. A command server owns its own login, so it
//! never needs one here. Every child is killed when the app quits ([`stop_all_children`]).
mod approvals;
mod call;
mod connection;
mod credentials;
pub(crate) mod import;
mod list;
mod login;
mod refresh;
mod stdio;
#[cfg(test)]
mod tests;
pub(crate) mod tools;

pub(crate) use approvals::Approvals;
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
    time::{Duration, SystemTime},
};

/// What a server is doing, in the words people see.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Status {
    NeedsLogin,
    /// A command server whose command line the person has not approved yet.
    NeedsApproval,
    /// A command server's child is being started.
    Starting,
    Connected(usize),
    /// A command server that is not running now: never started, or stopped after its idle
    /// time. It starts on the next use.
    Stopped,
    Error(String),
}

impl std::fmt::Display for Status {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NeedsLogin => f.write_str("Needs login"),
            Self::NeedsApproval => f.write_str("Needs approval"),
            Self::Starting => f.write_str("Starting"),
            Self::Connected(tools) => write!(f, "Connected · {tools} tools"),
            Self::Stopped => f.write_str("Stopped"),
            Self::Error(reason) => write!(f, "Error: {reason}"),
        }
    }
}

/// Whether the person is signed in to a server, as its last call or login showed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SignInState {
    SignedIn,
    NeedsSignIn,
}

impl SignInState {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::SignedIn => "signed-in",
            Self::NeedsSignIn => "needs-sign-in",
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
    /// A command server's command and arguments, as they run; `None` for a url entry.
    pub(crate) command: Option<String>,
    /// The names of the variables a command server is given; never their values.
    pub(crate) env: Vec<String>,
    /// A command server's variables as the list writes them (`NAME=$REF` or `NAME=value`), so
    /// the person sees everything an approval covers; never what a reference resolves to.
    pub(crate) env_as_written: Vec<String>,
    /// The folder a command server runs in, when its entry sets one.
    pub(crate) cwd: Option<String>,
    /// Where `mcp_import` found it; `None` for an entry added by hand.
    pub(crate) imported_from: Option<String>,
    pub(crate) status: Status,
    /// The sign-in state the last call or login showed, and when (Unix ms); `None` before
    /// any.
    pub(crate) sign_in: Option<(SignInState, u64)>,
}

struct Loaded {
    stamp: Option<(SystemTime, u64)>,
    entries: Result<Vec<Entry>, String>,
}

type Slot = Arc<tokio::sync::Mutex<Option<(Entry, connection::Connection)>>>;

/// A connected server: its peer, cloned out of the slot, and the tools it listed.
type Ready = (connection::Upstream, Arc<Vec<rmcp::model::Tool>>);

/// The token to send, and when an OAuth one ends (Unix seconds).
#[derive(Clone)]
struct Token {
    secret: Secret,
    expires_at: Option<u64>,
}

pub(crate) struct Hub {
    file: PathBuf,
    credentials: HubCredentials,
    loaded: Mutex<Option<Loaded>>,
    slots: Mutex<HashMap<String, Slot>>,
    /// One refresh at a time per server, so a burst of calls refreshes once.
    refreshes: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    call_timeout: std::time::Duration,
    approvals: Arc<Approvals>,
    /// Per command server: its crashes, backoff and last use, across restarts.
    health: Mutex<HashMap<String, stdio::SharedHealth>>,
    idle: Duration,
    /// Per server: its sign-in state as the last call or login showed it, and when.
    sign_ins: Mutex<HashMap<String, (SignInState, u64)>>,
}

/// Kills every command server's child: the app is quitting.
pub(crate) fn stop_all_children() {
    stdio::kill_all();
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
            approvals: Arc::new(Approvals::memory()),
            health: Mutex::new(HashMap::new()),
            idle: stdio::IDLE,
            sign_ins: Mutex::new(HashMap::new()),
        }
    }

    pub(crate) fn with_approvals(mut self, approvals: Approvals) -> Self {
        self.approvals = Arc::new(approvals);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_idle(mut self, idle: Duration) -> Self {
        self.idle = idle;
        self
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
            .or_insert_with(|| {
                Arc::new(
                    Self::new(file, HubCredentials::keychain()).with_approvals(Approvals::app()),
                )
            })
            .clone()
    }

    /// The list file, `config/mcp-servers.yml`.
    pub(crate) fn file(&self) -> &std::path::Path {
        &self.file
    }

    /// The ids of the entries in the list now; `Err` when the file is unusable.
    pub(crate) fn ids(&self) -> Result<Vec<String>, String> {
        Ok(self.entries()?.into_iter().map(|e| e.id).collect())
    }

    pub(crate) fn credentials(&self) -> &HubCredentials {
        &self.credentials
    }

    fn entries(&self) -> Result<Vec<Entry>, String> {
        let stamp = std::fs::metadata(&self.file)
            .ok()
            .and_then(|m| Some((m.modified().ok()?, m.len())));
        let mut loaded = self.loaded.lock().unwrap_or_else(|e| e.into_inner());
        let reloaded = loaded.as_ref().map(|l| l.stamp) != Some(stamp);
        if reloaded {
            *loaded = Some(Loaded {
                stamp,
                entries: read_entries(&self.file),
            });
        }
        let entries = loaded.as_ref().map(|l| l.entries.clone()).unwrap();
        drop(loaded);
        if let (true, Ok(listed)) = (reloaded, &entries) {
            self.forget_unlisted(listed);
        }
        entries
    }

    /// Drops what the hub keeps for a server the list no longer has: its connection (which stops
    /// a command server's child), its health, its refresh lock and its sign-in state. So a removed
    /// server holds nothing open, and these maps never outgrow the list.
    fn forget_unlisted(&self, listed: &[Entry]) {
        let listed: std::collections::HashSet<&str> =
            Iterator::collect(Iterator::map(listed.iter(), |e| e.id.as_str()));
        let kept = |id: &String| listed.contains(id.as_str());
        // A dropped slot nobody else holds drops its connection, stopping its child.
        self.slots
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|id, _| kept(id));
        self.health
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|id, _| kept(id));
        self.refreshes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|id, _| kept(id));
        self.sign_ins().retain(|id, _| kept(id));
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
        let status = match self.stdio_status(entry) {
            Some(status) => status,
            None => match self.open(entry).await {
                Ok(tools) => Status::Connected(tools),
                Err(ConnectError::NeedsLogin) => Status::NeedsLogin,
                Err(ConnectError::NeedsApproval) => Status::NeedsApproval,
                Err(ConnectError::Error(reason)) => Status::Error(reason),
            },
        };
        let command = entry.command();
        ServerInfo {
            id: entry.id.clone(),
            name: entry.name.clone(),
            url: entry.display_url(),
            auth: entry.auth,
            command: command.map(list::Command::line),
            env: command.map(list::Command::env_names).unwrap_or_default(),
            env_as_written: command
                .map(list::Command::env_as_written)
                .unwrap_or_default(),
            cwd: command.and_then(|c| c.cwd.clone()),
            imported_from: entry.imported_from.clone(),
            status,
            sign_in: self.sign_in_state(&entry.id),
        }
    }

    /// Records what a call or a login showed about server `id`'s sign-in.
    pub(crate) fn note_sign_in(&self, id: &str, state: SignInState) {
        let now = crate::records::notes::now_millis();
        HashMap::insert(&mut self.sign_ins(), str::to_string(id), (state, now));
    }

    pub(crate) fn sign_in_state(&self, id: &str) -> Option<(SignInState, u64)> {
        let held = self.sign_ins();
        let seen: Option<&(SignInState, u64)> = HashMap::get(&held, id);
        seen.copied()
    }

    fn sign_ins(&self) -> std::sync::MutexGuard<'_, HashMap<String, (SignInState, u64)>> {
        Result::unwrap_or_else(
            Mutex::lock(&self.sign_ins),
            std::sync::PoisonError::into_inner,
        )
    }

    /// A command server's status, told without starting it or keeping it awake: not approved,
    /// being started, running, waiting to restart after a crash, or stopped. Only a use starts
    /// it, so reading the status never defeats its idle stop. `None` for a url entry.
    fn stdio_status(&self, entry: &Entry) -> Option<Status> {
        let command = entry.command()?;
        if !self.approvals.approved(&entry.id, &command.digest()) {
            return Some(Status::NeedsApproval);
        }
        let slot = self.slot(&entry.id);
        let Ok(held) = slot.try_lock() else {
            return Some(Status::Starting);
        };
        if let Some((made_from, conn)) = held.as_ref() {
            if made_from == entry && !conn.is_closed() {
                return Some(Status::Connected(conn.cached_tools().len()));
            }
        }
        let health = self.health(&entry.id);
        let waiting = lock_health(&health).waiting();
        Some(match waiting {
            Some((reason, left)) => Status::Error(format!(
                "{reason}; restarting in {} s",
                left.as_secs().max(1)
            )),
            None => Status::Stopped,
        })
    }

    fn health(&self, id: &str) -> stdio::SharedHealth {
        let mut health = self.health.lock().unwrap_or_else(|e| e.into_inner());
        health.entry(id.to_string()).or_default().clone()
    }

    /// Records the person's approval of command server `id`'s command line as it is now, then
    /// starts it. Returns its status afterwards.
    pub(crate) async fn approve(&self, id: &str) -> Result<ServerInfo, String> {
        let entry = self.entry(id)?.ok_or("unknown server id; see mcp_list")?;
        let Some(command) = entry.command() else {
            return Err("only a command server needs approval".into());
        };
        self.approvals.approve(id, &command.digest())?;
        // Start it now, as approving asks; a failed start shows in the status.
        let _ = self.open(&entry).await;
        Ok(self.info(&entry).await)
    }

    async fn stored(&self, id: &str) -> Result<StoredCredential, ConnectError> {
        match self.credentials.read(id).await {
            Ok(Some(credential)) => Ok(credential),
            Ok(None) => Err(ConnectError::NeedsLogin),
            Err(credentials::CredentialsError::Unreadable) => {
                Err(ConnectError::Error("the stored login is unreadable".into()))
            }
            Err(credentials::CredentialsError::Store) => Err(ConnectError::Error(
                "the secret store is unavailable".into(),
            )),
        }
    }

    /// The token to send, `Ok(None)` for a server that takes none. An OAuth token that is
    /// near its end, or that the server just `rejected`, is refreshed first.
    async fn token(
        &self,
        entry: &Entry,
        rejected: Option<&Secret>,
    ) -> Result<Option<Token>, ConnectError> {
        if entry.auth == AuthKind::None {
            return Ok(None);
        }
        let mut credential = self.stored(&entry.id).await?;
        let oauth = entry.auth == AuthKind::Oauth && credential.kind == CredentialKind::Oauth;
        if oauth {
            credential = self.fresh(entry, credential, rejected).await?;
        }
        Ok(Some(Token {
            expires_at: credential.expires_at.filter(|_| oauth),
            secret: Secret::new(credential.access_token),
        }))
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

    /// Makes sure `entry` has a live connection, lists its tools again, and counts them: what a
    /// status shows. Its token is read again, so a new login replaces the connection.
    async fn open(&self, entry: &Entry) -> Result<usize, ConnectError> {
        Ok(self.connect(entry, true).await?.1.len())
    }

    /// `entry` connected, with its peer and tools, for a call. A live connection is reused as
    /// it is: no credential read and no tools/list. See [`Self::reusable`].
    async fn ready(&self, entry: &Entry) -> Result<Ready, ConnectError> {
        self.connect(entry, false).await
    }

    /// Makes sure `entry` has a live connection. Unless `relist`, a reusable one is taken as it
    /// is; otherwise the token is read, the connection opened when it has none or a stale one,
    /// and the tools listed when it is new, `relist`, or due. A connection that fails is
    /// dropped, so the next call opens a new one.
    async fn connect(&self, entry: &Entry, relist: bool) -> Result<Ready, ConnectError> {
        if let Source::Invalid(reason) = &entry.source {
            return Err(ConnectError::Error(reason.clone()));
        }
        if let Source::Stdio(command) = &entry.source {
            if !self.approvals.approved(&entry.id, &command.digest()) {
                return Err(ConnectError::NeedsApproval);
            }
            lock_health(&self.health(&entry.id)).used();
        }
        if !relist {
            if let Some(ready) = self.reusable(entry).await {
                return Ok(ready);
            }
        }
        let token = self.token(entry, None).await?;
        let first = self.open_with(entry, token.clone(), relist).await;
        if let (Err(ConnectError::NeedsLogin), Some(sent)) = (&first, &token) {
            // The server refused an OAuth token: refresh once, try once more.
            if entry.auth == AuthKind::Oauth {
                let renewed = self.token(entry, Some(&sent.secret)).await?;
                return self.open_with(entry, renewed, relist).await;
            }
        }
        first.map_err(|error| refused_without_login(entry, error))
    }

    /// The connection in `entry`'s slot, when it can serve a call as it is: made from this
    /// entry, open, its tools listed and not announced as changed, and its OAuth token more
    /// than a minute from its end. The slot is held only to clone the peer and the tools out.
    async fn reusable(&self, entry: &Entry) -> Option<Ready> {
        let slot = self.slot(&entry.id);
        let held = slot.lock().await;
        let (made_from, conn) = held.as_ref()?;
        let usable = made_from == entry
            && !conn.is_closed()
            && !conn.needs_list()
            && !refresh::ends_soon(conn.expires_at);
        usable.then(|| (conn.upstream(), conn.cached_tools()))
    }

    async fn open_with(
        &self,
        entry: &Entry,
        token: Option<Token>,
        relist: bool,
    ) -> Result<Ready, ConnectError> {
        let slot = self.slot(&entry.id);
        let mut held = slot.lock().await;
        let secret = token.as_ref().map(|t| t.secret.clone());
        let expires_at = token.and_then(|t| t.expires_at);
        let stale = held.as_ref().is_some_and(|(made_from, conn)| {
            made_from != entry || conn.token != secret || conn.is_closed()
        });
        if stale {
            *held = None;
        }
        let fresh = held.is_none();
        if fresh {
            let conn = match &entry.source {
                Source::Stdio(command) => self.start(entry, command, &slot).await?,
                source => connection::Connection::open(source, secret).await?,
            };
            *held = Some((entry.clone(), conn));
        }
        let (_, conn) = held.as_mut().expect("a connection was kept above");
        // The token read now; a refresh that kept the same token may have moved its end.
        conn.expires_at = expires_at;
        let counted = if fresh || relist || conn.needs_list() {
            conn.tool_count().await
        } else {
            Ok(conn.cached_tools().len())
        };
        if let Err(error) = counted {
            *held = None;
            return Err(error);
        }
        if fresh && entry.command().is_some() {
            lock_health(&self.health(&entry.id)).started();
        }
        let (_, conn) = held.as_ref().expect("a connection was kept above");
        Ok((conn.upstream(), conn.cached_tools()))
    }

    /// Starts command server `entry`, unless a crash's backoff still runs. A start that fails
    /// is one crash, counted by the child, which also schedules the one restart.
    async fn start(
        &self,
        entry: &Entry,
        command: &list::Command,
        slot: &Slot,
    ) -> Result<connection::Connection, ConnectError> {
        let health = self.health(&entry.id);
        if let Some((reason, left)) = lock_health(&health).waiting() {
            let secs = left.as_secs().max(1);
            return Err(ConnectError::Error(format!(
                "{reason}; restarting in {secs} s"
            )));
        }
        let on_crash = restart_later(
            slot.clone(),
            entry.clone(),
            health.clone(),
            self.idle,
            self.wanted(),
        );
        connection::Connection::open_stdio(command, health, self.idle, on_crash).await
    }

    /// Whether a crashed command server should still be restarted as it was: its entry is still
    /// in the list unchanged and its command line still approved. Read again at each restart,
    /// so an edited, removed or no longer approved command never starts again on its own.
    fn wanted(&self) -> Wanted {
        let file = self.file.clone();
        let approvals = Arc::clone(&self.approvals);
        Arc::new(move |entry: &Entry| {
            let Some(command) = entry.command() else {
                return false;
            };
            approvals.approved(&entry.id, &command.digest())
                && read_entries(&file).is_ok_and(|entries| entries.contains(entry))
        })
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
                            .iter()
                            .cloned()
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
        self.note_sign_in(id, SignInState::SignedIn);
        Ok(self.info(&entry).await)
    }

    /// Starts the own sign-in of server `id` (its entry's `sign_in`): calls the tool it names,
    /// which opens the person's browser itself. The person finishes there; the server's next
    /// answer shows whether they did. `None` when the entry declares no `sign_in`; otherwise
    /// the server's status and the tool's text.
    pub(crate) async fn own_sign_in(
        &self,
        id: &str,
    ) -> Option<Result<(ServerInfo, String), LoginError>> {
        let entry: Entry = Option::flatten(Result::ok(self.entry(id)))?;
        let sign_in: list::SignIn = Option::clone(&entry.sign_in)?;
        let caller = Caller::Agent {
            session: String::from("mcp_login"),
        };
        let answer = self.call(&caller, id, &sign_in.tool, sign_in.args).await;
        Some(match answer {
            Ok(result) if result.is_error != Some(true) => {
                Ok((self.info(&entry).await, call::text_of(&result)))
            }
            _ => Err(LoginError("the server's sign-in tool failed")),
        })
    }
}

/// The servers listed in `file`; none when it is missing.
fn read_entries(file: &std::path::Path) -> Result<Vec<Entry>, String> {
    match std::fs::read_to_string(file) {
        Ok(text) => list::parse(&text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(_) => Err("mcp-servers.yml could not be read".to_string()),
    }
}

/// See [`Hub::wanted`].
type Wanted = Arc<dyn Fn(&Entry) -> bool + Send + Sync>;

fn lock_health(health: &stdio::SharedHealth) -> std::sync::MutexGuard<'_, stdio::Health> {
    health.lock().unwrap_or_else(|e| e.into_inner())
}

/// A restart task in flight, counted in the server's health from the moment it is scheduled
/// until it ends, however it ends.
struct PendingRestart(stdio::SharedHealth);

impl PendingRestart {
    fn new(health: stdio::SharedHealth) -> Self {
        lock_health(&health).restart_scheduled();
        Self(health)
    }
}

impl Drop for PendingRestart {
    fn drop(&mut self) {
        lock_health(&self.0).restart_finished();
    }
}

/// What a command server's child runs when it crashes: a restart after the backoff. The child
/// runs it once, so each crash has one restart task.
fn restart_later(
    slot: Slot,
    entry: Entry,
    health: stdio::SharedHealth,
    idle: Duration,
    wanted: Wanted,
) -> Box<dyn FnOnce() + Send> {
    Box::new(move || {
        let pending = PendingRestart::new(health.clone());
        tokio::spawn(restart(slot, entry, health, idle, wanted, pending));
    })
}

/// Restarts command server `entry` once its backoff has run, unless it went unused for `idle`,
/// a use already started it again, or it is no longer [`Hub::wanted`] as it was. A start that fails is counted by its
/// child, which schedules the next restart after the next, longer backoff; this task ends.
/// A child that started but could not list its tools is counted here and tried again by this
/// task, since the child is stopped, not crashed. Boxed: a restart's own child gets a restart
/// of its own.
fn restart(
    slot: Slot,
    entry: Entry,
    health: stdio::SharedHealth,
    idle: Duration,
    wanted: Wanted,
    pending: PendingRestart,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
    Box::pin(async move {
        let _pending = pending;
        let Source::Stdio(command) = &entry.source else {
            return;
        };
        loop {
            let left = lock_health(&health).wait_left();
            tokio::time::sleep(left).await;
            if lock_health(&health).idle_for(idle) || !wanted(&entry) {
                return;
            }
            let mut held = slot.lock().await;
            match held.as_ref() {
                Some((made_from, conn)) if *made_from != entry || !conn.is_closed() => return,
                _ => {}
            }
            *held = None;
            let on_crash = restart_later(
                slot.clone(),
                entry.clone(),
                health.clone(),
                idle,
                Arc::clone(&wanted),
            );
            let reason =
                match connection::Connection::open_stdio(command, health.clone(), idle, on_crash)
                    .await
                {
                    Ok(conn) => match conn.tool_count().await {
                        Ok(_) => {
                            lock_health(&health).started();
                            *held = Some((entry.clone(), conn));
                            return;
                        }
                        Err(ConnectError::Error(reason)) => reason,
                        Err(_) => "could not list tools".to_string(),
                    },
                    Err(_) => return,
                };
            lock_health(&health).crashed(reason);
        }
    })
}

/// A refusal (HTTP 401 or 403) from a server whose entry has no login to offer: `mcp_login` logs
/// in only to an OAuth server, so "needs login" would lead nowhere. It names the setting instead.
pub(super) fn refused_without_login(entry: &Entry, error: ConnectError) -> ConnectError {
    match error {
        ConnectError::NeedsLogin if entry.auth != AuthKind::Oauth => ConnectError::Error(format!(
            "the server refused the connection, and its entry has auth: {}, which has no \
             login; if the server offers OAuth, set auth: oauth for {} in \
             config/mcp-servers.yml",
            entry.auth.as_str(),
            entry.id
        )),
        error => error,
    }
}
