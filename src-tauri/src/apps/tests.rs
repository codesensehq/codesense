// SPDX-License-Identifier: MIT
use super::*;
use crate::records::binding::{execute, Binding};
use crate::records::{Actor, Mode};
use serde_json::{json, Value};
use tempfile::{tempdir, TempDir};

/// A two-collection app: a cached copy and the notes people and agents add on top.
const FIXTURE: &str = "\
app: fixture
version: 1
title: Fixture
scope: private
server: fixture-server
read_tools: [list_items, get_items]
how_to: Lists fixture items; open one to read it.
interval: 5m
connector: connector.yaml
collections:
  fixture-items:
    mode: cached
    id: slug
    title: subject
    order: [at desc]
    body: text
    fields: { subject: text, at: text, unread: boolean, labels: list, gone: boolean }
  fixture-notes:
    mode: owned
    fields:
      tags: list
      decision: { type: choice, allowedValues: [keep, drop] }
";

fn binding(tmp: &TempDir) -> Binding {
    let private = tmp.path().join("scratch/orgs/acme/ctx");
    let team = tmp.path().join("team");
    std::fs::create_dir_all(private.join("content")).unwrap();
    std::fs::create_dir_all(team.join("content")).unwrap();
    Binding {
        caller: Default::default(),
        profile: "42".into(),
        org: "acme/ctx".into(),
        team: Some("family".into()),
        private_root: private,
        scratch_repo: tmp.path().join("scratch"),
        team_root: Some(team),
    }
}

fn install(root: &Path, folder: &str, manifest: &str) {
    let dir = root.join(APPS_DIR).join(folder);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("app.yaml"), manifest).unwrap();
}

fn agent() -> Actor {
    Actor::agent("Helper", Some("tab-1".into()), None)
}

fn collections(binding: &Binding) -> Value {
    execute(binding, "collections", &json!({}), &agent(), None, None).unwrap()
}

fn names(binding: &Binding) -> Vec<String> {
    binding
        .collections()
        .unwrap()
        .into_iter()
        .map(|(_, c)| c.name)
        .collect()
}

#[test]
fn a_valid_app_declares_its_collections_with_mode_and_its_sync_collection() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b.private_root, "fixture", FIXTURE);
    let listed = collections(&b);
    let by_name = |name: &str| {
        listed
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == name)
            .cloned()
            .unwrap_or_else(|| panic!("{name} missing from {listed}"))
    };
    let items = by_name("fixture-items");
    assert_eq!(items["mode"], "cached");
    assert_eq!(items["scope"], "private");
    assert_eq!(items["order"], json!(["at desc"]));
    assert_eq!(items["title"], "subject");
    assert_eq!(items["fields"]["labels"]["type"], "list");
    assert_eq!(items["fields"]["unread"]["type"], "boolean");
    let notes = by_name("fixture-notes");
    assert_eq!(notes["mode"], "owned");
    assert_eq!(
        notes["fields"]["decision"]["allowedValues"],
        json!(["keep", "drop"])
    );
    let sync = by_name("fixture-sync");
    assert_eq!(sync["mode"], "owned");
    assert_eq!(sync["fields"]["enabled"]["type"], "boolean");
    // Existing collections are owned.
    assert_eq!(by_name("notes")["mode"], "owned");
}

#[test]
fn an_app_and_a_schema_file_with_one_name_are_both_left_out_and_named() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b.private_root, "fixture", FIXTURE);
    std::fs::create_dir_all(b.private_root.join("content/schema")).unwrap();
    std::fs::write(
        b.private_root.join("content/schema/fixture-items.yaml"),
        "collection: fixture-items\nfolder: elsewhere\nid: slug\n",
    )
    .unwrap();
    let names = names(&b);
    assert!(!names.contains(&"fixture-items".to_string()), "{names:?}");
    assert!(names.contains(&"fixture-notes".to_string()));
    let error = b.resolve("fixture-items").err().unwrap();
    assert!(
        error.contains("content/schema/fixture-items.yaml"),
        "{error}"
    );
    assert!(error.contains("apps/fixture/app.yaml"), "{error}");
}

#[test]
fn two_apps_declaring_one_name_are_both_left_out_and_named() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(
        &b.private_root,
        "fixture",
        &FIXTURE.replace("fixture-notes:", "fixture-x-items:"),
    );
    install(
        &b.private_root,
        "fixture-x",
        "app: fixture-x\nserver: s\nread_tools: [t]\nhow_to: x\ncollections:\n  fixture-x-items:\n    mode: owned\n",
    );
    assert!(!names(&b).contains(&"fixture-x-items".to_string()));
    let error = b.resolve("fixture-x-items").err().unwrap();
    assert!(error.contains("apps/fixture/app.yaml"), "{error}");
    assert!(error.contains("apps/fixture-x/app.yaml"), "{error}");
    // The rest of each app is still served.
    assert!(b.resolve("fixture-items").is_ok());
}

#[test]
fn a_cached_collection_refuses_writes_and_an_owned_one_takes_them() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b.private_root, "fixture", FIXTURE);
    for (operation, args) in [
        (
            "create",
            json!({"collection": "fixture-items", "id": "m1", "fields": {"subject": "Hi"}}),
        ),
        (
            "write",
            json!({"collection": "fixture-items", "id": "m1", "body": "x"}),
        ),
        (
            "setFields",
            json!({"collection": "fixture-items", "id": "m1", "fields": {"unread": false}}),
        ),
        ("delete", json!({"collection": "fixture-items", "id": "m1"})),
    ] {
        let error = execute(&b, operation, &args, &agent(), None, None)
            .err()
            .unwrap_or_else(|| panic!("{operation} was accepted"));
        assert!(error.contains("cached collection"), "{operation}: {error}");
    }
    assert!(!b.private_root.join("records/fixture-items").exists());
    let made = execute(
        &b,
        "create",
        &json!({"collection": "fixture-notes", "id": "m1", "fields": {"tags": ["a", "b"]}}),
        &agent(),
        None,
        None,
    )
    .unwrap();
    assert_eq!(made["fields"]["tags"], json!(["a", "b"]));
    // Reads of a cached collection still work.
    assert!(execute(
        &b,
        "list",
        &json!({"collection": "fixture-items"}),
        &agent(),
        None,
        None
    )
    .is_ok());
}

#[test]
fn a_list_field_takes_strings_and_nothing_else() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b.private_root, "fixture", FIXTURE);
    let create = |id: &str, tags: Value| {
        execute(
            &b,
            "create",
            &json!({"collection": "fixture-notes", "id": id, "fields": {"tags": tags}}),
            &agent(),
            None,
            None,
        )
    };
    assert!(create("a", json!(["x", "y"])).is_ok());
    assert!(create("b", json!([{"name": "f.pdf", "size": 3}])).is_err());
    assert!(create("c", json!([])).is_ok());
    assert!(create("d", json!("x")).is_err());
    assert!(create("e", json!(["x", 1])).is_err());
    assert!(create("f", json!(["x", {"a": 1}])).is_err());
}

#[test]
fn an_invalid_package_declares_nothing_and_says_why() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(
        &b.private_root,
        "fixture",
        &FIXTURE.replace("mode: cached", "mode: kept"),
    );
    assert!(!names(&b).iter().any(|n| n.starts_with("fixture-")));
    let package = discover(&b.private_root, Scope::Private, &Default::default())
        .unwrap()
        .remove(0);
    let findings = package.manifest.err().unwrap();
    assert_eq!(findings[0].path, "collections.fixture-items.mode");
}

fn findings(manifest: &str, folder: &str, scope: Scope) -> Vec<(String, String)> {
    match Manifest::parse(manifest) {
        Ok(m) => m
            .validate(folder, scope)
            .into_iter()
            .map(|f| (f.path, f.reason))
            .collect(),
        Err(f) => f.into_iter().map(|f| (f.path, f.reason)).collect(),
    }
}

#[test]
fn the_fixture_validates_and_each_rule_names_its_path() {
    assert_eq!(findings(FIXTURE, "fixture", Scope::Private), vec![]);
    let cases: &[(&str, &str, &str)] = &[
        ("fixture-items:", "items:", "collections.items"),
        (
            "mode: cached",
            "mode: kept",
            "collections.fixture-items.mode",
        ),
        (
            "mode: cached",
            "mode: cached\n    cache: files",
            "collections.fixture-items.cache",
        ),
        (
            "mode: cached",
            "mode: live\n    cache: disk",
            "collections.fixture-items.cache",
        ),
        (
            "labels: list",
            "labels: bag",
            "collections.fixture-items.fields.labels",
        ),
        (
            "read_tools: [list_items, get_items]",
            "read_tools: []",
            "read_tools",
        ),
        ("server: fixture-server\n", "", "server"),
        ("interval: 5m", "interval: 10s", "interval"),
        ("interval: 5m", "interval: soon", "interval"),
        (
            "connector: connector.yaml",
            "connector: ../x.yaml",
            "connector",
        ),
        ("scope: private", "scope: team", "scope"),
        (
            "title: subject\n",
            "title: nope\n",
            "collections.fixture-items.title",
        ),
        ("id: slug", "id: uuid", "collections.fixture-items.id"),
        (
            "fixture-notes:",
            "fixture-sync:",
            "collections.fixture-sync",
        ),
    ];
    for (from, to, path) in cases {
        let got = findings(&FIXTURE.replacen(from, to, 1), "fixture", Scope::Private);
        assert!(
            got.iter().any(|(p, _)| p == path),
            "{from} -> {to}: expected {path}, got {got:?}"
        );
    }
    let got = findings(FIXTURE, "other", Scope::Private);
    assert!(got.iter().any(|(p, _)| p == "app"), "{got:?}");
    let got = findings("app: [", "fixture", Scope::Private);
    assert_eq!(got[0].0, "app.yaml");
    let missing_mode = FIXTURE.replace("    mode: owned\n", "");
    let got = findings(&missing_mode, "fixture", Scope::Private);
    assert!(
        got.iter()
            .any(|(p, _)| p == "collections.fixture-notes.mode"),
        "{got:?}"
    );
}

#[test]
fn a_team_app_serves_its_collections_in_team_scope() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(
        b.team_root.as_ref().unwrap(),
        "fixture",
        &FIXTURE.replace("scope: private", "scope: team"),
    );
    let store = b.resolve("fixture-notes").unwrap();
    assert_eq!(store.collection.scope, Scope::Team);
    assert_eq!(store.collection.mode, Mode::Owned);
}

#[test]
fn intervals_read_as_a_number_and_a_unit() {
    use std::time::Duration;
    assert_eq!(
        manifest::parse_interval("5m"),
        Some(Duration::from_secs(300))
    );
    assert_eq!(
        manifest::parse_interval("90s"),
        Some(Duration::from_secs(90))
    );
    assert_eq!(
        manifest::parse_interval("1h"),
        Some(Duration::from_secs(3600))
    );
    assert_eq!(manifest::parse_interval("m"), None);
    assert_eq!(manifest::parse_interval("5"), None);
    assert_eq!(manifest::parse_interval("5d"), None);
}

/// Every example app shipped in the docs passes the manifest rules, with no warning: an agent that
/// copies one (the starter template above all) starts from a package `app_validate` accepts.
#[test]
fn the_example_apps_in_the_docs_validate() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../codesense-docs/getting-started/content/examples/apps");
    let mut checked = vec![];
    for entry in std::fs::read_dir(&root).unwrap() {
        let dir = entry.unwrap().path();
        if !dir.join("app.yaml").is_file() {
            continue;
        }
        let package = read_package(&dir, Scope::Private);
        if let Err(findings) = &package.manifest {
            panic!("{}: {findings:?}", package.declarer());
        }
        assert_eq!(package.warnings, vec![], "{}", package.declarer());
        checked.push(package.folder);
    }
    checked.sort();
    for app in ["github-prs", "gmail", "starter"] {
        assert!(
            checked.iter().any(|c| c == app),
            "{app} not found in {checked:?}"
        );
    }
}

/// A package with two tiles (one titled, one not) and a third whose page is missing.
const TILED: &str = "\
app: notes-board
title: Board
server: fixture-server
read_tools: [list_items]
how_to: Lists fixture items on a board.
tiles:
  - file: tiles/main.html
    title: Main
    actions: {}
  - file: tiles/side.html
    actions: {}
  - file: tiles/missing.html
    actions: {}
";

fn install_tiles(root: &Path, folder: &str, manifest: &str, pages: &[&str]) -> PathBuf {
    install(root, folder, manifest);
    let dir = root.join(APPS_DIR).join(folder);
    std::fs::create_dir_all(dir.join("tiles")).unwrap();
    for page in pages {
        std::fs::write(dir.join("tiles").join(page), "<!doctype html>").unwrap();
    }
    dir
}

#[test]
fn installed_tiles_lists_each_app_tile_with_its_title_and_icon_private_first() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    let private = install_tiles(
        &b.private_root,
        "notes-board",
        TILED,
        &["main.html", "side.html"],
    );
    std::fs::write(private.join("icon.svg"), "<svg/>").unwrap();
    install_tiles(
        b.team_root.as_ref().unwrap(),
        "team-feed",
        &TILED
            .replace("app: notes-board", "app: team-feed")
            .replace("title: Board", "title: Feed"),
        &["main.html"],
    );
    // An invalid package (its folder does not match its app id) lists nothing.
    install_tiles(&b.private_root, "broken", TILED, &["main.html"]);

    let rows = tile_key::installed_tiles(&b, "acme/ctx", Some("family"));
    let listed: Vec<(&str, &str, bool)> = rows
        .iter()
        .map(|r| (r.key.as_str(), r.title.as_str(), r.icon.is_some()))
        .collect();
    assert_eq!(
        listed,
        vec![
            ("app:private:acme/ctx/notes-board/main", "Board Main", true),
            ("app:private:acme/ctx/notes-board/side", "Board", true),
            (
                "app:team:acme/ctx:family/team-feed/main",
                "Feed Main",
                false
            ),
        ]
    );
    assert!(rows[0]
        .icon
        .as_deref()
        .unwrap()
        .starts_with("data:image/svg+xml;base64,"));
}

#[test]
fn installed_tiles_follows_an_install_and_a_removal() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    assert!(tile_key::installed_tiles(&b, "acme/ctx", Some("family")).is_empty());
    let dir = install_tiles(&b.private_root, "notes-board", TILED, &["main.html"]);
    assert_eq!(
        tile_key::installed_tiles(&b, "acme/ctx", Some("family")).len(),
        1
    );
    std::fs::remove_dir_all(dir).unwrap();
    assert!(tile_key::installed_tiles(&b, "acme/ctx", Some("family")).is_empty());
}
