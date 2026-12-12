// SPDX-License-Identifier: MIT
//! The terminal-layout verbs as Tauri commands. Each host keeps the layout of
//! the sessions it hosts, and every verb reaches it through the one terminal
//! boundary (`commands::pty_backend`): a tab opens on the host its session is
//! spawned on, a verb about a session goes to the session's host, one about a
//! workspace to every host holding it, and the snapshot is every host's. The
//! webview is the app's one viewer in each; every change is pushed back on
//! `terminal-layout-changed`, stamped with its host's epoch.

use codesense_host_proto::agent_cli::NativeLaunch;
use codesense_pty_core::domain::{
    ClientBootId, InputOrigin, PtySessionId, TerminalDomain, ViewerId, WorkspaceKey,
};
use codesense_pty_core::layout::{
    CloseMode, CloseOutcome, GridState, LayoutError, LayoutSnapshot, OpenTab, Placement, TabEntry,
    TagPatch, Tags, ViewHint, WorkspaceDescriptor,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::commands::async_helpers::await_blocking;
use crate::commands::machines::RuntimeSessionReference;
use crate::commands::pty::{attach_warm_from_args, spawn_from_args, AttachWarmArgs, SpawnPtyArgs};
use crate::commands::pty_backend::{self, SpawnPlacement};
use crate::commands::pty_viewer;
use tauri::{Emitter, Manager};

#[derive(Serialize)]
#[serde(rename_all = "kebab-case")]
enum ActivityAvailability {
    Available,
    UpgradeRequired,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivitySnapshotReply {
    availability: ActivityAvailability,
    target: super::machines::RuntimeMemberTarget,
    #[serde(skip_serializing_if = "Option::is_none")]
    private_authority_epoch: Option<String>,
    snapshots: Vec<codesense_pty_core::activity::Snapshot>,
}

/// One independent member read; callers schedule members independently so a
/// slow remote cannot delay a local host's activity projection.
#[tauri::command]
pub async fn terminal_activity_snapshot(
    app: tauri::AppHandle,
    target: super::machines::RuntimeMemberTarget,
) -> Result<ActivitySnapshotReply, String> {
    await_blocking("terminal_activity_snapshot", move || {
        let backend = pty_backend::resolve_member_backend(&app, &target, true)?;
        backend.revalidate(&app)?;
        let private_authority_epoch = terminal_layout_admission(app.clone())
            .rows
            .into_iter()
            .find(|row| row.member == target.member && row.revision == target.admission_revision)
            .and_then(|row| row.private_authority_epoch);
        let (availability, snapshots) = if backend
            .client()
            .is_some_and(|client| !client.supports_activity())
        {
            (ActivityAvailability::UpgradeRequired, Vec::new())
        } else {
            (
                ActivityAvailability::Available,
                backend
                    .domain()
                    .activity_snapshot()
                    .map_err(|error| error.to_string())?,
            )
        };
        backend.revalidate(&app)?;
        Ok(ActivitySnapshotReply {
            availability,
            target,
            private_authority_epoch,
            snapshots,
        })
    })
    .await
}

#[tauri::command]
pub async fn terminal_prepare_shell_activity(
    app: tauri::AppHandle,
    session: RuntimeSessionReference,
    provider: codesense_pty_core::agent_cli::AgentCli,
) -> Result<codesense_pty_core::activity::ShellLaunch, String> {
    let remote = authorize_human_terminal(&app, &session).await?;
    await_blocking("terminal_prepare_shell_activity", move || {
        let backend = pty_backend::resolve_session_reference(&app, &session, remote)?;
        backend.revalidate(&app)?;
        let launch = backend
            .domain()
            .activity_prepare_shell(&PtySessionId::new(session.session()), provider)
            .map_err(|error| error.to_string())?;
        backend.revalidate(&app)?;
        Ok(launch)
    })
    .await
}

#[tauri::command]
pub async fn terminal_launch_activity_line(
    app: tauri::AppHandle,
    session: RuntimeSessionReference,
    provider: codesense_pty_core::agent_cli::AgentCli,
    line: String,
    submit: Option<bool>,
) -> Result<codesense_pty_core::domain::SubmitOutcome, String> {
    let remote = authorize_human_terminal(&app, &session).await?;
    super::pty::submit_automatic_input(
        app.clone(),
        session.clone(),
        await_blocking("terminal_launch_activity_line", move || {
            let backend = pty_backend::resolve_session_reference(&app, &session, remote)?;
            backend.revalidate(&app)?;
            let domain = backend.domain();
            let id = PtySessionId::new(session.session());
            let line = line.trim_end_matches(['\r', '\n']).trim_start();
            let launch = domain.activity_prepare_shell(&id, provider);
            backend.revalidate(&app)?;
            if !backend.is_remote()
                && backend
                    .client()
                    .is_some_and(|client| !client.supports_activity())
            {
                let _ = app.emit("terminal-activity-upgrade-required", ());
            }
            // A managed launch must never silently run without its observers.
            // Preparation failure leaves the shell and existing sessions untouched.
            let command = observed_launch_line(launch, line)?;
            if submit.unwrap_or(false) {
                domain
                    .submit_shell_line(
                        &id,
                        command.trim_end_matches('\r'),
                        200,
                        4000,
                        InputOrigin::Person,
                    )
                    .map_err(|error| error.to_string())
            } else {
                domain
                    .write(&id, command.as_bytes(), InputOrigin::Person)
                    .map_err(|error| error.to_string())?;
                Ok(codesense_pty_core::domain::SubmitOutcome { submitted: true })
            }
        }),
    )
    .await
}

/// SW-WA-F10: the shell-line form of the activity-exec launch prefix, for the
/// one remaining consumer that still TYPES a user-authored agent CLI line
/// into an already-running interactive shell ([`terminal_launch_activity_line`]
/// — a user hits the activity-exec button in the composer, so the input is a
/// shell string by construction, not pre-tokenized argv). The MCP managed
/// launch's `start_agent` no longer goes through this function: it composes
/// argv up front and spawns the agent as PID-1 of the PTY via
/// [`crate::commands::pty::SpawnPtyArgs::command_argv`], no helper
/// indirection — the activity bindings ride on SOCKET_ENV / TOKEN_ENV set by
/// the host's native-prep (see `mcp_workspace.rs` `spawn_and_bind`).
fn observed_launch_line(
    launch: Result<
        codesense_pty_core::activity::ShellLaunch,
        codesense_pty_core::domain::PortUnavailable,
    >,
    line: &str,
) -> Result<String, String> {
    let launch = launch.map_err(|error| error.to_string())?;
    Ok(format!(
        " {} --activity-exec {} -- {}\r",
        codesense_pty_core::shell_quote(&launch.helper),
        codesense_pty_core::shell_quote(&launch.bootstrap),
        line
    ))
}

#[tauri::command]
pub fn terminal_layout_admission(
    app: tauri::AppHandle,
) -> super::machines::RuntimeAdmissionBaseline {
    let mut baseline = app
        .state::<crate::terminal::session_server::SessionServerState>()
        .admission
        .baseline();
    baseline.rows.extend(
        app.state::<super::host_connection_manager::HostConnectionManager>()
            .admission_baseline()
            .rows,
    );
    baseline
}

/// Separates the team from the workspace form in a [`WorkspaceKey`]. The
/// frontend's `WORKSPACE_KEY_SEPARATOR` (`src/shared/lib/workspace-key.ts`) is
/// the same character; a contract test pins the two.
pub(crate) const WORKSPACE_KEY_SEPARATOR: char = '|';

/// The frontend's team key for `team_name` of `org_slug`: `{org}:{team}`,
/// `_none` for no team (the frontend's `buildTeamKey`).
pub(crate) fn team_key(org_slug: &str, team_name: Option<&str>) -> String {
    format!("{org_slug}:{}", team_name.unwrap_or(NO_TEAM))
}

/// The team key's `no team` name.
const NO_TEAM: &str = "_none";

/// Split a [`team_key`] back into its org slug and team (`None` for no team).
/// An org slug never holds a `:`, so the first one ends it.
pub(crate) fn parse_team_key(team_key: &str) -> (&str, Option<&str>) {
    match team_key.split_once(':') {
        Some((org, team)) => (org, (team != NO_TEAM).then_some(team)),
        None => (team_key, None),
    }
}

/// The terminal layout's key for a CodeSense workspace in the team keyed
/// `team_key` — the ONE Rust minting site (grep-tested), the twin of the
/// frontend's `workspaceKey`. A workspace id alone is not unique across teams,
/// so the key carries the team; a story's `form` is its frontmatter `story_id`.
pub(crate) fn workspace_key(team_key: &str, form: &str) -> WorkspaceKey {
    WorkspaceKey::new(format!("{team_key}{WORKSPACE_KEY_SEPARATOR}{form}"))
}

/// The team key a workspace key carries (`{team}|{form}`).
fn workspace_team_key(workspace: &WorkspaceKey) -> Option<&str> {
    workspace
        .as_str()
        .split_once(WORKSPACE_KEY_SEPARATOR)
        .map(|(team, _)| team)
        .filter(|team| !team.is_empty())
}

/// A remote Machine's workspace is reached only for a team the Machine is
/// visible to: the team its key carries. True for a remote workspace, false
/// for This Mac's (which needs no team).
async fn authorize_remote_workspace(
    app: &tauri::AppHandle,
    workspace: &super::machines::RuntimeWorkspaceReference,
) -> Result<bool, String> {
    let super::machines::RuntimeWorkspaceReference::Admitted(target) = workspace else {
        return Ok(false);
    };
    if target.runtime.member.slot != super::machines::RuntimeMemberSlot::Remote {
        return Ok(false);
    }
    let team = workspace_team_key(&target.workspace).ok_or("the workspace names no team")?;
    super::machines::authorize_terminal_machine(app, &target.runtime.member.machine_id, team)
        .await?;
    Ok(true)
}

/// Where a remote session's tab acts on its Machine, once the Machine is
/// authorized for its workspace's team: its own workspace there and, with tiles
/// on, the verb's target when [`remote_scope`] allows it. `None` for This Mac's
/// sessions.
async fn authorize_remote_session(
    app: &tauri::AppHandle,
    session: &RuntimeSessionReference,
    target: Option<&WorkspaceKey>,
) -> Result<Option<RemoteScope>, String> {
    let RuntimeSessionReference::Admitted(admitted) = session else {
        return Ok(None);
    };
    if admitted.runtime.member.slot != super::machines::RuntimeMemberSlot::Remote {
        return Ok(None);
    }
    let (workspace, on_machine) = await_blocking("remote_session_workspace", {
        let app = app.clone();
        let admitted = admitted.clone();
        move || {
            let backend = pty_backend::resolve_member_backend(&app, &admitted.runtime, true)?;
            backend.revalidate(&app)?;
            // Read under the webview's own boot, so the read hides nothing it shows.
            let boot =
                pty_viewer::main_boot().ok_or("the terminal layout has not been read yet")?;
            let snapshot = backend
                .domain()
                .layout_snapshot(&pty_viewer::main_viewer(), &boot)
                .map_err(|e| e.to_string())?;
            backend.revalidate(&app)?;
            let workspace = snapshot
                .workspaces
                .iter()
                .find(|(_, layout)| {
                    layout
                        .tabs
                        .iter()
                        .any(|tab| tab.session == admitted.session)
                })
                .map(|(key, _)| key.clone())
                .ok_or_else(|| "this terminal is not on its machine".to_string())?;
            let on_machine: BTreeSet<WorkspaceKey> = snapshot.workspaces.into_keys().collect();
            Ok::<_, String>((workspace, on_machine))
        }
    })
    .await?;
    let team = workspace_team_key(&workspace).ok_or("the workspace names no team")?;
    let machine_id = &admitted.runtime.member.machine_id;
    super::machines::authorize_terminal_machine(app, machine_id, team).await?;
    let tiles_on = app
        .try_state::<crate::flags::TilesFlag>()
        .is_some_and(|flag| flag.is_on());
    let scope = remote_scope(workspace, target, tiles_on, &on_machine, |team: &str| {
        let team = team.to_string();
        async move {
            super::machines::authorize_terminal_machine(app, machine_id, &team)
                .await
                .inspect_err(|error| {
                    log::debug!(target: "machines", "a remote tab's other workspace is refused: {error}")
                })
        }
    })
    .await;
    Ok(Some(scope))
}

/// Where a remote tab acts on its Machine: the workspace it is in there and, at
/// most, the one other workspace its verb names, once that was authorized.
#[derive(Debug, Clone, PartialEq, Eq)]
struct RemoteScope {
    current: WorkspaceKey,
    reach: Option<WorkspaceKey>,
}

/// A remote tab's scope for a verb naming `target`. It reaches past `current`
/// only with tiles on, and only to a workspace in its Machine's own layout
/// snapshot (`on_machine`), in `current`'s own org and team, whose team
/// `authorize` accepts for that Machine; `authorize` is asked nothing otherwise.
/// A personal Machine is authorized for every team, so the same-team rule is
/// what keeps another team's workspace out. A target naming no team or another
/// team, or one `authorize` refuses, stays out of reach, the same as one not on
/// the Machine.
async fn remote_scope<F, Fut>(
    current: WorkspaceKey,
    target: Option<&WorkspaceKey>,
    tiles_on: bool,
    on_machine: &BTreeSet<WorkspaceKey>,
    authorize: F,
) -> RemoteScope
where
    F: FnOnce(&str) -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let candidate = target
        .filter(|target| tiles_on && **target != current && on_machine.contains(*target))
        .and_then(|target| workspace_team_key(target).map(|team| (target, team)))
        .filter(|(_, team)| workspace_team_key(&current) == Some(*team));
    let reach = match candidate {
        Some((target, team)) => match authorize(team).await {
            Ok(()) => Some(target.clone()),
            Err(_) => None,
        },
        None => None,
    };
    RemoteScope { current, reach }
}

/// A remote verb runs only under a current private lease held by the app's own
/// private owner: checked before the verb and again after it.
fn current_private_lease(
    lease: Option<&crate::commands::auth::private_authority::PrivateAuthorityLease>,
    owner: Result<u64, String>,
) -> Result<(), String> {
    let lease = lease.ok_or("private authority unavailable")?;
    lease.validate()?;
    if owner? != lease.owner_id() {
        return Err("the private owner changed".into());
    }
    Ok(())
}

/// The lease gate for a resolved remote backend (a no-op for This Mac's).
fn check_remote_lease(
    app: &tauri::AppHandle,
    backend: &pty_backend::ResolvedTerminalBackend,
) -> Result<(), String> {
    if !backend.is_remote() {
        return Ok(());
    }
    let owner = app
        .state::<crate::commands::local_profile::LocalProfileState>()
        .snapshot()
        .map(|authority| authority.owner_id());
    current_private_lease(
        backend
            .client()
            .and_then(|client| client.private_lease())
            .as_ref(),
        owner,
    )
}

/// A remote tab acts only within its scope on its Machine: the workspace it is
/// in there, or the one other workspace [`remote_scope`] authorized. A move or
/// focus naming any other workspace (another team's, another story's, another
/// Machine's) is refused, every case alike. This Mac's tabs are not limited.
fn within_remote_workspace(
    scope: Option<&RemoteScope>,
    target: &WorkspaceKey,
) -> Result<(), LayoutError> {
    match scope {
        Some(scope) if *target != scope.current && scope.reach.as_ref() != Some(target) => {
            Err(LayoutError::UnknownWorkspace(target.clone()))
        }
        _ => Ok(()),
    }
}

/// Run a layout verb about `session` in the host that owns it, on the blocking
/// pool (a close may census the process tree, a kill reaps, and a sidecar
/// answers over its socket). A remote Machine's session is reached by its
/// admitted target once the Machine is authorized for the session's team; the
/// verb is told where its tab may act there (its own workspace).
async fn in_session_host<T, F>(
    app: tauri::AppHandle,
    label: &'static str,
    session: RuntimeSessionReference,
    verb: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&dyn TerminalDomain, &PtySessionId, Option<&RemoteScope>) -> Result<T, LayoutError>
        + Send
        + 'static,
{
    in_session_host_toward(app, label, session, None, verb).await
}

/// [`in_session_host`] for a verb that names a workspace `target`: a remote tab
/// may reach it too when [`remote_scope`] allows it.
async fn in_session_host_toward<T, F>(
    app: tauri::AppHandle,
    label: &'static str,
    session: RuntimeSessionReference,
    target: Option<&WorkspaceKey>,
    verb: F,
) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&dyn TerminalDomain, &PtySessionId, Option<&RemoteScope>) -> Result<T, LayoutError>
        + Send
        + 'static,
{
    let remote = authorize_remote_session(&app, &session, target).await?;
    await_blocking(label, move || {
        let backend = pty_backend::resolve_session_reference(&app, &session, true)?;
        check_remote_lease(&app, &backend)?;
        backend.revalidate(&app)?;
        let out = verb(
            &*backend.domain(),
            &PtySessionId::new(session.session()),
            remote.as_ref(),
        )
        .map_err(|e| e.to_string())?;
        backend.revalidate(&app)?;
        check_remote_lease(&app, &backend)?;
        Ok(out)
    })
    .await
}

/// [`in_workspace_hosts`], reaching a remote Machine's admitted member too when
/// the Machine is authorized for the workspace's team — under its current
/// private lease, checked before and after the verb.
async fn in_workspace_members<F>(
    app: tauri::AppHandle,
    label: &'static str,
    workspace: super::machines::RuntimeWorkspaceReference,
    verb: F,
) -> Result<(), String>
where
    F: Fn(&dyn TerminalDomain, &WorkspaceKey) -> Result<(), LayoutError> + Send + 'static,
{
    if !authorize_remote_workspace(&app, &workspace).await? {
        return in_workspace_hosts(app, label, workspace, verb).await;
    }
    let super::machines::RuntimeWorkspaceReference::Admitted(target) = workspace else {
        return Err("an authorized remote workspace is an admitted target".into());
    };
    await_blocking(label, move || {
        let backend = pty_backend::resolve_member_backend(&app, &target.runtime, true)?;
        check_remote_lease(&app, &backend)?;
        backend.revalidate(&app)?;
        verb(&*backend.domain(), &target.workspace).map_err(|error| error.to_string())?;
        backend.revalidate(&app)?;
        check_remote_lease(&app, &backend)
    })
    .await
}

/// Run a layout verb about one workspace in every host holding it, on the
/// blocking pool.
pub(crate) async fn in_workspace_hosts<R: tauri::Runtime, F>(
    app: tauri::AppHandle<R>,
    label: &'static str,
    workspace: super::machines::RuntimeWorkspaceReference,
    verb: F,
) -> Result<(), String>
where
    F: Fn(&dyn TerminalDomain, &WorkspaceKey) -> Result<(), LayoutError> + Send + 'static,
{
    await_blocking(label, move || match workspace {
        super::machines::RuntimeWorkspaceReference::Admitted(target) => {
            let backend = pty_backend::resolve_member_backend(&app, &target.runtime, false)?;
            backend.revalidate(&app)?;
            verb(&*backend.domain(), &target.workspace).map_err(|error| error.to_string())?;
            backend.revalidate(&app)
        }
        super::machines::RuntimeWorkspaceReference::Legacy(key) => {
            pty_backend::in_workspace_hosts(&app, |host| verb(host, &key))
        }
    })
    .await
}

/// How a layout tab's session is spawned: a command, or a shell preferring the
/// warm pool.
#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TabSpawn {
    Cold(Box<SpawnPtyArgs>),
    Warm(AttachWarmArgs),
}

impl TabSpawn {
    /// The folder the session starts in.
    fn cwd_mut(&mut self) -> &mut String {
        match self {
            TabSpawn::Cold(args) => &mut args.cwd,
            TabSpawn::Warm(args) => &mut args.target_cwd,
        }
    }
}

/// A tab's own folder on This Mac that is gone (`gone`) is not where it runs: a spawn
/// that would start there starts in its workspace's folder `ws_dir` instead, when it has
/// one. The app's two start paths, [`open_layout_tab`] and [`terminal_respawn_tab`],
/// settle a gone folder here; the host's layout never records one.
fn start_beside_gone_folder(spawn: &mut TabSpawn, gone: &Path, ws_dir: Option<&Path>) {
    let cwd = spawn.cwd_mut();
    if let Some(ws_dir) = ws_dir.filter(|_| Path::new(cwd.as_str()) == gone) {
        *cwd = ws_dir.to_string_lossy().into_owned();
    }
}

/// An agent's Relaunch (`relaunch`: it carries a scope) whose start folder `gone` is
/// gone is refused, before the ended session is reaped; a shell's Restart goes on in its
/// workspace's folder ([`start_beside_gone_folder`]).
fn refuse_relaunch_in_gone_folder(gone: &Path, relaunch: bool) -> Result<(), String> {
    if relaunch {
        return Err(format!(
            "its folder {gone:?} is gone, so the agent was not relaunched; open it again with open_workspace"
        ));
    }
    Ok(())
}

/// The folder of the workspace holding `session`, as This Mac's hosts record it.
fn recorded_workspace_folder(app: &tauri::AppHandle, session: &PtySessionId) -> Option<PathBuf> {
    let boot = webview_boot()?;
    pty_backend::layout_snapshots(app, &boot)
        .ok()?
        .into_iter()
        .flat_map(|snapshot| snapshot.workspaces.into_values())
        .find(|ws| ws.tabs.iter().any(|tab| &tab.session == session))?
        .descriptor
        .worktree_path
}

/// The workspace holding `session`'s tab, as This Mac's hosts record it. Unknown until the
/// webview has booted and read the layout.
pub(crate) fn workspace_of_session(
    app: &tauri::AppHandle,
    session: &PtySessionId,
) -> Option<WorkspaceKey> {
    let boot = webview_boot()?;
    pty_backend::layout_snapshots(app, &boot)
        .ok()?
        .into_iter()
        .flat_map(|snapshot| snapshot.workspaces.into_iter())
        .find(|(_, ws)| ws.tabs.iter().any(|tab| &tab.session == session))
        .map(|(key, _)| key)
}

/// A `terminal_open_tab` request; the session id is the tab id.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTabRequest {
    pub machine_id: String,
    pub workspace: WorkspaceKey,
    pub session: PtySessionId,
    pub descriptor: Option<WorkspaceDescriptor>,
    pub name: Option<String>,
    pub role: Option<String>,
    #[serde(default)]
    pub tags: Tags,
    pub placement: Placement,
    pub index: Option<usize>,
    pub activate: bool,
    pub spawn: TabSpawn,
    /// The tab's own folder when it runs outside the workspace's (a story seat
    /// worktree); see [`OpenTab::cwd`]. Omitted for a tab in the workspace's folder.
    #[serde(default)]
    pub cwd: Option<std::path::PathBuf>,
}

/// Every host's layout as the webview sees it: one snapshot per host, each
/// keyed by its own `epoch`.
#[tauri::command]
pub async fn terminal_layout_snapshot(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    client_boot_id: ClientBootId,
) -> Result<Vec<super::machines::RuntimeLayoutReply>, String> {
    let viewer = pty_viewer::window_viewer(&window)?;
    let read = pty_viewer::layout_read(pty_viewer::boots(), &viewer, &client_boot_id);
    if read.announces() {
        let _ = app.emit("sessions-source-changed", ());
        // A new webview boot is the frontend re-registering: re-read the
        // machine registry so connect never meets a machine the list shows
        // but the connection manager lost.
        let sync_app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = super::machines::sync_connection_manager(&sync_app).await {
                log::warn!(target: "machines", "refresh connection registry: {error}");
            }
        });
    }
    let read_app = app.clone();
    let replies = await_blocking("terminal_layout_snapshot", move || {
        pty_backend::admitted_layout_snapshots_for(&read_app, &viewer, &client_boot_id, true)
    })
    .await?;
    if !read.app_wide {
        return Ok(replies);
    }
    crate::live_hub::boot::mark("main window read the layout");
    // Read under the webview's own boot, so the restore never prunes what it shows.
    super::dashboard_launch::spawn_local_launch_restore(&app, &replies);
    // SV-7: a read of the layout is the app settling what it hosts: claim it
    // (a restore still running claims as it settles).
    let claim_app = app.clone();
    let new_boot = read.new_boot;
    let _ = await_blocking("claim held sessions", move || {
        pty_backend::claim_held_sessions(&claim_app, new_boot);
        Ok(())
    })
    .await;
    Ok(replies)
}

/// The tag a remote tab names its saved agent with: only the app's remote
/// launch writes it (SW-AGR-2: it makes the tab a wake candidate).
const TAG_REMOTE_AGENT_KEY: &str = "remoteAgentKey";

/// The remote launch tags only the app writes, beside the agent key: what a
/// recovery from the layout trusts (SW-AGR-12: a durable routine launch, its
/// prepared workspace, its launch-if-absent; a restore's launcher and work item).
const APP_REMOTE_TAGS: [&str; 6] = [
    TAG_REMOTE_AGENT_KEY,
    remote_shell::TAG_REMOTE_DURABLE,
    "remotePreparedWorkspace",
    codesense_pty_core::routine_arm::TAG_LAUNCH_IF_ABSENT,
    remote_shell::TAG_REMOTE_LAUNCHED_BY,
    remote_shell::TAG_REMOTE_WORK_ITEM,
];

/// Refuse a renderer tag write naming launch metadata, which only the app writes.
fn refuse_launch_tags<'a>(mut keys: impl Iterator<Item = &'a String>) -> Result<(), String> {
    match keys.find(|key| {
        super::dashboard_launch::is_launch_tag(key) || APP_REMOTE_TAGS.contains(&key.as_str())
    }) {
        Some(key) => Err(format!(
            "invalid tag {key:?}: launch tags are written by the app only"
        )),
        None => Ok(()),
    }
}

/// Every host's layout as the webview sees it, read without changing what it
/// sees — `None` before the webview first asked for it.
pub(crate) async fn webview_layout_snapshots(
    app: tauri::AppHandle,
) -> Option<Result<Vec<LayoutSnapshot>, String>> {
    let boot = pty_viewer::main_boot()?;
    Some(
        await_blocking("webview_layout_snapshots", move || {
            pty_backend::layout_snapshots(&app, &boot)
        })
        .await,
    )
}

#[tauri::command]
pub async fn terminal_open_tab(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: OpenTabRequest,
) -> Result<TabEntry, String> {
    let viewer = pty_viewer::window_viewer(&window)?;
    let OpenTabRequest {
        machine_id,
        workspace,
        session,
        descriptor,
        name,
        role,
        tags,
        placement,
        index,
        activate,
        spawn,
        cwd,
    } = request;
    refuse_launch_tags(tags.keys())?;
    let open = OpenTab {
        cwd,
        viewer,
        workspace,
        session,
        descriptor,
        name,
        role,
        tags,
        placement,
        index,
        activate,
    };
    open_layout_tab(app, machine_id, open, spawn).await
}

/// `main`'s boot: what every read on the app's behalf asks under.
pub(crate) fn webview_boot() -> Option<ClientBootId> {
    pty_viewer::main_boot()
}

/// Every admitted host's layout, read now on this thread (blocking); `None` before the
/// webview has booted.
pub(crate) fn member_layout_snapshots_blocking(
    app: &tauri::AppHandle,
) -> Option<Result<Vec<super::machines::RuntimeLayoutReply>, String>> {
    let boot = pty_viewer::main_boot()?;
    Some(pty_backend::admitted_layout_snapshots(app, &boot))
}

/// Every admitted host's layout, read off the main thread; `None` before the webview has
/// booted.
pub(crate) async fn webview_member_layout_snapshots(
    app: tauri::AppHandle,
) -> Option<Result<Vec<super::machines::RuntimeLayoutReply>, String>> {
    webview_layout_replies(app, true).await
}

/// [`webview_member_layout_snapshots`] of this Mac's own runtimes: no machine is asked,
/// so a slow or unreachable one never delays the read.
pub(crate) async fn webview_local_layout_snapshots(
    app: tauri::AppHandle,
) -> Option<Result<Vec<super::machines::RuntimeLayoutReply>, String>> {
    webview_layout_replies(app, false).await
}

async fn webview_layout_replies(
    app: tauri::AppHandle,
    machines: bool,
) -> Option<Result<Vec<super::machines::RuntimeLayoutReply>, String>> {
    let boot = pty_viewer::main_boot()?;
    let label = if machines {
        "webview_member_layout_snapshots"
    } else {
        "webview_local_layout_snapshots"
    };
    Some(
        await_blocking(label, move || {
            pty_backend::admitted_layout_snapshots_for(
                &app,
                &pty_viewer::main_viewer(),
                &boot,
                machines,
            )
        })
        .await,
    )
}

/// Open a layout tab — its session spawned from `spawn` on the host the tab
/// is placed on, atomically — for every start path: the frontend's tabs, the
/// MCP verbs' tabs and agent sessions. Nothing outside the layout is started.
/// SW-AN-41: a failed open never inserts a session, so its teardown (which
/// reaps a scoped launch's 0600 MCP config and what an agent launch staged for
/// the session) never fires — both are reaped here instead (a no-op for a plain
/// launch).
pub(crate) async fn open_layout_tab(
    app: tauri::AppHandle,
    machine_id: String,
    mut open: OpenTab,
    mut spawn: TabSpawn,
) -> Result<TabEntry, String> {
    let session_id = open.session.as_str().to_string();
    let reap = session_id.clone();
    let reaper = app.clone();
    await_blocking("terminal_open_tab", move || {
        if machine_id == super::machines::LOCAL_MACHINE_ID {
            if let Some(gone) = open.cwd.take_if(|dir| !dir.is_dir()) {
                let ws_dir = open
                    .descriptor
                    .as_ref()
                    .and_then(|d| d.worktree_path.as_deref());
                start_beside_gone_folder(&mut spawn, &gone, ws_dir);
            }
        }
        let spawner = app.clone();
        pty_backend::open_tab(&app, &machine_id, open, |host| {
            let host = SpawnPlacement::Exact(Box::new(host));
            tauri::async_runtime::block_on(async move {
                match spawn {
                    TabSpawn::Cold(args) => {
                        spawn_from_args(&spawner, session_id, *args, host).await
                    }
                    TabSpawn::Warm(args) => attach_warm_from_args(&spawner, session_id, args, host)
                        .await
                        .map(|_| ()),
                }
            })
        })
    })
    .await
    .inspect_err(|_| {
        super::mcp_scope::remove_scope_config(&reap);
        if let Some(launch) =
            reaper.try_state::<crate::commands::dashboard_launch::DashboardLaunchState>()
        {
            drop(launch.take_staged_agent_launch(&reap));
        }
    })
}

/// What a respawn re-projects for a scoped agent launch: the same inputs the
/// launch gave `project_mcp_scope_config`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RespawnScope {
    pub cwd: String,
    pub mcp_allow: Option<Vec<String>>,
    /// Captured effective CodeSense bridge grant; absent/null is unrestricted, [] denies all.
    pub bridge_tools: Option<Vec<String>>,
    pub account: Option<crate::commands::agent_accounts::ResolveAgentAccountInput>,
    #[serde(default)]
    pub launch_args: Option<Vec<String>>,
    pub binary: Option<String>,
    /// A named agent's relaunch, whose own settings file rides its launch line.
    #[serde(default)]
    pub agent: bool,
    /// The launch runs the launcher's default args, not an agent's.
    #[serde(default)]
    pub default_args: bool,
    /// A named agent's own environment variables, set again on the relaunch.
    #[serde(default)]
    pub agent_env: std::collections::BTreeMap<String, String>,
}

impl RespawnScope {
    pub(super) fn take_launch(&mut self) -> crate::commands::mcp_authoring::ScopeLaunch {
        crate::commands::mcp_authoring::ScopeLaunch {
            binary: self.binary.take(),
            agent: self.agent,
            default_args: self.default_args,
            agent_env: std::mem::take(&mut self.agent_env),
            bridge_tools: self.bridge_tools.take(),
            ..Default::default()
        }
    }
}

/// A respawned tab: its entry (same id, same place, now live) and, for a
/// scoped launch, the fresh scope's launch arguments for the agent's line.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RespawnedTab {
    /// Present when the fresh projection already executed the native argv.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution: Option<super::mcp_scope::ScopedExecution>,
    pub entry: TabEntry,
    pub extra_args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remove_args: Option<Vec<String>>,
}

/// Start a new process in `session`'s exited tab, under the same session id
/// and in the same place (its workspace, position, name, role and tags), for
/// Restart and Relaunch on an ended pane:
///
/// - refused while the tab or its process is still running, and for an agent's
///   Relaunch (with `scope`) whose start folder on This Mac is gone; a shell's
///   Restart there starts in its workspace's folder;
/// - the ended session is reaped on the host that holds it — the sidecar
///   answers once its teardown is complete — keeping the tab, its dashboard
///   binding and its launch provenance (nothing is audited as a kill);
/// - its old scoped MCP config is removed; with `scope`, a fresh one is
///   projected (a new one-use environment binding rides `spawn`);
/// - `spawn` runs pinned to that same host, and the tab turns live.
///
/// Returns the tab and the fresh scope's launch arguments (empty without
/// `scope`). A spawn that fails after the projection removes the fresh config
/// again, and the tab stays exited; a refused respawn touches nothing.
#[tauri::command]
pub async fn terminal_respawn_tab(
    app: tauri::AppHandle,
    machine_id: String,
    session: RuntimeSessionReference,
    spawn: TabSpawn,
    scope: Option<RespawnScope>,
) -> Result<RespawnedTab, String> {
    await_blocking("terminal_respawn_tab", move || {
        let backend = pty_backend::resolve_session_reference(&app, &session, true)?;
        if backend.machine_id() != machine_id {
            return Err("session target belongs to another machine".into());
        }
        // Refused before the ended session is reaped, so a refusal touches nothing.
        if let Some(client) =
            crate::commands::pty_backend::ResolvedTerminalBackend::client(&backend)
        {
            client.require_agent_env(
                scope
                    .as_ref()
                    .is_some_and(|scope| !scope.agent_env.is_empty()),
            )?;
        }
        let session = PtySessionId::new(session.session());
        // A shell whose own folder went away restarts in its workspace's folder. An
        // agent's Relaunch there is refused: in a seat's folder it would run in the
        // story's base worktree instead.
        let mut spawn = spawn;
        let start = PathBuf::from(spawn.cwd_mut().as_str());
        if !backend.is_remote() && !start.is_dir() {
            refuse_relaunch_in_gone_folder(&start, scope.is_some())?;
            let ws_dir = recorded_workspace_folder(&app, &session);
            start_beside_gone_folder(&mut spawn, &start, ws_dir.as_deref());
        }
        let spawner = app.clone();
        let session_id = session.as_str().to_string();
        let remove_args = std::sync::Mutex::new(None);
        let execution = Mutex::new(None);
        let projection_backend = backend.clone();
        let project = |mut scope: RespawnScope| {
            let (app, session) = (spawner.clone(), session_id.clone());
            let remove_args = &remove_args;
            let execution = &execution;
            let backend = projection_backend.clone();
            async move {
                let launch = scope.take_launch();
                let outcome =
                    crate::commands::mcp_authoring::project_mcp_scope_config_with_backend(
                        app,
                        session,
                        scope.cwd,
                        scope.mcp_allow,
                        scope.account,
                        scope.launch_args,
                        Some(launch),
                        Some(backend),
                    )
                    .await?;
                *remove_args.lock().unwrap_or_else(|e| e.into_inner()) =
                    outcome.remove_args.clone();
                *execution.lock().unwrap_or_else(|e| e.into_inner()) = outcome.execution.clone();
                Ok(outcome)
            }
        };
        let mut extra_args = Vec::new();
        let (entry, revived_args) = scoped_respawn(
            scope,
            |pending| {
                pty_backend::respawn_tab_admitted(&app, backend, &session, |host| {
                    let host = SpawnPlacement::Exact(Box::new(host));
                    tauri::async_runtime::block_on(async {
                        let project = pending.take().map(project);
                        extra_args =
                            spawn_with_fresh_scope(&session_id, project, |binding, direct| async {
                                match apply_respawn_projection(spawn, binding, direct)? {
                                    TabSpawn::Cold(args) => {
                                        spawn_from_args(&spawner, session_id.clone(), *args, host)
                                            .await
                                    }
                                    TabSpawn::Warm(args) => attach_warm_from_args(
                                        &spawner,
                                        session_id.clone(),
                                        args,
                                        host,
                                    )
                                    .await
                                    .map(|_| ()),
                                }
                            })
                            .await?;
                        Ok(())
                    })
                })
            },
            |scope| {
                let outcome = tauri::async_runtime::block_on(project(scope))?;
                // Its process already runs: the one-use spawn environment is moot.
                let _ = crate::commands::agent_accounts::consume_environment_binding(
                    &spawner,
                    outcome.environment_binding.as_deref(),
                );
                Ok(outcome.extra_args)
            },
        )?;
        Ok(RespawnedTab {
            execution: execution.into_inner().unwrap_or_else(|e| e.into_inner()),
            entry,
            extra_args: revived_args.unwrap_or(extra_args),
            remove_args: remove_args.into_inner().unwrap_or_else(|e| e.into_inner()),
        })
    })
    .await
}

/// A respawn with an optional scope for its agent's line. `respawn` hands the
/// scope to its spawn by taking it from the slot; when the host revived an
/// earlier respawn's process instead (whose finish never arrived), the spawn
/// never ran and the scope is still there: it is projected now, so the line
/// still gets the scope's launch arguments (`Some`) rather than none.
pub(crate) fn scoped_respawn<S, T>(
    scope: Option<S>,
    respawn: impl FnOnce(&mut Option<S>) -> Result<T, String>,
    reproject: impl FnOnce(S) -> Result<Vec<String>, String>,
) -> Result<(T, Option<Vec<String>>), String> {
    let mut slot = scope;
    let respawned = respawn(&mut slot)?;
    let revived_args = slot.map(reproject).transpose()?;
    Ok((respawned, revived_args))
}

/// Apply the fresh projection to the actual spawn request before any process starts.
pub(crate) fn apply_respawn_projection(
    mut spawn: TabSpawn,
    binding: Option<String>,
    execution: Option<super::mcp_scope::ScopedExecution>,
) -> Result<TabSpawn, String> {
    match &mut spawn {
        TabSpawn::Cold(args) => {
            if let Some(execution) = execution {
                args.command_argv = Some(execution.argv);
                args.native_launch = Some(NativeLaunch::Cli(execution.native_launch));
            }
            if binding.is_some() {
                args.environment_binding = binding;
            }
        }
        TabSpawn::Warm(_) if execution.is_some() => {
            return Err("a scoped direct relaunch requires a cold spawn".into());
        }
        TabSpawn::Warm(_) => {}
    }
    Ok(spawn)
}

/// A respawn's spawn with an optional fresh scope: `project` runs first and its
/// one-use environment binding rides `spawn`; the scope's launch arguments are
/// returned. A spawn that fails after the projection removes the fresh config
/// again — it has no session to be reaped with.
pub(crate) async fn spawn_with_fresh_scope<P, S, F>(
    session_id: &str,
    project: Option<P>,
    spawn: S,
) -> Result<Vec<String>, String>
where
    P: std::future::Future<Output = Result<super::mcp_scope::ScopeOutcome, String>>,
    S: FnOnce(Option<String>, Option<super::mcp_scope::ScopedExecution>) -> F,
    F: std::future::Future<Output = Result<(), String>>,
{
    let (extra_args, binding, execution, projected) = match project {
        Some(project) => {
            let outcome = project.await?;
            (
                outcome.extra_args,
                outcome.environment_binding,
                outcome.execution,
                true,
            )
        }
        None => (Vec::new(), None, None, false),
    };
    spawn(binding, execution).await.inspect_err(|_| {
        if projected {
            super::mcp_scope::remove_scope_config(session_id);
        }
    })?;
    Ok(extra_args)
}

#[tauri::command]
pub async fn terminal_close_tab(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session: RuntimeSessionReference,
    mode: CloseMode,
) -> Result<CloseOutcome, String> {
    let viewer = pty_viewer::window_viewer(&window)?;
    close_tab_as(app, viewer, session, mode).await
}

/// Close `session`'s entry for `viewer`: the calling window's, or `main`'s for a caller
/// with no window (an MCP verb).
pub(crate) async fn close_tab_as(
    app: tauri::AppHandle,
    viewer: ViewerId,
    session: RuntimeSessionReference,
    mode: CloseMode,
) -> Result<CloseOutcome, String> {
    let remote = match &session {
        RuntimeSessionReference::Admitted(target) => Some((**target).clone()),
        RuntimeSessionReference::Legacy(_) => None,
    };
    let launch_app = app.clone();
    let outcome = in_session_host(
        app,
        "terminal_close_tab",
        session,
        move |host, session, _| host.close_tab(&viewer, session, mode),
    )
    .await;
    // A remote tab closed for good is no longer one of this app's launches; one
    // moved to the background still runs and stays.
    if let (Some(target), Ok(CloseOutcome::Killed | CloseOutcome::Removed)) = (remote, &outcome) {
        let launch = launch_app.state::<super::dashboard_launch::DashboardLaunchState>();
        // By machine and session: the admission a close names moves on each
        // reconnect, the launch's record keeps the one it opened under.
        if let Some(record) = launch
            .remote_shell_on_machine(&target.runtime.member.machine_id, target.session.as_str())
        {
            launch.abort(&record.handle);
            super::dashboard_launch::emit_session_state_changed(&launch_app);
        }
    }
    outcome
}

#[tauri::command]
pub async fn terminal_place_tab(
    app: tauri::AppHandle,
    session: RuntimeSessionReference,
    workspace: WorkspaceKey,
    placement: Placement,
    index: Option<usize>,
    descriptor: Option<WorkspaceDescriptor>,
) -> Result<(), String> {
    let target = workspace.clone();
    let (rebind_app, moved) = (app.clone(), session.session().to_string());
    in_session_host_toward(
        app,
        "terminal_place_tab",
        session,
        Some(&target),
        move |host, session, remote| {
            place_tab_in(
                host, session, remote, &workspace, placement, index, descriptor,
            )
        },
    )
    .await?;
    // A seat's tab placed in another workspace takes its session's room with it.
    tauri::async_runtime::spawn(async move {
        super::dashboard_launch::rebind_moved_seat(&rebind_app, &moved).await;
    });
    Ok(())
}

/// `terminal_place_tab` in the session's host: the entry moves, its session and process
/// with it. A remote tab moves only within its scope there (Hide, back to the strip, or
/// with tiles on another workspace on its Machine whose team the Machine is authorized
/// for): never into another Machine's or an unauthorized team's layout. Placed in a
/// workspace other than its own, it sends no descriptor: the target's stays as it is,
/// and a target gone since the scope was read is refused, not created again.
fn place_tab_in(
    host: &dyn TerminalDomain,
    session: &PtySessionId,
    remote: Option<&RemoteScope>,
    workspace: &WorkspaceKey,
    placement: Placement,
    index: Option<usize>,
    descriptor: Option<WorkspaceDescriptor>,
) -> Result<(), LayoutError> {
    within_remote_workspace(remote, workspace)?;
    let descriptor = match remote {
        Some(scope) if *workspace != scope.current => None,
        _ => descriptor,
    };
    host.place_tab(session, workspace, placement, index, descriptor)
}

/// A person renames a tab (the tab bar, `rename_terminal_tab`): the name is kept through a
/// later role claim. The app's own renames use [`rename_tab_as_app`].
#[tauri::command]
pub async fn terminal_rename_tab(
    app: tauri::AppHandle,
    session: RuntimeSessionReference,
    name: String,
) -> Result<(), String> {
    if let Some(launch) = app.try_state::<super::dashboard_launch::DashboardLaunchState>() {
        launch.mark_name_set_by_person(session.session(), &name);
    }
    rename_tab_as_app(app.clone(), session.clone(), name).await?;
    super::dashboard_launch::tag_bound_launch(&app, session.session()).await;
    Ok(())
}

/// Rename a tab on the app's own behalf (a role claim, a handoff): the layout host shows
/// the new name at once; who named the tab is not recorded.
pub(crate) async fn rename_tab_as_app(
    app: tauri::AppHandle,
    session: RuntimeSessionReference,
    name: String,
) -> Result<(), String> {
    in_session_host(
        app,
        "terminal_rename_tab",
        session,
        move |host, session, _| host.rename_tab(session, name),
    )
    .await
}

#[tauri::command]
pub async fn terminal_move_tab(
    app: tauri::AppHandle,
    session: RuntimeSessionReference,
    to_index: usize,
) -> Result<(), String> {
    in_session_host(
        app,
        "terminal_move_tab",
        session,
        move |host, session, _| host.move_tab(session, to_index),
    )
    .await
}

/// Focus `session` in `workspace` — in the session's host — or clear the
/// focus in every host holding the workspace.
#[tauri::command]
pub async fn terminal_set_active(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    workspace: super::machines::RuntimeWorkspaceReference,
    session: Option<RuntimeSessionReference>,
) -> Result<(), String> {
    let viewer = pty_viewer::window_viewer(&window)?;
    if let (super::machines::RuntimeWorkspaceReference::Admitted(workspace), Some(session)) =
        (&workspace, &session)
    {
        match session {
            RuntimeSessionReference::Admitted(session) if session.runtime == workspace.runtime => {}
            _ => {
                return Err(
                    "active session does not belong to the selected workspace member".into(),
                )
            }
        }
    }
    match session {
        Some(session) => {
            let target = super::machines::RuntimeWorkspaceReference::workspace(&workspace).clone();
            in_session_host_toward(
                app,
                "terminal_set_active",
                session,
                Some(&target),
                move |host, session, remote| {
                    within_remote_workspace(remote, workspace.workspace())?;
                    host.set_active(&viewer, workspace.workspace(), Some(session))
                },
            )
            .await
        }
        None => {
            in_workspace_members(
                app,
                "terminal_set_active",
                workspace,
                move |host, workspace| host.set_active(&viewer, workspace, None),
            )
            .await
        }
    }
}

#[tauri::command]
pub async fn terminal_set_grid(
    app: tauri::AppHandle,
    workspace: super::machines::RuntimeWorkspaceReference,
    grid: GridState,
) -> Result<(), String> {
    in_workspace_hosts(
        app,
        "terminal_set_grid",
        workspace,
        move |host, workspace| host.set_grid(workspace, grid.clone()),
    )
    .await
}

#[tauri::command]
pub async fn terminal_set_view_hint(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    session: RuntimeSessionReference,
    hint: ViewHint,
) -> Result<(), String> {
    let viewer = pty_viewer::window_viewer(&window)?;
    in_session_host(
        app,
        "terminal_set_view_hint",
        session,
        move |host, session, _| host.set_view_hint(&viewer, session, hint),
    )
    .await
}

#[tauri::command]
pub async fn terminal_set_tags(
    app: tauri::AppHandle,
    session: RuntimeSessionReference,
    patch: TagPatch,
) -> Result<(), String> {
    refuse_launch_tags(patch.keys())?;
    in_session_host(
        app,
        "terminal_set_tags",
        session,
        move |host, session, _| host.set_tags(session, patch),
    )
    .await
}

#[tauri::command]
pub async fn terminal_set_descriptor(
    app: tauri::AppHandle,
    workspace: super::machines::RuntimeWorkspaceReference,
    descriptor: WorkspaceDescriptor,
) -> Result<(), String> {
    in_workspace_hosts(
        app,
        "terminal_set_descriptor",
        workspace,
        move |host, workspace| host.set_descriptor(workspace, descriptor.clone()),
    )
    .await
}

#[tauri::command]
pub async fn terminal_close_workspace(
    app: tauri::AppHandle,
    workspace: super::machines::RuntimeWorkspaceReference,
) -> Result<(), String> {
    in_workspace_hosts(
        app,
        "terminal_close_workspace",
        workspace,
        move |host, workspace| host.close_workspace(workspace),
    )
    .await
}

#[cfg(test)]
mod tests {

    #[test]
    fn managed_activity_preparation_failure_never_falls_back_to_a_plain_launch() {
        let line = super::observed_launch_line(
            Err(codesense_pty_core::domain::PortUnavailable(
                "host update required".into(),
            )),
            "claude --continue",
        );
        assert_eq!(line.unwrap_err(), "host update required");
    }
    use super::*;

    /// A relaunch's scope carries the named agent's env as the renderer sends it.
    #[test]
    fn a_relaunch_scope_carries_the_agents_env() {
        let scope: RespawnScope = serde_json::from_value(serde_json::json!({
            "cwd": "/wt",
            "mcpAllow": [],
            "binary": "claude",
            "agent": true,
            "agentEnv": { "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1" },
        }))
        .unwrap();
        assert_eq!(
            scope
                .agent_env
                .get("CLAUDE_CODE_DISABLE_AUTO_MEMORY")
                .map(String::as_str),
            Some("1")
        );
        let plain: RespawnScope =
            serde_json::from_value(serde_json::json!({ "cwd": "/wt", "mcpAllow": null })).unwrap();
        assert!(plain.agent_env.is_empty());
    }

    #[test]
    fn the_renderer_cannot_write_launch_tags() {
        let patch = TagPatch::from([("hidden".to_string(), Some("tab".to_string()))]);
        assert_eq!(refuse_launch_tags(patch.keys()), Ok(()));
        for key in [
            "launchHandle",
            "launchAgentRevision",
            "launcher",
            "launchTeam",
        ] {
            let forged = TagPatch::from([
                ("hidden".to_string(), None),
                (
                    key.to_string(),
                    Some("acme/backend/controller@2".to_string()),
                ),
            ]);
            let refused = refuse_launch_tags(forged.keys()).unwrap_err();
            assert!(refused.starts_with("invalid tag"), "{refused}");
        }
        let tags = Tags::from([("launchHandle".to_string(), "h".to_string())]);
        assert!(refuse_launch_tags(tags.keys()).is_err());
        // SW-AGR-2: nor can it forge the agent a remote tab runs.
        let forged = TagPatch::from([("remoteAgentKey".to_string(), Some("acme/x/barb".into()))]);
        assert!(refuse_launch_tags(forged.keys()).is_err());
        // SW-AGR-12: nor the marks a recovery trusts: a durable launch, its
        // prepared workspace, its launch-if-absent.
        for key in [
            "remoteDurable",
            "remotePreparedWorkspace",
            "remoteLaunchIfAbsent",
            "remoteLaunchedBy",
            "remoteWorkItem",
        ] {
            let forged = TagPatch::from([(key.to_string(), Some("1".to_string()))]);
            let refused = refuse_launch_tags(forged.keys()).unwrap_err();
            assert!(refused.starts_with("invalid tag"), "{key}: {refused}");
            let tags = Tags::from([(key.to_string(), "1".to_string())]);
            assert!(refuse_launch_tags(tags.keys()).is_err(), "{key}");
        }
    }

    use crate::test_support::source_guard::production_text;

    /// The production source (each file's text before its test module) of
    /// every `.rs` file under `src/` but the test modules' own files, by path.
    fn production_sources() -> Vec<(std::path::PathBuf, String)> {
        fn walk(dir: &std::path::Path, out: &mut Vec<(std::path::PathBuf, String)>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, out);
                } else if path.extension().is_some_and(|ext| ext == "rs")
                    && path.file_name().is_some_and(|name| name != "tests.rs")
                {
                    let text = std::fs::read_to_string(&path).unwrap();
                    let production = production_text(&text);
                    out.push((path, production));
                }
            }
        }
        let mut out = Vec::new();
        walk(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut out,
        );
        out
    }

    /// The files whose production code calls `needle` (outside comments and
    /// the callee's own definition).
    fn files_calling(needle: &str) -> Vec<String> {
        let definition = format!("fn {needle}");
        let mut files: Vec<String> = production_sources()
            .into_iter()
            .filter(|(_, text)| {
                text.lines().any(|line| {
                    !line.trim_start().starts_with("//")
                        && !line.contains(&definition)
                        && line.contains(needle)
                })
            })
            .map(|(path, _)| path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        files.sort();
        files
    }

    /// AC-9: the key carries the team, so two teams' same-named workspaces —
    /// a `root:owner/repo`, every team's `git-sync` — never share a layout, and
    /// a story keys by its `story_id` as the frontend's story workspace does.
    #[test]
    fn the_workspace_key_carries_the_team() {
        let core = team_key("acme", Some("core"));
        let infra = team_key("acme", Some("infra"));
        assert_eq!(core, "acme:core");
        assert_eq!(team_key("acme", None), "acme:_none");
        assert_eq!(parse_team_key(&core), ("acme", Some("core")));
        assert_eq!(
            parse_team_key(&team_key("acme/app", None)),
            ("acme/app", None)
        );
        assert_eq!(
            workspace_key(&core, "SW-RT-7b").as_str(),
            "acme:core|SW-RT-7b"
        );
        assert_ne!(
            workspace_key(&core, "notes"),
            workspace_key(&infra, "notes")
        );
        assert_ne!(
            workspace_key(&core, "root:acme/app"),
            workspace_key(&infra, "root:acme/app")
        );
    }

    /// A remote Machine's layout verb is authorized for the team its workspace
    /// key carries: two teams' same workspace id name two different teams, and
    /// a key without a team names none.
    #[test]
    fn a_remote_verb_names_the_team_of_its_workspace_key() {
        let core = workspace_key(&team_key("acme", Some("core")), "W");
        let infra = workspace_key(&team_key("acme", Some("infra")), "W");
        assert_eq!(workspace_team_key(&core), Some("acme:core"));
        assert_eq!(workspace_team_key(&infra), Some("acme:infra"));
        assert_eq!(workspace_team_key(&WorkspaceKey::new("no-team")), None);
        assert_eq!(workspace_team_key(&WorkspaceKey::new("|W")), None);
    }

    /// A remote layout verb runs only under the current private lease of the
    /// app's own private owner: a revoked lease, a missing one, or another
    /// owner's is refused.
    #[test]
    fn a_remote_verb_is_refused_without_its_owners_current_lease() {
        let (lease, revoke) = crate::commands::auth::private_authority::test_lease(41);
        assert_eq!(current_private_lease(Some(&lease), Ok(41)), Ok(()));
        assert!(current_private_lease(Some(&lease), Ok(42)).is_err());
        assert!(current_private_lease(Some(&lease), Err("no private owner".into())).is_err());
        assert!(current_private_lease(None, Ok(41)).is_err());
        revoke();
        assert!(current_private_lease(Some(&lease), Ok(41)).is_err());
    }

    /// A remote tab is moved or focused within the workspace it is in on its
    /// Machine and, with tiles on, in another workspace there only when that
    /// workspace is in the Machine's own layout snapshot, in the tab's own org
    /// and team, and the Machine is authorized for that team. A personal
    /// Machine is authorized for every team, so the same-team rule is what
    /// keeps another team's or org's workspace out. Every other target is
    /// refused alike, so the refusal tells no case apart; This Mac's tabs are
    /// not limited.
    #[test]
    fn a_remote_tab_reaches_only_an_authorized_workspace_on_its_machine() {
        use std::cell::RefCell;
        use std::collections::BTreeSet;

        let core = workspace_key(&team_key("acme", Some("core")), "W");
        let core_story = workspace_key(&team_key("acme", Some("core")), "story");
        let infra = workspace_key(&team_key("acme", Some("infra")), "W");
        let other_org = workspace_key(&team_key("globex", Some("core")), "W");
        let teamless = WorkspaceKey::new("W");
        // Another Machine's workspace is not in this Machine's snapshot.
        let elsewhere = workspace_key(&team_key("acme", Some("core")), "elsewhere");
        let on_machine: BTreeSet<WorkspaceKey> = [
            core.clone(),
            core_story.clone(),
            infra.clone(),
            other_org.clone(),
            teamless.clone(),
        ]
        .into();
        let core_team = team_key("acme", Some("core"));

        let runtime = tokio::runtime::Runtime::new().unwrap();
        let asked = RefCell::new(Vec::<String>::new());
        // A personal Machine: authorized for every team it is asked about.
        let admits = std::cell::Cell::new(true);
        let reach = |tiles_on: bool, target: &WorkspaceKey| {
            asked.borrow_mut().clear();
            let scope = runtime.block_on(remote_scope(
                core.clone(),
                Some(target),
                tiles_on,
                &on_machine,
                |team: &str| {
                    asked.borrow_mut().push(team.to_string());
                    let ok = admits.get();
                    async move {
                        if ok {
                            Ok(())
                        } else {
                            Err("not authorized".to_string())
                        }
                    }
                },
            ));
            within_remote_workspace(Some(&scope), target)
        };
        let refused = |target: &WorkspaceKey| Err(LayoutError::UnknownWorkspace(target.clone()));

        // Its own workspace, flag on or off, asks no authorization.
        assert_eq!(reach(true, &core), Ok(()));
        assert_eq!(reach(false, &core), Ok(()));
        assert!(asked.borrow().is_empty());
        // Another workspace of its own team in the Machine's snapshot.
        assert_eq!(reach(true, &core_story), Ok(()));
        assert_eq!(*asked.borrow(), [core_team.clone()]);
        // The cross-team case: in the snapshot, and the personal Machine would
        // authorize its team, but it is not the tab's own team. The refusal is
        // the same value as for a workspace not on the Machine.
        assert_eq!(reach(true, &infra), refused(&infra));
        assert!(asked.borrow().is_empty());
        // Another org's team of the same name: refused alike.
        assert_eq!(reach(true, &other_org), refused(&other_org));
        assert!(asked.borrow().is_empty());
        // A team-scoped Machine not authorized for the tab's own team.
        admits.set(false);
        assert_eq!(reach(true, &core_story), refused(&core_story));
        assert_eq!(*asked.borrow(), [core_team.clone()]);
        admits.set(true);
        // Not in the Machine's snapshot (another Machine's): refused unasked.
        assert_eq!(reach(true, &elsewhere), refused(&elsewhere));
        assert!(asked.borrow().is_empty());
        // A workspace naming no team: refused unasked.
        assert_eq!(reach(true, &teamless), refused(&teamless));
        assert!(asked.borrow().is_empty());
        // Flag off: today's rule, every other workspace refused, none asked.
        for target in [&core_story, &infra, &other_org, &elsewhere, &teamless] {
            assert_eq!(reach(false, target), refused(target));
            assert!(asked.borrow().is_empty());
        }
        // A scope reaches only the target it was authorized for.
        let scope = runtime.block_on(remote_scope(
            core.clone(),
            Some(&core_story),
            true,
            &on_machine,
            |_: &str| async { Ok(()) },
        ));
        assert_eq!(within_remote_workspace(Some(&scope), &core), Ok(()));
        assert_eq!(
            within_remote_workspace(Some(&scope), &infra),
            refused(&infra)
        );
        // A verb with no target reaches only its own workspace.
        let scope = runtime.block_on(remote_scope(
            core.clone(),
            None,
            true,
            &on_machine,
            |_: &str| async { Ok(()) },
        ));
        assert_eq!(
            within_remote_workspace(Some(&scope), &core_story),
            refused(&core_story)
        );
        // This Mac's tabs are not limited, flag on or off.
        assert_eq!(within_remote_workspace(None, &infra), Ok(()));
        assert_eq!(within_remote_workspace(None, &elsewhere), Ok(()));
    }

    /// A terminal moved into a tile is placed in its own workspace's background by
    /// `terminal_place_tab`: the same session and process, never respawned, still
    /// hearing what is written to it after the move.
    #[test]
    fn placing_a_tab_keeps_its_session() {
        use codesense_pty_core::domain::TerminalDomainEvent;
        use codesense_pty_core::layout::{EntryState, ServerIdentity};
        use codesense_pty_core::runner::{LocalPtyRunner, PtyRunner};
        use codesense_pty_core::TerminalHost;
        use codesense_session_server::testing::{registration, sh_spec, wait_until, RecordingSink};
        use std::sync::Arc;

        let runtime = tokio::runtime::Runtime::new().unwrap();
        let events = Arc::new(RecordingSink::default());
        let host = TerminalHost::new(
            ServerIdentity::ephemeral("place-test"),
            events.clone(),
            runtime.handle().clone(),
        );
        let id = format!("place-{}", std::process::id());
        let session = PtySessionId::new(&id);
        let workspace = WorkspaceKey::new("place-home");
        let viewer = ViewerId::new("app");
        let entries = || {
            host.layout_snapshot(&viewer, &ClientBootId::new("boot"))
                .unwrap()
                .workspaces
                .get(&workspace)
                .map(|ws| {
                    ws.tabs
                        .iter()
                        .map(|t| (t.session.clone(), t.placement, t.state.clone()))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
        };
        entries();
        host.open_tab(
            OpenTab {
                cwd: None,
                viewer: viewer.clone(),
                workspace: workspace.clone(),
                session: session.clone(),
                descriptor: Some(WorkspaceDescriptor {
                    display_name: "home".into(),
                    kind: "root".into(),
                    ..WorkspaceDescriptor::default()
                }),
                name: None,
                role: None,
                tags: Default::default(),
                placement: Placement::Tab,
                index: None,
                activate: true,
            },
            Box::new(|| {
                let pty = runtime
                    .block_on(LocalPtyRunner.spawn(sh_spec(&id, "cat")))
                    .map_err(String::from)?;
                host.register(pty, registration(&id, None, false))
            }),
        )
        .unwrap();
        assert_eq!(
            entries(),
            vec![(session.clone(), Placement::Tab, EntryState::Live)]
        );

        place_tab_in(
            &host,
            &session,
            None,
            &workspace,
            Placement::Background,
            None,
            None,
        )
        .unwrap();
        assert_eq!(
            entries(),
            vec![(session.clone(), Placement::Background, EntryState::Live)]
        );
        assert_eq!(host.has_session(&session), Ok(true));
        host.write(&session, b"AFTER-THE-MOVE\n", InputOrigin::Person)
            .unwrap();
        assert!(
            wait_until(|| events.output(&id).contains("AFTER-THE-MOVE")),
            "{}",
            events.output(&id)
        );
        assert!(!events.events().iter().any(|event| matches!(
            event,
            TerminalDomainEvent::SessionRemoved { session: removed, .. } if *removed == session
        )));
        host.close_tab(&viewer, &session, CloseMode::Kill).unwrap();
    }

    /// A remote tab placed in another workspace on its Machine leaves that
    /// workspace's descriptor as it is, and is refused, not recreated, when the
    /// workspace is gone; only its own workspace takes the descriptor it sends.
    #[test]
    fn a_remote_reach_neither_rewrites_nor_recreates_its_target() {
        use codesense_pty_core::layout::ServerIdentity;
        use codesense_pty_core::runner::{LocalPtyRunner, PtyRunner};
        use codesense_pty_core::TerminalHost;
        use codesense_session_server::testing::{registration, sh_spec, RecordingSink};
        use std::sync::Arc;

        let runtime = tokio::runtime::Runtime::new().unwrap();
        let host = TerminalHost::new(
            ServerIdentity::ephemeral("reach-test"),
            Arc::new(RecordingSink::default()),
            runtime.handle().clone(),
        );
        let id = format!("reach-{}", std::process::id());
        let session = PtySessionId::new(&id);
        let home = WorkspaceKey::new("reach-home");
        let other = WorkspaceKey::new("reach-other");
        let gone = WorkspaceKey::new("reach-gone");
        let viewer = ViewerId::new("app");
        let named = |name: &str| WorkspaceDescriptor {
            display_name: name.into(),
            kind: "root".into(),
            ..WorkspaceDescriptor::default()
        };
        let described = |workspace: &WorkspaceKey| {
            host.layout_snapshot(&viewer, &ClientBootId::new("boot"))
                .unwrap()
                .workspaces
                .get(workspace)
                .map(|ws| ws.descriptor.display_name.clone())
        };
        let open = |id: &str, workspace: &WorkspaceKey, name: &str| {
            let session = PtySessionId::new(id);
            host.open_tab(
                OpenTab {
                    cwd: None,
                    viewer: viewer.clone(),
                    workspace: workspace.clone(),
                    session: session.clone(),
                    descriptor: Some(named(name)),
                    name: None,
                    role: None,
                    tags: Default::default(),
                    placement: Placement::Tab,
                    index: None,
                    activate: true,
                },
                Box::new(|| {
                    let pty = runtime
                        .block_on(LocalPtyRunner.spawn(sh_spec(id, "cat")))
                        .map_err(String::from)?;
                    host.register(pty, registration(id, None, false))
                }),
            )
            .unwrap();
            session
        };
        described(&home);
        open(&id, &home, "home");
        // Another tab keeps the other workspace open.
        let keeper = open(&format!("{id}-keeper"), &other, "other");

        let reaching = |target: &WorkspaceKey| RemoteScope {
            current: home.clone(),
            reach: Some(target.clone()),
        };
        let scope = reaching(&other);
        place_tab_in(
            &host,
            &session,
            Some(&scope),
            &other,
            Placement::Tab,
            None,
            Some(named("rewritten")),
        )
        .unwrap();
        assert_eq!(described(&other).as_deref(), Some("other"));

        let scope = reaching(&gone);
        assert_eq!(
            place_tab_in(
                &host,
                &session,
                Some(&scope),
                &gone,
                Placement::Tab,
                None,
                Some(named("recreated")),
            ),
            Err(LayoutError::UnknownWorkspace(gone.clone()))
        );
        assert_eq!(described(&gone), None);

        // Its own workspace still takes the descriptor it sends.
        let scope = reaching(&other);
        place_tab_in(
            &host,
            &session,
            Some(&scope),
            &home,
            Placement::Tab,
            None,
            Some(named("home, renamed")),
        )
        .unwrap();
        assert_eq!(described(&home).as_deref(), Some("home, renamed"));
        host.close_tab(&viewer, &session, CloseMode::Kill).unwrap();
        host.close_tab(&viewer, &keeper, CloseMode::Kill).unwrap();
    }

    /// A remote verb reaches a Machine only for a team it is visible to: a
    /// personal machine, or one shared with that very team — never one shared
    /// with another team, This Mac, or an unlisted id.
    #[test]
    fn a_remote_verb_is_refused_for_a_machine_hidden_from_the_team() {
        use super::super::machines::registry::Scope;
        use super::super::machines::{
            terminal_machine_visible, MachineCapabilities, MachineStatus, MachineSummary,
        };
        let machine = |id: &str, kind: &'static str, scope: Option<Scope>| MachineSummary {
            machine_id: id.into(),
            kind,
            label: id.into(),
            scope,
            declaration: None,
            binding: None,
            can_publish: true,
            remote_mcp_control: false,
            status: MachineStatus::Idle,
            attention: 0,
            capabilities: MachineCapabilities {
                agent_callbacks: false,
            },
            machine_stats: None,
            machine_stats_supported: None,
            terminal_server: None,
        };
        let team = |team: &str| {
            Some(Scope::Team {
                org_slug: "acme".into(),
                team: team.into(),
            })
        };
        let listed = [
            machine("personal", "ssh", Some(Scope::Personal)),
            machine("core-box", "ssh", team("core")),
            machine("infra-box", "ssh", team("infra")),
            machine("local", "local", None),
        ];
        assert!(terminal_machine_visible(
            &listed, "personal", "acme", "core"
        ));
        assert!(terminal_machine_visible(
            &listed, "core-box", "acme", "core"
        ));
        assert!(!terminal_machine_visible(
            &listed,
            "infra-box",
            "acme",
            "core"
        ));
        assert!(!terminal_machine_visible(
            &listed, "core-box", "other", "core"
        ));
        assert!(!terminal_machine_visible(&listed, "local", "acme", "core"));
        assert!(!terminal_machine_visible(&listed, "gone", "acme", "core"));
    }

    /// AC-9: `workspace_key` is the ONE place a workspace key is minted.
    #[test]
    fn the_workspace_key_is_minted_in_one_place() {
        assert_eq!(files_calling("WorkspaceKey::new("), ["pty_layout.rs"]);
    }

    /// Every terminal the user, a dashboard, or an MCP verb starts is opened
    /// through the host's layout — spawned and placed at once by
    /// `open_layout_tab` — so nothing started outside it is left for the quit
    /// reap. Only the warm pool spawns outside it, its members unplaced until a
    /// layout open hands one off.
    #[test]
    fn every_start_path_opens_through_the_layout() {
        assert_eq!(files_calling("spawn_from_args("), ["pty_layout.rs"]);
        assert_eq!(files_calling("attach_warm_from_args("), ["pty_layout.rs"]);
        assert_eq!(files_calling("spawn_pty_inner("), ["pty.rs", "pty_host.rs"]);
        let open_paths = files_calling("open_layout_tab(");
        for caller in ["mcp_workspace.rs", "handler.rs", "pty_layout.rs"] {
            assert!(
                open_paths.iter().any(|f| f == caller),
                "{caller} opens through the layout"
            );
        }
    }

    /// The wire shape the frontend sends: a camelCase request whose spawn
    /// source is tagged by `kind` and carries the existing spawn inputs.
    #[test]
    fn an_open_tab_request_deserializes_from_the_frontend_shape() {
        let request: OpenTabRequest = serde_json::from_value(serde_json::json!({
            "machineId": "local",
            "workspace": "root:acme/app",
            "session": "shell-1",
            "descriptor": { "displayName": "app", "kind": "root", "worktreePath": "/w" },
            "placement": "tab",
            "activate": true,
            "spawn": {
                "kind": "warm",
                "targetCwd": "/w",
                "size": { "cols": 80, "rows": 24 },
                "workspaceId": "root:acme/app"
            }
        }))
        .expect("the frontend shape deserializes");
        assert_eq!(request.machine_id, "local");
        assert_eq!(request.session.as_str(), "shell-1");
        assert_eq!(
            request.descriptor.map(|d| d.display_name).as_deref(),
            Some("app")
        );
        assert!(request.tags.is_empty() && request.index.is_none());
        match request.spawn {
            TabSpawn::Warm(args) => {
                assert_eq!(args.target_cwd, "/w");
                assert_eq!(args.workspace_id.as_deref(), Some("root:acme/app"));
            }
            TabSpawn::Cold(_) => panic!("expected a warm spawn"),
        }

        let cold: TabSpawn = serde_json::from_value(serde_json::json!({
            "kind": "cold",
            "command": "claude",
            "cwd": "/w",
            "size": { "cols": 80, "rows": 24 },
            "interactive": true
        }))
        .expect("a cold spawn deserializes");
        match cold {
            TabSpawn::Cold(args) => assert_eq!(args.interactive, Some(true)),
            TabSpawn::Warm(_) => panic!("expected a cold spawn"),
        }
    }

    /// A spawn that would start in a tab's own folder that is gone starts in its
    /// workspace's folder; any other start folder, or a workspace without a folder,
    /// is left as it is.
    #[test]
    fn a_spawn_in_a_gone_tab_folder_starts_in_the_workspace_folder() {
        let size = serde_json::json!({ "cols": 80, "rows": 24 });
        let warm = |cwd: &str| -> TabSpawn {
            serde_json::from_value(
                serde_json::json!({ "kind": "warm", "targetCwd": cwd, "size": size }),
            )
            .unwrap()
        };
        let cold = |cwd: &str| -> TabSpawn {
            serde_json::from_value(
                serde_json::json!({ "kind": "cold", "command": "zsh", "cwd": cwd, "size": size }),
            )
            .unwrap()
        };
        let (gone, base) = (Path::new("/w/app-seat-dev"), Path::new("/w/app"));
        for mut spawn in [warm("/w/app-seat-dev"), cold("/w/app-seat-dev")] {
            start_beside_gone_folder(&mut spawn, gone, Some(base));
            assert_eq!(spawn.cwd_mut().as_str(), "/w/app");
        }
        let mut elsewhere = warm("/home/me");
        start_beside_gone_folder(&mut elsewhere, gone, Some(base));
        assert_eq!(elsewhere.cwd_mut().as_str(), "/home/me");
        let mut no_folder = cold("/w/app-seat-dev");
        start_beside_gone_folder(&mut no_folder, gone, None);
        assert_eq!(no_folder.cwd_mut().as_str(), "/w/app-seat-dev");
    }

    /// An agent's Relaunch in a folder that is gone is refused (it would run in the
    /// workspace's folder, a seat's story base worktree); a shell's Restart is not.
    #[test]
    fn a_relaunch_in_a_gone_folder_is_refused_and_a_restart_is_not() {
        let gone = Path::new("/w/app-seat-dev");
        let refused = refuse_relaunch_in_gone_folder(gone, true).unwrap_err();
        assert!(refused.contains("/w/app-seat-dev"), "{refused}");
        assert!(refuse_relaunch_in_gone_folder(gone, false).is_ok());
        // The refusal comes before the ended session is reaped and before any
        // folder is moved.
        let source = include_str!("pty_layout.rs");
        let start = source.find("pub async fn terminal_respawn_tab(").unwrap();
        let body = &source[start..start + source[start..].find("\n}\n").unwrap()];
        let refuse = body.find("refuse_relaunch_in_gone_folder(").unwrap();
        assert!(refuse < body.find("start_beside_gone_folder(").unwrap());
        assert!(refuse < body.find("respawn_tab_admitted(").unwrap());
        assert!(
            !body.contains("scope.cwd ="),
            "a scope never follows a gone folder"
        );
    }

    /// A Relaunch the host answers by reviving an earlier respawn's process (its
    /// spawn never runs) still gets the scope's launch arguments — its line
    /// keeps its MCP allowlist; a spawned respawn's scope is projected once, by
    /// its spawn; an unscoped one projects nothing.
    #[test]
    fn a_revived_relaunch_still_gets_its_scope_args() {
        let reproject = |scope: &str| Ok(vec!["--mcp-config".to_string(), format!("/{scope}")]);

        let revived = scoped_respawn(Some("s1"), |_slot| Ok("entry"), reproject).unwrap();
        assert_eq!(
            revived,
            (
                "entry",
                Some(vec!["--mcp-config".to_string(), "/s1".to_string()])
            )
        );

        let spawned = scoped_respawn(
            Some("s1"),
            |slot| {
                assert_eq!(slot.take(), Some("s1"), "the spawn projects it");
                Ok("entry")
            },
            |_| panic!("a spawned respawn is not projected twice"),
        )
        .unwrap();
        assert_eq!(spawned, ("entry", None));

        let unscoped = scoped_respawn(None::<&str>, |_| Ok("entry"), |_| panic!("no scope"));
        assert_eq!(unscoped, Ok(("entry", None)));

        let refused = scoped_respawn(
            Some("s1"),
            |_| Err::<&str, _>("still running".to_string()),
            |_| panic!("a refused respawn projects nothing"),
        );
        assert_eq!(refused, Err("still running".to_string()));
    }

    /// A respawn's glue: the fresh scope's binding rides the spawn and its
    /// arguments come back; a spawn that fails after the projection removes
    /// the fresh config; without a scope nothing is projected or removed.
    #[test]
    fn a_respawn_spawn_carries_the_fresh_scope_and_removes_it_on_failure() {
        let _home_env = crate::routines::test_support::TempHome::new();
        use crate::commands::mcp_scope::{mcp_scope_session_dir, ScopeOutcome};
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let id = format!("respawn-glue-{}", std::process::id());
        let project = |id: String| async move {
            let dir = mcp_scope_session_dir(&id);
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            Ok(ScopeOutcome {
                execution: Some(crate::commands::mcp_scope::ScopedExecution {
                    argv: vec!["/fresh/agent".into(), "chat".into()],
                    native_launch: codesense_pty_core::agent_cli::AgentCli::Hermes,
                }),
                extra_args: vec!["--mcp-config".into(), dir.display().to_string()],
                environment_binding: Some("binding-2".into()),
                ..ScopeOutcome::default()
            })
        };

        let (mut seen, mut direct) = (None, None);
        let args = runtime
            .block_on(spawn_with_fresh_scope(
                &id,
                Some(project(id.clone())),
                |binding, execution| {
                    seen = binding;
                    direct = execution;
                    async { Ok(()) }
                },
            ))
            .unwrap();
        assert_eq!(seen.as_deref(), Some("binding-2"));
        assert_eq!(
            direct.map(|execution| execution.argv),
            Some(vec!["/fresh/agent".to_string(), "chat".to_string()]),
            "the fresh projection's execution reaches the spawn"
        );
        assert_eq!(args[0], "--mcp-config");
        assert!(
            mcp_scope_session_dir(&id).exists(),
            "a spawned respawn keeps it"
        );

        crate::commands::mcp_scope::remove_scope_config(&id);
        let failed = runtime.block_on(spawn_with_fresh_scope(
            &id,
            Some(project(id.clone())),
            |_, _| async { Err("spawn_pty: no shell".to_string()) },
        ));
        assert_eq!(failed, Err("spawn_pty: no shell".to_string()));
        assert!(
            !mcp_scope_session_dir(&id).exists(),
            "a failed spawn removes it"
        );

        let unscoped = runtime.block_on(spawn_with_fresh_scope(
            &id,
            None::<std::future::Ready<Result<ScopeOutcome, String>>>,
            |binding, _execution| {
                assert!(binding.is_none());
                async { Ok(()) }
            },
        ));
        assert_eq!(unscoped, Ok(Vec::new()));
    }
}

mod remote_shell;
pub use remote_shell::{
    RemotePermissionMode, RemoteShellTabRequest, RemoteTabOutcome, RemoteTabReference,
};

#[tauri::command]
pub async fn terminal_remote_shell_tab(
    app: tauri::AppHandle,
    request: RemoteShellTabRequest,
    frame_id: Option<String>,
    page_path: Option<String>,
) -> RemoteTabOutcome {
    let scope = match crate::context_repo::caller_scope::for_management_view(
        &app,
        page_path.as_deref(),
        frame_id.as_deref(),
    ) {
        Ok(scope) => scope,
        Err(error) => return RemoteTabOutcome::refused("notFound", error),
    };
    remote_shell::remote_shell_tab_bound_for(app, request, None, scope).await
}
#[cfg(test)]
pub(crate) use remote_shell::remote_shell_group_in;
pub(crate) use remote_shell::{
    arm_tab_home, authorize_human_terminal, host_home, remote_shell_tab_bound,
    remote_shell_tab_bound_for, remote_tab_launcher, remote_tab_work_item, restore_on_machine,
    validate_remote_shell_group, LaunchSettlement, LiveRemoteTab, McpInventoryEntry,
    RemoteLaunchIdentity, RemoteShellRecord, LAUNCH_SETTLED_EVENT, LAUNCH_SETTLEMENT_TTL,
    TAG_REMOTE_DURABLE, TAG_REMOTE_LAUNCHED_BY,
};

async fn open_remote_layout_tab(
    app: tauri::AppHandle,
    backend: pty_backend::ResolvedTerminalBackend,
    open: OpenTab,
    args: SpawnPtyArgs,
    launch: Option<NativeLaunch>,
) -> Result<TabEntry, LayoutError> {
    let session = open.session.as_str().to_string();
    await_blocking("remote_shell_open", move || {
        let spawner = app.clone();
        Ok(pty_backend::open_tab_pinned(
            &app,
            backend,
            open,
            |backend| {
                let mut intent = super::pty::build_remote_spawn_intent(
                    args.command,
                    // SW-WA-F10: a remote-shell tab is a plain interactive
                    // shell — no argv-direct spawn.
                    None,
                    args.cwd,
                    args.size.cols,
                    args.size.rows,
                    args.interactive,
                    args.shell_integration,
                    args.env_remove,
                );
                intent.remote_launch = launch;
                let registration = codesense_pty_core::SessionRegistration {
                    session_id: session,
                    meta: codesense_pty_core::SessionMeta {
                        story_id: args.story_id,
                        workspace_id: args.workspace_id,
                        epic_id: args.epic_id,
                    },
                    home_cwd: intent.spawn_dir(),
                    osc_enabled: intent.osc_enabled(),
                    is_pool_member: false,
                    scrollback: args
                        .scrollback
                        .unwrap_or(codesense_pty_core::emulator::DEFAULT_SCROLLBACK),
                };
                tauri::async_runtime::block_on(pty_backend::spawn_on_session_server(
                    &spawner,
                    backend,
                    intent,
                    registration,
                    None,
                    None,
                ))
            },
        ))
    })
    .await
    .map_err(LayoutError::Unreachable)?
}
