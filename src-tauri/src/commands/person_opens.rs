// SPDX-License-Identifier: MIT
//! Files the person opened in CodeSense from outside every context (Finder, a drop on the tiles,
//! a file picker, Recent): for this run of the app, the main window's own reader may read each
//! one ([`crate::commands::files`]'s unscoped gate). Nothing else may.
//!
//! - **The person only.** Only the app's own windows can call [`grant_person_open`] (pages and
//!   agent frames get no IPC). An agent's MCP open never grants, and the scoped reader that agent
//!   and page file tools use never reads this list.
//! - **One file, as it resolves.** A grant names one regular file by its canonical path. A
//!   directory is never granted, and a path is admitted only when it resolves to a granted file,
//!   so a symlink can't lead anywhere else.
//! - **In memory.** Nothing is saved: reopening from Recent grants again on the person's click.
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

static GRANTED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

fn granted() -> MutexGuard<'static, HashSet<PathBuf>> {
    Mutex::lock(&GRANTED).unwrap_or_else(PoisonError::into_inner)
}

/// The regular file `path` resolves to, or why it can't be granted.
fn real_file(path: &Path) -> Result<PathBuf, String> {
    let real = std::fs::canonicalize(path)
        .map_err(|e| format!("can't open {}: {e}", Path::display(path)))?;
    if !Path::is_file(&real) {
        return Err(format!("not a file: {}", Path::display(path)));
    }
    Ok(real)
}

/// Lets the main window read the file at `path`, as it resolves. Answers its canonical path.
pub(crate) fn grant(path: &Path) -> Result<PathBuf, String> {
    let real = real_file(path)?;
    HashSet::insert(&mut granted(), PathBuf::clone(&real));
    Ok(real)
}

/// Whether `path` resolves to a file the person opened. With nothing granted, it reads nothing
/// from disk.
pub(crate) fn is_granted(path: &Path) -> bool {
    if HashSet::is_empty(&granted()) {
        return false;
    }
    Result::ok(real_file(path)).is_some_and(|real| HashSet::contains(&granted(), &real))
}

/// The person opened `path` from outside every context: the main window may read it for this
/// run. Answers its canonical path.
#[tauri::command]
pub async fn grant_person_open(path: String) -> Result<String, String> {
    grant(Path::new(&path)).map(|real| Path::to_string_lossy(&real).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, name).unwrap();
        path
    }

    #[test]
    fn person_opens_grant_one_file_and_not_its_neighbours() {
        let tmp = tempfile::tempdir().unwrap();
        let opened = file(tmp.path(), "opened.md");
        let neighbour = file(tmp.path(), "neighbour.md");
        assert!(!is_granted(&opened));
        assert_eq!(grant(&opened).unwrap(), opened.canonicalize().unwrap());
        assert!(is_granted(&opened));
        assert!(!is_granted(&neighbour));
    }

    #[test]
    fn person_opens_never_grant_a_folder_or_a_missing_file() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(grant(tmp.path()).unwrap_err().contains("not a file"));
        assert!(grant(&tmp.path().join("missing.md")).is_err());
        assert!(!is_granted(tmp.path()));
    }

    #[cfg(unix)]
    #[test]
    fn person_opens_follow_a_file_as_it_resolves() {
        let tmp = tempfile::tempdir().unwrap();
        let opened = file(tmp.path(), "real.md");
        let other = file(tmp.path(), "other.md");
        let link = tmp.path().join("link.md");
        std::os::unix::fs::symlink(&opened, &link).unwrap();
        grant(&opened).unwrap();
        // A link to the granted file reads it; the same name pointed elsewhere reads nothing.
        assert!(is_granted(&link));
        std::fs::remove_file(&link).unwrap();
        std::os::unix::fs::symlink(&other, &link).unwrap();
        assert!(!is_granted(&link));
        // A link granted is the file it resolves to, not the link.
        let other_link = tmp.path().join("other-link.md");
        std::os::unix::fs::symlink(&other, &other_link).unwrap();
        grant(&other_link).unwrap();
        assert!(is_granted(&other));
    }
}
