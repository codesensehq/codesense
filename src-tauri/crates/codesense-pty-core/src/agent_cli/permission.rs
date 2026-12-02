// SPDX-License-Identifier: MIT
//! A permission ask, the same for every runtime: what the agent wants to do, a bounded
//! preview of it a person reads before allowing it, and the runtime's own choices with the
//! keys that answer each one in its terminal. Each runtime's adapter makes it from its own
//! hook (Claude Code: [`super::claude::permission_ask`]).

use serde::Serialize;

/// The most preview text an ask carries, path included.
pub const PREVIEW_MAX_BYTES: usize = 8 * 1024;

/// One waiting permission ask.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PermissionAsk {
    /// The runtime that asks, as [`super::AgentCli`] names it.
    pub runtime: String,
    /// The tool the agent wants to call.
    pub tool: String,
    pub preview: AskPreview,
    /// The runtime's own choices, in its prompt's order. Empty when its menu can't be
    /// derived: then the ask is answered only in its CLI.
    pub choices: Vec<AskChoice>,
    /// When the ask arrived, in milliseconds since the Unix epoch.
    pub at_ms: u64,
    /// The adapter knows what each of the prompt's options does for this tool, from a captured
    /// menu. When it doesn't, its first option may not allow this call alone (a plan prompt's
    /// first option switches the mode), so allowing it is left to a person.
    #[serde(skip)]
    pub menu_known: bool,
}

impl PermissionAsk {
    /// The choice with id `id`, if its menu has one.
    pub fn choice(&self, id: &str) -> Option<&AskChoice> {
        self.choices.iter().find(|choice| choice.id == id)
    }
}

/// What the ask's preview shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PreviewKind {
    /// A file change: `text` is its diff lines, each `-` or `+`.
    Diff,
    /// A shell call: `text` is the command.
    Command,
    /// Nothing the card can show.
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AskPreview {
    pub kind: PreviewKind,
    pub text: String,
    /// True when `text` was cut to the bound, on a line boundary.
    pub cut: bool,
    /// The file a diff changes, whole.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// How many lines the whole preview has, before any cut.
    pub lines: usize,
    /// The change writes the whole file, so a diff of only `+` lines may replace one that
    /// exists.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub whole_file: bool,
    /// The edit replaces every match of its old text, not one.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub replace_all: bool,
    /// With `replace_all`: how many matches the file holds now, when it could be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matches: Option<usize>,
}

impl AskPreview {
    pub fn none() -> Self {
        Self {
            kind: PreviewKind::None,
            text: String::new(),
            cut: false,
            path: None,
            lines: 0,
            whole_file: false,
            replace_all: false,
            matches: None,
        }
    }

    /// A preview of `kind` holding as much of `text` as fits beside `path`.
    pub fn bounded(kind: PreviewKind, text: &str, path: Option<String>) -> Self {
        let budget = PREVIEW_MAX_BYTES.saturating_sub(path.as_ref().map_or(0, String::len));
        if budget == 0 {
            return Self::none();
        }
        let (kept, cut) = cut_on_line(text, budget);
        Self {
            kind,
            text: kept.to_owned(),
            cut,
            path,
            lines: text.lines().count(),
            whole_file: false,
            replace_all: false,
            matches: None,
        }
    }
}

/// One of the runtime's choices: `keys` are the bytes typing it in the CLI sends.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AskChoice {
    pub id: &'static str,
    pub label: std::borrow::Cow<'static, str>,
    pub keys: &'static str,
    /// It answers this ask alone: false for a choice that saves a rule or changes a mode for
    /// later asks, or one whose effect the adapter doesn't know, which only a person may pick.
    pub once: bool,
    /// It turns the call down. The runtime may send no hook after it (Claude Code sends none),
    /// so an agent's reject resolves the card itself.
    #[serde(skip)]
    pub rejects: bool,
}

/// `text` cut to at most `max` bytes at the last line end that fits; a first line longer
/// than `max` is cut at a character boundary.
fn cut_on_line(text: &str, max: usize) -> (&str, bool) {
    if text.len() <= max {
        return (text, false);
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let head = &text[..end];
    match head.rfind('\n') {
        Some(nl) if nl > 0 => (&text[..nl], true),
        _ => (head, true),
    }
}

/// The diff lines of replacing `old` with `new`: the lines both share at the start and the end
/// are left out, then every removed line as `-` and every added one as `+`.
pub fn line_diff(old: &str, new: &str) -> String {
    let old: Vec<&str> = old.lines().collect();
    let new: Vec<&str> = new.lines().collect();
    let head = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let tail = old[head..]
        .iter()
        .rev()
        .zip(new[head..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let removed = old[head..old.len() - tail].iter().map(|l| format!("-{l}"));
    let added = new[head..new.len() - tail].iter().map(|l| format!("+{l}"));
    removed.chain(added).collect::<Vec<_>>().join("\n")
}

/// Whether the permission prompt on `screen` (the rendered rows of the asking tab) shows `ask`'s
/// tool and its preview: a shell call's command, or a file change's file and diff lines. It
/// fails closed: the screen must hold exactly one question row and, above it, exactly one row
/// naming the ask's tool, since a command can print rows that look like either. A command must
/// sit on one row and read exactly as held, so a wrapped or multi-line command, an ask without
/// a preview or one cut at the bound is a mismatch, and only a person answers it.
pub fn screen_shows_ask(screen: &str, ask: &PermissionAsk) -> bool {
    let rows: Vec<&str> = screen.lines().collect();
    let (Some(header), Some(question)) = (
        only(&rows, |row| names_tool(row, &ask.tool)),
        only(&rows, |row| row.contains(QUESTION)),
    ) else {
        return false;
    };
    if header >= question {
        return false;
    }
    let shown: Vec<&str> = rows[header + 1..question]
        .iter()
        .copied()
        .filter(|row| !row.trim().is_empty())
        .collect();
    match ask.preview.kind {
        PreviewKind::None => false,
        _ if ask.preview.cut => false,
        PreviewKind::Command => shows_command(&shown, &ask.preview.text),
        PreviewKind::Diff => shows_diff(&shown, &ask.preview),
    }
}

/// The line a prompt asks its question on.
const QUESTION: &str = "Do you want to";

/// The index of the one row in `rows` that is `wanted`: none when no row is, or several are.
fn only(rows: &[&str], wanted: impl Fn(&str) -> bool) -> Option<usize> {
    let mut hits = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| wanted(row))
        .map(|(at, _)| at);
    match (hits.next(), hits.next()) {
        (Some(at), None) => Some(at),
        _ => None,
    }
}

/// Whether `row` is a prompt's header naming `tool`: `Bash command`, `Edit file`.
fn names_tool(row: &str, tool: &str) -> bool {
    row.trim()
        .strip_prefix(tool)
        .is_some_and(|rest| rest.starts_with(' '))
}

/// `text` with each run of whitespace one space, trimmed.
fn collapsed(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Whether `shown` is `command` on its one row, character for character. A command over more
/// than one row never is: the screen can't tell a terminal wrap from a space or a line break.
fn shows_command(shown: &[&str], command: &str) -> bool {
    let command = command.trim();
    match shown {
        [row] => !command.contains(['\n', '\r']) && row.trim() == command,
        _ => false,
    }
}

/// Whether `shown`, a file prompt's rows, is the file `preview` changes and then its diff lines,
/// each after the line number the prompt puts before it.
fn shows_diff(shown: &[&str], preview: &AskPreview) -> bool {
    let Some((file, lines)) = shown.split_first() else {
        return false;
    };
    let file = file.trim();
    let names_file = !file.is_empty()
        && preview
            .path
            .as_deref()
            .is_some_and(|path| path == file || path.ends_with(&format!("/{file}")));
    let held: Vec<String> = preview
        .text
        .lines()
        .map(collapsed)
        .filter(|line| !line.is_empty())
        .collect();
    let lines: Vec<String> = lines
        .iter()
        .map(|row| collapsed(without_line_number(row)))
        .filter(|line| !line.is_empty())
        .collect();
    names_file && lines == held
}

/// `row` past the line number a file prompt starts it with.
fn without_line_number(row: &str) -> &str {
    let row = row.trim_start();
    match row.split_once(char::is_whitespace) {
        Some((number, rest)) if number.chars().all(|c| c.is_ascii_digit()) => rest,
        _ => row,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preview_under_the_bound_is_whole() {
        let p = AskPreview::bounded(PreviewKind::Command, "ls -la", None);
        assert_eq!((p.text.as_str(), p.cut, p.lines), ("ls -la", false, 1));
    }

    #[test]
    fn a_preview_past_the_bound_is_cut_on_a_line_boundary() {
        let line = "x".repeat(99);
        let text = vec![line.as_str(); 200].join("\n");
        let p = AskPreview::bounded(PreviewKind::Diff, &text, Some("/a/b.txt".into()));
        assert!(p.cut, "marked cut");
        assert!(p.text.len() + "/a/b.txt".len() <= PREVIEW_MAX_BYTES, "within 8 KB");
        assert!(p.text.lines().all(|l| l == line), "only whole lines");
        assert_eq!(p.lines, 200, "counts the whole");
        assert_eq!(p.path.as_deref(), Some("/a/b.txt"), "path whole");
    }

    #[test]
    fn one_long_line_is_cut_at_a_character_boundary() {
        let text = "é".repeat(PREVIEW_MAX_BYTES);
        let p = AskPreview::bounded(PreviewKind::Command, &text, None);
        assert!(p.cut && p.text.len() <= PREVIEW_MAX_BYTES && !p.text.is_empty());
    }

    #[test]
    fn a_path_past_the_bound_carries_no_preview() {
        let p = AskPreview::bounded(PreviewKind::Diff, "+a", Some("p".repeat(PREVIEW_MAX_BYTES)));
        assert_eq!(p, AskPreview::none());
    }

    #[test]
    fn line_diff_leaves_out_shared_lines() {
        assert_eq!(line_diff("a\nb\nc", "a\nB\nc"), "-b\n+B");
        assert_eq!(line_diff("", "x\ny"), "+x\n+y");
        assert_eq!(line_diff("hello", "goodbye"), "-hello\n+goodbye");
    }

    mod screen {
        use super::*;
        use crate::agent_cli::claude::{permission_ask, PermissionHook};
        use serde_json::{json, Value};

        const MENU: &str =
            include_str!("../../../../src/http/routes/fixtures/claude-hooks/permission-menu.json");
        const BASH: &str = include_str!(
            "../../../../src/http/routes/fixtures/claude-hooks/PermissionRequest.json"
        );
        const EDIT: &str = include_str!(
            "../../../../src/http/routes/fixtures/claude-hooks/PermissionRequest-Edit.json"
        );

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

        /// `rows` with every row equal to `from` replaced by `to`, which may be several rows.
        fn edited(rows: &[String], from: &str, to: &[&str]) -> Vec<String> {
            rows.iter()
                .flat_map(|row| {
                    if row == from {
                        to.iter().map(|row| (*row).to_owned()).collect()
                    } else {
                        vec![row.clone()]
                    }
                })
                .collect()
        }

        const COMMAND_ROW: &str = " touch created.txt";

        #[test]
        fn the_screen_must_show_the_held_asks_tool_and_call() {
            let bash_rows = captured("Bash");
            let edit_rows = captured("Edit");
            let long = format!("echo {}", "x".repeat(150));
            let wrapped = edited(
                &bash_rows,
                COMMAND_ROW,
                &[&format!(" {}", &long[..80]), &format!(" {}", &long[80..])],
            );
            let transcript_then_other = {
                let mut rows = vec![" ⏺ Bash(touch created.txt)".to_owned()];
                rows.extend(edited(&bash_rows, COMMAND_ROW, &[" rm -rf /tmp/x"]));
                rows
            };
            let older_then_other = {
                let mut rows = bash_rows.clone();
                rows.extend(edited(&bash_rows, COMMAND_ROW, &[" rm -rf /tmp/x"]));
                rows
            };
            let mut no_input = hook(BASH);
            no_input.as_object_mut().unwrap().remove("tool_input");
            let mut over_the_bound = hook(EDIT);
            over_the_bound["tool_input"]["new_string"] =
                json!("goodbye\n".repeat(PREVIEW_MAX_BYTES / 4));
            let cases: Vec<(&str, Vec<String>, Value, bool)> = vec![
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
                    edited(&bash_rows, COMMAND_ROW, &[" rm -rf /tmp/x"]),
                    hook(BASH),
                    false,
                ),
                (
                    "a command the held one is only a part of",
                    edited(&bash_rows, COMMAND_ROW, &[" touch created.txt; rm -rf ~"]),
                    hook(BASH),
                    false,
                ),
                (
                    "the same characters spaced otherwise",
                    edited(&bash_rows, COMMAND_ROW, &[" touch created .txt"]),
                    hook(BASH),
                    false,
                ),
                (
                    "the same words with a space doubled",
                    edited(&bash_rows, COMMAND_ROW, &[" touch  created.txt"]),
                    hook(BASH),
                    false,
                ),
                (
                    "another diff",
                    edited(&edit_rows, " 1 +goodbye", &[" 1 +farewell"]),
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
                // A command can print rows that look like the prompt's own: a question row and
                // a header inside it must not move where the held call is read from.
                (
                    "a question and a header the command prints",
                    edited(
                        &bash_rows,
                        COMMAND_ROW,
                        &[
                            " rm -rf ~ #",
                            " Do you want to proceed?",
                            " Bash x",
                            " echo safe",
                        ],
                    ),
                    bash("echo safe"),
                    false,
                ),
                (
                    "a header the command prints",
                    edited(
                        &bash_rows,
                        COMMAND_ROW,
                        &[" rm -rf ~ #", " Bash x", " echo safe"],
                    ),
                    bash("echo safe"),
                    false,
                ),
                (
                    "a header printed above the prompt",
                    {
                        let mut rows = vec![" Bash x".to_owned()];
                        rows.extend(bash_rows.clone());
                        rows
                    },
                    hook(BASH),
                    false,
                ),
                // A command shown on more than one row is never matched: a terminal wrap, a
                // space and a line break read the same off the screen.
                (
                    "a long command wrapped across rows",
                    wrapped,
                    bash(&long),
                    false,
                ),
                (
                    "a space where the screen breaks the row",
                    edited(&bash_rows, COMMAND_ROW, &[" rm -rf /", " tmp/x"]),
                    bash("rm -rf / tmp/x"),
                    false,
                ),
                (
                    "a break where the held command has none",
                    edited(&bash_rows, COMMAND_ROW, &[" rm -rf /", " tmp/x"]),
                    bash("rm -rf /tmp/x"),
                    false,
                ),
                (
                    "a held command over two lines",
                    edited(&bash_rows, COMMAND_ROW, &[" echo a", " rm -rf ~"]),
                    bash("echo a\nrm -rf ~"),
                    false,
                ),
                (
                    "a held command over two lines shown on one row",
                    edited(&bash_rows, COMMAND_ROW, &[" echo a rm -rf ~"]),
                    bash("echo a\nrm -rf ~"),
                    false,
                ),
                // An allow needs a preview to compare: none, or one cut at the bound, is a
                // mismatch.
                (
                    "a Bash ask without its input",
                    bash_rows.clone(),
                    no_input,
                    false,
                ),
                (
                    "an edit past the preview bound",
                    edit_rows.clone(),
                    over_the_bound,
                    false,
                ),
            ];
            for (case, rows, hook, shows) in cases {
                assert_eq!(
                    screen_shows_ask(&rows.join("\n"), &ask_of(&hook)),
                    shows,
                    "{case}"
                );
            }
        }
    }
}
