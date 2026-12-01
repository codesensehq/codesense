// SPDX-License-Identifier: MIT
use std::cell::RefCell;

use super::super::tests::{port, FakeHost};
use super::super::{inbox, note_to_human_with, note_to_session_with, HUMAN};
use super::*;

fn crashed(session: &str, crash: &str) -> CrashedSession {
    CrashedSession {
        handle: format!("dev-{session}"),
        session_id: session.to_string(),
        name: "dev".to_string(),
        launched_by: Some("H1".to_string()),
        team: None,
        crash_id: crash.to_string(),
        exit: Some(Exit {
            code: Some(1),
            signal: None,
            requested: false,
        }),
        reason: None,
    }
}

#[derive(Default)]
struct FakePort {
    crashed: Vec<CrashedSession>,
    refuse: RefCell<Option<String>>,
    calls: RefCell<usize>,
    notes: RefCell<Vec<(String, String, String)>>,
}

impl CrashNoticePort for FakePort {
    fn crashed(&self) -> Vec<CrashedSession> {
        self.crashed.clone()
    }

    fn note(
        &self,
        crashed: &CrashedSession,
        text: &str,
        extras: NoteExtras<'_>,
    ) -> Option<Result<(), String>> {
        *self.calls.borrow_mut() += 1;
        if let Some(refusal) = self.refuse.borrow().clone() {
            return Some(Err(refusal));
        }
        self.notes.borrow_mut().push((
            crashed.session_id.clone(),
            text.to_string(),
            extras.request_id.unwrap_or_default().to_string(),
        ));
        Some(Ok(()))
    }
}

#[test]
fn the_notice_says_who_exited_and_why() {
    let mut c = crashed("s1", "c1");
    assert_eq!(
        notice_text(&c),
        "dev exited with an error: Exited with code 1"
    );
    c.reason = Some("out of memory in pnpm test".into());
    assert_eq!(
        notice_text(&c),
        "dev exited with an error: Exited with code 1: out of memory in pnpm test"
    );
    c.exit = Some(Exit {
        code: None,
        signal: Some("9".into()),
        requested: false,
    });
    c.reason = None;
    assert_eq!(
        notice_text(&c),
        "dev exited with an error: Stopped by SIGKILL"
    );
    c.exit = None;
    assert_eq!(notice_text(&c), "dev exited with an error");
}

#[test]
fn one_request_id_per_crash() {
    assert_eq!(
        crash_request_id(&crashed("s1", "c1")),
        crash_request_id(&crashed("s1", "c1"))
    );
    assert_ne!(
        crash_request_id(&crashed("s1", "c1")),
        crash_request_id(&crashed("s1", "c2"))
    );
    assert_ne!(
        crash_request_id(&crashed("s1", "c1")),
        crash_request_id(&crashed("s2", "c1"))
    );
}

#[test]
fn a_crash_is_told_once_and_a_new_crash_again() {
    let sent = Mutex::default();
    let mut port = FakePort {
        crashed: vec![crashed("s1", "c1")],
        ..Default::default()
    };
    sweep_crashes(&port, &sent);
    sweep_crashes(&port, &sent);
    assert_eq!(port.notes.borrow().len(), 1);
    port.crashed = vec![crashed("s1", "c2")];
    sweep_crashes(&port, &sent);
    assert_eq!(port.notes.borrow().len(), 2);
    assert_eq!(
        port.notes.borrow()[0].1,
        "dev exited with an error: Exited with code 1"
    );
}

#[test]
fn a_failed_notice_retries_on_the_next_pass() {
    let sent = Mutex::default();
    let port = FakePort {
        crashed: vec![crashed("s1", "c1")],
        ..Default::default()
    };
    *port.refuse.borrow_mut() = Some("the team's inbox is unavailable".into());
    sweep_crashes(&port, &sent);
    assert!(port.notes.borrow().is_empty());
    *port.refuse.borrow_mut() = None;
    sweep_crashes(&port, &sent);
    assert_eq!(port.notes.borrow().len(), 1);
}

#[test]
fn an_agent_no_one_launched_gets_no_notice() {
    let sent = Mutex::default();
    let mut lone = crashed("s1", "c1");
    lone.launched_by = None;
    let port = FakePort {
        crashed: vec![lone],
        ..Default::default()
    };
    sweep_crashes(&port, &sent);
    assert!(port.notes.borrow().is_empty());
}

#[tokio::test]
async fn the_crash_notice_reaches_the_launching_lead_once_and_opens_the_crashed_session() {
    let fake = FakeHost::new();
    let host = port(&fake);
    let c = crashed("s1", "c1");
    let text = notice_text(&c);
    let request_id = crash_request_id(&c);
    let send = || async {
        note_to_session_with(&host, "S1", &text, &text, crash_extras(&c, &request_id))
            .await
            .unwrap()
    };
    let first = send().await;
    assert_eq!(send().await, first);
    let rows = fake.rows_in("default");
    let told: Vec<_> = rows.iter().filter(|row| row.text == text).collect();
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].from, "codesense");
    assert_eq!(told[0].to, "H1");
    assert_ne!(told[0].to, HUMAN);
    assert_eq!(told[0].kind, Some(inbox::MessageKind::NeedsYou));
    assert_eq!(
        told[0].on_click,
        Some(inbox::MessageOnClick::GotoAgent {
            agent_id: "s1".into()
        })
    );
}

#[test]
fn after_a_restart_a_crash_the_store_already_holds_is_told_and_not_retried() {
    let sent = Mutex::default();
    let port = FakePort {
        crashed: vec![crashed("s1", "c1")],
        ..Default::default()
    };
    *port.refuse.borrow_mut() = Some(format!("invalid: {}", inbox::REQUEST_REUSED));
    sweep_crashes(&port, &sent);
    sweep_crashes(&port, &sent);
    assert_eq!(*port.calls.borrow(), 1);
    assert!(sent
        .lock()
        .unwrap()
        .contains(&crash_request_id(&crashed("s1", "c1"))));
}

#[tokio::test]
async fn a_restart_that_finds_the_lead_gone_stores_no_second_notice_for_the_human() {
    let fake = FakeHost::new();
    let host = port(&fake);
    let c = crashed("s1", "c1");
    let text = notice_text(&c);
    let request_id = crash_request_id(&c);
    note_to_session_with(&host, "S1", &text, &text, crash_extras(&c, &request_id))
        .await
        .unwrap();
    // The app restarts and its lead has ended: the sweep now sends the same crash to the human.
    let team = (super::super::tests::ORG.to_string(), "default".to_string());
    let refusal = note_to_human_with(
        &host,
        Some(&team),
        &text,
        &text,
        crash_extras(&c, &request_id),
    )
    .await
    .unwrap_err();
    assert!(refusal.contains(inbox::REQUEST_REUSED), "{refusal}");
    let told = fake.rows_in("default");
    assert_eq!(told.iter().filter(|row| row.text == text).count(), 1);
}

#[test]
fn an_engine_stop_reads_in_words_not_its_token() {
    let snapshot: codesense_pty_core::activity::Snapshot = serde_json::from_value(serde_json::json!({
        "session":"s","identity":{"hostBootId":"b","sessionIncarnation":"p","invocationId":"i"},
        "revision":4,"turnGeneration":1,"provider":"codex","state":"crashed","observed":false,"limited":false,
        "reason":"engine_stopped","exit":{"code":null,"signal":null,"requested":false},"asks":[]
    }))
    .unwrap();
    let mut c = crashed("s1", "c1");
    c.reason = codesense_pty_core::activity::end_reason(&snapshot);
    c.exit = snapshot.exit;
    let text = notice_text(&c);
    assert!(!text.contains("engine_stopped"), "{text}");
    assert!(text.contains("engine stopped"), "{text}");
}
