// SPDX-License-Identifier: MIT
//! The app's side of a role's warm swap: the three MCP tools' bodies, the host the swap
//! asks to launch and stop sessions, and the startup reconciliation.
//!
//! The swap's decisions and journal live in [`crate::weft::repo_roles::swap`]. The
//! successor is not launched yet: until it is, the host refuses to launch, so a
//! `handoff_start` journals, freezes, fails and rolls back.

use serde_json::{json, Value};

use super::agent_inbox::{AppInboxHost, InboxHost};
use super::await_blocking;
use super::dashboard_launch::LaunchTeam;
use super::role_inbox::{role_store_paths, RoleStorePaths};
use crate::agents::handoff::{self, Handoff};
use crate::weft::repo_roles::swap::{
    Reconciled, StartRequest, SwapError, SwapHolder, SwapHost, Swapper,
};

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

/// The host until successors can launch: nothing to launch, nothing alive to stop.
pub(crate) struct UnavailableHost;

impl SwapHost for UnavailableHost {
    fn launch_successor(&self, _: &str, _: &SwapHolder, _: &str) -> Result<String, String> {
        Err("a fresh session can't be launched yet".into())
    }

    fn stop_successor(&self, _: &str) {}

    fn session_alive(&self, _: &str) -> bool {
        false
    }

    fn note_role_free(&self, role: &str, reason: &str) {
        log::warn!(target: "agents::roles", "{role} was left free: {reason}");
    }
}

/// What the caller's saved agent says about handoff. An agent that can't be resolved
/// (a CLI started by hand, a missing definition) gets the built-in defaults.
pub(crate) async fn settings_for_session(app: &tauri::AppHandle, session: &str) -> Handoff {
    use tauri::Manager;
    let key = app
        .try_state::<super::dashboard_launch::DashboardLaunchState>()
        .and_then(|launch| launch.agent_revision_for_session(session))
        .and_then(|stamp| crate::agents::AgentRevisionRef::key_of(&stamp));
    let Some(key) = key else {
        return Handoff::default();
    };
    let Ok(caller) = super::routines::caller(app).await else {
        return Handoff::default();
    };
    await_blocking("handoff_settings", move || {
        Ok(
            crate::agents::service::get(&caller.home, &caller.principal, &key)
                .map(|detail| handoff::settings(&detail.agent))
                .unwrap_or_default(),
        )
    })
    .await
    .unwrap_or_default()
}

async fn paths_for(
    app: &tauri::AppHandle,
    org: &str,
    team: &str,
) -> Result<RoleStorePaths, String> {
    let host = AppInboxHost { app: app.clone() };
    let launch_team = LaunchTeam {
        org: org.to_string(),
        team: team.to_string(),
    };
    role_store_paths(&host, &launch_team).await
}

fn refusal(error: &SwapError) -> Result<Value, String> {
    match error {
        SwapError::Store(e) => Err(e.to_string()),
        plain => Ok(json!({ "status": "refused", "reason": plain.to_string() })),
    }
}

/// `handoff_start`.
pub(crate) async fn start(
    app: &tauri::AppHandle,
    org: &str,
    team: &str,
    role: &str,
    session: &str,
    remote: bool,
) -> Result<Value, String> {
    let settings = settings_for_session(app, session).await;
    let record = super::roles::role_get_for(app, org, team, role).await?;
    let note = record.and_then(|r| r.note);
    let paths = paths_for(app, org, team).await?;
    let (role, instance) = (role.to_string(), session.to_string());
    let outcome = await_blocking("handoff_start", move || {
        let roles = paths.open()?;
        let swapper = Swapper {
            roles: &roles,
            host: &UnavailableHost,
        };
        let request = StartRequest {
            role: &role,
            instance: &instance,
            note: note.as_deref(),
            settings: &settings,
            remote,
        };
        Ok(match swapper.start(&request, now_secs()) {
            Ok(swap) => Ok(json!({
                "status": "started",
                "role": role,
                "state": swap.state.as_str(),
                "successor": swap.new,
            })),
            Err(e) => Err(e),
        })
    })
    .await?;
    match outcome {
        Ok(value) => Ok(value),
        Err(e) => refusal(&e),
    }
}

/// Which side of a swap the caller is on.
pub(crate) enum Step<'a> {
    Ready { goal: &'a str, next: &'a str },
    Reject { reason: &'a str },
}

/// `handoff_ready` (the successor) and `handoff_reject` (the old holder): the swap in
/// flight is the one the caller's session is part of.
pub(crate) async fn step(
    app: &tauri::AppHandle,
    org: &str,
    team: &str,
    session: &str,
    step: Step<'_>,
) -> Result<Value, String> {
    let paths = paths_for(app, org, team).await?;
    let session = session.to_string();
    let (goal, next, reject) = match step {
        Step::Ready { goal, next } => (goal.to_string(), next.to_string(), None),
        Step::Reject { reason } => (String::new(), String::new(), Some(reason.to_string())),
    };
    let outcome = await_blocking("handoff_step", move || {
        let roles = paths.open()?;
        let swapper = Swapper {
            roles: &roles,
            host: &UnavailableHost,
        };
        let now = now_secs();
        let found = roles
            .swap_for_session(&session)
            .map_err(|e| e.to_string())?;
        Ok((|| {
            let Some(swap) = found else {
                return Err(SwapError::NotRefreshing("your role".into()));
            };
            let role = swap.role.clone();
            match &reject {
                Some(reason) => swapper
                    .reject(&role, &session, reason, now)
                    .map(|()| json!({ "status": "rolled-back", "role": role })),
                None => swapper.ready(&role, &session, &goal, &next, now).map(
                    |swap| json!({ "status": "ready", "role": role, "state": swap.state.as_str() }),
                ),
            }
        })())
    })
    .await?;
    match outcome {
        Ok(value) => Ok(value),
        Err(e) => refusal(&e),
    }
}

/// Refuse a write to `role`'s note while its swap runs. A store that can't be read
/// doesn't block the write: the freeze is the journal's, and no journal is no freeze.
pub(crate) async fn check_note_writable(
    app: &tauri::AppHandle,
    org: &str,
    team: &str,
    role: &str,
) -> Result<(), String> {
    let Ok(paths) = paths_for(app, org, team).await else {
        return Ok(());
    };
    let role = role.to_string();
    await_blocking("handoff_note_frozen", move || {
        let Ok(roles) = paths.open() else {
            return Ok(Ok(()));
        };
        Ok(roles
            .check_note_writable(&role, now_secs())
            .map_err(|e| e.to_string()))
    })
    .await?
}

/// At startup: settle any swap an exit left in flight, in each synced team's repo store.
pub(crate) fn spawn_swap_reconcile(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        let host = AppInboxHost { app: app.clone() };
        let Ok(teams) = host.synced_teams().await else {
            return;
        };
        let mut seen = std::collections::BTreeSet::new();
        for team in teams {
            let Ok(store) = host.team_store(&team).await else {
                continue;
            };
            let Ok(paths) = RoleStorePaths::from_team_store(store, &team.team) else {
                continue;
            };
            if !seen.insert(paths.paths().first().cloned()) {
                continue;
            }
            let settled = await_blocking("handoff_reconcile", move || {
                let roles = paths.open()?;
                Swapper {
                    roles: &roles,
                    host: &UnavailableHost,
                }
                .reconcile(now_secs())
                .map_err(|e| e.to_string())
            })
            .await;
            match settled {
                Ok(done) => {
                    for (role, what) in done {
                        log::info!(target: "agents::roles", "swap of {role} settled at startup: {}", describe(&what));
                    }
                }
                Err(e) => log::warn!(target: "agents::roles", "swap reconcile failed: {e}"),
            }
        }
    });
}

fn describe(what: &Reconciled) -> &'static str {
    match what {
        Reconciled::RolledBack => "rolled back",
        Reconciled::Finished => "finished",
        Reconciled::OldKeepsRole => "old holder keeps the role",
        Reconciled::RoleLeftFree => "role left free",
    }
}
