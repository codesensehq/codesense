// SPDX-License-Identifier: MIT
//! The team registry MCP tools: `agent_team_list` and `agent_team_get`. Both read
//! [`crate::team_registry`] and write nothing. A team's running leads are the sessions that
//! lead a work item and run its declared lead agent, found by the work item and its launch
//! tree, never by a name.

use rmcp::schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Value};

use super::session_list::SessionListRow;
use crate::team_registry::{running_leads, LiveSession, TeamEntry, TeamViews};

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentTeamGetParams {
    /// The team's context-repo org slug (`owner/repo`), as `agent_team_list` returns it.
    pub org: String,
    /// The team's name in that org.
    pub team: String,
}

/// The sessions the launch registry knows, with their work items, for finding leads. None
/// when the session list can't be read, so the registry still lists.
pub(crate) async fn live_sessions(app: &tauri::AppHandle) -> Vec<LiveSession> {
    use tauri::Manager;
    let rows = match super::session_list::read_session_list(app, None).await {
        Ok(rows) => rows,
        Err(e) => {
            log::warn!(target: "team_registry", "sessions can't be read for running leads: {e}");
            return Vec::new();
        }
    };
    let launch = app.try_state::<crate::commands::dashboard_launch::DashboardLaunchState>();
    sessions_of(&rows, |handle| {
        launch
            .as_ref()
            .and_then(|launch| launch.work_item(handle))
            .map(|id| id.to_string())
    })
}

/// Session rows as running-lead candidates, each with the work item `work_item` gives its
/// handle.
pub(crate) fn sessions_of(
    rows: &[SessionListRow],
    work_item: impl Fn(&str) -> Option<String>,
) -> Vec<LiveSession> {
    rows.iter()
        .map(|row| LiveSession {
            work_item: work_item(&row.handle),
            session: Some(row.id.clone()),
            agent: row.agent.clone(),
            org: row.team.as_ref().map(|t| t.org.clone()),
            team: row.team.as_ref().map(|t| t.team.clone()),
            launched_by: row.launched_by.clone(),
            state: Result::ok(serde_json::to_value(&row.state))
                .and_then(|v| Value::as_str(&v).map(str::to_string))
                .unwrap_or_default(),
            handle: row.handle.clone(),
        })
        .collect()
}

/// One entry as the tools return it: the entry and its running leads.
pub(crate) fn with_leads(
    entry: &TeamEntry,
    sessions: &[LiveSession],
) -> serde_json::Map<String, Value> {
    let leads = entry
        .lead_agent
        .as_deref()
        .map(|lead| running_leads(&entry.org, &entry.team, lead, sessions))
        .unwrap_or_default();
    let mut row = match serde_json::to_value(entry) {
        Ok(Value::Object(row)) => row,
        _ => serde_json::Map::new(),
    };
    row.insert("runningLeads".into(), json!(leads));
    row
}

/// `agent_team_list`'s reply: every team, each with its running leads.
pub(crate) fn list_reply(entries: &[TeamEntry], sessions: &[LiveSession]) -> Value {
    let teams: Vec<Value> = entries
        .iter()
        .map(|entry| Value::Object(with_leads(entry, sessions)))
        .collect();
    json!({ "ok": true, "data": { "teams": teams } })
}

/// `agent_team_get`'s reply: one team with its views and starters, or `not_found`.
pub(crate) fn get_reply(
    entries: &[TeamEntry],
    params: &AgentTeamGetParams,
    sessions: &[LiveSession],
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
    let mut row = with_leads(entry, sessions);
    let views = entry
        .declaration
        .as_ref()
        .map(|d| d.views.clone())
        .unwrap_or_else(TeamViews::default);
    row.insert("views".into(), json!(views));
    // Starters come with the team's starter pages; none are read yet.
    row.insert("starters".into(), json!([]));
    json!({ "ok": true, "data": row })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team_registry::tests::sample_sessions;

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
            members: Vec::new(),
            declaration: None,
            lead_agent: lead.map(|id| format!("acme/{team}/{id}")),
        }
    }

    fn get(entries: &[TeamEntry], team: &str) -> Value {
        let params = AgentTeamGetParams {
            org: "acme".into(),
            team: team.into(),
        };
        get_reply(entries, &params, &sample_sessions())
    }

    #[test]
    fn list_carries_each_team_with_its_running_leads() {
        let entries = [
            entry("delivery", Some("sprint-lead")),
            entry("steward", Some("steward-lead")),
            entry("research", Some("analyst")),
            entry("design", None),
        ];
        let reply = list_reply(&entries, &sample_sessions());
        assert_eq!(reply["ok"], true);
        let teams = reply["data"]["teams"].as_array().unwrap();
        assert_eq!(teams.len(), 4);
        assert_eq!(
            teams[0]["runningLeads"],
            json!([{"handle": "sprint-3", "session": "tab-sprint-lead", "workItem": "wi_00000000000000a1", "state": "busy"}])
        );
        assert_eq!(teams[0]["valid"], true);
        assert_eq!(teams[0]["leadAgent"], "acme/delivery/sprint-lead");
        assert_eq!(
            teams[1]["runningLeads"],
            json!([{"handle": "steward-weekly", "session": "tab-steward-lead", "workItem": "wi_00000000000000b2", "state": "idle"}])
        );
        // A lead that isn't running, and a team with no lead, have none.
        assert_eq!(teams[2]["runningLeads"], json!([]));
        assert_eq!(teams[3]["runningLeads"], json!([]));
        assert_eq!(teams[3]["mark"], "No team file yet");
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
        assert_eq!(data["starters"], json!([]));
        assert_eq!(data["runningLeads"][0]["session"], "tab-sprint-lead");
        assert_eq!(get(&entries, "design")["data"]["runningLeads"], json!([]));
        let missing = get(&entries, "nowhere");
        assert_eq!(missing["ok"], false);
        assert_eq!(missing["error"]["code"], "not_found");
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
