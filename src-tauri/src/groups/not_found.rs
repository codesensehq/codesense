// SPDX-License-Identifier: MIT
//! Refs a group holds that no longer resolve: a team file that moved or was deleted by a change
//! the app didn't see, such as a sync.
//!
//! The store keeps every well-formed ref, resolved or not, so such a tile keeps its place and is
//! never dropped, on load or on the next write. [`GroupStore::not_found`] names the doc refs of a
//! tree whose file is gone, each with a likely match: the one file of the same name elsewhere in
//! the same team's content, when there is exactly one. The match is looked up in the context
//! index's snapshot, never by walking the folder; with no snapshot there is none.
//!
//! A ref of an org this Mac has no folder for is left out: it can't be told apart from one that
//! resolves. Only doc refs hold a path; no other ref is checked.

use std::path::{Path, PathBuf};

use serde::Serialize;

use super::leaf_id::org_team_rest;
use super::shape::SavedNode;
use super::store::GroupStore;
use crate::context_query::index::Snapshot;

const DOC_PREFIX: &str = "doc:";

/// A doc ref whose file is gone: the ref, its place as `<team>/<path>`, and a likely match as a
/// path in the same team's content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NotFound {
    #[serde(rename = "ref")]
    pub leaf: String,
    pub path: String,
    #[serde(rename = "match", skip_serializing_if = "Option::is_none")]
    pub likely: Option<String>,
}

impl GroupStore {
    /// The doc refs of `root`, its tiles and their tabs, whose file is gone, each once, with
    /// their likely matches from `files`.
    pub fn not_found(&self, root: Option<&SavedNode>, files: Option<&Snapshot>) -> Vec<NotFound> {
        let (home, principal) = GroupStore::owner(self);
        let org_root_of = |org: &str| {
            let root = Result::ok(crate::context_repo::path_to_org_root(home, principal, org))?;
            bool::then(Path::is_dir(&root), || root)
        };
        not_found_in(root, &org_root_of, files)
    }
}

/// [`GroupStore::not_found`] with each org's folder from `org_root_of`, asked once per org. A
/// snapshot whose first build hasn't finished gives no match: a file it hasn't reached yet
/// could make another look like the only one of its name.
pub fn not_found_in(
    root: Option<&SavedNode>,
    org_root_of: &dyn Fn(&str) -> Option<PathBuf>,
    files: Option<&Snapshot>,
) -> Vec<NotFound> {
    let files = Option::filter(files, |files| files.ready);
    let mut refs: Vec<String> = vec![];
    if let Some(root) = root {
        doc_refs(root, &mut refs);
    }
    let mut roots: Vec<(&str, Option<PathBuf>)> = vec![];
    let mut out: Vec<NotFound> = vec![];
    for leaf in &refs {
        let Some(rest) = str::strip_prefix(leaf, DOC_PREFIX) else {
            continue;
        };
        let Some((org, team, path)) = org_team_rest(rest) else {
            continue;
        };
        let known = Iterator::find(&mut <[(&str, Option<PathBuf>)]>::iter(&roots), |known| {
            known.0 == org
        });
        let org_root = match known {
            Some(known) => Clone::clone(&known.1),
            None => {
                let resolved = org_root_of(org);
                Vec::push(&mut roots, (org, Clone::clone(&resolved)));
                resolved
            }
        };
        let Some(org_root) = org_root else {
            continue;
        };
        let content = crate::context_repo::team_view_dir(
            &org_root,
            team,
            crate::context_repo::DirKind::Content,
        );
        let file = Path::join(&content, path);
        if Result::is_ok(&std::fs::symlink_metadata(&file)) {
            continue;
        }
        let likely = Option::and_then(files, |files| likely_match(files, &content, path));
        let place = format!("{team}/{path}");
        Vec::push(
            &mut out,
            NotFound {
                leaf: Clone::clone(leaf),
                path: place,
                likely,
            },
        );
    }
    out
}

/// Every doc ref of `node`, its leaves' ids and tabs, pushed to `out` once.
fn doc_refs(node: &SavedNode, out: &mut Vec<String>) {
    match node {
        SavedNode::Leaf { id, tabs, .. } => {
            for leaf in Iterator::chain(std::iter::once(id), tabs) {
                if str::starts_with(leaf, DOC_PREFIX) && !<[String]>::contains(out, leaf) {
                    Vec::push(out, Clone::clone(leaf));
                }
            }
        }
        SavedNode::Split { children, .. } => {
            for child in children {
                doc_refs(child, out);
            }
        }
    }
}

/// The one file of `files` named as `path`'s last segment in `content`, as a path under it;
/// `None` when there is none or more than one. A record at `path` itself, one the index still
/// holds for the gone file, is never its own match.
fn likely_match(files: &Snapshot, content: &Path, path: &str) -> Option<String> {
    let name = Option::map_or(str::rsplit_once(path, '/'), path, |(_, name)| name);
    let mut found: Option<String> = None;
    for record in &files.records {
        if record.file_name != name {
            continue;
        }
        let Ok(relative) = Path::strip_prefix(Path::new(&record.path), content) else {
            continue;
        };
        let parts: Vec<String> =
            Iterator::collect(Iterator::map(Path::components(relative), |c| {
                String::from(std::ffi::OsStr::to_string_lossy(
                    std::path::Component::as_os_str(c),
                ))
            }));
        let relative = <[String]>::join(&parts, "/");
        if relative == path {
            continue;
        }
        if Option::is_some(&found) {
            return None;
        }
        found = Some(relative);
    }
    found
}

#[cfg(test)]
#[path = "not_found_tests.rs"]
mod tests;
