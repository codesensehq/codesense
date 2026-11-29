// SPDX-License-Identifier: MIT
//! The `teams` topic: every synced team as `agent_team_list` lists it, with its running leads.
//! One row per team, keyed `<org>/<team>`, in that team's view (`team:<org>/<team>`) and in
//! `all`. The hub re-reads the declarations when a team's `config/team.yaml` changes
//! ([`note_path`]) and on every definitions change (a lead saved or archived, a team synced or
//! removed, `teams.yml` edited), and projects the rows on each rebuild, so a lead that starts
//! or ends shows with no re-read. An unchanged set publishes nothing.

use std::path::Path;

use serde_json::{json, Value};
use tauri::Manager;

use super::projection::{Delta, TopicRegistry};
use crate::context_repo::caller_scope::CallerScope;
use crate::mcp::team_registry_tools::with_leads;
use crate::team_registry::{LiveSession, TeamEntry, TEAM_FILE};

pub const TOPIC: &str = "teams";

/// The last registry read. Nothing is projected until the first read lands, so a hub that
/// hasn't read yet never publishes no teams.
#[derive(Default)]
pub(crate) struct Registry {
    entries: Option<Vec<TeamEntry>>,
}

impl Registry {
    pub(crate) fn set(&mut self, entries: Vec<TeamEntry>) {
        self.entries = Some(entries);
    }

    /// Replace the topic's rows with the last read and `sessions`' running leads.
    pub(crate) fn project(
        &self,
        projections: &mut TopicRegistry,
        sessions: &[LiveSession],
    ) -> Result<Vec<Delta>, String> {
        let Some(entries) = &self.entries else {
            return Ok(Vec::new());
        };
        TopicRegistry::replace(projections, TOPIC, rows(entries, sessions), None)
    }
}

/// The topic's rows: each team's `agent_team_list` row with an `id`, in its team's view.
fn rows(entries: &[TeamEntry], sessions: &[LiveSession]) -> Vec<(Option<String>, Value)> {
    entries
        .iter()
        .map(|entry| {
            let mut row = with_leads(entry, sessions);
            row.insert("id".into(), json!(format!("{}/{}", entry.org, entry.team)));
            (
                Some(super::view_key::team_key(&entry.org, &entry.team)),
                Value::Object(row),
            )
        })
        .collect()
}

/// Whether `path` is the declaration of the team at `team_dir`.
fn is_declaration(team_dir: &Path, path: &Path) -> bool {
    let (Some(org_root), Some(team)) = (team_dir.parent(), team_dir.file_name()) else {
        return false;
    };
    team.to_str().is_some_and(|team| {
        path == crate::context_repo::path_to_team_config_dir(org_root, team).join(TEAM_FILE)
    })
}

/// A file event under a team folder: a change to its declaration re-reads the registry.
pub(crate) fn note_path<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    team_dir: &Path,
    path: &Path,
) {
    if is_declaration(team_dir, path) {
        if let Some(hub) = app.try_state::<super::LiveHub>() {
            super::LiveHub::invalidate(&hub, super::REBUILD | super::TEAMS);
        }
    }
}

/// Read every synced team, as the human sees them, into the hub. A failed read keeps the
/// last one.
pub(super) async fn refresh<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Ok((home, principal)) = crate::commands::route_to_context::resolve_ambient(app).await
    else {
        return;
    };
    let read = crate::commands::await_blocking("live_hub.teams", move || {
        crate::team_registry::read(&home, &principal.into(), &CallerScope::Human)
    })
    .await;
    match read {
        Ok(entries) => app
            .state::<super::LiveHub>()
            .model
            .lock()
            .unwrap()
            .teams
            .set(entries),
        Err(error) => log::warn!(target: "live_hub", "teams: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context_repo::caller_scope::tests::Fixture;
    use crate::domain::Principal;

    const DECLARED: &str = "title: Child team\nhandles: [story]\nlead:\n  agent: reader\n";

    fn me() -> Principal {
        Principal::from(1u64)
    }

    fn read(f: &Fixture) -> Vec<TeamEntry> {
        crate::team_registry::read(&f.home, &me(), &CallerScope::Human).unwrap()
    }

    fn lead_session(state: &str) -> LiveSession {
        LiveSession {
            handle: "reader-1".into(),
            session: Some("tab-reader".into()),
            agent: Some("acme/ctx/child/reader".into()),
            org: Some("acme/ctx".into()),
            team: Some("child".into()),
            work_item: Some("wi_00000000000000c3".into()),
            launched_by: None,
            state: state.into(),
        }
    }

    /// The registry as the hub holds it, and a subscriber on the child team's view.
    struct Hub {
        registry: Registry,
        projections: TopicRegistry,
    }

    impl Hub {
        fn new(f: &Fixture) -> Self {
            let mut hub = Self {
                registry: Registry::default(),
                projections: TopicRegistry::default(),
            };
            hub.registry.set(read(f));
            hub.registry.project(&mut hub.projections, &[]).unwrap();
            let key = super::super::view_key::team_key("acme/ctx", "child");
            hub.projections
                .subscribe_window("frame", TOPIC, &key, None, None)
                .unwrap();
            hub
        }

        /// A file event re-reads the registry, then a rebuild projects it: the deltas the
        /// subscriber receives.
        fn reread(&mut self, f: &Fixture, sessions: &[LiveSession]) -> Vec<Delta> {
            self.registry.set(read(f));
            self.project(sessions)
        }

        fn project(&mut self, sessions: &[LiveSession]) -> Vec<Delta> {
            let deltas = self
                .registry
                .project(&mut self.projections, sessions)
                .unwrap();
            self.projections
                .deliver(&deltas)
                .into_iter()
                .filter(|(id, _)| id == "frame")
                .map(|(_, delta)| delta)
                .collect()
        }
    }

    #[test]
    fn the_topic_is_registered_and_open_to_frames() {
        let mut projections = TopicRegistry::default();
        assert!(projections.subscribe(TOPIC, "all", None).is_ok());
        assert!(!super::super::projection::host_only(TOPIC));
    }

    #[test]
    fn nothing_is_published_before_the_first_read() {
        let mut projections = TopicRegistry::default();
        let deltas = Registry::default().project(&mut projections, &[]).unwrap();
        assert!(deltas.is_empty());
    }

    /// Save, change and archive: each reaches a subscriber as a delta with no restart, and
    /// an event that changes nothing publishes nothing.
    #[test]
    fn a_saved_changed_or_archived_declaration_reaches_a_subscriber() {
        let f = Fixture::new();
        let lead = f.agent("child", "reader");
        let mut hub = Hub::new(&f);
        assert_eq!(
            hub.projections
                .snapshot(TOPIC, "team:acme/ctx/child")
                .unwrap()
                .snapshot[0]["declared"],
            false
        );

        f.write("child", "config/team.yaml", DECLARED);
        let saved = hub.reread(&f, &[]);
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].topic, TOPIC);
        assert_eq!(saved[0].upserts[0]["id"], "acme/ctx/child");
        assert_eq!(saved[0].upserts[0]["declared"], true);
        assert_eq!(saved[0].upserts[0]["valid"], true);
        assert_eq!(saved[0].upserts[0]["title"], "Child team");

        assert!(hub.reread(&f, &[]).is_empty(), "an unchanged read is quiet");

        f.write(
            "child",
            "config/team.yaml",
            &DECLARED.replace("Child team", "Readers"),
        );
        let changed = hub.reread(&f, &[]);
        assert_eq!(changed[0].upserts[0]["title"], "Readers");

        crate::agents::service::archive(&f.home, &me(), &lead, &crate::routines::Author::user("1"))
            .unwrap();
        let archived = hub.reread(&f, &[]);
        assert_eq!(archived[0].upserts[0]["valid"], false);
        assert!(archived[0].upserts[0]["reason"].is_string());
        // No other team's row reaches the child team's view.
        assert!(archived
            .iter()
            .flat_map(|d| &d.upserts)
            .all(|row| row["team"] == "child"));
    }

    /// A lead that starts or ends shows on the next rebuild, with no re-read.
    #[test]
    fn a_running_lead_shows_without_a_reread() {
        let f = Fixture::new();
        f.agent("child", "reader");
        f.write("child", "config/team.yaml", DECLARED);
        let mut hub = Hub::new(&f);

        let started = hub.project(&[lead_session("busy")]);
        assert_eq!(
            started[0].upserts[0]["runningLeads"],
            json!([{"handle": "reader-1", "session": "tab-reader", "workItem": "wi_00000000000000c3", "state": "busy"}])
        );
        let ended = hub.project(&[lead_session("exited")]);
        assert_eq!(ended[0].upserts[0]["runningLeads"], json!([]));
    }

    #[test]
    fn only_a_team_folders_declaration_rereads() {
        let team = Path::new("/r/acme/ctx/child");
        assert!(is_declaration(team, &team.join("config/team.yaml")));
        assert!(!is_declaration(team, &team.join("config/other.yaml")));
        assert!(!is_declaration(
            team,
            &team.join("content/config/team.yaml")
        ));
        assert!(!is_declaration(
            team,
            Path::new("/r/acme/ctx/sibling/config/team.yaml")
        ));
    }
}
