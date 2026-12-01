// SPDX-License-Identifier: MIT
//! Which members a chat post @mentions.
//!
//! A mention is `@` and a member's handle or name, case-insensitive. Of the names that
//! follow an `@`, the longest wins, naming every member it is the name or handle of, and
//! it counts only when it ends at the end of the text or at a character that is not a
//! letter, digit, `_`, `-` or `/` (launched handles hold `-` and `/`, so a word boundary
//! would split them). `@Claude 23` then names neither
//! "Claude 2" nor "Claude". Text in code spans and fences is not read.

use std::collections::BTreeSet;

/// The handles of the `members` (`(handle, name)`) that `text` @mentions.
pub(crate) fn mentioned<'a>(text: &str, members: &'a [(String, String)]) -> BTreeSet<&'a str> {
    let mut names: Vec<(&str, &'a str)> = members
        .iter()
        .flat_map(|(handle, name)| [(&handle[..], &handle[..]), (&name[..], &handle[..])])
        .filter(|(name, _)| !str::is_empty(name.trim()))
        .collect();
    names.sort_by_key(|(name, _)| std::cmp::Reverse(name.chars().count()));
    let prose = outside_code(text);
    let mut found = BTreeSet::new();
    let mut previous: Option<char> = None;
    for (at, c) in prose.char_indices() {
        if c == '@' && !previous.is_some_and(continues_name) {
            let rest = &prose[at + 1..];
            // Every member the longest matching name names: a name or handle two members
            // share wakes both.
            let mut longest: Option<usize> = None;
            let mut named = Vec::new();
            for (name, handle) in &names {
                let Some(len) = prefix_len(rest, name) else {
                    continue;
                };
                if longest.is_none_or(|longest| len == longest) {
                    longest = Some(len);
                    named.push(*handle);
                }
            }
            if let Some(len) = longest {
                if !rest[len..].chars().next().is_some_and(continues_name) {
                    found.extend(named);
                }
            }
        }
        previous = Some(c);
    }
    found
}

/// A character a name may go on with past a match: a letter, digit, `_`, `-` or `/`.
fn continues_name(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '/')
}

/// The byte length of `name` at the start of `text`, compared case-insensitively.
fn prefix_len(text: &str, name: &str) -> Option<usize> {
    let mut chars = text.char_indices();
    for wanted in name.chars() {
        let (_, got) = chars.next()?;
        if !Iterator::eq(got.to_lowercase(), wanted.to_lowercase()) {
            return None;
        }
    }
    Some(chars.next().map_or(text.len(), |(at, _)| at))
}

/// `text` with fenced blocks and inline code spans blanked out.
fn outside_code(text: &str) -> String {
    let mut prose = String::with_capacity(text.len());
    let mut fence: Option<&str> = None;
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim_start();
        let marker = Iterator::find(&mut ["```", "~~~"].into_iter(), |m| trimmed.starts_with(*m));
        match (fence, marker) {
            (None, Some(open)) => fence = Some(open),
            (Some(open), Some(close)) if open == close => fence = None,
            (None, None) => prose.push_str(&without_code_spans(line)),
            _ => {}
        }
        prose.push(' ');
    }
    prose
}

/// `line` with each backtick-delimited code span replaced by a space.
fn without_code_spans(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(open) = str::find(rest, '`') {
        let ticks = rest[open..].chars().take_while(|c| *c == '`').count();
        let delimiter = &rest[open..open + ticks];
        let after = &rest[open + ticks..];
        let Some(close) = str::find(after, delimiter) else {
            break;
        };
        out.push_str(&rest[..open]);
        out.push(' ');
        rest = &after[close + ticks..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::mentioned;

    fn members(names: &[(&str, &str)]) -> Vec<(String, String)> {
        names
            .iter()
            .map(|(handle, name)| (handle.to_string(), name.to_string()))
            .collect()
    }

    fn told(text: &str, names: &[(&str, &str)]) -> Vec<String> {
        let members = members(names);
        let mut told: Vec<String> = mentioned(text, &members)
            .into_iter()
            .map(str::to_string)
            .collect();
        told.sort();
        told
    }

    const ROOM: &[(&str, &str)] = &[
        ("s-claude", "Claude"),
        ("s-claude-2", "Claude 2"),
        ("dev", "dev"),
        ("dev-2", "dev-2"),
        ("team/reviewer", "Reviewer"),
    ];

    #[test]
    fn no_mention_names_no_one() {
        assert!(told("all done here", ROOM).is_empty());
        assert!(told("mail me at someone@dev", ROOM).is_empty());
    }

    #[test]
    fn a_mention_by_name_or_handle_names_that_member() {
        assert_eq!(told("@Reviewer please look", ROOM), ["team/reviewer"]);
        assert_eq!(told("@team/reviewer please look", ROOM), ["team/reviewer"]);
        assert_eq!(told("ping @REVIEWER", ROOM), ["team/reviewer"]);
    }

    #[test]
    fn the_longest_name_wins() {
        assert_eq!(told("@Claude 2 can you check", ROOM), ["s-claude-2"]);
        assert_eq!(told("@Claude can you check", ROOM), ["s-claude"]);
        assert_eq!(told("@dev take this", ROOM), ["dev"]);
        assert_eq!(told("@dev-2 take this", ROOM), ["dev-2"]);
    }

    #[test]
    fn a_name_or_handle_two_members_share_names_both() {
        let twins = &[("s-1", "Claude"), ("s-2", "claude"), ("s-3", "Claude 2")];
        assert_eq!(told("@Claude look", twins), ["s-1", "s-2"]);
        assert_eq!(told("@claude 2 look", twins), ["s-3"]);
        // A member named as another's handle: both, not the first one found.
        let named_as_handle = &[("dev", "dev"), ("s-9", "Dev")];
        assert_eq!(told("@dev take this", named_as_handle), ["dev", "s-9"]);
    }

    #[test]
    fn a_match_ends_only_at_a_boundary() {
        let only_dev = &[("dev", "dev")];
        assert!(told("@dev-2 take this", only_dev).is_empty());
        assert!(told("@dev/x take this", only_dev).is_empty());
        assert!(told("@dev_x take this", only_dev).is_empty());
        assert!(told("@Claude 23 there?", ROOM).is_empty());
        assert_eq!(told("thanks @dev.", only_dev), ["dev"]);
        assert_eq!(told("@dev, thanks", only_dev), ["dev"]);
        assert_eq!(told("@dev", only_dev), ["dev"]);
    }

    #[test]
    fn several_mentions_name_each_member_once() {
        assert_eq!(
            told("@dev and @Reviewer, and @dev again", ROOM),
            ["dev", "team/reviewer"]
        );
    }

    #[test]
    fn mentions_in_code_are_not_mentions() {
        assert!(told("run `@dev` here", ROOM).is_empty());
        assert!(told("```\n@dev\n```", ROOM).is_empty());
        assert!(told("~~~\n@Reviewer\n~~~\nafter", ROOM).is_empty());
        assert_eq!(told("```\ncode\n```\n@dev after", ROOM), ["dev"]);
        assert_eq!(told("`x` @dev `y`", ROOM), ["dev"]);
    }

    #[test]
    fn a_blank_name_never_matches() {
        assert!(told("@ hello", &[("h", "")]).is_empty());
    }
}
