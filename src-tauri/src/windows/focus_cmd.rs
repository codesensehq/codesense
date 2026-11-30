// SPDX-License-Identifier: MIT
//! The one way to bring a window forward: [`focus_window`].
//!
//! A ready registered window is unminimized, shown and focused, in that order; `main` is
//! unminimized, then goes through `lifecycle::show_main`, the one way back to a hidden `main`.
//! A pending window (still booting, or a move's target) and an unknown label are refused with a
//! reason. Every path that brings a window forward calls it: the `window_focus` command (Go to
//! Window, Next Window) and `impl WindowHost for AppHandle`'s `focus`, so `window_focus_owner`,
//! `window_set_layout`'s `{focused}`, a committed move and a refused close or quit do too.
//!
//! It writes no slice and sends no event: bringing a window forward repaints nothing.

use tauri::{Manager, Runtime, State, WebviewWindow};

use super::label::is_main;
use super::lifecycle;
use super::registry::{Locked, WindowRegistry};

/// The native steps of bringing a window forward, one window at a time. `AppHandle` acts on
/// the webview window; the tests record each step.
pub trait WindowSurface {
    fn unminimize(&self, label: &str);
    fn show(&self, label: &str);
    fn set_focus(&self, label: &str);
    /// `lifecycle::show_main`: shows the app, then `main`.
    fn show_main(&self);
}

/// Brings `label` forward: `main` is unminimized, then goes through `show_main`; a ready
/// registered window is unminimized, shown and focused. A pending or unknown label is refused with a reason.
pub fn focus_window(
    surface: &impl WindowSurface,
    registry: &WindowRegistry,
    label: &str,
) -> Result<(), String> {
    if is_main(label) {
        // `show_main` shows and focuses, and focusing a minimized window does nothing.
        WindowSurface::unminimize(surface, label);
        WindowSurface::show_main(surface);
        return Ok(());
    }
    {
        let locked = WindowRegistry::locked(registry);
        if !Locked::has_window(&locked, label) {
            return Err(format!("no window {label:?}"));
        }
        if Locked::is_pending(&locked, label) {
            return Err(format!("window {label:?} is still opening"));
        }
    }
    WindowSurface::unminimize(surface, label);
    WindowSurface::show(surface, label);
    WindowSurface::set_focus(surface, label);
    Ok(())
}

/// [`focus_window`] for a `WindowHost::focus`, which has no caller to answer: a refusal is
/// logged.
pub fn focus_window_or_log(surface: &impl WindowSurface, registry: &WindowRegistry, label: &str) {
    if let Err(e) = focus_window(surface, registry, label) {
        log::warn!(target: "windows", "focus {label} refused: {e}");
    }
}

/// Brings the window `label` forward (Go to Window, Next Window). Any window may call it.
#[tauri::command]
pub fn window_focus(
    app: tauri::AppHandle,
    registry: State<'_, WindowRegistry>,
    label: String,
) -> Result<(), String> {
    focus_window(&app, &registry, &label)
}

fn webview_window<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) -> Option<WebviewWindow<R>> {
    let window = Manager::get_webview_window(app, label);
    if Option::is_none(&window) {
        log::warn!(target: "windows", "focus {label}: no such window");
    }
    window
}

impl<R: Runtime> WindowSurface for tauri::AppHandle<R> {
    fn unminimize(&self, label: &str) {
        if let Some(window) = webview_window(self, label) {
            if let Err(e) = WebviewWindow::unminimize(&window) {
                log::warn!(target: "windows", "unminimize {label} failed: {e}");
            }
        }
    }

    fn show(&self, label: &str) {
        if let Some(window) = webview_window(self, label) {
            if let Err(e) = WebviewWindow::show(&window) {
                log::warn!(target: "windows", "show {label} failed: {e}");
            }
        }
    }

    fn set_focus(&self, label: &str) {
        if let Some(window) = webview_window(self, label) {
            if let Err(e) = WebviewWindow::set_focus(&window) {
                log::warn!(target: "windows", "focus {label} failed: {e}");
            }
        }
    }

    fn show_main(&self) {
        lifecycle::show_main(self);
    }
}

#[cfg(test)]
mod focus_cmd {
    use super::*;
    use crate::windows::item_key::ItemKey;
    use crate::windows::registry::test_host::Recorder;
    use crate::windows::registry::{WindowHost, WindowSlice};
    use crate::windows::MAIN_LABEL as MAIN;
    use std::cell::RefCell;
    use std::collections::BTreeSet;

    #[derive(Debug, Clone, PartialEq, Eq)]
    enum Step {
        Unminimized(String),
        Shown(String),
        Focused(String),
        MainShown,
        Sent(String),
    }

    /// A native surface that records each step, tracks which windows are minimized, and
    /// is the registry's `WindowHost` the way `AppHandle` is: its `focus` goes through
    /// [`focus_window_or_log`].
    struct Surface<'a> {
        reg: &'a WindowRegistry,
        steps: RefCell<Vec<Step>>,
        minimized: RefCell<BTreeSet<String>>,
    }

    impl<'a> Surface<'a> {
        fn new(reg: &'a WindowRegistry) -> Self {
            Self {
                reg,
                steps: RefCell::default(),
                minimized: RefCell::default(),
            }
        }

        fn minimize(&self, label: &str) {
            self.minimized.borrow_mut().insert(label.to_owned());
        }

        fn steps(&self) -> Vec<Step> {
            self.steps.borrow().clone()
        }

        fn sent_to(&self) -> Vec<String> {
            self.steps()
                .into_iter()
                .filter_map(|s| match s {
                    Step::Sent(label) => Some(label),
                    _ => None,
                })
                .collect()
        }

        fn clear(&self) {
            self.steps.borrow_mut().clear();
        }
    }

    impl WindowSurface for Surface<'_> {
        fn unminimize(&self, label: &str) {
            self.minimized.borrow_mut().remove(label);
            self.steps
                .borrow_mut()
                .push(Step::Unminimized(label.to_owned()));
        }

        fn show(&self, label: &str) {
            self.steps.borrow_mut().push(Step::Shown(label.to_owned()));
        }

        fn set_focus(&self, label: &str) {
            self.steps
                .borrow_mut()
                .push(Step::Focused(label.to_owned()));
        }

        fn show_main(&self) {
            self.steps.borrow_mut().push(Step::MainShown);
        }
    }

    impl WindowHost for Surface<'_> {
        fn send_slice(&self, slice: &WindowSlice) {
            self.steps
                .borrow_mut()
                .push(Step::Sent(slice.label.clone()));
        }

        fn focus(&self, label: &str) {
            focus_window_or_log(self, self.reg, label);
        }
    }

    /// Adds the ready satellite `pane-1` beside `main`.
    fn add_ready(reg: &WindowRegistry, host: &impl WindowHost) {
        reg.add_satellite(host, "pane-1").unwrap();
        reg.ready(host, "pane-1").unwrap();
    }

    fn tab(id: &str) -> ItemKey {
        ItemKey {
            kind: "tab".to_owned(),
            team: "acme:docs".to_owned(),
            id: id.to_owned(),
        }
    }

    #[test]
    fn a_minimized_window_is_unminimized_shown_and_focused_in_that_order() {
        let reg = WindowRegistry::new();
        add_ready(&reg, &Recorder::default());
        let surface = Surface::new(&reg);
        surface.minimize("pane-1");
        focus_window(&surface, &reg, "pane-1").unwrap();
        assert_eq!(
            surface.steps(),
            vec![
                Step::Unminimized("pane-1".into()),
                Step::Shown("pane-1".into()),
                Step::Focused("pane-1".into()),
            ]
        );
        assert!(surface.minimized.borrow().is_empty());
    }

    #[test]
    fn a_minimized_main_is_unminimized_then_goes_through_show_main() {
        let reg = WindowRegistry::new();
        let surface = Surface::new(&reg);
        surface.minimize(MAIN);
        focus_window(&surface, &reg, MAIN).unwrap();
        assert_eq!(
            surface.steps(),
            vec![Step::Unminimized(MAIN.into()), Step::MainShown]
        );
        assert!(surface.minimized.borrow().is_empty());
    }

    #[test]
    fn a_pending_window_is_refused_with_a_reason() {
        let reg = WindowRegistry::new();
        reg.add_satellite(&Recorder::default(), "pane-2").unwrap();
        let surface = Surface::new(&reg);
        let err = focus_window(&surface, &reg, "pane-2").unwrap_err();
        assert!(err.contains("still opening"), "{err}");
        assert!(surface.steps().is_empty());
    }

    #[test]
    fn an_unknown_window_is_refused_with_a_reason() {
        let reg = WindowRegistry::new();
        let surface = Surface::new(&reg);
        let err = focus_window(&surface, &reg, "pane-zzz").unwrap_err();
        assert!(err.contains("no window"), "{err}");
        assert!(surface.steps().is_empty());
    }

    #[test]
    fn focus_owner_on_a_minimized_satellite_goes_through_focus_window() {
        let reg = WindowRegistry::new();
        let surface = Surface::new(&reg);
        add_ready(&reg, &surface);
        reg.reassign_item(&surface, &tab("a.md"), "pane-1").unwrap();
        surface.minimize("pane-1");
        surface.clear();
        assert_eq!(
            reg.focus_owner(&surface, &tab("a.md")).as_deref(),
            Some("pane-1")
        );
        assert_eq!(
            surface.steps(),
            vec![
                Step::Unminimized("pane-1".into()),
                Step::Shown("pane-1".into()),
                Step::Focused("pane-1".into()),
            ]
        );
    }

    #[test]
    fn set_layout_held_elsewhere_focuses_the_holder_through_focus_window() {
        let reg = WindowRegistry::new();
        let surface = Surface::new(&reg);
        add_ready(&reg, &surface);
        reg.set_layout(&surface, "pane-1", "pane-1", Some("layout-1".into()))
            .unwrap();
        surface.minimize("pane-1");
        surface.clear();
        let outcome = reg
            .set_layout(&surface, MAIN, MAIN, Some("layout-1".into()))
            .unwrap();
        assert_eq!(outcome.focused.as_deref(), Some("pane-1"));
        assert_eq!(
            surface.steps(),
            vec![
                Step::Unminimized("pane-1".into()),
                Step::Shown("pane-1".into()),
                Step::Focused("pane-1".into()),
            ]
        );
    }

    #[test]
    fn bringing_a_window_forward_sends_no_slice() {
        let reg = WindowRegistry::new();
        let surface = Surface::new(&reg);
        add_ready(&reg, &surface);
        reg.reassign_item(&surface, &tab("a.md"), "pane-1").unwrap();
        surface.clear();
        focus_window(&surface, &reg, "pane-1").unwrap();
        focus_window(&surface, &reg, MAIN).unwrap();
        reg.focus_owner(&surface, &tab("a.md"));
        assert!(surface.sent_to().is_empty(), "{:?}", surface.steps());
    }

    #[test]
    fn a_refusal_from_a_host_focus_is_logged_not_raised() {
        let reg = WindowRegistry::new();
        let surface = Surface::new(&reg);
        WindowHost::focus(&surface, "pane-zzz");
        assert!(surface.steps().is_empty());
    }
}
