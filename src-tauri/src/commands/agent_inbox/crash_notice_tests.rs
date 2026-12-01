// SPDX-License-Identifier: MIT
use std::cell::RefCell;

use super::super::tests::{port, FakeHost};
use super::super::{inbox, note_to_session_with, HUMAN};
use super::*;

fn crashed(session: &str, crash: &str) -> CrashedSession {
    CrashedSession {
        handle: format!("_worker/acme/delivery/{session}"),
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
    refuse: RefCell<bool>,
    notes: RefCell<Vec<(String, String, String)>>,
}

impl CrashNoticePort for FakePort {
    fn crashed(&self) -> Vec<CrashedSession> {
        self.crashed.clone()
    }

    fn note(&self, crashed: &CrashedSession, text: &str, extras: NoteExtras<'_>) -> bool {
        if *self.refuse.borrow() {
            return false;
        }
        self.notes.borrow_mut().push((
            crashed.session_id.clone(),
            text.to_string(),
            extras.request_id.unwrap_or_default().to_string(),
        ));
        true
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
    *port.refuse.borrow_mut() = true;
    sweep_crashes(&port, &sent);
    assert!(port.notes.borrow().is_empty());
    *port.refuse.borrow_mut() = false;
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
