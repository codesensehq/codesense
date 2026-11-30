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
            self.fx
                .borrow_mut()
                .push(if visible { Fx::AppShown } else { Fx::AppHidden });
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
        assert!(
            on_main_close(&host, MainClose::Default),
            "the close is prevented"
        );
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
        let _ = moves::move_item(
            &host,
            &reg,
            MAIN_LABEL,
            &tab("b.md"),
            moves::NEW_WINDOW,
            true,
        );
        assert!(
            !host
                .fx
                .borrow()
                .contains(&Fx::Created(MAIN_LABEL.to_owned())),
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
    fn last_satellite_gone_backgrounds(
        remove: impl FnOnce(&Host<'_>, &WindowRegistry, &Lifecycle),
    ) {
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
        assert_eq!(
            host.count(&Fx::MainShown),
            0,
            "a return into hidden main never shows it"
        );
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
            assert!(crate::renderer_watchdog::give_up_satellite(
                host, reg, "pane-1"
            ));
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

#[cfg(test)]
mod quit_flush {
    use super::bench::*;
    use super::*;
    use tokio::time::{sleep, Instant};

    fn labels(names: &[&str]) -> Vec<String> {
        Iterator::collect(names.iter().map(|n| (*n).to_owned()))
    }

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn the_quit_asks_every_registered_window() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[]);
        let asked = persist::quit_freeze(&host, &reg);
        assert_eq!(asked, labels(&[MAIN_LABEL, "pane-1", "pane-2"]));
        host.clear();
        let (send, answer) = oneshot::channel();
        send.send(()).unwrap();
        run(persist::quit_flush_step(&host, &asked, answer));
        let sent: Vec<String> = Iterator::collect(
            host.events(persist::QUIT_FLUSH_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        );
        assert_eq!(sent, asked);
    }

    #[tokio::test(start_paused = true)]
    async fn a_satellite_acking_first_waits_for_a_late_main() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        let started = Instant::now();
        let (missing, ()) = tokio::join!(
            quit_flush(&host, &life, &labels(&[MAIN_LABEL, "pane-1"])),
            async {
                sleep(ms(20)).await;
                assert!(quit_flush_ack(&life, "pane-1"));
                sleep(ms(200)).await;
                assert!(quit_flush_ack(&life, MAIN_LABEL));
            }
        );
        let took = started.elapsed();
        assert!(missing.is_empty(), "{missing:?}");
        assert!(took >= ms(220), "{took:?}");
        assert!(took < ms(500), "{took:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn main_acking_first_waits_for_a_satellite_still_flushing() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        let started = Instant::now();
        let (missing, ()) = tokio::join!(
            quit_flush(&host, &life, &labels(&[MAIN_LABEL, "pane-1"])),
            async {
                tokio::task::yield_now().await;
                assert!(quit_flush_ack(&life, MAIN_LABEL));
                sleep(ms(300)).await;
                assert!(quit_flush_ack(&life, "pane-1"));
            }
        );
        let took = started.elapsed();
        assert!(missing.is_empty(), "{missing:?}");
        assert!(took >= ms(300), "{took:?}");
        assert!(took < ms(500), "{took:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn three_silent_satellites_end_the_wait_at_the_cap() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        let started = Instant::now();
        let (missing, ()) = tokio::join!(
            quit_flush(
                &host,
                &life,
                &labels(&[MAIN_LABEL, "pane-1", "pane-2", "pane-3"])
            ),
            async {
                tokio::task::yield_now().await;
                assert!(quit_flush_ack(&life, MAIN_LABEL));
            }
        );
        let took = started.elapsed();
        assert_eq!(missing, labels(&["pane-1", "pane-2", "pane-3"]));
        assert!(took >= ms(500), "{took:?}");
        assert!(took < ms(600), "{took:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn no_main_ack_ends_the_wait_at_the_cap() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        let started = Instant::now();
        let (missing, ()) = tokio::join!(
            quit_flush(&host, &life, &labels(&[MAIN_LABEL, "pane-1"])),
            async {
                tokio::task::yield_now().await;
                assert!(quit_flush_ack(&life, "pane-1"));
            }
        );
        let took = started.elapsed();
        assert_eq!(missing, labels(&[MAIN_LABEL]));
        assert!(took >= ms(500), "{took:?}");
        assert!(took < ms(600), "{took:?}");
    }

    #[test]
    fn an_ack_counts_only_for_its_caller() {
        let life = Lifecycle::default();
        let mut answer = begin_quit_wait(&life, &labels(&[MAIN_LABEL, "pane-1"]));
        assert!(quit_flush_ack(&life, "pane-1"));
        assert!(
            answer.try_recv().is_err(),
            "a satellite's ack does not stand for main's"
        );
        assert!(quit_flush_ack(&life, MAIN_LABEL));
        assert!(answer.try_recv().is_ok());
        assert!(end_quit_wait(&life).is_empty());
    }

    #[test]
    fn stray_and_repeat_acks_are_ignored() {
        let life = Lifecycle::default();
        assert!(
            !quit_flush_ack(&life, MAIN_LABEL),
            "an ack outside a quit is ignored"
        );
        let _answer = begin_quit_wait(&life, &labels(&[MAIN_LABEL, "pane-1"]));
        assert!(quit_flush_ack(&life, "pane-1"));
        assert!(!quit_flush_ack(&life, "pane-1"), "a repeat is ignored");
        assert!(!quit_flush_ack(&life, "pane-9"), "a window not asked");
        assert_eq!(end_quit_wait(&life), labels(&[MAIN_LABEL]));
        assert!(!quit_flush_ack(&life, MAIN_LABEL), "after the wait ended");
    }
}

#[cfg(test)]
mod return_check {
    use super::bench::*;
    use super::*;

    fn cancelled(host: &Host<'_>) -> Vec<String> {
        Iterator::collect(
            host.events(RETURN_CHECK_CANCEL_EVENT)
                .into_iter()
                .map(|(label, _)| label),
        )
    }

    #[test]
    fn dirty_keeps_the_window_and_its_items() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Dirty);
        host.clear();
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Kept
        );
        let asked = host.events(RETURN_CHECK_EVENT);
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].0, "pane-1");
        assert_eq!(asked[0].1["reason"], "close");
        assert_eq!(asked[0].1["budgetMs"], moves::FLUSH_ACK_MS);
        assert!(has(&reg, "pane-1"));
        assert_eq!(
            Locked::items_held_by(&reg.locked(), "pane-1"),
            vec![tab("a.md")]
        );
        assert!(host.returned().is_empty());
        assert!(host.destroyed().is_empty());
        assert_eq!(host.focused(), vec!["pane-1".to_owned()]);
        assert_eq!(cancelled(&host), vec!["pane-1".to_owned()]);
    }

    #[test]
    fn clean_returns_as_close_and_destroys_outside_the_lock() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md"), tab("b.md")]);
        host.answer("pane-1", Answer::Clean);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        let returned = host.returned();
        assert_eq!(returned.len(), 1);
        assert_eq!(returned[0]["reason"], "close");
        assert_eq!(returned[0]["items"].as_array().unwrap().len(), 2);
        assert_eq!(host.destroyed(), vec!["pane-1".to_owned()]);
        assert!(!has(&reg, "pane-1"));
        assert!(cancelled(&host).is_empty());
    }

    #[test]
    fn no_ack_returns_as_crash() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        let returned = host.returned();
        assert_eq!(returned.len(), 1);
        assert_eq!(returned[0]["reason"], "crash");
        assert_eq!(host.destroyed(), vec!["pane-1".to_owned()]);
    }

    #[test]
    fn an_empty_satellite_closes_without_a_round() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[]);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        assert!(host.events(RETURN_CHECK_EVENT).is_empty());
        assert!(host.returned().is_empty());
        assert_eq!(host.destroyed(), vec!["pane-1".to_owned()]);
    }

    #[test]
    fn an_ack_from_another_window_is_ignored() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md")]);
        let (closed, ()) = run(async {
            tokio::join!(close_satellite(&host, &reg, &life, "pane-1", WAIT), async {
                tokio::task::yield_now().await;
                assert!(
                    !return_check_ack(&life, "pane-2", false),
                    "pane-2 was not asked"
                );
            })
        });
        assert_eq!(closed, SatelliteClose::Closed);
        assert_eq!(
            host.returned()[0]["reason"],
            "crash",
            "pane-1 never answered"
        );
        assert!(has(&reg, "pane-2"));
    }

    #[test]
    fn a_repeat_ack_is_ignored() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let (closed, ()) = run(async {
            tokio::join!(close_satellite(&host, &reg, &life, "pane-1", WAIT), async {
                tokio::task::yield_now().await;
                assert!(return_check_ack(&life, "pane-1", false));
                assert!(!return_check_ack(&life, "pane-1", true), "a repeat");
            })
        });
        assert_eq!(closed, SatelliteClose::Closed);
        assert_eq!(
            host.returned()[0]["reason"],
            "close",
            "the first answer stands"
        );
        assert!(!return_check_ack(&life, "pane-1", false), "after the round");
    }

    #[test]
    fn a_second_close_during_the_round_sends_one_event() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.clear();
        let (first, second) = run(async {
            tokio::join!(close_satellite(&host, &reg, &life, "pane-1", WAIT), async {
                tokio::task::yield_now().await;
                close_satellite(&host, &reg, &life, "pane-1", WAIT).await
            })
        });
        assert_eq!(first, SatelliteClose::Closed);
        assert_eq!(second, SatelliteClose::Ignored);
        assert_eq!(host.events(RETURN_CHECK_EVENT).len(), 1);
        assert_eq!(host.returned().len(), 1);
    }

    #[test]
    fn a_new_close_after_a_dirty_round_starts_a_new_round() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Dirty);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Kept
        );
        host.answer("pane-1", Answer::Clean);
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Closed
        );
        assert_eq!(host.events(RETURN_CHECK_EVENT).len(), 2);
        assert_eq!(host.returned()[0]["reason"], "close");
    }

    #[test]
    fn a_close_during_a_quit_starts_no_round_and_keeps_the_entry() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        persist::quit_freeze(&host, &reg);
        host.clear();
        assert!(
            prevents_satellite_close(&reg, "pane-1"),
            "the close arm calls prevent_close"
        );
        assert_eq!(
            run(close_satellite(&host, &reg, &life, "pane-1", WAIT)),
            SatelliteClose::Suppressed
        );
        assert!(host.events(RETURN_CHECK_EVENT).is_empty());
        assert!(host.destroyed().is_empty());
        assert!(host.returned().is_empty());
        assert!(has(&reg, "pane-1"));
        assert_eq!(
            Locked::items_held_by(&reg.locked(), "pane-1"),
            vec![tab("a.md")]
        );
    }

    #[test]
    fn a_quit_during_the_round_keeps_the_entry_and_cancels() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let (closed, ()) = run(async {
            tokio::join!(close_satellite(&host, &reg, &life, "pane-1", WAIT), async {
                tokio::task::yield_now().await;
                persist::quit_freeze(&host, &reg);
                assert!(return_check_ack(&life, "pane-1", false));
            })
        });
        assert_eq!(closed, SatelliteClose::Suppressed);
        assert!(has(&reg, "pane-1"));
        assert!(host.returned().is_empty());
        assert!(host.destroyed().is_empty());
        assert_eq!(cancelled(&host), vec!["pane-1".to_owned()]);
    }

    #[test]
    fn only_a_registered_window_s_close_is_prevented() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[]);
        assert!(prevents_satellite_close(&reg, "pane-1"));
        assert!(!prevents_satellite_close(&reg, "pane-9"));
        assert!(!prevents_satellite_close(&reg, MAIN_LABEL));
    }
}

#[cfg(test)]
mod return_all {
    use super::bench::*;
    use super::*;
    use crate::windows::moves::{move_item, MoveStart, NEW_WINDOW};
    use crate::windows::persist::bench::{returning, Fake};
    use std::sync::Arc;

    fn frozen(reg: &WindowRegistry) -> Option<Frozen> {
        Locked::frozen(&reg.locked())
    }

    fn refused_frozen(host: &Host<'_>, reg: &WindowRegistry) -> bool {
        move_item(host, reg, MAIN_LABEL, &tab("z.md"), NEW_WINDOW, true)
            == MoveStart::Refused {
                reason: moves::reason::FROZEN.to_owned(),
            }
    }

    #[test]
    fn success_holds_the_freeze_until_main_applies_its_state() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        run(return_all(&host, &reg, &life, WAIT)).unwrap();
        assert_eq!(frozen(&reg), Some(Frozen::Switch));
        persist::main_state_applied(&host, &reg);
        assert_eq!(frozen(&reg), None);
    }

    #[test]
    fn a_pending_move_is_rolled_back() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        let MoveStart::Started { target, .. } =
            move_item(&host, &reg, "pane-1", &tab("a.md"), NEW_WINDOW, true)
        else {
            panic!("the move starts");
        };
        host.clear();
        let returned = run(return_all(&host, &reg, &life, WAIT)).unwrap();
        let aborted: Vec<serde_json::Value> = Iterator::collect(
            host.events(moves::MOVE_ABORTED_EVENT)
                .into_iter()
                .map(|(_, p)| p["reason"].clone()),
        );
        assert!(!aborted.is_empty());
        assert!(Iterator::all(&mut aborted.iter(), |r| r == "profile_switch"));
        assert!(host.destroyed().contains(&target));
        assert!(
            Iterator::all(&mut host.events(RETURN_CHECK_EVENT).iter(), |(l, _)| *l
                != target),
            "the half-made window is not asked"
        );
        assert_eq!(returned.items, vec![tab("a.md")], "back in main");
        assert!(!has(&reg, &target));
    }

    #[test]
    fn a_dirty_satellite_refuses_with_nothing_closed() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md")]);
        host.answer("pane-1", Answer::Clean);
        host.answer("pane-2", Answer::Dirty);
        host.clear();
        let refusal = run(return_all(&host, &reg, &life, WAIT)).unwrap_err();
        assert_eq!(
            refusal,
            ReturnRefusal {
                reason: "dirty",
                label: Some("pane-2".to_owned())
            }
        );
        let asked = host.events(RETURN_CHECK_EVENT);
        assert_eq!(asked.len(), 2);
        assert!(Iterator::all(&mut asked.iter(), |(_, p)| p["reason"] == "profile_switch"));
        assert!(has(&reg, "pane-1") && has(&reg, "pane-2"));
        assert_eq!(
            Locked::items_held_by(&reg.locked(), "pane-1"),
            vec![tab("a.md")]
        );
        assert!(host.returned().is_empty());
        assert!(host.destroyed().is_empty());
        assert_eq!(host.focused(), vec!["pane-2".to_owned()]);
        assert_eq!(host.events(RETURN_CHECK_CANCEL_EVENT).len(), 2);
        assert_eq!(frozen(&reg), None, "the refusal unfreezes");
    }

    #[test]
    fn a_silent_satellite_refuses_as_unresponsive_and_is_not_destroyed() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let refusal = run(return_all(&host, &reg, &life, WAIT)).unwrap_err();
        assert_eq!(
            refusal,
            ReturnRefusal {
                reason: "unresponsive",
                label: Some("pane-1".to_owned())
            }
        );
        assert!(has(&reg, "pane-1"));
        assert!(host.returned().is_empty(), "never treated as crashed");
        assert!(host.destroyed().is_empty());
        assert_eq!(frozen(&reg), None);
    }

    #[test]
    fn all_clean_returns_every_item_and_closes_every_satellite() {
        let sink = Fake::new("A");
        let reg =
            WindowRegistry::with_persist_sink(Arc::clone(&sink) as Arc<dyn persist::PersistSink>);
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        satellite(&host, "pane-2", &[tab("b.md"), tab("c.md")]);
        host.answer("pane-1", Answer::Clean);
        host.answer("pane-2", Answer::Clean);
        host.clear();
        let returned = run(return_all(&host, &reg, &life, WAIT)).unwrap();
        let mut items = returned.items.clone();
        items.sort();
        assert_eq!(items, vec![tab("a.md"), tab("b.md"), tab("c.md")]);
        assert_eq!(returned.seqs.len(), 3);
        assert!(
            Iterator::all(&mut returned.seqs.iter(), Option::is_some),
            "{:?}",
            returned.seqs
        );
        assert_eq!(returned.main_slice.label, MAIN_LABEL);
        assert_eq!(returned.main_slice.owners, Some(Default::default()));
        let wire = serde_json::to_value(&returned).unwrap();
        assert!(wire.get("mainSlice").is_some() && wire.get("seqs").is_some());
        let mut journal = returning(&sink.file(), "A");
        journal.sort();
        assert_eq!(journal, items, "journaled in the old profile's section");
        assert_eq!(host.returned()[0]["reason"], "profile_switch");
        assert!(!has(&reg, "pane-1") && !has(&reg, "pane-2"));
        let mut destroyed = host.destroyed();
        destroyed.sort();
        assert_eq!(destroyed, vec!["pane-1".to_owned(), "pane-2".to_owned()]);
    }

    #[tokio::test(start_paused = true)]
    async fn n_satellites_wait_once() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        for label in ["pane-1", "pane-2", "pane-3"] {
            satellite(&host, label, &[tab(&format!("{label}.md"))]);
        }
        let started = tokio::time::Instant::now();
        let refusal = return_all(&host, &reg, &life, 1_000).await.unwrap_err();
        let took = started.elapsed();
        assert_eq!(refusal.reason, "unresponsive");
        assert!(took >= std::time::Duration::from_millis(1_000), "{took:?}");
        assert!(took < std::time::Duration::from_millis(1_500), "{took:?}");
        assert_eq!(host.events(RETURN_CHECK_EVENT).len(), 3);
    }

    #[test]
    fn a_move_begun_during_the_freeze_is_refused_frozen() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        run(return_all(&host, &reg, &life, WAIT)).unwrap();
        host.clear();
        assert!(refused_frozen(&host, &reg));
        assert!(!Iterator::any(&mut host.fx.borrow().iter(), |f| matches!(
            f,
            Fx::Created(_)
        )));
    }

    #[test]
    fn a_move_begun_during_the_round_is_refused_frozen() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let (out, ()) = run(async {
            tokio::join!(return_all(&host, &reg, &life, WAIT), async {
                tokio::task::yield_now().await;
                assert!(refused_frozen(&host, &reg));
                assert!(return_check_ack(&life, "pane-1", false));
            })
        });
        assert!(out.is_ok());
    }

    #[test]
    fn a_quit_during_the_switch_upgrades_the_freeze_and_returns_nothing() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        let (out, ()) = run(async {
            tokio::join!(return_all(&host, &reg, &life, WAIT), async {
                tokio::task::yield_now().await;
                persist::quit_freeze(&host, &reg);
                assert!(return_check_ack(&life, "pane-1", false));
            })
        });
        assert_eq!(
            out.unwrap_err(),
            ReturnRefusal {
                reason: moves::reason::FROZEN,
                label: None
            }
        );
        assert_eq!(frozen(&reg), Some(Frozen::Quit));
        assert!(has(&reg, "pane-1"), "the quit saves it for the next launch");
        assert!(host.returned().is_empty());
        persist::main_state_applied(&host, &reg);
        assert_eq!(
            frozen(&reg),
            Some(Frozen::Quit),
            "main's hook leaves a quit"
        );
    }

    #[test]
    fn a_switch_during_a_quit_is_refused_frozen() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        persist::quit_freeze(&host, &reg);
        host.clear();
        let refusal = run(return_all(&host, &reg, &life, WAIT)).unwrap_err();
        assert_eq!(refusal.reason, moves::reason::FROZEN);
        assert!(host.events(RETURN_CHECK_EVENT).is_empty());
        assert_eq!(frozen(&reg), Some(Frozen::Quit));
    }

    #[test]
    fn unfreeze_after_success_clears_the_switch_but_never_a_quit() {
        let reg = WindowRegistry::new();
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        host.answer("pane-1", Answer::Clean);
        run(return_all(&host, &reg, &life, WAIT)).unwrap();
        unfreeze_membership(&reg);
        assert_eq!(frozen(&reg), None);
        assert!(!refused_frozen(&host, &reg));
        unfreeze_membership(&reg);
        assert_eq!(frozen(&reg), None, "a no-op when not frozen");
        persist::quit_freeze(&host, &reg);
        unfreeze_membership(&reg);
        assert_eq!(frozen(&reg), Some(Frozen::Quit));
    }

    #[test]
    fn the_new_profile_s_saved_windows_return_to_main_after_the_switch() {
        let sink = Fake::new("A");
        let reg =
            WindowRegistry::with_persist_sink(Arc::clone(&sink) as Arc<dyn persist::PersistSink>);
        let life = Lifecycle::default();
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-1", &[tab("a.md")]);
        persist::quit_write(&reg);
        let reg =
            WindowRegistry::with_persist_sink(Arc::clone(&sink) as Arc<dyn persist::PersistSink>);
        *sink.principal.lock().unwrap() = Some(crate::domain::Principal::from("B"));
        after_profile_selected(&reg);
        assert!(returning(&sink.file(), "B").is_empty(), "B saved nothing");
        *sink.principal.lock().unwrap() = Some(crate::domain::Principal::from("A"));
        after_profile_selected(&reg);
        assert_eq!(returning(&sink.file(), "A"), vec![tab("a.md")]);
    }
}
