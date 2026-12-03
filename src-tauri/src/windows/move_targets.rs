// SPDX-License-Identifier: MIT
//! `window_move_targets`: the windows a tile can move to from its Move to ▸ menu.
//!
//! The rows are [`windows_snapshot`]'s, plus each window's repo and what it shows, for the ready
//! windows on one context repo. They are read when the menu opens, so a window that closed since
//! leaves no row.

use tauri::{State, WebviewWindow};

use super::registry::{Locked, WindowRegistry};
use super::snapshot::{WindowRow, WindowTitles, UNTITLED};
use serde::Serialize;

/// One window a tile of `repo` can move to: a [`WindowRow`] plus the repo and what it shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveTarget {
    #[serde(flatten)]
    pub row: WindowRow,
    pub repo: String,
    /// The Layout the window shows; never empty, since a window that shows nothing is no target.
    pub shows: String,
}

/// The windows a tile of `repo` can move to: [`windows_snapshot`]'s rows for the ready windows on
/// `repo` that show a workspace or group, minimized ones included, without `caller`. A window
/// on another repo, one that shows nothing and a pending one are left out.
pub fn move_targets(
    titles: &impl WindowTitles,
    registry: &WindowRegistry,
    repo: &str,
    caller: &str,
) -> Vec<MoveTarget> {
    let windows = Locked::move_targets(&WindowRegistry::locked(registry), repo, caller);
    Iterator::collect(IntoIterator::into_iter(windows).map(|(w, shows)| {
        let title = WindowTitles::title(titles, &w.label)
            .filter(|t| !str::is_empty(str::trim(t)))
            .unwrap_or_else(|| UNTITLED.to_owned());
        MoveTarget {
            row: WindowRow {
                label: w.label,
                kind: w.kind,
                title,
                number: w.number,
            },
            repo: repo.to_owned(),
            shows,
        }
    }))
}

/// The move-to rows for the tile menu, read when it opens. Any window may call it.
#[tauri::command]
pub fn window_move_targets(
    app: tauri::AppHandle,
    registry: State<'_, WindowRegistry>,
    window: WebviewWindow,
    repo: String,
) -> Vec<MoveTarget> {
    move_targets(&app, &registry, &repo, WebviewWindow::label(&window))
}

// Named for the module so the `windows::move_targets` test filter selects these.
#[cfg(test)]
#[allow(clippy::module_inception)]
mod move_targets {
    use super::*;
    use crate::windows::registry::test_host::Recorder;
    use crate::windows::MAIN_LABEL;
    use std::collections::BTreeSet;

    struct NoTitles;

    impl WindowTitles for NoTitles {
        fn title(&self, label: &str) -> Option<String> {
            (label == "pane-1").then(|| "Release prep".to_owned())
        }
    }

    /// A ready satellite on `repo` showing `layout` (`None`: showing nothing).
    fn open(reg: &WindowRegistry, host: &Recorder, label: &str, repo: &str, layout: Option<&str>) {
        reg.add_satellite(host, label).unwrap();
        reg.ready(host, label).unwrap();
        let attached = BTreeSet::from([repo.to_owned()]);
        reg.set_repo(host, label, repo.to_owned(), &attached)
            .unwrap();
        if let Some(layout) = layout {
            reg.set_layout(host, label, label, Some(format!("{repo}:{layout}")))
                .unwrap();
        }
    }

    fn numbers(rows: &[MoveTarget]) -> Vec<u32> {
        rows.iter().map(|r| r.row.number).collect()
    }

    #[test]
    fn lists_the_other_windows_on_the_repo_that_show_something_by_number() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1", "org-a", Some("g1"));
        open(&reg, &host, "pane-2", "org-a", Some("g2"));
        let rows = move_targets(&NoTitles, &reg, "org-a", "pane-2");
        assert_eq!(numbers(&rows), vec![2]);
        assert_eq!(rows[0].row.label, "pane-1");
        assert_eq!(rows[0].row.title, "Release prep");
        assert_eq!(rows[0].repo, "org-a");
        assert_eq!(rows[0].shows, "org-a:g1");
    }

    #[test]
    fn another_repo_and_a_window_showing_nothing_are_left_out() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1", "org-b", Some("g1"));
        open(&reg, &host, "pane-2", "org-a", None);
        open(&reg, &host, "pane-3", "org-a", Some("g3"));
        let rows = move_targets(&NoTitles, &reg, "org-a", MAIN_LABEL);
        assert_eq!(numbers(&rows), vec![4]);
    }

    #[test]
    fn a_pending_window_is_left_out() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1", "org-a", Some("g1"));
        reg.add_satellite(&host, "pane-2").unwrap();
        let rows = move_targets(&NoTitles, &reg, "org-a", MAIN_LABEL);
        assert_eq!(numbers(&rows), vec![2]);
    }

    #[test]
    fn a_minimized_window_is_listed() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1", "org-a", Some("g1"));
        reg.set_shown(&host, "pane-1", false).unwrap();
        let rows = move_targets(&NoTitles, &reg, "org-a", MAIN_LABEL);
        assert_eq!(numbers(&rows), vec![2]);
    }

    #[test]
    fn a_number_stays_after_another_window_closes() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1", "org-a", Some("g1"));
        open(&reg, &host, "pane-2", "org-a", Some("g2"));
        reg.locked().remove_empty_satellite("pane-1").unwrap();
        let rows = move_targets(&NoTitles, &reg, "org-a", MAIN_LABEL);
        assert_eq!(numbers(&rows), vec![3]);
    }

    #[test]
    fn a_row_serializes_flat_with_repo_and_shows() {
        let reg = WindowRegistry::new();
        let host = Recorder::default();
        open(&reg, &host, "pane-1", "org-a", Some("g1"));
        let rows = move_targets(&NoTitles, &reg, "org-a", MAIN_LABEL);
        assert_eq!(
            serde_json::to_value(&rows[0]).unwrap(),
            serde_json::json!({
                "label": "pane-1", "kind": "satellite", "title": "Release prep", "number": 2,
                "repo": "org-a", "shows": "org-a:g1",
            })
        );
    }
}
