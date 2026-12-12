// SPDX-License-Identifier: MIT
use super::*;
use serde_json::json;
#[test]
fn agent_list_actions_have_their_declared_contract() {
    let registry = Registry::default();
    for (name, class, grant, twin) in [
        (
            "moveWorkspace",
            Class::Prefs,
            "sessions:read",
            Some("reorder_workspace"),
        ),
        ("launchUnder", Class::Spawn, "sessions:read", None),
        ("openLauncher", Class::Spawn, "sessions:read", None),
        ("openRoutineDraft", Class::Spawn, "sessions:read", None),
        ("openAgentInbox", Class::Spawn, "inbox:read:team", None),
    ] {
        let spec = registry.get(name).expect(name);
        assert_eq!(registry.all().filter(|s| s.name == name).count(), 1);
        assert_eq!(spec.module, "agent");
        assert_eq!(spec.class, class);
        assert_eq!(spec.grant, grant);
        assert!(!spec.confirmable);
        assert!(spec.action);
        assert_eq!(spec.mcp_twin.as_deref(), twin);
        if twin.is_none() {
            assert!(spec.presentation_only_reason.is_some());
        }
    }
    let move_args = &registry.get("moveWorkspace").unwrap().args_schema;
    assert_eq!(move_args["required"], json!(["teamKey", "workspaceId"]));
    assert_eq!(
        move_args["oneOf"],
        json!([{"required":["before"]}, {"required":["after"]}])
    );
    for place in [json!({"before":"a"}), json!({"after":"a"})] {
        let mut args = json!({"teamKey":"acme:core","workspaceId":"b"});
        args.as_object_mut()
            .unwrap()
            .extend(place.as_object().unwrap().clone());
        assert!(jsonschema::is_valid(move_args, &args));
    }
    for args in [
        json!({"teamKey":"acme:core","workspaceId":"b"}),
        json!({"teamKey":"acme:core","workspaceId":"b","before":"a","after":"c"}),
    ] {
        assert!(!jsonschema::is_valid(move_args, &args));
    }
    assert_eq!(
        registry.get("gotoAgent").unwrap().args_schema["properties"]["preserveFocus"]["type"],
        "boolean"
    );
    for name in ["launchUnder", "openAgentInbox"] {
        assert_eq!(
            registry.get(name).unwrap().args_schema["required"],
            json!(["handle"])
        );
    }
}
fn caller(scope: &str) -> Caller {
    Caller {
        records_binding: None,
        kind: serde_json::from_value(json!(scope)).unwrap(),
        frame_id: "frame".into(),
        principal: "42".into(),
        dashboard: "Board".into(),
        slot: "center".into(),
        team: None,
        scope: scope.into(),
    }
}
#[test]
fn open_never_prompts_from_any_frame() {
    for scope in ["private", "builtin", "team", "message"] {
        let mut d = Dispatcher::default();
        for spec in Registry::default().all().filter(|s| s.confirmable) {
            let decision = d.dispatch(caller(scope), &spec.name, json!({}), &Policy::default(), 0);
            assert!(if spec.name == "loadMedia" {
                matches!(decision, Decision::Pending { .. })
            } else {
                matches!(decision, Decision::Admit { .. })
            });
            d = Dispatcher::default();
        }
    }
}
#[test]
fn pending_survives_caller_and_cancel_consumes_budget() {
    let mut d = Dispatcher::default();
    let mut p = Policy::default();
    p.switches.confirm_team_send_as_you = true;
    for _ in 0..10 {
        let Decision::Pending { confirm_id, .. } =
            d.dispatch(caller("team"), "sendToSession", json!({}), &p, 0)
        else {
            panic!("pending")
        };
        assert_eq!(
            d.dispatch(caller("team"), "sendToSession", json!({}), &p, 0),
            Decision::Deny {
                reason: "busy".into()
            }
        );
        assert!(d.answer(&confirm_id, false).is_ok());
    }
    assert_eq!(
        d.dispatch(caller("team"), "sendToSession", json!({}), &p, 0),
        Decision::Deny {
            reason: "denied: send budget".into()
        }
    );
}
#[test]
fn grant_precedes_budget_and_dialog() {
    let mut p = Policy::default();
    p.preset = Preset::TeamSafe;
    let mut d = Dispatcher::default();
    for _ in 0..11 {
        assert_eq!(
            d.dispatch(caller("message"), "stopSession", json!({}), &p, 0),
            Decision::Deny {
                reason: "denied: message frame".into()
            }
        );
    }
    assert!(d.pending.is_empty());
    assert!(d.windows.is_empty());
}
#[test]
fn failed_write_refunds_only_its_frame() {
    let mut d = Dispatcher::default();
    let p = Policy::default();
    for _ in 0..15 {
        let Decision::Admit { call_id } =
            d.dispatch(caller("private"), "setStatus", json!({}), &p, 0)
        else {
            panic!("admit")
        };
        d.settle(&call_id, false, "denied: read-only").unwrap();
    }
    for _ in 0..10 {
        assert!(matches!(
            d.dispatch(caller("private"), "setStatus", json!({}), &p, 0),
            Decision::Admit { .. }
        ));
    }
    assert!(matches!(
        d.dispatch(caller("private"), "setStatus", json!({}), &p, 0),
        Decision::Deny { .. }
    ));
    let mut other = caller("private");
    other.frame_id = "other".into();
    assert!(matches!(
        d.dispatch(other, "setStatus", json!({}), &p, 0),
        Decision::Admit { .. }
    ));
    assert!(matches!(
        d.dispatch(caller("private"), "setStatus", json!({}), &p, 10_000),
        Decision::Admit { .. }
    ));
}
#[test]
fn policy_switches_overrides_and_prompt_once() {
    let registry = Registry::default();
    let stop = registry.get("stopSession").unwrap();
    let send = registry.get("sendAsHuman").unwrap();
    let mut p = Policy::default();
    p.switches.confirm_message_destructive = true;
    assert_eq!(p.confirm(&caller("message"), stop), Confirm::Prompt);
    assert_eq!(p.confirm(&caller("team"), stop), Confirm::Never);
    p.switches.confirm_team_send_as_you = true;
    assert_eq!(p.confirm(&caller("team"), send), Confirm::Prompt);
    p.per_dashboard
        .entry("Board".into())
        .or_default()
        .insert("stopSession".into(), Confirm::Never);
    assert_eq!(p.confirm(&caller("message"), stop), Confirm::Never);
    p.per_dashboard
        .get_mut("Board")
        .unwrap()
        .insert("stopSession".into(), Confirm::PromptOnce);
    assert_eq!(p.confirm(&caller("private"), stop), Confirm::PromptOnce);
    assert_eq!(p.confirm(&caller("team"), stop), Confirm::Prompt);
    p.preset = Preset::TeamSafe;
    assert!(p.effective_switches().confirm_message_destructive);
    assert!(p.effective_switches().confirm_team_send_as_you);
}
#[test]
fn files_delete_and_move_are_open_by_default_and_confirm_gateable_per_dashboard() {
    let registry = Registry::default();
    for name in ["files.delete", "files.move"] {
        let spec = registry.get(name).unwrap();
        let mut p = Policy::default();
        for kind in ["team", "private", "builtin", "message"] {
            assert_eq!(
                p.confirm(&caller(kind), spec),
                Confirm::Never,
                "{name} {kind}"
            );
        }
        p.per_dashboard
            .entry("Board".into())
            .or_default()
            .insert(name.into(), Confirm::Prompt);
        assert_eq!(p.confirm(&caller("team"), spec), Confirm::Prompt, "{name}");
        assert_eq!(
            p.confirm(&caller("private"), spec),
            Confirm::Prompt,
            "{name}"
        );
        // A setting for one dashboard never reaches another dashboard's frame,
        // such as the native files tree.
        let mut tree = caller("builtin");
        tree.dashboard = "files-tree".into();
        assert_eq!(p.confirm(&tree, spec), Confirm::Never, "{name} native tree");
    }
}
#[test]
fn declined_files_delete_is_refused_and_never_admitted() {
    let mut p = Policy::default();
    p.per_dashboard
        .entry("Board".into())
        .or_default()
        .insert("files.delete".into(), Confirm::Prompt);
    let mut d = Dispatcher::default();
    let Decision::Pending { confirm_id, .. } = d.dispatch(
        caller("team"),
        "files.delete",
        json!({"path":"stories/a.md"}),
        &p,
        0,
    ) else {
        panic!("must prompt")
    };
    let saved = d.answer(&confirm_id, false).unwrap();
    assert_eq!(saved.verb, "files.delete");
    // A declined call is dropped: it cannot be settled or answered again, so
    // the host never runs the delete.
    assert!(d.settle(&saved.call_id, true, "confirmed").is_err());
    assert!(d.answer(&confirm_id, true).is_err());
}
#[test]
fn emit_registry() {
    let specs: Vec<_> = Registry::default().all().cloned().collect();
    let json = serde_json::to_string_pretty(&specs).unwrap() + "\n";
    if let Ok(path) = std::env::var("VERB_REGISTRY_OUTPUT") {
        std::fs::write(path, &json).unwrap();
    } else {
        assert_eq!(
            json,
            include_str!("registry.generated.json"),
            "run pnpm gen:verbs"
        );
    }
}
#[test]
fn registration_has_module_and_parity_explanation() {
    let r = Registry::default();
    for spec in r.all() {
        assert!(spec.mcp_twin.is_some() || spec.presentation_only_reason.is_some());
        assert!([
            "agent",
            "sessions",
            "inbox",
            "records",
            "processes",
            "commands",
            "files",
            "mcp",
            "app"
        ]
        .contains(&spec.module.as_str()));
    }
    for name in ["agents", "gotoAgent", "runPrompt", "sessionUsage"] {
        assert_eq!(r.get(name).unwrap().module, "agent");
    }
    let mut registry = Registry::default();
    let mut fixture = registry.get("sessions").unwrap().clone();
    fixture.name = "sessions.fixture".into();
    registry.register("sessions", fixture);
    assert_eq!(
        registry.get("sessions.fixture").unwrap().grant,
        "sessions:read"
    );
}

#[test]
fn session_text_verbs_are_presentation_only_session_reads() {
    let registry = Registry::default();
    for name in ["sessions.watchText", "sessions.unwatchText"] {
        let verb = registry.get(name).expect(name);
        assert_eq!(verb.module, "sessions", "{name}");
        assert_eq!(
            (verb.class, verb.grant.as_str()),
            (Class::Read, "sessions:read"),
            "{name}"
        );
        assert!(verb.mcp_twin.is_none() && verb.presentation_only_reason.is_some());
        assert_eq!(
            verb.args_schema["required"],
            serde_json::json!(["sessionId"])
        );
    }
}

#[test]
fn send_prompt_uses_typed_send_policy_and_shared_budget() {
    let registry = Registry::default();
    let spec = registry.get("sendPrompt").unwrap();
    assert_eq!(spec.module, "agent");
    assert_eq!(spec.class, Class::Send);
    assert_eq!(spec.grant, "sessions:send");
    assert!(spec.confirmable && spec.audited && spec.action);
    assert!(spec.mcp_twin.is_none());
    assert_eq!(spec.presentation_only_reason.as_deref(), Some("Agents prompt running agents with send_to_session; this is the person's typed send from a page."));
    assert_eq!(spec.args_schema["required"], json!(["handle", "text"]));
    assert_eq!(spec.args_schema["properties"]["submit"]["type"], "boolean");
    assert!(super::policy::send_as_you("sendPrompt"));
    assert!(!super::capabilities::scope_allows("message", &spec.grant));
    let mut policy = Policy::default();
    assert_eq!(policy.confirm(&caller("team"), spec), Confirm::Never);
    policy.switches.confirm_team_send_as_you = true;
    assert_eq!(policy.confirm(&caller("team"), spec), Confirm::Prompt);
    policy.preset = Preset::TeamSafe;
    assert_eq!(policy.confirm(&caller("team"), spec), Confirm::Prompt);
    assert!(!policy.denied(&caller("team"), spec));

    let mut dispatcher = Dispatcher::default();
    for index in 0..10 {
        assert!(matches!(
            dispatcher.dispatch(
                caller("private"),
                if index % 2 == 0 {
                    "sendPrompt"
                } else {
                    "sendToSession"
                },
                json!({"handle":"agent", "text":"hello"}),
                &Policy::default(),
                0
            ),
            Decision::Admit { .. }
        ));
    }
    assert_eq!(
        dispatcher.dispatch(
            caller("private"),
            "sendPrompt",
            json!({}),
            &Policy::default(),
            0
        ),
        Decision::Deny {
            reason: "denied: send budget".into()
        }
    );
}
#[test]
fn contract_and_registry_cover_the_same_surface() {
    use crate::mcp::live_data_authoring::{ACTION_VERB_DOCS, READ_VERBS};
    let registry = Registry::default();
    let actions: std::collections::BTreeSet<_> = registry
        .all()
        .filter(|s| s.action)
        .map(|s| s.name.as_str())
        .collect();
    assert_eq!(actions, ACTION_VERB_DOCS.iter().map(|s| s.verb).collect());
    let reads: std::collections::BTreeSet<_> = registry
        .all()
        .filter(|s| !s.action)
        .map(|s| s.name.as_str())
        .collect();
    assert_eq!(reads, READ_VERBS.iter().copied().collect());
}
#[test]
fn unchanged_rate_lanes_and_cap_free_spawn_rules() {
    let p = Policy::default();
    for (verb, args, limit) in [
        ("sendToSession", json!({}), 10),
        ("runPrompt", json!({}), 10),
        ("setPrefs", json!({}), 30),
        ("openTab", json!({}), 10),
        ("openFile", json!({}), 10),
        ("openWorkspace", json!({"target":{"kind":"dir"}}), 10),
    ] {
        let mut d = Dispatcher::default();
        for _ in 0..limit {
            assert!(matches!(
                d.dispatch(caller("private"), verb, args.clone(), &p, 0),
                Decision::Admit { .. }
            ));
        }
        assert!(matches!(
            d.dispatch(caller("private"), verb, args.clone(), &p, 0),
            Decision::Deny { .. }
        ));
        assert!(matches!(
            d.dispatch(caller("private"), verb, args, &p, 10_000),
            Decision::Admit { .. }
        ));
    }
    let mut d = Dispatcher::default();
    for _ in 0..40 {
        assert!(matches!(
            d.dispatch(
                caller("private"),
                "openWorkspace",
                json!({"storyId":"S"}),
                &p,
                0
            ),
            Decision::Admit { .. }
        ));
    }
}
#[test]
fn policy_changes_apply_on_next_dispatch_and_arguments_cannot_bypass() {
    let mut p = Policy::default();
    let mut d = Dispatcher::default();
    assert!(matches!(
        d.dispatch(caller("team"), "sendToSession", json!({}), &p, 0),
        Decision::Admit { .. }
    ));
    p.switches.confirm_team_send_as_you = true;
    let Decision::Pending { confirm_id, .. } = d.dispatch(
        caller("team"),
        "sendToSession",
        json!({"confirm":false,"skipConfirm":true}),
        &p,
        0,
    ) else {
        panic!("must prompt")
    };
    let saved = d.answer(&confirm_id, true).unwrap();
    assert_eq!(saved.verb, "sendToSession");
    assert_eq!(saved.caller.dashboard, "Board");
    d.settle(&saved.call_id, true, "confirmed").unwrap();
    p.per_dashboard
        .entry("Board".into())
        .or_default()
        .insert("sendToSession".into(), Confirm::Never);
    assert!(matches!(
        d.dispatch(caller("team"), "sendToSession", json!({}), &p, 0),
        Decision::Admit { .. }
    ));
}
#[test]
fn team_safe_prompts_follow_frame_kind_table() {
    let p = Policy {
        preset: Preset::TeamSafe,
        ..Policy::default()
    };
    let registry = Registry::default();
    for name in [
        "stopSession",
        "closeWorkspace",
        "closeTerminalTab",
        "sendToSession",
        "sendToWorkspaceTab",
        "sendAsHuman",
        "openWorkspace",
    ] {
        assert_eq!(
            p.confirm(&caller("team"), registry.get(name).unwrap()),
            Confirm::Prompt
        );
        assert_eq!(
            p.confirm(&caller("private"), registry.get(name).unwrap()),
            Confirm::Never
        );
        assert_eq!(
            p.confirm(&caller("builtin"), registry.get(name).unwrap()),
            Confirm::Never
        );
    }
    let mut d = Dispatcher::default();
    assert!(matches!(
        d.dispatch(
            caller("team"),
            "openWorkspace",
            json!({"target":{"kind":"dir"}}),
            &p,
            0
        ),
        Decision::Admit { .. }
    ));
    let contract = super::contract();
    assert_eq!(contract["presets"], json!(["open", "team-safe"]));
    assert_eq!(
        contract["confirmable"],
        serde_json::to_value(
            registry
                .all()
                .filter(|s| s.confirmable)
                .map(|s| s.name.clone())
                .collect::<Vec<_>>()
        )
        .unwrap()
    );
}

#[test]
fn a_headed_directory_agent_still_requires_launch_confirmation() {
    let mut d = Dispatcher::default();
    let p = Policy {
        preset: Preset::TeamSafe,
        ..Policy::default()
    };
    assert!(matches!(
        d.dispatch(
            caller("team"),
            "openWorkspace",
            json!({"target":{"kind":"dir","path":"/work","agent":"builtin/codex"}}),
            &p,
            0
        ),
        Decision::Pending { .. }
    ));
}

#[test]
fn audit_targets_preserve_verb_specific_labels_without_payload_text() {
    let mut caller = caller("team");
    caller.team = Some(CallerTeam {
        org: "acme/widgets-context".into(),
        team: "riverside".into(),
    });
    for (verb, args, expected) in [
        (
            "routeToContext",
            json!({"logicalName":"story.md"}),
            "story.md",
        ),
        ("draft", json!({"from":"source.md"}), "source.md"),
        ("getWorkspaceStatus", json!({"storyId":"S-1"}), "S-1"),
        ("setHumanStatus", json!({"status":"away"}), "away"),
        ("archive", json!({"messageIds":[1,2,3]}), "3 messages"),
        ("unarchive", json!({"messageIds":[1,2]}), "2 messages"),
        ("markRead", json!({"messageIds":[1]}), "1 messages"),
        (
            "setStatus",
            json!({"path":["a.md","b.md"],"status":"done"}),
            "2 docs",
        ),
        (
            "setStatus",
            json!({"path":"story.md","status":"done"}),
            "story.md",
        ),
        (
            "setField",
            json!({"path":"story.md","field":"status","value":"done"}),
            "story.md (status)",
        ),
        (
            "setField",
            json!({"path":"story.md","fields":{"priority":"p1","status":"done"}}),
            "story.md (priority, status)",
        ),
        (
            "openFile",
            json!({"path":"story.md","team":"backend"}),
            "backend · story.md",
        ),
        ("openWorkspace", json!({"storyId":"S-1"}), "S-1"),
        (
            "openWorkspace",
            json!({"target":{"kind":"story","storyId":"S-2"}}),
            "S-2",
        ),
        (
            "openWorkspace",
            json!({"target":{"kind":"branch","repo":"acme/app","branch":"feature"}}),
            "acme/app#feature",
        ),
        (
            "openWorkspace",
            json!({"target":{"kind":"dir","path":" /work/project "}}),
            "/work/project",
        ),
        (
            "openWorkspace",
            json!({"target":{"kind":"epic","team":"acme/widgets-context:riverside","epic":"epics/test"}}),
            "acme/widgets-context:riverside · epics/test",
        ),
        (
            "openWorkspace",
            json!({"target":{"kind":"epic","team":"acme/widgets-context:backend","epic":"epics/test"}}),
            "acme/widgets-context:backend · epics/test (another team)",
        ),
        ("openTab", json!({"workspaceId":"workspace"}), "workspace"),
        (
            "sendToWorkspaceTab",
            json!({"sessionId":"tab","mode":"prompt","text":"private payload"}),
            "prompt → tab",
        ),
        (
            "runPrompt",
            json!({"target":"session","prompt":"private payload"}),
            "session",
        ),
        (
            "sendToSession",
            json!({"target":"session","text":"private payload"}),
            "session",
        ),
        (
            "runSkill",
            json!({"skill":"review","args":["private payload"]}),
            "review",
        ),
        ("readWorkspace", json!({"path":"./story.md"}), "./story.md"),
        ("closeWorkspace", json!({"target":"workspace"}), "workspace"),
        ("stopSession", json!({"handle":"session"}), "session"),
        (
            "sendPrompt",
            json!({"handle":"agent#1", "text":"private payload"}),
            "agent#1",
        ),
        ("closeTerminalTab", json!({"handle":"tab"}), "tab"),
        (
            "sendAsHuman",
            json!({"to":"recipient","text":"private payload"}),
            "recipient",
        ),
        (
            "replyAsHuman",
            json!({"messageId":42,"text":"private payload"}),
            "message 42",
        ),
        ("openMessage", json!({"messageId":42}), "message 42"),
    ] {
        assert_eq!(
            super::dispatcher::action_target(&caller, verb, &args).as_deref(),
            Some(expected),
            "{verb}"
        );
    }
}

// Exercise a real capability mint/resolve followed by native admission. The
// record's caller kind is deliberately independent of its capability scope.
fn minted_frame_caller(message: bool, scope: &str) -> Caller {
    use crate::dashboard_stream::frame::{
        FrameGrant, FrameMessage, FramePolicy, FrameStore, FrameTeam,
    };
    let store = FrameStore::default();
    let record = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: if message { "reviewer" } else { "human" }.into(),
            dashboard: if message {
                "inbox-message://acme/team/7"
            } else {
                "/ctx/team/board.html"
            }
            .into(),
            slot: if message { "message" } else { "centre" }.into(),
            team: Some(FrameTeam {
                org: "acme".into(),
                team: "team".into(),
            }),
            scope: scope.into(),
        },
        "/ctx/team".into(),
        "/ctx/team/board.html".into(),
        "/ctx/team".into(),
        FramePolicy::default(),
        message.then(|| FrameMessage {
            org: "acme".into(),
            team: "team".into(),
            message_id: 7,
        }),
    );
    let grant = store.resolve(&record.origin, &record.token).unwrap();
    let mut caller = serde_json::to_value(&grant).unwrap();
    assert_eq!(
        caller.as_object().unwrap().len(),
        6,
        "FrameGrant remains six fields"
    );
    caller["kind"] = serde_json::to_value(&record).unwrap()["kind"].clone();
    serde_json::from_value(caller).unwrap()
}

#[test]
fn minted_message_kind_obeys_native_team_safe_with_open_or_restricted_capabilities() {
    let mut policy = Policy::default();
    policy.preset = Preset::TeamSafe;
    for scope in ["open", "team"] {
        for verb in ["sendAsHuman", "stopSession", "sendToSession"] {
            let caller = minted_frame_caller(true, scope);
            assert_eq!(caller.principal, "reviewer");
            assert_eq!(
                Dispatcher::default().dispatch(caller, verb, json!({}), &policy, 0),
                Decision::Deny {
                    reason: "denied: message frame".into()
                },
                "{scope} {verb}"
            );
        }
    }
}

#[test]
fn minted_team_kind_obeys_native_confirm_toggle_with_open_capabilities() {
    let mut policy = Policy::default();
    policy.switches.confirm_team_send_as_you = true;
    for verb in ["sendAsHuman", "sendToSession"] {
        assert!(
            matches!(
                Dispatcher::default().dispatch(
                    minted_frame_caller(false, "open"),
                    verb,
                    json!({}),
                    &policy,
                    0
                ),
                Decision::Pending {
                    allow_always: false,
                    ..
                }
            ),
            "{verb}"
        );
    }
}

#[test]
fn minted_open_capabilities_preserve_default_native_admission_for_every_caller_kind() {
    for message in [true, false] {
        for verb in ["sendAsHuman", "stopSession", "sendToSession"] {
            assert!(
                matches!(
                    Dispatcher::default().dispatch(
                        minted_frame_caller(message, "open"),
                        verb,
                        json!({}),
                        &Policy::default(),
                        0
                    ),
                    Decision::Admit { .. }
                ),
                "{message} {verb}"
            );
        }
    }
}

#[test]
fn inbox_paging_is_admitted_as_a_read_and_subscribe_describes_windows() {
    let registry = Registry::default();
    let page = registry
        .get("page")
        .expect("SDK cursor paging is registered");
    assert_eq!(page.class, Class::Read);
    assert!(!page.action && !page.confirmable && !page.audited);
    assert_eq!(page.args_schema["required"], json!(["topic", "cursor"]));
    for scope in ["private", "builtin", "team", "message"] {
        assert!(matches!(
            Dispatcher::default().dispatch(
                caller(scope),
                "page",
                json!({"topic":"inbox","cursor":"older"}),
                &Policy::default(),
                0
            ),
            Decision::Admit { .. }
        ));
    }
    let schema = &registry.get("subscribe").unwrap().args_schema;
    assert_eq!(schema["properties"]["window"]["minItems"], 2);
    assert_eq!(schema["properties"]["window"]["maxItems"], 2);
}

#[test]
fn flush_writes_skip_rate_budgets_but_return_to_normal_afterwards() {
    let mut dispatcher = Dispatcher::default();
    let policy = Policy::default();
    for _ in 0..30 {
        assert!(matches!(
            dispatcher.dispatch(caller("private"), "setPrefs", json!({}), &policy, 0),
            Decision::Admit { .. }
        ));
    }
    assert!(matches!(
        dispatcher.dispatch(caller("private"), "setPrefs", json!({}), &policy, 0),
        Decision::Deny { .. }
    ));
    dispatcher.set_flushing("frame", true);
    assert!(matches!(
        dispatcher.dispatch(caller("private"), "setPrefs", json!({}), &policy, 0),
        Decision::Admit { .. }
    ));
    dispatcher.set_flushing("frame", false);
    assert!(matches!(
        dispatcher.dispatch(caller("private"), "setPrefs", json!({}), &policy, 0),
        Decision::Deny { .. }
    ));
}

#[test]
fn frame_presentation_verbs_have_no_mcp_twin_and_use_native_admission() {
    let registry = Registry::default();
    let contract = crate::mcp::live_data_authoring::local_contract_payload();
    for name in ["showMenu", "showPopover", "focusOut", "focusTerminal"] {
        let spec = registry
            .get(name)
            .expect("registered frame presentation verb");
        assert!(spec.presentation_only_reason.is_some());
        assert!(spec.mcp_twin.is_none());
        assert_eq!(spec.grant, "sessions:read");
        let row = contract["sdk"]["verbs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["verb"] == name)
            .unwrap();
        assert!(row["presentationOnlyReason"].is_string());
        assert!(row["mcpTwin"].is_null());
        let mut dispatcher = Dispatcher::default();
        assert!(matches!(
            dispatcher.dispatch(caller("team"), name, json!({}), &Policy::default(), 0),
            Decision::Admit { .. }
        ));
    }
}
#[test]
fn can_paste_to_terminal_is_an_unaudited_read_of_the_paste_target() {
    let registry = Registry::default();
    let spec = registry.get("canPasteToTerminal").unwrap();
    assert_eq!(spec.module, "agent");
    assert_eq!(spec.class, Class::Read);
    assert_eq!(spec.grant, "sessions:read");
    assert!(!spec.action && !spec.confirmable && !spec.audited && spec.mcp_twin.is_none());
    assert!(spec.presentation_only_reason.is_some());
    assert_eq!(spec.result_schema, json!({"type":"boolean"}));
}
#[test]
fn commands_register_is_a_frame_scoped_presentation_verb() {
    let registry = Registry::default();
    let spec = registry.get("commands.register").unwrap();
    assert_eq!(spec.module, "commands");
    assert_eq!(spec.class, Class::Read);
    assert!(!spec.action && !spec.confirmable && spec.mcp_twin.is_none());
    assert!(spec
        .presentation_only_reason
        .as_deref()
        .unwrap()
        .starts_with("Frame-scoped declaration"));
    assert!(jsonschema::is_valid(
        &spec.args_schema,
        &json!({"ids":["archive"]})
    ));
    assert!(!jsonschema::is_valid(&spec.args_schema, &json!({})));
}

#[test]
fn menu_target_schema() {
    let registry = Registry::default();
    let schema = &registry.get("showMenu").unwrap().args_schema;
    let anchor = json!({"x":2,"y":3,"width":0,"height":0});
    for target in ["row", "text", "frame"] {
        assert!(jsonschema::is_valid(
            schema,
            &json!({"anchorRect":anchor,"target":target,"text":{"editable":true,"hasSelection":false,"hasText":true,"password":false}})
        ));
    }
    assert!(!jsonschema::is_valid(
        schema,
        &json!({"anchorRect":anchor,"target":"unknown"})
    ));
    assert!(!jsonschema::is_valid(
        schema,
        &json!({"anchorRect":anchor,"text":{"editable":"yes"}})
    ));
}

#[test]
fn mark_unread_has_the_metadata_contract_and_mcp_twin() {
    let registry = Registry::default();
    let verb = registry.get("markUnread").unwrap();
    assert_eq!(verb.class, Class::Metadata);
    assert_eq!(verb.mcp_twin.as_deref(), Some("mark_unread"));
    assert!(verb.inbox_target);
    assert!(!verb.confirmable);
    assert_eq!(verb.args_schema["required"], json!(["messageIds"]));
    assert_eq!(verb.result_schema["required"], json!(["marked"]));
}

#[test]
fn unarchive_has_the_archive_contract() {
    let registry = Registry::default();
    let (archive, verb) = (
        registry.get("archive").unwrap(),
        registry.get("unarchive").unwrap(),
    );
    assert_eq!(
        (verb.class, &verb.grant, verb.confirmable, verb.inbox_target),
        (
            archive.class,
            &archive.grant,
            archive.confirmable,
            archive.inbox_target
        )
    );
    assert_eq!(
        (verb.action, verb.audited),
        (archive.action, archive.audited)
    );
    assert!(verb.mcp_twin.is_none());
    assert_eq!(verb.args_schema["required"], json!(["messageIds"]));
    assert_eq!(verb.result_schema["required"], json!(["unarchived"]));
    assert!(jsonschema::is_valid(
        &verb.args_schema,
        &json!({"messageIds":[1,2],"restoreUnread":[2]})
    ));
    assert!(!jsonschema::is_valid(
        &verb.args_schema,
        &json!({"messageIds":[],"restoreUnread":[2]})
    ));
}

#[test]
fn media_load_is_a_team_bound_inbox_write_without_a_config_write_verb() {
    let registry = Registry::default();
    let verb = registry.get("loadMedia").unwrap();
    assert_eq!(verb.grant, "inbox:write");
    assert!(verb.action && verb.inbox_target);
    assert!(jsonschema::is_valid(
        &verb.args_schema,
        &json!({"messageId":1})
    ));
    assert!(!jsonschema::is_valid(&verb.args_schema, &json!({})));
    assert!(registry.get("setMediaConfig").is_none());
}

fn review_media_frame(
    kind: crate::dashboard_stream::frame::FrameCallerKind,
    inbox: bool,
) -> crate::dashboard_stream::frame::FrameRecord {
    use crate::dashboard_stream::frame::*;
    FrameStore::default().mint_with_grant(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "42".into(),
            dashboard: "inbox".into(),
            slot: "right-pane".into(),
            team: None,
            scope: "open".into(),
        },
        "/ctx".into(),
        "/ctx/inbox.html".into(),
        "/ctx".into(),
        FramePolicy {
            inbox_media: inbox,
            ..Default::default()
        },
        None,
        vec!["inbox:write".into()],
        kind,
    )
}
#[test]
fn review_01_message_frames_cannot_load_media() {
    let frame = review_media_frame(
        crate::dashboard_stream::frame::FrameCallerKind::Message,
        false,
    );
    assert!(matches!(
        Dispatcher::default().dispatch_frame(
            &frame,
            "loadMedia",
            json!({"messageId":1}),
            &Policy::default(),
            0
        ),
        Decision::Deny { .. }
    ));
}
#[test]
fn review_01_inbox_media_always_requires_host_confirmation() {
    let frame = review_media_frame(
        crate::dashboard_stream::frame::FrameCallerKind::Builtin,
        true,
    );
    let mut dispatcher = Dispatcher::default();
    let decision = dispatcher.dispatch_frame(
        &frame,
        "loadMedia",
        json!({"messageId":1}),
        &Policy::default(),
        0,
    );
    let Decision::Pending {
        confirm_id,
        allow_always,
    } = decision
    else {
        panic!("a real host confirmation is required: {decision:?}")
    };
    assert!(!allow_always);
    assert_eq!(
        dispatcher.answer(&confirm_id, true).unwrap().verb,
        "loadMedia"
    );
}

#[test]
fn open_diff_uses_existing_repo_read_and_typed_after_range_contract() {
    let registry = Registry::default();
    let spec = registry.get("openDiff").unwrap();
    assert_eq!(spec.grant, "repo:read");
    assert!(spec.audited && spec.action && !spec.confirmable);
    assert!(jsonschema::is_valid(
        &spec.args_schema,
        &json!({"repo":"acme/api","rev":"abcdef1","path":"a.rs","range":{"start":1,"end":2,"side":"after"}})
    ));
    assert!(!jsonschema::is_valid(
        &spec.args_schema,
        &json!({"repo":"acme/api","rev":"abcdef1","path":"a.rs","range":{"start":1,"end":2,"side":"before"}})
    ));
    for value in [
        json!({"status":"opened"}),
        json!({"status":"commitNotLocal","reason":"not local","fetchCommand":"git fetch origin abcdef1"}),
        json!({"status":"worktreeRemoved","reason":"removed"}),
        json!({"status":"refused","reason":"old side"}),
        json!({"status":"unavailable","reason":"not attached"}),
    ] {
        assert!(jsonschema::is_valid(&spec.result_schema, &value));
    }
}

#[test]
fn pin_verbs_are_team_bound_inbox_verbs_under_the_inbox_grants() {
    let registry = Registry::default();
    for (name, class, grant, twin) in [
        ("pins", Class::Read, "inbox:read:team", None),
        ("pin", Class::Metadata, "inbox:write", Some("pin")),
        ("unpin", Class::Metadata, "inbox:write", Some("pin")),
        ("restorePin", Class::Metadata, "inbox:write", Some("pin")),
        ("replacePin", Class::Metadata, "inbox:write", None),
        ("reorderPins", Class::Metadata, "inbox:write", None),
    ] {
        let verb = registry.get(name).expect(name);
        assert_eq!(verb.module, "inbox", "{name}");
        assert_eq!((verb.class, verb.grant.as_str()), (class, grant), "{name}");
        assert_eq!(verb.mcp_twin.as_deref(), twin, "{name}");
        assert!(
            twin.is_some() || verb.presentation_only_reason.is_some(),
            "{name}"
        );
        assert!(verb.inbox_target && !verb.confirmable, "{name}");
        let write = class != Class::Read;
        assert_eq!((verb.action, verb.audited), (write, write), "{name}");
        assert_eq!(verb.args_schema["required"][0], "agentId", "{name}");
        let ok = json!({"status":"pins","org":"acme","team":"core","agentId":"a","storyId":"","pins":[{"messageId":1,"position":0,"pinnedBy":"human","pinnedAtMs":1}],"outcome":"pinned"});
        assert!(jsonschema::is_valid(&verb.result_schema, &ok), "{name}");
        // `message` is optional on a pin; when present it is checked.
        let with_message = |message: serde_json::Value| {
            let mut pin = ok.clone();
            pin["pins"][0]["message"] = message;
            pin
        };
        assert!(
            jsonschema::is_valid(
                &verb.result_schema,
                &with_message(
                    json!({"from":"human","createdAtMs":1,"text":"hi","contentType":"markdown","summary":"s"})
                )
            ),
            "{name}"
        );
        assert!(
            !jsonschema::is_valid(
                &verb.result_schema,
                &with_message(json!({"from":"human","createdAtMs":1,"text":1}))
            ),
            "{name}"
        );
        assert!(
            !jsonschema::is_valid(
                &verb.result_schema,
                &with_message(json!({"from":"human","createdAtMs":1}))
            ),
            "{name}"
        );
        assert!(jsonschema::is_valid(
            &verb.result_schema,
            &json!({"status":"invalid","message":"no message 9"})
        ));
    }
    // Each is registered under the inbox namespace, and its flat name is the same verb: one
    // entry in every per-name table, so the alias the kit and pages call cannot drift.
    for name in PIN_VERBS {
        let flat = registry.get(name).expect(name);
        let spaced = registry
            .get(&format!("inbox.{name}"))
            .unwrap_or_else(|| panic!("inbox.{name}"));
        assert_eq!(table_name(&spaced.name), name);
        assert_eq!(
            serde_json::to_value(spaced).unwrap(),
            serde_json::to_value(VerbSpec {
                name: spaced.name.clone(),
                ..flat.clone()
            })
            .unwrap(),
            "{name}"
        );
    }
    assert_eq!(
        super::dispatcher::action_target(&caller("team"), "inbox.pin", &json!({"messageId":4}))
            .as_deref(),
        Some("message 4")
    );
    let pin = &registry.get("pin").unwrap().args_schema;
    assert!(jsonschema::is_valid(
        pin,
        &json!({"agentId":"a","storyId":"DEMO-1","messageId":4,"position":0})
    ));
    assert!(!jsonschema::is_valid(pin, &json!({"agentId":"a"})));
    assert!(!jsonschema::is_valid(
        pin,
        &json!({"agentId":"a","messageId":4,"position":-1})
    ));
    let reorder = &registry.get("reorderPins").unwrap().args_schema;
    assert!(jsonschema::is_valid(
        reorder,
        &json!({"agentId":"a","messageIds":[3,1]})
    ));
    assert!(!jsonschema::is_valid(
        reorder,
        &json!({"agentId":"a","messageIds":[0]})
    ));
    // A page subscribing to a thread's pins needs the inbox read grant, as the read does.
    let subscribe = registry.get("subscribe").unwrap();
    assert_eq!(
        subscribe.required_capability(&caller("team"), &json!({"topic":"pins"})),
        "inbox:read:team"
    );
    // Paging asks the same grant, not the broad `sessions:read` a plain topic page takes.
    let page = registry.get("page").unwrap();
    assert_eq!(
        page.required_capability(&caller("team"), &json!({"topic":"pins"})),
        "inbox:read:team"
    );
    // Delivery of the human's messages, and the needs-you set, take the inbox topic's read grant.
    for (scope, grant) in [
        ("team", "inbox:read:team"),
        ("private", "inbox:read:all-teams"),
    ] {
        for topic in ["messageDelivery", "needsYou"] {
            for verb in [subscribe, page] {
                assert_eq!(
                    verb.required_capability(&caller(scope), &json!({ "topic": topic })),
                    grant,
                    "{topic} {scope}"
                );
            }
        }
    }
    assert_eq!(
        super::dispatcher::action_target(
            &caller("team"),
            "reorderPins",
            &json!({"messageIds":[1,2]})
        )
        .as_deref(),
        Some("2 pins")
    );
}

fn human_media_args(verb: &str) -> serde_json::Value {
    let media = json!({"url":"https://media.giphy.com/media/g1/giphy.gif","alt":"A cat","provider":"giphy","providerId":"g1"});
    match verb {
        "sendAsHuman" => json!({"to":"H2","text":"","media":media}),
        _ => json!({"messageId":4,"text":"","media":media}),
    }
}

#[test]
fn human_media_refused_from_a_message_frame_and_a_team_dashboard() {
    use crate::dashboard_stream::frame::FrameCallerKind;
    let mut team_dashboard = review_media_frame(FrameCallerKind::Builtin, true);
    team_dashboard.grant.slot = "main".into();
    let frames = [
        review_media_frame(FrameCallerKind::Message, false),
        review_media_frame(FrameCallerKind::Message, true),
        review_media_frame(FrameCallerKind::Builtin, false),
        team_dashboard,
    ];
    for verb in ["sendAsHuman", "replyAsHuman"] {
        for frame in &frames {
            assert_eq!(
                Dispatcher::default().dispatch_frame(
                    frame,
                    verb,
                    human_media_args(verb),
                    &Policy::default(),
                    0
                ),
                Decision::Deny {
                    reason: "invalid: media requires the Inbox pane".into()
                },
                "{verb} {:?} slot={}",
                frame.kind,
                frame.grant.slot
            );
            // Text alone is not the pane's to gate.
            let mut text = human_media_args(verb);
            text["text"] = json!("hi");
            text.as_object_mut().unwrap().remove("media");
            assert!(
                !matches!(
                    Dispatcher::default().dispatch_frame(frame, verb, text.clone(), &Policy::default(), 0),
                    Decision::Deny { reason } if reason.contains("Inbox pane")
                ),
                "{verb} text"
            );
            text["media"] = serde_json::Value::Null;
            assert!(
                !matches!(
                    Dispatcher::default().dispatch_frame(frame, verb, text, &Policy::default(), 0),
                    Decision::Deny { reason } if reason.contains("Inbox pane")
                ),
                "{verb} null media"
            );
        }
    }
}

#[test]
fn human_media_allowed_from_the_inbox_pane() {
    let registry = Registry::default();
    for verb in ["sendAsHuman", "replyAsHuman"] {
        let spec = registry.get(verb).unwrap();
        let args = human_media_args(verb);
        assert!(jsonschema::is_valid(&spec.args_schema, &args), "{verb}");
        let mut no_alt = args.clone();
        no_alt["media"]["alt"] = json!("");
        let mut by_path = args.clone();
        by_path["media"] = json!({"path":"/tmp/cat.gif","alt":"A cat"});
        let mut bad_id = args.clone();
        bad_id["media"]["providerId"] = json!("no spaces");
        for refused in [no_alt, by_path, bad_id] {
            assert!(
                !jsonschema::is_valid(&spec.args_schema, &refused),
                "{verb} {refused}"
            );
        }
        let pane = review_media_frame(
            crate::dashboard_stream::frame::FrameCallerKind::Builtin,
            true,
        );
        let decision =
            Dispatcher::default().dispatch_frame(&pane, verb, args, &Policy::default(), 0);
        assert!(
            !matches!(&decision, Decision::Deny { .. }),
            "{verb}: {decision:?}"
        );
    }
    // postMessage keeps its own arguments.
    let post = registry.get("postMessage").unwrap();
    assert!(post.args_schema["properties"].get("media").is_none());
}

#[test]
fn gif_search_is_an_inbox_pane_only_inbox_write_with_no_prompt() {
    use crate::dashboard_stream::frame::FrameCallerKind;
    let registry = Registry::default();
    let verb = registry.get("gifSearch").unwrap();
    assert_eq!(verb.grant, "inbox:write");
    assert_eq!(verb.class, Class::Read);
    assert!(verb.inbox_target && verb.audited && !verb.confirmable);
    assert!(verb.mcp_twin.is_none() && verb.presentation_only_reason.is_some());
    for args in [json!({"query":"cat"}), json!({"ids":["g1"], "limit":3})] {
        assert!(jsonschema::is_valid(&verb.args_schema, &args), "{args}");
    }
    for args in [
        json!({"query":""}),
        json!({"query":"x".repeat(101)}),
        json!({"ids":["no spaces"]}),
        json!({"query":"cat","limit":11}),
    ] {
        assert!(!jsonschema::is_valid(&verb.args_schema, &args), "{args}");
    }
    let search = json!({"query":"cat"});
    // A message frame and a page other than the Inbox pane are refused.
    for (kind, inbox) in [
        (FrameCallerKind::Message, false),
        (FrameCallerKind::Message, true),
        (FrameCallerKind::Builtin, false),
    ] {
        assert_eq!(
            Dispatcher::default().dispatch_frame(
                &review_media_frame(kind, inbox),
                "gifSearch",
                search.clone(),
                &Policy::default(),
                0
            ),
            Decision::Deny {
                reason: "denied: gifSearch requires the Inbox pane".into()
            },
            "{kind:?} inbox={inbox}"
        );
    }
    let mut pane = review_media_frame(FrameCallerKind::Builtin, true);
    assert!(matches!(
        Dispatcher::default().dispatch_frame(
            &pane,
            "gifSearch",
            search.clone(),
            &Policy::default(),
            0
        ),
        Decision::Admit { .. }
    ));
    pane.effective_grant.clear();
    assert_eq!(
        Dispatcher::default().dispatch_frame(&pane, "gifSearch", search, &Policy::default(), 0),
        Decision::Deny {
            reason: "denied: grant".into()
        },
        "the pane still needs inbox:write"
    );
}

#[test]
fn only_the_inbox_pane_writes_the_gif_pickers_consent() {
    use crate::dashboard_stream::frame::FrameCallerKind;
    let frame = |kind, inbox| {
        let mut frame = review_media_frame(kind, inbox);
        frame.effective_grant.push("sessions:read".into());
        frame
    };
    let consent = json!({"topic":"ui:gif","patch":{"consent":{"giphy":true}}});
    for (kind, inbox) in [
        (FrameCallerKind::Message, false),
        (FrameCallerKind::Message, true),
        (FrameCallerKind::Builtin, false),
    ] {
        assert_eq!(
            Dispatcher::default().dispatch_frame(
                &frame(kind, inbox),
                "setUiState",
                consent.clone(),
                &Policy::default(),
                0
            ),
            Decision::Deny {
                reason: "denied: setUiState requires the Inbox pane".into()
            },
            "{kind:?} inbox={inbox}"
        );
    }
    let pane = frame(FrameCallerKind::Builtin, true);
    assert!(matches!(
        Dispatcher::default().dispatch_frame(&pane, "setUiState", consent, &Policy::default(), 0),
        Decision::Admit { .. }
    ));
    // A topic that is not a string is refused in the pane and out of it: the bridge would write ["ui:gif"] as ui:gif.
    let page = frame(FrameCallerKind::Builtin, false);
    for topic in [json!(["ui:gif"]), json!({"ui:gif": true}), json!(null)] {
        for who in [&pane, &page] {
            assert_eq!(
                Dispatcher::default().dispatch_frame(
                    who,
                    "setUiState",
                    json!({"topic":topic.clone(),"patch":{"consent":{"giphy":true}}}),
                    &Policy::default(),
                    0
                ),
                Decision::Deny {
                    reason: "invalid: setUiState topic must be a string".into()
                },
                "{topic}"
            );
        }
    }
    // Another page keeps its own UI state; only the ui:gif topic is the pane's.
    assert!(matches!(
        Dispatcher::default().dispatch_frame(
            &page,
            "setUiState",
            json!({"topic":"ui:right-pane","patch":{"tab":"inbox"}}),
            &Policy::default(),
            0
        ),
        Decision::Admit { .. }
    ));
    // A near miss is not the picker's topic: it meets no pane test, and its write goes to its own key.
    for topic in [" ui:gif", "UI:GIF", "ui:gif "] {
        assert!(
            matches!(
                Dispatcher::default().dispatch_frame(
                    &page,
                    "setUiState",
                    json!({"topic":topic,"patch":{"consent":{"giphy":true}}}),
                    &Policy::default(),
                    0
                ),
                Decision::Admit { .. }
            ),
            "{topic:?}"
        );
    }
}

#[test]
fn a_subscription_topic_must_be_a_string() {
    // The capability a topic needs compares it as a string: ["inbox"] would pass on sessions:read.
    let mut page = review_media_frame(
        crate::dashboard_stream::frame::FrameCallerKind::Builtin,
        false,
    );
    page.effective_grant.push("sessions:read".into());
    for verb in ["subscribe", "unsubscribe", "page"] {
        for topic in [
            json!(["inbox"]),
            json!(["pins"]),
            json!({"inbox": true}),
            json!(null),
        ] {
            assert_eq!(
                Dispatcher::default().dispatch_frame(
                    &page,
                    verb,
                    json!({"topic":topic.clone(),"cursor":"c1"}),
                    &Policy::default(),
                    0
                ),
                Decision::Deny {
                    reason: format!("invalid: {verb} topic must be a string")
                },
                "{verb} {topic}"
            );
        }
        assert!(
            matches!(
                Dispatcher::default().dispatch_frame(
                    &page,
                    verb,
                    json!({"topic":"sessions","cursor":"c1"}),
                    &Policy::default(),
                    0
                ),
                Decision::Admit { .. }
            ),
            "{verb} sessions"
        );
    }
}

/// The needs-you set carries Inbox cards' question text: a page without the inbox read grant
/// is refused it, as it is the inbox.
#[test]
fn the_needs_you_topic_needs_the_inbox_read_grant() {
    let mut page = review_media_frame(
        crate::dashboard_stream::frame::FrameCallerKind::Builtin,
        false,
    );
    page.effective_grant.push("sessions:read".into());
    let subscribe = |page: &crate::dashboard_stream::frame::FrameRecord| {
        Dispatcher::default().dispatch_frame(
            page,
            "subscribe",
            json!({"topic":"needsYou","cursor":"c1"}),
            &Policy::default(),
            0,
        )
    };
    assert_eq!(
        subscribe(&page),
        Decision::Deny {
            reason: "denied: grant".into()
        }
    );
    page.effective_grant.push("inbox:read:all-teams".into());
    assert!(matches!(subscribe(&page), Decision::Admit { .. }));
}

#[test]
fn gif_search_audit_names_the_query_length_never_the_text() {
    let caller = caller("builtin");
    let target =
        |args: serde_json::Value| super::dispatcher::action_target(&caller, "gifSearch", &args);
    assert_eq!(
        target(json!({"query":"secret plans"})).as_deref(),
        Some("query of 12 chars")
    );
    assert_eq!(target(json!({"ids":["a","b"]})).as_deref(), Some("2 ids"));
    assert_eq!(target(json!({})), None);
}

#[test]
fn gif_provider_is_an_inbox_pane_only_read_with_no_prompt() {
    use crate::dashboard_stream::frame::FrameCallerKind;
    let registry = Registry::default();
    let verb = registry.get("gifProvider").unwrap();
    assert_eq!(verb.grant, "inbox:write");
    assert_eq!(verb.class, Class::Read);
    assert!(verb.inbox_target && verb.audited && verb.action && !verb.confirmable);
    assert!(verb.mcp_twin.is_none() && verb.presentation_only_reason.is_some());
    for result in [
        json!({"status":"ok","provider":"klipy"}),
        json!({"status":"error","error":"mediaOff","message":"off"}),
        json!({"status":"error","error":"noProvider","message":"off"}),
    ] {
        assert!(
            jsonschema::is_valid(&verb.result_schema, &result),
            "{result}"
        );
    }
    for result in [
        json!({"status":"ok"}),
        json!({"status":"ok","provider":"tenor"}),
        json!({"status":"error","error":"invalidKey","message":"a key error is the search's"}),
    ] {
        assert!(
            !jsonschema::is_valid(&verb.result_schema, &result),
            "{result}"
        );
    }
    for (kind, inbox) in [
        (FrameCallerKind::Message, false),
        (FrameCallerKind::Message, true),
        (FrameCallerKind::Builtin, false),
    ] {
        assert_eq!(
            Dispatcher::default().dispatch_frame(
                &review_media_frame(kind, inbox),
                "gifProvider",
                json!({}),
                &Policy::default(),
                0
            ),
            Decision::Deny {
                reason: "denied: gifProvider requires the Inbox pane".into()
            },
            "{kind:?} inbox={inbox}"
        );
    }
    let mut pane = review_media_frame(FrameCallerKind::Builtin, true);
    assert!(matches!(
        Dispatcher::default().dispatch_frame(
            &pane,
            "gifProvider",
            json!({}),
            &Policy::default(),
            0
        ),
        Decision::Admit { .. }
    ));
    pane.effective_grant.clear();
    assert_eq!(
        Dispatcher::default().dispatch_frame(
            &pane,
            "gifProvider",
            json!({}),
            &Policy::default(),
            0
        ),
        Decision::Deny {
            reason: "denied: grant".into()
        },
        "the pane still needs inbox:write"
    );
}

#[test]
fn open_gif_settings_is_an_inbox_pane_only_read_with_no_args() {
    use crate::dashboard_stream::frame::FrameCallerKind;
    let registry = Registry::default();
    let verb = registry.get("openGifSettings").unwrap();
    assert_eq!(verb.grant, "inbox:write");
    assert_eq!(verb.class, Class::Read);
    assert!(!verb.inbox_target && verb.audited && verb.action && !verb.confirmable);
    assert!(verb.mcp_twin.is_none() && verb.presentation_only_reason.is_some());
    assert!(jsonschema::is_valid(&verb.args_schema, &json!({})));
    for args in [
        json!({"section":"general"}),
        json!({"org":"acme","team":"core"}),
        json!([]),
    ] {
        assert!(!jsonschema::is_valid(&verb.args_schema, &args), "{args}");
    }
    assert!(jsonschema::is_valid(
        &verb.result_schema,
        &json!({"opened":true})
    ));
    assert!(!jsonschema::is_valid(
        &verb.result_schema,
        &json!({"opened":false})
    ));
    for (kind, inbox) in [
        (FrameCallerKind::Message, false),
        (FrameCallerKind::Message, true),
        (FrameCallerKind::Builtin, false),
    ] {
        assert_eq!(
            Dispatcher::default().dispatch_frame(
                &review_media_frame(kind, inbox),
                "openGifSettings",
                json!({}),
                &Policy::default(),
                0
            ),
            Decision::Deny {
                reason: "denied: openGifSettings requires the Inbox pane".into()
            },
            "{kind:?} inbox={inbox}"
        );
    }
    assert!(matches!(
        Dispatcher::default().dispatch_frame(
            &review_media_frame(FrameCallerKind::Builtin, true),
            "openGifSettings",
            json!({}),
            &Policy::default(),
            0
        ),
        Decision::Admit { .. }
    ));
}

#[test]
fn gif_search_takes_the_provider_the_picker_asked_consent_for() {
    let registry = Registry::default();
    let verb = registry.get("gifSearch").unwrap();
    for provider in ["giphy", "klipy"] {
        let args = json!({"query":"cat","provider":provider});
        assert!(jsonschema::is_valid(&verb.args_schema, &args), "{args}");
    }
    let args = json!({"query":"cat","provider":"tenor"});
    assert!(!jsonschema::is_valid(&verb.args_schema, &args), "{args}");
}

#[test]
fn gif_picked_is_an_inbox_pane_only_metadata_write_audited_by_provider_and_id() {
    use crate::dashboard_stream::frame::FrameCallerKind;
    let registry = Registry::default();
    let verb = registry.get("gifPicked").unwrap();
    assert_eq!(verb.grant, "inbox:write");
    assert_eq!(verb.class, Class::Metadata);
    assert!(!verb.inbox_target && verb.audited && verb.action && !verb.confirmable);
    assert!(verb.mcp_twin.is_none() && verb.presentation_only_reason.is_some());
    let pick = json!({"provider":"giphy","id":"g1"});
    assert!(jsonschema::is_valid(&verb.args_schema, &pick));
    for args in [
        json!({"provider":"giphy"}),
        json!({"provider":"other","id":"g1"}),
        json!({"provider":"giphy","id":"no spaces"}),
    ] {
        assert!(!jsonschema::is_valid(&verb.args_schema, &args), "{args}");
    }
    for (kind, inbox) in [
        (FrameCallerKind::Message, false),
        (FrameCallerKind::Message, true),
        (FrameCallerKind::Builtin, false),
    ] {
        assert_eq!(
            Dispatcher::default().dispatch_frame(
                &review_media_frame(kind, inbox),
                "gifPicked",
                pick.clone(),
                &Policy::default(),
                0
            ),
            Decision::Deny {
                reason: "denied: gifPicked requires the Inbox pane".into()
            },
            "{kind:?} inbox={inbox}"
        );
    }
    let pane = review_media_frame(FrameCallerKind::Builtin, true);
    assert!(matches!(
        Dispatcher::default().dispatch_frame(
            &pane,
            "gifPicked",
            pick.clone(),
            &Policy::default(),
            0
        ),
        Decision::Admit { .. }
    ));
    let target = |args: serde_json::Value| {
        super::dispatcher::action_target(&caller("builtin"), "gifPicked", &args)
    };
    assert_eq!(target(pick).as_deref(), Some("giphy g1"));
    assert_eq!(target(json!({"provider":"giphy","id":"a b"})), None);
    assert_eq!(target(json!({"provider":"elsewhere","id":"g1"})), None);
}
