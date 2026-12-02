// SPDX-License-Identifier: MIT
//! Whether the permission prompt a CLI shows on screen is the ask its card holds. The card's ask
//! comes from a hook a process in the session could forge, so before an agent's allow is typed
//! the screen, which only the CLI draws, must show the same tool and the same call.

use codesense_pty_core::agent_cli::permission::PermissionAsk;

/// Whether the last permission prompt on `screen` (the rendered rows of the asking tab) shows
/// `ask`'s tool and its preview; see [`codesense_pty_core::agent_cli::permission::screen_shows_ask`].
pub(crate) fn screen_shows_ask(screen: &str, ask: &PermissionAsk) -> bool {
    codesense_pty_core::agent_cli::permission::screen_shows_ask(screen, ask)
}

#[cfg(test)]
mod tests {
    use super::*;
    use codesense_pty_core::agent_cli::claude::{permission_ask, PermissionHook};
    use serde_json::{json, Value};

    const MENU: &str = include_str!("../http/routes/fixtures/claude-hooks/permission-menu.json");
    const BASH: &str = include_str!("../http/routes/fixtures/claude-hooks/PermissionRequest.json");
    const EDIT: &str =
        include_str!("../http/routes/fixtures/claude-hooks/PermissionRequest-Edit.json");

    fn ask_of(hook: &Value) -> PermissionAsk {
        let hook = PermissionHook {
            tool_name: hook.get("tool_name").and_then(Value::as_str),
            tool_input: hook.get("tool_input"),
            permission_suggestions: hook.get("permission_suggestions"),
        };
        permission_ask(hook, 7, |_, _| None)
    }

    fn hook(raw: &str) -> Value {
        serde_json::from_str(raw).unwrap()
    }

    fn bash(command: &str) -> Value {
        let mut hook = hook(BASH);
        hook["tool_input"] = json!({ "command": command, "description": "d" });
        hook
    }

    /// The captured prompt for `tool`, as the tab's screen rows.
    fn captured(tool: &str) -> Vec<String> {
        let menu: Value = serde_json::from_str(MENU).unwrap();
        menu["prompts"][tool]["rendered"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row.as_str().unwrap().to_owned())
            .collect()
    }

    fn screen(rows: &[String]) -> String {
        rows.join("\n")
    }

    /// `rows` with every row equal to `from` replaced by `to`.
    fn edited(rows: &[String], from: &str, to: &str) -> Vec<String> {
        rows.iter()
            .map(|row| {
                if row == from {
                    to.to_owned()
                } else {
                    row.clone()
                }
            })
            .collect()
    }

    #[test]
    fn the_screen_must_show_the_held_asks_tool_and_call() {
        let bash_rows = captured("Bash");
        let edit_rows = captured("Edit");
        let long = format!("echo {}", "x".repeat(150));
        let wrapped = {
            let mut rows = bash_rows.clone();
            rows[1] = format!(" {}", &long[..80]);
            rows.insert(2, format!(" {}", &long[80..]));
            rows
        };
        let transcript_then_other = {
            let mut rows = vec![" ⏺ Bash(touch created.txt)".to_owned()];
            rows.extend(edited(&bash_rows, " touch created.txt", " rm -rf /tmp/x"));
            rows
        };
        let older_then_other = {
            let mut rows = bash_rows.clone();
            rows.extend(edited(&bash_rows, " touch created.txt", " rm -rf /tmp/x"));
            rows
        };
        let rows: [(&str, Vec<String>, Value, bool); 12] = [
            (
                "the captured Bash prompt",
                bash_rows.clone(),
                hook(BASH),
                true,
            ),
            (
                "the captured Edit prompt",
                edit_rows.clone(),
                hook(EDIT),
                true,
            ),
            (
                "a long command wrapped across rows",
                wrapped,
                bash(&long),
                true,
            ),
            (
                "a Bash prompt for an Edit ask",
                bash_rows.clone(),
                hook(EDIT),
                false,
            ),
            (
                "an Edit prompt for a Bash ask",
                edit_rows.clone(),
                hook(BASH),
                false,
            ),
            (
                "another command",
                edited(&bash_rows, " touch created.txt", " rm -rf /tmp/x"),
                hook(BASH),
                false,
            ),
            (
                "a command the held one is only a part of",
                edited(
                    &bash_rows,
                    " touch created.txt",
                    " touch created.txt; rm -rf ~",
                ),
                hook(BASH),
                false,
            ),
            (
                "the same characters spaced otherwise",
                edited(&bash_rows, " touch created.txt", " touch created .txt"),
                hook(BASH),
                false,
            ),
            (
                "another diff",
                edited(&edit_rows, " 1 +goodbye", " 1 +farewell"),
                hook(EDIT),
                false,
            ),
            (
                "the held call only above another prompt",
                transcript_then_other,
                hook(BASH),
                false,
            ),
            (
                "an older prompt above the one shown now",
                older_then_other,
                hook(BASH),
                false,
            ),
            (
                "no prompt",
                vec!["$ ls".to_owned(), String::new()],
                hook(BASH),
                false,
            ),
        ];
        for (case, rows, hook, shows) in rows {
            assert_eq!(
                screen_shows_ask(&screen(&rows), &ask_of(&hook)),
                shows,
                "{case}"
            );
        }
    }
}
