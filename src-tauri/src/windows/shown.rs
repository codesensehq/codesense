// SPDX-License-Identifier: MIT
//! "Shown": whether the app has hidden a window. Each registry entry carries `shown`, true at
//! creation and false only while the app has hidden that window; a minimize never changes it,
//! so a minimized window still shows its tile bodies. It is not AppKit's `isVisible` and not
//! the page's `visibilityState`. Every native hide or show of a window goes through [`hide`]
//! or [`show`] here, which set the flag first ([`set_shown`]); `app.hide()` / `app.show()` and
//! the app menu's Hide item hide the app, not a window, and change nothing. The `sites` test
//! holds both source trees to that.

use tauri::{Manager, Runtime, WebviewWindow};

use super::registry::WindowRegistry;

/// Sets `label`'s `shown` flag. A change pushes that window's slice once.
pub fn set_shown<R: Runtime>(app: &tauri::AppHandle<R>, label: &str, shown: bool) {
    let Some(registry) = Manager::try_state::<WindowRegistry>(app) else {
        return;
    };
    if let Err(e) = WindowRegistry::set_shown(&registry, app, label, shown) {
        log::debug!(target: "windows", "shown {label} = {shown} not recorded: {e}");
    }
}

/// Marks `window` shown, then shows it natively.
pub fn show<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    set_shown(Manager::app_handle(window), WebviewWindow::label(window), true);
    WebviewWindow::show(window)
}

/// Marks `window` not shown, then hides it natively.
pub fn hide<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    set_shown(Manager::app_handle(window), WebviewWindow::label(window), false);
    WebviewWindow::hide(window)
}

/// The frontend's native show of its own window (`showWindow()` in
/// `src/shared/windows/show-window.ts`): marks the caller shown, then shows it. It shows only
/// the caller, so any window may call it. The caller keeps its own unminimize and focus.
#[tauri::command]
pub fn window_show_self(window: WebviewWindow) -> Result<(), String> {
    show(&window).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::super::registry::test_host::Recorder;
    use super::super::registry::WindowRegistry;
    use super::super::MAIN_LABEL;

    fn slice_shown(reg: &WindowRegistry, label: &str) -> bool {
        reg.get_slice(MAIN_LABEL, label).expect("slice").shown
    }

    #[test]
    fn a_new_entry_is_shown() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        reg.add_satellite(&host, "pane-a").expect("added");
        assert!(slice_shown(&reg, MAIN_LABEL));
        assert!(slice_shown(&reg, "pane-a"));
    }

    #[test]
    fn set_shown_false_pushes_the_slice_once_to_that_window() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        reg.add_satellite(&host, "pane-a").expect("added");
        host.clear();
        reg.set_shown(&host, "pane-a", false).expect("set");
        let sent: Vec<String> = host.sent_to().into_iter().map(|(l, _)| l).collect();
        assert_eq!(sent, ["pane-a"]);
        assert!(!slice_shown(&reg, "pane-a"));
        assert!(slice_shown(&reg, MAIN_LABEL));
        host.clear();
        reg.set_shown(&host, "pane-a", false).expect("set again");
        assert!(host.sent_to().is_empty(), "the same value pushes nothing");
    }

    #[test]
    fn a_minimize_leaves_it_shown() {
        // A minimize reaches no `set_shown`: no window event handler calls it, and the
        // unminimize-and-show that restores a window sets it true, which it already is.
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        reg.set_shown(&host, MAIN_LABEL, true).expect("set");
        assert!(host.sent_to().is_empty());
        assert!(slice_shown(&reg, MAIN_LABEL));
        let lib = crate::test_support::source_guard::production_text(include_str!("../lib.rs"));
        for line in lib.lines().filter(|l| l.contains("Minimized") || l.contains("minimize")) {
            assert!(!line.contains("set_shown"), "a minimize sets shown: {line}");
        }
    }

    #[test]
    fn an_unknown_window_is_refused_and_nothing_is_sent() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        assert!(reg.set_shown(&host, "pane-gone", false).is_err());
        assert!(host.sent_to().is_empty());
    }

    mod sites {
        use std::path::{Path, PathBuf};

        /// A native window hide or show, in Rust (method or path form) and TypeScript.
        const NEEDLES: [&str; 4] = [".hide()", ".show()", "::hide(", "::show("];

        /// Lines that hide or show something other than one window: the app (`app.hide()`,
        /// `app.show()`), the app menu's Hide item, a live frame, the e2e driver's hide-and-resume,
        /// and calls whose receiver is not a window.
        const ALLOWED: [(&str, &str); 10] = [
            ("src-tauri/src/lib.rs", "app.show() } else { app.hide()"),
            // The focus surface's own `show`, which goes through `shown::show`.
            ("src-tauri/src/windows/focus_cmd.rs", "WindowSurface::show("),
            ("src-tauri/src/menu.rs", ".hide()"),
            // Split so this file is no caller in the image-reply scan (`agent_inbox` tests).
            (
                "src-tauri/src/mcp/workspace_chat_tools.rs",
                concat!("agent_media", "::show("),
            ),
            ("src-tauri/src/groups/commands.rs", "shown_in::show("),
            // An agent's cursor drawn over a Browser tab, not a window.
            ("src-tauri/src/commands/browser_drive.rs", "pointer::show("),
            ("src-tauri/src/session_usage/story_changes/git.rs", "Revwalk::hide("),
            ("src/features/dashboard/lib/frame-lifecycle.ts", "e.frame.hide()"),
            // e2e-only: the CLI workspace driver's hide-and-resume.
            ("src/app/e2e-cli-workspace-control.ts", "current.hide()"),
            ("src/app/e2e-cli-workspace-control.ts", "current.show()"),
        ];

        /// The two files that own a window's native hide and show.
        const OWNERS: [&str; 2] = [
            "src-tauri/src/windows/shown.rs",
            "src/shared/windows/show-window.ts",
        ];

        fn walk(dir: &Path, exts: &[&str], out: &mut Vec<PathBuf>) {
            for entry in std::fs::read_dir(dir).expect("source dir is readable") {
                let path = entry.expect("dir entry").path();
                if path.is_dir() {
                    walk(&path, exts, out);
                } else if path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| exts.contains(&e))
                {
                    out.push(path);
                }
            }
        }

        fn is_test_file(rel: &str) -> bool {
            rel.contains(".test.")
                || rel.ends_with("/tests.rs")
                || rel.contains("/tests/")
                || rel.starts_with("src/test/")
        }

        /// Production lines only: Rust `#[cfg(test)]` modules and `//` comments are dropped.
        fn code_lines(rel: &str, text: &str) -> Vec<String> {
            let text = if rel.ends_with(".rs") {
                crate::test_support::source_guard::production_text(text)
            } else {
                text.to_owned()
            };
            text.lines()
                .map(|l| l.split("//").next().unwrap_or("").to_owned())
                .collect()
        }

        #[test]
        fn every_native_window_hide_and_show_goes_through_shown() {
            let root = Path::new(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .expect("repo root");
            let mut hits = Vec::new();
            for (tree, exts) in [("src-tauri/src", &["rs"][..]), ("src", &["ts", "tsx"][..])] {
                let mut files = Vec::new();
                walk(&root.join(tree), exts, &mut files);
                assert!(files.len() > 50, "the walk of {tree} found {} files", files.len());
                for file in files {
                    let rel = file
                        .strip_prefix(root)
                        .expect("under root")
                        .to_string_lossy()
                        .replace('\\', "/");
                    if OWNERS.contains(&rel.as_str()) || is_test_file(&rel) {
                        continue;
                    }
                    let text = std::fs::read_to_string(&file).expect("readable");
                    for line in code_lines(&rel, &text) {
                        // A call routed through this file is not a native one.
                        let line = line.replace("shown::hide(", "").replace("shown::show(", "");
                        let native = NEEDLES.iter().any(|n| line.contains(n));
                        let allowed = ALLOWED
                            .iter()
                            .any(|(f, needle)| *f == rel && line.contains(needle));
                        if native && !allowed {
                            hits.push(format!("{rel}: {}", line.trim()));
                        }
                    }
                }
            }
            assert!(
                hits.is_empty(),
                "a native window hide or show outside windows/shown.rs and show-window.ts:\n{}",
                hits.join("\n")
            );
        }
    }
}
