// SPDX-License-Identifier: MIT
//! Which code may open a native file watch.
//!
//! On macOS a `notify` watch is an FSEvents stream over the whole folder, recursive or not:
//! `NonRecursive` only filters in the app. A watch on `~/.codesense` or the profile folder puts
//! every write under them (databases, logs, git in every clone, the browser profile) through
//! fseventsd, which grew to tens of GB with streams on both. Native watches are created only
//! by the content engine's one watcher, the open editor's worktree watch, a running session's
//! log, and the agent-session lookup. Anything else re-reads when asked or on focus. The
//! configuration files under `~/.codesense` are routed to the live hub without a watch.
//!
//! Std-only, like the other guards: point `CODESENSE_GUARD_ROOT` at another `src-tauri` to run it
//! on that tree.

use codesense_guards::guard_support::app_root;
use std::fs;
use std::path::{Path, PathBuf};

/// The files allowed to create a native watcher, relative to `src-tauri`.
const ALLOWED: &[&str] = &[
    "src/content_engine/watcher.rs",
    "src/session_text.rs",
    "src/commands/claude_session.rs",
    "crates/codesense-fs-core/src/watch.rs",
];

/// `text` without `//` comments, so prose that names a watcher doesn't count.
fn code_only(text: &str) -> String {
    text.lines()
        .map(|line| match line.find("//") {
            Some(at) => &line[..at],
            None => line,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if path
                .file_name()
                .is_some_and(|name| name == "target" || name == "tests")
            {
                continue;
            }
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn only_the_listed_files_open_a_native_watch() {
    let app = app_root();
    let mut files = Vec::new();
    rust_files(&app.join("src"), &mut files);
    rust_files(&app.join("crates"), &mut files);
    let mut offenders: Vec<String> = files
        .iter()
        .filter(|path| {
            fs::read_to_string(path).is_ok_and(|text| {
                let code = code_only(&text);
                code.contains("RecommendedWatcher::new(")
                    || code.contains("recommended_watcher(")
                    || code.contains("FsEventWatcher::new(")
                    || code.contains("PollWatcher::new(")
            })
        })
        .map(|path| {
            path.strip_prefix(&app)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/")
        })
        .filter(|path| !ALLOWED.contains(&path.as_str()))
        .collect();
    offenders.sort();
    assert!(
        offenders.is_empty(),
        "a native file watch outside the allowed files: {offenders:?}. On macOS it is a stream \
         over the whole folder; re-read on focus or when asked instead"
    );
}

#[test]
fn configuration_files_are_routed_without_a_watch() {
    let text = fs::read_to_string(app_root().join("src/commands/scratch_watch.rs")).unwrap();
    let code = code_only(&text);
    let start = code
        .find("fn register_configuration_file<")
        .expect("register_configuration_file is gone from scratch_watch.rs");
    let rest = &code[start..];
    let end = rest[1..].find("\npub").map_or(rest.len(), |at| at + 1);
    assert!(
        !rest[..end].contains(".watch("),
        "a configuration file's folder is `~/.codesense` itself: route it, don't watch it"
    );
}
