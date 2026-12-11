// SPDX-License-Identifier: MIT
//! What a file app's ⋯ does to its file, and what an agent's `file_*` tools do: rename, duplicate,
//! version history with restore, open in the default app and reveal.
//!
//! Each takes an absolute path in a context repo or a registered worktree (`files::file_zone`
//! says which, after that zone's gate). A context file renames through `move_content_file`, so
//! its projections and the saved groups that name it follow; a worktree file renames on disk and
//! `git` sees the move. The `_impl` functions hold what needs no app and are tested on their own.

use std::path::{Path, PathBuf};

use git2::{Oid, Repository, Sort};
use serde::Serialize;

use crate::commands::files::{self, FileZone};
use crate::shared::opener;

/// Revisions a history reads at most, and how many it reads when not told.
const HISTORY_DEFAULT: usize = 30;
const HISTORY_MAX: usize = 100;
/// Commits a history walks before it stops looking for more of the file's revisions.
const HISTORY_SCAN: usize = 5000;

/// A file that moved or was copied: where it was and where it is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMove {
    pub from: String,
    pub to: String,
}

/// One revision of a file: a commit that changed it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileRevision {
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    /// When it was committed, in unix milliseconds.
    pub at: i64,
    pub subject: String,
}

/// `new_name` as a bare file name, or why it is not one.
pub(crate) fn checked_name(new_name: &str) -> Result<&str, String> {
    let name = new_name.trim();
    if name.is_empty() {
        return Err("a file needs a name".into());
    }
    if name == "." || name == ".." || name.contains(['/', '\\', '\0']) || name.contains("..") {
        return Err("a file's name is a bare name: no folders, no `..`".into());
    }
    if name.chars().any(char::is_control) {
        return Err("a file's name holds no control character".into());
    }
    Ok(name)
}

/// Where `path` goes when renamed to `new_name`: the same folder.
pub(crate) fn renamed_path(path: &Path, new_name: &str) -> Result<PathBuf, String> {
    let name = checked_name(new_name)?;
    let parent = path
        .parent()
        .ok_or_else(|| format!("{} has no folder", path.display()))?;
    Ok(parent.join(name))
}

/// The first of `<stem> copy.<ext>`, `<stem> copy 2.<ext>`, … beside `path` that `exists` says is
/// free.
pub(crate) fn copy_target(path: &Path, exists: impl Fn(&Path) -> bool) -> PathBuf {
    let parent = path.parent().unwrap_or_else(|| Path::new(""));
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    (1..)
        .map(|n| match n {
            1 => parent.join(format!("{stem} copy{ext}")),
            n => parent.join(format!("{stem} copy {n}{ext}")),
        })
        .find(|candidate| !exists(candidate))
        .unwrap_or_else(|| parent.join(format!("{stem} copy{ext}")))
}

fn refuse_missing_file(path: &Path) -> Result<(), String> {
    if path.is_file() {
        Ok(())
    } else {
        Err(format!("{} is not a file", path.display()))
    }
}

/// Renames the file at `path` to `new_name` in its folder. Refuses a name already taken.
pub(crate) async fn rename(
    app: &tauri::AppHandle,
    path: &str,
    new_name: &str,
) -> Result<FileMove, String> {
    let from = PathBuf::from(path);
    let to = renamed_path(&from, new_name)?;
    let zone = files::file_zone(&from, app)?;
    refuse_missing_file(&from)?;
    if to.exists() {
        return Err(format!("{} already exists", to.display()));
    }
    let moved = FileMove {
        from: from.to_string_lossy().into_owned(),
        to: to.to_string_lossy().into_owned(),
    };
    match zone {
        FileZone::Context => {
            files::move_content_file(app.clone(), moved.from.clone(), moved.to.clone()).await?
        }
        FileZone::Worktree => {
            files::file_zone(&to, app)?;
            crate::commands::await_blocking("file_rename", move || rename_no_replace(&from, &to))
                .await?;
        }
    }
    Ok(moved)
}

/// Renames `from` to `to` unless `to` is taken, checked just before the rename on the blocking
/// pool, never on the async runtime.
fn rename_no_replace(from: &Path, to: &Path) -> Result<(), String> {
    if to.exists() {
        return Err(format!("{} already exists", to.display()));
    }
    std::fs::rename(from, to).map_err(|e| format!("failed to rename: {e}"))
}

/// Copies the file at `from` to the first free `<name> copy` beside it, with `write` (its zone's
/// writer): read, named and written in one step, so a copy made meanwhile is never overwritten.
fn copy_beside(
    from: &Path,
    write: impl FnOnce(&Path, &[u8]) -> Result<(), String>,
) -> Result<PathBuf, String> {
    refuse_missing_file(from)?;
    let bytes = std::fs::read(from).map_err(|e| format!("cannot read {}: {e}", from.display()))?;
    let to = copy_target(from, |p| p.exists());
    write(&to, &bytes)?;
    Ok(to)
}

/// Copies the file at `path` to a free `<name> copy` beside it.
pub(crate) async fn duplicate(app: &tauri::AppHandle, path: &str) -> Result<FileMove, String> {
    let from = PathBuf::from(path);
    let zone = files::file_zone(&from, app)?;
    let (app, source) = (app.clone(), from.clone());
    // The whole file is read on the blocking pool, never on the async runtime.
    let to = crate::commands::await_blocking("file_duplicate", move || {
        copy_beside(&source, |to, bytes| {
            files::write_file_any(&app, zone, to, bytes)
        })
    })
    .await?;
    Ok(FileMove {
        from: from.to_string_lossy().into_owned(),
        to: to.to_string_lossy().into_owned(),
    })
}

/// The repository holding `path` and the file's path in its work tree, when it is in one.
fn repo_of(path: &Path) -> Option<(Repository, PathBuf)> {
    let real = path.canonicalize().ok()?;
    let repo = Repository::discover(real.parent()?).ok()?;
    let workdir = repo.workdir()?.canonicalize().ok()?;
    let rel = real.strip_prefix(&workdir).ok()?.to_path_buf();
    Some((repo, rel))
}

fn blob_at(commit: &git2::Commit, rel: &Path) -> Option<Oid> {
    commit
        .tree()
        .ok()?
        .get_path(rel)
        .ok()
        .map(|entry| entry.id())
}

/// The commits that changed the file at `path`, newest first, at most `limit`. A file outside a
/// repository, or one it has never committed, has none. A commit counts when the file differs
/// from every parent, as `git log -- <path>` counts it; renames are not followed.
pub(crate) fn history_impl(path: &Path, limit: Option<usize>) -> Vec<FileRevision> {
    let limit = limit.unwrap_or(HISTORY_DEFAULT).clamp(1, HISTORY_MAX);
    let Some((repo, rel)) = repo_of(path) else {
        return Vec::new();
    };
    let Ok(mut walk) = repo.revwalk() else {
        return Vec::new();
    };
    if walk.push_head().is_err() || walk.set_sorting(Sort::TOPOLOGICAL | Sort::TIME).is_err() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for oid in walk.flatten().take(HISTORY_SCAN) {
        let Ok(commit) = repo.find_commit(oid) else {
            continue;
        };
        let here = blob_at(&commit, &rel);
        let changed = commit
            .parents()
            .map(|parent| blob_at(&parent, &rel))
            .all(|before| before != here);
        // A root commit that doesn't hold the file, or a commit that leaves it as it was.
        if !changed || (here.is_none() && commit.parent_count() == 0) {
            continue;
        }
        let sha = oid.to_string();
        out.push(FileRevision {
            short_sha: sha.chars().take(7).collect(),
            sha,
            author: commit.author().name().unwrap_or_default().to_owned(),
            at: commit.time().seconds() * 1000,
            subject: commit
                .summary()
                .ok()
                .flatten()
                .unwrap_or_default()
                .to_owned(),
        });
        if out.len() >= limit {
            break;
        }
    }
    out
}

/// The bytes of the file at `path` as commit `sha` held it, text or not.
pub(crate) fn revision_bytes_impl(path: &Path, sha: &str) -> Result<Vec<u8>, String> {
    let (repo, rel) =
        repo_of(path).ok_or_else(|| "this file is not in a repository".to_string())?;
    // A commit id from the file's own history, never a revision expression (`HEAD~3`, a branch).
    let commit = Result::ok(git2::Oid::from_str(sha))
        .filter(|_| sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()))
        .and_then(|oid| Result::ok(repo.find_commit(oid)))
        .ok_or_else(|| format!("no revision {sha}"))?;
    let entry = commit
        .tree()
        .and_then(|tree| tree.get_path(&rel))
        .map_err(|_| "the file is not in that revision".to_string())?;
    let blob = repo
        .find_blob(entry.id())
        .map_err(|_| "the file is not in that revision".to_string())?;
    Ok(blob.content().to_vec())
}

/// The text of the file at `path` as commit `sha` held it, for the history's preview.
pub(crate) fn revision_text_impl(path: &Path, sha: &str) -> Result<String, String> {
    let bytes = revision_bytes_impl(path, sha)?;
    if <[u8]>::contains(&bytes, &0) {
        return Err("that revision of the file is binary".into());
    }
    String::from_utf8(bytes).map_err(|_| "that revision is not UTF-8 text".into())
}

/// The history of the file at `path`, after the read gate.
pub(crate) fn history(
    app: &tauri::AppHandle,
    path: &str,
    limit: Option<usize>,
) -> Result<Vec<FileRevision>, String> {
    let path = PathBuf::from(path);
    files::file_zone(&path, app)?;
    Ok(history_impl(&path, limit))
}

/// The payload of the viewer's `file.renamed` request: in `team_key`'s tiles, a tab of
/// `from_key` moves onto `to_key`. The keys come from Rust, the one place a path's tile is named.
pub(crate) fn renamed_request(
    moved: &FileMove,
    team_key: &str,
    from_key: &str,
    to_key: &str,
) -> serde_json::Value {
    serde_json::json!({
        "from": moved.from,
        "to": moved.to,
        "teamKey": team_key,
        "fromKey": from_key,
        "toKey": to_key,
    })
}

/// The payload of the viewer's `file.writer` request: who wrote `path`, for its footer.
pub(crate) fn writer_request(paths: &[&str], name: &str) -> serde_json::Value {
    serde_json::json!({ "path": paths, "name": name })
}

#[tauri::command]
pub async fn file_rename(
    app: tauri::AppHandle,
    path: String,
    new_name: String,
) -> Result<FileMove, String> {
    rename(&app, &path, &new_name).await
}

#[tauri::command]
pub async fn file_duplicate(app: tauri::AppHandle, path: String) -> Result<FileMove, String> {
    duplicate(&app, &path).await
}

#[tauri::command]
pub async fn file_history(
    app: tauri::AppHandle,
    path: String,
    limit: Option<usize>,
) -> Result<Vec<FileRevision>, String> {
    crate::commands::await_blocking("file_history", move || history(&app, &path, limit)).await
}

/// The text of the file at `path` in revision `sha`, for the history's preview.
#[tauri::command]
pub async fn file_revision_text(
    app: tauri::AppHandle,
    path: String,
    sha: String,
) -> Result<String, String> {
    crate::commands::await_blocking("file_revision_text", move || {
        let path = PathBuf::from(path);
        files::file_zone(&path, &app)?;
        revision_text_impl(&path, &sha)
    })
    .await
}

/// Writes revision `sha` of the file at `path` over it, byte for byte: a Word or Excel file too.
#[tauri::command]
pub async fn file_restore_revision(
    app: tauri::AppHandle,
    path: String,
    sha: String,
) -> Result<(), String> {
    crate::commands::await_blocking("file_restore_revision", move || {
        let path = PathBuf::from(path);
        let zone = files::file_zone(&path, &app)?;
        let bytes = revision_bytes_impl(&path, &sha)?;
        files::write_file_any(&app, zone, &path, &bytes)
    })
    .await
}

/// Opens the file at `path` in the app the OS has for its type. A program or script is refused.
#[tauri::command]
pub async fn file_open_default(app: tauri::AppHandle, path: String) -> Result<(), String> {
    launch(&app, path, "file_open_default", false).await
}

/// Selects the file at `path` in the OS file manager.
#[tauri::command]
pub async fn file_reveal(app: tauri::AppHandle, path: String) -> Result<(), String> {
    launch(&app, path, "file_reveal", true).await
}

async fn launch(
    app: &tauri::AppHandle,
    path: String,
    label: &'static str,
    reveal: bool,
) -> Result<(), String> {
    let app = app.clone();
    crate::commands::await_blocking(label, move || {
        let file = PathBuf::from(&path);
        files::file_zone(&file, &app)?;
        let req = if reveal {
            opener::Open::Reveal(&file)
        } else {
            opener::Open::Default(&file)
        };
        let facts = opener::HostFacts::gather(&req);
        let launches = opener::plans(std::env::consts::OS, req, &facts, &opener::HostFs)
            .map_err(|e| e.to_string())?;
        opener::spawn_first(&launches, &opener::HostSpawn)
            .map_err(|e| format!("failed to open the file: {e}"))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::Signature;

    fn commit_file(repo: &Repository, name: &str, text: &str, msg: &str) -> Oid {
        std::fs::write(repo.workdir().unwrap().join(name), text).unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new(name)).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let sig = Signature::now("Ada", "ada@example.com").unwrap();
        let parent = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
        let parents: Vec<&git2::Commit> = parent.iter().collect();
        repo.commit(Some("HEAD"), &sig, &sig, msg, &tree, &parents)
            .unwrap()
    }

    #[test]
    fn a_copy_never_overwrites_one_already_there() {
        let dir = tempfile::tempdir().unwrap();
        let from = dir.path().join("plan.docx");
        std::fs::write(&from, b"original").unwrap();
        std::fs::write(dir.path().join("plan copy.docx"), b"someone's copy").unwrap();
        let to = copy_beside(&from, |to, bytes| {
            std::fs::write(to, bytes).map_err(|e| e.to_string())
        })
        .unwrap();
        assert_eq!(to, dir.path().join("plan copy 2.docx"));
        assert_eq!(std::fs::read(&to).unwrap(), b"original");
        assert_eq!(
            std::fs::read(dir.path().join("plan copy.docx")).unwrap(),
            b"someone's copy"
        );
        assert!(copy_beside(&dir.path().join("gone.docx"), |_, _| Ok(())).is_err());
    }

    #[test]
    fn a_rename_never_replaces_a_file_already_there() {
        let dir = tempfile::tempdir().unwrap();
        let (from, taken) = (dir.path().join("a.md"), dir.path().join("b.md"));
        std::fs::write(&from, "a").unwrap();
        std::fs::write(&taken, "b").unwrap();
        assert!(rename_no_replace(&from, &taken)
            .unwrap_err()
            .contains("already exists"));
        assert_eq!(std::fs::read_to_string(&taken).unwrap(), "b");
        let free = dir.path().join("c.md");
        rename_no_replace(&from, &free).unwrap();
        assert_eq!(std::fs::read_to_string(&free).unwrap(), "a");
        assert!(!from.exists());
    }

    #[test]
    fn a_new_name_is_a_bare_name() {
        assert_eq!(checked_name(" plan.md ").unwrap(), "plan.md");
        for bad in [
            "", "  ", ".", "..", "a/b.md", "a\\b.md", "../b.md", "a\0b", "a..b",
        ] {
            assert!(checked_name(bad).is_err(), "{bad:?}");
        }
        assert_eq!(
            renamed_path(Path::new("/w/src/a.ts"), "b.ts").unwrap(),
            PathBuf::from("/w/src/b.ts")
        );
    }

    #[test]
    fn a_copy_takes_the_first_free_name_beside_the_file() {
        let taken = [
            PathBuf::from("/w/plan copy.md"),
            PathBuf::from("/w/plan copy 2.md"),
        ];
        let target = copy_target(Path::new("/w/plan.md"), |p| taken.iter().any(|t| t == p));
        assert_eq!(target, PathBuf::from("/w/plan copy 3.md"));
        assert_eq!(
            copy_target(Path::new("/w/Makefile"), |_| false),
            PathBuf::from("/w/Makefile copy")
        );
    }

    #[test]
    fn history_lists_the_commits_that_changed_the_file_newest_first() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        commit_file(&repo, "a.md", "one", "add a");
        commit_file(&repo, "b.md", "other", "add b");
        let second = commit_file(&repo, "a.md", "two", "edit a");
        commit_file(&repo, "b.md", "other 2", "edit b");

        let revisions = history_impl(&dir.path().join("a.md"), None);
        let subjects: Vec<&str> = revisions.iter().map(|r| r.subject.as_str()).collect();
        assert_eq!(subjects, ["edit a", "add a"]);
        assert_eq!(revisions[0].sha, second.to_string());
        assert_eq!(revisions[0].short_sha.len(), 7);
        assert_eq!(revisions[0].author, "Ada");
        assert!(revisions[0].at > 0);

        assert_eq!(history_impl(&dir.path().join("a.md"), Some(1)).len(), 1);
    }

    #[test]
    fn history_is_empty_outside_a_repository_and_for_an_untracked_file() {
        let loose = tempfile::tempdir().unwrap();
        std::fs::write(loose.path().join("a.md"), "x").unwrap();
        assert!(history_impl(&loose.path().join("a.md"), None).is_empty());

        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        commit_file(&repo, "a.md", "one", "add a");
        std::fs::write(dir.path().join("new.md"), "x").unwrap();
        assert!(history_impl(&dir.path().join("new.md"), None).is_empty());
        assert!(history_impl(&dir.path().join("gone.md"), None).is_empty());
    }

    #[test]
    fn a_revision_reads_back_as_the_file_was_then() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let first = commit_file(&repo, "a.md", "one", "add a");
        commit_file(&repo, "a.md", "two", "edit a");
        let path = dir.path().join("a.md");
        assert_eq!(
            revision_text_impl(&path, &first.to_string()).unwrap(),
            "one"
        );
        assert!(revision_text_impl(&path, "deadbeef").is_err());
        assert!(revision_text_impl(&dir.path().join("other.md"), &first.to_string()).is_err());
    }

    #[test]
    fn the_viewer_is_told_what_moved_and_who_wrote() {
        let moved = FileMove {
            from: "/w/a.md".into(),
            to: "/w/b.md".into(),
        };
        // The same fixture the viewer's tests read, so a field renamed on one side fails both.
        let wire: serde_json::Value =
            serde_json::from_str(include_str!("../../../tests/fixtures/file-requests.json"))
                .unwrap();
        assert_eq!(
            renamed_request(&moved, "o:t", "doc:o:t/a.md", "doc:o:t/b.md"),
            wire["renamed"]["args"]
        );
        assert_eq!(
            writer_request(&["/w/a.md", "/w/b.md"], "Ada"),
            wire["writer"]["args"]
        );
    }

    #[test]
    fn a_revision_is_a_commit_id_never_an_expression() {
        let dir = tempfile::tempdir().unwrap();
        let repo = git2::Repository::init(dir.path()).unwrap();
        let file = dir.path().join("a.docx");
        let sig = git2::Signature::now("t", "t@example.invalid").unwrap();
        let mut parent: Option<git2::Oid> = None;
        for bytes in [&b"PK\x03\x04 one"[..], &b"PK\x03\x04 two"[..]] {
            std::fs::write(&file, bytes).unwrap();
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("a.docx")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let parents: Vec<git2::Commit> = parent
                .iter()
                .map(|p| repo.find_commit(*p).unwrap())
                .collect();
            let refs: Vec<&git2::Commit> = parents.iter().collect();
            parent = Some(
                repo.commit(Some("HEAD"), &sig, &sig, "c", &tree, &refs)
                    .unwrap(),
            );
        }
        let head = parent.unwrap().to_string();
        let file = std::fs::canonicalize(&file).unwrap();
        assert_eq!(
            revision_bytes_impl(&file, &head).unwrap(),
            b"PK\x03\x04 two"
        );
        for expression in ["HEAD", "HEAD~1", "master", "main", &head[..7]] {
            assert!(
                revision_bytes_impl(&file, expression).is_err(),
                "{expression}"
            );
        }
    }
}
