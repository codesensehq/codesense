// SPDX-License-Identifier: MIT
//! Renames follow: after a content file or folder moves, or a team is renamed, every group file
//! and every window's pins that name the old place name the new one.
//!
//! [`GroupStore::rewrite_refs`] maps each tile ref of each group file through [`rewrite_ref`],
//! one compare-and-set write per file that changed, then the pins file once. With the tiles flag
//! off it returns before it reads anything.
//!
//! - **A move** ([`RefRewrite::Path`]) rewrites the doc refs at the old path, or under it for a
//!   folder: `doc:<org>:<team>/<path>`. A ref names its org and team, so a move to another team
//!   or another context repo carries both.
//! - **A team rename** ([`RefRewrite::Team`]) replaces the team of the org's agent, doc and team
//!   dashboard refs exactly; the team keeps its agents. A machine-local ref that holds a path
//!   under the org's folder (`generic:` and an epic's `integration:` path) goes through the one
//!   team-folder rule, `rewrite_team_segment`.
//!
//! Story pages, diffs, notes, the Inbox, workspace ids and terminal tabs hold no path and no team
//! and are never rewritten; nor is any ref of another org or team. A ref that no longer resolves
//! after a change the app didn't see is kept, never dropped.

use std::path::{Path, PathBuf};

use super::store::{GroupStore, StoreError, Writer, UNREADABLE};
use crate::windows::item_key::rewrite_team_segment;

/// The system writer a rewrite is recorded as.
const REWRITE_KIND: &str = "rewrite_refs";

const DOC_PREFIX: &str = "doc:";
const AGENT_PREFIX: &str = "agent:";
const TEAM_DASHBOARD_PREFIX: &str = "dashboard:team:";
/// The machine-local ref kinds whose rest may be an absolute path.
const PATH_PREFIXES: [&str; 2] = ["generic:", "integration:"];

/// A team content file or folder: its org, its team and its path under the team's `content/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocPlace {
    pub org: String,
    pub team: String,
    pub path: String,
}

/// What changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RefRewrite {
    /// A content file or folder moved from `from` to `to`.
    Path { from: DocPlace, to: DocPlace },
    /// The team `old` of the org `org`, whose folder is `org_root`, is now `new`.
    Team {
        org: String,
        org_root: PathBuf,
        old: String,
        new: String,
    },
}

/// What a rewrite did: the groups it wrote with their new `rev`, the ones it left as they were
/// with why, and whether it rewrote any pins.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Rewritten {
    pub files: Vec<(String, u64)>,
    pub skipped: Vec<(String, String)>,
    pub pins: bool,
}

/// `<org>:<team>/<rest>` split into its three parts. An org holds no `:`, a team no `/`.
fn org_team_rest(rest: &str) -> Option<(&str, &str, &str)> {
    let (org, team_rest) = str::split_once(rest, ':')?;
    let (team, rest) = str::split_once(team_rest, '/')?;
    Some((org, team, rest))
}

/// The ref `leaf` names once `rewrite` has happened, or `None` when it names nothing that
/// changed.
pub fn rewrite_ref(leaf: &str, rewrite: &RefRewrite) -> Option<String> {
    match rewrite {
        RefRewrite::Path { from, to } => {
            let (org, team, path) = org_team_rest(str::strip_prefix(leaf, DOC_PREFIX)?)?;
            if org != from.org || team != from.team {
                return None;
            }
            let tail = if path == from.path {
                ""
            } else {
                let tail = str::strip_prefix(path, &*from.path)?;
                if !str::starts_with(tail, '/') {
                    return None;
                }
                tail
            };
            Some(format!(
                "{DOC_PREFIX}{}:{}/{}{tail}",
                to.org, to.team, to.path
            ))
        }
        RefRewrite::Team {
            org,
            org_root,
            old,
            new,
        } => {
            for prefix in [DOC_PREFIX, AGENT_PREFIX, TEAM_DASHBOARD_PREFIX] {
                let Some(rest) = str::strip_prefix(leaf, prefix) else {
                    continue;
                };
                let (ref_org, team, rest) = org_team_rest(rest)?;
                return bool::then(ref_org == org && team == old, || {
                    format!("{prefix}{org}:{new}/{rest}")
                });
            }
            for prefix in PATH_PREFIXES {
                let Some(path) = str::strip_prefix(leaf, prefix) else {
                    continue;
                };
                if !is_under(path, org_root) {
                    return None;
                }
                let moved = rewrite_team_segment(path, old, new);
                return bool::then(moved != path, || format!("{prefix}{moved}"));
            }
            None
        }
    }
}

/// Whether the absolute `path` is inside `root`.
fn is_under(path: &str, root: &Path) -> bool {
    let root = Path::to_string_lossy(root);
    let root = str::trim_end_matches(&root, ['/', '\\']);
    !str::is_empty(root)
        && Option::is_some_and(str::strip_prefix(path, root), |tail| {
            str::starts_with(tail, ['/', '\\'])
        })
}

impl GroupStore {
    /// Rewrites every group file and every window's pins that name what `rewrite` changed: one
    /// compare-and-set write per group file, recorded as the system's so a person's write on an
    /// older base is rebased across it and loses nothing. A file that can't be read, or whose
    /// tree the store would refuse once rewritten, is left as it was and named in `skipped`.
    /// With the tiles flag off it reads and writes nothing.
    pub fn rewrite_refs(&self, rewrite: &RefRewrite) -> Result<Rewritten, StoreError> {
        if !self.tiles {
            return Err(StoreError::TilesOff);
        }
        let map = |leaf: &str| rewrite_ref(leaf, rewrite);
        let writer = Writer::System {
            kind: String::from(REWRITE_KIND),
        };
        let mut done = Rewritten::default();
        for listed in GroupStore::list(self)? {
            if Result::is_err(&listed.file) {
                Vec::push(&mut done.skipped, (listed.id, String::from(UNREADABLE)));
                continue;
            }
            match GroupStore::map_refs(self, &listed.id, &writer, &map) {
                Ok(Some(placed)) => Vec::push(&mut done.files, (listed.id, placed.rev)),
                Ok(None) => {}
                Err(error) => {
                    Vec::push(&mut done.skipped, (listed.id, ToString::to_string(&error)))
                }
            }
        }
        match GroupStore::map_pins(self, &map) {
            Ok(pins) => done.pins = pins,
            Err(error) => Vec::push(
                &mut done.skipped,
                (String::from("pins"), ToString::to_string(&error)),
            ),
        }
        Ok(done)
    }
}

/// The team content place of the absolute path `path`, or `None` when it is not in a team's
/// `content/` folder of a context repo.
pub(crate) fn place_of(path: &Path) -> Option<DocPlace> {
    let (org_root, team) = crate::context_repo::inheritance::content_owner(path)?;
    let org = crate::context_repo::inheritance::org_slug_of(&org_root)?;
    let content = crate::context_repo::path_to_team_content_dir(&org_root, &team);
    let normalized = crate::context_repo::inheritance::normalize(path);
    let relative = Result::ok(Path::strip_prefix(&normalized, &content))?;
    let parts: Vec<String> = Iterator::collect(Iterator::map(Path::components(relative), |part| {
        String::from(std::ffi::OsStr::to_string_lossy(
            std::path::Component::as_os_str(part),
        ))
    }));
    if Vec::is_empty(&parts) {
        return None;
    }
    Some(DocPlace {
        org,
        team,
        path: <[String]>::join(&parts, "/"),
    })
}

/// Rewrites the refs of a team content file or folder that moved from `from` to `to`, in the
/// group stores of both orgs. A move into or out of team content rewrites nothing: a ref to a
/// file that left team content reads "Not found" when it loads.
pub(crate) async fn follow_move<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    from: PathBuf,
    to: PathBuf,
) {
    let (Some(from), Some(to)) = (place_of(&from), place_of(&to)) else {
        return;
    };
    follow_places(app, from, to).await;
}

/// [`follow_move`] for two places already known.
pub(crate) async fn follow_places<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    from: DocPlace,
    to: DocPlace,
) {
    let mut orgs = vec![String::clone(&from.org)];
    if to.org != from.org {
        Vec::push(&mut orgs, String::clone(&to.org));
    }
    follow(app, orgs, RefRewrite::Path { from, to }).await;
}

/// Rewrites the refs of the team `old` of `org`, now `new`, in that org's group store.
pub(crate) async fn follow_team_rename<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    org: String,
    org_root: PathBuf,
    old: String,
    new: String,
) {
    let orgs = vec![String::clone(&org)];
    follow(
        app,
        orgs,
        RefRewrite::Team {
            org,
            org_root,
            old,
            new,
        },
    )
    .await;
}

/// Runs `rewrite` on the group store of each of `orgs` off the command workers, then publishes
/// each group it wrote. A rename that already happened never fails on it: a failure is logged.
async fn follow<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    orgs: Vec<String>,
    rewrite: RefRewrite,
) {
    let tiles = Option::is_some_and(
        tauri::Manager::try_state::<crate::flags::TilesFlag>(app),
        |flag| crate::flags::TilesFlag::is_on(&flag),
    );
    let app = tauri::AppHandle::clone(app);
    let result = crate::commands::async_helpers::await_blocking("rewrite_refs", move || {
        for org in orgs {
            let store = super::commands::store_for(&app, tiles, &org)?;
            let done = match GroupStore::rewrite_refs(&store, &rewrite) {
                Ok(done) => done,
                Err(StoreError::TilesOff) => return Ok(()),
                Err(error) => return Err(ToString::to_string(&error)),
            };
            for (id, why) in &done.skipped {
                log::warn!(target: "group_store", "a rename left the group {id} as it was: {why}");
            }
            for (id, _) in &done.files {
                if let Err(e) = crate::live_hub::groups::publish_change(&app, &store, id) {
                    log::warn!(target: "group_store", "could not publish a group change: {e}");
                }
            }
        }
        Ok(())
    })
    .await;
    if let Err(error) = result {
        log::warn!(target: "group_store", "a rename's group files were not rewritten: {error}");
    }
}

#[cfg(test)]
#[path = "rewrite_refs_tests.rs"]
mod tests;
