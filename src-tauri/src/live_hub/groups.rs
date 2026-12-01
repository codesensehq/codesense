// SPDX-License-Identifier: MIT
//! The `group` and `groups` topics: the group store's changes, for the host only.
//!
//! - `group`: one view per group, keyed `<org>:<id>`, holding the group's file as one row (or
//!   no row once it is deleted, and an "can't be read" row for a file the store can't read).
//! - `groups`: one view per context repo, keyed by its org slug, holding the index: one row
//!   per listed group with its owner and `rev`, no tree.
//!
//! Both are in [`HOST_ONLY_TOPICS`](super::projection::HOST_ONLY_TOPICS): no frame may subscribe,
//! page, unsubscribe or write UI state on them, and no first paint carries them, since a group's
//! tree names every tile a person has arranged. Nothing is published with the tiles flag off.

use serde_json::{json, Value};

use super::projection::{Delta, TopicRegistry};
use crate::context_query::index::Snapshot;
use crate::context_query::service::ContextIndexService;
use crate::groups::not_found::NotFound;
use crate::groups::store::{GroupStore, Listed, Loaded, StoreError, UNREADABLE};

pub const GROUP: &str = "group";
pub const GROUPS: &str = "groups";

/// The `group` view of the group `id` in the context repo `org`. A group id holds no `:`, so the
/// last `:` splits the two.
pub fn group_view_key(org: &str, id: &str) -> String {
    format!("{org}:{id}")
}

/// The `group` view's rows: the file with its refs that no longer resolve, or nothing once the
/// group is gone.
fn group_rows(
    key: &str,
    id: &str,
    loaded: Result<Loaded, StoreError>,
    not_found: Vec<NotFound>,
) -> Result<Vec<(Option<String>, Value)>, String> {
    let row = match loaded {
        Ok(loaded) => json!({
            "id": id,
            "file": loaded.file,
            "dropped": loaded.dropped,
            "notFound": not_found,
        }),
        Err(StoreError::Unreadable) => json!({ "id": id, "unreadable": UNREADABLE }),
        Err(StoreError::NotFound) => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    Ok(vec![(Some(key.to_owned()), row)])
}

/// The `groups` view's rows: one per listed group, without its tree.
fn groups_rows(key: &str, listed: Vec<Listed>) -> Vec<(Option<String>, Value)> {
    listed
        .into_iter()
        .map(|listed| {
            let row = match listed.file {
                Ok(file) => json!({ "id": listed.id, "owner": file.owner, "rev": file.rev }),
                Err(why) => json!({ "id": listed.id, "unreadable": why }),
            };
            (Some(key.to_owned()), row)
        })
        .collect()
}

/// The refs that no longer resolve in the file of one group, checked at the rev they were
/// read from (`None` when there was no file to read).
struct NotFoundRead {
    rev: Option<u64>,
    not_found: Vec<NotFound>,
}

/// Checks which doc refs of the group `id` of `store` no longer resolve. It stats each one, so
/// it runs outside the hub's lock. With `tiles` off, nothing is read and nothing will be
/// published.
fn read_not_found(
    tiles: bool,
    store: &GroupStore,
    id: &str,
    files: Option<&Snapshot>,
) -> Option<NotFoundRead> {
    if !tiles {
        return None;
    }
    let read = match GroupStore::load(store, id) {
        Ok(loaded) => NotFoundRead {
            rev: Some(loaded.file.rev),
            not_found: GroupStore::not_found(store, Option::as_ref(&loaded.file.root), files),
        },
        Err(_) => NotFoundRead {
            rev: None,
            not_found: vec![],
        },
    };
    Some(read)
}

/// Puts the group `id` of `store` in the `group` and `groups` views, keyed by its store's own
/// org. It runs under the hub's lock and reads the file and the list there, so two changes
/// publish in the order they take the lock and the view always shows what is on disk. When the
/// file is at a rev other than the one `checked` stats, it publishes nothing: the write that
/// placed that rev publishes it with its own check.
fn apply_change(
    registry: &mut TopicRegistry,
    store: &GroupStore,
    id: &str,
    checked: NotFoundRead,
) -> Result<Vec<Delta>, String> {
    let loaded = GroupStore::load(store, id);
    if let Ok(loaded) = &loaded {
        if checked.rev != Some(loaded.file.rev) {
            return Ok(vec![]);
        }
    }
    let listed = GroupStore::list(store);
    replace_views(
        registry,
        GroupStore::org(store),
        id,
        (loaded, checked.not_found),
        listed,
    )
}

/// Both views of the group `id` of the context repo `org`, from the file with its refs that no
/// longer resolve and the list, as read.
/// Each is built before either view changes, so a failed read leaves both as they were.
fn replace_views(
    registry: &mut TopicRegistry,
    org: &str,
    id: &str,
    (loaded, not_found): (Result<Loaded, StoreError>, Vec<NotFound>),
    listed: Result<Vec<Listed>, StoreError>,
) -> Result<Vec<Delta>, String> {
    let key = group_view_key(org, id);
    let group = group_rows(&key, id, loaded, not_found)?;
    let groups = groups_rows(org, listed.map_err(|e| e.to_string())?);
    let mut deltas = TopicRegistry::replace_view(registry, GROUP, &key, group)?;
    deltas.extend(TopicRegistry::replace_view(registry, GROUPS, org, groups)?);
    Ok(deltas)
}

/// Publish a change to the group `id` of `store` to the host's subscribers, when the session's
/// tiles flag is on. `group_commit` calls it after each write it places.
pub(crate) fn publish_change<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    store: &GroupStore,
    id: &str,
) -> Result<(), String> {
    let tiles = tauri::Manager::try_state::<crate::flags::TilesFlag>(app)
        .is_some_and(|flag| crate::flags::TilesFlag::is_on(&flag));
    let files = Option::map(
        tauri::Manager::try_state::<ContextIndexService>(app),
        |index| ContextIndexService::snapshot(&index),
    );
    // Check before the lock: the not-found check stats each doc ref.
    let Some(checked) = read_not_found(tiles, store, id, Option::as_deref(&files)) else {
        return Ok(());
    };
    let hub = tauri::Manager::state::<super::LiveHub>(app);
    let deltas = {
        let mut model = hub.model.lock().map_err(|e| e.to_string())?;
        apply_change(&mut model.projections, store, id, checked)?
    };
    super::publish(app, deltas);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Principal;
    use crate::groups::shape::{OwnerKind, SavedNode};
    use crate::groups::store::Change;
    use crate::live_hub::projection::HOST_ONLY_TOPICS;
    use crate::live_hub::LiveHub;
    use tauri::Manager;

    const ORG: &str = "acme/ctx";

    /// A change to the group `id` of `store`, checked and applied at once.
    fn project(
        registry: &mut TopicRegistry,
        tiles: bool,
        store: &GroupStore,
        id: &str,
        files: Option<&Snapshot>,
    ) -> Result<Vec<Delta>, String> {
        match read_not_found(tiles, store, id, files) {
            Some(checked) => apply_change(registry, store, id, checked),
            None => Ok(vec![]),
        }
    }

    fn store(home: &std::path::Path) -> GroupStore {
        GroupStore::at(home, &Principal::from(42u64), ORG, true).unwrap()
    }

    fn put(leaf: &str) -> Change {
        Change::Put {
            owner: OwnerKind::Group,
            root: Some(SavedNode::Leaf {
                id: leaf.into(),
                workspace_id: leaf.into(),
                tabs: vec![],
                active: String::new(),
            }),
        }
    }

    #[test]
    fn the_two_topics_are_registered_and_host_only() {
        let mut registry = TopicRegistry::default();
        assert_eq!(HOST_ONLY_TOPICS, [GROUP, GROUPS]);
        for topic in HOST_ONLY_TOPICS {
            assert!(registry.subscribe(topic, "k", None).is_ok(), "{topic}");
        }
    }

    /// A store change publishes the file on `group` and the index on `groups`, and a host
    /// subscriber (no frame) receives each.
    #[test]
    fn a_store_change_reaches_a_host_subscriber_on_both_topics() {
        let home = tempfile::tempdir().unwrap();
        let store = store(home.path());
        let key = group_view_key(ORG, "focus");
        let mut registry = TopicRegistry::default();
        registry
            .subscribe_window("host-group", GROUP, &key, None, None)
            .unwrap();
        registry
            .subscribe_window("host-groups", GROUPS, ORG, None, None)
            .unwrap();

        let rev = store
            .commit("focus", 0, put("agent:acme:core/dev"))
            .unwrap();
        let deltas = project(&mut registry, true, &store, "focus", None).unwrap();
        let sent = registry.deliver(&deltas);
        let to = |id: &str| {
            sent.iter()
                .find(|(sub, _)| sub == id)
                .map(|(_, delta)| delta.clone())
                .unwrap_or_else(|| panic!("{id} got no delta"))
        };
        let group = to("host-group");
        assert_eq!(group.topic, GROUP);
        assert_eq!(group.upserts.len(), 1);
        assert_eq!(group.upserts[0]["id"], "focus");
        assert_eq!(group.upserts[0]["file"]["rev"], rev);
        assert_eq!(
            group.upserts[0]["file"]["root"]["workspaceId"],
            "agent:acme:core/dev"
        );
        let groups = to("host-groups");
        assert_eq!(groups.topic, GROUPS);
        assert_eq!(groups.upserts[0]["id"], "focus");
        assert_eq!(groups.upserts[0]["owner"], "group");
        assert!(
            groups.upserts[0].get("file").is_none(),
            "the index holds no tree"
        );

        // A delete removes the group from both views.
        store.commit("focus", rev, Change::Delete).unwrap();
        let deltas = project(&mut registry, true, &store, "focus", None).unwrap();
        let sent = registry.deliver(&deltas);
        for id in ["host-group", "host-groups"] {
            let (_, delta) = sent.iter().find(|(sub, _)| sub == id).unwrap();
            assert_eq!(delta.removes, vec!["focus".to_owned()], "{id}");
        }
    }

    /// The published row names the file's doc refs whose file is gone, from the store's own
    /// check, and names none once the file is back.
    #[test]
    fn the_published_row_names_the_refs_whose_file_is_gone() {
        let home = tempfile::tempdir().unwrap();
        let store = store(home.path());
        let org_root = crate::context_repo::path_to_managed_org_root(
            home.path(),
            &Principal::from(42u64),
            ORG,
        );
        let content = crate::context_repo::path_to_team_content_dir(&org_root, "core");
        std::fs::create_dir_all(&content).unwrap();
        let gone = format!("doc:{ORG}:core/gone.md");
        store.commit("focus", 0, put(&gone)).unwrap();
        let key = group_view_key(ORG, "focus");
        let mut registry = TopicRegistry::default();
        registry
            .subscribe_window("host-group", GROUP, &key, None, None)
            .unwrap();
        let published = |registry: &mut TopicRegistry| {
            let deltas = project(registry, true, &store, "focus", None).unwrap();
            let sent = registry.deliver(&deltas);
            let (_, delta) = sent.iter().find(|(sub, _)| sub == "host-group").unwrap();
            delta.upserts[0]["notFound"].clone()
        };

        assert_eq!(
            published(&mut registry),
            json!([{"ref": gone, "path": "core/gone.md"}])
        );
        std::fs::write(content.join("gone.md"), b"x").unwrap();
        assert_eq!(published(&mut registry), json!([]));
    }

    /// A check is taken outside the hub's lock and applied under it, so a check of an older
    /// file can be applied after a newer one: it publishes nothing, and the view keeps the newer
    /// file. A check at the rev on disk publishes even when the view shows that rev already.
    #[test]
    fn a_check_older_than_the_file_publishes_nothing() {
        let home = tempfile::tempdir().unwrap();
        let store = store(home.path());
        let org_root = crate::context_repo::path_to_managed_org_root(
            home.path(),
            &Principal::from(42u64),
            ORG,
        );
        std::fs::create_dir_all(crate::context_repo::path_to_team_content_dir(
            &org_root, "core",
        ))
        .unwrap();
        let rev = store
            .commit("focus", 0, put("agent:acme:core/dev"))
            .unwrap();
        let stale = read_not_found(true, &store, "focus", None).unwrap();
        let gone = format!("doc:{ORG}:core/gone.md");
        store.commit("focus", rev, put(&gone)).unwrap();
        let mut registry = TopicRegistry::default();
        let newer = NotFoundRead {
            rev: Some(rev + 1),
            not_found: vec![],
        };
        assert!(!apply_change(&mut registry, &store, "focus", newer)
            .unwrap()
            .is_empty());

        assert!(apply_change(&mut registry, &store, "focus", stale)
            .unwrap()
            .is_empty());
        let key = group_view_key(ORG, "focus");
        let shown = TopicRegistry::snapshot(&mut registry, GROUP, &key).unwrap();
        assert_eq!(shown.snapshot[0]["file"]["rev"], rev + 1);
        assert_eq!(shown.snapshot[0]["file"]["root"]["workspaceId"], gone);
        assert_eq!(shown.snapshot[0]["notFound"], json!([]));
        // A check at the rev the view shows, naming what it named not, publishes the change.
        let again = read_not_found(true, &store, "focus", None).unwrap();
        assert_eq!(again.rev, Some(rev + 1));
        let deltas = apply_change(&mut registry, &store, "focus", again).unwrap();
        assert!(!deltas.is_empty());
        assert_eq!(
            deltas[0].upserts[0]["notFound"],
            json!([{"ref": gone, "path": "core/gone.md"}])
        );
    }

    /// A check of a file since deleted, applied after the delete, keeps both views empty.
    #[test]
    fn a_check_applied_after_a_delete_shows_no_file() {
        let home = tempfile::tempdir().unwrap();
        let store = store(home.path());
        let rev = store
            .commit("focus", 0, put("agent:acme:core/dev"))
            .unwrap();
        let mut registry = TopicRegistry::default();
        project(&mut registry, true, &store, "focus", None).unwrap();
        let stale = read_not_found(true, &store, "focus", None).unwrap();
        store.commit("focus", rev, Change::Delete).unwrap();
        project(&mut registry, true, &store, "focus", None).unwrap();

        assert!(apply_change(&mut registry, &store, "focus", stale)
            .unwrap()
            .is_empty());
        let key = group_view_key(ORG, "focus");
        let shown = TopicRegistry::snapshot(&mut registry, GROUP, &key).unwrap();
        assert!(shown.snapshot.is_empty());
        let listed = TopicRegistry::snapshot(&mut registry, GROUPS, ORG).unwrap();
        assert!(listed.snapshot.is_empty());
    }

    /// A list that fails changes neither view: the group view keeps the file it showed.
    #[test]
    fn a_failing_list_updates_no_view() {
        let home = tempfile::tempdir().unwrap();
        let store = store(home.path());
        let rev = store
            .commit("focus", 0, put("agent:acme:core/dev"))
            .unwrap();
        let mut registry = TopicRegistry::default();
        project(&mut registry, true, &store, "focus", None).unwrap();
        let key = group_view_key(ORG, "focus");
        let before = (
            serde_json::to_value(TopicRegistry::snapshot(&mut registry, GROUP, &key).unwrap())
                .unwrap(),
            serde_json::to_value(TopicRegistry::snapshot(&mut registry, GROUPS, ORG).unwrap())
                .unwrap(),
        );

        store
            .commit("focus", rev, put("agent:acme:core/qa"))
            .unwrap();
        let failed = replace_views(
            &mut registry,
            ORG,
            "focus",
            (GroupStore::load(&store, "focus"), vec![]),
            Err(StoreError::Io("the folder can't be listed".into())),
        );
        assert!(failed.is_err());
        let after = (
            serde_json::to_value(TopicRegistry::snapshot(&mut registry, GROUP, &key).unwrap())
                .unwrap(),
            serde_json::to_value(TopicRegistry::snapshot(&mut registry, GROUPS, ORG).unwrap())
                .unwrap(),
        );
        assert_eq!(
            after, before,
            "a failed list leaves both views as they were"
        );
    }

    /// `project` keys both views by the store's own org.
    #[test]
    fn project_keys_by_the_stores_own_org() {
        let home = tempfile::tempdir().unwrap();
        let other =
            GroupStore::at(home.path(), &Principal::from(42u64), "other/repo", true).unwrap();
        assert_eq!(GroupStore::org(&other), "other/repo");
        other
            .commit("focus", 0, put("agent:acme:core/dev"))
            .unwrap();
        let mut registry = TopicRegistry::default();
        project(&mut registry, true, &other, "focus", None).unwrap();
        assert!(registry.has_view(GROUP, &group_view_key("other/repo", "focus")));
        assert!(registry.has_view(GROUPS, "other/repo"));
        assert!(!registry.has_view(GROUP, &group_view_key(ORG, "focus")));
        assert!(!registry.has_view(GROUPS, ORG));
    }

    /// With the tiles flag off nothing is read or published, and no view is made.
    #[test]
    fn with_the_flag_off_nothing_is_published() {
        let home = tempfile::tempdir().unwrap();
        let store = store(home.path());
        store
            .commit("focus", 0, put("agent:acme:core/dev"))
            .unwrap();
        assert!(read_not_found(false, &store, "focus", None).is_none());
        let mut registry = TopicRegistry::default();
        let deltas = project(&mut registry, false, &store, "focus", None).unwrap();
        assert!(deltas.is_empty());
        assert!(!registry.has_view(GROUP, &group_view_key(ORG, "focus")));
        assert!(!registry.has_view(GROUPS, ORG));
    }

    /// The app's publish reads the session's flag itself.
    #[test]
    fn the_app_publish_follows_the_session_flag() {
        let home = tempfile::tempdir().unwrap();
        let store = store(home.path());
        store
            .commit("focus", 0, put("agent:acme:core/dev"))
            .unwrap();
        let key = group_view_key(ORG, "focus");
        for on in [false, true] {
            let app = tauri::test::mock_builder()
                .build(tauri::test::mock_context(tauri::test::noop_assets()))
                .unwrap();
            app.manage(LiveHub::default());
            app.manage(crate::flags::TilesFlag::fixed(on));
            publish_change(app.handle(), &store, "focus").unwrap();
            let hub = app.state::<LiveHub>();
            assert_eq!(hub.has_view(&key, GROUP), on, "flag {on}");
            if on {
                let snapshot = hub.snapshot(&key, GROUP).unwrap();
                assert_eq!(snapshot.snapshot[0]["file"]["owner"], "group");
            }
        }
    }

    /// A frame's subscribe to either topic is refused with a clear error and creates no
    /// subscription; the host's (no frame) succeeds; every other topic is admitted exactly as it
    /// was, frame or not.
    #[test]
    fn a_frame_subscribe_to_a_host_only_topic_is_refused() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.manage(LiveHub::default());
        let key = group_view_key(ORG, "focus");
        for (topic, key) in [(GROUP, key.as_str()), (GROUPS, ORG)] {
            let refused = super::super::subscribe_held(
                app.handle(),
                topic,
                key,
                None,
                Some("frame-sub"),
                None,
                Some("main"),
                Some("frame-1"),
            )
            .err()
            .expect("a frame is refused");
            assert!(refused.contains("host-only"), "{refused}");
            assert!(refused.contains(topic), "{refused}");
            let hub = app.state::<LiveHub>();
            assert!(!hub
                .model
                .lock()
                .unwrap()
                .projections
                .has_subscription(topic, key));
            assert!(super::super::refuse_host_only(topic, Some("frame-1")).is_err());

            let host = super::super::subscribe_held(
                app.handle(),
                topic,
                key,
                None,
                Some("host-sub"),
                None,
                Some("main"),
                None,
            );
            assert!(host.is_ok(), "{topic}: {:?}", host.err());
            assert!(super::super::refuse_host_only(topic, None).is_ok());
        }
        for topic in ["files", "records", "stories", "prefs", "machineStats"] {
            assert!(super::super::refuse_host_only(topic, Some("frame-1")).is_ok());
        }
        for topic in [
            "sessions",
            "inbox",
            "agentList",
            "pins",
            "messageDelivery",
            "storyTotals",
            "ui:gif",
        ] {
            assert!(super::super::refuse_host_only(topic, Some("frame-1")).is_ok());
            let framed = super::super::subscribe_held(
                app.handle(),
                topic,
                "all",
                None,
                Some(&format!("frame-{topic}")),
                None,
                Some("main"),
                Some("frame-1"),
            );
            let host = super::super::subscribe_held(
                app.handle(),
                topic,
                "all",
                None,
                Some(&format!("host-{topic}")),
                None,
                Some("main"),
                None,
            );
            assert_eq!(
                framed.as_ref().err(),
                host.as_ref().err(),
                "{topic}: a frame's subscribe keeps its result"
            );
        }
    }
}
