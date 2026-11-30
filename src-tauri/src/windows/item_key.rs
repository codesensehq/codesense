// SPDX-License-Identifier: MIT
//! `ItemKey`: one key shape for "a thing a window shows".
//!
//! A key is `{kind, team, id}`. The only kind defined today is `tab`: a viewer tab in
//! `main`'s `openTabs`, where `team` is the `openTabs` bucket key and `id` is the tab's
//! path exactly as the store holds it. Rust never interprets `kind`; it is an opaque
//! namespace, so an unknown kind round-trips unchanged.
//!
//! The canonical string is the compact JSON array `["<kind>","<team>","<id>"]`, which
//! `serde_json` and the renderer's `JSON.stringify` write identically. Both sides read
//! the shared fixture `fixtures/item-keys.json` (`src/shared/windows/item-key.ts`).

use serde::{Deserialize, Serialize};

/// A thing a window shows. Two keys are the same item exactly when all three strings
/// are equal: no decoding, no query sorting, no case folding.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct ItemKey {
    pub kind: String,
    pub team: String,
    pub id: String,
}

impl ItemKey {
    /// The canonical string, `["<kind>","<team>","<id>"]`.
    pub fn canonical(&self) -> String {
        serde_json::to_string(&(&self.kind, &self.team, &self.id))
            .expect("a tuple of strings always serializes")
    }

    /// This key moved from its team to `new_team` by a rename of the team folder `old_name`
    /// to `new_name`: the id follows by [`rewrite_team_segment`], whatever the kind.
    pub fn rekeyed_team(&self, new_team: &str, old_name: &str, new_name: &str) -> Self {
        Self {
            kind: self.kind.clone(),
            team: str::to_owned(new_team),
            id: rewrite_team_segment(&self.id, old_name, new_name),
        }
    }

    /// Parses a canonical string back into its key.
    #[cfg(test)]
    pub fn from_canonical(s: &str) -> Result<Self, serde_json::Error> {
        let (kind, team, id): (String, String, String) = serde_json::from_str(s)?;
        Ok(Self { kind, team, id })
    }
}

/// The folders a team's content path holds after its team segment.
const TEAM_FOLDERS: [&str; 4] = ["content", "install", "repos", "libraries"];

/// The tile id prefixes whose next segment is the team.
const TILE_PREFIXES: [&str; 2] = ["agent:", "doc:"];

fn is_sep(c: char) -> bool {
    c == '/' || c == '\\'
}

/// The team-folder rule of a team rename, as the frontend's `rewriteTeamSegment`
/// (`src/shared/windows/team-rekey.ts`) and `fixtures/team-rekey.json` define it: an id that
/// starts with `agent:old/` or `doc:old/` gets `new` there; otherwise the first `{sep}old{sep}`
/// followed by a team folder and then a separator or the end becomes `{sep}new{sep}`, the
/// separators kept as they were. Anything else comes back unchanged.
pub fn rewrite_team_segment(id: &str, old_name: &str, new_name: &str) -> String {
    if str::is_empty(old_name) {
        return str::to_owned(id);
    }
    for prefix in TILE_PREFIXES {
        let tail = Option::and_then(str::strip_prefix(id, prefix), |rest| {
            str::strip_prefix(rest, old_name)
        });
        if let Some(tail) = tail {
            if str::starts_with(tail, '/') {
                return format!("{prefix}{new_name}{tail}");
            }
        }
    }
    for (at, c) in str::char_indices(id) {
        if !is_sep(c) {
            continue;
        }
        let head = &id[..at + 1];
        let Some(tail) = str::strip_prefix(&id[at + 1..], old_name) else {
            continue;
        };
        let mut chars = str::chars(tail);
        if !Option::is_some_and(Iterator::next(&mut chars), is_sep) {
            continue;
        }
        let rest = &tail[1..];
        let folder = Iterator::any(&mut <[&str]>::iter(&TEAM_FOLDERS), |folder| {
            Option::is_some_and(str::strip_prefix(rest, *folder), |end| {
                str::is_empty(end) || str::starts_with(end, is_sep)
            })
        });
        if folder {
            return format!("{head}{new_name}{tail}");
        }
    }
    str::to_owned(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Row {
        name: String,
        key: ItemKey,
        canonical: String,
    }

    #[derive(Deserialize)]
    struct Fixture {
        keys: Vec<Row>,
        distinct: Vec<(String, String)>,
    }

    fn fixture() -> Fixture {
        serde_json::from_str(include_str!("fixtures/item-keys.json")).expect("fixture parses")
    }

    #[test]
    fn every_fixture_row_writes_its_canonical_string() {
        for row in fixture().keys {
            assert_eq!(row.key.canonical(), row.canonical, "row {}", row.name);
        }
    }

    #[test]
    fn every_canonical_string_round_trips_to_its_key() {
        for row in fixture().keys {
            let parsed = ItemKey::from_canonical(&row.canonical).expect(&row.name);
            assert_eq!(parsed, row.key, "row {}", row.name);
        }
    }

    #[test]
    fn distinct_rows_never_share_a_key() {
        let f = fixture();
        let find = |name: &str| {
            f.keys
                .iter()
                .find(|r| r.name == name)
                .unwrap_or_else(|| panic!("no fixture row named {name}"))
        };
        for (a, b) in &f.distinct {
            let (a, b) = (find(a), find(b));
            assert_ne!(a.key, b.key, "{} vs {}", a.name, b.name);
            assert_ne!(a.canonical, b.canonical, "{} vs {}", a.name, b.name);
        }
    }

    #[test]
    fn an_unknown_kind_round_trips_unchanged_through_ipc_json() {
        let key = ItemKey {
            kind: "not-yet-defined".into(),
            team: "acme:docs".into(),
            id: "x".into(),
        };
        let wire = serde_json::to_string(&key).unwrap();
        assert_eq!(
            wire,
            r#"{"kind":"not-yet-defined","team":"acme:docs","id":"x"}"#
        );
        assert_eq!(serde_json::from_str::<ItemKey>(&wire).unwrap(), key);
    }
}

#[cfg(test)]
mod team_rekey {
    use super::*;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Row {
        name: String,
        path: String,
        old_name: String,
        new_name: String,
        expected: String,
    }

    #[derive(Deserialize)]
    struct Fixture {
        rows: Vec<Row>,
    }

    #[test]
    fn every_fixture_row_rewrites_as_the_frontend_does() {
        let fixture: Fixture =
            serde_json::from_str(include_str!("fixtures/team-rekey.json")).expect("fixture parses");
        assert!(fixture.rows.len() >= 16, "{} rows", fixture.rows.len());
        for row in fixture.rows {
            assert_eq!(
                rewrite_team_segment(&row.path, &row.old_name, &row.new_name),
                row.expected,
                "row {}",
                row.name
            );
        }
    }

    #[test]
    fn a_key_of_the_old_team_takes_the_new_team_and_its_id_follows() {
        let key = ItemKey {
            kind: "tab".into(),
            team: "acme:old".into(),
            id: "/r/acme/old/content/a.md".into(),
        };
        let moved = key.rekeyed_team("acme:new", "old", "new");
        assert_eq!(moved.team, "acme:new");
        assert_eq!(moved.id, "/r/acme/new/content/a.md");
        assert_eq!(moved.kind, "tab");
    }
}
