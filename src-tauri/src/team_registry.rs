// SPDX-License-Identifier: MIT
//! The team registry: every synced team as its declaration (`<team>/config/team.yaml`)
//! says it is, validated, or as `teams.yml` has it while the team has no file yet.
//!
//! Read only. Nothing here writes a file or reads the tiles flag, so a build with tiles
//! off lists the same teams. A declaration that fails a check is still listed, with
//! `valid: false` and the reason, so its card can say why and the Foreman can skip it.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use rmcp::schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::agents::{discover::discover_agents_for, roots, Agent, DiscoveredAgent};
use crate::context_repo::caller_scope::CallerScope;
use crate::context_repo::inheritance::{team_view, TeamView};
use crate::context_repo::scratch_space::is_scratch_team;
use crate::context_repo::{path_to_registry_file, path_to_team_config_dir};
use crate::domain::{parse_teams_yml, Principal, RawTeamEntry, RegistryFile};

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
/// path relative to the team folder, and stays inside the team folder.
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
    /// The team's agents by id: the declared members, else every unarchived agent saved
    /// in the team.
    pub members: Vec<String>,
    /// The declaration as read, when it could be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub declaration: Option<TeamDeclaration>,
    /// The lead agent's key (`<org>/<team>/<id>`), when the team declares one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lead_agent: Option<String>,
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
    let mut rows_by_org: BTreeMap<String, Vec<RawTeamEntry>> = BTreeMap::new();
    let mut out = Vec::new();
    for (root, _) in roots::team_roots(home, principal).map_err(|e| e.to_string())? {
        if is_scratch_team(&root.team) {
            continue;
        }
        let org_root =
            roots::org_root(home, principal, &root.org, None).map_err(|e| e.to_string())?;
        let config = path_to_team_config_dir(&org_root, &root.team);
        if !CallerScope::allows(scope, &config) {
            continue;
        }
        let rows = rows_by_org
            .entry(root.org.clone())
            .or_insert_with(|| teams_yml_rows(&org_root));
        let row = Iterator::find(&mut rows.iter(), |row| row.name == root.team);
        out.push(entry(&root.org, &root.team, &org_root, row, &agents));
    }
    Ok(out)
}

/// The org's `teams.yml` rows; none when it can't be read, so one bad registry never
/// hides the other orgs' teams.
fn teams_yml_rows(org_root: &Path) -> Vec<RawTeamEntry> {
    let path = path_to_registry_file(org_root, RegistryFile::TeamsYml);
    match std::fs::read(&path).map(|bytes| parse_teams_yml(&bytes)) {
        Ok(Ok(raw)) => raw.teams,
        Ok(Err(e)) => {
            log::warn!(target: "team_registry", "{}: {e}", Path::display(&path));
            Vec::new()
        }
        Err(e) => {
            log::debug!(target: "team_registry", "{}: {e}", Path::display(&path));
            Vec::new()
        }
    }
}

/// One team's entry from its folder, its `teams.yml` row and the agents found on disk.
pub(crate) fn entry(
    org: &str,
    team: &str,
    org_root: &Path,
    row: Option<&RawTeamEntry>,
    agents: &[DiscoveredAgent],
) -> TeamEntry {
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
    let file = path_to_team_config_dir(org_root, team).join(TEAM_FILE);
    let parsed = match std::fs::read_to_string(&file) {
        Err(e) if std::io::Error::kind(&e) == std::io::ErrorKind::NotFound => {
            return TeamEntry {
                org: org.into(),
                team: team.into(),
                title: team.into(),
                declared: false,
                valid: true,
                reason: None,
                mark: Some(no_file_mark(&source_repos)),
                source_repos,
                members: saved_members(),
                declaration: None,
                lead_agent: None,
            };
        }
        Err(e) => Err(format!("team.yaml can't be read: {e}")),
        Ok(text) => parse(&text),
    };
    let (declaration, reason) = match parsed {
        Ok(declaration) => {
            let reason = validate(&declaration, org, team, org_root, agents);
            (Some(declaration), reason)
        }
        Err(reason) => (None, Some(reason)),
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
        declared: true,
        valid: reason.is_none(),
        reason,
        mark: None,
        source_repos,
        members: declaration
            .as_ref()
            .and_then(|d| d.members.clone())
            .unwrap_or_else(saved_members),
        lead_agent: declaration
            .as_ref()
            .map(|d| lead_key(org, team, &d.lead.agent)),
        declaration,
    }
}

/// The mark a team with no declaration carries.
pub(crate) fn no_file_mark(source_repos: &[String]) -> String {
    match source_repos {
        [] => "No team file yet".into(),
        repos => format!("No team file yet; gets work for {}", repos.join(", ")),
    }
}

/// A declaration from its YAML text, or why it can't be read. The version is checked
/// before the shape, so a newer schema is refused by its version, not by a field.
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
    serde_json::from_value(value).map_err(|e| format!("team.yaml can't be read: {e}"))
}

/// Why a readable declaration is invalid, or `None`.
pub(crate) fn validate(
    declaration: &TeamDeclaration,
    org: &str,
    team: &str,
    org_root: &Path,
    agents: &[DiscoveredAgent],
) -> Option<String> {
    let lead = declaration.lead.agent.trim();
    if str::is_empty(lead) {
        return Some("lead.agent is missing".into());
    }
    let key = lead_key(org, team, lead);
    match Iterator::find(&mut agents.iter(), |a| a.key.to_string() == key) {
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
    let view = team_view(org_root, org, team);
    for (name, value) in paths {
        if !stays_inside(&view, value) {
            return Some(format!("view {name} leaves the team folder: {value}"));
        }
    }
    None
}

/// The lead's agent key: a bare id names an agent in this team.
pub(crate) fn lead_key(org: &str, team: &str, agent: &str) -> String {
    let agent = agent.trim();
    if agent.contains('/') {
        agent.into()
    } else {
        format!("{org}/{team}/{agent}")
    }
}

/// Whether a view stays inside the team folder: a pane id is its pane file
/// (`<team>/panes/<id>.html`), anything else a path relative to the team folder. Checked by
/// its words (no root, no `..` past the folder) and, for what exists on disk, by where it
/// really is, so a symlink can't lead out.
pub(crate) fn stays_inside(view: &TeamView, value: &str) -> bool {
    let team_dir = TeamView::own_team_dir(view);
    let target = if crate::panes::is_valid_pane_id(value) {
        match TeamView::pane_recovery_path(view, TeamView::reader_team(view), value) {
            Some(path) => path,
            None => return false,
        }
    } else {
        if str::is_empty(value.trim()) || value.contains('\\') {
            return false;
        }
        let path = Path::new(value);
        let mut depth = 0usize;
        for component in path.components() {
            match component {
                Component::Normal(_) => depth += 1,
                Component::CurDir => {}
                Component::ParentDir if depth > 0 => depth -= 1,
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
            }
        }
        team_dir.join(path)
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
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LiveSession {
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
    /// Its `list_sessions` state; `exited` is not running.
    pub state: String,
}

/// A running lead of a team: the session that started its work item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningLead {
    pub handle: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    pub work_item: String,
    pub state: String,
}

/// The team's running leads: each session still running in `org/team` that runs the
/// `lead` agent and leads its work item, that is no session of the same work item
/// launched it. Found by the work item, never by a name.
pub fn running_leads(
    org: &str,
    team: &str,
    lead: &str,
    sessions: &[LiveSession],
) -> Vec<RunningLead> {
    let mut leads: Vec<RunningLead> = sessions
        .iter()
        .filter(|s| s.state != "exited")
        .filter(|s| s.org.as_deref() == Some(org) && s.team.as_deref() == Some(team))
        .filter(|s| s.agent.as_deref() == Some(lead))
        .filter_map(|s| {
            let work_item = s.work_item.as_deref()?;
            let launched_inside = s.launched_by.as_deref().is_some_and(|by| {
                sessions.iter().any(|up| {
                    (up.handle == by || up.session.as_deref() == Some(by))
                        && up.work_item.as_deref() == Some(work_item)
                })
            });
            (!launched_inside).then(|| RunningLead {
                handle: s.handle.clone(),
                session: s.session.clone(),
                work_item: work_item.into(),
                state: s.state.clone(),
            })
        })
        .collect();
    leads.sort_by(|a, b| a.handle.cmp(&b.handle));
    leads
}
