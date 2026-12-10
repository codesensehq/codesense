// SPDX-License-Identifier: MIT
//! `app_describe`, the view-action rules in `app_validate`, and the `tile_act` checks.
use serde_json::json;
use tempfile::tempdir;

use super::actions::check;
use super::describe::describe;
use super::manifest::Manifest;
use super::*;
use crate::records::schema::Scope;

/// A package with a live file-cached collection, a cached one, a tile with two view actions and
/// two anchor types, one data verb and a note for agents.
const APP: &str = r#"
app: fixture
server: fixture-server
read_tools: [list_threads]
how_to: "Read threads with tile_read; open one with fixture.open."
collections:
  fixture-threads:
    mode: live
    cache: files
    fields: { subject: text, unread: boolean }
  fixture-labels:
    mode: cached
    fields: { name: text }
tiles:
  - file: tiles/inbox.html
    actions:
      fixture.filter:
        description: Show only threads matching a query.
        args: { query: text, unread: boolean }
      fixture.open:
        description: Open one thread in the reading pane.
        args:
          threadId: text
          pane: { type: choice, allowedValues: [side, full] }
    anchors: [thread, message]
verbs:
  fixture.archive:
    description: Archive a thread.
    args: { threadId: text }
    confirm: never
"#;

fn manifest(text: &str) -> Manifest {
    Manifest::parse(text).unwrap()
}

fn findings(text: &str) -> Vec<(String, String, bool)> {
    manifest(text)
        .validate("fixture", Scope::Private)
        .into_iter()
        .map(|f| (f.path, f.reason, f.warning))
        .collect()
}

#[test]
fn app_describe_answers_everything_in_one_call() {
    let m = manifest(APP);
    assert_eq!(m.validate("fixture", Scope::Private), vec![]);
    let home = tempdir().unwrap();
    let package = Package {
        folder: "fixture".into(),
        dir: home.path().join("content/apps/fixture"),
        manifest: Ok(m.clone()),
        warnings: vec![],
    };
    let d = describe(&package, &m, "private", |collection| {
        super::file_cache::collection_dir(home.path(), 42, "fixture", collection)
    });
    assert_eq!(d["app"], "fixture");
    assert_eq!(d["scope"], "private");
    assert_eq!(d["path"], "apps/fixture/app.yaml");
    assert_eq!(
        d["howTo"],
        "Read threads with tile_read; open one with fixture.open."
    );
    assert_eq!(d["readTools"], json!(["list_threads"]));
    let collection = |name: &str| {
        d["collections"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == name)
            .unwrap()
            .clone()
    };
    let threads = collection("fixture-threads");
    assert_eq!(threads["mode"], "live");
    assert_eq!(threads["fields"]["unread"], "boolean");
    let path = threads["cachePath"].as_str().unwrap();
    assert!(std::path::Path::new(path).is_absolute(), "{path}");
    assert!(
        path.starts_with(&home.path().display().to_string()),
        "{path}"
    );
    assert!(path.ends_with("fixture-threads"), "{path}");
    assert_eq!(collection("fixture-labels")["cachePath"], json!(null));
    let tile = &d["tiles"][0];
    assert_eq!(tile["file"], "tiles/inbox.html");
    assert_eq!(tile["anchors"], json!(["thread", "message"]));
    let open = tile["actions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|a| a["name"] == "fixture.open")
        .unwrap();
    assert_eq!(open["description"], "Open one thread in the reading pane.");
    assert_eq!(open["args"]["threadId"], json!({"type": "text"}));
    assert_eq!(
        open["args"]["pane"],
        json!({"type": "choice", "allowedValues": ["side", "full"]})
    );
    assert_eq!(
        d["verbs"],
        json!([{"name": "fixture.archive", "description": "Archive a thread.",
                "args": {"threadId": {"type": "text"}}, "confirm": "never"}])
    );
    assert_eq!(d["builtinVerbs"], json!([]));
    assert_eq!(d["syncCollection"], "fixture-sync");
}

#[test]
fn app_validate_rejects_a_package_missing_any_part_of_its_self_description() {
    let cases: &[(&str, &str, &str)] = &[
        (
            "how_to: \"Read threads with tile_read; open one with fixture.open.\"\n",
            "",
            "how_to",
        ),
        (
            "how_to: \"Read threads with tile_read; open one with fixture.open.\"",
            "how_to: \"  \"",
            "how_to",
        ),
        (
            "    actions:\n      fixture.filter:\n        description: Show only threads matching a query.\n        args: { query: text, unread: boolean }\n      fixture.open:\n        description: Open one thread in the reading pane.\n        args:\n          threadId: text\n          pane: { type: choice, allowedValues: [side, full] }\n",
            "",
            "tiles.0.actions",
        ),
        (
            "        description: Show only threads matching a query.\n",
            "",
            "tiles.0.actions.fixture.filter.description",
        ),
        (
            "{ query: text, unread: boolean }",
            "{ query: text, unread: flag }",
            "tiles.0.actions.fixture.filter.args.unread",
        ),
        ("      fixture.filter:", "      other.filter:", "tiles.0.actions.other.filter"),
        ("  - file: tiles/inbox.html", "  - file: ../inbox.html", "tiles.0.file"),
    ];
    for (from, to, path) in cases {
        let text = APP.replacen(from, to, 1);
        assert_ne!(text, APP, "{from} not found");
        let got = findings(&text);
        assert!(
            got.iter().any(|(p, _, warning)| p == path && !warning),
            "{from} -> {to}: expected {path}, got {got:?}"
        );
    }
}

#[test]
fn anchors_are_optional_hints() {
    let text = APP.replacen("    anchors: [thread, message]\n", "", 1);
    assert_ne!(text, APP);
    assert_eq!(findings(&text), vec![]);
    let m = manifest(&text);
    let package = Package {
        folder: "fixture".into(),
        dir: std::path::PathBuf::from("/fixture"),
        manifest: Ok(m.clone()),
        warnings: vec![],
    };
    let d = describe(&package, &m, "private", |_| {
        std::path::PathBuf::from("/cache")
    });
    assert_eq!(d["tiles"][0]["anchors"], json!([]));
}

#[test]
fn a_bare_tile_file_still_loads_with_a_warning() {
    let text = APP.replacen(
        "  - file: tiles/inbox.html\n",
        "  - tiles/list.html\n  - file: tiles/inbox.html\n",
        1,
    );
    let got = findings(&text);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].0, "tiles.0");
    assert!(got[0].2, "a warning");
    let dir = tempdir().unwrap();
    let package_dir = dir.path().join("fixture");
    std::fs::create_dir_all(&package_dir).unwrap();
    std::fs::write(package_dir.join("app.yaml"), &text).unwrap();
    let package = read_package(&package_dir, Scope::Private);
    assert!(package.manifest.is_ok());
    assert_eq!(package.warnings.len(), 1);
}

#[test]
fn tile_act_accepts_only_a_declared_action_with_fitting_args() {
    let m = manifest(APP);
    let file = "tiles/inbox.html";
    assert_eq!(
        check(
            &m,
            file,
            "fixture.filter",
            &json!({"query": "unread", "unread": true})
        )
        .unwrap(),
        json!({"query": "unread", "unread": true})
            .as_object()
            .unwrap()
            .clone()
    );
    assert!(check(&m, file, "fixture.open", &json!(null))
        .unwrap()
        .is_empty());
    assert!(check(&m, file, "fixture.open", &json!({"pane": "side"})).is_ok());
    for (action, args, reason) in [
        (
            "fixture.archive",
            json!({}),
            "declares no action fixture.archive",
        ),
        (
            "fixture.filter",
            json!({"unread": "yes"}),
            "unread must be boolean",
        ),
        (
            "fixture.filter",
            json!({"limit": 3}),
            "takes no argument limit",
        ),
        (
            "fixture.open",
            json!({"pane": "wide"}),
            "pane must be choice",
        ),
        ("fixture.filter", json!(["x"]), "args must be an object"),
    ] {
        let error = check(&m, file, action, &args).unwrap_err();
        assert!(error.contains(reason), "{action} {args}: {error}");
    }
    let error = check(&m, "tiles/other.html", "fixture.filter", &json!({})).unwrap_err();
    assert!(
        error.contains("declares no tile tiles/other.html"),
        "{error}"
    );
}

#[test]
fn only_the_same_person_whose_scope_admits_the_page_may_drive_a_tile() {
    let page = std::path::Path::new("/tmp/content/apps/fixture/tiles/inbox.html");
    let human = crate::context_repo::caller_scope::CallerScope::Human;
    assert!(super::view::may_read(&human, "42")("42", page));
    assert!(!super::view::may_read(&human, "42")("43", page));
    // A tile the person opened: mint_frame grants it the principal `human`, never their id.
    assert!(super::view::may_read(&human, "42")("human", page));
    // A message frame carries its sender: an agent's page is not the person's.
    assert!(!super::view::may_read(&human, "42")("sv-coordinator", page));
}

#[test]
fn a_tile_tab_reads_the_app_title_then_the_tile_title_never_the_file() {
    let titled = APP
        .replacen("app: fixture\n", "app: fixture\ntitle: Fixture Mail\n", 1)
        .replacen(
            "  - file: tiles/inbox.html\n",
            "  - file: tiles/inbox.html\n    title: Inbox\n",
            1,
        );
    assert_eq!(findings(&titled), vec![]);
    let m = manifest(&titled);
    assert_eq!(m.display_title(), "Fixture Mail");
    assert_eq!(m.tile_title(&m.tiles[0].decl()), "Fixture Mail Inbox");
    let package = Package {
        folder: "fixture".into(),
        dir: std::path::PathBuf::from("/fixture"),
        manifest: Ok(m.clone()),
        warnings: vec![],
    };
    let d = describe(&package, &m, "private", |_| {
        std::path::PathBuf::from("/cache")
    });
    assert_eq!(d["title"], "Fixture Mail");
    assert_eq!(d["tiles"][0]["title"], "Fixture Mail Inbox");

    // No titles: the app's id in title case, for the app and each tile alike.
    let m = manifest(&APP.replacen("app: fixture\n", "app: fixture-mail\n", 1));
    assert_eq!(m.display_title(), "Fixture Mail");
    assert_eq!(m.tile_title(&m.tiles[0].decl()), "Fixture Mail");

    // A blank title is a finding; leaving it out is not.
    let blank = titled.replacen("    title: Inbox\n", "    title: \" \"\n", 1);
    let got = findings(&blank);
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0].0, "tiles.0.title");
    let blank = titled.replacen("title: Fixture Mail\n", "title: \"\"\n", 1);
    assert_eq!(findings(&blank)[0].0, "title");
}
