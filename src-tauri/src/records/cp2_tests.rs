// SPDX-License-Identifier: MIT
use super::binding::{execute, Binding};
use super::*;
use crate::context_repo::caller_scope::{tests::AppFixture, CallerScope};
use crate::dashboard_stream::frame::{
    FrameCallerKind, FrameGrant, FrameMessage, FramePolicy, FrameRecord, FrameStore, FrameTeam,
};
use crate::live_hub::projection::TopicRegistry;
use crate::verbs::{Decision, Dispatcher, Policy, Preset};
use serde_json::json;
use std::path::Path;
use std::sync::Arc;
use tauri::Manager;
use tempfile::{tempdir, TempDir};
fn fixture() -> (TempDir, Binding) {
    let tmp = tempdir().unwrap();
    let private = tmp.path().join("scratch/orgs/acme/ctx");
    let team = tmp.path().join("team");
    std::fs::create_dir_all(private.join("content/schema")).unwrap();
    std::fs::create_dir_all(team.join("content/schema")).unwrap();
    std::fs::write(team.join("content/schema/care.yaml"),"collection: care\nfolder: hq/data/care\nid: slug\ntitle: title\nfields:\n  lastDone: {type: date}\n").unwrap();
    let binding = Binding {
        caller: Default::default(),
        profile: "42".into(),
        org: "acme/ctx".into(),
        team: Some("family".into()),
        private_root: private,
        scratch_repo: tmp.path().join("scratch"),
        team_root: Some(team),
    };
    (tmp, binding)
}
/// Mints the way the host does: the slot and source scope pick the caller kind,
/// and the preset decides the grant through `Policy::effective_grant`.
fn make_frame(binding: Binding, slot: &str, source_scope: &str, preset: Preset) -> FrameRecord {
    mint_in(
        &FrameStore::default(),
        binding,
        slot,
        source_scope,
        preset,
        "/ctx",
        None,
    )
}
/// [`make_frame`] into `frames` on `content_root`, holding only `keep` of the preset's
/// grant when given. A `message` slot mints a message frame, as a child frame is.
fn mint_in(
    frames: &FrameStore,
    binding: Binding,
    slot: &str,
    source_scope: &str,
    preset: Preset,
    content_root: &str,
    keep: Option<&[&str]>,
) -> FrameRecord {
    let policy = Policy {
        preset,
        ..Policy::default()
    };
    let all = crate::verbs::capabilities::full();
    let kind = match (slot, source_scope) {
        ("message", _) => FrameCallerKind::Message,
        (_, "team") => FrameCallerKind::Team,
        _ => FrameCallerKind::Private,
    };
    let scope = match (preset, source_scope) {
        (Preset::Open, _) => "open",
        (_, "team" | "message") => "team",
        _ => "private",
    };
    let mut grant = policy.effective_grant("test", slot, source_scope, &all, &all);
    if let Some(keep) = keep {
        assert!(
            keep.iter().all(|k| grant.iter().any(|g| g == k)),
            "{keep:?} is in the {preset:?} grant for {slot}/{source_scope}"
        );
        grant.retain(|g| keep.contains(&g.as_str()));
    }
    let team = FrameTeam {
        org: binding.org.clone(),
        team: binding.team.clone().unwrap(),
    };
    let frame = frames.mint_with_grant(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "test".into(),
            slot: slot.into(),
            team: Some(team.clone()),
            scope: scope.into(),
        },
        content_root.into(),
        format!("{content_root}/board.html"),
        content_root.into(),
        FramePolicy {
            team_safe: preset == Preset::TeamSafe,
            ..FramePolicy::default()
        },
        (slot == "message").then(|| FrameMessage {
            org: team.org,
            team: team.team,
            message_id: 1,
        }),
        grant,
        kind,
    );
    frames.bind_records(&frame.frame_id, binding).unwrap()
}
#[test]
fn cp2_notes_grant_matrix_keeps_private_records_in_private_panes_under_team_safe() {
    let (_tmp, binding) = fixture();
    let notes = json!({"collection":"notes","id":"n","body":"x"});
    for (slot, source, team_safe_allows) in [
        ("right-pane", "private", true),
        ("right-pane", "team", false),
        ("centre", "private", false),
        ("message", "message", false),
    ] {
        for preset in [Preset::Open, Preset::TeamSafe] {
            let frame = make_frame(binding.clone(), slot, source, preset);
            let policy = Policy {
                preset,
                ..Policy::default()
            };
            let expected = preset == Preset::Open || team_safe_allows;
            for verb in ["records.list", "records.write"] {
                let case = format!("{verb} in {slot}/{source} under {preset:?}");
                assert_eq!(
                    crate::verbs::check_frame_capability(&frame, verb, &notes).is_ok(),
                    expected,
                    "{case}"
                );
                assert_eq!(
                    matches!(
                        Dispatcher::default().dispatch_frame(
                            &frame,
                            verb,
                            notes.clone(),
                            &policy,
                            0
                        ),
                        Decision::Admit { .. }
                    ),
                    expected,
                    "{case}"
                );
            }
            assert_eq!(
                crate::verbs::check_frame_capability(
                    &frame,
                    "subscribe",
                    &json!({"topic":"records","collection":"notes"})
                )
                .is_ok(),
                expected,
                "subscribe in {slot}/{source} under {preset:?}"
            );
            if source != "private" {
                assert!(crate::verbs::check_frame_capability(
                    &frame,
                    "records.list",
                    &json!({"collection":"care"})
                )
                .is_ok());
            }
        }
    }
}
#[test]
fn cp2_a_non_string_collection_is_not_admitted_as_notes() {
    let (_tmp, binding) = fixture();
    // A private pane that may read its own notes but not the team's records.
    let mut frame = make_frame(binding, "right-pane", "private", Preset::TeamSafe);
    frame.effective_grant = vec!["records:read:own".into(), "sessions:read".into()];
    let policy = Policy {
        preset: Preset::TeamSafe,
        ..Policy::default()
    };
    let dispatch = |verb: &str, args: serde_json::Value| {
        Dispatcher::default().dispatch_frame(&frame, verb, args, &policy, 0)
    };
    let grant_denied = Decision::Deny {
        reason: "denied: grant".into(),
    };
    for verb in ["subscribe", "unsubscribe", "page"] {
        let records = |collection: serde_json::Value| json!({"topic":"records","collection":collection,"cursor":"c1"});
        assert!(
            matches!(
                dispatch(verb, records(json!("notes"))),
                Decision::Admit { .. }
            ),
            "{verb} notes"
        );
        assert!(
            matches!(
                dispatch(verb, json!({"topic":"records","cursor":"c1"})),
                Decision::Admit { .. }
            ),
            "{verb} with no collection defaults to notes"
        );
        assert_eq!(
            dispatch(verb, records(json!("care"))),
            grant_denied,
            "{verb} care"
        );
        // ["care"] is not "care": it must not slip through on notes' grant.
        for collection in [
            json!(["care"]),
            json!(["notes"]),
            json!(7),
            json!(1.5),
            json!({"care": true}),
            json!(null),
            json!(true),
        ] {
            assert_eq!(
                dispatch(verb, records(collection.clone())),
                Decision::Deny {
                    reason: format!("invalid: {verb} collection must be a string")
                },
                "{verb} {collection}"
            );
        }
        assert_eq!(
            dispatch(
                verb,
                json!({"topic":["records"],"collection":["care"],"cursor":"c1"})
            ),
            Decision::Deny {
                reason: format!("invalid: {verb} topic must be a string")
            },
            "{verb}: the topic is checked first"
        );
        assert!(
            matches!(
                dispatch(
                    verb,
                    json!({"topic":"sessions","collection":["care"],"cursor":"c1"})
                ),
                Decision::Admit { .. }
            ),
            "{verb}: only the records topic reads a collection"
        );
    }
}
#[test]
fn cp2_story_declarations_use_team_content_and_team_reach_without_history() {
    let (_tmp, binding) = fixture();
    let root = binding.team_root.as_ref().unwrap();
    std::fs::write(
        root.join("content/schema/checks.yaml"),
        "collection: checks\nscope: story\nfolder: stories/epic/checks\nid: slug\n",
    )
    .unwrap();
    let store = binding.resolve("checks").unwrap();
    assert_eq!(store.collection.scope, Scope::Team);
    assert_eq!(
        store.collection.folder,
        std::path::PathBuf::from("content/stories/epic/checks")
    );
    assert_eq!(
        binding::capability(store.collection.scope, true),
        "records:write:team"
    );
    store
        .create(Some("tick"), &[], "done", &Actor::human(), None)
        .unwrap();
    assert!(root.join("content/stories/epic/checks/tick.md").exists());
    assert_eq!(
        store.history("tick", 20).unwrap_err(),
        "unavailable: no history for team collections"
    );
}
#[test]
fn cp2_record_budgets_are_per_frame_collection_refund_failures_and_exempt_flush() {
    let (_tmp, binding) = fixture();
    let frame = make_frame(binding.clone(), "right-pane", "private", Preset::Open);
    let mut dispatcher = Dispatcher::default();
    let policy = Policy::default();
    for i in 0..30 {
        assert!(matches!(
            dispatcher.dispatch_frame(
                &frame,
                "records.write",
                json!({"collection":"notes","id":"a"}),
                &policy,
                i
            ),
            Decision::Admit { .. }
        ));
    }
    assert!(matches!(
        dispatcher.dispatch_frame(
            &frame,
            "records.write",
            json!({"collection":"notes","id":"a"}),
            &policy,
            31
        ),
        Decision::Deny { .. }
    ));
    assert!(matches!(
        dispatcher.dispatch_frame(
            &frame,
            "records.write",
            json!({"collection":"care","id":"a"}),
            &policy,
            31
        ),
        Decision::Admit { .. }
    ));
    dispatcher.set_flushing(&frame.frame_id, true);
    assert!(matches!(
        dispatcher.dispatch_frame(
            &frame,
            "records.write",
            json!({"collection":"notes","id":"a"}),
            &policy,
            32
        ),
        Decision::Admit { .. }
    ));
    dispatcher.set_flushing(&frame.frame_id, false);
    let other = make_frame(binding, "right-pane", "private", Preset::Open);
    let Decision::Admit { call_id } = dispatcher.dispatch_frame(
        &other,
        "records.write",
        json!({"collection":"notes","id":"a"}),
        &policy,
        33,
    ) else {
        panic!()
    };
    dispatcher
        .settle(&call_id, false, "no such record")
        .unwrap();
    for i in 0..30 {
        assert!(matches!(
            dispatcher.dispatch_frame(
                &other,
                "records.write",
                json!({"collection":"notes","id":"a"}),
                &policy,
                34 + i
            ),
            Decision::Admit { .. }
        ));
    }
}
#[test]
fn cp2_transport_operations_keep_merge_receipts_and_human_only_delete() {
    let (_tmp, binding) = fixture();
    let actor = Actor::agent("Helper", None, None);
    let created = execute(
        &binding,
        "create",
        &json!({"collection":"notes","body":"base\n"}),
        &Actor::human(),
        None,
        None,
    )
    .unwrap();
    let id = created["id"].as_str().unwrap();
    let edit =
        json!({"collection":"notes","id":id,"body":"human\n","base":"base\n","requestId":"one"});
    execute(
        &binding,
        "write",
        &json!({"collection":"notes","id":id,"body":"agent\n"}),
        &actor,
        None,
        None,
    )
    .unwrap();
    let page = make_frame(binding.clone(), "right-pane", "private", Preset::Open);
    let merged = super::commands::execute_frame(&page, "write", &edit, None).unwrap();
    assert_eq!(merged["merged"], true);
    assert!(!merged["overlaps"].as_array().unwrap().is_empty());
    assert_eq!(
        merged,
        execute(&binding, "write", &edit, &Actor::human(), None, None).unwrap()
    );
    let params = crate::mcp::records_tools::RecordsParams {
        collection: Some("notes".into()),
        id: Some(id.into()),
        ..Default::default()
    };
    assert!(
        crate::mcp::records_tools::run(&binding, "delete", &params, &actor, None)
            .unwrap_err()
            .contains("only a human")
    );
    assert!(execute(
        &binding,
        "delete",
        &json!({"collection":"notes","id":id}),
        &Actor::human(),
        None,
        None
    )
    .is_ok());
    let created = execute(
        &binding,
        "create",
        &json!({"collection":"care","id":"tick","body":"Done"}),
        &actor,
        None,
        None,
    )
    .unwrap();
    assert!(created["commit"].is_null());
    assert!(execute(
        &binding,
        "delete",
        &json!({"collection":"care","id":"tick"}),
        &actor,
        None,
        None
    )
    .is_ok());
}
#[test]
fn cp2_projection_is_body_free_scoped_diffs_once_and_replays_or_resyncs() {
    let (_tmp, binding) = fixture();
    let store = binding.resolve("care").unwrap();
    let created = store
        .create(
            Some("tick"),
            &[("title".into(), json!("Care"))],
            "\nPreview\nTwo\nThree\nFour\nSecret body",
            &Actor::human(),
            None,
        )
        .unwrap();
    let row = projection::row(&store, &created.record);
    assert!(row.get("body").is_none());
    assert_eq!(row["preview"], "Preview · Two · Three · Four");
    let key = binding.view_key(&store);
    let mut topics = TopicRegistry::default();
    topics
        .subscribe_window("pane", "records", &key, None, None)
        .unwrap();
    let delta = topics
        .replace_records(
            &key,
            vec![row.clone()],
            Some(json!(Actor::human())),
            Some("create".into()),
            Some("one".into()),
        )
        .unwrap();
    assert_eq!(delta.len(), 1);
    assert_eq!(delta[0].request_id.as_deref(), Some("one"));
    assert_eq!(topics.deliver(&delta).len(), 1);
    assert!(topics
        .replace_records(&key, vec![row], None, None, None)
        .unwrap()
        .is_empty());
    assert!(topics
        .snapshot("records", "records:team:else/ctx/family:care")
        .unwrap()
        .snapshot
        .is_empty());
    assert!(topics
        .snapshot("records", "records:team:acme/ctx/family:other")
        .unwrap()
        .snapshot
        .is_empty());
    assert_eq!(
        topics
            .subscribe("records", &key, Some(0))
            .unwrap()
            .deltas
            .unwrap()[0]
            .kind
            .as_deref(),
        Some("create")
    );
    assert!(topics
        .subscribe("records", &key, Some(99))
        .unwrap()
        .snapshot
        .is_some());
}

#[test]
fn cp2_audit_is_once_per_record_per_minute() {
    let mut audit = projection::AuditWindow::default();
    let folder = std::path::PathBuf::from("care");
    assert!(audit.admit(folder.clone(), "one", 0));
    assert!(audit.admit(folder.clone(), "two", 1));
    assert!(!audit.admit(folder.clone(), "one", 59_999));
    assert!(audit.admit(folder, "one", 60_000));
}
#[test]
fn cp2_records_projection_is_windowed_and_paged() {
    let mut topics = TopicRegistry::default();
    let key = "records:team:acme/ctx/family:care";
    let rows = (0..450)
        .map(|i| json!({"id":format!("{i:04}"),"order":i}))
        .collect();
    topics.replace_records(key, rows, None, None, None).unwrap();
    let first = topics
        .subscribe_window("paged", "records", key, None, None)
        .unwrap();
    assert_eq!(first.snapshot.unwrap().len(), 200);
    assert_eq!(first.total, Some(450));
    let next = topics
        .page("paged", first.cursor.as_deref().unwrap())
        .unwrap();
    assert_eq!(next.snapshot.len(), 200);
    let last = topics
        .page("paged", next.cursor.as_deref().unwrap())
        .unwrap();
    assert_eq!(last.snapshot.len(), 50);
    assert!(last.cursor.is_none());
}
#[test]
fn cp2_frame_scope_cannot_be_replaced_by_args_and_collections_are_grant_filtered() {
    let (_tmp, binding) = fixture();
    let page = make_frame(binding, "right-pane", "team", Preset::TeamSafe);
    let visible = super::commands::execute_frame(&page, "collections", &json!({}), None).unwrap();
    assert!(visible
        .as_array()
        .unwrap()
        .iter()
        .all(|c| c["scope"] == "team"));
    assert!(super::commands::execute_frame(
        &page,
        "create",
        &json!({"collection":"care","id":"filter","org":"another/org"}),
        None
    )
    .unwrap_err()
    .contains("scope is fixed"));
}

#[test]
fn cp2_configured_team_root_ignores_collection_index_roots_named_content() {
    use crate::context_query::{index::IndexRoot, model::Layer};
    let home = tempdir().unwrap();
    let org_root = crate::context_repo::context_attachments::tests::checkout(
        home.path(),
        "context-checkout",
        "acme/ctx",
    );
    crate::context_repo::context_attachments::attach(home.path(), &42u64.into(), &org_root)
        .unwrap();
    let roots = ["other", "family"].map(|team| {
        let root = org_root.join(team);
        std::fs::create_dir_all(root.join("content/schema")).unwrap();
        std::fs::write(
            root.join("content/schema/care.yaml"),
            "collection: care\nfolder: hq/data/content\nid: slug\n",
        )
        .unwrap();
        IndexRoot {
            dir: root.join("content"),
            org: Some("acme/ctx".into()),
            team: Some(team.into()),
            layer: Layer::Team,
        }
    });
    let shadow = org_root.join("family/hq/data/content");
    std::fs::create_dir_all(&shadow).unwrap();
    let mut index = crate::context_query::index::IndexState::default();
    index.reconcile(
        std::iter::once(IndexRoot {
            dir: shadow.clone(),
            org: Some("acme/ctx".into()),
            team: Some("family".into()),
            layer: Layer::Team,
        })
        .chain(roots)
        .collect(),
    );
    assert_eq!(index.snapshot(1, true).roots[0].dir, shadow);
    let binding =
        Binding::from_context(home.path(), &42u64.into(), "acme/ctx", Some("family")).unwrap();
    let other_profile =
        Binding::from_context(home.path(), &43u64.into(), "acme/ctx", Some("family")).unwrap();
    assert_eq!(
        binding.team_root.as_deref(),
        Some(org_root.join("family").as_path())
    );
    assert_ne!(binding.private_root, other_profile.private_root);
    let frames = FrameStore::default();
    let page = make_frame(binding.clone(), "right-pane", "team", Preset::TeamSafe);
    let minted = frames.mint(
        9321,
        page.grant,
        "/ctx".into(),
        "/ctx/board.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    frames
        .bind_records(&minted.frame_id, binding.clone())
        .unwrap();
    let stored = frames.by_id(&minted.frame_id).unwrap();
    super::commands::execute_frame(
        &stored,
        "create",
        &json!({"collection":"care","id":"filter","body":"Bound"}),
        None,
    )
    .unwrap();
    assert!(org_root.join("family/hq/data/content/filter.md").exists());
    assert!(!org_root.join("other/hq/data/content/filter.md").exists());
    let mcp_binding =
        Binding::from_context(home.path(), &42u64.into(), "acme/ctx", Some("family")).unwrap();
    let params = crate::mcp::records_tools::RecordsParams {
        collection: Some("care".into()),
        id: Some("mcp-filter".into()),
        body: Some("Agent bound".into()),
        ..Default::default()
    };
    crate::mcp::records_tools::run(
        &mcp_binding,
        "create",
        &params,
        &Actor::agent("Helper", None, None),
        None,
    )
    .unwrap();
    assert!(org_root
        .join("family/hq/data/content/mcp-filter.md")
        .exists());

    binding
        .resolve("notes")
        .unwrap()
        .create(
            None,
            &[],
            "Private",
            &Actor::agent("Helper", None, None),
            None,
        )
        .unwrap();
    assert!(!other_profile.private_root.join("notes").exists());
}

#[test]
fn cp2_ambiguous_collection_names_are_refused_and_mcp_defaults_follow_session() {
    let (_tmp, binding) = fixture();
    std::fs::write(
        binding.private_root.join("content/schema/care.yaml"),
        "collection: care\nfolder: care\nid: slug\n",
    )
    .unwrap();
    assert!(binding
        .resolve("care")
        .err()
        .unwrap()
        .contains("ambiguous collection"));
    assert_eq!(
        crate::mcp::local_identity::session(None, Some("bound-session")).unwrap(),
        "bound-session"
    );
    assert!(crate::mcp::local_identity::session(Some("explicit"), Some("bound-session")).is_err());
    assert!(crate::mcp::local_identity::session(Some("explicit"), None).is_err());
    let mut params = crate::mcp::records_tools::RecordsParams::default();
    crate::mcp::records_tools::bind_defaults(
        &mut params,
        Some(&crate::commands::dashboard_launch::LaunchTeam {
            org: "acme/ctx".into(),
            team: "family".into(),
        }),
    );
    assert_eq!(params.org.as_deref(), Some("acme/ctx"));
    assert_eq!(params.team.as_deref(), Some("family"));
    params.org = Some("else/ctx".into());
    params.team = None;
    crate::mcp::records_tools::bind_defaults(
        &mut params,
        Some(&crate::commands::dashboard_launch::LaunchTeam {
            org: "acme/ctx".into(),
            team: "family".into(),
        }),
    );
    assert!(params.team.is_none());
}

#[test]
fn cp2_production_projection_callbacks_publish_mcp_outside_and_delayed_commits() {
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::{Emitter, Listener};
    let app = tauri::test::mock_builder()
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    app.manage(crate::live_hub::LiveHub::default());
    projection::start(app.handle());
    let (_tmp, binding) = fixture();
    let care = binding.resolve("care").unwrap();
    let care_key = projection::prepare(app.handle(), &binding, "care", None).unwrap();
    let notes_key = projection::prepare(app.handle(), &binding, "notes", None).unwrap();
    for (id, key) in [("pane-care", &care_key), ("pane-notes", &notes_key)] {
        crate::live_hub::subscribe(app.handle(), "records", key, None, Some(id), None).unwrap();
    }
    let (send, receive) = mpsc::channel();
    app.listen("codesense:subscription-delta", move |e| {
        let _ = send.send(serde_json::from_str::<serde_json::Value>(e.payload()).unwrap());
    });
    let (send, legacy) = mpsc::channel();
    app.listen(history::NOTES_CHANGED, move |e| {
        let _ = send.send(serde_json::from_str::<serde_json::Value>(e.payload()).unwrap());
    });
    let next = |key: &str, kind: &str| -> serde_json::Value {
        loop {
            let event = receive.recv_timeout(Duration::from_secs(3)).unwrap();
            if event["delta"]["viewKey"] == key && event["delta"]["kind"] == kind {
                return event["delta"].clone();
            }
        }
    };
    let params = crate::mcp::records_tools::RecordsParams {
        collection: Some("care".into()),
        id: Some("filter".into()),
        body: Some("Before".into()),
        request_id: Some("create".into()),
        ..Default::default()
    };
    let actor = Actor::agent("Helper", None, None);
    crate::mcp::records_tools::run(&binding, "create", &params, &actor, None).unwrap();
    let created = next(&care_key, "create");
    assert_eq!(created["requestId"], "create");
    assert_eq!(created["actor"], json!(actor));
    crate::mcp::records_tools::run(&binding, "create", &params, &actor, None).unwrap();
    assert!(receive.recv_timeout(Duration::from_millis(50)).is_err());

    std::fs::write(
        care.folder().unwrap().join("filter.md"),
        "---\npriority: high\n---\nOutside",
    )
    .unwrap();
    std::fs::write(
        binding
            .team_root
            .as_ref()
            .unwrap()
            .join("content/schema/care.yaml"),
        "collection: care\nfolder: hq/data/care\nid: slug\nfields:\n  priority: {type: text}\n",
    )
    .unwrap();
    app.emit(crate::context_query::service::CHANGE_EVENT, ())
        .unwrap();
    let outside = next(&care_key, "outside");
    assert_eq!(outside["upserts"][0]["preview"], "Outside");
    assert_eq!(outside["upserts"][0]["fields"]["priority"], "high");
    app.emit(crate::context_query::service::CHANGE_EVENT, ())
        .unwrap();
    assert!(receive.recv_timeout(Duration::from_millis(50)).is_err());

    let notes = binding.resolve("notes").unwrap();
    let note = notes
        .create(None, &[], "Original", &actor, Some("agent-create"))
        .unwrap();
    let agent_delta = next(&notes_key, "create");
    assert_eq!(agent_delta["requestId"], "agent-create");
    assert_eq!(agent_delta["actor"], json!(actor));
    let native = loop {
        let e = legacy.recv_timeout(Duration::from_secs(3)).unwrap();
        if e["id"] == note.record.id {
            break e;
        }
    };
    assert_eq!(native["orgSlug"], "acme/ctx");
    assert_eq!(native["source"], "records");
    notes
        .write(
            &note.record.id,
            &BodyEdit::Replace("Human edit".into()),
            &[],
            &Actor::human(),
            None,
        )
        .unwrap();
    let written = next(&notes_key, "write")["upserts"][0].clone();
    let human_native = loop {
        let event = legacy.recv_timeout(Duration::from_secs(3)).unwrap();
        if event["kind"] == "write" && event["id"] == note.record.id {
            break event;
        }
    };
    assert_eq!(human_native["source"], "records");
    assert_eq!(human_native["actor"]["kind"], "human");
    // Seeding another Notes store while this view is registered must not re-enter its lock.
    let other = binding.private_root.parent().unwrap().join("other");
    std::fs::create_dir_all(&other).unwrap();
    super::notes::ensure_prompts_seeded(&other);
    history::flush_human(&notes.location().unwrap()).unwrap();
    // The flush can commit seeded notes too; select the edited record by id.
    let mut committed = loop {
        let delta = next(&notes_key, "commit");
        if let Some(row) = delta["upserts"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"].as_str() == Some(note.record.id.as_str()))
        {
            break row.clone();
        }
    };
    assert_ne!(committed["headCommit"], written["headCommit"]);
    committed["headCommit"] = written["headCommit"].clone();
    assert_eq!(committed, written);
}

#[test]
fn cp2_record_deltas_update_pagination_cursors() {
    let mut topics = TopicRegistry::default();
    let key = "records:team:acme/ctx/family:care";
    let mut rows = (0..200)
        .map(|i| json!({"id":format!("{i:04}"),"order":i}))
        .collect::<Vec<_>>();
    topics
        .replace_records(key, rows.clone(), None, None, None)
        .unwrap();
    assert!(topics
        .subscribe_window("cursor", "records", key, None, None)
        .unwrap()
        .cursor
        .is_none());
    rows.push(json!({"id":"last","order":200}));
    let changes = topics.replace_records(key, rows, None, None, None).unwrap();
    let delivered = topics.deliver(&changes);
    assert_eq!(delivered[0].1.cursor, Some(Some("records:next".into())));
    assert_eq!(
        topics
            .page("cursor", "records:next")
            .unwrap()
            .snapshot
            .len(),
        1
    );
    let moved = topics.move_window("cursor", [200, 201]).unwrap();
    assert_eq!(moved.cursor, Some(None));
    assert_eq!(
        topics.move_window("cursor", [0, 200]).unwrap().cursor,
        Some(Some("records:next".into()))
    );
}

#[test]
fn cp2_previews_match_the_native_notes_summary() {
    let body = "# Plan\n- [ ] Call the bank [@Jimmy](cs:agent:jimmy%23one)\n```js\nconst x = 1\n```\n> quoted **bold** [link](http://x)\n1. fifth line\n";
    let (preview, refs) = projection::summary(body);
    assert_eq!(preview, "Plan · Call the bank · js · const x = 1");
    assert_eq!(refs, vec![json!({"handle":"jimmy#one","name":"Jimmy"})]);
    let (preview, refs) = projection::summary(
        "---\n* [x]\u{a0}done _it_\n\n[@](cs:agent:a) [@B](cs:agent:a) [@C](cs:agent:%E0%A4%A)\n",
    );
    assert_eq!(preview, "done it");
    assert_eq!(refs, vec![json!({"handle":"a","name":"a"})]);
    let (preview, _) = projection::summary(&"a".repeat(300));
    assert_eq!(preview.chars().count(), 240);
    assert_eq!(projection::summary(""), (String::new(), vec![]));
}

/// The crate's mock app on the inheritance fixture, ready for `records_call` and
/// `records_prepare_view`.
fn records_app() -> AppFixture {
    let f = AppFixture::new();
    f.app.manage(crate::live_hub::LiveHub::default());
    f.app.manage(projection::Views::default());
    f
}
/// Declares `name` in `root` with its folder and one row.
fn declare(root: &Path, name: &str, folder: &str, id: &str, title: &str) {
    for (path, text) in [
        (
            root.join(format!("content/schema/{name}.yaml")),
            format!("collection: {name}\nfolder: {folder}\nid: slug\n"),
        ),
        (
            root.join(format!("{folder}/{id}.md")),
            format!("# {title}\n"),
        ),
    ] {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
}
/// The fixture's `parent` team page: a team-only `x` that `parent/config/sharing.yml` does
/// not share with `child`, and a private-only `y`, one row in each.
fn parent_page(f: &AppFixture) -> Binding {
    let binding = Binding::from_context(
        &f.fixture.home,
        &crate::domain::Principal::from(1u64),
        "acme/ctx",
        Some("parent"),
    )
    .unwrap();
    assert_eq!(
        binding.team_root.as_deref(),
        Some(f.fixture.root.join("parent").as_path())
    );
    declare(
        &f.fixture.root.join("parent"),
        "x",
        "content/x",
        "team-x-row",
        "TEAM-X-ROW",
    );
    declare(&binding.private_root, "y", "y", "own-y-row", "OWN-Y-ROW");
    binding
}
/// Mints a frame on `team`'s content into the app's store and binds its records the way
/// mint does: to the scope `for_page` gives the frame at mint.
fn mint_on(
    f: &AppFixture,
    binding: &Binding,
    slot: &str,
    team: &str,
    keep: Option<&[&str]>,
) -> FrameRecord {
    let frames = f.app.state::<Arc<FrameStore>>();
    let source = if slot == "message" { "message" } else { "team" };
    let content = f.fixture.path(team, "content").display().to_string();
    let frame = mint_in(
        &frames,
        binding.clone(),
        slot,
        source,
        Preset::Open,
        &content,
        keep,
    );
    let scope =
        crate::context_repo::caller_scope::for_page(f.app.handle(), None, Some(&frame.frame_id))
            .unwrap();
    frames
        .bind_records(&frame.frame_id, binding.clone().for_caller(scope))
        .unwrap()
}
fn reader(f: &AppFixture, frame: &FrameRecord) -> String {
    match crate::context_repo::caller_scope::for_page(f.app.handle(), None, Some(&frame.frame_id))
        .unwrap()
    {
        CallerScope::Team(view) => view.reader_team().to_owned(),
        other => panic!("{other:?} is not a team view"),
    }
}
fn call(
    f: &AppFixture,
    frame: &FrameRecord,
    operation: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::block_on(super::commands::records_call(
        f.app.handle().clone(),
        frame.frame_id.clone(),
        operation.into(),
        args,
    ))
}
fn prepare_view(f: &AppFixture, frame: &FrameRecord, collection: &str) -> Result<String, String> {
    tauri::async_runtime::block_on(super::commands::records_prepare_view(
        f.app.handle().clone(),
        frame.frame_id.clone(),
        collection.into(),
    ))
}

/// A name declared in both roots under a team page, on a frame holding only
/// `records:read:own`: admission admits it on the private fallback, and the action, which
/// resolves under the same scope, sees both roots and refuses the name. Not reachable as framed.
#[test]
fn cp2_both_roots_collection_is_refused_for_own_only_frame_under_team_view() {
    let f = records_app();
    let binding = parent_page(&f);
    declare(&binding.private_root, "x", "x", "own-x-row", "OWN-X-ROW");
    let frame = mint_on(
        &f,
        &binding,
        "right-pane",
        "parent",
        Some(&["records:read:own"]),
    );
    assert_eq!(frame.grant.slot, "right-pane");
    assert_eq!(frame.kind, FrameCallerKind::Team);
    assert!(!frame.policy.team_safe);
    assert_eq!(frame.effective_grant, vec!["records:read:own"]);
    assert_eq!(reader(&f, &frame), "parent");
    let stored = frame.records_binding.as_ref().unwrap();
    assert!(stored
        .caller
        .allows(&binding.private_root.join("content/schema/x.yaml")));
    assert!(stored
        .resolve("x")
        .err()
        .unwrap()
        .contains("ambiguous collection"));
    let x = json!({"collection":"x"});
    assert!(crate::verbs::check_frame_capability(&frame, "records.list", &x).is_ok());
    let listed = call(&f, &frame, "list", x);
    let prepared = prepare_view(&f, &frame, "x");
    for out in [format!("{listed:?}"), format!("{prepared:?}")] {
        assert!(out.contains("ambiguous collection"), "{out}");
        assert!(
            !out.contains("team-x-row") && !out.contains("TEAM-X-ROW"),
            "{out}"
        );
    }
}

/// A child frame's binding is scoped at mint, before `link_child` points it at its parent,
/// so admission resolves under the child's view (where the parent's unshared `x` is unknown,
/// and the name falls back to `records:read:own`) while the action follows the parent's view,
/// which serves the team `x`. The served store decides the capability, so each is refused.
#[test]
fn cp2_child_frame_drift_cannot_serve_team_records_on_own_grant() {
    let f = records_app();
    let binding = parent_page(&f);
    let frames = f.app.state::<Arc<FrameStore>>();
    let parent = mint_on(&f, &binding, "right-pane", "parent", None);
    let child = |keep: &[&str]| {
        let minted = mint_on(&f, &binding, "message", "child", Some(keep));
        assert_eq!(reader(&f, &minted), "child");
        let linked = frames
            .link_child(&minted.frame_id, &parent.frame_id)
            .unwrap();
        assert_eq!(
            linked.parent_frame.as_deref(),
            Some(parent.frame_id.as_str())
        );
        assert_eq!(reader(&f, &linked), "parent");
        assert!(linked
            .records_binding
            .as_ref()
            .unwrap()
            .resolve("x")
            .err()
            .unwrap()
            .contains("unknown collection"));
        linked
    };
    let x = json!({"collection":"x"});
    let reads = child(&["records:read:own"]);
    assert_eq!(
        crate::verbs::builtin_registry()
            .get("records.list")
            .unwrap()
            .required_capability(&crate::verbs::Caller::from(&reads), &x),
        "records:read:own"
    );
    assert!(crate::verbs::check_frame_capability(&reads, "records.list", &x).is_ok());
    let id = json!({"collection":"x","id":"team-x-row"});
    let mut served = Vec::new();
    for (verb, args) in [
        ("list", x.clone()),
        ("read", id.clone()),
        ("search", json!({"collection":"x","query":"TEAM"})),
        ("history", id.clone()),
        (
            "readAt",
            json!({"collection":"x","id":"team-x-row","commit":"HEAD"}),
        ),
    ] {
        served.push((verb, format!("{:?}", call(&f, &reads, verb, args))));
    }
    served.push(("prepare", format!("{:?}", prepare_view(&f, &reads, "x"))));

    let folder = f.fixture.path("parent", "content/x");
    let before = std::fs::read_dir(&folder).unwrap().count();
    let writes = child(&["records:write:own"]);
    assert!(crate::verbs::check_frame_capability(&writes, "records.create", &x).is_ok());
    let created = call(
        &f,
        &writes,
        "create",
        json!({"collection":"x","id":"drift-write","body":"DRIFT"}),
    );
    served.push(("create", format!("{created:?}")));

    let not_refused = served
        .into_iter()
        .filter(|(verb, out)| {
            let needed = if *verb == "create" {
                "records:write:team"
            } else {
                "records:read:team"
            };
            *out != format!("{:?}", Err::<(), _>(format!("denied: grant ({needed})")))
        })
        .collect::<Vec<_>>();
    assert!(
        not_refused.is_empty(),
        "served past the frame's grant: {not_refused:#?}"
    );
    assert!(!folder.join("drift-write.md").exists());
    assert_eq!(std::fs::read_dir(&folder).unwrap().count(), before);
}

/// What the re-check keeps: a private-only collection is still served on `records:read:own`,
/// a `records:read:team` frame still reads a team-only collection, and `records.collections`
/// still lists exactly what each grant covers.
#[test]
fn cp2_served_scope_recheck_keeps_what_the_grant_covers() {
    let f = records_app();
    let binding = parent_page(&f);
    let own = mint_on(
        &f,
        &binding,
        "right-pane",
        "parent",
        Some(&["records:read:own"]),
    );
    let team = mint_on(
        &f,
        &binding,
        "right-pane",
        "parent",
        Some(&["records:read:team"]),
    );
    let listed = call(&f, &own, "list", json!({"collection":"y"})).unwrap();
    assert_eq!(listed["rows"][0]["id"], "own-y-row");
    assert!(prepare_view(&f, &own, "y").is_ok());
    let read = call(
        &f,
        &team,
        "read",
        json!({"collection":"x","id":"team-x-row"}),
    )
    .unwrap();
    assert!(read.to_string().contains("TEAM-X-ROW"));
    assert!(prepare_view(&f, &team, "x").is_ok());
    let names = |frame: &FrameRecord| -> Vec<String> {
        call(&f, frame, "collections", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["name"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(names(&own), ["notes", "bookmarks", "history", "y"]);
    assert_eq!(names(&team), ["x"]);
}
