// SPDX-License-Identifier: MIT
//! Files the person opens with CodeSense from Finder ("Open With", or a file dropped on the Dock
//! icon). The bundle lists CodeSense as an alternate viewer for the types it shows well, never as
//! their default app. Each opened file is the person's own act, so it is granted
//! ([`crate::commands::person_opens`]) and queued for the main window, which opens it as a tile
//! (`take_finder_opens`, read on start and on each [`FINDER_OPENS_EVENT`]).
//!
//! Only `file:` URLs are taken: a link of any other scheme, a `codesense:` one included, opens
//! nothing here, so this is no link handler.
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

/// Tells the main window that Finder opened files: it takes them with `take_finder_opens`.
pub(crate) const FINDER_OPENS_EVENT: &str = "files:finder-opened";

static PENDING: LazyLock<Mutex<Vec<String>>> = LazyLock::new(|| Mutex::new(Vec::new()));

fn pending() -> MutexGuard<'static, Vec<String>> {
    Mutex::lock(&PENDING).unwrap_or_else(PoisonError::into_inner)
}

/// The local files among `urls`. Any URL that isn't `file:` is left out.
pub(crate) fn file_paths(urls: &[url::Url]) -> Vec<PathBuf> {
    Iterator::collect(Iterator::filter_map(urls.iter(), |url| {
        if url::Url::scheme(url) != "file" {
            return None;
        }
        Result::ok(url::Url::to_file_path(url))
    }))
}

/// Grants each of `paths` and queues it for the main window. Answers how many were queued: a
/// folder or a missing file is left out.
pub(crate) fn queue(paths: &[PathBuf]) -> usize {
    let granted: Vec<String> = Iterator::collect(Iterator::filter_map(paths.iter(), |path| {
        let real = Result::ok(crate::commands::person_opens::grant(path))?;
        Some(Path::to_string_lossy(&real).into_owned())
    }));
    let count = granted.len();
    Vec::extend(&mut pending(), granted);
    count
}

/// The run loop's events this module handles: on macOS, the files Finder opens with the app.
pub(crate) fn on_run_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, event: &tauri::RunEvent) {
    #[cfg(target_os = "macos")]
    if let tauri::RunEvent::Opened { urls } = event {
        if queue(&file_paths(urls)) > 0 {
            use tauri::Emitter;
            let _ = app.emit_to("main", FINDER_OPENS_EVENT, ());
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, event);
}

/// The files Finder opened that the main window hasn't taken yet, oldest first. Taking them
/// empties the queue.
#[tauri::command]
pub async fn take_finder_opens() -> Vec<String> {
    std::mem::take(&mut *pending())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> url::Url {
        url::Url::parse(s).unwrap()
    }

    #[test]
    fn finder_opens_take_only_local_files() {
        let paths = file_paths(&[
            url("file:///Volumes/Shared/notes.md"),
            url("codesense://beta/activate?code=x"),
            url("https://example.com/a.md"),
        ]);
        assert_eq!(paths, vec![PathBuf::from("/Volumes/Shared/notes.md")]);
    }

    #[test]
    fn finder_opens_grant_and_queue_files_but_not_folders() {
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("opened-from-finder.md");
        std::fs::write(&file, "x").unwrap();
        let before = tauri::async_runtime::block_on(take_finder_opens());
        drop(before);
        assert_eq!(queue(&[file.clone(), tmp.path().to_path_buf()]), 1);
        assert!(crate::commands::person_opens::is_granted(&file));
        let taken = tauri::async_runtime::block_on(take_finder_opens());
        assert!(
            taken.iter().any(|p| p.ends_with("opened-from-finder.md")),
            "{taken:?}"
        );
        assert!(tauri::async_runtime::block_on(take_finder_opens()).is_empty());
    }
}
