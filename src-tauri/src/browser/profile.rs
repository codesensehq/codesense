// SPDX-License-Identifier: MIT
//! The Browser's profile: one per CodeSense user, kept across restarts, in the person's own
//! CodeSense folder (`~/.codesense/users/<user>/browser.noindex`, the engine's data in its
//! `Default`), never in a repo, a temp dir or the app's cache folder (which macOS may purge). The
//! folder is owner-only, `.noindex` keeps Spotlight out, and Time Machine is told to skip it: it
//! holds cookies.
//!
//! Clear browsing data clears what it can at once through the running engine (cookies, the HTTP
//! cache, the storage of the origins it knows). What only the profile's files hold is cleared at
//! the next start, before the engine opens them: a marker in the root records what is owed.
// Only the engine opens the profile; without it, Clear browsing data only owes the clear.
#![cfg_attr(
    not(all(target_os = "macos", feature = "browser-engine")),
    allow(dead_code)
)]
use std::path::{Path, PathBuf};

/// The root's name in the user's folder; `.noindex` keeps Spotlight out of it.
pub(crate) const ROOT: &str = "browser.noindex";
const PROFILE: &str = "profile";
const PENDING: &str = "clear-pending.json";

/// What one Clear browsing data asks for.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct ClearKinds {
    /// Cookies and site data (local storage, IndexedDB, service workers…).
    pub(crate) cookies: bool,
    /// Cached images and files.
    pub(crate) cache: bool,
}

/// `~/.codesense/users/<user>/browser.noindex`.
pub(crate) fn root(codesense_home: &Path, user_id: u64) -> PathBuf {
    codesense_home
        .join("users")
        .join(user_id.to_string())
        .join(ROOT)
}

/// The engine's profile folder inside `root`.
pub(crate) fn profile(root: &Path) -> PathBuf {
    root.join(PROFILE)
}

/// Where the engine keeps the person's data: its `Default` profile in `root` (the folder it is
/// given as its cache path, [`profile`], stays empty).
fn data(root: &Path) -> PathBuf {
    root.join("Default")
}

/// Whether this user has used the Browser: the engine has kept data for them.
pub(crate) fn used(root: &Path) -> bool {
    data(root).is_dir()
}

/// The active CodeSense user's root, made owner-only.
pub(crate) fn root_for<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    let home = crate::commands::paths::codesense_home_dir()
        .ok_or("the CodeSense folder is unavailable (HOME unset?)")?;
    let user = crate::commands::local_profile::active(app)?
        .principal
        .numeric_id()?;
    let root = root(&home, user);
    crate::commands::paths::ensure_private_dir(&root)?;
    Ok(root)
}

/// Makes the profile folder, keeps it out of backups, and clears what an earlier Clear owed.
/// Runs before the engine opens the profile.
pub(crate) fn prepare(root: &Path) -> Result<PathBuf, String> {
    let profile = profile(root);
    crate::commands::paths::ensure_private_dir(&profile)?;
    exclude_from_backups(root);
    if let Some(kinds) = take_pending(root) {
        clear_files(root, kinds);
    }
    Ok(profile)
}

/// Records what the next start must clear from the profile's files (merged with anything owed).
pub(crate) fn owe(root: &Path, kinds: ClearKinds) -> Result<(), String> {
    let owed = read_pending(root).unwrap_or_default();
    let merged = ClearKinds {
        cookies: owed.cookies || kinds.cookies,
        cache: owed.cache || kinds.cache,
    };
    let text = serde_json::to_string(&merged).map_err(|e| e.to_string())?;
    std::fs::write(root.join(PENDING), text).map_err(|e| e.to_string())
}

fn read_pending(root: &Path) -> Option<ClearKinds> {
    let text = Result::ok(std::fs::read_to_string(root.join(PENDING)))?;
    Result::ok(serde_json::from_str(&text))
}

/// What is owed, removing the marker.
fn take_pending(root: &Path) -> Option<ClearKinds> {
    let kinds = read_pending(root);
    let _ = std::fs::remove_file(root.join(PENDING));
    kinds
}

/// The profile's own files for each kind, wherever Chromium keeps them (the profile folder, its
/// `Default` profile, or their `Network` folder).
const COOKIE_FILES: &[&str] = &[
    "Cookies",
    "Cookies-journal",
    "Local Storage",
    "Session Storage",
    "IndexedDB",
    "Service Worker",
    "File System",
    "databases",
    "WebStorage",
    "blob_storage",
    "Shared Dictionary",
    "shared_proto_db",
];
const CACHE_FILES: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "DawnCache",
    "GrShaderCache",
];

/// Deletes the profile files of `kinds`. Only names from the lists above, only inside `root`.
pub(crate) fn clear_files(root: &Path, kinds: ClearKinds) {
    let mut names: Vec<&str> = Vec::new();
    if kinds.cookies {
        names.extend_from_slice(COOKIE_FILES);
    }
    if kinds.cache {
        names.extend_from_slice(CACHE_FILES);
    }
    for base in [
        root.to_path_buf(),
        data(root),
        root.join("Network"),
        data(root).join("Network"),
    ] {
        for name in &names {
            let path = base.join(name);
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            let gone = if meta.is_dir() {
                std::fs::remove_dir_all(&path)
            } else {
                std::fs::remove_file(&path)
            };
            if let Err(e) = gone {
                log::warn!(target: "browser", "could not clear {path:?}: {e}");
            }
        }
    }
}

/// Asks Time Machine to skip the folder (best effort: a failure only means it is backed up).
fn exclude_from_backups(root: &Path) {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("/usr/bin/tmutil")
            .arg("addexclusion")
            .arg(root)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    #[cfg(not(target_os = "macos"))]
    let _ = root;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn touch(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn the_root_is_in_the_users_own_folder() {
        assert_eq!(
            root(Path::new("/h"), 42),
            PathBuf::from("/h/users/42/browser.noindex")
        );
        assert_eq!(
            profile(Path::new("/h/users/42/browser.noindex")),
            PathBuf::from("/h/users/42/browser.noindex/profile")
        );
    }

    #[test]
    fn an_owed_clear_runs_at_the_next_start_and_only_once() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        // Where the engine really keeps them: its `Default` profile in the root.
        let data = root.join("Default");
        touch(&data.join("Cookies"));
        touch(&data.join("Network").join("Cookies"));
        touch(&data.join("Local Storage").join("leveldb"));
        touch(&data.join("Cache").join("data_0"));
        touch(&data.join("Bookmarks-not-ours"));
        owe(
            root,
            ClearKinds {
                cookies: true,
                cache: false,
            },
        )
        .unwrap();
        owe(
            root,
            ClearKinds {
                cookies: false,
                cache: true,
            },
        )
        .unwrap();
        prepare(root).unwrap();
        assert!(!data.join("Cookies").exists());
        assert!(!data.join("Network/Cookies").exists());
        assert!(!data.join("Local Storage").exists());
        assert!(!data.join("Cache").exists());
        // Only the listed kinds go.
        assert!(data.join("Bookmarks-not-ours").exists());
        // The marker is gone: a later start clears nothing more.
        assert!(!root.join(PENDING).exists());
    }

    #[test]
    fn cache_only_keeps_cookies() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let data = root.join("Default");
        touch(&data.join("Cookies"));
        touch(&data.join("Cache").join("x"));
        clear_files(
            root,
            ClearKinds {
                cookies: false,
                cache: true,
            },
        );
        assert!(data.join("Cookies").exists());
        assert!(!data.join("Cache").exists());
    }

    /// Only the engine's own data counts as having used the Browser: the folders made before it
    /// opens the profile don't.
    #[test]
    fn used_means_the_engine_kept_data() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        prepare(root).unwrap();
        assert!(!used(root), "a prepared root alone is not a Browser user");
        std::fs::create_dir_all(root.join("Default")).unwrap();
        assert!(used(root));
    }
}
