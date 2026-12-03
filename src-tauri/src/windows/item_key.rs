// SPDX-License-Identifier: MIT
//! `ItemKey`: one key shape for "a thing a window shows".
//!
//! A key is `{kind, team, id}`. A `tab` is a viewer tab in `main`'s `openTabs`, where `team`
//! is the `openTabs` bucket key and `id` is the tab's path exactly as the store holds it. A
//! `tile` is a tile's live body, where `id` is the kit's leaf id verbatim and `team` the
//! tile's team key ([`ItemKey::for_tile`]). Rust never interprets any other `kind`; it is
//! an opaque namespace, so an unknown kind round-trips unchanged.
//!
//! The canonical string is the compact JSON array `["<kind>","<team>","<id>"]`, which
//! `serde_json` and the renderer's `JSON.stringify` write identically. Both sides read
//! the shared fixture `fixtures/item-keys.json` (`src/shared/windows/item-key.ts`).

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// The kind of a viewer tab's key.
pub const TAB_ITEM_KIND: &str = "tab";
/// The kind of a tile body's key.
pub const TILE_ITEM_KIND: &str = "tile";
/// The kind of a workspace or group file's key: `team` is its context repo, `id` its file id.
pub const LAYOUT_ITEM_KIND: &str = "layout";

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

    /// The key of a tile's body, as the frontend's `itemKeyForTile` builds it. An agent or doc
    /// leaf id names its team (`<prefix><org>:<team>/<rest>`, the org never holding `:`); any
    /// other id (a bare terminal-tab id, a workspace id) takes the team of its row in the
    /// viewer-state mirror, `teams` (leaf id to team key). `None` when there is none: that body
    /// stays `main`'s.
    pub fn for_tile(tile: &str, teams: &HashMap<String, String>) -> Option<Self> {
        let team = leaf_team(tile).or_else(|| teams.get(tile).cloned())?;
        Some(Self {
            kind: TILE_ITEM_KIND.to_owned(),
            team,
            id: tile.to_owned(),
        })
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

/// The team key an agent or doc leaf id names, `<org>:<team>`.
fn leaf_team(tile: &str) -> Option<String> {
    let rest = TILE_PREFIXES
        .iter()
        .find_map(|prefix| tile.strip_prefix(prefix))?;
    let (org, after) = rest.split_once(':')?;
    let (team, tail) = after.split_once('/')?;
    let well_formed = !str::is_empty(org) && !str::is_empty(team) && !str::is_empty(tail);
    well_formed.then(|| format!("{org}:{team}"))
}

fn is_sep(c: char) -> bool {
    c == '/' || c == '\\'
}

/// The team-folder rule of a team rename, as the frontend's `rewriteTeamSegment`
/// (`src/shared/windows/team-rekey.ts`) and `fixtures/team-rekey.json` define it: an id that
/// starts with `agent:old/` or `doc:old/` gets `new` there; otherwise the first `{sep}old{sep}`
/// followed by a team folder and then a separator or the end becomes `{sep}new{sep}`, the
/// separators kept as they were. A tile id that names its org first, `agent:<org>:old/` or
/// `doc:<org>:old/`, gets `new` for its team segment too. Anything else comes back unchanged.
pub fn rewrite_team_segment(id: &str, old_name: &str, new_name: &str) -> String {
    if str::is_empty(old_name) {
        return str::to_owned(id);
    }
    for prefix in TILE_PREFIXES {
        let Some(rest) = str::strip_prefix(id, prefix) else {
            continue;
        };
        if let Some(tail) = str::strip_prefix(rest, old_name) {
            if str::starts_with(tail, '/') {
                return format!("{prefix}{new_name}{tail}");
            }
        }
        // `<org>:<team>/`: the org never holds `:`.
        if let Some((org, after)) = str::split_once(rest, ':') {
            let tail = Option::filter(str::strip_prefix(after, old_name), |t| {
                str::starts_with(t, '/')
            });
            if let (false, Some(tail)) = (str::is_empty(org), tail) {
                return format!("{prefix}{org}:{new_name}{tail}");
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

/// One row of the viewer-state mirror's `terminalTabs`: a terminal tab's id (its PTY session
/// id), its team and, for a tab whose session runs on another Machine, that Machine's id.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTabRow {
    pub id: String,
    pub team: String,
    #[serde(default)]
    pub machine_id: Option<String>,
}

/// The session handle an agent tile names: `agent:<org>:<team>/<name>` runs under
/// `_worker/<org>/<team>/<name>`, as the frontend's `handleOfAgentKey` reads it.
pub fn agent_handle(tile: &str) -> Option<String> {
    let rest = tile.strip_prefix("agent:")?;
    let (org, after) = rest.split_once(':')?;
    let (team, name) = after.split_once('/')?;
    let well_formed = !str::is_empty(org)
        && !str::is_empty(team)
        && !str::is_empty(name)
        && !str::contains(name, '/');
    well_formed.then(|| format!("_worker/{org}/{team}/{name}"))
}

/// The terminal tab the tile `key` shows, from the mirror's `rows`: a shell tile's leaf id is
/// its tab's id, and an agent tile's tab is the one whose session runs under the agent's
/// handle (`handle_of` reads a session's handle). `None` for any other tile, or when no row
/// matches.
pub fn tile_session<'a>(
    key: &ItemKey,
    rows: &'a [TerminalTabRow],
    handle_of: impl Fn(&str) -> Option<String>,
) -> Option<&'a TerminalTabRow> {
    if key.kind != TILE_ITEM_KIND {
        return None;
    }
    match agent_handle(&key.id) {
        Some(handle) => Iterator::find(
            &mut rows.iter(),
            |row: &&TerminalTabRow| matches!(handle_of(&row.id), Some(h) if h == handle),
        ),
        None => Iterator::find(&mut rows.iter(), |row: &&TerminalTabRow| row.id == key.id),
    }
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
    struct TileRow {
        name: String,
        tile: String,
        key: Option<ItemKey>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        keys: Vec<Row>,
        distinct: Vec<(String, String)>,
        tile_teams: HashMap<String, String>,
        tiles: Vec<TileRow>,
    }

    #[test]
    fn every_tile_row_reads_as_the_frontend_reads_it() {
        let f = fixture();
        for row in f.tiles {
            assert_eq!(
                ItemKey::for_tile(&row.tile, &f.tile_teams),
                row.key,
                "row {}",
                row.name
            );
        }
    }

    #[test]
    fn every_tile_key_of_the_leaf_id_grammar_has_a_row() {
        #[derive(Deserialize)]
        struct LeafRow {
            key: String,
        }
        #[derive(Deserialize)]
        struct LeafKeys {
            tiles: Vec<LeafRow>,
        }
        let leaf: LeafKeys =
            serde_json::from_str(include_str!("../../../tests/fixtures/leaf-keys.json"))
                .expect("leaf-keys parses");
        let rows: Vec<String> = fixture().tiles.into_iter().map(|r| r.tile).collect();
        for LeafRow { key } in leaf.tiles {
            assert!(rows.contains(&key), "no tile row for {key}");
        }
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
mod tile_session_rows {
    use super::*;

    fn tile(id: &str) -> ItemKey {
        ItemKey {
            kind: TILE_ITEM_KIND.to_owned(),
            team: "org:team".to_owned(),
            id: id.to_owned(),
        }
    }

    fn rows() -> Vec<TerminalTabRow> {
        vec![
            TerminalTabRow {
                id: "shell-1".to_owned(),
                team: "org:team".to_owned(),
                machine_id: None,
            },
            TerminalTabRow {
                id: "shell-2".to_owned(),
                team: "org:team".to_owned(),
                machine_id: Some("m-studio".to_owned()),
            },
        ]
    }

    fn handles(session: &str) -> Option<String> {
        (session == "shell-2").then(|| "_worker/org/team/ada".to_owned())
    }

    #[test]
    fn a_shell_tile_is_its_tab_and_an_agent_tile_the_tab_its_handle_runs_in() {
        let rows = rows();
        assert_eq!(
            tile_session(&tile("shell-1"), &rows, handles).unwrap().id,
            "shell-1"
        );
        let agent = tile_session(&tile("agent:org:team/ada"), &rows, handles).unwrap();
        assert_eq!(agent.id, "shell-2");
        assert_eq!(agent.machine_id.as_deref(), Some("m-studio"));
    }

    #[test]
    fn any_other_tile_or_an_unknown_one_has_no_tab() {
        let rows = rows();
        assert_eq!(
            tile_session(&tile("agent:org:team/bo"), &rows, handles),
            None
        );
        assert_eq!(
            tile_session(&tile("doc:org:team/a.md"), &rows, handles),
            None
        );
        assert_eq!(tile_session(&tile("shell-9"), &rows, handles), None);
        let tab = ItemKey {
            kind: TAB_ITEM_KIND.to_owned(),
            ..tile("shell-1")
        };
        assert_eq!(tile_session(&tab, &rows, handles), None);
    }

    #[test]
    fn the_handle_matches_the_frontend_s() {
        assert_eq!(
            agent_handle("agent:org:team/ada").as_deref(),
            Some("_worker/org/team/ada")
        );
        assert_eq!(agent_handle("agent:org:team/a/b"), None);
        assert_eq!(agent_handle("doc:org:team/ada"), None);
    }

    #[test]
    fn a_mirror_row_reads_from_the_frontend_s_json() {
        let row: TerminalTabRow =
            serde_json::from_str(r#"{"id":"shell-2","team":"org:team","machineId":"m-studio"}"#)
                .unwrap();
        assert_eq!(row, rows()[1]);
        let local: TerminalTabRow =
            serde_json::from_str(r#"{"id":"shell-1","team":"org:team"}"#).unwrap();
        assert_eq!(local, rows()[0]);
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
