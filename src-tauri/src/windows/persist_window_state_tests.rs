// SPDX-License-Identifier: MIT
//! `shell` and `repo` in `windows.json`: the `set_layout` write, the restore of a shell window
//! with no items, the flag-off rule and the boot repo check.

use std::collections::BTreeSet;

use serde_json::json;

use super::bench::*;
use super::*;
use crate::windows::registry::WindowRegistry;

const P1: &str = "pane-0b8e4e2a-5b2a-4c1e-9f3a-7d6c5b4a3f21";
const P2: &str = "pane-1c9f5f3b-6c3b-4d2f-8a4b-8e7d6c5b4a32";

fn attached(repos: &[&str]) -> BTreeSet<String> {
    Iterator::collect(repos.iter().map(|r| (*r).to_owned()))
}

/// `windows` (label, layout, keys, extras) as principal `A`'s section.
fn put(sink: &Fake, windows: &[(&str, Option<&str>, &[ItemKey], Value)]) {
    let rows: Vec<(&str, Option<&str>, &[ItemKey])> =
        windows.iter().map(|(l, r, k, _)| (*l, *r, *k)).collect();
    let mut section = section(&rows, &[]);
    for (i, (_, _, _, extras)) in windows.iter().enumerate() {
        for (k, v) in extras.as_object().unwrap() {
            section["windows"][i][k] = v.clone();
        }
    }
    sink.put_file(&file_of(0, json!({ "A": section })));
}

fn window<'f>(file: &'f Value, label: &str) -> Option<&'f Value> {
    file["profiles"]["A"]["windows"].as_array()?.iter().find(|w| w["label"] == label)
}

fn on_repo(reg: &WindowRegistry, rec: &Rec, repo: &str) {
    reg.set_repo(rec, MAIN_LABEL, repo.into(), &attached(&[repo])).unwrap();
}

#[test]
fn set_layout_writes_shell_and_repo_into_extras_and_keeps_the_others() {
    let sink = Fake::new("A");
    put(&sink, &[(P1, None, &[tab("a.md")], json!({ "note": "x" }))]);
    let (reg, rec) = reg(&sink, &[(P1, None, &[tab("a.md")])]);
    on_repo(&reg, &rec, "org-a");
    reg.set_layout(&rec, P1, P1, Some("org-a:g".into())).unwrap();
    let file = sink.file();
    let saved = window(&file, P1).unwrap();
    assert_eq!(
        (&saved["layoutRef"], &saved["shell"], &saved["repo"], &saved["note"]),
        (&json!("org-a:g"), &json!(true), &json!("org-a"), &json!("x"))
    );
    assert_eq!(saved["items"], json!([tab("a.md")]));
}

#[test]
fn a_failed_set_layout_write_stays_in_memory_and_the_next_writer_saves_it() {
    let sink = Fake::new("A");
    let (reg, rec) = reg(&sink, &[(P1, None, &[tab("a.md")])]);
    on_repo(&reg, &rec, "org-a");
    *sink.fail_next.lock().unwrap() = 1;
    reg.set_layout(&rec, P1, P1, Some("org-a:g".into())).unwrap();
    assert_eq!(reg.get_slice(MAIN_LABEL, P1).unwrap().layout_ref.as_deref(), Some("org-a:g"));
    quit_write(&reg);
    let file = sink.file();
    assert_eq!(window(&file, P1).unwrap()["layoutRef"], json!("org-a:g"));
    assert_eq!(window(&file, P1).unwrap()["shell"], json!(true));
}

#[test]
fn an_old_entry_reads_shell_false_and_takes_mains_repo_once_known() {
    let sink = Fake::new("A");
    put(&sink, &[(P1, Some("layout-1"), &[tab("a.md")], json!({}))]);
    let (reg, rec) = reg(&sink, &[]);
    boot(&rec, &reg, true);
    let slice = reg.get_slice(MAIN_LABEL, P1).unwrap();
    assert_eq!((slice.shell, slice.repo), (false, None));
    on_repo(&reg, &rec, "org-a");
    assert_eq!(reg.get_slice(MAIN_LABEL, P1).unwrap().repo.as_deref(), Some("org-a"));
}

#[test]
fn a_shell_window_with_no_items_is_restored_and_survives_the_quit_write() {
    let sink = Fake::new("A");
    *sink.attached.lock().unwrap() = Some(attached(&["org-a"]));
    put(&sink, &[(P1, Some("org-a:g"), &[], json!({ "shell": true, "repo": "org-a" }))]);
    let (reg, _rec) = reg(&sink, &[]);
    boot(&_rec, &reg, true);
    let slice = reg.get_slice(MAIN_LABEL, P1).unwrap();
    assert_eq!(
        (slice.shell, slice.repo.as_deref(), slice.layout_ref.as_deref()),
        (true, Some("org-a"), Some("org-a:g"))
    );
    quit_write(&reg);
    assert!(window(&sink.file(), P1).is_some());
}

#[test]
fn with_tiles_off_a_shell_entry_returns_its_keys_is_kept_and_comes_back_with_tiles_on() {
    let sink = Fake::new("A");
    put(&sink, &[(P1, Some("org-a:g"), &[tab("a.md")], json!({ "shell": true, "repo": "org-a" }))]);
    let (reg, rec) = reg(&sink, &[]);
    boot(&rec, &reg, false);
    let file = sink.file();
    assert_eq!(returning(&file, "A"), vec![tab("a.md")]);
    let saved = window(&file, P1).unwrap();
    assert_eq!(
        (&saved["items"], &saved["layoutRef"], &saved["shell"], &saved["repo"]),
        (&json!([]), &json!("org-a:g"), &json!(true), &json!("org-a"))
    );
    // A quit with the flag off keeps the entry.
    quit_write(&reg);
    assert!(window(&sink.file(), P1).is_some());
    // Flag on again: the window comes back with its layout and no duplicated body.
    let again = sink.reboot("A");
    let (reg, rec) = super::bench::reg(&again, &[]);
    boot(&rec, &reg, true);
    let slice = reg.get_slice(MAIN_LABEL, P1).unwrap();
    assert_eq!((slice.layout_ref.as_deref(), slice.items), (Some("org-a:g"), vec![]));
}

#[test]
fn an_entry_on_an_unattached_repo_returns_its_keys_once_and_is_dropped() {
    let sink = Fake::new("A");
    *sink.attached.lock().unwrap() = Some(attached(&["org-a"]));
    put(
        &sink,
        &[
            (P1, None, &[tab("a.md")], json!({ "repo": "org-b" })),
            (P2, None, &[tab("b.md")], json!({ "repo": "org-a" })),
        ],
    );
    let (reg, rec) = reg(&sink, &[]);
    boot(&rec, &reg, true);
    let file = sink.file();
    assert!(window(&file, P1).is_none());
    assert_eq!(returning(&file, "A"), vec![tab("a.md")]);
    assert!(Locked::has_window(&reg.locked(), P2));
    assert!(!Locked::has_window(&reg.locked(), P1));
}

#[test]
fn a_failed_attachment_read_drops_nothing() {
    let sink = Fake::new("A");
    put(&sink, &[(P1, None, &[tab("a.md")], json!({ "repo": "org-b" }))]);
    let (reg, rec) = reg(&sink, &[]);
    boot(&rec, &reg, true);
    assert!(Locked::has_window(&reg.locked(), P1));
}

#[test]
fn the_repair_compares_repo_and_id_pairs() {
    let sink = Fake::new("A");
    put(
        &sink,
        &[
            (P1, Some("g"), &[tab("a.md")], json!({ "repo": "org-a" })),
            (P2, Some("g"), &[tab("b.md")], json!({ "repo": "org-b" })),
        ],
    );
    let (reg, rec) = reg(&sink, &[]);
    boot(&rec, &reg, true);
    assert_eq!(reg.get_slice(MAIN_LABEL, P1).unwrap().layout_ref.as_deref(), Some("g"));
    assert_eq!(
        reg.get_slice(MAIN_LABEL, P2).unwrap().layout_ref.as_deref(),
        Some("g"),
        "a cross-repo pair both stay"
    );
}
