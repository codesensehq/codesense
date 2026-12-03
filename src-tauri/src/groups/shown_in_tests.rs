// SPDX-License-Identifier: MIT
//! One group file, one window: `shown_in` reads the live registry's `layoutRef`s, and `show`
//! refuses with `shownIn` while another window shows the file, changing nothing.

use super::*;
use crate::groups::shape::OwnerKind;
use crate::windows::registry::test_host::Recorder;

const ORG: &str = "acme/ctx";

fn file(id: &str) -> GroupFileRef {
    GroupFileRef {
        owner: OwnerKind::Group,
        id: id.to_owned(),
    }
}

/// `main` (window 1) and a ready satellite `sat-1` (window 2).
fn two_windows(host: &Recorder) -> WindowRegistry {
    let registry = WindowRegistry::new();
    registry.add_satellite(host, "sat-1").unwrap();
    registry.set_pending(host, "sat-1", false).unwrap();
    registry
}

fn layout_of(registry: &WindowRegistry, label: &str) -> Option<String> {
    registry.locked().layout_ref_of(label)
}

#[test]
fn a_files_layout_ref_is_its_file_key() {
    assert_eq!(layout_ref(ORG, &file("fg-1")), "acme/ctx:fg-1");
}

#[test]
fn shown_in_names_the_other_window_only() {
    let host = Recorder::default();
    let registry = two_windows(&host);
    let layout = layout_ref(ORG, &file("fg-1"));
    registry
        .set_layout(&host, "sat-1", "sat-1", Some(layout.clone()))
        .unwrap();
    assert_eq!(shown_in(&registry.locked(), "main", &layout), Some(2));
    assert_eq!(shown_in(&registry.locked(), "sat-1", &layout), None);
    assert_eq!(shown_in(&registry.locked(), "main", "acme/ctx:fg-2"), None);
}

#[test]
fn show_refuses_while_another_window_shows_the_file_and_changes_nothing() {
    let host = Recorder::default();
    let registry = two_windows(&host);
    let kept = layout_ref(ORG, &file("fg-0"));
    let layout = layout_ref(ORG, &file("fg-1"));
    registry
        .set_layout(&host, "main", "main", Some(kept.clone()))
        .unwrap();
    registry
        .set_layout(&host, "sat-1", "sat-1", Some(layout.clone()))
        .unwrap();
    host.clear();

    let reply = show(&registry, &host, "main", layout.clone(), true).unwrap();
    assert_eq!(
        reply,
        Reply::Refused {
            reason: RefusalReason::ShownIn,
            message: RefusalReason::ShownIn.refusal_text().to_owned(),
            fix: Some(Fix::Windows { windows: vec![2] }),
        }
    );
    assert_eq!(
        RefusalReason::ShownIn.refusal_text(),
        "One workspace or group can't show in two windows at once."
    );
    assert_eq!(layout_of(&registry, "main"), Some(kept));
    assert_eq!(layout_of(&registry, "sat-1"), Some(layout));
    assert!(
        host.effects.borrow().is_empty(),
        "no slice sent, no window focused"
    );
}

#[test]
fn show_puts_a_file_no_other_window_shows_in_this_window() {
    let host = Recorder::default();
    let registry = two_windows(&host);
    let layout = layout_ref(ORG, &file("fg-1"));

    let reply = show(&registry, &host, "main", layout.clone(), true).unwrap();
    assert_eq!(
        reply,
        Reply::Ok {
            result: json!({ "layoutRef": layout }),
        }
    );
    assert_eq!(layout_of(&registry, "main"), Some(layout.clone()));
    // Showing it again where it already shows is no refusal.
    let again = show(&registry, &host, "main", layout.clone(), true).unwrap();
    assert!(matches!(again, Reply::Ok { .. }));
    // And the other window is now the one refused.
    let other = show(&registry, &host, "sat-1", layout, true).unwrap();
    assert!(matches!(
        other,
        Reply::Refused {
            reason: RefusalReason::ShownIn,
            ..
        }
    ));
}

/// Another window took the file between the check and the set: the registry kept both layouts
/// and focused it, and the reply names it.
#[test]
fn a_file_taken_between_the_check_and_the_set_is_refused_naming_the_taker() {
    let host = Recorder::default();
    let registry = two_windows(&host);
    let layout = layout_ref(ORG, &file("fg-1"));
    let reply = settled(
        &registry.locked(),
        layout,
        SetLayoutOutcome {
            focused: Some("sat-1".to_owned()),
            ..Default::default()
        },
    );
    assert_eq!(
        reply,
        Reply::Refused {
            reason: RefusalReason::ShownIn,
            message: RefusalReason::ShownIn.refusal_text().to_owned(),
            fix: Some(Fix::Windows { windows: vec![2] }),
        }
    );
}

#[test]
fn with_the_flag_off_show_is_refused_and_changes_nothing() {
    let host = Recorder::default();
    let registry = two_windows(&host);
    host.clear();
    let layout = layout_ref(ORG, &file("fg-1"));
    let reply = show(&registry, &host, "main", layout, false).unwrap();
    assert!(matches!(
        reply,
        Reply::Refused {
            reason: RefusalReason::FlagOff,
            fix: None,
            ..
        }
    ));
    assert_eq!(layout_of(&registry, "main"), None);
    assert!(host.effects.borrow().is_empty());
}

#[test]
fn the_show_path_reads_the_registry_and_writes_no_group_record() {
    // The registry is the one record of which window shows what: no store, no index file.
    let source = include_str!("shown_in.rs");
    for word in ["GroupStore", "StoreWrite", "index_path", "fs::write"] {
        assert!(!source.contains(word), "shown_in.rs names {word}");
    }
}
