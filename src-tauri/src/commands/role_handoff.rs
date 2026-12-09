// SPDX-License-Identifier: MIT
//! The app's side of a role's warm swap: the three MCP tools' bodies, the host the swap
//! asks to launch and stop sessions, and the startup reconciliation.
//!
//! The swap's decisions and journal live in [`crate::weft::repo_roles::swap`]. This
//! module launches the hidden successor, reads the old holder's state for the drain,
//! and runs the app-owned timer that moves a swap along.

use serde_json::{json, Value};

use super::agent_inbox::{AppInboxHost, InboxHost};
use super::await_blocking;
use super::dashboard_launch::LaunchTeam;
use super::role_inbox::RoleStorePaths;
use crate::agents::handoff::{self, Handoff};
use super::workspace_open::{ActiveTeam, OpenRequest, OpenStatus};
use crate::weft::repo_roles::swap::{
    Draft, HolderLabel, HolderState, Reconciled, SlotMove, StartRequest, SuccessorState, SwapError,
    SwapHolder, SwapHost, SwapMoved, SwapTimers, Swapper, Tick, Wait,
};

fn now_secs() -> i64 {
    chrono::Utc::now().timestamp()
}

/// The first prompt the successor starts with.
fn successor_prompt(role: &str) -> String {
    format!(
        "You are taking over {role}. Read your role note and open threads, then call \
         `handoff_ready {{goal, next}}`."
    )
}

/// The name of the successor: the old holder's name and `·2`, or the next number that
/// no live session in the team has.
fn successor_name(old_name: &str, taken: impl Fn(&str) -> bool) -> String {
    (2..)
        .map(|n| format!("{old_name}·{n}"))
        .find(|name| !taken(name))
        .unwrap_or_else(|| format!("{old_name}·2"))
}

/// The launch of a role's successor: the saved agent of the old holder, started hidden
/// with its role join deferred, launched by the old holder.
pub(crate) struct SuccessorPlan<'a> {
    pub org: &'a str,
    pub team: &'a str,
    pub role: &'a str,
    pub old_handle: &'a str,
    pub old_name: &'a str,
    pub agent: Option<&'a str>,
}

impl SuccessorPlan<'_> {
    pub(crate) fn request(&self, taken: impl Fn(&str) -> bool) -> OpenRequest {
        OpenRequest {
            target: "team-workspace".into(),
            name: Some(successor_name(self.old_name, taken)),
            org: Some(self.org.into()),
            team: Some(self.team.into()),
            agent: self.agent.map(str::to_string),
            initial_prompt: Some(successor_prompt(self.role)),
            launched_by: Some(self.old_handle.into()),
            mode: Some("visible-unfocused".into()),
            hidden: true,
            defer_role_join: true,
            ..OpenRequest::default()
        }
    }
}

/// The host a swap runs with in the app: it launches and reads real sessions.
pub(crate) struct AppSwapHost {
    pub app: tauri::AppHandle,
    pub org: String,
    pub team: String,
    /// The successor's session, when the caller is it: who the old holder's note comes from.
    pub successor: Option<String>,
}

impl AppSwapHost {
    fn inbox(&self) -> AppInboxHost {
        AppInboxHost {
            app: self.app.clone(),
        }
    }

    fn snapshot(&self, session: &str) -> Option<codesense_pty_core::activity::Snapshot> {
        super::dashboard_launch::ready::session_snapshot(&self.app, session)
    }

    fn domain(
        &self,
        session: &str,
    ) -> Result<std::sync::Arc<dyn codesense_pty_core::domain::TerminalDomain>, String> {
        super::pty_backend::resolve_live_session_backend(&self.app, session)
    }
}

/// How far a successor's start has got, from its activity snapshot: the same readiness
/// the page launch waits on, which every CLI reaches its own way (Codex reports it from
/// the engine's own start, the others from their first lifecycle hook).
fn successor_state_of(
    alive: bool,
    snapshot: Option<&codesense_pty_core::activity::Snapshot>,
) -> SuccessorState {
    use super::dashboard_launch::ready::{probe_of, ReadyProbe};
    if !alive {
        return SuccessorState::Gone;
    }
    match probe_of(snapshot) {
        ReadyProbe::Pending => SuccessorState::Starting,
        ReadyProbe::Ready => SuccessorState::Ready,
        ReadyProbe::Exited => SuccessorState::Gone,
    }
}

/// What the old holder is doing, from its activity snapshot: quiet means between turns
/// with nothing waiting on the person.
fn holder_state_of(
    alive: bool,
    snapshot: Option<&codesense_pty_core::activity::Snapshot>,
) -> HolderState {
    use codesense_pty_core::activity::State;
    match snapshot {
        Some(s) if s.exit.is_some() || s.state == State::Crashed => HolderState::Gone,
        Some(s) if matches!(s.state, State::Idle | State::Done) && s.asks.is_empty() => {
            HolderState::Idle
        }
        Some(_) => HolderState::Busy,
        None if !alive => HolderState::Gone,
        None => HolderState::Unknown,
    }
}

/// A refresh needs the host to say whether the old holder's prompt is empty, and to move
/// a tab's place to the new session. A host that can't do either is refused up front,
/// before anything launches. There is no guessing at a swap the host can't finish.
fn refresh_refusal(draft_read: Result<bool, String>, moves_slots: bool) -> Result<(), String> {
    draft_read
        .ok()
        .filter(|_| moves_slots)
        .map(|_| ())
        .ok_or_else(|| "Context refresh needs an updated terminal server".to_string())
}

impl SwapHost for AppSwapHost {
    fn launch_successor(
        &self,
        role: &str,
        old: &SwapHolder,
        _packet: &str,
    ) -> Result<String, String> {
        use tauri::Manager;
        let session = old.session.as_deref().ok_or("the old session is unknown")?;
        let inbox = self.inbox();
        let old_handle = inbox
            .handle_for_session(session)
            .ok_or("the old session has no tab")?;
        let old_name = tauri::async_runtime::block_on(async { inbox.display_name(&old_handle) })
            .unwrap_or_else(|| old_handle.rsplit('/').next().unwrap_or("agent").to_string());
        let launch = self
            .app
            .try_state::<super::dashboard_launch::DashboardLaunchState>()
            .ok_or("the launch registry isn't ready")?;
        let agent = launch
            .agent_revision_for_session(session)
            .and_then(|stamp| crate::agents::AgentRevisionRef::key_of(&stamp))
            .map(|key| key.to_string());
        let plan = SuccessorPlan {
            org: &self.org,
            team: &self.team,
            role,
            old_handle: &old_handle,
            old_name: &old_name,
            agent: agent.as_deref(),
        };
        let request = plan.request(|name| {
            super::workspace_open::worker_slug(name).is_some_and(|slug| {
                inbox.has_handle(&super::workspace_open::team_workspace_handle(
                    &self.org, &self.team, &slug,
                ))
            })
        });
        let port = super::workspace_open::AppOpenWorkspacePort {
            app: self.app.clone(),
        };
        let active = ActiveTeam {
            org: self.org.clone(),
            team: self.team.clone(),
        };
        let result = tauri::async_runtime::block_on(async {
            use super::workspace_open::OpenWorkspacePort;
            let (_, host) = port.targeted().await?;
            super::workspace_open::open_agent(host.as_ref(), &active, &request).await
        })?;
        if result.status != OpenStatus::Opened {
            return Err(result.message);
        }
        let handle = result.handle.ok_or("the new session has no handle")?;
        launch
            .resolve(&handle)
            .ok_or_else(|| "the new session didn't start".to_string())
    }

    fn stop_successor(&self, session: &str) {
        super::pty::kill_session(&self.app, session);
    }

    fn session_alive(&self, session: &str) -> bool {
        // A host that can't say is not taken as gone: the swap's own timers end it.
        super::dashboard_launch::session_liveness_now(&self.app, session)
            .known()
            .unwrap_or(true)
    }

    fn note_role_free(&self, role: &str, reason: &str) {
        log::warn!(target: "agents::roles", "{role} was left free: {reason}");
    }

    fn can_refresh(&self, old_session: &str) -> Result<(), String> {
        let inbox = self.inbox();
        let handle = inbox
            .handle_for_session(old_session)
            .ok_or("this session has no tab to refresh")?;
        if !handle.starts_with(&format!("{}/", crate::context_repo::WORKER_DIR)) {
            return Err("Context refresh works for team workspace sessions".into());
        }
        let domain = self.domain(old_session);
        let moves_slots = domain.as_ref().is_ok_and(|d| d.can_inherit_slot());
        refresh_refusal(
            domain.and_then(|domain| {
                domain
                    .input_draft(&codesense_pty_core::domain::PtySessionId::new(old_session))
                    .map_err(|e| e.to_string())
            }),
            moves_slots,
        )
    }

    fn successor_state(&self, session: &str) -> SuccessorState {
        successor_state_of(self.session_alive(session), self.snapshot(session).as_ref())
    }

    fn holder_state(&self, old: &SwapHolder) -> HolderState {
        let Some(session) = old.session.as_deref() else {
            return HolderState::Unknown;
        };
        holder_state_of(self.session_alive(session), self.snapshot(session).as_ref())
    }

    fn holder_draft(&self, old: &SwapHolder) -> Draft {
        let Some(session) = old.session.as_deref() else {
            return Draft::Unknown;
        };
        match self
            .domain(session)
            .map_err(|_| ())
            .and_then(|d| {
                d.input_draft(&codesense_pty_core::domain::PtySessionId::new(session))
                    .map_err(|_| ())
            }) {
            Ok(false) => Draft::Empty,
            Ok(true) => Draft::Typed,
            Err(()) => Draft::Unknown,
        }
    }

    fn tell_old_holder(&self, role: &str, old: &SwapHolder, goal: &str, next: &str) {
        let (Some(old_session), Some(new)) = (old.session.as_deref(), self.successor.as_deref())
        else {
            return;
        };
        let inbox = self.inbox();
        let Some(to) = inbox.handle_for_session(old_session) else {
            return;
        };
        let text = format!(
            "The new session for {role} is ready to take over.\n\nGoal: {goal}\nNext: {next}\n\n\
             Call `handoff_reject {{reason}}` within 30 seconds if this is wrong."
        );
        let host: std::sync::Arc<dyn InboxHost> = std::sync::Arc::new(inbox);
        let sent = tauri::async_runtime::block_on(super::agent_inbox::send_message_with_kind(
            &host,
            Some(new),
            &to,
            &text,
            None,
            None,
            None,
            None,
            Some("Context refresh ready"),
            None,
        ));
        if let Err(e) = sent {
            log::warn!(target: "agents::roles", "couldn't tell the old {role} session: {e}");
        }
    }

    fn hold_recovery(&self, old: &SwapHolder, held: bool) {
        use codesense_pty_core::domain::PtySessionId;
        let Some(session) = old.session.as_deref() else {
            return;
        };
        let done = self.domain(session).and_then(|domain| {
            domain
                .inbox_recovery_hold(&PtySessionId::new(session), held)
                .map_err(|e| e.to_string())
        });
        if let Err(e) = done {
            log::warn!(target: "agents::roles", "couldn't {} the old session's inbox recovery: {e}",
                if held { "hold back" } else { "release" });
        }
    }

    fn holder_label(&self, old: &SwapHolder) -> Option<HolderLabel> {
        let session = old.session.as_deref()?;
        let inbox = self.inbox();
        let handle = inbox.handle_for_session(session)?;
        let name = tauri::async_runtime::block_on(async { inbox.display_name(&handle) })
            .unwrap_or_else(|| handle.rsplit('/').next().unwrap_or("agent").to_string());
        let workspace = super::pty_layout::workspace_of_session(
            &self.app,
            &codesense_pty_core::domain::PtySessionId::new(session),
        )
        .map(|key| key.as_str().to_string());
        Some(HolderLabel {
            handle,
            name,
            workspace,
        })
    }

    fn retire_old(&self, session: &str) {
        crate::mcp::local_identity::retire_session(session);
    }

    fn inherit_slot(&self, old: &str, new: &str) -> Result<(), String> {
        use codesense_pty_core::domain::PtySessionId;
        self.domain(new)?
            .inherit_slot(&PtySessionId::new(old), &PtySessionId::new(new))
            .map_err(|e| e.to_string())
    }

    fn reveal_successor(&self, new: &str, workspace: Option<&str>) -> Result<(), String> {
        use codesense_pty_core::domain::PtySessionId;
        use codesense_pty_core::layout::Placement;
        let domain = self.domain(new)?;
        let session = PtySessionId::new(new);
        // The old tab's workspace when it is still open, else the one the successor
        // started in.
        let own = super::pty_layout::workspace_of_session(&self.app, &session);
        let wanted = workspace.map(codesense_pty_core::domain::WorkspaceKey::new);
        for key in wanted.into_iter().chain(own) {
            if domain
                .place_tab(&session, &key, Placement::Tab, None, None)
                .is_ok()
            {
                return Ok(());
            }
        }
        Err("the new session has no workspace to show in".into())
    }

    fn stop_old(&self, old: &str) -> Result<(), String> {
        // By its own session id, through the host's own stop path: never a pattern.
        super::pty::try_kill_session(&self.app, old)
    }

    fn take_over_identity(&self, label: &HolderLabel, old: &str, new: &str) -> Result<(), String> {
        use codesense_pty_core::domain::PtySessionId;
        use tauri::Manager;
        let launch = self
            .app
            .try_state::<super::dashboard_launch::DashboardLaunchState>()
            .ok_or("the launch registry isn't ready")?;
        launch.take_handle(new, &label.handle, Some(&label.name), Some(old))?;
        self.domain(new)?
            .rename_tab(&PtySessionId::new(new), label.name.clone())
            .map_err(|e| e.to_string())?;
        // The tab carries its launch tags, so a restart restores the old handle.
        tauri::async_runtime::block_on(super::dashboard_launch::tag_bound_launch(
            &self.app, new,
        ));
        Ok(())
    }

    fn announce_swapped(&self, moved: &SwapMoved) {
        use tauri::Emitter;
        let payload = json!({
            "role": moved.role,
            "oldSession": moved.old_session,
            "newSession": moved.new_session,
            "at": moved.at,
            "tokens": moved.tokens,
            "slot": match moved.slot {
                SlotMove::Inherited => "inherited",
                SlotMove::Revealed => "revealed",
            },
        });
        if let Err(e) = self.app.emit("role-swapped", payload) {
            log::warn!(target: "agents::roles", "couldn't announce the swap of {}: {e}", moved.role);
        }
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

async fn paths_for<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    org: &str,
    team: &str,
) -> Result<RoleStorePaths, String> {
    let launch_team = LaunchTeam {
        org: org.to_string(),
        team: team.to_string(),
    };
    RoleStorePaths::from_team_store(
        super::agent_inbox::app_team_store(app, &launch_team).await?,
        team,
    )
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
    let (swap_app, swap_org, swap_team) = (app.clone(), org.to_string(), team.to_string());
    let outcome = await_blocking("handoff_start", move || {
        let (app, org, team) = (swap_app, swap_org, swap_team);
        let roles = paths.open()?;
        let host = AppSwapHost {
            app,
            org,
            team,
            successor: None,
        };
        let swapper = Swapper {
            roles: &roles,
            host: &host,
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
        Ok(value) => {
            spawn_driver(
                app.clone(),
                org.to_string(),
                team.to_string(),
                role_of(&value),
                SwapTimers::default(),
            );
            Ok(value)
        }
        Err(e) => refusal(&e),
    }
}

fn role_of(started: &Value) -> String {
    started["role"].as_str().unwrap_or_default().to_string()
}

/// How many looks a driver gives the tab and name to settle after the role moved.
const SETTLING_LOOKS: u32 = 150;

/// Move the swap of `role` along on the app's clock until it is over. The swap waits and
/// never interrupts: each look either waits, hands the role over, or rolls the swap back.
pub(crate) fn spawn_driver(
    app: tauri::AppHandle,
    org: String,
    team: String,
    role: String,
    timers: SwapTimers,
) {
    tauri::async_runtime::spawn(async move {
        let mut failures = 0;
        let mut settling = 0;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(timers.poll.max(1) as u64)).await;
            let looked = async {
                let paths = paths_for(&app, &org, &team).await?;
                let (host_app, host_org, host_team, swap_role) =
                    (app.clone(), org.clone(), team.clone(), role.clone());
                await_blocking("handoff_tick", move || {
                    let roles = paths.open()?;
                    let host = AppSwapHost {
                        app: host_app,
                        org: host_org,
                        team: host_team,
                        successor: None,
                    };
                    Swapper {
                        roles: &roles,
                        host: &host,
                    }
                    .tick(&swap_role, &timers, now_secs())
                    .map_err(|e| e.to_string())
                })
                .await
            }
            .await;
            match looked {
                Ok(Tick::Waiting(Wait::Settling(wait))) => {
                    failures = 0;
                    settling += 1;
                    if settling >= SETTLING_LOOKS {
                        // Startup takes it up again from the journal.
                        log::warn!(target: "agents::roles", "{role}: its tab and name are still settling ({wait:?}); will finish at the next start");
                        break;
                    }
                }
                Ok(Tick::Waiting(_)) => failures = 0,
                Ok(Tick::Nothing) => break,
                Ok(Tick::Transferred(_)) => {
                    log::info!(target: "agents::roles", "{role} moved to its new session");
                }
                Ok(Tick::Completed(moved)) => {
                    log::info!(target: "agents::roles", "{role} now shows as {} ({:?})", moved.new_session, moved.slot);
                    break;
                }
                Ok(Tick::RolledBack(why)) => {
                    log::info!(target: "agents::roles", "swap of {role} rolled back: {why}");
                    break;
                }
                Err(e) => {
                    failures += 1;
                    log::warn!(target: "agents::roles", "swap of {role} couldn't be checked: {e}");
                    if failures >= 5 {
                        break;
                    }
                }
            }
        }
    });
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
    let (host_app, host_org, host_team) = (app.clone(), org.to_string(), team.to_string());
    let (goal, next, reject) = match step {
        Step::Ready { goal, next } => (goal.to_string(), next.to_string(), None),
        Step::Reject { reason } => (String::new(), String::new(), Some(reason.to_string())),
    };
    let outcome = await_blocking("handoff_step", move || {
        let roles = paths.open()?;
        let host = AppSwapHost {
            app: host_app,
            org: host_org,
            team: host_team,
            successor: Some(session.clone()),
        };
        let swapper = Swapper {
            roles: &roles,
            host: &host,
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
pub(crate) async fn check_note_writable<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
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

static NOTE_FREEZE_APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// Let the content-file write gates see the swap journal. Called once at startup; until
/// then (and in tests that build no app) nothing is frozen.
pub(crate) fn install_note_freeze(app: tauri::AppHandle) {
    let _ = NOTE_FREEZE_APP.set(app);
}

/// Refuse a write, delete or move that lands on a role's record file while that role's
/// swap runs. Every content-file write gate calls this with the path it is about to
/// change; a path that isn't a role record returns at once.
pub(crate) fn refuse_frozen_role_note(path: &std::path::Path) -> Result<(), String> {
    let Some(id) = crate::queue_roles::id_from_record_path(path) else {
        return Ok(());
    };
    let Some(content) = path.parent().and_then(std::path::Path::parent) else {
        return Ok(());
    };
    let Some(app) = NOTE_FREEZE_APP.get() else {
        return Ok(());
    };
    run_scoped(app, move |app| async move {
        frozen_in(&app, Some(content), &id).await
    })
}

/// [`refuse_frozen_role_note`] for a caller that names the record by its logical name
/// (`roles/<id>.yaml`) and not by a resolved path: any synced team's swap of that role
/// refuses it.
pub(crate) fn refuse_frozen_role_name(logical_name: &str) -> Result<(), String> {
    let Some(id) = crate::queue_roles::id_from_record_path(std::path::Path::new(logical_name))
    else {
        return Ok(());
    };
    let Some(app) = NOTE_FREEZE_APP.get() else {
        return Ok(());
    };
    run_scoped(app, move |app| async move { frozen_in(&app, None, &id).await })
}

/// Run `check` to its end from any caller: a scoped thread, so a blocking and an async
/// caller are both safe.
fn run_scoped<F, Fut>(app: &tauri::AppHandle, check: F) -> Result<(), String>
where
    F: FnOnce(tauri::AppHandle) -> Fut + Send,
    Fut: std::future::Future<Output = Result<(), String>> + Send,
{
    let app = app.clone();
    std::thread::scope(|scope| {
        scope
            .spawn(move || tauri::async_runtime::block_on(check(app)))
            .join()
            .unwrap_or(Ok(()))
    })
}

/// Check `role` in each synced team whose content folder is `content` (every synced team
/// when there is none).
async fn frozen_in<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    content: Option<&std::path::Path>,
    role: &str,
) -> Result<(), String> {
    let Ok((home, user_id)) = super::route_to_context::resolve_ambient(app).await else {
        return Ok(());
    };
    let Ok(contexts) = super::await_blocking("handoff_frozen_teams", move || {
        super::route_to_context::synced_contexts_in(&home, user_id)
    })
    .await
    else {
        return Ok(());
    };
    for ctx in contexts {
        let Some(team) = ctx.team_name.as_deref() else {
            continue;
        };
        let folder = crate::agents::roots::team_content_dir(
            &ctx.codesense_home,
            &ctx.principal(),
            &ctx.org_slug,
            team,
        );
        if content.is_none_or(|c| folder.as_deref().ok() == Some(c)) {
            check_note_writable(app, &ctx.org_slug, team, role).await?;
        }
    }
    Ok(())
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
            let (host_app, host_org, host_team) =
                (app.clone(), team.org.clone(), team.team.clone());
            let settled = await_blocking("handoff_reconcile", move || {
                let roles = paths.open()?;
                let host = AppSwapHost {
                    app: host_app,
                    org: host_org,
                    team: host_team,
                    successor: None,
                };
                Swapper {
                    roles: &roles,
                    host: &host,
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

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> SuccessorPlan<'static> {
        SuccessorPlan {
            org: "acme",
            team: "web",
            role: "lead",
            old_handle: "_worker/acme/web/lead",
            old_name: "Lead",
            agent: Some("acme/web/lead-agent"),
        }
    }

    #[test]
    fn the_successor_is_hidden_deferred_and_launched_by_the_old_holder() {
        let request = plan().request(|_| false);
        assert!(request.hidden);
        assert!(request.defer_role_join);
        assert_eq!(request.name.as_deref(), Some("Lead·2"));
        assert_eq!(request.launched_by.as_deref(), Some("_worker/acme/web/lead"));
        assert_eq!(request.agent.as_deref(), Some("acme/web/lead-agent"));
        assert_eq!(request.target, "team-workspace");
        assert_eq!(
            request.initial_prompt.as_deref(),
            Some(
                "You are taking over lead. Read your role note and open threads, then call \
                 `handoff_ready {goal, next}`."
            )
        );
    }

    /// Once the successor takes over the handle, the one listed holder
    /// shows the old holder's name, face and persona; its `·2` launch name is gone.
    #[test]
    fn taking_over_the_handle_carries_the_old_holders_identity() {
        use crate::commands::dashboard_launch::{
            session_row, DashboardLaunchState, LaunchMeta, LaunchRecord,
        };
        use crate::mcp::session_list::session_list_rows_with_tabs;
        let state = DashboardLaunchState::new(4);
        let begin = |handle: &str, name: &str, meta: LaunchMeta| {
            assert!(state
                .begin_with_provenance(
                    handle,
                    None,
                    LaunchRecord {
                        meta: LaunchMeta {
                            display_name: Some(name.into()),
                            ..meta
                        },
                        ..Default::default()
                    },
                )
                .unwrap());
        };
        begin(
            "_worker/acme/web/lead",
            "Lead",
            LaunchMeta {
                avatar: Some("#ff8800".into()),
                persona: Some("lead".into()),
                role: Some("lead".into()),
                name_set_by_person: true,
                ..Default::default()
            },
        );
        state.bind("_worker/acme/web/lead", "s-old", None).unwrap();
        let successor = plan().request(|_| false);
        begin(
            "_worker/acme/web/lead-2",
            successor.name.as_deref().unwrap(),
            LaunchMeta {
                launched_by: successor.launched_by.clone(),
                ..Default::default()
            },
        );
        state
            .bind("_worker/acme/web/lead-2", "s-new", None)
            .unwrap();

        state
            .take_handle(
                "s-new",
                "_worker/acme/web/lead",
                Some("Lead"),
                Some("s-old"),
            )
            .unwrap();
        let rows: Vec<_> = state
            .snapshot()
            .into_iter()
            .map(|s| session_row(s, true))
            .collect();
        let listed = session_list_rows_with_tabs(rows, |_| None, None, |_| None);
        assert_eq!(listed.len(), 1, "{listed:?}");
        let holder = &listed[0];
        assert_eq!(holder.handle, "_worker/acme/web/lead");
        assert_eq!(holder.session.as_deref(), Some("s-new"));
        assert_eq!(holder.display_name, "Lead");
        assert_eq!(holder.avatar.as_deref(), Some("#ff8800"));
        assert_eq!(holder.persona.as_deref(), Some("lead"));
        assert_eq!(holder.role.as_deref(), Some("lead"));
        assert!(!holder.display_name.contains('·'));
        // Who named the holder carries too: a later claim keeps a person's name.
        assert_eq!(state.claim_role_identity("s-new", "Lane W Lead"), None);
        assert_eq!(
            state.display_name("_worker/acme/web/lead").as_deref(),
            Some("Lead")
        );
    }

    #[test]
    fn the_successor_name_skips_names_that_are_taken() {
        let request = plan().request(|name| name == "Lead·2" || name == "Lead·3");
        assert_eq!(request.name.as_deref(), Some("Lead·4"));
    }

    fn snapshot(provider: &str, state: &str, observed: bool, exited: bool) -> codesense_pty_core::activity::Snapshot {
        serde_json::from_value(serde_json::json!({
            "session":"s", "identity":{"hostBootId":"boot", "sessionIncarnation":"pty", "invocationId":"run"},
            "revision":1, "turnGeneration":0, "provider":provider,
            "state":state, "observed":observed, "limited":false,
            "exit": if exited { json!({"code":0,"signal":null,"requested":false}) } else { Value::Null },
            "asks":[]
        }))
        .unwrap()
    }

    #[test]
    fn a_codex_successor_is_ready_once_the_engine_reports_it_and_not_before() {
        let starting = snapshot("codex", "idle", false, false);
        let ready = snapshot("codex", "idle", true, false);
        let gone = snapshot("codex", "idle", true, true);
        assert_eq!(successor_state_of(true, Some(&starting)), SuccessorState::Starting);
        assert_eq!(successor_state_of(true, Some(&ready)), SuccessorState::Ready);
        assert_eq!(successor_state_of(true, Some(&gone)), SuccessorState::Gone);
        assert_eq!(successor_state_of(false, Some(&ready)), SuccessorState::Gone);
        assert_eq!(successor_state_of(true, None), SuccessorState::Starting);
    }

    #[test]
    fn a_codex_old_holder_is_quiet_only_between_turns() {
        assert_eq!(holder_state_of(true, Some(&snapshot("codex", "idle", true, false))), HolderState::Idle);
        assert_eq!(holder_state_of(true, Some(&snapshot("codex", "done", true, false))), HolderState::Idle);
        assert_eq!(holder_state_of(true, Some(&snapshot("codex", "working", true, false))), HolderState::Busy);
        assert_eq!(holder_state_of(true, Some(&snapshot("codex", "idle", true, true))), HolderState::Gone);
        assert_eq!(holder_state_of(true, None), HolderState::Unknown);
        assert_eq!(holder_state_of(false, None), HolderState::Gone);
    }

    #[test]
    fn a_host_that_cannot_read_typed_text_is_refused_in_plain_words() {
        let upgrade = Err("Context refresh needs an updated terminal server".to_string());
        assert_eq!(refresh_refusal(Ok(false), true), Ok(()));
        assert_eq!(
            refresh_refusal(Err("typed-text telemetry unavailable".into()), true),
            upgrade
        );
        // A server that reads typed text but can't move a tab's place is refused too.
        assert_eq!(refresh_refusal(Ok(false), false), upgrade);
    }
}
