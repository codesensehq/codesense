// SPDX-License-Identifier: MIT
// The registry read: the validation table, derived entries, the tiles-off read, and running
// leads on the shared 14:02 fixture.

use super::*;
use crate::context_repo::caller_scope::tests::Fixture;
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
            with("reader", "views:\n  landing_page: content/../content/shared.md\n  story_page: panes/child.html\n  agent_page: not-there-yet\n"),
            None,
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
        let entry = entry(ORG, "child", &f.root, None, &agents);
        assert_eq!(entry.reason, reason, "{yaml}");
        assert_eq!(entry.valid, reason.is_none(), "{yaml}");
        assert!(entry.declared);
        // A newer schema is refused before its shape is read.
        let refused = yaml.starts_with("version: 2");
        assert_eq!(entry.declaration.is_none(), refused, "{yaml}");
    }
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
        let entry = entry(ORG, "child", &f.root, None, &agents);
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
        "teams:\n  - name: child\n    parent_team: parent\n  - name: parent\n    parent_team: grand\n  - name: grand\n  - name: sibling\n    source_repos:\n      - owner: codesensehq\n        repo: docs\n",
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
    assert_eq!(
        team(&entries, "grand").mark.as_deref(),
        Some("No team file yet")
    );
    let wire = serde_json::to_value(sibling).unwrap();
    assert_eq!(wire["sourceRepos"], json!(["codesensehq/docs"]));
    assert!(wire.get("declaration").is_none());
    // Every synced team is listed once, with or without a file.
    let mut names: Vec<_> = entries.iter().map(|e| e.team.as_str()).collect();
    names.sort();
    assert_eq!(names, ["child", "grand", "parent", "sibling"]);
}

#[test]
fn the_read_ignores_the_tiles_flag_and_writes_nothing() {
    let f = Fixture::new();
    f.agent("child", "reader");
    declare(&f, "child", VALID);
    let tree = || {
        let mut files: Vec<(PathBuf, Vec<u8>)> = walk(&f.root)
            .into_iter()
            .map(|p| {
                let bytes = std::fs::read(&p).unwrap_or_default();
                (p, bytes)
            })
            .collect();
        files.sort();
        files
    };
    crate::flags::tests::local_tiles(&f.home, false);
    let before = tree();
    let off = read_all(&f);
    assert_eq!(tree(), before, "a read with tiles off writes no file");
    crate::flags::tests::local_tiles(&f.home, true);
    let on = read_all(&f);
    assert_eq!(off, on);
    assert_eq!(tree(), before);
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if entry.file_type().unwrap().is_dir() {
            out.extend(walk(&path));
        } else {
            out.push(path);
        }
    }
    out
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
            state: if a["state"] == "ended" {
                "exited".into()
            } else {
                text(&a["state"]).unwrap()
            },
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
        json!([{"handle": "sprint-3", "session": "tab-sprint-lead", "workItem": "wi_00000000000000a1", "state": "busy"}])
    );
    // A story lead runs inside the sprint's work item: it leads none of its own.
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
