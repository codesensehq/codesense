// SPDX-License-Identifier: MIT
// The registry read: the validation table, derived entries, the tiles-off read, and running
// leads on the shared 14:02 fixture.

use super::*;
use crate::context_repo::caller_scope::tests::Fixture;
use crate::mcp::team_registry_tools::{get_reply, list_reply, AgentTeamGetParams};
use serde_json::json;

const SAMPLE_DAY: &str = include_str!("../../../tests/fixtures/sample-day-1402.json");
const ORG: &str = "acme/ctx";

fn me() -> Principal {
    Principal::from(1u64)
}

fn agents(f: &Fixture) -> Vec<DiscoveredAgent> {
    discover_agents_for(&f.home, &me(), true, &CallerScope::default()).unwrap()
}

fn declare(f: &Fixture, team: &str, yaml: &str) {
    f.write(team, "config/team.yaml", yaml);
}

fn read_all(f: &Fixture) -> Vec<TeamEntry> {
    read(&f.home, &me(), &CallerScope::default()).unwrap()
}

fn team<'a>(entries: &'a [TeamEntry], name: &str) -> &'a TeamEntry {
    entries
        .iter()
        .find(|e| e.team == name)
        .unwrap_or_else(|| panic!("{name} is listed"))
}

const VALID: &str = "title: Child team\ndoes: Reads things\nhandles: [story]\nlead:\n  agent: reader\n  role: lead\n  exclusive: per-sprint\n  launch: {target: team-workspace}\nviews:\n  story_page: story\n  lead: [pipeline]\norigin: user\nrevision: 3\n";

#[test]
fn a_valid_declaration_reads_with_its_fields() {
    let f = Fixture::new();
    f.agent("child", "reader");
    declare(&f, "child", VALID);
    let entries = read_all(&f);
    let child = team(&entries, "child");
    assert!(child.valid, "{:?}", child.reason);
    assert_eq!(child.reason, None);
    assert!(child.declared);
    assert_eq!(child.title, "Child team");
    assert_eq!(child.lead_agent.as_deref(), Some("acme/ctx/child/reader"));
    assert_eq!(child.members, vec!["reader".to_string()]);
    let declaration = child.declaration.as_ref().unwrap();
    assert_eq!(declaration.version, 1);
    assert_eq!(declaration.lead.exclusive, Some(LeadExclusive::PerSprint));
    assert_eq!(
        declaration.lead.launch.as_ref().unwrap()["target"],
        "team-workspace"
    );
    assert_eq!(declaration.views.lead, vec!["pipeline".to_string()]);
    assert_eq!(declaration.origin, Some(TeamOrigin::User));
    assert_eq!(declaration.revision, 3);
    // The scratch space is never a team.
    assert!(entries.iter().all(|e| !is_scratch_team(&e.team)));
}

/// The validation table: each row is one declaration and the reason it reads with.
#[test]
fn invalid_declarations_keep_their_reason() {
    let f = Fixture::new();
    f.agent("child", "reader");
    let old = f.agent("child", "old-lead");
    crate::agents::service::archive(&f.home, &me(), &old, &crate::routines::Author::user("1"))
        .unwrap();
    std::fs::create_dir_all(f.path("child", "views")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(f.root.join("parent"), f.path("child", "views/out")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(
        f.root.join("parent/panes/parent.html"),
        f.path("child", "panes/linked.html"),
    )
    .unwrap();
    let with = |lead: &str, rest: &str| {
        format!("title: Child\nhandles: [story]\nlead:\n  agent: {lead}\n{rest}")
    };
    let mut table: Vec<(String, Option<String>)> = vec![
        (with("reader", ""), None),
        (with("rt-lead", ""), Some("lead rt-lead doesn't exist".into())),
        (with("old-lead", ""), Some("lead old-lead is archived".into())),
        (with("acme/ctx/child/reader", ""), None),
        (with("acme/ctx/parent/reader", ""), Some("lead acme/ctx/parent/reader doesn't exist".into())),
        (with("child/reader", ""), None),
        (with("parent/reader", ""), Some("lead parent/reader doesn't exist".into())),
        (with("''", ""), Some("lead.agent is missing".into())),
        (
            "title: Child\nhandles: []\nlead:\n  agent: reader\n".into(),
            Some("handles is empty".into()),
        ),
        (
            "title: Child\nlead:\n  agent: reader\n".into(),
            Some("handles is empty".into()),
        ),
        (
            format!("version: 2\n{}", with("reader", "")),
            Some("schema version 2 is newer than this build reads (1)".into()),
        ),
        (format!("version: 1\n{}", with("reader", "")), None),
        (
            with("reader", "views:\n  story_page: ../parent/content/secret.md\n"),
            Some("view story_page leaves the team folder: ../parent/content/secret.md".into()),
        ),
        (
            with("reader", "views:\n  agent_page: /etc/hosts\n"),
            Some("view agent_page leaves the team folder: /etc/hosts".into()),
        ),
        (
            with("reader", "views:\n  lead: [pipeline, ../../x.html]\n"),
            Some("view lead[1] leaves the team folder: ../../x.html".into()),
        ),
        (
            with("reader", "views:\n  landing_page: content/shared.md\n  story_page: panes/child.html\n  agent_page: not-there-yet\n"),
            None,
        ),
        // A view follows the rule teams.yml pages do: no `..` at all, no hidden file.
        (
            with("reader", "views:\n  landing_page: content/../content/shared.md\n"),
            Some("view landing_page leaves the team folder: content/../content/shared.md".into()),
        ),
        (
            with("reader", "views:\n  agent_page: .claude/x.md\n"),
            Some("view agent_page leaves the team folder: .claude/x.md".into()),
        ),
        (
            "title: '  '\nhandles: [story]\nlead:\n  agent: reader\n".into(),
            Some("title is empty".into()),
        ),
    ];
    #[cfg(unix)]
    table.extend([
        (
            with(
                "reader",
                "views:\n  story_page: views/out/content/secret.md\n",
            ),
            Some("view story_page leaves the team folder: views/out/content/secret.md".into()),
        ),
        (
            with("reader", "views:\n  agent_page: linked\n"),
            Some("view agent_page leaves the team folder: linked".into()),
        ),
    ]);
    let agents = agents(&f);
    for (yaml, reason) in table {
        declare(&f, "child", &yaml);
        let entry = entry(ORG, "child", &f.root, &agents);
        assert_eq!(entry.reason, reason, "{yaml}");
        assert_eq!(entry.valid, reason.is_none(), "{yaml}");
        assert!(entry.declared);
        // A newer schema is refused before its shape is read.
        let refused = yaml.starts_with("version: 2");
        assert_eq!(entry.declaration.is_none(), refused, "{yaml}");
    }
}

#[test]
fn an_invalid_declaration_lists_no_escaping_view() {
    let f = Fixture::new();
    f.agent("child", "reader");
    declare(
        &f,
        "child",
        "title: Child\nhandles: [story]\nlead:\n  agent: reader\nviews:\n  story_page: ../other/x.md\n  lead: [pipeline]\n",
    );
    let entries = read_all(&f);
    let child = team(&entries, "child");
    assert!(!child.valid);
    assert_eq!(
        child.reason.as_deref(),
        Some("view story_page leaves the team folder: ../other/x.md")
    );
    let declaration = child.declaration.as_ref().unwrap();
    assert_eq!(declaration.views, TeamViews::default());
    assert_eq!(child.views, TeamViews::default());
    let wire = serde_json::to_value(child).unwrap();
    assert_eq!(wire["declaration"]["views"], json!({}));
    assert_eq!(wire["declaration"]["title"], "Child");
}

#[test]
fn an_unreadable_declaration_is_invalid_with_why() {
    let f = Fixture::new();
    f.agent("child", "reader");
    let agents = agents(&f);
    for yaml in [
        "title: [unclosed\n",
        "handles: [story]\nlead: {agent: reader}\n",
        "",
        "origin: elsewhere\ntitle: x\nhandles: [a]\nlead: {agent: reader}\n",
    ] {
        declare(&f, "child", yaml);
        let entry = entry(ORG, "child", &f.root, &agents);
        assert!(!entry.valid, "{yaml:?}");
        assert!(
            entry
                .reason
                .as_deref()
                .unwrap()
                .starts_with("team.yaml can't be read"),
            "{yaml:?}: {:?}",
            entry.reason
        );
        assert_eq!(entry.declaration, None);
        assert_eq!(entry.title, "child");
    }
}

#[test]
fn a_team_error_names_the_field_path() {
    let reason = |yaml: &str| parse(yaml).unwrap_err();
    assert!(
        reason("title: x\nhandles: [a]\nlead: 7\n")
            .starts_with("team.yaml can't be read at `lead`: invalid type: integer `7`, expected "),
        "{}",
        reason("title: x\nhandles: [a]\nlead: 7\n")
    );
    // Through a struct that keeps unknown keys, the path goes on to the nested field.
    assert!(
        reason("title: x\nhandles: [a]\nlead:\n  agent: [reader]\n")
            .starts_with("team.yaml can't be read at `lead.agent`: invalid type: sequence"),
        "{}",
        reason("title: x\nhandles: [a]\nlead:\n  agent: [reader]\n")
    );
    assert!(
        reason("title: x\nhandles: [a, 3]\nlead: {agent: reader}\n")
            .starts_with("team.yaml can't be read at `handles[1]`: invalid type: integer `3`"),
        "{}",
        reason("title: x\nhandles: [a, 3]\nlead: {agent: reader}\n")
    );
    // A missing field has no field to name below the root.
    assert_eq!(
        reason("handles: [a]\nlead: {agent: reader}\n"),
        "team.yaml can't be read: missing field `title`"
    );
}

/// A team.yaml that is a link is read only where it stays inside the team folder.
#[cfg(unix)]
#[test]
fn a_linked_declaration_is_read_only_inside_the_team_folder() {
    let f = Fixture::new();
    f.agent("child", "reader");
    let agents = agents(&f);
    let link = f.path("child", "config/team.yaml");
    std::fs::create_dir_all(f.path("child", "config")).unwrap();
    let inside = f.write("child", "content/team-source.yaml", VALID);
    let elsewhere = f.write("parent", "config/team.yaml", VALID);
    for (target, reason) in [
        (inside, None),
        (
            elsewhere,
            Some("team.yaml leads out of the team folder".to_string()),
        ),
        (
            f.path("child", "content/nowhere.yaml"),
            Some("team.yaml is a broken link".to_string()),
        ),
    ] {
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let entry = entry(ORG, "child", &f.root, &agents);
        assert!(entry.declared, "{}", target.display());
        assert_eq!(entry.reason, reason, "{}", target.display());
        assert_eq!(entry.declaration.is_some(), reason.is_none());
    }
}

#[test]
fn unknown_keys_are_kept_through_a_read() {
    let declaration = parse(&format!("{VALID}colour: teal\nlead_notes: {{a: 1}}\n")).unwrap();
    assert_eq!(declaration.extra["colour"], "teal");
    let nested = parse(
        "title: x\nhandles: [a]\nlead:\n  agent: reader\n  queue: story-lead\nviews:\n  starters: [first]\n",
    )
    .unwrap();
    assert_eq!(nested.lead.extra["queue"], "story-lead");
    assert_eq!(nested.views.extra["starters"], json!(["first"]));
    let wire = serde_json::to_value(&declaration).unwrap();
    assert_eq!(wire["colour"], "teal");
    assert_eq!(wire["lead_notes"], json!({"a": 1}));
    let again: TeamDeclaration = serde_json::from_value(wire).unwrap();
    assert_eq!(again, declaration);
}

#[test]
fn a_team_with_only_its_teams_yml_row_is_derived_and_marked() {
    let f = Fixture::new();
    f.agent("sibling", "helper");
    std::fs::write(
        f.root.join("teams.yml"),
        "teams:\n  - name: child\n    parent_team: parent\n  - name: parent\n    parent_team: grand\n  - name: grand\n  - name: sibling\n    parent_team: grand\n    landing_page: README.md\n    story_page: pages/story.html\n    agent_page: ../escape.html\n    source_repos:\n      - owner: codesensehq\n        repo: docs\n",
    )
    .unwrap();
    let entries = read_all(&f);
    let sibling = team(&entries, "sibling");
    assert!(!sibling.declared);
    assert!(sibling.valid);
    assert_eq!(sibling.reason, None);
    assert_eq!(sibling.declaration, None);
    assert_eq!(sibling.title, "sibling");
    assert_eq!(sibling.source_repos, vec!["codesensehq/docs".to_string()]);
    assert_eq!(
        sibling.mark.as_deref(),
        Some("No team file yet; gets work for codesensehq/docs")
    );
    assert_eq!(sibling.members, vec!["helper".to_string()]);
    assert_eq!(sibling.lead_agent, None);
    assert_eq!(sibling.parent.as_deref(), Some("grand"));
    // Its teams.yml pages are its views, relative to its content folder; one that would
    // leave it is left out, as the org's read leaves it out.
    assert_eq!(sibling.views_base, ViewsBase::ContentRoot);
    assert_eq!(
        sibling.views,
        TeamViews {
            landing_page: Some("README.md".into()),
            story_page: Some("pages/story.html".into()),
            ..TeamViews::default()
        }
    );
    assert_eq!(
        team(&entries, "grand").mark.as_deref(),
        Some("No team file yet")
    );
    let wire = serde_json::to_value(sibling).unwrap();
    assert_eq!(wire["sourceRepos"], json!(["codesensehq/docs"]));
    assert_eq!(wire["parentTeam"], "grand");
    assert!(wire.get("declaration").is_none());
    // Every synced team is listed once, with or without a file.
    let mut names: Vec<_> = entries.iter().map(|e| e.team.as_str()).collect();
    names.sort();
    assert_eq!(names, ["child", "grand", "parent", "sibling"]);
}

/// The rows come from the org load's tolerant parse of `teams.yml`, so an org that doesn't
/// load as a whole (no `people.yml`, a parent that names no team) keeps them. Built through
/// `entry()`: the read lists no team of an org that doesn't load, since none syncs.
#[test]
fn an_org_without_people_yml_keeps_its_team_rows() {
    let f = Fixture::new();
    f.agent("child", "reader");
    let agents = agents(&f);
    declare(&f, "child", VALID);
    std::fs::remove_file(f.root.join("people.yml")).unwrap();
    std::fs::write(
        f.root.join("teams.yml"),
        "teams:\n  - name: child\n    parent_team: parent\n    source_repos:\n      - owner: acme\n        repo: app\n  - name: parent\n    parent_team: nowhere\n  - name: grand\n  - name: sibling\n    parent_team: grand\n    landing_page: README.md\n    source_repos:\n      - owner: codesensehq\n        repo: docs\n",
    )
    .unwrap();
    assert!(crate::domain::load_org("acme/ctx", &f.root, None)
        .org
        .is_none());
    let read = |name: &str| entry(ORG, name, &f.root, &agents);
    let sibling = read("sibling");
    assert_eq!(sibling.source_repos, vec!["codesensehq/docs".to_string()]);
    assert_eq!(sibling.parent.as_deref(), Some("grand"));
    assert_eq!(
        sibling.mark.as_deref(),
        Some("No team file yet; gets work for codesensehq/docs")
    );
    assert_eq!(sibling.views_base, ViewsBase::ContentRoot);
    assert_eq!(sibling.views.landing_page.as_deref(), Some("README.md"));
    let parent = read("parent");
    assert_eq!(parent.parent.as_deref(), Some("nowhere"));
    assert_eq!(parent.mark.as_deref(), Some("No team file yet"));
    // A declared team keeps its teams.yml fields beside its declaration.
    let child = read("child");
    assert!(child.declared);
    assert_eq!(child.source_repos, vec!["acme/app".to_string()]);
    assert_eq!(child.parent.as_deref(), Some("parent"));
    assert_eq!(child.mark, None);
}

#[test]
fn the_read_ignores_the_tiles_flag_and_writes_nothing() {
    let f = Fixture::new();
    f.agent("child", "reader");
    declare(&f, "child", VALID);
    // Every file under the home folder, the org's checkout and the app state among them.
    let tree = || {
        let mut files: Vec<(PathBuf, Vec<u8>)> = walkdir::WalkDir::new(&f.home)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| walkdir::DirEntry::file_type(e).is_file())
            .map(|e| {
                let bytes = std::fs::read(walkdir::DirEntry::path(&e)).unwrap_or_default();
                (walkdir::DirEntry::into_path(e), bytes)
            })
            .collect();
        files.sort();
        files
    };
    let replies = |entries: &[TeamEntry]| {
        let params = AgentTeamGetParams {
            org: ORG.into(),
            team: "child".into(),
        };
        let sessions = Ok(sample_sessions());
        (
            list_reply(entries, &sessions),
            get_reply(entries, &params, &sessions),
        )
    };
    crate::flags::tests::local_tiles(&f.home, false);
    let before = tree();
    let off = read_all(&f);
    let off_replies = replies(&off);
    assert_eq!(tree(), before, "a read with tiles off writes no file");
    crate::flags::tests::local_tiles(&f.home, true);
    let before = tree();
    let on = read_all(&f);
    assert_eq!(off, on);
    assert_eq!(replies(&on), off_replies);
    assert_eq!(off_replies.1["data"]["team"], "child");
    assert_eq!(tree(), before, "a read with tiles on writes no file");
}

#[test]
fn get_equals_the_list_row_for_every_fixture_team() {
    let f = Fixture::new();
    f.agent("child", "reader");
    f.agent("sibling", "helper");
    declare(&f, "child", VALID);
    declare(
        &f,
        "parent",
        "title: Parent\nhandles: [story]\nlead: {agent: rt-lead}\n",
    );
    std::fs::write(
        f.root.join("teams.yml"),
        "teams:\n  - name: child\n    parent_team: parent\n  - name: parent\n    parent_team: grand\n  - name: grand\n  - name: sibling\n    parent_team: grand\n    landing_page: README.md\n    source_repos:\n      - owner: codesensehq\n        repo: docs\n",
    )
    .unwrap();
    let all = read_all(&f);
    assert_eq!(all.len(), 4);
    let sessions = Ok(sample_sessions());
    let list = list_reply(&all, &sessions);
    for (entry, row) in all.iter().zip(list["data"]["teams"].as_array().unwrap()) {
        let one = read_one(&f.home, &me(), &CallerScope::default(), ORG, &entry.team)
            .unwrap()
            .unwrap_or_else(|| panic!("{} is read on its own", entry.team));
        assert_eq!(&one, entry);
        let params = AgentTeamGetParams {
            org: ORG.into(),
            team: entry.team.clone(),
        };
        let mut got = get_reply(&[one], &params, &sessions)["data"].clone();
        let got = got.as_object_mut().unwrap();
        for key in ["views", "viewsBase", "starters"] {
            got.remove(key);
        }
        assert_eq!(&Value::Object(got.clone()), row, "{}", entry.team);
    }
    // A team that isn't synced here, another org's and the scratch space read as none.
    for (org, name) in [
        (ORG, "nowhere"),
        ("acme/other", "child"),
        (ORG, crate::context_repo::scratch_space::SCRATCH_TEAM),
    ] {
        let none = read_one(&f.home, &me(), &CallerScope::default(), org, name).unwrap();
        assert_eq!(none, None, "{org}/{name}");
    }
}

/// The fixture's agents as the launch registry and session list would hand them over:
/// each runs its team's agent by key, and its launcher is a handle.
pub(crate) fn sample_sessions() -> Vec<LiveSession> {
    let day: Value = serde_json::from_str(SAMPLE_DAY).unwrap();
    let text = |v: &Value| v.as_str().map(str::to_string);
    day["agents"]
        .as_array()
        .unwrap()
        .iter()
        .map(|a| LiveSession {
            handle: text(&a["handle"]).unwrap(),
            session: text(&a["session"]),
            agent: a["agent"].as_str().map(|id| {
                lead_key(
                    a["org"].as_str().unwrap(),
                    a["team"].as_str().unwrap_or("_none"),
                    id,
                )
            }),
            org: text(&a["org"]),
            team: text(&a["team"]),
            work_item: text(&a["workItem"]),
            launched_by: text(&a["launchedBy"]),
            state: match a["state"].as_str().unwrap() {
                "ended" => SessionState::Exited,
                "idle" => SessionState::Idle,
                _ => SessionState::Running,
            },
            crashed: false,
        })
        .collect()
}

#[test]
fn running_leads_are_found_by_their_work_item_on_the_1402_fixture() {
    let day: Value = serde_json::from_str(SAMPLE_DAY).unwrap();
    let sessions = sample_sessions();
    // Each work item's lead, as the fixture names it, is its team's running lead.
    for item in day["workItems"].as_array().unwrap() {
        let Some(team) = item["team"].as_str() else {
            continue;
        };
        let lead = lead_key("acme", team, item["leadAgent"].as_str().unwrap());
        let leads = running_leads("acme", team, &lead, &sessions);
        assert_eq!(
            leads
                .iter()
                .map(|l| (l.session.as_deref().unwrap(), l.work_item.as_str()))
                .collect::<Vec<_>>(),
            [(
                item["leadSession"].as_str().unwrap(),
                item["id"].as_str().unwrap()
            )],
            "{team}"
        );
    }
    let delivery = running_leads("acme", "delivery", "acme/delivery/sprint-lead", &sessions);
    assert_eq!(
        serde_json::to_value(&delivery).unwrap(),
        json!([{"handle": "sprint-3", "session": "tab-sprint-lead", "workItem": "wi_00000000000000a1", "state": "running"}])
    );
    // The sprint lead launched the story leads into its work item, so it leads that item
    // and they lead nothing, whatever agent each runs.
    assert!(running_leads("acme", "delivery", "acme/delivery/story-lead", &sessions).is_empty());
    // A lead whose sessions all ended, and one that never ran, have none.
    assert!(running_leads("acme", "delivery", "acme/delivery/analyst", &sessions).is_empty());
    assert!(running_leads("acme", "delivery", "acme/delivery/rt-lead", &sessions).is_empty());
    // The same agent in another team is not this team's lead.
    assert!(running_leads("acme", "steward", "acme/delivery/sprint-lead", &sessions).is_empty());
    // A session with no work item leads nothing, whatever it runs.
    let mut bare = sessions.clone();
    for s in &mut bare {
        s.work_item = None;
    }
    assert!(running_leads("acme", "delivery", "acme/delivery/sprint-lead", &bare).is_empty());
}

/// The 14:02 fixture's sessions with `handle`'s changed by `change`.
fn with_session(handle: &str, change: impl Fn(&mut LiveSession)) -> Vec<LiveSession> {
    let mut sessions = sample_sessions();
    let session = Iterator::find(&mut sessions.iter_mut(), |s| s.handle == handle).unwrap();
    change(session);
    sessions
}

#[test]
fn a_lead_that_ended_or_crashed_is_not_running() {
    let lead = "acme/delivery/sprint-lead";
    assert_eq!(
        running_leads("acme", "delivery", lead, &sample_sessions()).len(),
        1
    );
    // The same session, differing only in its state.
    let exited = with_session("sprint-3", |s| s.state = SessionState::Exited);
    assert!(running_leads("acme", "delivery", lead, &exited).is_empty());
    let crashed = with_session("sprint-3", |s| s.crashed = true);
    assert!(running_leads("acme", "delivery", lead, &crashed).is_empty());
    // A machine that isn't connected may still run it.
    for state in [
        SessionState::Offline,
        SessionState::Unknown,
        SessionState::NeedsYou,
    ] {
        let away = with_session("sprint-3", |s| s.state = state);
        let leads = running_leads("acme", "delivery", lead, &away);
        assert_eq!(
            leads
                .iter()
                .map(|l| (&l.handle[..], l.state))
                .collect::<Vec<_>>(),
            [("sprint-3", state)]
        );
    }
}

#[test]
fn a_lead_the_foreman_or_a_predecessor_launched_is_running() {
    let session = |handle: &str, agent: &str, team: &str, work_item: &str, by: &str| LiveSession {
        handle: handle.into(),
        session: Some(format!("tab-{handle}")),
        agent: Some(format!("acme/{team}/{agent}")),
        org: Some("acme".into()),
        team: Some(team.into()),
        work_item: Some(work_item.into()),
        launched_by: Some(by.into()),
        state: SessionState::Running,
        crashed: false,
    };
    let mut sessions = sample_sessions();
    // The Foreman launches a research lead, which mints its own work item.
    sessions.push(session(
        "research-1",
        "research-lead",
        "research",
        "wi_00000000000000f6",
        "foreman",
    ));
    // A lead the Foreman launched before its launches minted kept the Foreman's work item
    // (a restore keeps it): while the Foreman runs it leads nothing, until it is relaunched.
    sessions.push(session(
        "ops-1",
        "ops-lead",
        "ops",
        "wi_00000000000000d4",
        "foreman",
    ));
    // A release lead ended and launched its successor in the same work item.
    let mut ended = session(
        "release-1",
        "release-lead",
        "release",
        "wi_00000000000000e5",
        "foreman",
    );
    ended.state = SessionState::Exited;
    sessions.push(ended);
    sessions.push(session(
        "release-2",
        "release-lead",
        "release",
        "wi_00000000000000e5",
        "tab-release-1",
    ));
    // The live sprint lead launches a seat of its own agent and a dev seat: neither leads.
    sessions.push(session(
        "sprint-3-seat",
        "sprint-lead",
        "delivery",
        "wi_00000000000000a1",
        "sprint-3",
    ));
    sessions.push(session(
        "dev-3",
        "dev",
        "delivery",
        "wi_00000000000000a1",
        "tab-sprint-lead",
    ));
    let handles = |sessions: &[LiveSession], team: &str, lead: &str| {
        running_leads("acme", team, &format!("acme/{team}/{lead}"), sessions)
            .into_iter()
            .map(|l| l.handle)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        handles(&sessions, "research", "research-lead"),
        ["research-1"]
    );
    assert!(handles(&sessions, "ops", "ops-lead").is_empty());
    let mut foreman_ended = sessions.clone();
    for s in &mut foreman_ended {
        if s.handle == "foreman" {
            s.state = SessionState::Exited;
        }
    }
    assert_eq!(handles(&foreman_ended, "ops", "ops-lead"), ["ops-1"]);
    assert_eq!(handles(&sessions, "release", "release-lead"), ["release-2"]);
    assert_eq!(handles(&sessions, "delivery", "sprint-lead"), ["sprint-3"]);
    // Once the sprint lead crashes, its seat leads the work item.
    for s in &mut sessions {
        if s.handle == "sprint-3" {
            s.crashed = true;
        }
    }
    assert_eq!(
        handles(&sessions, "delivery", "sprint-lead"),
        ["sprint-3-seat"]
    );
}

#[test]
fn a_launcher_matches_by_its_tab_session_id_and_only_in_the_same_work_item() {
    let lead = "acme/delivery/sprint-lead";
    let seat = |work_item: &str, by: &str| LiveSession {
        handle: "sprint-3-seat".into(),
        session: Some("tab-sprint-3-seat".into()),
        agent: Some(lead.into()),
        org: Some("acme".into()),
        team: Some("delivery".into()),
        work_item: Some(work_item.into()),
        launched_by: Some(by.into()),
        state: SessionState::Running,
        crashed: false,
    };
    let handles = |extra: LiveSession| {
        let mut sessions = sample_sessions();
        sessions.push(extra);
        running_leads("acme", "delivery", lead, &sessions)
            .into_iter()
            .map(|l| l.handle)
            .collect::<Vec<_>>()
    };
    // Launched by the running sprint lead's tab session id, not its handle, in its work
    // item: the seat leads nothing.
    assert_eq!(
        handles(seat("wi_00000000000000a1", "tab-sprint-lead")),
        ["sprint-3"]
    );
    // A launcher id that names no running session doesn't hold the seat back.
    assert_eq!(
        handles(seat("wi_00000000000000a1", "tab-gone")),
        ["sprint-3", "sprint-3-seat"]
    );
    // The same launcher, by handle or session id, in another work item: the seat leads its
    // own item.
    for by in ["sprint-3", "tab-sprint-lead"] {
        assert_eq!(
            handles(seat("wi_00000000000000a9", by)),
            ["sprint-3", "sprint-3-seat"],
            "{by}"
        );
    }
}

#[test]
fn the_exported_schema_names_every_declaration_field() {
    let schema = serde_json::to_value(rmcp::schemars::schema_for!(TeamDeclaration)).unwrap();
    let properties = schema["properties"].as_object().unwrap();
    for field in [
        "version", "title", "does", "handles", "lead", "runs", "handoff", "views", "origin",
        "revision", "members",
    ] {
        assert!(properties.contains_key(field), "{field}");
    }
    let mut required: Vec<_> = schema["required"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    required.sort_unstable();
    assert_eq!(required, ["lead", "title"]);
}
