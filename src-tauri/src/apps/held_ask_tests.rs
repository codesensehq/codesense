// SPDX-License-Identifier: MIT
use serde_json::json;

use super::held_ask::{allows, arg_names, ask_payload, HeldVerb};
use crate::mcp::state::AskUserAction;

fn held<'a>(names: &'a [String]) -> HeldVerb<'a> {
    HeldVerb {
        agent: "Helper",
        app: "Gmail",
        verb: "send_draft",
        arg_names: names,
        why: Some("the venue reply is ready"),
        tile: "frame-1",
    }
}

#[test]
fn a_held_verb_asks_with_its_name_its_argument_names_and_never_their_values() {
    let args = json!({"verb": "send_draft", "args": {"to": "someone@example.com", "draft": "d1"},
                      "why": "the venue reply is ready"});
    let names = arg_names(&args);
    assert_eq!(names, ["draft", "to"]);
    let payload = ask_payload("ask-user-7", "sess-a", &held(&names)).unwrap();
    assert_eq!(payload["correlationId"], "ask-user-7");
    assert_eq!(payload["sessionId"], "sess-a");
    assert_eq!(
        payload["question"],
        "Let Helper run \"send_draft\" in Gmail with draft, to?"
    );
    assert_eq!(payload["options"], json!(["Approve", "Decline"]));
    assert_eq!(payload["optionDetails"][0]["label"], "Approve");
    assert!(payload["optionDetails"][0]["consequence"].is_string());
    assert!(payload["optionDetails"][1]["next"].is_string());
    assert_eq!(payload["summary"], "the venue reply is ready");
    assert_eq!(payload["evidence"][0]["kind"], "tile");
    assert_eq!(payload["evidence"][0]["ref"], "frame-1");
    assert!(!payload.to_string().contains("someone@example.com"));
}

#[test]
fn only_approve_allows_and_an_unanswered_ask_leaves_the_sheet_open() {
    assert_eq!(allows(AskUserAction::Accept, Some("Approve")), Some(true));
    assert_eq!(allows(AskUserAction::Accept, Some("Decline")), Some(false));
    assert_eq!(allows(AskUserAction::Accept, Some("send it")), Some(false));
    assert_eq!(allows(AskUserAction::Decline, None), Some(false));
    assert_eq!(allows(AskUserAction::Cancel, None), None);
    assert_eq!(allows(AskUserAction::Handled, None), None);
}
