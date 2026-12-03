// SPDX-License-Identifier: MIT
//! A satellite that renders a workspace or group: `shell`, `auto` and `shownIn`.

use std::collections::BTreeSet;

use super::test_host::Recorder;
use super::*;

/// A registry with `main` on `org-a` and the ready satellites `labels`, which take its repo.
pub(super) fn on_repo(host: &Recorder, labels: &[&str]) -> WindowRegistry {
    let reg = WindowRegistry::new();
    reg.set_repo(host, MAIN_LABEL, "org-a".into(), &attached()).unwrap();
    for l in labels {
        reg.add_satellite(host, l).unwrap();
        reg.ready(host, l).unwrap();
    }
    host.clear();
    reg
}

pub(super) fn attached() -> BTreeSet<String> {
    BTreeSet::from(["org-a".to_owned(), "org-b".to_owned()])
}

fn slice(reg: &WindowRegistry, label: &str) -> WindowSlice {
    reg.get_slice(MAIN_LABEL, label).unwrap()
}

#[test]
fn shell_is_false_on_add_true_on_the_first_layout_and_kept_after_null() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1"]);
    assert!(!slice(&reg, "sat-1").shell);
    reg.set_layout(&host, "sat-1", "sat-1", Some("org-a:grp".into())).unwrap();
    assert!(slice(&reg, "sat-1").shell);
    reg.set_layout(&host, "sat-1", "sat-1", None).unwrap();
    assert!(slice(&reg, "sat-1").shell, "nothing clears shell");
    reg.set_layout(&host, MAIN_LABEL, MAIN_LABEL, Some("org-a:home".into())).unwrap();
    assert!(!slice(&reg, MAIN_LABEL).shell, "main is never a shell satellite");
}

#[test]
fn an_auto_refusal_focuses_nothing_and_a_persons_focuses_the_holder() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1", "sat-2"]);
    reg.set_layout(&host, "sat-1", "sat-1", Some("org-a:grp".into())).unwrap();
    host.clear();
    let auto = LayoutAsk { auto: true, ..LayoutAsk::default() };
    let out = reg
        .set_layout_with(&host, "sat-2", "sat-2", Some("org-a:grp".into()), auto)
        .unwrap();
    assert_eq!(out.focused.as_deref(), Some("sat-1"));
    assert!(host.focused().is_empty());
    reg.set_layout(&host, "sat-2", "sat-2", Some("org-a:grp".into())).unwrap();
    assert_eq!(host.focused(), vec!["sat-1".to_owned()]);
}

#[test]
fn shown_in_names_the_other_windows_of_the_same_repo_only() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1", "sat-2", "sat-3"]);
    reg.set_repo(&host, "sat-3", "org-b".into(), &attached()).unwrap();
    reg.set_layout(&host, "sat-1", "sat-1", Some("org-a:one".into())).unwrap();
    reg.set_layout(&host, "sat-2", "sat-2", Some("org-a:two".into())).unwrap();
    reg.set_layout(&host, "sat-3", "sat-3", Some("org-b:three".into())).unwrap();
    let one = slice(&reg, "sat-1").shown_in;
    assert_eq!(one, BTreeMap::from([("two".to_owned(), "sat-2".to_owned())]));
    let two = slice(&reg, "sat-2").shown_in;
    assert_eq!(two, BTreeMap::from([("one".to_owned(), "sat-1".to_owned())]));
    assert!(slice(&reg, "sat-3").shown_in.is_empty(), "another repo's ids are absent");
    // The holder's own slice is pushed with the new map, not only read on demand.
    host.clear();
    reg.set_layout(&host, "sat-2", "sat-2", None).unwrap();
    assert!(slice(&reg, "sat-1").shown_in.is_empty(), "a null removes the entry");
    assert!(host.sent_to().iter().any(|(l, _)| l == "sat-1"));
}

#[test]
fn a_closed_window_leaves_shown_in() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1", "sat-2"]);
    reg.set_layout(&host, "sat-2", "sat-2", Some("org-a:two".into())).unwrap();
    assert_eq!(slice(&reg, "sat-1").shown_in.len(), 1);
    {
        let mut locked = reg.locked();
        locked.remove_empty_satellite("sat-2").unwrap();
        locked.tell_list(&host);
    }
    assert!(slice(&reg, "sat-1").shown_in.is_empty());
}
