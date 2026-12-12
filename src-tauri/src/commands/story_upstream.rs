// SPDX-License-Identifier: MIT
//! A story this Mac's clone lacks, found on the team's remote. The inbox opens a story by id,
//! and the id comes from a story file's frontmatter, so a story merged upstream but not yet
//! pulled has no path here. After a bounded, fetch-only update of the org's clone (the
//! branch, index and working tree stay as they are; agents do the git), origin's default
//! branch is searched for the story file the way the local scan searches disk: each team's
//! `content/` dir, reserved entries skipped, the first file whose `story_id` matches.

use std::path::{Path, PathBuf};

use serde::Serialize;

/// How long the fetch before a search may take.
const FETCH_BOUND: std::time::Duration = std::time::Duration::from_secs(20);
/// The most story candidates a search reads before it gives up.
const MAX_FILES: usize = 20_000;
/// The largest story shown from the remote.
const MAX_BYTES: usize = 4 * 1024 * 1024;

/// A story found on the team's remote, read from origin's default branch: where it will be
/// once this Mac's clone has it, and its text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpstreamStory {
    pub path: String,
    pub org: String,
    pub team: String,
    pub content_root: String,
    /// The remote branch it was read from, e.g. `origin/main`.
    pub branch: String,
    pub text: String,
}

fn path_str(p: &Path) -> String {
    str::replace(&p.to_string_lossy(), '\\', "/")
}

/// The story `story_id` as the remote's default branch has it, for the org checked out at
/// `org_root` (`org` its slug). `unavailable:` when the remote lacks it too, with why the
/// fetch failed when it did.
pub(crate) fn find_upstream_story(
    home: &Path,
    org_root: &Path,
    org: &str,
    story_id: &str,
) -> Result<UpstreamStory, String> {
    let missing = || format!("unavailable: no managed story with id '{story_id}'");
    if str::is_empty(str::trim(story_id)) {
        return Err(missing());
    }
    let repo = git2::Repository::discover(org_root).map_err(|_| missing())?;
    let workdir = git2::Repository::workdir(&repo)
        .ok_or_else(missing)?
        .to_path_buf();
    drop(repo);
    let real_org = std::fs::canonicalize(org_root).map_err(|_| missing())?;
    let real_work = std::fs::canonicalize(&workdir).map_err(|_| missing())?;
    // The org's place in the checkout: its teams are the entries under it.
    let org_in_repo = Path::strip_prefix(&real_org, &real_work)
        .map_err(|_| missing())?
        .to_path_buf();
    let fetch_failed = crate::attribution::history::HistorySource::at(&workdir)
        .ok_or_else(missing)?
        .fetch(home, None, FETCH_BOUND)
        .err();
    let unreachable = || match fetch_failed {
        Some(reason) => format!(
            "{} (the team's remote could not be read: {reason})",
            missing()
        ),
        None => missing(),
    };
    // Opened after the fetch, so its objects are seen.
    let repo = git2::Repository::open(&workdir).map_err(|_| missing())?;
    let (refname, oid) =
        crate::attribution::history::default_branch_ref(&repo).ok_or_else(unreachable)?;
    let commit = git2::Repository::find_commit(&repo, oid).map_err(|_| unreachable())?;
    let root = git2::Commit::tree(&commit).map_err(|_| unreachable())?;
    let org_tree = if *Path::as_os_str(&org_in_repo) == *"" {
        root
    } else {
        let entry = git2::Tree::get_path(&root, &org_in_repo).map_err(|_| unreachable())?;
        git2::Repository::find_tree(&repo, git2::TreeEntry::id(&entry))
            .map_err(|_| unreachable())?
    };
    let (team, rel, bytes) = search(&repo, &org_tree, story_id)?.ok_or_else(unreachable)?;
    if <[u8]>::len(&bytes) > MAX_BYTES {
        return Err(format!(
            "unavailable: story '{story_id}' is on the team's remote, but it is too large to show before it is on this Mac"
        ));
    }
    let text = String::from_utf8(bytes).map_err(|_| {
        format!("unavailable: story '{story_id}' is on the team's remote, but it is not text")
    })?;
    let content_root = Path::join(
        &Path::join(org_root, &team),
        crate::context_repo::TEAM_CONTENT_DIR,
    );
    Ok(UpstreamStory {
        path: path_str(&Path::join(&content_root, &rel)),
        org: str::to_owned(org),
        team,
        content_root: path_str(&content_root),
        branch: format!(
            "origin/{}",
            crate::attribution::history::default_branch_name(&refname)
        ),
        text,
    })
}

/// The first story file under a team's `content/` in `org_tree` whose `story_id` is `story_id`:
/// its team, its path inside `content/`, and its bytes. `Err` when the search read
/// [`MAX_FILES`] candidates without a hit.
fn search(
    repo: &git2::Repository,
    org_tree: &git2::Tree<'_>,
    story_id: &str,
) -> Result<Option<(String, PathBuf, Vec<u8>)>, String> {
    let mut read = 0usize;
    for team_entry in git2::Tree::iter(org_tree) {
        let Ok(team) = git2::TreeEntry::name(&team_entry) else {
            continue;
        };
        if git2::TreeEntry::kind(&team_entry) != Some(git2::ObjectType::Tree)
            || str::starts_with(team, '_')
            || str::starts_with(team, '.')
            || team == crate::context_repo::WORKTREES_DIR
        {
            continue;
        }
        let Ok(team_tree) = git2::Repository::find_tree(repo, git2::TreeEntry::id(&team_entry))
        else {
            continue;
        };
        let Ok(content) =
            git2::Tree::get_path(&team_tree, Path::new(crate::context_repo::TEAM_CONTENT_DIR))
        else {
            continue;
        };
        let Ok(content_tree) = git2::Repository::find_tree(repo, git2::TreeEntry::id(&content))
        else {
            continue;
        };
        let mut found: Option<(PathBuf, Vec<u8>)> = None;
        let mut exhausted = false;
        let walked = git2::Tree::walk(&content_tree, git2::TreeWalkMode::PreOrder, |dir, entry| {
            if git2::TreeEntry::kind(entry) != Some(git2::ObjectType::Blob) {
                return git2::TreeWalkResult::Ok;
            }
            let Ok(name) = git2::TreeEntry::name(entry) else {
                return git2::TreeWalkResult::Ok;
            };
            let rel = Path::join(Path::new(dir), name);
            let Some(ext) = Option::and_then(Path::extension(&rel), std::ffi::OsStr::to_str) else {
                return git2::TreeWalkResult::Ok;
            };
            if Option::is_none(&crate::commands::pipeline_format::detect_format(ext)) {
                return git2::TreeWalkResult::Ok;
            }
            read += 1;
            if read > MAX_FILES {
                exhausted = true;
                return git2::TreeWalkResult::Abort;
            }
            let Ok(blob) = git2::Repository::find_blob(repo, git2::TreeEntry::id(entry)) else {
                return git2::TreeWalkResult::Ok;
            };
            let id = Option::and_then(
                crate::commands::pipeline_scanner::story_meta_from_bytes(
                    &rel,
                    git2::Blob::content(&blob),
                ),
                |meta| crate::install::frontmatter_cache::story_meta_to_fields(meta).story_id,
            );
            if Option::as_deref(&id) == Some(story_id) {
                found = Some((rel, <[u8]>::to_vec(git2::Blob::content(&blob))));
                return git2::TreeWalkResult::Abort;
            }
            git2::TreeWalkResult::Ok
        });
        if let Some((rel, bytes)) = found {
            return Ok(Some((str::to_owned(team), rel, bytes)));
        }
        if exhausted {
            return Err(format!(
                "unavailable: no managed story with id '{story_id}' (the team's remote has too many files to search)"
            ));
        }
        drop(walked);
    }
    Ok(None)
}

/// The inbox's story open, for a story this Mac does not have: find it on the active org's
/// remote ([`find_upstream_story`]). The person's own open only: no page reaches it.
#[tauri::command]
pub async fn resolve_story_upstream(
    app: tauri::AppHandle,
    story_id: String,
) -> Result<UpstreamStory, String> {
    use tauri::Manager;
    let org = app
        .try_state::<crate::mcp::state::ActiveTeamState>()
        .and_then(|state| state.get())
        .map(|active| active.org_slug)
        .ok_or("unavailable: no active org")?;
    let (home, user_id) = super::route_to_context::resolve_ambient(&app).await?;
    let principal = crate::domain::Principal::from(user_id);
    let org_root = crate::context_repo::path_to_org_root(&home, &principal, &org)?;
    super::await_blocking("resolve_story_upstream", move || {
        find_upstream_story(&home, &org_root, &org, &story_id)
    })
    .await
}

#[cfg(test)]
mod tests;
