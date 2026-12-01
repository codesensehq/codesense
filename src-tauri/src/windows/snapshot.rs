// SPDX-License-Identifier: MIT
//! The one window snapshot: [`windows_snapshot`], and the `window_list` command that returns it.
//!
//! A row is `{label, kind, title, number}`: `main` first, then the satellites by window number
//! (the registry's, which the window chip and "window ‹n›" read too), without pending windows.
//! `title` is the native window title, and an empty one lists as "Window". Later rows extend
//! this one type rather than adding a second snapshot.

use serde::Serialize;
use tauri::{Manager, Runtime, State, WebviewWindow};

use super::registry::{Locked, WindowKind, WindowRegistry};

/// What a window with no native title lists as.
pub const UNTITLED: &str = "Window";

/// One window in the window list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowRow {
    pub label: String,
    pub kind: WindowKind,
    pub title: String,
    pub number: u32,
}

/// Reads a window's native title; `None` when the window or its title can't be read.
pub trait WindowTitles {
    fn title(&self, label: &str) -> Option<String>;
}

impl<R: Runtime> WindowTitles for tauri::AppHandle<R> {
    fn title(&self, label: &str) -> Option<String> {
        let window = Manager::get_webview_window(self, label)?;
        Result::ok(WebviewWindow::title(&window))
    }
}

/// Every ready window, `main` first then by window number, with its native title. The title
/// is read after the registry's lock is released.
pub fn windows_snapshot(titles: &impl WindowTitles, registry: &WindowRegistry) -> Vec<WindowRow> {
    let windows = Locked::ready_windows(&WindowRegistry::locked(registry));
    Iterator::collect(IntoIterator::into_iter(windows).map(|w| {
        let title = WindowTitles::title(titles, &w.label)
            .filter(|t| !str::is_empty(str::trim(t)))
            .unwrap_or_else(|| UNTITLED.to_owned());
        WindowRow {
            label: w.label,
            kind: w.kind,
            title,
            number: w.number,
        }
    }))
}

/// The window list (Go to Window, Next Window). Any window may call it.
#[tauri::command]
pub fn window_list(app: tauri::AppHandle, registry: State<'_, WindowRegistry>) -> Vec<WindowRow> {
    windows_snapshot(&app, &registry)
}

#[cfg(test)]
mod snapshot {
    use super::*;
    use crate::windows::registry::test_host::Recorder;
    use crate::windows::MAIN_LABEL;
    use std::collections::BTreeMap;

    #[derive(Default)]
    struct Titles(BTreeMap<String, String>);

    impl Titles {
        fn with(pairs: &[(&str, &str)]) -> Self {
            Self(
                pairs
                    .iter()
                    .map(|(l, t)| ((*l).to_owned(), (*t).to_owned()))
                    .collect(),
            )
        }
    }

    impl WindowTitles for Titles {
        fn title(&self, label: &str) -> Option<String> {
            self.0.get(label).cloned()
        }
    }

    fn open(reg: &WindowRegistry, host: &Recorder, label: &str) {
        reg.add_satellite(host, label).unwrap();
        reg.ready(host, label).unwrap();
    }

    fn labels(rows: &[WindowRow]) -> Vec<(&str, u32)> {
        rows.iter().map(|r| (r.label.as_str(), r.number)).collect()
    }

    #[test]
    fn main_comes_first_then_satellites_by_number_not_label() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        // Label order (`pane-a` < `pane-z`) is the reverse of number order.
        open(&reg, &host, "pane-z");
        open(&reg, &host, "pane-a");
        let rows = windows_snapshot(&Titles::default(), &reg);
        assert_eq!(
            labels(&rows),
            vec![(MAIN_LABEL, 1), ("pane-z", 2), ("pane-a", 3)]
        );
        assert_eq!(rows[0].kind, WindowKind::Main);
        assert_eq!(rows[1].kind, WindowKind::Satellite);
    }

    #[test]
    fn a_closed_window_frees_its_number_and_the_next_open_takes_it_and_lists_before() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-b");
        open(&reg, &host, "pane-c");
        // Close window 2 of 2, 3: 3 keeps its number.
        reg.locked().remove_empty_satellite("pane-b").unwrap();
        assert_eq!(
            labels(&windows_snapshot(&Titles::default(), &reg)),
            vec![(MAIN_LABEL, 1), ("pane-c", 3)]
        );
        // The next open takes 2 and lists before 3.
        open(&reg, &host, "pane-d");
        assert_eq!(
            labels(&windows_snapshot(&Titles::default(), &reg)),
            vec![(MAIN_LABEL, 1), ("pane-d", 2), ("pane-c", 3)]
        );
    }

    #[test]
    fn a_pending_window_is_left_out() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1");
        reg.add_satellite(&host, "pane-2").unwrap();
        assert_eq!(
            labels(&windows_snapshot(&Titles::default(), &reg)),
            vec![(MAIN_LABEL, 1), ("pane-1", 2)]
        );
    }

    #[test]
    fn the_title_is_read_from_the_window_and_an_empty_one_lists_as_window() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1");
        open(&reg, &host, "pane-2");
        open(&reg, &host, "pane-3");
        let titles = Titles::with(&[
            (MAIN_LABEL, "CodeSense"),
            ("pane-1", "Release prep"),
            ("pane-2", "  "),
        ]);
        let rows = windows_snapshot(&titles, &reg);
        let got: Vec<&str> = rows.iter().map(|r| r.title.as_str()).collect();
        assert_eq!(got, vec!["CodeSense", "Release prep", "Window", "Window"]);
    }

    #[test]
    fn a_row_serializes_as_label_kind_title_number() {
        let row = WindowRow {
            label: "pane-1".into(),
            kind: WindowKind::Satellite,
            title: "Release prep".into(),
            number: 2,
        };
        assert_eq!(
            serde_json::to_value(&row).unwrap(),
            serde_json::json!({
                "label": "pane-1", "kind": "satellite", "title": "Release prep", "number": 2,
            })
        );
    }

    #[test]
    fn the_snapshot_sends_no_slice() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1");
        host.clear();
        windows_snapshot(&Titles::default(), &reg);
        assert!(host.sent_to().is_empty());
    }
}
