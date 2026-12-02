// SPDX-License-Identifier: MIT
//! The worktree source-file watch commands. The watch itself —
//! registry, recursive root watch, git-ref watch, exclusion filter and 50 ms
//! debounce — lives in `codesense_fs_core::watch`; these wrappers run it on the
//! blocking pool and emit each change as the `worktree-file-change` event.

use std::path::{Path, PathBuf};

use codesense_fs_core::watch::{attach, detach, WorktreeFileChange, WorktreeWatchState};
use log::{debug, warn};
use tauri::{Emitter, Manager};

use crate::commands::await_blocking;

/// A worktree was opened at `cwd` (its top level or a subfolder): the listing's facts for it are
/// read again on the next listing, since a worktree with no live session is otherwise trusted
/// until its stamp moves. Returns the facts key the watch's events invalidate.
pub(crate) fn note_worktree_opened(cwd: &Path) -> PathBuf {
    let key = super::worktree_probe::cache_key(&super::worktree_probe::worktree_top(cwd));
    super::worktree_probe::invalidate_worktree(&key);
    key
}

/// Whether a watch event follows a move of the worktree's `HEAD` or `index` since the last event
/// (a `git switch`, a commit, a stage), so the roster's branch may be stale. `last` keeps the
/// stamp seen; the comparison is two `stat`s and runs only on events the watch delivers.
pub(crate) fn roster_moved(worktree: &Path, last: &mut Option<u64>) -> bool {
    let now = super::worktree_probe::facts_stamp(worktree);
    let moved = now.is_some() && now != *last;
    *last = now;
    moved
}

/// AC-1/AC-2/AC-6 — attach a lazy `notify` watcher rooted at the workspace's
/// worktree `cwd`; relevant changes emit `worktree-file-change { wsId,
/// changedPath }`. Returns the attach **token** the caller passes back to
/// `detach_worktree_watch` (ordering-safe teardown). Called when the inset opens.
#[tauri::command]
pub async fn lazy_attach_worktree_watch(
    app: tauri::AppHandle,
    ws_id: String,
    cwd: String,
) -> Result<u64, String> {
    // SLW-FX-24: `attach`'s `canonicalize` + recursive kernel-watch
    // registration is heavy on a fresh/large worktree, so run it on the Tokio
    // blocking pool via `await_blocking` — never inline on the async
    // command-dispatch worker (that inline body was the "freeze while it sets
    // up"). Mirrors the twin `lazy_attach_workspace` (`watch.rs:2595`).
    // `WorktreeWatchState` is Tauri-managed (a plain `Mutex` struct, NOT
    // `Arc`-backed), so — exactly like `lazy_attach_impl` — we re-derive it from
    // `app` INSIDE the closure rather than moving a borrowed `State` (not `Send`)
    // across the `spawn_blocking` boundary. The canonicalize→lock ordering inside
    // `attach` is untouched: the offload wraps the whole body.
    let cwd_for_log = cwd.clone();
    let ws_for_log = ws_id.clone();
    let token = await_blocking("lazy_attach_worktree_watch", move || {
        let state = app.state::<WorktreeWatchState>();
        let cwd_path = PathBuf::from(&cwd);
        let app_for_emit = app.clone();
        // The listing keys its cache by the worktree's top level, resolved; an inset can be
        // opened on a subfolder, so resolve the top level once here.
        let facts_key = note_worktree_opened(&cwd_path);
        let mut stamp = super::worktree_probe::facts_stamp(&facts_key);
        let emit = move |change: WorktreeFileChange| {
            // The watch already drops .git, node_modules, target and dist paths before this
            // point, so a build's churn never reaches here.
            super::worktree_probe::invalidate_worktree(&facts_key);
            // A branch moved here: the roster reloads as it does for an added or removed worktree.
            if roster_moved(&facts_key, &mut stamp) {
                super::worktree::emit_worktree_changed(&app_for_emit);
            }
            if let Err(e) = app_for_emit.emit("worktree-file-change", change) {
                warn!(target: "worktree_watch", "worktree-file-change emit failed: {e}");
            }
        };
        attach(&state, ws_id, &cwd_path, emit)
    })
    .await?;
    debug!(target: "worktree_watch", "attach ws_id={ws_for_log} cwd={cwd_for_log} token={token}");
    Ok(token)
}

/// AC-6 — detach the workspace's worktree watcher (inset close / teardown).
/// Token-matched + leak-free (drops the watcher, stopping the OS watch).
#[tauri::command]
pub async fn detach_worktree_watch(
    app: tauri::AppHandle,
    ws_id: String,
    token: u64,
) -> Result<(), String> {
    // SLW-FX-24: `detach` itself is cheap (lock + drop the watcher), but it
    // is offloaded through the SAME `await_blocking` gateway as attach so the pair
    // is symmetric and the RI-2 backstop covers both — neither half can be
    // silently re-inlined onto the async plane. Re-derive the managed state inside
    // the closure (the borrowed `State` is not `Send`).
    let ws_for_log = ws_id.clone();
    await_blocking("detach_worktree_watch", move || {
        let state = app.state::<WorktreeWatchState>();
        detach(&state, &ws_id, token);
        Ok(())
    })
    .await?;
    debug!(target: "worktree_watch", "detach ws_id={ws_for_log} token={token}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn git(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    }

    /// A clone with one commit and a linked worktree on `feat/a`, as CodeSense makes them.
    fn clone_with_linked_worktree(root: &Path) -> PathBuf {
        let clone = root.join("clone");
        std::fs::create_dir_all(&clone).unwrap();
        git(&clone, &["init", "--initial-branch=main"]);
        git(&clone, &["config", "user.email", "test@test.com"]);
        git(&clone, &["config", "user.name", "Test"]);
        std::fs::write(clone.join("README.md"), "init").unwrap();
        git(&clone, &["add", "."]);
        git(&clone, &["commit", "-m", "init"]);
        let worktree = root.join("wt");
        git(
            &clone,
            &[
                "worktree",
                "add",
                "-b",
                "feat/a",
                worktree.to_str().unwrap(),
            ],
        );
        worktree
    }

    #[test]
    fn a_branch_switch_seen_by_the_watch_nudges_the_roster_once() {
        let dir = tempdir().unwrap();
        let worktree = clone_with_linked_worktree(dir.path());
        let mut last = crate::commands::worktree_probe::facts_stamp(&worktree);
        assert!(
            last.is_some(),
            "a linked worktree has a HEAD and index stamp"
        );

        // An event with the stamp unchanged (a source edit) nudges nothing.
        std::fs::write(worktree.join("README.md"), "edited").unwrap();
        assert!(!roster_moved(&worktree, &mut last));

        // A real `git switch` rewrites the worktree's HEAD: the next event nudges, once.
        git(&worktree, &["switch", "-c", "feat/a-longer-name"]);
        assert!(roster_moved(&worktree, &mut last));
        assert!(!roster_moved(&worktree, &mut last));
    }

    #[tokio::test]
    async fn attach_offloads_through_await_blocking_and_returns_token() {
        // SLW-FX-24 (AC-1): the attach must run on the blocking pool. Drive
        // `attach` through the SAME `await_blocking` wrapper the production
        // command now uses, moving an owned state handle + `PathBuf` + emit sink
        // across the `spawn_blocking` boundary — this compiles ONLY if the whole
        // body is `Send + 'static`, which is exactly the offload contract. Assert
        // it still mints a valid monotonic token and registers one live watch.
        // (Real notify FS-event delivery is intentionally not awaited here — it is
        // timing-nondeterministic per AC-6; the classify/emit contract is covered
        // byte-for-byte by the `codesense_fs_core::watch` tests.)
        let dir = tempdir().unwrap();
        let state = std::sync::Arc::new(WorktreeWatchState::default());
        let state_for_closure = state.clone();
        let cwd = dir.path().to_path_buf();
        let token = crate::commands::await_blocking("lazy_attach_worktree_watch", move || {
            attach(&state_for_closure, "ws-1".into(), &cwd, |_| {})
        })
        .await
        .unwrap();
        assert!(token >= 1, "attach must mint a valid monotonic token");
        assert_eq!(
            state.live_watch_count(),
            1,
            "attach through the blocking pool must register exactly one live watch",
        );
    }
}
