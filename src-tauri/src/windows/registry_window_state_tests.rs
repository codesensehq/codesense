// SPDX-License-Identifier: MIT
//! One window shows one (repo, id), and `window_set_layout`'s refusals.

use super::shell::{attached, on_repo};
use super::test_host::Recorder;
use super::*;

fn needs_repo() -> LayoutAsk {
    LayoutAsk { needs_repo: true, ..LayoutAsk::default() }
}

#[test]
fn the_same_id_on_two_repos_shows_in_two_windows() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1", "sat-2"]);
    reg.set_repo(&host, "sat-2", "org-b".into(), &attached()).unwrap();
    let a = reg.set_layout(&host, "sat-1", "sat-1", Some("org-a:ws_home".into())).unwrap();
    let b = reg.set_layout(&host, "sat-2", "sat-2", Some("org-b:ws_home".into())).unwrap();
    assert_eq!((a, b), (SetLayoutOutcome::default(), SetLayoutOutcome::default()));
    assert_eq!(reg.showing("org-a", "ws_home").as_deref(), Some("sat-1"));
    assert_eq!(reg.showing("org-b", "ws_home").as_deref(), Some("sat-2"));
    assert_eq!(reg.showing("org-c", "ws_home"), None);
}

#[test]
fn the_same_pair_twice_is_refused_focused_and_a_pending_holder_refuses_pending() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1", "sat-2", "sat-3"]);
    reg.set_layout(&host, "sat-1", "sat-1", Some("org-a:g".into())).unwrap();
    let out = reg.set_layout(&host, "sat-2", "sat-2", Some("org-a:g".into())).unwrap();
    assert_eq!(out.focused.as_deref(), Some("sat-1"));
    assert_eq!(reg.get_slice(MAIN_LABEL, "sat-2").unwrap().layout_ref, None);
    reg.set_pending(&host, "sat-1", true).unwrap();
    host.clear();
    let out = reg.set_layout(&host, "sat-3", "sat-3", Some("org-a:g".into())).unwrap();
    assert_eq!((out.pending.as_deref(), out.focused), (Some("sat-1"), None));
    assert!(host.focused().is_empty(), "a pending window is never focused");
}

#[test]
fn no_repo_closing_and_frozen_refuse_and_change_nothing() {
    let host = Recorder::default();
    let reg = WindowRegistry::new();
    reg.add_satellite(&host, "sat-1").unwrap();
    let out = reg
        .set_layout_with(&host, MAIN_LABEL, "sat-1", Some("org-a:g".into()), needs_repo())
        .unwrap();
    assert_eq!(out.refused, Some(LayoutRefusal::NoRepo));
    reg.set_repo(&host, "sat-1", "org-a".into(), &attached()).unwrap();
    let closing = LayoutAsk { closing: true, ..needs_repo() };
    let out = reg
        .set_layout_with(&host, MAIN_LABEL, "sat-1", Some("org-a:g".into()), closing)
        .unwrap();
    assert_eq!(out.refused, Some(LayoutRefusal::Closing));
    reg.locked().freeze_membership(Frozen::Switch);
    let out = reg
        .set_layout_with(&host, MAIN_LABEL, "sat-1", Some("org-a:g".into()), needs_repo())
        .unwrap();
    assert_eq!(out.refused, Some(LayoutRefusal::Frozen));
    assert_eq!(reg.get_slice(MAIN_LABEL, "sat-1").unwrap().layout_ref, None);
}

#[test]
fn a_window_in_a_move_refuses_moving_and_changes_nothing() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1"]);
    let key = ItemKey { kind: "tab".to_owned(), team: "org/team".to_owned(), id: "a.md".to_owned() };
    let started = moves::move_item(&host, &reg, MAIN_LABEL, &key, "sat-1", true);
    assert!(matches!(started, moves::MoveStart::Started { .. }), "{started:?}");
    let before = reg.get_slice(MAIN_LABEL, "sat-1").unwrap();
    host.clear();
    for label in ["sat-1", MAIN_LABEL] {
        let out = reg
            .set_layout_with(&host, MAIN_LABEL, label, Some("org-a:g".into()), needs_repo())
            .unwrap();
        assert_eq!(out.refused, Some(LayoutRefusal::Moving), "{label}");
    }
    assert_eq!(reg.get_slice(MAIN_LABEL, "sat-1").unwrap(), before);
    assert_eq!(reg.showing("org-a", "g"), None);
    assert!(host.effects.borrow().is_empty(), "a refusal emits nothing");
}

#[test]
fn a_satellite_sets_only_its_own_and_main_sets_any() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1", "sat-2"]);
    assert!(reg.set_layout(&host, "sat-1", "sat-2", Some("org-a:g".into())).is_err());
    reg.set_layout(&host, MAIN_LABEL, "sat-2", Some("org-a:g".into())).unwrap();
    assert_eq!(reg.showing("org-a", "g").as_deref(), Some("sat-2"));
}

#[test]
fn one_change_emits_once_to_its_own_label() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1"]);
    reg.set_repo(&host, "sat-1", "org-b".into(), &attached()).unwrap();
    host.clear();
    reg.set_layout(&host, "sat-1", "sat-1", Some("org-b:g".into())).unwrap();
    let sent: Vec<String> = host.sent_to().into_iter().map(|(l, _)| l).collect();
    assert_eq!(sent, vec!["sat-1".to_owned()]);
}
