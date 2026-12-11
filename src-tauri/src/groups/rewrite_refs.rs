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
//! - **One key** ([`RefRewrite::Exact`]) replaces a tile key that equals `from` exactly. It
//!   rewrites tile trees and closed entries but never a window's pins: a pin is an app's button,
//!   not one item. The older Notes tile (`notes:scratch`, which showed whichever note was
//!   active) follows the note it showed this way, at every launch ([`follow_notes_tile`]).
//!
//! Story pages, diffs, the Inbox, workspace ids and terminal tabs hold no path and no team and
//! are never rewritten, nor are notes but by [`RefRewrite::Exact`]; nor is any ref of another org
//! or team. A ref that no longer resolves after a change the app didn't see is kept, never
//! dropped.

use std::path::{Path, PathBuf};

use super::store::{GroupStore, StoreError, Writer, UNREADABLE};
use crate::windows::item_key::rewrite_team_segment;

/// Sent with `{org}` once a rename rewrote that org's window pins
/// (`WINDOW_PINS_CHANGED_EVENT` in `src/tauri/events.ts`).
pub(crate) const PINS_CHANGED_EVENT: &str = "window-pins-changed";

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
    /// The tile key `from`, exactly, is now `to`. Pins are left as they are.
    Exact { from: String, to: String },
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
        RefRewrite::Exact { from, to } => bool::then(leaf == *from, || String::clone(to)),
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
                // The rule runs on the part under the org's folder only, so a segment of the
                // folder's own path is never taken for the team.
                let tail = tail_under(path, org_root)?;
                let head = &path[..path.len() - tail.len()];
                let moved = rewrite_team_segment(tail, old, new);
                return bool::then(moved != tail, || format!("{prefix}{head}{moved}"));
            }
            None
        }
    }
}

/// The part of the absolute `path` under `root`, from the separator after it; `None` when
/// `path` is not inside `root`.
fn tail_under<'a>(path: &'a str, root: &Path) -> Option<&'a str> {
    let root = Path::to_string_lossy(root);
    let root = str::trim_end_matches(&root, ['/', '\\']);
    if str::is_empty(root) {
        return None;
    }
    Option::filter(str::strip_prefix(path, root), |tail| {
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
        // A window's pins are its app buttons: one exact key is a tile's, never a button's.
        if let RefRewrite::Exact { .. } = rewrite {
            return Ok(done);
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

/// One end of a move: its absolute path, the org the move names it in and that org's checkout,
/// as the caller resolved them. The org never comes from the repo's own `org.yml`, whose slug
/// any member of the repo can edit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MovedEnd {
    pub path: PathBuf,
    pub org: String,
    pub org_root: PathBuf,
}

/// The end of a move at `path` in `org`, with `org`'s checkout for `principal`; `None` when it
/// can't be resolved.
pub(crate) fn moved_end(
    home: &Path,
    principal: &crate::domain::Principal,
    org: &str,
    path: PathBuf,
) -> Option<MovedEnd> {
    let org_root = Result::ok(crate::context_repo::path_to_org_root(home, principal, org))?;
    Some(MovedEnd {
        path,
        org: String::from(org),
        org_root,
    })
}

/// The ends of a move by `move_content_file`, named in the active org: `None` with no active
/// org. A move in another org's checkout then follows nothing, as [`place_of`] finds its path
/// outside the active org's.
pub(crate) fn active_org_ends<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    from: PathBuf,
    to: PathBuf,
) -> Option<(MovedEnd, MovedEnd)> {
    let home = crate::commands::paths::codesense_home_dir()?;
    let org = crate::context_repo::scratch_space::active_org(&home)?;
    let principal = Result::ok(crate::commands::local_profile::active(app))?.principal;
    Some((
        moved_end(&home, &principal, &org, from)?,
        moved_end(&home, &principal, &org, to)?,
    ))
}

/// The team content place of a move's end, or `None` when its path is not in a team's
/// `content/` folder of its org's checkout.
pub(crate) fn place_of(end: &MovedEnd) -> Option<DocPlace> {
    let (org_root, team) = crate::context_repo::inheritance::content_owner(&end.path)?;
    if org_root != crate::context_repo::inheritance::normalize(&end.org_root) {
        return None;
    }
    let content =
        crate::context_repo::team_view_dir(&org_root, &team, crate::context_repo::DirKind::Content);
    let normalized = crate::context_repo::inheritance::normalize(&end.path);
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
        org: Clone::clone(&end.org),
        team,
        path: <[String]>::join(&parts, "/"),
    })
}

/// Rewrites the refs of a team content file or folder that moved from `from` to `to`, in the
/// group stores of both orgs. A move into or out of team content rewrites nothing: a ref to a
/// file that left team content reads "Not found" when it loads.
pub(crate) async fn follow_move<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    from: MovedEnd,
    to: MovedEnd,
) {
    let (Some(from), Some(to)) = (place_of(&from), place_of(&to)) else {
        return;
    };
    let mut orgs = vec![Clone::clone(&from.org)];
    if to.org != from.org {
        Vec::push(&mut orgs, Clone::clone(&to.org));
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
    let orgs = vec![Clone::clone(&org)];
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
            if !rewrite_and_publish(&app, &store, &rewrite)? {
                return Ok(());
            }
        }
        Ok(())
    })
    .await;
    if let Err(error) = result {
        log::warn!(target: "group_store", "a rename's group files were not rewritten: {error}");
    }
}

/// Runs `rewrite` on `store`, then publishes each group it wrote and, once, its pins when it
/// rewrote any. `Ok(false)` with the tiles flag off: no store is rewritten then.
fn rewrite_and_publish<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    store: &GroupStore,
    rewrite: &RefRewrite,
) -> Result<bool, String> {
    let done = match GroupStore::rewrite_refs(store, rewrite) {
        Ok(done) => done,
        Err(StoreError::TilesOff) => return Ok(false),
        Err(error) => return Err(ToString::to_string(&error)),
    };
    publish_rewritten(app, store, &done);
    Ok(true)
}

/// Publishes each group `done` wrote and, once, the pins when it rewrote any.
fn publish_rewritten<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    store: &GroupStore,
    done: &Rewritten,
) {
    for (id, why) in &done.skipped {
        log::warn!(target: "group_store", "a rewrite left the group {id} as it was: {why}");
    }
    for (id, _) in &done.files {
        if let Err(e) = crate::live_hub::groups::publish_change(app, store, id) {
            log::warn!(target: "group_store", "could not publish a group change: {e}");
        }
    }
    if done.pins {
        publish_pins(app, GroupStore::org(store));
    }
}

/// The older Notes tile's key: one tile for every note, showing whichever was active.
pub(crate) const NOTES_TILE_KEY: &str = "notes:scratch";

/// Every `notes:scratch` tile and closed entry in `store`'s group files names the note `id` now
/// (`notes:<id>`), published to every window; a window's pins keep it. Safe to run at every
/// launch: once nothing holds the old key it writes nothing. Returns how many groups it wrote,
/// 0 with the tiles flag off.
pub(crate) fn follow_notes_tile<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    store: &GroupStore,
    id: &str,
) -> Result<usize, String> {
    let rewrite = RefRewrite::Exact {
        from: String::from(NOTES_TILE_KEY),
        to: format!("notes:{id}"),
    };
    let done = match GroupStore::rewrite_refs(store, &rewrite) {
        Ok(done) => done,
        Err(StoreError::TilesOff) => return Ok(0),
        Err(error) => return Err(ToString::to_string(&error)),
    };
    publish_rewritten(app, store, &done);
    Ok(Vec::len(&done.files))
}

/// Tells every window that `org`'s window pins changed, so each window of that org reads its
/// own pins again: the pins file holds every window's, and a window keeps its list in memory.
fn publish_pins<R: tauri::Runtime>(app: &tauri::AppHandle<R>, org: &str) {
    let payload = serde_json::json!({ "org": org });
    if let Err(e) = tauri::Emitter::emit(app, PINS_CHANGED_EVENT, payload) {
        log::warn!(target: "group_store", "could not publish a pins change: {e}");
    }
}

#[cfg(test)]
#[path = "rewrite_refs_tests.rs"]
mod tests;
