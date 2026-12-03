// SPDX-License-Identifier: MIT
//! `windows::open`: Open in New Window on the move bench (`moves::bench`).

use std::collections::BTreeMap;

use super::*;
use crate::windows::item_key::TILE_ITEM_KIND;
use crate::windows::moves::bench::{ack, satellite, slice, Fx, Rec};
use crate::windows::moves::{hand_off_ack, on_timer, window_gone, window_ready, AckOutcome};
use crate::windows::registry::{Frozen, Seed, WindowSlice};
use crate::windows::terminal_refusal::{self, TerminalFacts};
use crate::windows::MAIN_LABEL;

const REPO: &str = "acme";
const GROUP: &str = "fg-morning";

fn ask<'a>(caller: &'a str, repo: &'a str, id: &'a str) -> OpenAsk<'a> {
    OpenAsk {
        caller,
        repo,
        id,
        name: "Morning triage",
        tiles_on: true,
    }
}

/// A ready satellite `label` on `repo` showing its file `id`.
fn showing(rec: &Rec<'_>, label: &str, repo: &str, id: &str) {
    satellite(rec, label, &[]);
    rec.reg
        .set_repo(rec, label, repo.to_owned(), &[repo.to_owned()].into())
        .unwrap();
    rec.reg
        .set_layout(rec, label, label, Some(layout_ref(repo, id)))
        .unwrap();
}

fn tile(id: &str) -> ItemKey {
    ItemKey {
        kind: TILE_ITEM_KIND.to_owned(),
        team: "acme:docs".to_owned(),
        id: id.to_owned(),
    }
}

fn tiles(keys: &[ItemKey]) -> Vec<(ItemKey, BodyFacts)> {
    keys.iter().map(|k| (k.clone(), BodyFacts::default())).collect()
}

type Read = Result<Vec<(ItemKey, BodyFacts)>, ReadRefusal>;

async fn read_ok(keys: Vec<ItemKey>) -> Read {
    Ok(tiles(&keys))
}

async fn read_with(items: Vec<(ItemKey, BodyFacts)>) -> Read {
    Ok(items)
}

async fn read_err(refusal: ReadRefusal) -> Read {
    Err(refusal)
}

/// A read an early answer never reaches.
async fn no_read() -> Read {
    panic!("no tile read")
}

/// A check an early answer or a refused read never reaches.
async fn no_check() -> Vec<CanMoveResult> {
    panic!("no check")
}

fn ok(items: &[(ItemKey, BodyFacts)]) -> Vec<CanMoveResult> {
    items
        .iter()
        .map(|(key, _)| CanMoveResult {
            key: key.clone(),
            ok: true,
            reason: None,
            text: None,
        })
        .collect()
}

fn no(key: &ItemKey, why: &str) -> CanMoveResult {
    CanMoveResult {
        key: key.clone(),
        ok: false,
        reason: Some(why.to_owned()),
        text: None,
    }
}

/// The hand-off the caller heard for the open: its move id.
fn handed_off(rec: &Rec<'_>, caller: &str) -> String {
    let offs = rec.events(moves::HAND_OFF_EVENT);
    let (label, payload) = offs.last().expect("a hand-off").clone();
    assert_eq!(label, caller);
    assert_eq!(payload["key"]["kind"], "layout");
    payload["moveId"].as_str().unwrap().to_owned()
}

fn created(rec: &Rec<'_>) -> Vec<String> {
    rec.fx
        .borrow()
        .iter()
        .filter_map(|f| match f {
            Fx::Created(label) => Some(label.clone()),
            _ => None,
        })
        .collect()
}

fn destroyed(rec: &Rec<'_>) -> Vec<(String, bool)> {
    rec.fx
        .borrow()
        .iter()
        .filter_map(|f| match f {
            Fx::Destroyed { label, under_lock } => Some((label.clone(), *under_lock)),
            _ => None,
        })
        .collect()
}

/// The windows whose newest slice shows `layout`, after each slice sent: never two.
fn holders_over_time(rec: &Rec<'_>, layout: &str) -> Vec<usize> {
    let mut shows: BTreeMap<String, Option<String>> = BTreeMap::new();
    let mut counts = Vec::new();
    for f in rec.fx.borrow().iter() {
        if let Fx::Slice(WindowSlice {
            label, layout_ref, ..
        }) = f
        {
            shows.insert(label.clone(), layout_ref.clone());
            counts.push(
                shows
                    .values()
                    .filter(|l| l.as_deref() == Some(layout))
                    .count(),
            );
        }
    }
    counts
}

/// Opens `ask` through `begin`, readies the window and acks the hand-off with `ok`.
async fn open_and_ack(rec: &Rec<'_>, ask: &OpenAsk<'_>, ok: bool) -> (String, OpenResult) {
    let begun = begin(rec, rec.reg, ask).expect("begun");
    let label = begun.label.clone();
    window_ready(rec, rec.reg, &label).unwrap();
    let id = handed_off(rec, ask.caller);
    let why = (!ok).then_some(reason::DIRTY);
    hand_off_ack(rec, rec.reg, ask.caller, &ack(&id, ok, why));
    (label, finish(begun).await)
}

#[tokio::test]
async fn a_group_shown_in_the_caller_opens_and_the_caller_reads_null_in_one_transaction() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    showing(&rec, "sat-1", REPO, GROUP);
    rec.clear();
    let (label, out) = open_and_ack(&rec, &ask("sat-1", REPO, GROUP), true).await;
    assert_eq!(out, OpenResult::Opened(label.clone()));
    assert_eq!(slice(&reg, "sat-1").layout_ref, None);
    let opened = slice(&reg, &label);
    assert_eq!(opened.layout_ref.as_deref(), Some("acme:fg-morning"));
    assert!(opened.shell);
    assert!(!opened.pending);
    assert_eq!(opened.repo.as_deref(), Some(REPO));
    assert!(opened.items.is_empty(), "the new window's state is empty");
    let layout = layout_ref(REPO, GROUP);
    let counts = holders_over_time(&rec, &layout);
    assert!(counts.iter().all(|n| *n <= 1), "{counts:?}");
    assert_eq!(counts.last(), Some(&1));
}

#[tokio::test]
async fn the_new_window_takes_the_given_repo_when_the_caller_is_on_another() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    showing(&rec, "sat-1", "other", "fg-home");
    let (label, out) = open_and_ack(&rec, &ask("sat-1", REPO, GROUP), true).await;
    assert_eq!(out, OpenResult::Opened(label.clone()));
    let opened = slice(&reg, &label);
    assert_eq!(opened.repo.as_deref(), Some(REPO));
    assert!(opened.shell);
    // The caller showed another file: it keeps it.
    assert_eq!(
        slice(&reg, "sat-1").layout_ref.as_deref(),
        Some("other:fg-home")
    );
}

#[tokio::test]
async fn shown_elsewhere_focuses_that_window_and_runs_no_check_even_with_an_unsaved_edit() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    showing(&rec, "sat-2", REPO, GROUP);
    rec.clear();
    let out = open_with(
        &rec,
        &reg,
        &ask(MAIN_LABEL, REPO, GROUP),
        no_read(),
        |items: Vec<(ItemKey, BodyFacts)>| async move {
            vec![no(&items[0].0, reason::DIRTY)]
        },
    )
    .await;
    assert_eq!(out, OpenResult::Focused("sat-2".to_owned()));
    let focused: Vec<_> = rec
        .fx
        .borrow()
        .iter()
        .filter_map(|f| match f {
            Fx::Focused { label, under_lock } => Some((label.clone(), *under_lock)),
            _ => None,
        })
        .collect();
    assert_eq!(focused, vec![("sat-2".to_owned(), false)]);
    assert!(created(&rec).is_empty());
}

#[tokio::test]
async fn a_second_call_while_pending_answers_pending_with_no_check() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    let begun = begin(&rec, &reg, &ask(MAIN_LABEL, REPO, GROUP)).unwrap();
    rec.clear();
    let out = open_with(
        &rec,
        &reg,
        &ask(MAIN_LABEL, REPO, GROUP),
        no_read(),
        |_: Vec<(ItemKey, BodyFacts)>| no_check(),
    )
    .await;
    assert_eq!(out, OpenResult::Pending(begun.label.clone()));
    assert!(created(&rec).is_empty());
}

#[tokio::test]
async fn another_window_asking_for_the_file_mid_open_is_told_pending_and_the_open_wins() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    satellite(&rec, "sat-2", &[]);
    let begun = begin(&rec, &reg, &ask(MAIN_LABEL, REPO, GROUP)).unwrap();
    let label = begun.label.clone();
    let layout = layout_ref(REPO, GROUP);
    let out = reg
        .set_layout(&rec, "sat-2", "sat-2", Some(layout.clone()))
        .unwrap();
    assert_eq!(out.pending.as_deref(), Some(label.as_str()));
    assert_eq!(slice(&reg, "sat-2").layout_ref, None);
    window_ready(&rec, &reg, &label).unwrap();
    let id = handed_off(&rec, MAIN_LABEL);
    hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&id, true, None));
    assert_eq!(finish(begun).await, OpenResult::Opened(label.clone()));
    assert_eq!(slice(&reg, &label).layout_ref.as_deref(), Some(&*layout));
    assert_eq!(slice(&reg, "sat-2").layout_ref, None);
    let counts = holders_over_time(&rec, &layout);
    assert!(counts.iter().all(|n| *n <= 1), "{counts:?}");
}

#[tokio::test]
async fn a_commit_that_finds_the_file_in_a_third_window_aborts_shown_and_changes_no_window() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    let begun = begin(&rec, &reg, &ask(MAIN_LABEL, REPO, GROUP)).unwrap();
    let label = begun.label.clone();
    let layout = layout_ref(REPO, GROUP);
    // A third window comes to hold the file by a path that skips the request-time check.
    let seed = Seed {
        items: vec![],
        layout_ref: Some(layout.clone()),
        shell: true,
        repo: Some(REPO.to_owned()),
        placement: None,
    };
    reg.locked()
        .add_seeded_satellite(&rec, "sat-3", seed)
        .unwrap();
    window_ready(&rec, &reg, &label).unwrap();
    let id = handed_off(&rec, MAIN_LABEL);
    hand_off_ack(&rec, &reg, MAIN_LABEL, &ack(&id, true, None));
    assert_eq!(
        finish(begun).await,
        OpenResult::Aborted {
            reason: reason::SHOWN.to_owned()
        }
    );
    assert_eq!(slice(&reg, "sat-3").layout_ref.as_deref(), Some(&*layout));
    assert!(destroyed(&rec).iter().any(|(l, _)| *l == label));
    assert_eq!(reg.locked().layout_holder(&layout).as_deref(), Some("sat-3"));
}

#[tokio::test]
async fn the_same_id_in_another_repo_opens() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    showing(&rec, "sat-1", "repo-a", "ws-cli");
    let (label, out) = open_and_ack(&rec, &ask(MAIN_LABEL, "repo-b", "ws-cli"), true).await;
    assert_eq!(out, OpenResult::Opened(label.clone()));
    assert_eq!(
        slice(&reg, "sat-1").layout_ref.as_deref(),
        Some("repo-a:ws-cli")
    );
    assert_eq!(
        slice(&reg, &label).layout_ref.as_deref(),
        Some("repo-b:ws-cli")
    );
}

#[tokio::test]
async fn home_shown_nowhere_opens_and_leaves_the_caller_unchanged() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    showing(&rec, "sat-1", REPO, GROUP);
    let before = slice(&reg, "sat-1");
    let (label, out) = open_and_ack(&rec, &ask("sat-1", REPO, "fg-home"), true).await;
    assert_eq!(out, OpenResult::Opened(label.clone()));
    let after = slice(&reg, "sat-1");
    assert_eq!(after.layout_ref, before.layout_ref);
    assert_eq!(
        slice(&reg, &label).layout_ref.as_deref(),
        Some("acme:fg-home")
    );
}

#[tokio::test]
async fn a_refused_tile_answers_with_its_reason_and_changes_nothing() {
    for why in [reason::DIRTY, reason::MOVING, reason::NO_ACK] {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        showing(&rec, "sat-1", REPO, GROUP);
        let before = slice(&reg, "sat-1");
        rec.clear();
        let doc = tile("doc:acme:docs/a.md");
        let out = open_with(
            &rec,
            &reg,
            &ask("sat-1", REPO, GROUP),
            read_ok(vec![tile("tab-1"), doc.clone()]),
            |items: Vec<(ItemKey, BodyFacts)>| {
                let reg = &reg;
                async move {
                    // The check runs with the registry's lock free.
                    assert!(!reg.is_locked());
                    let mut answers = ok(&items);
                    answers[1] = no(&items[1].0, why);
                    answers
                }
            },
        )
        .await;
        assert_eq!(
            out,
            OpenResult::Refused {
                key: Some(doc),
                reason: why.to_owned(),
                text: None
            },
            "{why}"
        );
        assert_eq!(slice(&reg, "sat-1"), before);
        assert!(created(&rec).is_empty());
        assert!(rec.fx.borrow().is_empty(), "{why}: {:?}", rec.fx.borrow());
    }
}

#[tokio::test]
async fn an_unmounted_remote_agent_tile_is_refused_by_its_kind_check() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    let checks = moves::CanMoveChecks::default();
    let agent = tile("agent:acme:docs/ada");
    let facts = BodyFacts {
        terminal: Some(TerminalFacts {
            machine: Some("studio".to_owned()),
            can_move_terminals: false,
        }),
        ..BodyFacts::default()
    };
    let out = open_with(
        &rec,
        &reg,
        &ask(MAIN_LABEL, REPO, GROUP),
        read_with(vec![(agent.clone(), facts)]),
        |items: Vec<(ItemKey, BodyFacts)>| {
            let (rec, reg, checks) = (&rec, &reg, &checks);
            async move { moves::can_move_bodies(rec, reg, checks, &items, moves::NEW_WINDOW).await }
        },
    )
    .await;
    let OpenResult::Refused { key, reason, text } = out else {
        panic!("{out:?}");
    };
    assert_eq!(key, Some(agent));
    assert_eq!(reason, terminal_refusal::reason::OTHER_MACHINE);
    assert!(text.is_some_and(|t| t.contains("studio")));
    assert!(created(&rec).is_empty());
}

#[tokio::test]
async fn an_unreadable_file_is_not_found_and_a_detached_repo_is_refused() {
    for (refusal, want) in [
        (ReadRefusal::NotFound, OpenResult::NotFound),
        (ReadRefusal::RepoNotAttached, OpenResult::RepoNotAttached),
    ] {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        let out = open_with(
            &rec,
            &reg,
            &ask(MAIN_LABEL, REPO, GROUP),
            read_err(refusal),
            |_: Vec<(ItemKey, BodyFacts)>| no_check(),
        )
        .await;
        assert_eq!(out, want);
        assert!(created(&rec).is_empty());
    }
}

#[tokio::test]
async fn tiles_off_answers_flag_off_before_anything() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    showing(&rec, "sat-2", REPO, GROUP);
    rec.clear();
    let mut off = ask(MAIN_LABEL, REPO, GROUP);
    off.tiles_on = false;
    let out = open_with(
        &rec,
        &reg,
        &off,
        no_read(),
        |_: Vec<(ItemKey, BodyFacts)>| no_check(),
    )
    .await;
    assert_eq!(out, OpenResult::FlagOff);
    assert!(rec.fx.borrow().is_empty());
}

#[tokio::test]
async fn a_tile_that_turns_dirty_after_the_check_aborts_on_the_dirty_ack() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    showing(&rec, "sat-1", REPO, GROUP);
    let before = slice(&reg, "sat-1");
    rec.clear();
    let (label, out) = open_and_ack(&rec, &ask("sat-1", REPO, GROUP), false).await;
    assert_eq!(
        out,
        OpenResult::Refused {
            key: Some(layout_key(REPO, GROUP)),
            reason: reason::DIRTY.to_owned(),
            text: None
        }
    );
    // The registry changed only at a commit: the caller still shows the file.
    assert_eq!(slice(&reg, "sat-1").layout_ref, before.layout_ref);
    assert!(reg.get_slice(MAIN_LABEL, &label).is_err());
    assert_eq!(destroyed(&rec), vec![(label, false)]);
    let aborted = rec.events(moves::MOVE_ABORTED_EVENT);
    assert_eq!(aborted.len(), 1);
    assert_eq!(aborted[0].0, "sat-1");
    assert_eq!(aborted[0].1["reason"], "dirty");
    assert_eq!(aborted[0].1["key"]["kind"], "layout");
}

#[tokio::test]
async fn frozen_answers_frozen_and_a_check_outstanding_at_a_quit_creates_nothing() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    Locked::freeze_membership(&mut reg.locked(), Frozen::Switch);
    let out = open_with(
        &rec,
        &reg,
        &ask(MAIN_LABEL, REPO, GROUP),
        no_read(),
        |_: Vec<(ItemKey, BodyFacts)>| no_check(),
    )
    .await;
    assert_eq!(out, OpenResult::Frozen);

    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    let out = open_with(
        &rec,
        &reg,
        &ask(MAIN_LABEL, REPO, GROUP),
        read_ok(vec![tile("tab-1")]),
        |items: Vec<(ItemKey, BodyFacts)>| {
            let (rec, reg) = (&rec, &reg);
            async move {
                // The quit lands while the check is out.
                let mut locked = reg.locked();
                Locked::freeze_membership(&mut locked, Frozen::Quit);
                drop(locked);
                moves::abort_all_moves(rec, reg, "quit");
                ok(&items)
            }
        },
    )
    .await;
    assert_eq!(out, OpenResult::Frozen);
    assert!(created(&rec).is_empty());
    assert_eq!(Locked::window_labels(&reg.locked()), vec![MAIN_LABEL]);
}

#[tokio::test]
async fn each_ending_without_a_commit_leaves_the_caller_showing_the_file() {
    type Ender = fn(&Rec<'_>, &str, &str);
    let no_ready: Ender = |rec, _, _| {
        let id = MoveBook::find_key(Locked::book_ref(&rec.reg.locked()), &layout_key(REPO, GROUP))
            .unwrap()
            .id
            .clone();
        on_timer(rec, rec.reg, &MoveTimer::Pending(id));
    };
    let no_ack: Ender = |rec, label, caller| {
        window_ready(rec, rec.reg, label).unwrap();
        on_timer(rec, rec.reg, &MoveTimer::HandOff(handed_off(rec, caller)));
    };
    let quit: Ender = |rec, _, _| moves::abort_all_moves(rec, rec.reg, "quit");
    let gone: Ender = |rec, label, _| {
        rec.windows.borrow_mut().remove(label);
        window_gone(rec, rec.reg, label);
    };
    let cases: [(&str, Ender, OpenResult); 4] = [
        (
            "no ready",
            no_ready,
            OpenResult::TimedOut {
                reason: reason::TIMEOUT.to_owned(),
            },
        ),
        (
            "no ack",
            no_ack,
            OpenResult::TimedOut {
                reason: reason::NO_ACK.to_owned(),
            },
        ),
        (
            "quit",
            quit,
            OpenResult::Aborted {
                reason: "quit".to_owned(),
            },
        ),
        (
            "gone",
            gone,
            OpenResult::Aborted {
                reason: reason::GONE.to_owned(),
            },
        ),
    ];
    for (name, end, want) in cases {
        let reg = WindowRegistry::new();
        let rec = Rec::new(&reg);
        showing(&rec, "sat-1", REPO, GROUP);
        rec.clear();
        let begun = begin(&rec, &reg, &ask("sat-1", REPO, GROUP)).unwrap();
        let label = begun.label.clone();
        end(&rec, &label, "sat-1");
        assert_eq!(finish(begun).await, want, "{name}");
        assert_eq!(
            slice(&reg, "sat-1").layout_ref.as_deref(),
            Some("acme:fg-morning"),
            "{name}"
        );
        assert!(reg.get_slice(MAIN_LABEL, &label).is_err(), "{name}");
        assert!(
            destroyed(&rec).iter().all(|(_, under_lock)| !under_lock),
            "{name}"
        );
        if name != "gone" {
            assert_eq!(destroyed(&rec), vec![(label, false)], "{name}");
        }
    }
}

#[tokio::test]
async fn a_window_that_fails_to_build_is_refused_and_its_entry_is_gone() {
    let reg = WindowRegistry::new();
    let mut rec = Rec::new(&reg);
    rec.fail_create = true;
    showing(&rec, "sat-1", REPO, GROUP);
    let out = begin(&rec, &reg, &ask("sat-1", REPO, GROUP)).unwrap_err();
    assert_eq!(
        out,
        OpenResult::Refused {
            key: Some(layout_key(REPO, GROUP)),
            reason: reason::WINDOW_FAILED.to_owned(),
            text: None
        }
    );
    assert_eq!(
        Locked::window_labels(&reg.locked()),
        vec![MAIN_LABEL.to_owned(), "sat-1".to_owned()]
    );
    assert!(MoveBook::find_key(Locked::book_ref(&reg.locked()), &layout_key(REPO, GROUP)).is_none());
    assert_eq!(
        slice(&reg, "sat-1").layout_ref.as_deref(),
        Some("acme:fg-morning")
    );
}

#[tokio::test]
async fn the_title_is_set_at_creation_and_the_pending_window_names_the_file() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    let begun = begin(&rec, &reg, &ask(MAIN_LABEL, REPO, GROUP)).unwrap();
    assert_eq!(
        rec.titles.borrow().clone(),
        vec![(begun.label.clone(), "Morning triage · acme".to_owned())]
    );
    let pending = slice(&reg, &begun.label);
    assert!(pending.pending);
    let incoming = pending.incoming.unwrap();
    assert_eq!(incoming.key, layout_key(REPO, GROUP));
    assert_eq!(incoming.name.as_deref(), Some("Morning triage"));
    let blank = OpenAsk {
        name: "  ",
        ..ask(MAIN_LABEL, REPO, GROUP)
    };
    assert_eq!(blank.title(), "Window");
}

#[tokio::test]
async fn one_call_runs_the_whole_open_through_to_opened() {
    let reg = WindowRegistry::new();
    let rec = Rec::new(&reg);
    showing(&rec, "sat-1", REPO, GROUP);
    let the_ask = ask("sat-1", REPO, GROUP);
    let open = open_with(
        &rec,
        &reg,
        &the_ask,
        read_ok(vec![tile("tab-1")]),
        |items: Vec<(ItemKey, BodyFacts)>| async move { ok(&items) },
    );
    let drive = async {
        while created(&rec).is_empty() {
            tokio::task::yield_now().await;
        }
        let label = created(&rec)[0].clone();
        window_ready(&rec, &reg, &label).unwrap();
        let id = handed_off(&rec, "sat-1");
        assert_eq!(
            hand_off_ack(&rec, &reg, "sat-1", &ack(&id, true, None)),
            AckOutcome::Committed
        );
        label
    };
    let (out, label) = tokio::join!(open, drive);
    assert_eq!(out, OpenResult::Opened(label));
}

#[test]
fn the_results_serialize_as_the_webview_reads_them() {
    let json = |r: OpenResult| serde_json::to_value(r).unwrap();
    assert_eq!(
        json(OpenResult::Opened("pane-1".into())),
        serde_json::json!({ "opened": "pane-1" })
    );
    assert_eq!(
        json(OpenResult::TimedOut {
            reason: "timeout".into()
        }),
        serde_json::json!({ "timedOut": { "reason": "timeout" } })
    );
    assert_eq!(
        json(OpenResult::Refused {
            key: None,
            reason: "dirty".into(),
            text: None
        }),
        serde_json::json!({ "refused": { "reason": "dirty" } })
    );
    assert_eq!(json(OpenResult::RepoNotAttached), serde_json::json!("repoNotAttached"));
    assert_eq!(json(OpenResult::NotFound), serde_json::json!("notFound"));
    assert_eq!(json(OpenResult::Frozen), serde_json::json!("frozen"));
    assert_eq!(json(OpenResult::FlagOff), serde_json::json!("flagOff"));
}

#[test]
fn the_tile_list_holds_every_cell_s_tiles_once() {
    let arrangement = serde_json::json!({
        "cells": [
            { "id": "a", "tiles": [{ "tileKey": "tab-1" }, { "tileKey": "doc:acme:docs/a.md" }] },
            { "id": "b", "tiles": [{ "tileKey": "tab-1" }, { "tileKey": "agent:acme:docs/ada" }] },
        ]
    });
    assert_eq!(
        arrangement_tiles(&arrangement),
        vec!["tab-1", "doc:acme:docs/a.md", "agent:acme:docs/ada"]
    );
    assert!(arrangement_tiles(&serde_json::json!({})).is_empty());
}
