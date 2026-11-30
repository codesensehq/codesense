// SPDX-License-Identifier: MIT
//! The windows' lifecycle: closing `main`, showing it again, closing a satellite, the profile
//! switch and the quit flush.

#[cfg(test)]
pub(crate) mod bench {
    use super::*;
    use crate::windows::item_key::ItemKey;
    use crate::windows::moves::MoveTimer;
    use crate::windows::registry::{WindowHost, WindowSlice};
    use std::cell::{Cell, RefCell};
    use std::collections::{BTreeMap, BTreeSet};

    /// How a scripted satellite answers `window:return-check`.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Answer {
        Clean,
        Dirty,
        Silent,
    }

    #[derive(Debug, Clone, PartialEq)]
    pub enum Fx {
        Event {
            label: String,
            event: String,
            payload: serde_json::Value,
        },
        Focused(String),
        Created(String),
        Destroyed {
            label: String,
            under_lock: bool,
        },
        MainHidden,
        MainShown,
        AppHidden,
        AppShown,
        Exited,
    }

    /// Records every effect in order. A satellite answers its return check from `answers`
    /// as the event is sent (no answer is silent).
    pub struct Host<'a> {
        pub reg: &'a WindowRegistry,
        pub life: &'a Lifecycle,
        pub fx: RefCell<Vec<Fx>>,
        pub answers: RefCell<BTreeMap<String, Answer>>,
        pub main_hidden: Cell<bool>,
        pub windows: RefCell<BTreeSet<String>>,
    }

    impl<'a> Host<'a> {
        pub fn new(reg: &'a WindowRegistry, life: &'a Lifecycle) -> Self {
            Self {
                reg,
                life,
                fx: RefCell::default(),
                answers: RefCell::default(),
                main_hidden: Cell::new(false),
                windows: RefCell::new(BTreeSet::from([MAIN_LABEL.to_owned()])),
            }
        }

        pub fn answer(&self, label: &str, answer: Answer) {
            self.answers.borrow_mut().insert(label.to_owned(), answer);
        }

        pub fn events(&self, event: &str) -> Vec<(String, serde_json::Value)> {
            Iterator::collect(self.fx.borrow().iter().filter_map(|f| match f {
                Fx::Event {
                    label,
                    event: e,
                    payload,
                } if e == event => Some((label.clone(), payload.clone())),
                _ => None,
            }))
        }

        pub fn destroyed(&self) -> Vec<String> {
            Iterator::collect(self.fx.borrow().iter().filter_map(|f| match f {
                Fx::Destroyed { label, under_lock } => {
                    assert!(!under_lock, "{label} destroyed under the registry lock");
                    Some(label.clone())
                }
                _ => None,
            }))
        }

        pub fn focused(&self) -> Vec<String> {
            Iterator::collect(self.fx.borrow().iter().filter_map(|f| match f {
                Fx::Focused(label) => Some(label.clone()),
                _ => None,
            }))
        }

        pub fn count(&self, fx: &Fx) -> usize {
            Iterator::count(self.fx.borrow().iter().filter(|f| *f == fx))
        }

        /// The `window:items-returned` payloads sent to `main`.
        pub fn returned(&self) -> Vec<serde_json::Value> {
            Iterator::collect(
                self.events(moves::ITEMS_RETURNED_EVENT)
                    .into_iter()
                    .filter(|(label, _)| label == MAIN_LABEL)
                    .map(|(_, payload)| payload),
            )
        }

        /// The background-mode events sent to `main`.
        pub fn backgrounded(&self) -> usize {
            self.events(BACKGROUND_MODE_ENTERED_EVENT).len()
        }

        pub fn clear(&self) {
            self.fx.borrow_mut().clear();
        }
    }

    impl WindowHost for Host<'_> {
        fn send_slice(&self, _: &WindowSlice) {}

        fn focus(&self, label: &str) {
            self.fx.borrow_mut().push(Fx::Focused(label.to_owned()));
        }
    }

    impl MoveHost for Host<'_> {
        fn send_event(&self, label: &str, event: &str, payload: serde_json::Value) {
            self.fx.borrow_mut().push(Fx::Event {
                label: label.to_owned(),
                event: event.to_owned(),
                payload,
            });
            if event == RETURN_CHECK_EVENT {
                let answer = self.answers.borrow().get(label).copied();
                match answer {
                    Some(Answer::Clean) => {
                        return_check_ack(self.life, label, false);
                    }
                    Some(Answer::Dirty) => {
                        return_check_ack(self.life, label, true);
                    }
                    Some(Answer::Silent) | None => {}
                }
            }
        }

        fn window_exists(&self, label: &str) -> bool {
            self.windows.borrow().contains(label)
        }

        fn create_window(&self, label: &str) -> Result<(), String> {
            self.windows.borrow_mut().insert(label.to_owned());
            self.fx.borrow_mut().push(Fx::Created(label.to_owned()));
            Ok(())
        }

        fn destroy_window(&self, label: &str) {
            let under_lock = self.reg.is_locked();
            self.windows.borrow_mut().remove(label);
            self.fx.borrow_mut().push(Fx::Destroyed {
                label: label.to_owned(),
                under_lock,
            });
        }

        fn schedule(&self, _: u64, _: MoveTimer) {}
    }

    impl LifecycleHost for Host<'_> {
        fn main_hidden(&self) -> bool {
            self.main_hidden.get()
        }

        fn hide_main(&self) {
            self.main_hidden.set(true);
            self.fx.borrow_mut().push(Fx::MainHidden);
        }

        fn show_main_window(&self) {
            self.main_hidden.set(false);
            self.fx.borrow_mut().push(Fx::MainShown);
        }

        fn set_app_visible(&self, visible: bool) {
            self.fx.borrow_mut().push(if visible {
                Fx::AppShown
            } else {
                Fx::AppHidden
            });
        }

        fn exit(&self) {
            self.fx.borrow_mut().push(Fx::Exited);
        }
    }

    /// The tests' stand-in for `HAND_OFF_MS`.
    pub const WAIT: u64 = 80;

    pub fn tab(id: &str) -> ItemKey {
        ItemKey {
            kind: "tab".to_owned(),
            team: "acme:docs".to_owned(),
            id: id.to_owned(),
        }
    }

    /// Opens a ready satellite `label` holding `items`.
    pub fn satellite(host: &Host<'_>, label: &str, items: &[ItemKey]) {
        host.reg.add_satellite(host, label).unwrap();
        host.reg.ready(host, label).unwrap();
        for key in items {
            host.reg.reassign_item(host, key, label).unwrap();
        }
        host.windows.borrow_mut().insert(label.to_owned());
    }

    pub fn has(reg: &WindowRegistry, label: &str) -> bool {
        Locked::has_window(&reg.locked(), label)
    }

    pub fn run<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }
}

#[cfg(test)]
mod close {
    use super::bench::*;
    use super::*;
    use crate::commands::background_mode::CloseAction;

    #[test]
    fn each_close_action_with_and_without_satellites() {
        for (satellites, action, expected) in [
            (0, CloseAction::Background, MainClose::Default),
            (1, CloseAction::Background, MainClose::HideMain),
            (3, CloseAction::Background, MainClose::HideMain),
            (0, CloseAction::Quit, MainClose::Quit),
            (1, CloseAction::Quit, MainClose::CheckThenQuit),
        ] {
            assert_eq!(
                main_close_action(satellites, action),
                expected,
                "{satellites} {action:?}"
            );
        }
    }

    #[test]
    fn the_decision_is_sent_snake_case() {
        for (decision, wire) in [
            (MainClose::Default, "default"),
            (MainClose::HideMain, "hide_main"),
            (MainClose::Quit, "quit"),
            (MainClose::CheckThenQuit, "check_then_quit"),
        ] {
            assert_eq!(serde_json::to_value(decision).unwrap(), wire);
        }
    }

    #[test]
    fn enters_background_only_when_the_last_satellite_leaves_a_hidden_main() {
        for (left, hidden, expected) in [
            (0, true, true),
            (0, false, false),
            (1, true, false),
            (2, false, false),
        ] {
            assert_eq!(enters_background(left, hidden), expected, "{left} {hidden}");
        }
    }

    #[test]
    fn background_with_no_satellites_hides_main_and_the_app_and_says_so() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        assert!(on_main_close(&host, MainClose::Default), "the close is prevented");
        assert_eq!(host.count(&Fx::MainHidden), 1);
        assert_eq!(host.count(&Fx::AppHidden), 1);
        assert_eq!(host.backgrounded(), 1);
        assert_eq!(host.events(BACKGROUND_MODE_ENTERED_EVENT)[0].0, MAIN_LABEL);
        assert_eq!(host.count(&Fx::Exited), 0);
        assert!(host.destroyed().is_empty(), "main is never destroyed");
    }

    #[test]
    fn background_with_a_satellite_hides_main_only() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let decision = main_close_decision(&reg, CloseAction::Background);
        assert_eq!(decision, MainClose::HideMain);
        assert!(on_main_close(&host, decision));
        assert_eq!(host.count(&Fx::MainHidden), 1);
        assert_eq!(host.count(&Fx::AppHidden), 0, "no app hide");
        assert_eq!(host.backgrounded(), 0, "no background event");
        assert!(host.destroyed().is_empty());
    }

    #[test]
    fn quit_with_no_satellites_exits_and_prevents_nothing() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        assert!(!on_main_close(&host, MainClose::Quit));
        assert_eq!(host.count(&Fx::Exited), 1);
        assert_eq!(host.count(&Fx::MainHidden), 0);
    }

    #[test]
    fn quit_with_satellites_prevents_the_close_and_waits_for_the_round() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        assert!(on_main_close(&host, MainClose::CheckThenQuit));
        assert_eq!(host.count(&Fx::Exited), 0, "the round decides");
        assert_eq!(host.count(&Fx::MainHidden), 0);
    }

    #[test]
    fn quit_with_a_dirty_satellite_keeps_main_open_and_focuses_it() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md")]);
        host.answer("pane-1", Answer::Clean);
        host.answer("pane-2", Answer::Dirty);
        let outcome = run(main_close_check(&host, &reg, &life, WAIT));
        assert_eq!(
            outcome,
            MainCloseCheck::Refused {
                label: "pane-2".to_owned()
            }
        );
        let asked = host.events(RETURN_CHECK_EVENT);
        assert_eq!(asked.len(), 2, "every satellite is asked");
        for (_, payload) in &asked {
            assert_eq!(payload["reason"], "main_close");
            assert_eq!(payload["budgetMs"], moves::FLUSH_ACK_MS);
        }
        assert_eq!(host.count(&Fx::Exited), 0);
        assert_eq!(host.focused(), vec!["pane-2".to_owned()]);
        let cancelled: Vec<String> = Iterator::collect(
            host.events(RETURN_CHECK_CANCEL_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        );
        assert_eq!(cancelled, vec!["pane-1".to_owned(), "pane-2".to_owned()]);
        assert!(host.destroyed().is_empty(), "nothing is closed");
        assert!(host.returned().is_empty(), "nothing is returned");
        assert!(has(&reg, "pane-1") && has(&reg, "pane-2"));
    }

    #[test]
    fn quit_with_clean_or_silent_satellites_exits() {
        for answer in [Answer::Clean, Answer::Silent] {
            let reg = WindowRegistry::new();
            let life = Lifecycle::default();
            let host = Host::new(&reg, &life);
            satellite(&host, "pane-1", &[tab("a.md")]);
            satellite(&host, "pane-2", &[]);
            host.answer("pane-1", answer);
            host.answer("pane-2", Answer::Clean);
            assert_eq!(
                run(main_close_check(&host, &reg, &life, WAIT)),
                MainCloseCheck::Exited,
                "{answer:?}"
            );
            assert_eq!(host.count(&Fx::Exited), 1, "{answer:?}");
        }
    }

    #[test]
    fn a_move_to_main_never_creates_main() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        host.main_hidden.set(true);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let started = moves::move_item(&host, &reg, "pane-1", &tab("a.md"), MAIN_LABEL, true);
        assert!(matches!(started, moves::MoveStart::Started { .. }));
        let _ = moves::move_item(&host, &reg, MAIN_LABEL, &tab("b.md"), moves::NEW_WINDOW, true);
        assert!(
            !host.fx.borrow().contains(&Fx::Created(MAIN_LABEL.to_owned())),
            "main is never created"
        );
        assert_eq!(host.count(&Fx::MainShown), 0, "a return never shows main");
    }

    #[test]
    fn show_main_shows_the_app_then_main() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        host.main_hidden.set(true);
        show_main(&host);
        assert_eq!(*host.fx.borrow(), vec![Fx::AppShown, Fx::MainShown]);
        assert!(!host.main_hidden.get());
    }

    /// A hidden `main` and one satellite: after `remove` the app hides and says so, once.
    fn last_satellite_gone_backgrounds(remove: impl FnOnce(&Host<'_>, &WindowRegistry, &Lifecycle)) {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.main_hidden.set(true);
        host.answer("pane-1", Answer::Clean);
        remove(&host, &reg, &life);
        assert!(!has(&reg, "pane-1"));
        assert_eq!(host.count(&Fx::AppHidden), 1);
        assert_eq!(host.backgrounded(), 1);
        assert_eq!(host.count(&Fx::MainShown), 0, "a return into hidden main never shows it");
    }

    #[test]
    fn the_satellite_close_reaches_on_satellite_removed() {
        last_satellite_gone_backgrounds(|host, reg, life| {
            run(close_satellite(host, reg, life, "pane-1", WAIT));
        });
    }

    #[test]
    fn return_all_reaches_on_satellite_removed() {
        last_satellite_gone_backgrounds(|host, reg, life| {
            run(return_all(host, reg, life, WAIT)).unwrap();
        });
    }

    #[test]
    fn the_watchdog_give_up_reaches_on_satellite_removed() {
        last_satellite_gone_backgrounds(|host, reg, _| {
            assert!(crate::renderer_watchdog::give_up_satellite(host, reg, "pane-1"));
        });
    }

    #[test]
    fn a_bare_destroyed_returns_the_items_as_crash_and_reaches_on_satellite_removed() {
        last_satellite_gone_backgrounds(|host, reg, _| {
            window_destroyed(host, reg, "pane-1");
            let returned = host.returned();
            assert_eq!(returned.len(), 1);
            assert_eq!(returned[0]["reason"], "crash");
        });
    }

    #[test]
    fn destroyed_after_the_close_path_is_a_no_op() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.main_hidden.set(true);
        host.answer("pane-1", Answer::Clean);
        run(close_satellite(&host, &reg, &life, "pane-1", WAIT));
        window_destroyed(&host, &reg, "pane-1");
        assert_eq!(host.returned().len(), 1, "returned once, as close");
        assert_eq!(host.returned()[0]["reason"], "close");
        assert_eq!(host.backgrounded(), 1, "said once");
        assert_eq!(host.count(&Fx::AppHidden), 1);
    }

    #[test]
    fn destroyed_of_main_or_an_unknown_window_does_nothing() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        host.main_hidden.set(true);
        window_destroyed(&host, &reg, MAIN_LABEL);
        window_destroyed(&host, &reg, "pane-9");
        assert!(host.fx.borrow().is_empty());
        assert!(has(&reg, MAIN_LABEL));
    }
}
