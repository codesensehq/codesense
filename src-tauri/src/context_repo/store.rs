// SPDX-License-Identifier: MIT
//! The seam between the context repo's path layer and where its files live.
//!
//! The path layer (layout detection, read-through, write targets) asks a
//! [`ContextStore`] for files by repo-relative path instead of touching the
//! disk itself, so a repo kept somewhere other than a git working tree can sit
//! behind the same trait. [`GitWorktreeStore`] is the one store today: files
//! are `std::fs` on the working tree, and `watch`, `history` and `pending_share`
//! hand over to the watcher, history and publish-set code that already exist.

use std::io;
use std::path::{Path, PathBuf};

use crate::commands::context_repo_git::{
    context_repo_history_impl_for, HistoryBranches, HistoryPage,
};
use crate::commands::git_sync::publish_set_impl_for;
use crate::content_engine::watcher::{WatchDir, WatchOutcome, Watcher};
use crate::context_repo::caller_scope::CallerScope;

/// A context repo's files, addressed by path relative to the repo root.
// Only the git store implements it today; callers move onto the other methods later.
#[allow(dead_code)]
pub(crate) trait ContextStore {
    /// The file's bytes.
    fn read(&self, rel: &Path) -> io::Result<Vec<u8>>;
    /// Replace the file's bytes, creating its parent folders.
    fn write(&self, rel: &Path, bytes: &[u8]) -> io::Result<()>;
    /// The names inside the folder `rel` (`""` is the repo root), in no set
    /// order. An error when `rel` is not a folder.
    fn list(&self, rel: &Path) -> io::Result<Vec<String>>;
    /// Whether a file or folder exists at `rel`.
    fn exists(&self, rel: &Path) -> bool;
    /// Watch the folder `rel` with `watcher`.
    fn watch(
        &self,
        watcher: &Watcher,
        rel: &Path,
        recursive: bool,
    ) -> Result<WatchOutcome, crate::content_engine::Error>;
    /// The repo's change history, newest first, paged.
    fn history(
        &self,
        branches: &HistoryBranches,
        paths: Option<&[String]>,
        limit: usize,
        cursor: Option<&str>,
        scope: &CallerScope,
    ) -> Result<HistoryPage, String>;
    /// What sharing would send; sending is done outside the store today.
    fn pending_share(
        &self,
        workspace_ref: Option<String>,
        path_prefix: Option<&str>,
        scope: &CallerScope,
    ) -> Result<crate::commands::git_sync::PublishSet, String>;
}

impl dyn ContextStore {
    /// The store for the context repo checked out at `root`.
    pub(crate) fn for_root(root: &Path) -> GitWorktreeStore {
        GitWorktreeStore {
            root: root.to_path_buf(),
        }
    }
}

/// A context repo kept in a git working tree.
#[derive(Debug, Clone)]
pub(crate) struct GitWorktreeStore {
    root: PathBuf,
}

impl ContextStore for GitWorktreeStore {
    fn read(&self, rel: &Path) -> io::Result<Vec<u8>> {
        std::fs::read(self.root.join(rel))
    }

    fn write(&self, rel: &Path, bytes: &[u8]) -> io::Result<()> {
        let path = self.root.join(rel);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(path, bytes)
    }

    fn list(&self, rel: &Path) -> io::Result<Vec<String>> {
        Ok(std::fs::read_dir(self.root.join(rel))?
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect())
    }

    fn exists(&self, rel: &Path) -> bool {
        self.root.join(rel).exists()
    }

    fn watch(
        &self,
        watcher: &Watcher,
        rel: &Path,
        recursive: bool,
    ) -> Result<WatchOutcome, crate::content_engine::Error> {
        watcher.watch(WatchDir {
            path: self.root.join(rel),
            recursive,
        })
    }

    fn history(
        &self,
        branches: &HistoryBranches,
        paths: Option<&[String]>,
        limit: usize,
        cursor: Option<&str>,
        scope: &CallerScope,
    ) -> Result<HistoryPage, String> {
        context_repo_history_impl_for(&self.root, branches, paths, limit, cursor, scope)
    }

    fn pending_share(
        &self,
        workspace_ref: Option<String>,
        path_prefix: Option<&str>,
        scope: &CallerScope,
    ) -> Result<crate::commands::git_sync::PublishSet, String> {
        publish_set_impl_for(&self.root, workspace_ref, path_prefix, scope)
    }
}
