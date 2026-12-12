// SPDX-License-Identifier: MIT
use super::*;
use crate::dashboard_stream::frame::{FrameCallerKind, FrameGrant, FramePolicy, FrameStore};
use serde_json::json;

#[test]
fn all_registered_verbs_name_a_grantable_capability() {
    for verb in builtin_registry().all() {
        assert!(
            capabilities::known(&verb.grant) || verb.grant == capabilities::MCP_CALL_GRANT,
            "{} names unknown capability {:?}",
            verb.name,
            verb.grant
        );
    }
}

#[test]
fn setup_state_needs_the_machine_wide_read_not_the_team_safe_repo_read() {
    assert_eq!(
        builtin_registry().get("setupState").unwrap().grant,
        "machines:read"
    );
    let store = FrameStore::default();
    let mut record = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "board".into(),
            slot: "right-pane".into(),
            team: Some(crate::dashboard_stream::frame::FrameTeam {
                org: "acme".into(),
                team: "a".into(),
            }),
            scope: "team".into(),
        },
        "/ctx".into(),
        "/ctx/board.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    record.effective_grant = vec!["repo:read".into()];
    assert_eq!(
        Dispatcher::default().dispatch_frame(
            &record,
            "setupState",
            json!({}),
            &Policy::default(),
            0
        ),
        Decision::Deny {
            reason: "denied: grant".into()
        }
    );
    record.effective_grant = vec!["machines:read".into()];
    assert!(matches!(
        Dispatcher::default().dispatch_frame(
            &record,
            "setupState",
            json!({}),
            &Policy::default(),
            0
        ),
        Decision::Admit { .. }
    ));
}

#[test]
fn projection_admission_uses_the_topic_and_resolved_frame_view() {
    let store = FrameStore::default();
    let mut record = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "board".into(),
            slot: "right-pane".into(),
            team: Some(crate::dashboard_stream::frame::FrameTeam {
                org: "acme".into(),
                team: "a".into(),
            }),
            scope: "team".into(),
        },
        "/ctx".into(),
        "/ctx/board.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    record.effective_grant = vec!["sessions:read".into(), "inbox:read:team".into()];
    for verb in ["subscribe", "unsubscribe", "page"] {
        assert!(matches!(
            Dispatcher::default().dispatch_frame(
                &record,
                verb,
                json!({"topic":"sessions"}),
                &Policy::default(),
                0
            ),
            Decision::Admit { .. }
        ));
        assert!(matches!(
            Dispatcher::default().dispatch_frame(
                &record,
                verb,
                json!({"topic":"inbox"}),
                &Policy::default(),
                0
            ),
            Decision::Admit { .. }
        ));
        record.grant.scope = "open".into();
        assert_eq!(
            Dispatcher::default().dispatch_frame(
                &record,
                verb,
                json!({"topic":"inbox"}),
                &Policy::default(),
                0
            ),
            Decision::Deny {
                reason: "denied: grant".into()
            }
        );
        record.grant.scope = "team".into();
    }
}

#[test]
fn agent_list_actions_use_only_their_existing_frame_capability() {
    let store = FrameStore::default();
    let mut frame = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "agents".into(),
            slot: "dock".into(),
            team: None,
            scope: "team".into(),
        },
        "/ctx".into(),
        "/ctx/agents.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    for (verb, capability) in [
        ("moveWorkspace", "sessions:read"),
        ("launchUnder", "sessions:read"),
        ("openAgentInbox", "inbox:read:team"),
    ] {
        frame.effective_grant = vec![capability.into()];
        assert!(matches!(
            Dispatcher::default().dispatch_frame(&frame, verb, json!({}), &Policy::default(), 0),
            Decision::Admit { .. }
        ));
        frame.effective_grant.clear();
        assert_eq!(
            Dispatcher::default().dispatch_frame(&frame, verb, json!({}), &Policy::default(), 0),
            Decision::Deny {
                reason: "denied: grant".into()
            }
        );
    }
}

#[test]
fn open_frame_admits_registered_verbs_except_inbox_media_and_team_safe_denies_team_inbox() {
    let store = FrameStore::default();
    let mut record = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "board".into(),
            slot: "right-pane".into(),
            team: None,
            scope: "open".into(),
        },
        "/ctx".into(),
        "/ctx/board.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    for verb in builtin_registry().all() {
        if matches!(
            verb.name.as_str(),
            "loadMedia" | "gifSearch" | "gifProvider" | "gifPicked" | "openGifSettings"
        ) {
            assert!(matches!(
                Dispatcher::default().dispatch_frame(
                    &record,
                    &verb.name,
                    json!({}),
                    &Policy::default(),
                    0
                ),
                Decision::Deny { .. }
            ));
            continue;
        }
        // The `mcp.*` verbs ask for the grant of the server they name, which an open frame does not
        // hold by default; with no server they ask for one no frame holds
        // (`the_mcp_verbs_need_the_grant_of_the_server_they_name`).
        if matches!(verb.name.as_str(), "mcp.tools" | "mcp.call") {
            assert!(matches!(
                Dispatcher::default().dispatch_frame(
                    &record,
                    &verb.name,
                    json!({}),
                    &Policy::default(),
                    0
                ),
                Decision::Deny { .. }
            ));
            continue;
        }
        // A topic verb needs a string topic; sessions asks only for sessions:read.
        let args = if matches!(
            verb.name.as_str(),
            "setUiState" | "subscribe" | "unsubscribe" | "page"
        ) {
            json!({"topic":"sessions"})
        } else {
            json!({})
        };
        assert!(
            matches!(
                Dispatcher::default().dispatch_frame(
                    &record,
                    &verb.name,
                    args,
                    &Policy::default(),
                    0
                ),
                Decision::Admit { .. }
            ),
            "{}",
            verb.name
        );
    }
    let policy = Policy {
        preset: Preset::TeamSafe,
        ..Policy::default()
    };
    record.effective_grant = policy.effective_grant(
        "board",
        "right-pane",
        "team",
        &capabilities::full(),
        &capabilities::full(),
    );
    assert_eq!(
        Dispatcher::default().dispatch_frame(&record, "inboxRollup", json!({}), &policy, 0),
        Decision::Deny {
            reason: "denied: grant".into()
        }
    );
}

#[test]
fn effective_open_is_full_intersected_only_with_the_principal() {
    let policy = Policy::default();
    assert_eq!(
        policy.effective_grant("board", "dock", "team", &[], &capabilities::full()),
        capabilities::full()
    );
    assert_eq!(
        policy.effective_grant(
            "board",
            "right-pane",
            "message",
            &[],
            &["sessions:read".into()]
        ),
        vec!["sessions:read"]
    );
}

#[test]
fn effective_team_safe_and_explicit_overrides_use_the_same_vocabulary() {
    let mut policy: Policy = serde_json::from_value(json!({"preset":"team-safe","perDashboard":{"board":{"grant":["inbox:read:all-teams","sessions:read"]}}})).unwrap();
    let all = capabilities::full();
    let declared = all.clone();
    let team = policy.effective_grant("other", "right-pane", "team", &declared, &all);
    assert!(!team.contains(&"records:read:own".into()));
    assert!(!team.contains(&"inbox:read:all-teams".into()));
    assert!(team.contains(&"launch".into()));
    let dock = policy.effective_grant("other", "dock", "private", &declared, &all);
    assert!(!dock.contains(&"inbox:read:all-teams".into()));
    let widened = policy.effective_grant("board", "right-pane", "team", &[], &all);
    assert_eq!(widened, vec!["sessions:read", "inbox:read:all-teams"]);
    policy.preset = Preset::Open;
    assert_eq!(
        policy.effective_grant("board", "right-pane", "private", &declared, &all),
        widened
    );
    assert!(policy.effective_switches().private_install == false);
    policy.preset = Preset::TeamSafe;
    assert!(policy.effective_switches().private_install);
}

#[test]
fn stored_frame_grant_denies_before_budget_and_rejects_cross_team_reads() {
    let store = FrameStore::default();
    let mut record = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "board".into(),
            slot: "right-pane".into(),
            team: None,
            scope: "open".into(),
        },
        "/ctx".into(),
        "/ctx/board.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    record.kind = FrameCallerKind::Team;
    record.effective_grant = vec![];
    let mut dispatcher = Dispatcher::default();
    dispatcher.set_flushing(&record.frame_id, true);
    for _ in 0..12 {
        for verb in ["sendToSession", "sendPrompt"] {
            assert_eq!(
                dispatcher.dispatch_frame(&record, verb, json!({}), &Policy::default(), 0),
                Decision::Deny {
                    reason: "denied: grant".into()
                }
            );
        }
    }
    assert!(dispatcher.windows.is_empty());
    record.effective_grant = vec!["sessions:send".into()];
    assert!(matches!(
        dispatcher.dispatch_frame(
            &record,
            "sendPrompt",
            json!({"handle":"agent", "text":"hello"}),
            &Policy::default(),
            0
        ),
        Decision::Admit { .. }
    ));
    record.grant.scope = "message".into();
    record.effective_grant = capabilities::full()
        .into_iter()
        .filter(|cap| capabilities::scope_allows("message", cap))
        .collect();
    assert_eq!(
        Dispatcher::default().dispatch_frame(
            &record,
            "sendPrompt",
            json!({}),
            &Policy::default(),
            0
        ),
        Decision::Deny {
            reason: "denied: grant".into()
        }
    );
    assert_eq!(
        dispatcher.dispatch_frame(&record, "inboxRollup", json!({}), &Policy::default(), 0),
        Decision::Deny {
            reason: "denied: grant".into()
        }
    );
}

#[test]
fn inherited_updates_and_human_status_require_all_team_capability_for_the_resolved_target() {
    let store = FrameStore::default();
    let mut frame = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "parent-board".into(),
            slot: "right-pane".into(),
            team: Some(crate::dashboard_stream::frame::FrameTeam {
                org: "acme".into(),
                team: "parent".into(),
            }),
            scope: "team".into(),
        },
        "/ctx/child/content".into(),
        "/ctx/parent/panes/board.html".into(),
        "/ctx/parent/panes".into(),
        FramePolicy::default(),
        None,
    );
    let policy = Policy {
        preset: Preset::TeamSafe,
        ..Default::default()
    };
    for verb in ["updates", "humanStatus"] {
        frame.effective_grant = vec!["inbox:read:team".into()];
        assert_eq!(
            Dispatcher::default().dispatch_frame(
                &frame,
                verb,
                json!({"org":"acme", "team":"child"}),
                &policy,
                0
            ),
            Decision::Deny {
                reason: "denied: grant".into()
            }
        );
        assert!(matches!(
            Dispatcher::default().dispatch_frame(&frame, verb, json!({}), &policy, 0),
            Decision::Admit { .. }
        ));
        frame.effective_grant.push("inbox:read:all-teams".into());
        assert!(matches!(
            Dispatcher::default().dispatch_frame(
                &frame,
                verb,
                json!({"org":"acme", "team":"child"}),
                &policy,
                0
            ),
            Decision::Admit { .. }
        ));
    }
}

#[test]
fn a_team_workspace_open_needs_the_foreman_launch_grant_beside_launch() {
    let store = FrameStore::default();
    let mut record = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "board".into(),
            slot: "right-pane".into(),
            team: Some(crate::dashboard_stream::frame::FrameTeam {
                org: "acme".into(),
                team: "a".into(),
            }),
            scope: "team".into(),
        },
        "/ctx".into(),
        "/ctx/board.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    let team_workspace = json!({
        "target": {"kind": "team-workspace", "name": "foreman"},
        "agent": foreman_launch::FOREMAN_KEY,
    });
    let story = json!({"target":{"kind":"story","storyId":"S-1"}});
    // Every grantable capability, `launch` included, still refuses a team-workspace open.
    record.effective_grant = capabilities::full();
    assert_eq!(
        Dispatcher::default().dispatch_frame(
            &record,
            "openWorkspace",
            team_workspace.clone(),
            &Policy::default(),
            0
        ),
        Decision::Deny {
            reason: "denied: grant".into()
        }
    );
    assert!(!matches!(
        Dispatcher::default().dispatch_frame(
            &record,
            "openWorkspace",
            story.clone(),
            &Policy::default(),
            0
        ),
        Decision::Deny { .. }
    ));
    // The narrow grant admits it beside `launch`, and by itself admits no launch at all.
    record.effective_grant = vec![foreman_launch::CAPABILITY.into()];
    assert_eq!(
        Dispatcher::default().dispatch_frame(
            &record,
            "openWorkspace",
            team_workspace.clone(),
            &Policy::default(),
            0
        ),
        Decision::Deny {
            reason: "denied: grant".into()
        }
    );
    record.effective_grant = vec!["launch".into(), foreman_launch::CAPABILITY.into()];
    assert!(!matches!(
        Dispatcher::default().dispatch_frame(
            &record,
            "openWorkspace",
            team_workspace,
            &Policy::default(),
            0
        ),
        Decision::Deny { .. }
    ));
    record.effective_grant = vec![foreman_launch::CAPABILITY.into()];
    assert_eq!(
        Dispatcher::default().dispatch_frame(
            &record,
            "openWorkspace",
            story,
            &Policy::default(),
            0
        ),
        Decision::Deny {
            reason: "denied: grant".into()
        }
    );
}

#[test]
fn a_foreman_page_launches_only_the_foreman_and_its_guide() {
    let store = FrameStore::default();
    let mut record = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "foreman".into(),
            slot: "right-pane".into(),
            team: Some(crate::dashboard_stream::frame::FrameTeam {
                org: "acme".into(),
                team: "a".into(),
            }),
            scope: "team".into(),
        },
        "/ctx".into(),
        "/ctx/foreman.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    record.effective_grant = vec!["launch".into(), foreman_launch::CAPABILITY.into()];
    let open = |record: &crate::dashboard_stream::frame::FrameRecord, args: serde_json::Value| {
        Dispatcher::default().dispatch_frame(record, "openWorkspace", args, &Policy::default(), 0)
    };
    let target = json!({"kind":"team-workspace","name":"foreman"});
    for agent in [
        foreman_launch::FOREMAN_KEY,
        "guide-claude",
        "guide-codex",
        "guide-opencode",
    ] {
        assert!(!matches!(
            open(&record, json!({"target": target, "agent": agent})),
            Decision::Deny { .. }
        ));
    }
    let denied = Decision::Deny {
        reason: "denied: grant".into(),
    };
    // Another agent, a differently spelled one, and no agent at all (the team's default) are refused.
    for args in [
        json!({"target": target, "agent": "dev-worker-claude"}),
        json!({"target": target, "agent": "builtin/foreman-claude"}),
        // A bare Foreman id would run whatever a team or the personal space defines so.
        json!({"target": target, "agent": "foreman-claude"}),
        json!({"target": target}),
    ] {
        assert_eq!(open(&record, args), denied);
    }
}

/// The `group` and `groups` topics are the host's: `subscribe`, `page`, `unsubscribe` and
/// `setUiState` on them need a capability no grant can hold, so a frame is denied whatever it
/// holds, while every other topic keeps its result.
#[test]
fn a_frame_never_reaches_a_host_only_topic_and_other_topics_keep_their_result() {
    const VERBS: [&str; 4] = ["subscribe", "page", "unsubscribe", "setUiState"];
    let store = FrameStore::default();
    let mut frame = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "board".into(),
            slot: "right-pane".into(),
            team: None,
            scope: "private".into(),
        },
        "/ctx".into(),
        "/ctx/board.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    // The four verbs' own grant, and every grantable capability on top.
    for grant in [vec!["sessions:read".to_owned()], capabilities::full()] {
        frame.effective_grant = grant;
        for topic in crate::live_hub::projection::HOST_ONLY_TOPICS {
            for verb in VERBS {
                let args = json!({"topic": topic});
                assert_eq!(
                    check_frame_capability(&frame, verb, &args),
                    Err("denied: grant"),
                    "{verb} on {topic}"
                );
                assert!(matches!(
                    Dispatcher::default().dispatch_frame(&frame, verb, args, &Policy::default(), 0),
                    Decision::Deny { .. }
                ));
            }
        }
    }
    // What each other topic needed before: the topic verbs on `sessions` and on the topics
    // `required_capability` special-cases (setUiState asks only for its own grant on them).
    let special = ["files", "records", "pins", "inbox", "messageDelivery"];
    frame.effective_grant = vec!["sessions:read".to_owned()];
    for verb in VERBS {
        let args = json!({"topic": "sessions"});
        assert_eq!(
            check_frame_capability(&frame, verb, &args),
            Ok(()),
            "{verb}"
        );
        for topic in special {
            let args = json!({"topic": topic});
            let expected = if verb == "setUiState" {
                Ok(())
            } else {
                Err("denied: grant")
            };
            assert_eq!(
                check_frame_capability(&frame, verb, &args),
                expected,
                "{verb} on {topic}"
            );
        }
    }
    frame.effective_grant = capabilities::full();
    for verb in VERBS {
        for topic in std::iter::once("sessions").chain(special) {
            let args = json!({"topic": topic});
            assert_eq!(
                check_frame_capability(&frame, verb, &args),
                Ok(()),
                "{verb} on {topic}"
            );
        }
    }
}

/// No preset, declaration or override hands out the host-only capability, so only the host,
/// which never passes through frame admission, reads the two topics.
#[test]
fn the_host_only_capability_is_never_granted() {
    assert!(!capabilities::known(registry::HOST_ONLY));
    let declared = vec![registry::HOST_ONLY.to_owned()];
    for preset in [Preset::Open, Preset::TeamSafe] {
        let policy = Policy {
            preset,
            ..Policy::default()
        };
        let grant = policy.effective_grant("board", "right-pane", "private", &declared, &declared);
        assert!(!grant.iter().any(|g| g == registry::HOST_ONLY), "{grant:?}");
    }
}

fn mcp_grant(
    policy: &Policy,
    dashboard: &str,
    slot: &str,
    scope: &str,
    declared: &[&str],
) -> Vec<String> {
    let declared: Vec<String> = declared.iter().map(|s| (*s).to_owned()).collect();
    policy
        .effective_grant(dashboard, slot, scope, &declared, &capabilities::full())
        .into_iter()
        .filter(|g| g.starts_with(capabilities::MCP_CALL_PREFIX))
        .collect()
}

fn mcp_policy(preset: Preset, overrides: serde_json::Value) -> Policy {
    serde_json::from_value(json!({"preset": preset, "perDashboard": overrides})).unwrap()
}

/// Local tiles and private dashboards hold exactly the servers they declare, under either
/// preset; nothing grants the family wholesale.
#[test]
fn private_and_local_pages_hold_the_servers_they_declare() {
    for preset in [Preset::Open, Preset::TeamSafe] {
        let policy = mcp_policy(preset, json!({}));
        for scope in ["private", "built-in"] {
            assert_eq!(
                mcp_grant(
                    &policy,
                    "board",
                    "right-pane",
                    scope,
                    &[
                        "mcp:call:codesense",
                        "mcp:call:gmail",
                        "mcp:call:gmail",
                        "mcp:call:*"
                    ]
                ),
                vec!["mcp:call:codesense", "mcp:call:gmail"],
                "{preset:?} {scope}"
            );
            assert!(mcp_grant(&policy, "board", "right-pane", scope, &[]).is_empty());
        }
    }
}

/// Messages never hold it, by declaration or by override, under either preset.
#[test]
fn a_message_never_holds_mcp_call() {
    for preset in [Preset::Open, Preset::TeamSafe] {
        let policy = mcp_policy(
            preset,
            json!({"board": {"grant": ["mcp:call:gmail", "sessions:read"]}}),
        );
        for (slot, scope) in [
            ("message", "message"),
            ("message", "private"),
            ("right-pane", "message"),
        ] {
            for dashboard in ["board", "other"] {
                assert!(
                    mcp_grant(&policy, dashboard, slot, scope, &["mcp:call:gmail"]).is_empty(),
                    "{preset:?} {dashboard} {slot} {scope}"
                );
            }
        }
    }
}

/// Team content holds the servers it declares (the hub then limits it to their `read_tools`),
/// except in the dock, which follows the active team; the person's per-dashboard override
/// names the servers anywhere.
#[test]
fn team_content_holds_the_mcp_call_servers_it_declares() {
    for preset in [Preset::Open, Preset::TeamSafe] {
        let policy = mcp_policy(
            preset,
            json!({"board": {"grant": ["mcp:call:gmail", "sessions:read"]}}),
        );
        for slot in ["right-pane", "centre"] {
            assert_eq!(
                mcp_grant(&policy, "other", slot, "team", &["mcp:call:gmail"]),
                vec!["mcp:call:gmail"],
                "{preset:?} {slot}: declared"
            );
            assert!(
                mcp_grant(&policy, "other", slot, "team", &[]).is_empty(),
                "{preset:?} {slot}: undeclared"
            );
        }
        assert!(
            mcp_grant(&policy, "other", "dock", "team", &["mcp:call:gmail"]).is_empty(),
            "{preset:?} dock: declared"
        );
        for slot in ["right-pane", "centre", "dock"] {
            assert_eq!(
                mcp_grant(&policy, "board", slot, "team", &[]),
                vec!["mcp:call:gmail"],
                "{preset:?} {slot}: overridden"
            );
        }
        // The override replaces the declaration: it names the servers, not the page.
        assert_eq!(
            mcp_grant(&policy, "board", "right-pane", "team", &["mcp:call:other"]),
            vec!["mcp:call:gmail"]
        );
    }
    // An override that does not name the family grants none, even with it declared.
    let policy = mcp_policy(Preset::Open, json!({"board": {"grant": ["sessions:read"]}}));
    assert!(mcp_grant(&policy, "board", "right-pane", "team", &["mcp:call:gmail"]).is_empty());
}

/// The dock follows the active team, so a declaration does not reach it either.
#[test]
fn the_dock_does_not_take_mcp_call_from_a_declaration() {
    let policy = mcp_policy(Preset::TeamSafe, json!({}));
    assert!(mcp_grant(&policy, "other", "dock", "private", &["mcp:call:gmail"]).is_empty());
}

#[test]
fn the_scope_and_slot_ceilings_exclude_the_family_for_message_and_dock() {
    assert!(capabilities::scope_allows("private", "mcp:call:gmail"));
    assert!(capabilities::scope_allows("team", "mcp:call:gmail"));
    assert!(!capabilities::scope_allows("message", "mcp:call:codesense"));
    assert!(capabilities::slot_allows("right-pane", "mcp:call:gmail"));
    assert!(!capabilities::slot_allows("message", "mcp:call:gmail"));
    assert!(!capabilities::slot_allows("dock", "mcp:call:gmail"));
}

/// A page declares the family in its `codesense:capabilities` meta, and a malformed one is
/// refused at validation.
#[test]
fn a_page_can_declare_a_well_formed_mcp_call_capability() {
    let html = r#"<meta name="codesense:capabilities" content="sessions:read, mcp:call:gmail">"#;
    let declaration = crate::panes::DashboardDeclaration::from_html(html);
    assert_eq!(
        declaration.capabilities,
        vec!["sessions:read", "mcp:call:gmail"]
    );
    assert!(declaration.validate().is_ok());
    let bad = r#"<meta name="codesense:capabilities" content="mcp:call:*">"#;
    assert!(crate::panes::DashboardDeclaration::from_html(bad)
        .validate()
        .is_err());
}

/// `mcp.tools` and `mcp.call` ask for the grant of the server they name, and a missing or
/// malformed server asks for one no frame holds.
#[test]
fn the_mcp_verbs_need_the_grant_of_the_server_they_name() {
    let registry = builtin_registry();
    let store = FrameStore::default();
    let mut record = store.mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "human".into(),
            dashboard: "board".into(),
            slot: "right-pane".into(),
            team: None,
            scope: "open".into(),
        },
        "/ctx".into(),
        "/ctx/board.html".into(),
        "/ctx".into(),
        FramePolicy::default(),
        None,
    );
    let caller = Caller::from(&record);
    for verb in ["mcp.tools", "mcp.call"] {
        let spec = registry.get(verb).unwrap();
        assert_eq!(
            spec.required_capability(&caller, &json!({"server":"gmail","tool":"x"})),
            "mcp:call:gmail"
        );
        for args in [json!({}), json!({"server":7}), json!({"server":"Gm ail"})] {
            let needed = spec.required_capability(&caller, &args);
            assert!(!capabilities::known(&needed), "{verb} {args}: {needed}");
        }
        // Holding another server's grant, or the in-process one, is not enough.
        record.effective_grant = vec!["mcp:call:codesense".into(), "mcp:call:other".into()];
        assert_eq!(
            Dispatcher::default().dispatch_frame(
                &record,
                verb,
                json!({"server":"gmail","tool":"x"}),
                &Policy::default(),
                0
            ),
            Decision::Deny {
                reason: "denied: grant".into()
            }
        );
        record.effective_grant = vec!["mcp:call:gmail".into()];
        assert!(matches!(
            Dispatcher::default().dispatch_frame(
                &record,
                verb,
                json!({"server":"gmail","tool":"x"}),
                &Policy::default(),
                0
            ),
            Decision::Admit { .. }
        ));
    }
}
