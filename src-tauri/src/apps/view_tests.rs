// SPDX-License-Identifier: MIT
//! Live app collections, app tiles, view snapshots and the file cache (SV-APPS-5).
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use tempfile::{tempdir, TempDir};

use super::file_cache;
use super::view::{app_tile, cache_rows, AppTile, ViewStore, MAX_ROWS};
use super::APPS_DIR;
use crate::dashboard_stream::frame::{
    FrameCallerKind, FrameGrant, FramePolicy, FrameRecord, FrameStore,
};
use crate::records::binding::{execute, Binding};
use crate::records::Actor;

/// A live app: an inbox list with a file cache, and a plain live collection without one.
const LIVE: &str = "\
app: inbox
version: 1
title: Inbox
scope: private
server: mail-server
read_tools: [search, get]
how_to: Search fixture threads and read one.
collections:
  inbox-threads:
    mode: live
    cache: files
    fields: { subject: text, from: text, unread: boolean, labels: list, body: text }
  inbox-glance:
    mode: live
    fields: { count: number }
";

fn binding(tmp: &TempDir) -> Binding {
    let private = tmp.path().join("scratch/orgs/acme/ctx");
    std::fs::create_dir_all(private.join("content")).unwrap();
    Binding {
        caller: Default::default(),
        profile: "42".into(),
        org: "acme/ctx".into(),
        team: None,
        private_root: private,
        scratch_repo: tmp.path().join("scratch"),
        team_root: None,
    }
}

/// Installs the package and its tile; returns the tile's path.
fn install(root: &Path, manifest: &str) -> PathBuf {
    let dir = root.join(APPS_DIR).join("inbox");
    std::fs::create_dir_all(dir.join("tiles")).unwrap();
    std::fs::write(dir.join("app.yaml"), manifest).unwrap();
    let tile = dir.join("tiles/inbox.html");
    std::fs::write(&tile, "<!doctype html><title>Inbox</title>").unwrap();
    tile
}

fn frame(store: &FrameStore, root: &Path, document: &Path) -> FrameRecord {
    store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "42".into(),
            dashboard: document.to_string_lossy().into(),
            slot: "centre".into(),
            team: None,
            scope: "open".into(),
        },
        root.to_string_lossy().into(),
        document.to_string_lossy().into(),
        document.parent().unwrap().to_string_lossy().into(),
        FramePolicy::default(),
        None,
    )
}

fn tile(tmp: &TempDir) -> (FrameRecord, AppTile) {
    let b = binding(tmp);
    let document = install(&b.private_root, LIVE);
    let record = frame(&FrameStore::default(), &b.private_root, &document);
    let found = app_tile(&record).unwrap();
    (record, found)
}

fn agent() -> Actor {
    Actor::agent("Helper", Some("tab-1".into()), None)
}

fn anyone(_: &str, _: &Path) -> bool {
    true
}

fn row(id: &str, subject: &str) -> Value {
    json!({"id": id, "subject": subject, "from": "ada@example.com", "unread": true,
           "labels": ["INBOX"], "body": format!("About {subject}.")})
}

#[test]
fn a_live_collection_validates_is_listed_and_refuses_records_reads_and_writes() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b.private_root, LIVE);
    let listed = execute(&b, "collections", &json!({}), &agent(), None, None).unwrap();
    let threads = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "inbox-threads")
        .unwrap()
        .clone();
    assert_eq!(threads["mode"], "live");
    assert_eq!(threads["fields"]["labels"]["type"], "list");
    for (operation, args) in [
        ("list", json!({"collection": "inbox-threads"})),
        (
            "create",
            json!({"collection": "inbox-threads", "fields": {"subject": "x"}}),
        ),
    ] {
        let error = execute(&b, operation, &args, &agent(), None, None).unwrap_err();
        assert!(error.contains("tile_read"), "{operation}: {error}");
    }
}

#[test]
fn only_a_page_in_a_valid_packages_tiles_folder_is_an_app_tile() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    let document = install(&b.private_root, LIVE);
    let store = FrameStore::default();
    let found = app_tile(&frame(&store, &b.private_root, &document)).unwrap();
    assert_eq!(found.app, "inbox");
    assert_eq!(found.tile, "tiles/inbox.html");

    let elsewhere = b.private_root.join("content/board.html");
    std::fs::write(&elsewhere, "<title>Board</title>").unwrap();
    assert!(app_tile(&frame(&store, &b.private_root, &elsewhere)).is_err());

    let mut message = frame(&store, &b.private_root, &document);
    message.kind = FrameCallerKind::Message;
    assert!(app_tile(&message).is_err());

    let outside = frame(&store, &tmp.path().join("other"), &document);
    assert!(app_tile(&outside).is_err());

    install(
        &b.private_root,
        &LIVE.replace("mode: live\n    cache", "mode: kept\n    cache"),
    );
    let error = app_tile(&frame(&store, &b.private_root, &document)).unwrap_err();
    assert!(error.contains("app_validate"), "{error}");
}

#[test]
fn a_published_view_and_the_reads_handed_over_are_what_tile_read_returns() {
    let tmp = tempdir().unwrap();
    let (frame, tile) = tile(&tmp);
    let store = ViewStore::default();
    store.record_read(
        &frame.frame_id,
        &tile,
        "42",
        "search",
        &json!({"q": "a"}),
        &json!({"n": 1}),
        1,
    );
    store.record_read(
        &frame.frame_id,
        &tile,
        "42",
        "get",
        &json!({"id": "t2"}),
        &json!({"n": 2}),
        2,
    );
    let view = json!({
        "collection": "inbox-threads",
        "rows": [row("t2", "Second"), row("t1", "First"), row("t3", "Third")],
        "query": {"q": "in:inbox"},
        "selected": "t1",
        "state": {"tab": "important"},
    });
    store
        .publish(&frame.frame_id, &tile, "42", &view, 3)
        .unwrap();
    let snapshot = store.read(&frame.frame_id, anyone).unwrap().unwrap();
    let shown = &snapshot["views"]["inbox-threads"];
    let ids: Vec<&str> = shown["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["t2", "t1", "t3"]);
    assert_eq!(shown["query"], json!({"q": "in:inbox"}));
    assert_eq!(shown["selected"], "t1");
    assert_eq!(shown["state"]["tab"], "important");
    assert_eq!(snapshot["publishedAt"], 3);
    assert_eq!(snapshot["file"], "tiles/inbox.html");
    let tools: Vec<&str> = snapshot["reads"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["tool"].as_str().unwrap())
        .collect();
    assert_eq!(tools, ["search", "get"]);
    assert_eq!(snapshot["reads"][1]["answer"], json!({"n": 2}));
    let listed = store.list(Some("inbox"), anyone);
    assert_eq!(listed[0]["tile"], frame.frame_id.as_str());
    assert!(store.list(Some("other"), anyone).is_empty());
}

#[test]
fn a_bad_publish_is_refused_and_the_previous_view_stays() {
    let tmp = tempdir().unwrap();
    let (frame, tile) = tile(&tmp);
    let store = ViewStore::default();
    let good = json!({"collection": "inbox-threads", "rows": [row("t1", "First")]});
    store
        .publish(&frame.frame_id, &tile, "42", &good, 1)
        .unwrap();
    let too_many: Vec<Value> = (0..=MAX_ROWS)
        .map(|i| json!({"id": format!("t{i}")}))
        .collect();
    for bad in [
        json!({"collection": "inbox-threads", "rows": [{"id": "t1", "nope": "x"}]}),
        json!({"collection": "inbox-threads", "rows": [{"id": "t1", "unread": "yes"}]}),
        json!({"collection": "inbox-threads", "rows": [{"id": "t1", "labels": ["a", 1]}]}),
        json!({"collection": "inbox-threads", "rows": [{"subject": "no id"}]}),
        json!({"collection": "inbox-threads", "rows": too_many}),
        json!({"collection": "inbox-sync", "rows": []}),
        json!({"collection": "other-things", "rows": []}),
    ] {
        assert!(
            store
                .publish(&frame.frame_id, &tile, "42", &bad, 2)
                .is_err(),
            "{bad}"
        );
    }
    let snapshot = store.read(&frame.frame_id, anyone).unwrap().unwrap();
    assert_eq!(snapshot["views"]["inbox-threads"]["rows"][0]["id"], "t1");
    assert_eq!(snapshot["publishedAt"], 1);
}

#[test]
fn a_closed_tile_has_no_snapshot_and_a_caller_without_scope_reads_nothing() {
    let tmp = tempdir().unwrap();
    let (frame, tile) = tile(&tmp);
    let store = ViewStore::default();
    let view = json!({"collection": "inbox-threads", "rows": [row("t1", "First")]});
    store
        .publish(&frame.frame_id, &tile, "42", &view, 1)
        .unwrap();
    let other_user = |principal: &str, _: &Path| principal == "7";
    assert!(store.read(&frame.frame_id, other_user).is_err());
    assert!(store.list(None, other_user).is_empty());
    let no_file = |_: &str, document: &Path| document != tile.document.as_path();
    assert!(store.read(&frame.frame_id, no_file).is_err());
    store.drop_frame(&frame.frame_id);
    assert_eq!(store.read(&frame.frame_id, anyone).unwrap(), None);
    store
        .publish(&frame.frame_id, &tile, "42", &view, 2)
        .unwrap();
    store.retain(|_| false);
    assert_eq!(store.read(&frame.frame_id, anyone).unwrap(), None);
}

#[test]
fn a_cached_live_collection_writes_one_markdown_file_per_row_only_when_it_changed() {
    let tmp = tempdir().unwrap();
    let (_, tile) = tile(&tmp);
    let home = tmp.path().join("home");
    let rows = [row("t1", "First"), row("t2", "Second")];
    assert_eq!(
        cache_rows(&tile, "inbox-threads", &rows, &home, 42).unwrap(),
        2
    );
    let dir = file_cache::collection_dir(&home, 42, "inbox", "inbox-threads");
    assert!(dir.ends_with("users/42/cache.noindex/inbox/inbox-threads"));
    let text = std::fs::read_to_string(dir.join("t1.md")).unwrap();
    assert!(text.starts_with("---\nid: t1\n"), "{text}");
    assert!(text.contains("subject: First"), "{text}");
    assert!(text.ends_with("---\n\nAbout First.\n"), "{text}");
    let again = [row("t1", "First"), row("t2", "Second, edited")];
    assert_eq!(
        cache_rows(&tile, "inbox-threads", &again, &home, 42).unwrap(),
        1
    );
    assert!(std::fs::read_to_string(dir.join("t2.md"))
        .unwrap()
        .contains("Second, edited"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir.join("t1.md")), 0o600);
        assert_eq!(mode(&dir), 0o700);
    }
    assert!(!dir.ancestors().any(|d| d.join(".git").exists()));
}

#[test]
fn a_collection_without_a_file_cache_writes_nothing() {
    let tmp = tempdir().unwrap();
    let (_, tile) = tile(&tmp);
    let home = tmp.path().join("home");
    let rows = [json!({"id": "g", "count": 3})];
    assert_eq!(
        cache_rows(&tile, "inbox-glance", &rows, &home, 42).unwrap(),
        0
    );
    assert!(!home.exists());
}

#[test]
fn every_row_id_maps_to_one_safe_file_inside_its_folder() {
    assert_eq!(file_cache::file_stem("18c2f0a9"), "18c2f0a9");
    let escape = file_cache::file_stem("../x");
    assert!(!escape.contains('/') && !escape.contains(".."), "{escape}");
    let upper = file_cache::file_stem("ABC");
    let lower = file_cache::file_stem("abc");
    assert_ne!(
        upper, lower,
        "case must not collide on a case-insensitive disk"
    );
    assert_ne!(file_cache::file_stem("a/b"), file_cache::file_stem("ab"));
    assert!(file_cache::file_stem(&"x".repeat(500)).len() < 100);
    let tmp = tempdir().unwrap();
    let dir = tmp.path().join("c");
    file_cache::write_row(&dir, "../x", &serde_json::Map::new(), None).unwrap();
    let names: Vec<_> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(names.len(), 1);
    assert!(!tmp.path().join("x.md").exists());
    let text = std::fs::read_to_string(dir.join(&names[0])).unwrap();
    assert!(text.contains("id: ../x"), "{text}");
}

/// The Gmail example installed in a Private org space at the host's layout
/// (`…/users/<id>/scratch/orgs/<org>/content/apps/gmail/`), opened by `file:`: the page resolves
/// to its one app tile, whose frame is rooted at the package's own content, so agents can drive
/// it. `app_list`'s `enabled` (the background sync) plays no part.
#[test]
fn a_private_app_page_opened_by_file_is_its_app_tile_and_agents_can_drive_it() {
    let tmp = tempdir().unwrap();
    let space = tmp.path().join("users/42/scratch/orgs/acme");
    let example = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../codesense-docs/getting-started/content/examples/apps/gmail");
    let package = space.join(APPS_DIR).join("gmail");
    std::fs::create_dir_all(package.join("tiles")).unwrap();
    std::fs::copy(example.join("app.yaml"), package.join("app.yaml")).unwrap();
    std::fs::copy(
        example.join("tiles/inbox.html"),
        package.join("tiles/inbox.html"),
    )
    .unwrap();
    let page = package.join("tiles/inbox.html");

    // `tile_open file:<page>`, from any team: the app's tile key, never a file's.
    let key = crate::apps::tile_key::canonical_key(&format!(
        "docpath:acme:docs/{}",
        page.to_string_lossy()
    ))
    .unwrap();
    assert_eq!(key, "app:private:acme/gmail/inbox");
    let b = Binding {
        private_root: space.clone(),
        ..binding(&tmp)
    };
    let resolved =
        crate::apps::tile_key::resolve(&b, &crate::apps::tile_key::parse(&key).unwrap()).unwrap();
    assert_eq!(resolved.title, "Gmail Inbox");

    // The window mints the frame at the resolved content root, whatever team it shows.
    let store = FrameStore::default();
    let record = frame(
        &store,
        Path::new(&resolved.content_root),
        Path::new(&resolved.path),
    );
    let found = app_tile(&record).unwrap();
    assert_eq!(
        (found.app.as_str(), found.tile.as_str()),
        ("gmail", "tiles/inbox.html")
    );
    // A frame minted at a team's content root is re-rooted by `mint_frame` to this one.
    assert_eq!(
        crate::apps::tile_key::content_root_of(Path::new(&resolved.path)),
        Some(PathBuf::from(&resolved.content_root))
    );

    // Its view publishes, `tile_read {app}` lists it, and `tile_act gmail.filter` is admitted.
    let views = ViewStore::default();
    let view = json!({
        "collection": "gmail-threads",
        "rows": [],
        "query": {"query": "from:ada@example.com", "label": "inbox"},
        "selected": null,
        "state": {},
    });
    views
        .publish(&record.frame_id, &found, "42", &view, 1)
        .unwrap();
    let listed = views.list(Some("gmail"), anyone);
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0]["tile"], record.frame_id.as_str());
    let snapshot = views.read(&record.frame_id, anyone).unwrap().unwrap();
    assert_eq!(
        snapshot["views"]["gmail-threads"]["query"]["query"],
        "from:ada@example.com"
    );
    let args = super::actions::check(
        &found.manifest,
        &found.tile,
        "gmail.filter",
        &json!({"query": "from:ada@example.com", "label": "unread"}),
    )
    .unwrap();
    assert_eq!(args["label"], "unread");
}
