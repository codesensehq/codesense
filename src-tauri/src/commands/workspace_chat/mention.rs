// SPDX-License-Identifier: MIT
//! Which members a chat post @mentions.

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
