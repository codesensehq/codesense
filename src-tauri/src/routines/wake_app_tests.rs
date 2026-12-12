// SPDX-License-Identifier: MIT
use super::*;
#[test]
fn a_stored_notice_goes_to_the_hub_alone_never_straight_to_the_inbox_readers() {
    use crate::live_hub::inbox_events::INBOX_EVENT;
    use std::sync::{Arc, Mutex};
    use tauri::Listener;
    let app = tauri::test::mock_builder()
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let heard = Arc::new(Mutex::new(Vec::new()));
    for channel in [
        INBOX_EVENT,
        crate::commands::agent_inbox::AGENT_INBOX_CHANGED_EVENT,
    ] {
        let heard = heard.clone();
        app.listen(channel, move |_| heard.lock().unwrap().push(channel));
    }
    let team = crate::commands::dashboard_launch::LaunchTeam {
        org: "acme".into(),
        team: "default".into(),
    };
    announce_stored(app.handle(), &team, 7);
    // Readers hear it from the hub once it has committed, never before it is there.
    assert_eq!(*heard.lock().unwrap(), [INBOX_EVENT]);
}

#[test]
fn threshold_and_pending_notices_reach_the_human_inbox_with_a_cap_destination() {
    use crate::routines::wake::NoticeKind;
    use crate::weft::inbox::{self, MessageKind, MessageOnClick, HUMAN};
    let dir = tempfile::tempdir().unwrap();
    let store = crate::weft::WeftStore::open(dir.path().join("weft.sqlite")).unwrap();
    for kind in [
        NoticeKind::SpendWarn,
        NoticeKind::SpendReached,
        NoticeKind::SpendPending,
    ] {
        let notice = WakeNotice {
            kind,
            run_id: String::new(),
            routine_key: "acme/api/backend/worker".into(),
            machine: "local".into(),
            session: String::new(),
            detail: "agent worker: spend $50, cap $50".into(),
        };
        let id = store_spend_notice(&store, &notice).unwrap();
        let message = inbox::inbox_get(&store, id).unwrap().unwrap();
        assert_eq!(message.to, HUMAN);
        assert_eq!(message.kind, Some(MessageKind::NeedsYou));
        assert_eq!(
            message.on_click,
            Some(MessageOnClick::GotoAgent {
                agent_id: "acme/api/backend/worker#cap".into()
            })
        );
    }
}
#[test]
fn a_routine_rate_notice_keeps_the_owner_inbox_and_routine_cap_destination() {
    use crate::weft::inbox::{self, MessageOnClick};
    let target = "acme/api/backend/worker#routine:acme/api/backend/daily";
    assert_eq!(
        notice_inbox(target, None),
        Some(("acme/api".into(), "backend".into()))
    );
    let dir = tempfile::tempdir().unwrap();
    let store = crate::weft::WeftStore::open(dir.path().join("weft.sqlite")).unwrap();
    let notice = WakeNotice {
        kind: crate::routines::wake::NoticeKind::SpendPending,
        run_id: String::new(),
        routine_key: target.into(),
        machine: "local".into(),
        session: String::new(),
        detail: "Model rate unknown-model: input $1.25/M awaits native acceptance".into(),
    };
    let id = store_spend_notice(&store, &notice).unwrap();
    assert_eq!(
        inbox::inbox_get(&store, id).unwrap().unwrap().on_click,
        Some(MessageOnClick::GotoAgent {
            agent_id: format!("{target}#cap")
        })
    );
}
