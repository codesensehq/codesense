// SPDX-License-Identifier: MIT
//! The team registry: every synced team as its declaration (`<team>/config/team.yaml`)
//! says it is, validated, or as `teams.yml` has it while the team has no file yet.
//!
//! Read only. Nothing here writes a file or reads the tiles flag, so a build with tiles
//! off lists the same teams. A declaration that fails a check is still listed, with
//! `valid: false` and the reason, so its card can say why and the Foreman can skip it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rmcp::schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::agents::{discover::discover_agents_for, keys::AgentKey, roots, Agent, DiscoveredAgent};
use crate::context_repo::caller_scope::CallerScope;
use crate::context_repo::inheritance::{team_view, TeamView};
use crate::context_repo::scratch_space::is_scratch_team;
use crate::context_repo::{team_scoped_dir, team_view_dir, DirKind};
use crate::domain::{is_content_relative, Principal, RawTeamEntry};
use crate::mcp::session_list::SessionState;

#[cfg(test)]
pub(crate) mod tests;

/// The declaration's file name, in the team's `config/` folder.
pub const TEAM_FILE: &str = "team.yaml";
/// The newest declaration schema this build reads.
pub const SCHEMA_VERSION: u32 = 1;

fn schema_version() -> u32 {
    SCHEMA_VERSION
}

/// One team's `config/team.yaml`. Keys this build doesn't know are kept in `extra`, so a
/// newer writer's fields survive a read.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TeamDeclaration {
    /// The declaration schema version. Absent means 1; a version above 1 is not read.
    #[serde(default = "schema_version")]
    pub version: u32,
    /// The team's display title.
    pub title: String,
    /// One line on what the team does.
    #[serde(default)]
    pub does: String,
    /// The kinds of work the team takes (for example `story`, `bug`). At least one.
    #[serde(default)]
    pub handles: Vec<String>,
    /// The agent that leads the team's work.
    pub lead: TeamLead,
    /// Where the team's runbook is, relative to the team folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub runs: Option<String>,
    /// Where the team's handoff notes are, relative to the team folder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<String>,
    /// The pages the team's work opens in.
    #[serde(default)]
    pub views: TeamViews,
    /// Where the team came from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<TeamOrigin>,
    /// Raised by each change to the declaration.
    #[serde(default)]
    pub revision: u32,
    /// The team's agents by id. Absent means every agent saved in the team.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub members: Option<Vec<String>>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// The team's lead.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TeamLead {
    /// The lead agent's id in this team, or a full agent key (`<org>/<team>/<id>`).
    pub agent: String,
    /// The role the lead is launched with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// How many leads may run at once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclusive: Option<LeadExclusive>,
    /// How the lead is launched: the fields `open_workspace` takes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch: Option<BTreeMap<String, Value>>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// How many leads may run at once.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum LeadExclusive {
    /// One lead for the whole team.
    Team,
    /// One lead for each sprint.
    PerSprint,
    /// Any number of leads.
    Shared,
}

/// Where a team came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TeamOrigin {
    /// Shipped with CodeSense.
    Shipped,
    /// Installed from a pack.
    Pack,
    /// Made by the user.
    User,
}

/// The pages a team's work opens in. Each is a pane id (`<team>/panes/<id>.html`) or a
/// path relative to the team folder, and stays inside the team folder. A team with no
/// declaration carries its `teams.yml` pages here instead, relative to its content folder
/// (see [`ViewsBase`]).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct TeamViews {
    /// The page a story opens in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub story_page: Option<String>,
    /// The page an agent's full view opens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_page: Option<String>,
    /// The team's home page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub landing_page: Option<String>,
    /// The lead's views. The pane id `pipeline` is reserved for the lead's Pipeline view.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lead: Vec<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// What a team's views are relative to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ViewsBase {
    /// The team folder: a declaration's views.
    TeamFolder,
    /// The team's content folder: the `teams.yml` pages of a team with no declaration.
    ContentRoot,
}

/// One team in the registry.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamEntry {
    pub org: String,
    pub team: String,
    /// The declaration's title, else the team's name.
    pub title: String,
    /// Whether the team has a `config/team.yaml`.
    pub declared: bool,
    pub valid: bool,
    /// Why the declaration is invalid.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// For a team with no file yet: `No team file yet; gets work for ‹repo›`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mark: Option<String>,
    /// The team's source repos from `teams.yml`, as `owner/repo`.
    pub source_repos: Vec<String>,
    /// The team `teams.yml` names as its parent.
    #[serde(rename = "parentTeam", skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// The team's agents by id: the declared members, else every unarchived agent saved
    /// in the team.
    pub members: Vec<String>,
    /// The declaration as read, when it could be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declaration: Option<TeamDeclaration>,
    /// The lead agent's key (`<org>/<team>/<id>`), when the team declares one, valid or
    /// not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lead_agent: Option<String>,
    /// The pages the team's work opens in: a valid declaration's views, a team with no
    /// declaration's `teams.yml` pages, else none. `agent_team_get` returns them.
    #[serde(skip)]
    pub views: TeamViews,
    /// What `views` are relative to.
    #[serde(skip)]
    pub views_base: ViewsBase,
}

/// Every synced team `principal` can see, in the order and with the visibility rules of
/// [`crate::agents::discover::discover_agents`]: each as its declaration says, or as
/// `teams.yml` has it while the team has no declaration. A team whose `config/` `scope`
/// can't see is left out.
pub(crate) fn read(
    home: &Path,
    principal: &Principal,
    scope: &CallerScope,
) -> Result<Vec<TeamEntry>, String> {
    let agents = discover_agents_for(home, principal, true, scope).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for (root, _) in roots::team_roots(home, principal).map_err(|e| e.to_string())? {
        out.extend(visible_entry(
            home, principal, scope, &root.org, &root.team, &agents,
        )?);
    }
    Ok(out)
}

/// One synced team as [`read`] lists it, or `None` when it isn't synced here or [`read`]
/// leaves it out. No other team's declaration is read.
pub(crate) fn read_one(
    home: &Path,
    principal: &Principal,
    scope: &CallerScope,
    org: &str,
    team: &str,
) -> Result<Option<TeamEntry>, String> {
    let roots = roots::team_roots(home, principal).map_err(|e| e.to_string())?;
    if !Iterator::any(&mut roots.iter(), |(root, _)| {
        root.org == org && root.team == team
    }) {
        return Ok(None);
    }
    // Every agent, since a lead may be one saved in another team of the org.
    let agents = discover_agents_for(home, principal, true, scope).map_err(|e| e.to_string())?;
    visible_entry(home, principal, scope, org, team, &agents)
}

/// A synced team's entry, unless it is the scratch space or its `config/` is hidden from
/// `scope`.
fn visible_entry(
    home: &Path,
    principal: &Principal,
    scope: &CallerScope,
    org: &str,
    team: &str,
    agents: &[DiscoveredAgent],
) -> Result<Option<TeamEntry>, String> {
    if is_scratch_team(team) {
        return Ok(None);
    }
    let org_root = roots::org_root(home, principal, org, None).map_err(|e| e.to_string())?;
    let config = team_view_dir(&org_root, team, DirKind::Config);
    if !CallerScope::allows(scope, &config) {
        return Ok(None);
    }
    Ok(Some(entry(org, team, &org_root, agents)))
}

/// One team's entry from its folder, its `teams.yml` row and the agents found on disk.
/// The row is the one the team's view holds, from the org load's parse of `teams.yml`, so
/// `teams.yml` isn't read again here.
pub(crate) fn entry(
    org: &str,
    team: &str,
    org_root: &Path,
    agents: &[DiscoveredAgent],
) -> TeamEntry {
    let view = team_view(org_root, org, team);
    let row = TeamView::teams_yml_row(&view);
    let source_repos: Vec<String> = row
        .map(|row| {
            row.source_repos
                .iter()
                .map(|repo| format!("{}/{}", repo.owner, repo.repo))
                .collect()
        })
        .unwrap_or_default();
    let saved_members = || {
        agents
            .iter()
            .filter(|a| a.org == org && a.team == team && !Agent::is_archived(&a.agent))
            .map(|a| a.agent.id.clone())
            .collect::<Vec<_>>()
    };
    // A team's own declaration lives in its config folder; a New repo has none.
    let text = team_scoped_dir(org_root, team, DirKind::Config)
        .and_then(|config| read_declaration(&view, &config.join(TEAM_FILE)));
    let declared = text.is_some();
    let (declaration, reason) = match text.map(|text| text.and_then(|text| parse(&text))) {
        None => (None, None),
        Some(Ok(mut declaration)) => {
            let reason = validate(&declaration, org, team, &view, agents);
            if Option::is_some(&reason) {
                declaration.views = TeamViews::default();
            }
            (Some(declaration), reason)
        }
        Some(Err(reason)) => (None, Some(reason)),
    };
    let valid = reason.is_none();
    // An invalid declaration's views are not handed out: one may lead out of the folder.
    let (views, views_base) = match (&declaration, row) {
        (Some(declaration), _) if valid => (declaration.views.clone(), ViewsBase::TeamFolder),
        (None, Some(row)) if !declared => (teams_yml_views(row), ViewsBase::ContentRoot),
        _ => (Default::default(), ViewsBase::TeamFolder),
    };
    TeamEntry {
        org: org.into(),
        team: team.into(),
        title: declaration
            .as_ref()
            .map(|d| d.title.trim())
            .filter(|title| !str::is_empty(title))
            .unwrap_or(team)
            .into(),
        declared,
        valid,
        reason,
        mark: (!declared).then(|| no_file_mark(&source_repos)),
        source_repos,
        parent: row.and_then(RawTeamEntry::parent).map(str::to_string),
        members: declaration
            .as_ref()
            .and_then(|d| d.members.clone())
            .unwrap_or_else(saved_members),
        lead_agent: declaration
            .as_ref()
            .map(|d| lead_key(org, team, &d.lead.agent)),
        declaration,
        views,
        views_base,
    }
}

/// The team's declaration text: `None` when the team has none, else the text or why it
/// can't be read. The file is read where it really is, and only when that is inside the
/// team folder, so a link can't lead the read out of it.
fn read_declaration(view: &TeamView, file: &Path) -> Option<Result<String, String>> {
    let missing = |e: &std::io::Error| std::io::Error::kind(e) == std::io::ErrorKind::NotFound;
    match std::fs::symlink_metadata(file) {
        Err(e) if missing(&e) => return None,
        Err(e) => return Some(Err(format!("team.yaml can't be read: {e}"))),
        Ok(_) => {}
    }
    let real = match Path::canonicalize(file) {
        Ok(real) => real,
        Err(e) if missing(&e) => return Some(Err("team.yaml is a broken link".into())),
        Err(e) => return Some(Err(format!("team.yaml can't be read: {e}"))),
    };
    let inside = Path::canonicalize(&TeamView::own_team_dir(view))
        .is_ok_and(|root| Path::starts_with(&real, &root));
    if !inside {
        return Some(Err("team.yaml leads out of the team folder".into()));
    }
    Some(std::fs::read_to_string(&real).map_err(|e| format!("team.yaml can't be read: {e}")))
}

/// A team's `teams.yml` pages as its views, each relative to its content folder. A page
/// that would leave the content folder or names a hidden file is left out, as
/// [`RawTeamEntry::into_domain`] leaves it out.
fn teams_yml_views(row: &RawTeamEntry) -> TeamViews {
    let page = |page: &Option<String>| {
        page.as_deref()
            .map(str::trim)
            .filter(|page| is_content_relative(page))
            .map(str::to_string)
    };
    TeamViews {
        story_page: page(&row.story_page),
        agent_page: page(&row.agent_page),
        landing_page: page(&row.landing_page),
        ..Default::default()
    }
}

/// The mark a team with no declaration carries.
pub(crate) fn no_file_mark(source_repos: &[String]) -> String {
    match source_repos {
        [] => "No team file yet".into(),
        repos => format!("No team file yet; gets work for {}", repos.join(", ")),
    }
}

/// A declaration from its YAML text, or why it can't be read, naming the field that
/// failed. The version is checked before the shape, so a newer schema is refused by its
/// version, not by a field.
pub fn parse(text: &str) -> Result<TeamDeclaration, String> {
    let text = text.trim_start_matches('\u{feff}');
    let value: Value =
        serde_yaml::from_str(text).map_err(|e| format!("team.yaml can't be read: {e}"))?;
    if let Some(version) = value.get("version") {
        match version.as_u64() {
            Some(v) if (1..=u64::from(SCHEMA_VERSION)).contains(&v) => {}
            Some(v) if v > u64::from(SCHEMA_VERSION) => {
                return Err(format!(
                    "schema version {v} is newer than this build reads ({SCHEMA_VERSION})"
                ))
            }
            _ => return Err(format!("schema version {version} is not a version")),
        }
    }
    serde_path_to_error::deserialize(value).map_err(|e| {
        let path = ToString::to_string(serde_path_to_error::Error::path(&e));
        let inner = serde_path_to_error::Error::inner(&e);
        match &path[..] {
            "" | "." => format!("team.yaml can't be read: {inner}"),
            path => format!("team.yaml can't be read at `{path}`: {inner}"),
        }
    })
}

/// Why a readable declaration is invalid, or `None`.
pub(crate) fn validate(
    declaration: &TeamDeclaration,
    org: &str,
    team: &str,
    view: &TeamView,
    agents: &[DiscoveredAgent],
) -> Option<String> {
    if str::is_empty(declaration.title.trim()) {
        return Some("title is empty".into());
    }
    let lead = declaration.lead.agent.trim();
    if str::is_empty(lead) {
        return Some("lead.agent is missing".into());
    }
    let key = lead_agent_key(org, team, lead);
    match Iterator::find(&mut agents.iter(), |a| Some(&a.key) == Option::as_ref(&key)) {
        None => return Some(format!("lead {lead} doesn't exist")),
        Some(agent) if Agent::is_archived(&agent.agent) => {
            return Some(format!("lead {lead} is archived"))
        }
        Some(_) => {}
    }
    if Iterator::all(&mut declaration.handles.iter(), |h| str::is_empty(h.trim())) {
        return Some("handles is empty".into());
    }
    let views = &declaration.views;
    let named = [
        ("story_page", &views.story_page),
        ("agent_page", &views.agent_page),
        ("landing_page", &views.landing_page),
    ];
    let paths = named
        .into_iter()
        .filter_map(|(name, value)| value.as_deref().map(|v| (name.to_string(), v)))
        .chain(Iterator::enumerate(views.lead.iter()).map(|(i, v)| (format!("lead[{i}]"), &v[..])));
    for (name, value) in paths {
        if !stays_inside(view, value) {
            return Some(format!("view {name} leaves the team folder: {value}"));
        }
    }
    None
}

/// The lead's agent key: a bare id names an agent in this team, `<team>/<id>` one in
/// another team of this org.
pub(crate) fn lead_key(org: &str, team: &str, agent: &str) -> String {
    Option::map_or_else(
        lead_agent_key(org, team, agent),
        || str::trim(agent).into(),
        |k| AgentKey::to_string(&k),
    )
}

/// [`lead_key`] as a parsed key, or `None` when the value names no agent.
fn lead_agent_key(org: &str, team: &str, agent: &str) -> Option<AgentKey> {
    let agent = str::trim(agent);
    match str::split_once(agent, '/') {
        None => Some(AgentKey::new(org, team, agent)),
        Some((team, id)) if !str::contains(id, '/') => {
            bool::then(!str::is_empty(team) && !str::is_empty(id), || {
                AgentKey::new(org, team, id)
            })
        }
        Some(_) => AgentKey::parse(agent),
    }
}

/// Whether a view stays inside the team folder: a pane id is its pane file
/// (`<team>/panes/<id>.html`), anything else a path relative to the team folder. Checked by
/// its words, by the rule `teams.yml` pages follow ([`is_content_relative`]: no root, no
/// `..`, no hidden file or folder), and, for what exists on disk, by where it really is, so
/// a symlink can't lead out.
pub(crate) fn stays_inside(view: &TeamView, value: &str) -> bool {
    let team_dir = TeamView::own_team_dir(view);
    let target = if crate::panes::is_valid_pane_id(value) {
        match TeamView::pane_recovery_path(view, TeamView::reader_team(view), value) {
            Some(path) => path,
            None => return false,
        }
    } else if is_content_relative(value) {
        team_dir.join(value)
    } else {
        return false;
    };
    let Ok(root) = team_dir.canonicalize() else {
        // No folder to escape from: the words already stayed inside.
        return true;
    };
    let mut probe: PathBuf = target;
    loop {
        match probe.canonicalize() {
            Ok(real) => return real.starts_with(&root),
            // A link that leads nowhere can't be checked, so it doesn't count as inside.
            Err(_) if probe.symlink_metadata().is_ok() => return false,
            Err(_) => {}
        }
        if !probe.pop() {
            return false;
        }
    }
}

/// One session as the launch registry and session list see it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LiveSession {
    pub handle: String,
    pub session: Option<String>,
    /// The saved agent it runs, by its key.
    pub agent: Option<String>,
    pub org: Option<String>,
    pub team: Option<String>,
    /// Its `wi_…` work item.
    pub work_item: Option<String>,
    /// Its launcher, by handle or session id.
    pub launched_by: Option<String>,
    /// Its `list_sessions` state.
    pub state: SessionState,
    /// Its agent crashed: the session has ended though its tab may stay.
    pub crashed: bool,
}

/// Whether a session still runs: not exited and not crashed. One on a machine that isn't
/// connected now (`offline`, `unknown`) may still run there, so it counts.
fn still_runs(session: &LiveSession) -> bool {
    session.state != SessionState::Exited && !session.crashed
}

/// A running lead of a team: the session that leads its work item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunningLead {
    pub handle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    pub work_item: String,
    pub state: SessionState,
}

/// The team's running leads: each session still running in `org/team` that runs the
/// `lead` agent in a work item, unless its launcher still runs in that same work item.
/// One hop only: unlike
/// [`work_item_lead`](crate::commands::dashboard_launch::DashboardLaunchState::work_item_lead),
/// it doesn't walk the launch chain, so one an ended predecessor launched, or whose
/// launcher crashed, leads now. A lead the Foreman launched leads the work item its launch
/// minted. Found by the work item, never by a name. The team is the session list's, which
/// falls back to the tab's workspace for a session launched with none.
pub(crate) fn running_leads(
    org: &str,
    team: &str,
    lead: &str,
    sessions: &[LiveSession],
) -> Vec<RunningLead> {
    let mut leads: Vec<RunningLead> = sessions
        .iter()
        .filter(|s| still_runs(s))
        .filter(|s| s.org.as_deref() == Some(org) && s.team.as_deref() == Some(team))
        .filter(|s| s.agent.as_deref() == Some(lead))
        .filter_map(|s| {
            let work_item = s.work_item.as_deref()?;
            let launched_inside = s.launched_by.as_deref().is_some_and(|by| {
                sessions.iter().any(|up| {
                    (up.handle == by || up.session.as_deref() == Some(by))
                        && still_runs(up)
                        && up.work_item.as_deref() == Some(work_item)
                })
            });
            (!launched_inside).then(|| RunningLead {
                handle: s.handle.clone(),
                session: s.session.clone(),
                work_item: work_item.into(),
                state: s.state,
            })
        })
        .collect();
    leads.sort_by(|a, b| a.handle.cmp(&b.handle));
    leads
}
