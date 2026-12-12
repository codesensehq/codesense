// SPDX-License-Identifier: MIT
//! The team registry MCP tools: `agent_team_list` and `agent_team_get`. Both read
//! [`crate::team_registry`] through [`read_teams`] and write nothing. A team's running
//! leads are the sessions that lead a work item and run its declared lead agent, found by
//! the work item and its launch tree, never by a name.

use std::collections::HashMap;
use std::path::PathBuf;

use rmcp::model::ErrorData;
use rmcp::schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::session_list::SessionListRow;
use crate::context_repo::caller_scope::CallerScope;
use crate::domain::Principal;
use crate::team_registry::{
    running_leads, LiveSession, RunningLead, TeamEntry, TeamViews, ViewsBase,
};

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentTeamGetParams {
    /// The team's context-repo org slug (`owner/repo`), as `agent_team_list` returns it.
    pub org: String,
    /// The team's name in that org.
    pub team: String,
}

/// The sessions the session list knows, for finding leads, or why they can't be read.
pub(crate) type Sessions = Result<Vec<LiveSession>, String>;

/// The sessions the launch registry knows, with their work items, for finding leads; an
/// error when the session list can't be read, so no team reads as having no lead running.
pub(crate) async fn live_sessions(app: &tauri::AppHandle) -> Sessions {
    use tauri::Manager;
    let rows = super::session_list::read_session_list(app, None)
        .await
        .map_err(|e| {
            log::warn!(target: "team_registry", "sessions can't be read for running leads: {e}");
            format!("the session list can't be read: {e}")
        })?;
    let launch = app.try_state::<crate::commands::dashboard_launch::DashboardLaunchState>();
    let work_items = launch_work_items(launch.as_deref(), &rows);
    Ok(sessions_from_rows(&rows, |handle| {
        work_items.get(handle).cloned().flatten()
    }))
}

/// Each row's work item by its handle, read from the launch registry under one lock.
fn launch_work_items(
    launch: Option<&crate::commands::dashboard_launch::DashboardLaunchState>,
    rows: &[SessionListRow],
) -> HashMap<String, Option<String>> {
    let Some(launch) = launch else {
        return HashMap::new();
    };
    let handles = rows.iter().map(|row| &row.handle[..]);
    let work_items =
        crate::commands::dashboard_launch::DashboardLaunchState::work_items(launch, handles);
    Iterator::zip(rows.iter(), work_items)
        .map(|(row, id)| (row.handle.clone(), id.map(|id| id.to_string())))
        .collect()
}

/// What both team tools read: the live sessions, and every team `principal` can see in
/// `scope`, or only `only`'s team, read off the async runtime.
pub(crate) async fn read_teams(
    app: &tauri::AppHandle,
    home: PathBuf,
    principal: Principal,
    scope: CallerScope,
    only: Option<&AgentTeamGetParams>,
) -> Result<(Vec<TeamEntry>, Sessions), ErrorData> {
    let sessions = live_sessions(app).await;
    let only = only.map(|params| (params.org.clone(), params.team.clone()));
    let label = match only {
        Some(_) => "mcp.agent_team_get",
        None => "mcp.agent_team_list",
    };
    let entries = crate::commands::await_blocking(label, move || match only {
        Some((org, team)) => crate::team_registry::read_one(&home, &principal, &scope, &org, &team)
            .map(|entry| entry.into_iter().collect()),
        None => crate::team_registry::read(&home, &principal, &scope),
    })
    .await
    .map_err(|e| ErrorData::internal_error(e, None))?;
    Ok((entries, sessions))
}

/// The session list's rows as sessions, each with the work item `work_item` gives its
/// handle.
pub(crate) fn sessions_from_rows(
    rows: &[SessionListRow],
    work_item: impl Fn(&str) -> Option<String>,
) -> Vec<LiveSession> {
    rows.iter()
        .map(|row| LiveSession {
            work_item: work_item(&row.handle[..]),
            // The tab's session id; the row's `id` is its handle.
            session: row.session.clone(),
            agent: row.agent.clone(),
            org: row.team.as_ref().map(|t| t.org.clone()),
            team: row.team.as_ref().map(|t| t.team.clone()),
            launched_by: row.launched_by.clone(),
            state: row.state,
            crashed: row.crashed,
            handle: row.handle.clone(),
        })
        .collect()
}

/// One entry as the tools return it: the entry and its running leads, or `null` and why
/// when the session list can't be read.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TeamRow<'a> {
    #[serde(flatten)]
    entry: &'a TeamEntry,
    running_leads: Option<Vec<RunningLead>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    running_leads_reason: Option<&'a str>,
}

fn team_row<'a>(entry: &'a TeamEntry, sessions: Result<&'a [LiveSession], &'a str>) -> TeamRow<'a> {
    match sessions {
        Ok(sessions) => TeamRow {
            entry,
            running_leads: Some(
                entry
                    .lead_agent
                    .as_deref()
                    .map(|lead| running_leads(&entry.org, &entry.team, lead, sessions))
                    .unwrap_or_default(),
            ),
            running_leads_reason: None,
        },
        Err(reason) => TeamRow {
            entry,
            running_leads: None,
            running_leads_reason: Some(reason),
        },
    }
}

/// [`Sessions`] borrowed, as [`team_row`] takes them.
fn borrowed(sessions: &Sessions) -> Result<&[LiveSession], &str> {
    sessions.as_deref().map_err(|e| &e[..])
}

/// One entry as the `teams` topic carries it: its `agent_team_list` row with an `id`.
#[derive(Serialize)]
pub(crate) struct TopicRow<'a> {
    id: String,
    #[serde(flatten)]
    row: TeamRow<'a>,
}

/// The `teams` topic's row for `entry`, with the running leads among `sessions`.
pub(crate) fn topic_row<'a>(entry: &'a TeamEntry, sessions: &'a [LiveSession]) -> TopicRow<'a> {
    TopicRow {
        id: format!("{}/{}", entry.org, entry.team),
        row: team_row(entry, Ok(sessions)),
    }
}

/// `agent_team_get`'s row: the list row with the team's views and starters.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TeamGetRow<'a> {
    #[serde(flatten)]
    row: TeamRow<'a>,
    views: &'a TeamViews,
    views_base: ViewsBase,
    /// Starters come with the team's starter pages; none are read yet.
    starters: [Value; 0],
}

/// `agent_team_list`'s reply: every team, each with its running leads.
pub(crate) fn list_reply(entries: &[TeamEntry], sessions: &Sessions) -> Value {
    let teams: Vec<TeamRow> = entries
        .iter()
        .map(|entry| team_row(entry, borrowed(sessions)))
        .collect();
    json!({ "ok": true, "data": { "teams": teams } })
}

/// `agent_team_get`'s reply: one team with its views and starters, or `not_found`.
pub(crate) fn get_reply(
    entries: &[TeamEntry],
    params: &AgentTeamGetParams,
    sessions: &Sessions,
) -> Value {
    let Some(entry) = Iterator::find(&mut entries.iter(), |e| {
        e.org == params.org && e.team == params.team
    }) else {
        return json!({
            "ok": false,
            "error": {
                "code": "not_found",
                "message": format!("no synced team {} in {}", params.team, params.org),
            }
        });
    };
    let row = TeamGetRow {
        row: team_row(entry, borrowed(sessions)),
        views: &entry.views,
        views_base: entry.views_base,
        starters: [],
    };
    json!({ "ok": true, "data": row })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::session_list::SessionState;
    use crate::team_registry::tests::sample_sessions;
    use crate::team_registry::{parse, TeamDeclaration};

    fn entry(team: &str, lead: Option<&str>) -> TeamEntry {
        TeamEntry {
            org: "acme".into(),
            team: team.into(),
            title: team.into(),
            declared: lead.is_some(),
            valid: true,
            reason: None,
            mark: lead.is_none().then(|| "No team file yet".into()),
            source_repos: Vec::new(),
            parent: None,
            members: Vec::new(),
            declaration: None,
            lead_agent: lead.map(|id| format!("acme/{team}/{id}")),
            views: TeamViews::default(),
            views_base: ViewsBase::TeamFolder,
        }
    }

    /// A declared team as the registry reads it, valid or with `reason`.
    fn declared(team: &str, yaml: &str, reason: Option<&str>) -> TeamEntry {
        let declaration: TeamDeclaration = parse(yaml).unwrap();
        let mut entry = entry(team, Some(&declaration.lead.agent.clone()));
        entry.valid = reason.is_none();
        entry.reason = reason.map(str::to_string);
        if entry.valid {
            entry.views = declaration.views.clone();
        }
        entry.declaration = Some(declaration);
        entry
    }

    fn get(entries: &[TeamEntry], team: &str) -> Value {
        get_with(entries, team, &Ok(sample_sessions()))
    }

    fn get_with(entries: &[TeamEntry], team: &str, sessions: &Sessions) -> Value {
        let params = AgentTeamGetParams {
            org: "acme".into(),
            team: team.into(),
        };
        get_reply(entries, &params, sessions)
    }

    #[test]
    fn list_carries_each_team_with_its_running_leads() {
        let entries = [
            entry("delivery", Some("sprint-lead")),
            entry("steward", Some("steward-lead")),
            entry("research", Some("analyst")),
            entry("design", None),
            entry("quick-fix", Some("quick-fix-lead")),
        ];
        let mut sessions = sample_sessions();
        // The quick-fix team's lead has exited; nothing else about it differs.
        for s in &mut sessions {
            if s.handle == "fix-auth" {
                s.state = SessionState::Exited;
            }
        }
        let reply = list_reply(&entries, &Ok(sessions));
        assert_eq!(reply["ok"], true);
        let teams = reply["data"]["teams"].as_array().unwrap();
        assert_eq!(teams.len(), 5);
        assert_eq!(
            teams[0]["runningLeads"],
            json!([{"handle": "sprint-3", "session": "tab-sprint-lead", "workItem": "wi_00000000000000a1", "state": "running"}])
        );
        assert_eq!(teams[0]["valid"], true);
        assert_eq!(teams[0]["leadAgent"], "acme/delivery/sprint-lead");
        assert!(teams[0].get("runningLeadsReason").is_none());
        assert_eq!(
            teams[1]["runningLeads"],
            json!([{"handle": "steward-weekly", "session": "tab-steward-lead", "workItem": "wi_00000000000000b2", "state": "idle"}])
        );
        // A lead that isn't running, a team with no lead and a lead that exited have none.
        assert_eq!(teams[2]["runningLeads"], json!([]));
        assert_eq!(teams[3]["runningLeads"], json!([]));
        assert_eq!(teams[3]["mark"], "No team file yet");
        assert_eq!(teams[4]["runningLeads"], json!([]));
        // The entry's views are only agent_team_get's.
        assert!(teams[0].get("views").is_none());
    }

    #[test]
    fn a_failed_session_read_says_so_instead_of_no_lead() {
        let entries = [
            entry("delivery", Some("sprint-lead")),
            entry("design", None),
        ];
        let failed: Sessions = Err("the session list can't be read: gone".into());
        let reply = list_reply(&entries, &failed);
        for team in reply["data"]["teams"].as_array().unwrap() {
            assert_eq!(team["runningLeads"], Value::Null, "{team}");
            assert_eq!(
                team["runningLeadsReason"],
                "the session list can't be read: gone"
            );
        }
        let one = get_with(&entries, "delivery", &failed);
        assert_eq!(one["data"]["runningLeads"], Value::Null);
        assert_eq!(
            one["data"]["runningLeadsReason"],
            "the session list can't be read: gone"
        );
    }

    #[test]
    fn get_carries_views_starters_and_running_leads() {
        let entries = [
            entry("delivery", Some("sprint-lead")),
            entry("design", None),
        ];
        let reply = get(&entries, "delivery");
        assert_eq!(reply["ok"], true);
        let data = &reply["data"];
        assert_eq!(data["team"], "delivery");
        assert_eq!(data["members"], json!([]));
        assert_eq!(data["views"], json!({}));
        assert_eq!(data["viewsBase"], "team-folder");
        assert_eq!(data["starters"], json!([]));
        assert_eq!(data["runningLeads"][0]["session"], "tab-sprint-lead");
        assert_eq!(get(&entries, "design")["data"]["runningLeads"], json!([]));
        let missing = get(&entries, "nowhere");
        assert_eq!(missing["ok"], false);
        assert_eq!(missing["error"]["code"], "not_found");
    }

    #[test]
    fn get_shows_a_declaration_its_views_and_an_invalid_one_without_them() {
        let yaml = "title: Delivery\nhandles: [story]\nlead: {agent: sprint-lead}\nviews:\n  story_page: story\n  lead: [pipeline]\n";
        let escaping = "title: Delivery\nhandles: [story]\nlead: {agent: sprint-lead}\nviews:\n  story_page: ../other/x.md\n";
        let reason = "view story_page leaves the team folder: ../other/x.md";
        let mut derived = entry("design", None);
        derived.parent = Some("delivery".into());
        derived.views = TeamViews {
            landing_page: Some("README.md".into()),
            ..TeamViews::default()
        };
        derived.views_base = ViewsBase::ContentRoot;
        let entries = [
            declared("delivery", yaml, None),
            declared("steward", escaping, Some(reason)),
            derived,
        ];
        let valid = &get(&entries, "delivery")["data"];
        assert_eq!(valid["declaration"]["title"], "Delivery");
        assert_eq!(valid["declaration"]["handles"], json!(["story"]));
        assert_eq!(
            valid["views"],
            json!({"story_page": "story", "lead": ["pipeline"]})
        );
        let invalid = &get(&entries, "steward")["data"];
        assert_eq!(invalid["valid"], false);
        assert_eq!(invalid["reason"], reason);
        assert_eq!(
            invalid["declaration"]["views"]["story_page"],
            "../other/x.md"
        );
        assert_eq!(invalid["views"], json!({}));
        // A team with no file yet: its teams.yml pages, relative to its content folder.
        let design = &get(&entries, "design")["data"];
        assert_eq!(design["views"], json!({"landing_page": "README.md"}));
        assert_eq!(design["viewsBase"], "content-root");
        assert_eq!(design["parentTeam"], "delivery");
    }

    #[test]
    fn sessions_from_rows_keep_the_tab_session_and_the_crash() {
        let row = |handle: &str, session: &str, state| SessionListRow {
            id: handle.to_string(),
            team: Some(crate::commands::dashboard_launch::LaunchTeam {
                org: "acme".into(),
                team: "delivery".into(),
            }),
            queue_role: None,
            role_join_error: None,
            chat_workspace_id: None,
            group_unread: 0,
            group_read_id: 0,
            handle: handle.into(),
            display_name: handle.into(),
            state,
            launched_by: None,
            story: None,
            workspace: None,
            role: None,
            avatar: None,
            persona: None,
            agent: Some("acme/delivery/sprint-lead".into()),
            machine_id: None,
            workspace_handle: None,
            machine: Some("This Mac".into()),
            unread: Some(0),
            oldest_unread_at: None,
            mail_notice: None,
            notified_at: None,
            subagents: 0,
            inbox_waiter: Default::default(),
            held: None,
            progress: None,
            launch_telemetry: None,
            release_qualified: None,
            release_note: None,
            deadline_at_ms: None,
            expiring: false,
            session: Some(session.into()),
            failed: false,
            crashed: false,
        };
        let mut crashed = row("sprint-4", "tab-crashed", SessionState::Idle);
        crashed.crashed = true;
        let rows = vec![
            row("sprint-3", "tab-sprint-lead", SessionState::Running),
            crashed,
            row("sprint-5", "tab-away", SessionState::Offline),
        ];
        let sessions = sessions_from_rows(&rows, |handle| Some(format!("wi_{handle}")));
        assert_eq!(sessions[0].session.as_deref(), Some("tab-sprint-lead"));
        assert_eq!(sessions[0].work_item.as_deref(), Some("wi_sprint-3"));
        assert!(sessions[1].crashed);
        let leads = running_leads("acme", "delivery", "acme/delivery/sprint-lead", &sessions);
        // A crashed lead is not running; one on a machine that isn't connected may be.
        assert_eq!(
            serde_json::to_value(&leads).unwrap(),
            json!([
                {"handle": "sprint-3", "session": "tab-sprint-lead", "workItem": "wi_sprint-3", "state": "running"},
                {"handle": "sprint-5", "session": "tab-away", "workItem": "wi_sprint-5", "state": "offline"},
            ])
        );
    }

    #[test]
    fn get_params_refuse_unknown_fields() {
        let ok: AgentTeamGetParams =
            serde_json::from_value(json!({"org": "acme/ctx", "team": "child"})).unwrap();
        assert_eq!((ok.org.as_str(), ok.team.as_str()), ("acme/ctx", "child"));
        assert!(serde_json::from_value::<AgentTeamGetParams>(
            json!({"org": "a", "team": "b", "x": 1})
        )
        .is_err());
        assert!(serde_json::from_value::<AgentTeamGetParams>(json!({"org": "a"})).is_err());
    }
}
