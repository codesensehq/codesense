// SPDX-License-Identifier: MIT
//! Local inbox recovery follows initialized MCP connections, independently of the
//! terminal transport. Publish snapshots on lifecycle events and terminal reconnect.
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use codesense_pty_core::domain::PtySessionId;
use tauri::{AppHandle, Manager};

type Publish = Arc<dyn Fn(Vec<PtySessionId>) + Send + Sync>;
/// Told, outside the connections lock, that a session's last connection dropped, with the
/// generation [`Connections::settle_idle`] checks once its grace is over.
type Idle = Arc<dyn Fn(&str, u64) + Send + Sync>;

#[derive(Default)]
pub(crate) struct Connections(Mutex<Links>);

#[derive(Default)]
struct Links {
    counts: BTreeMap<String, usize>,
    /// Each session whose last connection dropped, by the drop's generation; a reconnect
    /// takes it out.
    idle: BTreeMap<String, u64>,
    generation: u64,
}

impl Connections {
    /// The drop's generation when it was `session`'s last connection.
    fn change(&self, session: &str, connected: bool, publish: &Publish) -> Option<u64> {
        let mut links = self.0.lock().unwrap_or_else(|p| p.into_inner());
        let mut last = None;
        if connected {
            *links.counts.entry(session.into()).or_default() += 1;
            links.idle.remove(session);
        } else if let Some(count) = links.counts.get_mut(session) {
            *count -= 1;
            if *count == 0 {
                links.counts.remove(session);
                links.generation += 1;
                let generation = links.generation;
                links.idle.insert(session.into(), generation);
                last = Some(generation);
            }
        }
        // Keep publication ordered with changes and reconnect snapshots.
        publish(links.counts.keys().map(PtySessionId::new).collect());
        last
    }

    #[cfg(test)]
    pub(crate) fn connect(self: &Arc<Self>, session: String, publish: Publish) -> Connection {
        self.connect_noting_idle(session, publish, Arc::new(|_: &str, _: u64| {}))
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

    /// Whether `session` has had no connection since the drop of `generation`; `true` once
    /// per drop, so one grace ends in one leave.
    pub(crate) fn settle_idle(&self, session: &str, generation: u64) -> bool {
        let mut links = self.0.lock().unwrap_or_else(|p| p.into_inner());
        if links.idle.get(session) != Some(&generation) {
            return false;
        }
        links.idle.remove(session);
        true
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
        if let Some(generation) = self.connections.change(&self.session, false, &self.publish) {
            (self.idle)(&self.session, generation);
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
/// gone for the grace: the timer only starts here, and checks the drop's generation, the
/// registry and the tab when it ends.
fn hand_leaver(app: &AppHandle) -> Idle {
    let app = app.clone();
    Arc::new(move |session: &str, generation: u64| {
        let (app, session) = (app.clone(), session.to_string());
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(crate::commands::dashboard_launch::HAND_LEAVE_GRACE).await;
            let settled = app
                .try_state::<Arc<Connections>>()
                .is_some_and(|connections| connections.settle_idle(&session, generation));
            crate::commands::dashboard_launch::leave_hand_chat_on_exit(&app, &session, settled)
                .await;
        });
    })
}

pub(crate) fn connected(app: &AppHandle, session: String) -> Option<Connection> {
    Some(Connections::connect_noting_idle(
        &*app.try_state::<Arc<Connections>>()?,
        session,
        publisher(app),
        hand_leaver(app),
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
    fn the_last_connection_drop_starts_one_grace_per_generation() {
        let connections = Arc::new(Connections::default());
        let publish: Publish = Arc::new(|_: Vec<PtySessionId>| {});
        let drops = Arc::new(Mutex::new(Vec::new()));
        let (seen, probe) = (drops.clone(), connections.clone());
        let idle: Idle = Arc::new(move |session: &str, generation: u64| {
            // Runs outside the connections lock: taking it here does not deadlock.
            assert!(!probe.settle_idle("unrelated", generation));
            seen.lock().unwrap().push((session.to_string(), generation));
        });
        let first = connections.connect_noting_idle("s".into(), publish.clone(), idle.clone());
        let second = connections.connect_noting_idle("s".into(), publish.clone(), idle.clone());
        drop(first);
        assert!(drops.lock().unwrap().is_empty(), "another connection still serves the tab");
        drop(second);
        let first_drop = drops.lock().unwrap()[0].1;
        // A reconnect inside the grace: the first drop's timer finds the tab connected.
        let back = connections.connect_noting_idle("s".into(), publish.clone(), idle.clone());
        assert!(!connections.settle_idle("s", first_drop));
        drop(back);
        let second_drop = drops.lock().unwrap()[1].1;
        assert_ne!(first_drop, second_drop);
        // A stale timer never removes a member that reconnected; the newest drop leaves once.
        assert!(!connections.settle_idle("s", first_drop));
        assert!(connections.settle_idle("s", second_drop));
        assert!(!connections.settle_idle("s", second_drop));
        // A plain connection starts no grace.
        drop(connections.connect("s".into(), publish));
        assert_eq!(drops.lock().unwrap().len(), 2);
    }
}
