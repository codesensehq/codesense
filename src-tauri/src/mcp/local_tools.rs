// SPDX-License-Identifier: MIT
//! Local inbox recovery follows initialized MCP connections, independently of the
//! terminal transport. Publish snapshots on lifecycle events and terminal reconnect.
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use codesense_pty_core::domain::PtySessionId;
use tauri::{AppHandle, Manager};
use tokio::time::Instant;

use crate::commands::dashboard_launch::{
    leave_when_gone, AppHandChat, HandChatHost, HAND_LEAVE_GRACE,
};

type Publish = Arc<dyn Fn(Vec<PtySessionId>) + Send + Sync>;
/// Told, outside the connections lock, that a session's last connection dropped.
type Idle = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Default)]
pub(crate) struct Connections(Mutex<Links>);

struct Links {
    counts: BTreeMap<String, usize>,
    /// When each session's last connection dropped; a reconnect takes it out.
    idle_since: BTreeMap<String, Instant>,
    /// A session that never connected has had no connection since this.
    started: Instant,
}

impl Default for Links {
    fn default() -> Self {
        Self {
            counts: BTreeMap::new(),
            idle_since: BTreeMap::new(),
            started: Instant::now(),
        }
    }
}

impl Links {
    fn idle_for(&self, session: &str) -> Option<Duration> {
        if self.counts.contains_key(session) {
            return None;
        }
        let since = self.idle_since.get(session).copied().unwrap_or(self.started);
        Some(Instant::elapsed(&since))
    }
}

impl Connections {
    /// Whether this was `session`'s last connection dropping.
    fn change(&self, session: &str, connected: bool, publish: &Publish) -> bool {
        let mut links = self.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut last = false;
        if connected {
            *links.counts.entry(session.into()).or_default() += 1;
            links.idle_since.remove(session);
        } else if let Some(count) = links.counts.get_mut(session) {
            *count -= 1;
            if *count == 0 {
                links.counts.remove(session);
                links.idle_since.insert(session.into(), Instant::now());
                last = true;
            }
        }
        // Keep publication ordered with changes and reconnect snapshots.
        publish(links.counts.keys().map(PtySessionId::new).collect());
        last
    }

    #[cfg(test)]
    pub(crate) fn connect(self: &Arc<Self>, session: String, publish: Publish) -> Connection {
        self.connect_noting_idle(session, publish, Arc::new(|_: &str| {}))
    }

    /// [`Self::connect`], telling `idle` when this was the session's last connection.
    pub(crate) fn connect_noting_idle(
        self: &Arc<Self>,
        session: String,
        publish: Publish,
        idle: Idle,
    ) -> Connection {
        self.change(&session, true, &publish);
        Connection {
            connections: self.clone(),
            session,
            publish,
            idle,
        }
    }

    /// How long `session` has had no MCP connection: since its last one dropped, or since
    /// the app started when it never had one. `None` while one is open.
    pub(crate) fn idle_for(&self, session: &str) -> Option<Duration> {
        self.0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .idle_for(session)
    }

    /// `f`'s result when `session` has had no connection for `quiet`, run under the
    /// connections lock so no connection arrives while it runs; `None` otherwise.
    pub(crate) fn while_idle_for<R>(
        &self,
        session: &str,
        quiet: Duration,
        f: impl FnOnce() -> R,
    ) -> Option<R> {
        let links = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if links.idle_for(session)? < quiet {
            return None;
        }
        Some(f())
    }
}

pub(crate) struct Connection {
    connections: Arc<Connections>,
    session: String,
    publish: Publish,
    idle: Idle,
}

impl Drop for Connection {
    fn drop(&mut self) {
        if self.connections.change(&self.session, false, &self.publish) {
            (self.idle)(&self.session);
        }
    }
}

#[derive(Default)]
pub(crate) struct ConnectionState {
    pub(crate) connection: Option<Connection>,
    pub(crate) closed: bool,
}

/// Ends readiness with the transport, even if an in-flight tool retains a handler.
pub(crate) struct Lifetime(pub(crate) Arc<Mutex<ConnectionState>>);
impl Lifetime {
    pub(crate) fn close(slot: &Arc<Mutex<ConnectionState>>) {
        let mut slot = slot.lock().unwrap_or_else(|p| p.into_inner());
        slot.closed = true;
        slot.connection.take();
    }
}
impl Drop for Lifetime {
    fn drop(&mut self) {
        Self::close(&self.0);
    }
}

/// Re-resolve the live client on every snapshot, including reconnect publication.
pub(crate) fn publisher_with(
    client: impl Fn() -> Option<Arc<crate::terminal::session_server::SessionServerClient>>
        + Send
        + Sync
        + 'static,
) -> Publish {
    Arc::new(move |sessions| {
        if let Some(client) = client() {
            client.local_mcp_sessions(sessions);
        }
    })
}

fn publisher(app: &AppHandle) -> Publish {
    let app = app.clone();
    publisher_with(move || {
        app.try_state::<crate::terminal::session_server::SessionServerState>()
            .and_then(|state| {
                crate::terminal::session_server::SessionServerState::connected(&state)
            })
    })
}

/// The initialized notification's lifecycle action, shared with protocol fixtures.
/// The concrete app-bound handler delegates here so tests need no GUI AppHandle.
pub(crate) fn initialized(
    slot: &Mutex<ConnectionState>,
    session: Option<String>,
    connect: impl FnOnce(String) -> Option<Connection>,
) {
    if let Some(session) = session {
        let mut slot = slot.lock().unwrap_or_else(|p| p.into_inner());
        if !slot.closed && slot.connection.is_none() {
            slot.connection = connect(session);
        }
    }
}

/// A hand-started CLI's tab leaves its workspace's chat once its last connection has been
/// gone for the grace: each last drop starts one timer, which checks the connections, the
/// registry and the tab when it ends.
pub(crate) fn hand_leaver(host: Arc<dyn HandChatHost>) -> Idle {
    Arc::new(move |session: &str| {
        let leave = leave_when_gone(host.clone(), session.to_string(), HAND_LEAVE_GRACE);
        host.spawn(Box::pin(leave));
    })
}

pub(crate) fn connected(app: &AppHandle, session: String) -> Option<Connection> {
    let connections = app.try_state::<Arc<Connections>>()?;
    let idle: Idle = match AppHandChat::of_app(app) {
        Some(host) => hand_leaver(host),
        None => Arc::new(|_: &str| {}),
    };
    Some(Connections::connect_noting_idle(
        &connections,
        session,
        publisher(app),
        idle,
    ))
}

pub(crate) fn refresh(app: &AppHandle) {
    if let Some(state) = app.try_state::<Arc<Connections>>() {
        let links = state.0.lock().unwrap_or_else(|p| p.into_inner());
        publisher(app)(links.counts.keys().map(PtySessionId::new).collect());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_real_handler_delegates_initialized_to_the_shared_lifecycle() {
        let source = include_str!("handler.rs");
        let callback = source
            .split("async fn on_initialized(")
            .nth(1)
            .unwrap()
            .split("async fn call_tool(")
            .next()
            .unwrap();
        assert!(callback.contains("super::local_tools::initialized("));
    }

    #[test]
    fn transport_lifetime_publishes_per_session_mcp_readiness_and_retains_other_links() {
        let connections = Arc::new(Connections::default());
        let snapshots = Arc::new(Mutex::new(Vec::new()));
        let recorded = snapshots.clone();
        let publish: Publish = Arc::new(move |sessions| recorded.lock().unwrap().push(sessions));
        let slot = Arc::new(Mutex::new(ConnectionState {
            connection: Some(connections.connect("s".into(), publish.clone())),
            closed: false,
        }));
        let other = connections.connect("s".into(), publish.clone());
        let separate = connections.connect("other".into(), publish);
        drop(Lifetime(slot.clone()));
        assert!(slot.lock().unwrap().connection.is_none());
        assert!(slot.lock().unwrap().closed);
        assert_eq!(
            snapshots.lock().unwrap().last().unwrap(),
            &[PtySessionId::new("other"), PtySessionId::new("s")]
        );
        drop(other);
        assert_eq!(
            snapshots.lock().unwrap().last().unwrap(),
            &[PtySessionId::new("other")]
        );
        drop(separate);
        assert!(snapshots.lock().unwrap().last().unwrap().is_empty());
    }

    #[test]
    fn connected_starts_the_hand_leaver_on_the_last_drop() {
        let source = include_str!("local_tools.rs");
        let body = source
            .split("pub(crate) fn connected(")
            .nth(1)
            .unwrap()
            .split("pub(crate) fn refresh(")
            .next()
            .unwrap();
        assert!(body.contains("Some(host) => hand_leaver(host)"));
        assert!(body.contains("connect_noting_idle("));
    }

    #[tokio::test(start_paused = true)]
    async fn the_last_connection_drop_starts_the_idle_clock_once() {
        let connections = Arc::new(Connections::default());
        let publish: Publish = Arc::new(|_: Vec<PtySessionId>| {});
        let drops = Arc::new(Mutex::new(Vec::new()));
        let (seen, probe) = (drops.clone(), connections.clone());
        let idle: Idle = Arc::new(move |session: &str| {
            // Runs outside the connections lock: taking it here does not deadlock.
            assert_eq!(probe.idle_for(session), Some(Duration::ZERO));
            seen.lock().unwrap().push(session.to_string());
        });
        tokio::time::advance(Duration::from_secs(10)).await;
        // Never connected: idle since the app started.
        assert_eq!(connections.idle_for("s"), Some(Duration::from_secs(10)));
        let first = connections.connect_noting_idle("s".into(), publish.clone(), idle.clone());
        let second = connections.connect_noting_idle("s".into(), publish.clone(), idle.clone());
        assert_eq!(connections.idle_for("s"), None);
        drop(first);
        assert!(drops.lock().unwrap().is_empty(), "another connection still serves the tab");
        assert_eq!(connections.idle_for("s"), None);
        drop(second);
        assert_eq!(*drops.lock().unwrap(), ["s"]);
        tokio::time::advance(Duration::from_secs(2)).await;
        assert_eq!(connections.idle_for("s"), Some(Duration::from_secs(2)));
        assert_eq!(connections.while_idle_for("s", Duration::from_secs(3), || ()), None);
        // A reconnect stops the clock; its drop restarts it from zero.
        let back = connections.connect_noting_idle("s".into(), publish.clone(), idle.clone());
        assert_eq!(connections.while_idle_for("s", Duration::ZERO, || ()), None);
        drop(back);
        assert_eq!(drops.lock().unwrap().len(), 2);
        tokio::time::advance(Duration::from_secs(3)).await;
        assert_eq!(
            connections.while_idle_for("s", Duration::from_secs(3), || "left"),
            Some("left")
        );
    }
}
