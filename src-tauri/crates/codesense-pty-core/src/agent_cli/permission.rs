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

/// Whether the last permission prompt on `screen` (the rendered rows of the asking tab) shows
/// `ask`'s tool and its preview: a shell call's command, or a file change's file and diff lines.
/// Anything it can't find, or a prompt it can't read, is a mismatch, so only a person answers.
pub fn screen_shows_ask(screen: &str, ask: &PermissionAsk) -> bool {
    let rows: Vec<&str> = screen.lines().collect();
    let Some(question) = rows.iter().rposition(|row| row.contains(QUESTION)) else {
        return false;
    };
    let earlier = rows[..question]
        .iter()
        .rposition(|row| row.contains(QUESTION))
        .map_or(0, |at| at + 1);
    let Some(header) = rows[earlier..question]
        .iter()
        .rposition(|row| names_tool(row, &ask.tool))
        .map(|at| earlier + at)
    else {
        return false;
    };
    let shown: Vec<&str> = rows[header + 1..question]
        .iter()
        .copied()
        .filter(|row| !row.trim().is_empty())
        .collect();
    match ask.preview.kind {
        PreviewKind::None => true,
        _ if ask.preview.cut => false,
        PreviewKind::Command => rows_spell(&shown, &collapsed(&ask.preview.text)),
        PreviewKind::Diff => shows_diff(&shown, &ask.preview),
    }
}

/// The line a prompt asks its question on.
const QUESTION: &str = "Do you want to";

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

/// Whether `rows`, one call the terminal wrapped, spell exactly `text`: each row is the next
/// part of it, and a break between rows stands for nothing or for one space.
fn rows_spell(rows: &[&str], text: &str) -> bool {
    let mut rest = text;
    for row in rows {
        let row = collapsed(row);
        let Some(after) = rest.strip_prefix(row.as_str()) else {
            return false;
        };
        rest = after.strip_prefix(' ').unwrap_or(after);
    }
    rest.is_empty() && !rows.is_empty()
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
}
