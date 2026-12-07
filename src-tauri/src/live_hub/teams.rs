// SPDX-License-Identifier: MIT
//! The `teams` topic: every synced team as `agent_team_list` lists it, with its running leads.
//! One row per team, keyed `<org>/<team>`, in that team's view (`team:<org>/<team>`) and in
//! `all`. The hub re-reads the declarations when a team's `config/team.yaml` ([`note_path`])
//! or the org's `teams.yml` ([`registry_file_handler`]) changes, by edit or pull, and when a
//! lead is saved or archived or an org's membership changes (`teams_event`), and projects the
//! rows on each rebuild, so a lead that starts or ends shows with no re-read. A re-read
//! publishes on its own, so a failed rebuild after it still delivers the new rows. Rows equal
//! to the last projection skip the diff, and an unchanged set publishes nothing.

use std::path::Path;

use serde_json::{json, Value};
use tauri::Manager;

use super::projection::{Delta, TopicRegistry};
use crate::content_engine::DispatchHandler;
use crate::context_repo::caller_scope::CallerScope;
use crate::domain::Principal;
use crate::mcp::team_registry_tools::topic_row;
use crate::team_registry::{LiveSession, TeamEntry, TEAM_FILE};

pub const TOPIC: &str = "teams";
/// The org's team list, at the org root.
const TEAMS_YML: &str = "teams.yml";

/// The last registry read and the profile it was read for. Nothing is projected until the
/// first read lands, so a hub that hasn't read yet never publishes no teams.
#[derive(Default)]
pub(crate) struct Registry {
    entries: Option<(Principal, Vec<TeamEntry>)>,
    /// The rows the topic was last replaced with: a projection that builds the same rows
    /// skips the per-view diff.
    last_rows: Option<Vec<(Option<String>, Value)>>,
    /// How many projections reached the topic's diff.
    #[cfg(test)]
    projected: usize,
}

impl Registry {
    pub(crate) fn set(&mut self, principal: Principal, entries: Vec<TeamEntry>) {
        self.entries = Some((principal, entries));
    }

    /// Drop another profile's read, so after a switch its teams leave the topic on the next
    /// rebuild even when the new profile's read fails.
    fn keep_only(&mut self, principal: &Principal) {
        if let Some((read_for, entries)) = &mut self.entries {
            if read_for != principal {
                *read_for = principal.clone();
                entries.clear();
            }
        }
    }

    /// Replace the topic's rows with the last read and `sessions`' running leads, unless they
    /// equal the rows it last replaced them with.
    pub(crate) fn project(
        &mut self,
        projections: &mut TopicRegistry,
        sessions: &[LiveSession],
    ) -> Result<Vec<Delta>, String> {
        let Some((_, entries)) = &self.entries else {
            return Ok(Vec::new());
        };
        let rows = rows(entries, sessions);
        if self.last_rows.as_ref() == Some(&rows) {
            return Ok(Vec::new());
        }
        #[cfg(test)]
        {
            self.projected += 1;
        }
        let deltas = TopicRegistry::replace(projections, TOPIC, rows.clone(), None)?;
        self.last_rows = Some(rows);
        Ok(deltas)
    }
}

/// The topic's deltas from the last read and the hub's sessions, each with the work item the
/// launch registry gave its handle. Called under the `model` lock; the caller publishes the
/// deltas after releasing it.
pub(super) fn project_teams(model: &mut super::Model) -> Result<Vec<Delta>, String> {
    let super::Model {
        teams,
        rows,
        work_items,
        projections,
        ..
    } = model;
    let sessions = crate::mcp::team_registry_tools::sessions_from_rows(rows, |handle| {
        work_items.get(handle).cloned()
    });
    Registry::project(teams, projections, &sessions)
}

/// The topic's rows: each team's `agent_team_list` row with an `id`, in its team's view.
fn rows(entries: &[TeamEntry], sessions: &[LiveSession]) -> Vec<(Option<String>, Value)> {
    entries
        .iter()
        .map(|entry| {
            (
                Some(super::view_key::team_key(&entry.org, &entry.team)),
                json!(topic_row(entry, sessions)),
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
        // A team's own declaration; a New repo has no team folder to hold one.
        crate::context_repo::team_scoped_dir(org_root, team, crate::context_repo::DirKind::Config)
            .is_some_and(|config| path == config.join(TEAM_FILE))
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

/// The handler for the org root's direct children, registered beside its non-recursive
/// watch: a change to `teams.yml`, by edit or pull, re-reads the registry.
pub(crate) fn registry_file_handler<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    root: &Path,
) -> DispatchHandler {
    let file = root.join(TEAMS_YML);
    let canonical = root.canonicalize().ok().map(|root| root.join(TEAMS_YML));
    std::sync::Arc::new(move |path: &Path| {
        if path == file || canonical.as_deref() == Some(path) {
            if let Some(hub) = app.try_state::<super::LiveHub>() {
                super::LiveHub::invalidate(&hub, super::REBUILD | super::TEAMS);
            }
        }
    })
}

/// Read every synced team, as the human sees them, into the hub. A failed read keeps the
/// last one; a read that a profile switch overtook is dropped.
async fn refresh<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let Ok((home, user_id)) = crate::commands::route_to_context::resolve_ambient(app).await else {
        return;
    };
    let principal = Principal::from(user_id);
    let hub = app.state::<super::LiveHub>();
    hub.model.lock().unwrap().teams.keep_only(&principal);
    let reader = principal.clone();
    let read = crate::commands::await_blocking("live_hub.teams", move || {
        crate::team_registry::read(&home, &reader, &CallerScope::Human)
    })
    .await;
    if crate::commands::local_profile::active(app).is_ok_and(|p| p.principal != principal) {
        log::debug!(target: "live_hub", "teams: unavailable: profile changed");
        return;
    }
    match read {
        Ok(entries) => hub.model.lock().unwrap().teams.set(principal, entries),
        Err(error) => log::warn!(target: "live_hub", "teams: {error}"),
    }
}

/// Re-read the registry and publish the topic from the hub's current sessions, so the read
/// reaches subscribers even when the rebuild after it fails. Nothing projects before a
/// rebuild has landed sessions: until then every lead would read as not running.
pub(super) async fn refresh_and_project<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    refresh(app).await;
    let hub = app.state::<super::LiveHub>();
    let deltas = {
        let mut model = hub.model.lock().unwrap();
        if !model.sessions_landed {
            return;
        }
        project_teams(&mut model)
    };
    match deltas {
        Ok(deltas) => super::publish(app, deltas),
        Err(error) => log::warn!(target: "live_hub", "teams: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context_repo::caller_scope::tests::Fixture;
    use crate::domain::Principal;
    use crate::mcp::session_list::SessionState;

    const DECLARED: &str = "title: Child team\nhandles: [story]\nlead:\n  agent: reader\n";

    fn me() -> Principal {
        Principal::from(1u64)
    }

    fn read(f: &Fixture) -> Vec<TeamEntry> {
        crate::team_registry::read(&f.home, &me(), &CallerScope::Human).unwrap()
    }

    fn lead_session(state: SessionState) -> LiveSession {
        LiveSession {
            handle: "reader-1".into(),
            session: Some("tab-reader".into()),
            agent: Some("acme/ctx/child/reader".into()),
            org: Some("acme/ctx".into()),
            team: Some("child".into()),
            work_item: Some("wi_00000000000000c3".into()),
            launched_by: None,
            state,
            crashed: false,
        }
    }

    /// A session in the child team that leads nothing.
    fn other_session(state: SessionState) -> LiveSession {
        LiveSession {
            handle: "helper-1".into(),
            session: Some("tab-helper".into()),
            agent: Some("acme/ctx/child/helper".into()),
            org: Some("acme/ctx".into()),
            team: Some("child".into()),
            work_item: None,
            launched_by: None,
            state,
            crashed: false,
        }
    }

    /// The lead's session list row, as a rebuild lands it in the hub.
    fn lead_row(state: SessionState) -> crate::mcp::session_list::SessionListRow {
        let mut row = crate::commands::role_startup::tests::session_row("reader-1", state);
        row.session = Some("tab-reader".into());
        row.agent = Some("acme/ctx/child/reader".into());
        row.team = Some(crate::commands::dashboard_launch::LaunchTeam {
            org: "acme/ctx".into(),
            team: "child".into(),
        });
        row
    }

    type Sent = std::sync::Arc<std::sync::Mutex<Vec<Value>>>;

    /// A mock app whose hub holds `read` and, when `landed`, the running lead a first rebuild
    /// landed, with a frame on the child team's view; and the deltas that frame receives. The
    /// app has no profile, so `refresh` fails before reading and keeps the hub's read: the
    /// read a test seeds stands in for the one a `TEAMS` pass makes.
    fn mock_app(
        read: Option<Vec<TeamEntry>>,
        landed: bool,
    ) -> (tauri::App<tauri::test::MockRuntime>, Sent) {
        use tauri::Listener;
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.manage(super::super::LiveHub::default());
        {
            let hub = app.state::<super::super::LiveHub>();
            let mut model = hub.model.lock().unwrap();
            if let Some(entries) = read {
                model.teams.set(me(), entries);
            }
            if landed {
                model.rows = vec![lead_row(SessionState::Running)];
                model
                    .work_items
                    .insert("reader-1".into(), "wi_00000000000000c3".into());
                model.sessions_landed = true;
            }
            let key = super::super::view_key::team_key("acme/ctx", "child");
            model
                .projections
                .subscribe_window("frame", TOPIC, &key, None, None)
                .unwrap();
        }
        let sent = Sent::default();
        let capture = sent.clone();
        app.listen_any("codesense:subscription-delta", move |event| {
            let message: Value = serde_json::from_str(event.payload()).unwrap();
            if message["subscriptionId"] == "frame" {
                capture.lock().unwrap().push(message["delta"].clone());
            }
        });
        (app, sent)
    }

    fn projected<R: tauri::Runtime>(app: &tauri::App<R>) -> usize {
        let hub = app.state::<super::super::LiveHub>();
        let model = hub.model.lock().unwrap();
        model.teams.projected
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
            hub.registry.set(me(), read(f));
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
            self.registry.set(me(), read(f));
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

        let started = hub.project(&[lead_session(SessionState::Running)]);
        assert_eq!(
            started[0].upserts[0]["runningLeads"],
            json!([{"handle": "reader-1", "session": "tab-reader", "workItem": "wi_00000000000000c3", "state": "running"}])
        );
        let ended = hub.project(&[lead_session(SessionState::Exited)]);
        assert_eq!(ended[0].upserts[0]["runningLeads"], json!([]));
    }

    /// With tiles off the topic carries the same rows as with them on, and neither read nor
    /// projection writes a file.
    #[test]
    fn the_topic_ignores_the_tiles_flag_and_writes_nothing() {
        let f = Fixture::new();
        f.agent("child", "reader");
        f.write("child", "config/team.yaml", DECLARED);
        // Every file under the home folder, the org's checkout and the app state among them.
        let tree = || {
            let mut files: Vec<(std::path::PathBuf, Vec<u8>)> = walkdir::WalkDir::new(&f.home)
                .into_iter()
                .filter_map(|e| e.ok())
                .filter(|e| e.file_type().is_file())
                .map(|e| {
                    let bytes = std::fs::read(e.path()).unwrap_or_default();
                    (e.into_path(), bytes)
                })
                .collect();
            files.sort();
            files
        };
        let topic = |tiles: bool| {
            crate::flags::tests::local_tiles(&f.home, tiles);
            let before = tree();
            let mut hub = Hub::new(&f);
            hub.project(&[lead_session(SessionState::Running)]);
            let rows = hub
                .projections
                .snapshot(TOPIC, "team:acme/ctx/child")
                .unwrap()
                .snapshot;
            assert_eq!(tree(), before, "tiles {tiles}: the topic writes no file");
            rows
        };
        let off = topic(false);
        assert_eq!(off[0]["declared"], true);
        assert_eq!(off, topic(true));
    }

    /// A profile switch drops the previous profile's teams from the topic.
    #[test]
    fn another_profiles_read_leaves_the_topic() {
        let f = Fixture::new();
        let mut hub = Hub::new(&f);
        hub.registry.keep_only(&me());
        assert!(
            hub.project(&[]).is_empty(),
            "the same profile keeps its read"
        );
        hub.registry.keep_only(&Principal::from(2u64));
        let switched = hub.project(&[]);
        assert_eq!(switched[0].removes, ["acme/ctx/child"]);
    }

    /// Only a change a team row shows reaches the topic's diff: a non-lead going idle on
    /// another tab builds the same rows, while a lead's state or crash builds new ones.
    #[test]
    fn a_non_lead_session_change_is_not_reprojected_and_a_lead_state_change_is() {
        let f = Fixture::new();
        f.agent("child", "reader");
        f.write("child", "config/team.yaml", DECLARED);
        let mut hub = Hub::new(&f);
        let running = hub.project(&[
            lead_session(SessionState::Running),
            other_session(SessionState::Running),
        ]);
        assert_eq!(running.len(), 1);
        let projected = hub.registry.projected;

        let mut other = other_session(SessionState::Idle);
        other.session = Some("tab-helper-2".into());
        assert!(hub
            .project(&[lead_session(SessionState::Running), other.clone()])
            .is_empty());
        assert_eq!(
            hub.registry.projected, projected,
            "a non-lead change skips the diff"
        );

        let idle = hub.project(&[lead_session(SessionState::Idle), other.clone()]);
        assert_eq!(idle.len(), 1);
        assert_eq!(idle[0].upserts[0]["runningLeads"][0]["state"], "idle");
        assert_eq!(hub.registry.projected, projected + 1);

        let mut crashed = lead_session(SessionState::Idle);
        crashed.crashed = true;
        let ended = hub.project(&[crashed, other]);
        assert_eq!(ended.len(), 1);
        assert_eq!(ended[0].upserts[0]["runningLeads"], json!([]));
        assert_eq!(hub.registry.projected, projected + 2);
    }

    /// A read that changes a row projects once; an equal read, or a second projection of the
    /// same read, skips the diff. A profile switch empties the read, which changes the rows.
    #[test]
    fn a_read_that_changes_a_row_projects_once_and_an_equal_read_does_not() {
        let f = Fixture::new();
        f.agent("child", "reader");
        let mut hub = Hub::new(&f);
        let projected = hub.registry.projected;
        assert!(hub.reread(&f, &[]).is_empty());
        assert_eq!(
            hub.registry.projected, projected,
            "an equal read skips the diff"
        );

        f.write("child", "config/team.yaml", DECLARED);
        let saved = hub.reread(&f, &[]);
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].upserts[0]["declared"], true);
        assert_eq!(hub.registry.projected, projected + 1);
        assert!(hub.project(&[]).is_empty());
        assert_eq!(
            hub.registry.projected,
            projected + 1,
            "one read projects once"
        );

        hub.registry.keep_only(&Principal::from(2u64));
        let switched = hub.project(&[]);
        assert_eq!(switched[0].removes, ["acme/ctx/child"]);
        assert_eq!(hub.registry.projected, projected + 2);
    }

    /// A `TEAMS` pass publishes its read on its own, with the leads the last rebuild landed.
    #[tokio::test]
    async fn refresh_and_project_publishes_teams_without_a_rebuild() {
        let f = Fixture::new();
        f.agent("child", "reader");
        f.write("child", "config/team.yaml", DECLARED);
        let (app, sent) = mock_app(Some(read(&f)), true);
        refresh_and_project(app.handle()).await;
        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["topic"], TOPIC);
        assert_eq!(sent[0]["upserts"][0]["declared"], true);
        assert_eq!(
            sent[0]["upserts"][0]["runningLeads"],
            json!([{"handle": "reader-1", "session": "tab-reader", "workItem": "wi_00000000000000c3", "state": "running"}])
        );
    }

    #[tokio::test]
    async fn refresh_and_project_before_the_first_read_publishes_nothing() {
        let (app, sent) = mock_app(None, true);
        refresh_and_project(app.handle()).await;
        assert!(sent.lock().unwrap().is_empty());
        assert_eq!(projected(&app), 0);
    }

    /// Before a rebuild lands sessions every lead would read as not running, so a read
    /// projects nothing yet.
    #[tokio::test]
    async fn refresh_and_project_before_the_first_rebuild_publishes_nothing() {
        let f = Fixture::new();
        f.agent("child", "reader");
        f.write("child", "config/team.yaml", DECLARED);
        let (app, sent) = mock_app(Some(read(&f)), false);
        refresh_and_project(app.handle()).await;
        assert!(sent.lock().unwrap().is_empty());
        assert_eq!(projected(&app), 0);
    }

    /// The rebuild that landed sessions projected the old read; a new read then reaches the
    /// frame with no rebuild after it, as when that rebuild fails.
    #[tokio::test]
    async fn teams_publish_survives_a_failed_rebuild() {
        use super::super::LiveHub;
        let f = Fixture::new();
        f.agent("child", "reader");
        let (app, sent) = mock_app(Some(read(&f)), true);
        let hub = app.state::<LiveHub>();
        let landed = project_teams(&mut hub.model.lock().unwrap()).unwrap();
        assert_eq!(landed.len(), 1);
        assert_eq!(landed[0].upserts[0]["declared"], false);
        super::super::publish(app.handle(), landed);
        assert_eq!(sent.lock().unwrap().len(), 1);

        f.write("child", "config/team.yaml", DECLARED);
        hub.model.lock().unwrap().teams.set(me(), read(&f));
        refresh_and_project(app.handle()).await;
        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[1]["upserts"][0]["declared"], true);
        assert_eq!(
            sent[1]["upserts"][0]["runningLeads"][0]["handle"],
            "reader-1"
        );
    }

    /// A `TEAMS` pass and the rebuild after it project through one helper: the rebuild's
    /// projection of the same read and sessions is quiet, and its lead change publishes once.
    #[tokio::test]
    async fn refresh_and_project_then_rebuild_publishes_each_change_once() {
        use super::super::LiveHub;
        let f = Fixture::new();
        f.agent("child", "reader");
        f.write("child", "config/team.yaml", DECLARED);
        let (app, sent) = mock_app(Some(read(&f)), true);
        refresh_and_project(app.handle()).await;
        assert_eq!(sent.lock().unwrap().len(), 1);

        let hub = app.state::<LiveHub>();
        let rebuilt = project_teams(&mut hub.model.lock().unwrap()).unwrap();
        assert!(rebuilt.is_empty(), "the same rows publish once");
        assert_eq!(projected(&app), 1);

        hub.model.lock().unwrap().rows = vec![lead_row(SessionState::Idle)];
        let rebuilt = project_teams(&mut hub.model.lock().unwrap()).unwrap();
        super::super::publish(app.handle(), rebuilt);
        let sent = sent.lock().unwrap();
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[1]["upserts"][0]["runningLeads"][0]["state"], "idle");
        assert_eq!(projected(&app), 2);
    }

    /// The flag wiring: a declaration or `teams.yml` event and the registry's own events set
    /// TEAMS, which the hub loop re-reads on; routine, content and activity churn don't.
    #[tokio::test]
    async fn registry_events_and_only_they_reread_the_registry() {
        use super::super::{event_flags, LiveHub, REBUILD, TEAMS};
        use std::sync::atomic::Ordering;
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.manage(LiveHub::default());
        let hub = app.state::<LiveHub>();
        let org_root = Path::new("/r/acme/ctx");
        let team_dir = org_root.join("child");
        let dispatcher = crate::content_engine::Dispatcher::new(50, 100, 60_000, 500);
        dispatcher.register_handler(
            org_root,
            registry_file_handler(app.handle().clone(), org_root),
        );

        dispatcher.dispatch(&org_root.join("org.yml"));
        note_path(app.handle(), &team_dir, &team_dir.join("content/a.md"));
        assert_eq!(hub.dirty.load(Ordering::Acquire), 0);

        dispatcher.dispatch(&org_root.join(TEAMS_YML));
        assert_eq!(hub.next_batch().await, REBUILD | TEAMS);
        note_path(app.handle(), &team_dir, &team_dir.join("config/team.yaml"));
        assert_eq!(hub.next_batch().await, REBUILD | TEAMS);
        // A lead's agent file, added, edited or archived by a pull or by hand.
        super::super::agent_definitions::note_path(
            app.handle(),
            &me(),
            &team_dir,
            "acme/ctx",
            "child",
            &team_dir.join("config/agents/reader/agent.yaml"),
        );
        assert_ne!(hub.next_batch().await & TEAMS, 0);
        // Any agent file of a team, not only its lead's: it changes the default members.
        super::super::agent_definitions::note_path(
            app.handle(),
            &me(),
            &team_dir,
            "acme/ctx",
            "child",
            &team_dir.join("config/agents/helper/agent.yaml"),
        );
        assert_ne!(hub.next_batch().await & TEAMS, 0);
        // The scratch space is never a team, so its agent files leave the registry alone but
        // still rebuild the sessions and definitions.
        let scratch = org_root.join(crate::context_repo::scratch_space::SCRATCH_TEAM);
        super::super::agent_definitions::note_path(
            app.handle(),
            &me(),
            &scratch,
            "acme/ctx",
            crate::context_repo::scratch_space::SCRATCH_TEAM,
            &scratch.join("config/agents/helper/agent.yaml"),
        );
        assert_eq!(hub.next_batch().await, REBUILD | super::super::DEFINITIONS);

        for event in [
            "agents:changed",
            "context-attachments-changed",
            crate::commands::registry_local::ORG_REGISTRY_CHANGED_EVENT,
            crate::commands::scratch_use::SCRATCH_USE_CHANGED_EVENT,
            crate::commands::agent_accounts::LOGIN_EVENT,
        ] {
            assert_ne!(event_flags(event) & TEAMS, 0, "{event}");
        }
        for event in [
            "routines:changed",
            "context-index-changed",
            "agents-changed",
            crate::commands::agent_accounts::LIFECYCLE_EVENT,
        ] {
            assert_eq!(event_flags(event) & TEAMS, 0, "{event}");
        }
    }

    /// The registration the app makes on team activation: a non-recursive watch on the org
    /// root, and a handler there that turns a `teams.yml` event into a re-read.
    #[tokio::test]
    async fn activation_watches_the_org_roots_teams_yml() {
        use super::super::{LiveHub, TEAMS};
        use crate::commands::watch::WatcherState;
        let temporary = tempfile::tempdir().unwrap();
        let home = temporary.path().join(".codesense");
        let org_root = home.join("users/1/context/acme/ctx");
        std::fs::create_dir_all(org_root.join("child/content")).unwrap();
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.manage(WatcherState::default());
        app.manage(LiveHub::default());
        app.manage(crate::commands::local_profile::LocalProfileState::for_test(
            &home,
            1,
            crate::commands::local_profile::MachineOwner::LegacyGithub { id: 1 },
        ));
        crate::commands::watch::start_watching_impl(app.handle().clone(), vec![], 0).unwrap();
        let state = app.state::<WatcherState>();
        crate::commands::watch::register_worktree_move_watch(
            app.handle(),
            &state,
            &org_root,
            "acme/ctx",
        );

        let watched = state.watcher_handle().unwrap().watched_paths().unwrap();
        let canonical = org_root.canonicalize().unwrap();
        assert!(watched.iter().any(|p| *p == org_root || *p == canonical));
        let hub = app.state::<LiveHub>();
        assert_eq!(
            hub.dirty.load(std::sync::atomic::Ordering::Acquire) & TEAMS,
            0
        );
        state.dispatcher.dispatch(&org_root.join(TEAMS_YML));
        assert_ne!(hub.next_batch().await & TEAMS, 0);
    }

    #[test]
    fn a_new_layout_repo_has_no_team_declaration_to_reread() {
        let repo = crate::context_repo::test_repo(crate::context_repo::ContextLayout::New, &[]);
        let team = repo.path().join("child");
        assert!(!is_declaration(&team, &team.join("config/team.yaml")));
        assert!(!is_declaration(
            &team,
            &repo.path().join("config/team.yaml")
        ));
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
