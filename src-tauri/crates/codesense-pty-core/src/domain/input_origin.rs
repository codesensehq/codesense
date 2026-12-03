// SPDX-License-Identifier: MIT
//! Who is typing into a session, and the one rule that follows from it: while
//! the session's CLI waits on a permission ask or a question, input an agent
//! or a page sends is refused on the host that holds the PTY, so no keystroke
//! from them can approve it. Escape and Ctrl-C still go through: they deny or
//! interrupt and never approve.

use serde::{Deserialize, Serialize};

use crate::activity::State;

/// Who a write into a session comes from. Travels with every write, so the
/// host that holds the PTY decides against its own activity snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InputOrigin {
    /// The person: their composers and keyboard, the launch of an agent into a
    /// shell, a published dashboard's owner keys. Always written.
    Person,
    /// An agent or a page: MCP verbs, page and dashboard injection, a launch's
    /// initial prompt, the deadline exit. Refused while the session asks.
    Agent,
    /// An answer to the held ask, admitted against it by the desktop.
    PermissionAnswer,
}

/// The refusal code of an agent's write into a session that is asking.
pub const ASK_OPEN: &str = "askOpen";

/// What a refused caller is told.
pub const ASK_OPEN_MESSAGE: &str = "it is waiting on a permission ask; ask the person to answer on its card, or answer with permission_answer if you may";

/// The bytes an agent may still send while a session asks: Escape and Ctrl-C.
const PASS_WHILE_ASKING: [&[u8]; 2] = [b"\x1b", b"\x03"];

/// The error a refused write carries: the code, then the message. Matched by
/// [`is_ask_open`] wherever the error crosses a string-typed boundary.
pub fn ask_open_error() -> String {
    format!("{ASK_OPEN}: {ASK_OPEN_MESSAGE}")
}

/// Whether `error` is an `askOpen` refusal, [`typed_before_ask_error`]'s included.
pub fn is_ask_open(error: &str) -> bool {
    error.starts_with(ASK_OPEN)
}

/// What a caller is told when a line's text was written before the session began asking and
/// its Enter was then refused.
pub const TYPED_BEFORE_ASK_MESSAGE: &str = "it began waiting on a permission ask after the text was typed, so the text sits in its input unsubmitted; don't send it again";

/// The error of a line refused after its text was written: an `askOpen` refusal that, unlike
/// [`ask_open_error`]'s, typed something. Matched by [`is_typed_before_ask`].
pub fn typed_before_ask_error() -> String {
    format!("{ASK_OPEN} typed: {TYPED_BEFORE_ASK_MESSAGE}")
}

/// Whether `error` is [`typed_before_ask_error`]'s: typed, not submitted.
pub fn is_typed_before_ask(error: &str) -> bool {
    error
        .strip_prefix(ASK_OPEN)
        .is_some_and(|rest| rest.starts_with(" typed:"))
}

/// Refuse `bytes` from `origin` into a session whose activity is `state`: an
/// agent's input while the session is asking, except Escape and Ctrl-C alone.
pub fn refuse_while_asking(
    state: Option<State>,
    origin: InputOrigin,
    bytes: &[u8],
) -> Result<(), String> {
    let asking = state.is_some_and(crate::activity::asks);
    if asking && origin == InputOrigin::Agent && !PASS_WHILE_ASKING.contains(&bytes) {
        return Err(ask_open_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_is_refused_every_key_but_escape_and_ctrl_c_while_asking() {
        let asking = Some(State::NeedsPermission);
        for refused in [
            &b"1"[..],
            b"2",
            b"y",
            b"\r",
            b"\n",
            b"\x1b[A",
            b"\x1b[B",
            b"\t",
            b"\x1b[200~1\x1b[201~",
            b"\x1b\r",
            b"\x03\r",
            b"",
        ] {
            let refusal = refuse_while_asking(asking, InputOrigin::Agent, refused);
            assert!(
                refusal.as_ref().is_err_and(|e| is_ask_open(e)),
                "{refused:?} must be refused: {refusal:?}"
            );
        }
        for passes in [&b"\x1b"[..], b"\x03"] {
            assert_eq!(
                refuse_while_asking(asking, InputOrigin::Agent, passes),
                Ok(())
            );
        }
    }

    #[test]
    fn the_person_and_an_admitted_answer_are_written_while_asking() {
        for origin in [InputOrigin::Person, InputOrigin::PermissionAnswer] {
            for bytes in [&b"1"[..], b"\r", b"y"] {
                assert_eq!(
                    refuse_while_asking(Some(State::NeedsPermission), origin, bytes),
                    Ok(())
                );
            }
        }
    }

    #[test]
    fn without_an_ask_every_origin_writes() {
        for state in [
            None,
            Some(State::Idle),
            Some(State::Thinking),
            Some(State::Working),
            Some(State::Done),
            Some(State::Errored),
            Some(State::Crashed),
        ] {
            for origin in [
                InputOrigin::Person,
                InputOrigin::Agent,
                InputOrigin::PermissionAnswer,
            ] {
                assert_eq!(refuse_while_asking(state, origin, b"1\r"), Ok(()));
            }
        }
    }

    #[test]
    fn the_refusal_names_its_code_and_the_card() {
        let error = ask_open_error();
        assert!(is_ask_open(&error));
        assert!(error.ends_with(ASK_OPEN_MESSAGE));
        assert!(ASK_OPEN_MESSAGE.contains("on its card"));
        assert!(!is_typed_before_ask(&error));
        let typed = typed_before_ask_error();
        assert!(is_ask_open(&typed) && is_typed_before_ask(&typed));
        assert!(typed.ends_with(TYPED_BEFORE_ASK_MESSAGE));
        assert_eq!(
            serde_json::to_value(InputOrigin::PermissionAnswer).unwrap(),
            "permissionAnswer"
        );
    }
}
