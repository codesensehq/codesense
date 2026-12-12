// SPDX-License-Identifier: MIT
//! The person's approvals of command (stdio) servers. A command server only starts from an entry
//! the person chose, and the first start of a given command waits for their approval
//! (`mcp_approve`). An approval holds for one server id and one command digest
//! ([`super::list::Command::digest`]), so a changed command needs approval again. Kept on this
//! Mac, in the app's own state, never in the team's context repo.
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct Stored {
    approved: BTreeSet<String>,
}

pub(crate) struct Approvals {
    /// `None` keeps approvals in memory only (tests).
    file: Option<PathBuf>,
    held: Mutex<Option<BTreeSet<String>>>,
}

fn key(id: &str, digest: &str) -> String {
    format!("{id}:{digest}")
}

impl Approvals {
    pub(crate) fn memory() -> Self {
        Self {
            file: None,
            held: Mutex::new(Some(BTreeSet::new())),
        }
    }

    pub(crate) fn file(path: PathBuf) -> Self {
        Self {
            file: Some(path),
            held: Mutex::new(None),
        }
    }

    /// The app's approvals, under the CodeSense home; in memory when there is no home.
    pub(crate) fn app() -> Self {
        match crate::commands::paths::codesense_home_dir() {
            Some(home) => Self::file(home.join("mcp-hub-approvals.json")),
            None => Self::memory(),
        }
    }

    fn with<T>(&self, f: impl FnOnce(&mut BTreeSet<String>) -> T) -> T {
        let mut held = self.held.lock().unwrap_or_else(|e| e.into_inner());
        let set = held.get_or_insert_with(|| {
            self.file
                .as_ref()
                .and_then(|path| std::fs::read_to_string(path).ok())
                .and_then(|text| serde_json::from_str::<Stored>(&text).ok())
                .map(|stored| stored.approved)
                .unwrap_or_default()
        });
        f(set)
    }

    pub(crate) fn approved(&self, id: &str, digest: &str) -> bool {
        self.with(|set| set.contains(&key(id, digest)))
    }

    /// Records the approval of `digest` for server `id`; the older approvals of `id` go, so the
    /// file holds one command per server. The file is written under the lock, so two approvals
    /// at once never write over each other.
    pub(crate) fn approve(&self, id: &str, digest: &str) -> Result<(), String> {
        let prefix = format!("{id}:");
        self.with(|set| {
            set.retain(|k| !k.starts_with(&prefix));
            set.insert(key(id, digest));
            match &self.file {
                Some(path) => save(path, set),
                None => Ok(()),
            }
        })
    }
}

#[derive(serde::Serialize)]
struct StoredRef<'a> {
    approved: &'a BTreeSet<String>,
}

/// Writes `approved` to `path` through a partial file and a rename. Called under the lock.
fn save(path: &Path, approved: &BTreeSet<String>) -> Result<(), String> {
    const FAILED: &str = "the approval could not be saved";
    let text = serde_json::to_string_pretty(&StoredRef { approved }).map_err(|_| FAILED)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|_| FAILED)?;
    }
    let partial = path.with_extension("json.partial");
    std::fs::write(&partial, text)
        .and_then(|()| std::fs::rename(&partial, path))
        .map_err(|_| FAILED.to_string())
}
