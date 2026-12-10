// SPDX-License-Identifier: MIT
//! Data verbs: the manifest rules, argument checks and mapping, the confirm decision, holds and
//! an agent's call.
use std::path::Path;

use serde_json::json;
use tempfile::{tempdir, TempDir};

use super::verbs::{
    agent_call, call_result, declared, needs_confirm, tool_call, verb_event, with_result, Holds,
};
use super::{Manifest, APPS_DIR};
use crate::dashboard_stream::frame::{FrameGrant, FramePolicy, FrameStore};
use crate::records::binding::Binding;
use crate::records::schema::Scope;

/// A mail app with a reversible draft verb and a confirmed, held send.
const MAIL: &str = "\
app: mail
version: 1
title: Mail
scope: private
server: mail-server
read_tools: [search]
how_to: Draft with mail.draft, send a draft with mail.send.
verbs:
  mail.draft:
    description: Save a draft.
    args: { to: { type: text, required: true }, subject: text, body: text, labels: list }
    tool: draft_message
  mail.send:
    description: Send a draft.
    args: { draftId: { type: text, required: true } }
    tool: send_message
    map: { draft_id: \"$args.draftId\", mode: send }
    confirm: always
    hold: 10s
";

fn manifest(text: &str) -> Manifest {
    Manifest::parse(text).unwrap()
}

fn findings(text: &str) -> Vec<String> {
    manifest(text)
        .validate("mail", Scope::Private)
        .into_iter()
        .map(|f| f.path)
        .collect()
}

#[test]
fn the_fixture_verbs_validate_and_each_rule_names_its_path() {
    assert_eq!(findings(MAIL), Vec::<String>::new());
    for (from, to, path) in [
        ("  mail.draft:", "  other.draft:", "verbs.other.draft"),
        (
            "confirm: always",
            "confirm: sometimes",
            "verbs.mail.send.confirm",
        ),
        ("hold: 10s", "hold: 2m", "verbs.mail.send.hold"),
        ("hold: 10s", "hold: soon", "verbs.mail.send.hold"),
        ("    confirm: always\n", "", "verbs.mail.send.hold"),
        (
            "$args.draftId",
            "$args.nope",
            "verbs.mail.send.map.draft_id",
        ),
        (
            "labels: list",
            "labels: bag",
            "verbs.mail.draft.args.labels",
        ),
    ] {
        let got = findings(&MAIL.replacen(from, to, 1));
        assert!(got.iter().any(|p| p == path), "{from} -> {to}: {got:?}");
    }
}

#[test]
fn a_call_checks_its_args_and_maps_them_to_the_tools() {
    let m = manifest(MAIL);
    let draft = declared(&m, "mail.draft").unwrap();
    let (tool, args) = tool_call(
        "mail.draft",
        draft,
        &json!({"to": "ada@example.com", "subject": "Hi"}),
    )
    .unwrap();
    assert_eq!(tool, "draft_message");
    assert_eq!(
        json!(args),
        json!({"to": "ada@example.com", "subject": "Hi"})
    );

    let send = declared(&m, "mail.send").unwrap();
    let (tool, args) = tool_call("mail.send", send, &json!({"draftId": "d1"})).unwrap();
    assert_eq!(tool, "send_message");
    assert_eq!(json!(args), json!({"draft_id": "d1", "mode": "send"}));

    for bad in [
        json!({"to": "a@example.com", "cc": "b@example.com"}),
        json!({"to": 3}),
        json!({"subject": "no to"}),
        json!({"to": "a@example.com", "labels": ["a", 1]}),
        json!([1]),
    ] {
        assert!(tool_call("mail.draft", draft, &bad).is_err(), "{bad}");
    }
    assert!(declared(&m, "mail.delete").is_err());
    let no_tool = manifest(&MAIL.replace("    tool: draft_message\n", ""));
    let decl = declared(&no_tool, "mail.draft").unwrap();
    assert!(tool_call("mail.draft", decl, &json!({"to": "a@example.com"})).is_err());
}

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

fn install(root: &Path) -> std::path::PathBuf {
    let dir = root.join(APPS_DIR).join("mail");
    std::fs::create_dir_all(dir.join("tiles")).unwrap();
    std::fs::write(dir.join("app.yaml"), MAIL).unwrap();
    let tile = dir.join("tiles/mail.html");
    std::fs::write(&tile, "<!doctype html><title>Mail</title>").unwrap();
    tile
}

#[test]
fn only_a_confirm_always_verb_of_the_tiles_own_app_needs_the_persons_confirm() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    let document = install(&b.private_root);
    let frame = FrameStore::default().mint(
        9321,
        FrameGrant {
            frame_id: String::new(),
            principal: "42".into(),
            dashboard: document.to_string_lossy().into(),
            slot: "centre".into(),
            team: None,
            scope: "open".into(),
        },
        b.private_root.to_string_lossy().into(),
        document.to_string_lossy().into(),
        document.parent().unwrap().to_string_lossy().into(),
        FramePolicy::default(),
        None,
    );
    assert!(needs_confirm(&frame, &json!({"verb": "mail.send"})));
    assert!(!needs_confirm(&frame, &json!({"verb": "mail.draft"})));
    assert!(!needs_confirm(&frame, &json!({"verb": "mail.nope"})));
    assert!(!needs_confirm(&frame, &json!({})));
}

#[test]
fn an_agent_runs_a_plain_verb_and_is_told_a_confirmed_one_waits_for_the_person() {
    let tmp = tempdir().unwrap();
    let b = binding(&tmp);
    install(&b.private_root);
    let call = agent_call(&b, "mail", "mail.draft", &json!({"to": "ada@example.com"})).unwrap();
    assert_eq!(call.server, "mail-server");
    assert_eq!(call.tool, "draft_message");
    let error = agent_call(&b, "mail", "mail.send", &json!({"draftId": "d1"}))
        .err()
        .unwrap();
    assert!(error.starts_with("confirm-required"), "{error}");
    assert!(agent_call(&b, "other", "mail.draft", &json!({})).is_err());
}

#[tokio::test]
async fn a_cancelled_hold_fires_once_and_a_finished_one_cannot_be_cancelled() {
    let holds = Holds::default();
    let held = holds.start("frame", "mail.send");
    assert!(holds.cancel("frame", "mail.send"));
    assert!(held.await.is_ok());
    assert!(!holds.cancel("frame", "mail.send"));

    let held = holds.start("frame", "mail.send");
    holds.finish("frame", "mail.send");
    assert!(!holds.cancel("frame", "mail.send"));
    assert!(held.await.is_err(), "a finished hold is never cancelled");

    let held = holds.start("closing", "mail.send");
    holds.drop_frame("closing");
    assert!(held.await.is_ok(), "closing the tile cancels its hold");
}

#[test]
fn a_calls_result_is_the_tools_own_answer_not_only_that_it_completed() {
    let ok: Result<serde_json::Value, ()> = Ok(json!({"content": [{"type": "text", "text": "x"}]}));
    assert_eq!(call_result(&ok), "ok");
    let refused: Result<serde_json::Value, ()> = Ok(json!({"content": [], "isError": true}));
    assert_eq!(call_result(&refused), "failed");
    let not_error: Result<serde_json::Value, ()> = Ok(json!({"content": [], "isError": false}));
    assert_eq!(call_result(&not_error), "ok");
    let broke: Result<serde_json::Value, &str> = Err("timeout");
    assert_eq!(call_result(&broke), "failed");
}

#[test]
fn the_event_that_ends_a_call_carries_its_result_beside_the_phase() {
    let args = serde_json::Map::from_iter([("draftId".to_string(), json!("r-1"))]);
    let ended = with_result(
        verb_event("mail", "mail.send", &args, None, "sent", 7),
        "failed",
    );
    assert_eq!(ended["phase"], "sent");
    assert_eq!(ended["result"], "failed");
    assert_eq!(ended["what"], "mail.send");
    // Argument names only, never their values.
    assert_eq!(ended["target"]["args"], json!(["draftId"]));
    assert!(!ended.to_string().contains("r-1"));
    let cancelled = with_result(
        verb_event("mail", "mail.send", &args, None, "cancelled", 7),
        "cancelled",
    );
    assert_eq!(cancelled["result"], "cancelled");
}
