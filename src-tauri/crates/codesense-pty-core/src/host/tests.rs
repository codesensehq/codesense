// SPDX-License-Identifier: MIT
//! The host over real PTYs: the layout follows each process exit and removal
//! through the wrapped sink, `open_tab` never leaves a phantom-live entry, and
//! closes free or background exactly as their mode says.
//! Unix only: uses the unix-only test fixtures (real PTYs through `sh`).
#![cfg(unix)]

use std::sync::Arc;
use std::time::Duration;

use super::*;
use crate::domain::TeardownReason;
use crate::fixtures::{fixture_runtime, registration, sh, spawn, RecordingSink};
use crate::layout::{EntryState, Tags};

const WAIT: Duration = Duration::from_secs(5);

fn host() -> (Arc<RecordingSink>, TerminalHost) {
    let sink = Arc::new(RecordingSink::default());
    let host = TerminalHost::new(
        ServerIdentity::ephemeral("test-host"),
        sink.clone(),
        fixture_runtime(),
    );
    host.attach_echo_emulator();
    host.layout_snapshot(&viewer(), &ClientBootId::new("boot"))
        .unwrap();
    (sink, host)
}

fn viewer() -> ViewerId {
    ViewerId::new("app")
}

fn sid(id: &str) -> PtySessionId {
    PtySessionId::new(id)
}

fn ws() -> WorkspaceKey {
    WorkspaceKey::new("ws")
}

fn request(session: &str) -> OpenTab {
    OpenTab {
        cwd: None,
        viewer: viewer(),
        workspace: ws(),
        session: sid(session),
        descriptor: Some(WorkspaceDescriptor {
            display_name: "ws".into(),
            kind: "cli".into(),
            ..WorkspaceDescriptor::default()
        }),
        name: None,
        role: None,
        tags: Tags::new(),
        placement: Placement::Tab,
        index: None,
        activate: true,
    }
}

/// Open `session` running `script`, spawned and registered inside `open_tab`.
fn open(host: &TerminalHost, session: &str, script: &str) -> Result<TabEntry, LayoutError> {
    host.open_tab(
        request(session),
        Box::new(|| spawn(&host.sessions, sh(script), registration(session))),
    )
}

fn state_of(host: &TerminalHost, session: &str) -> Option<EntryState> {
    host.layout_snapshot(&viewer(), &ClientBootId::new("boot"))
        .unwrap()
        .workspaces
        .values()
        .flat_map(|ws| ws.tabs.iter())
        .find(|t| t.session.as_str() == session)
        .map(|t| t.state.clone())
}

fn wait_for_state(host: &TerminalHost, session: &str, done: impl Fn(&EntryState) -> bool) {
    let deadline = std::time::Instant::now() + WAIT;
    while !state_of(host, session).as_ref().is_some_and(&done) {
        assert!(
            std::time::Instant::now() < deadline,
            "timed out; {session} is {:?}",
            state_of(host, session)
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn layout_changes(sink: &RecordingSink) -> Vec<(u64, Option<WorkspaceLayoutView>)> {
    sink.snapshot()
        .into_iter()
        .filter_map(|e| match e {
            TerminalDomainEvent::LayoutChanged { rev, layout, .. } => Some((
                rev,
                layout.map(|l| WorkspaceLayoutView {
                    states: l.tabs.into_iter().map(|t| t.state).collect(),
                }),
            )),
            _ => None,
        })
        .collect()
}

#[derive(Debug, PartialEq)]
struct WorkspaceLayoutView {
    states: Vec<EntryState>,
}

#[test]
fn an_exit_turns_the_entry_exited_with_its_real_status_and_close_frees_it() {
    let (sink, host) = host();
    let entry = open(&host, "exit-3", "printf 'last-words'; exit 3").unwrap();
    assert_eq!(
        entry.name,
        crate::memorable_name::memorable_name_from_str("exit-3"),
    );

    wait_for_state(&host, "exit-3", EntryState::is_exited);
    assert_eq!(
        state_of(&host, "exit-3"),
        Some(EntryState::Exited {
            exit_code: Some(3),
            signal: None
        })
    );
    // Announced through the host's own sink, after the entry was placed live.
    let changes = layout_changes(&sink);
    assert!(changes.windows(2).all(|w| w[0].0 < w[1].0), "{changes:?}");
    assert!(changes.iter().any(|(_, layout)| layout
        .as_ref()
        .is_some_and(|l| l.states.iter().any(EntryState::is_exited))));
    // The exited entry keeps its scrollback readable.
    let text = TerminalDomain::read_terminal_text(
        &host,
        &sid("exit-3"),
        u32::MAX,
        crate::emulator::TextMode::Normal,
    )
    .unwrap()
    .text;
    assert!(text.contains("last-words"), "text was {text:?}");

    assert_eq!(
        host.close_tab(&viewer(), &sid("exit-3"), CloseMode::KeepIfBusy),
        Ok(CloseOutcome::Removed)
    );
    assert_eq!(state_of(&host, "exit-3"), None);
    assert!(
        !host.sessions.has_session("exit-3"),
        "closing an exited entry frees its ring"
    );
}

#[test]
fn a_process_that_dies_during_open_is_never_phantom_live() {
    let (sink, host) = host();
    // The child exits and its exit is delivered before the entry is placed.
    let entry = host
        .open_tab(
            request("instant"),
            Box::new(|| {
                spawn(&host.sessions, sh("exit 9"), registration("instant"))?;
                sink.wait_for(WAIT, |events| {
                    events.iter().find(|e| {
                        matches!(e, TerminalDomainEvent::Exit { session, .. } if session.as_str() == "instant")
                    }).map(|_| ())
                });
                Ok(())
            }),
        )
        .unwrap();
    assert_eq!(
        entry.state,
        EntryState::Exited {
            exit_code: Some(9),
            signal: None
        }
    );

    // A session that leaves the registry during the open is never placed.
    let gone = host.open_tab(
        request("reaped"),
        Box::new(|| {
            spawn(&host.sessions, sh("exit 0"), registration("reaped"))?;
            host.sessions.kill("reaped");
            Ok(())
        }),
    );
    assert_eq!(gone, Err(LayoutError::SessionGone(sid("reaped"))));
    assert_eq!(state_of(&host, "reaped"), None);
}

#[test]
fn a_failed_spawn_leaves_nothing_and_frees_the_session_id() {
    let (_sink, host) = host();
    let failed = host.open_tab(request("s"), Box::new(|| Err("no shell".to_string())));
    assert_eq!(failed, Err(LayoutError::Spawn("no shell".to_string())));
    assert_eq!(state_of(&host, "s"), None);
    open(&host, "s", "sleep 30; true").expect("the id is free again");
    host.close_workspace(&ws()).unwrap();
}

#[test]
fn close_keeps_a_busy_process_in_the_background_and_kills_an_idle_one() {
    let (_sink, host) = host();
    open(&host, "busy", "sleep 30; true").unwrap();
    open(&host, "idle", "read line").unwrap();
    // Let the shells fork their foreground child (or settle in `read`).
    let deadline = std::time::Instant::now() + WAIT;
    while host.sessions.is_idle("busy").unwrap() {
        assert!(std::time::Instant::now() < deadline, "sleep never started");
        std::thread::sleep(Duration::from_millis(10));
    }

    assert_eq!(
        host.close_tab(&viewer(), &sid("busy"), CloseMode::KeepIfBusy),
        Ok(CloseOutcome::Backgrounded)
    );
    let snap = host
        .layout_snapshot(&viewer(), &ClientBootId::new("boot"))
        .unwrap();
    let placements: Vec<(&str, Placement)> = snap.workspaces[&ws()]
        .tabs
        .iter()
        .map(|t| (t.session.as_str(), t.placement))
        .collect();
    assert_eq!(
        placements,
        vec![("busy", Placement::Background), ("idle", Placement::Tab)]
    );
    assert!(
        host.sessions.has_session("busy"),
        "the process kept running"
    );

    assert_eq!(
        host.close_tab(&viewer(), &sid("idle"), CloseMode::KeepIfBusy),
        Ok(CloseOutcome::Killed)
    );
    assert!(!host.sessions.has_session("idle"));
    assert_eq!(
        host.close_tab(&viewer(), &sid("busy"), CloseMode::Kill),
        Ok(CloseOutcome::Killed)
    );
    assert!(!host.sessions.has_session("busy"));
    assert_eq!(state_of(&host, "busy"), None);
}

#[test]
fn a_session_killed_outside_the_layout_leaves_it() {
    let (sink, host) = host();
    open(&host, "a", "sleep 30; true").unwrap();
    host.sessions.kill("a");
    assert_eq!(state_of(&host, "a"), None);
    assert!(sink.snapshot().iter().any(|e| matches!(
        e,
        TerminalDomainEvent::SessionRemoved { session, reason: TeardownReason::Kill }
            if session.as_str() == "a"
    )));
    assert_eq!(layout_changes(&sink).last(), Some(&(2, None)));
}

#[test]
fn closing_a_workspace_kills_every_session() {
    let (_sink, host) = host();
    open(&host, "a", "sleep 30; true").unwrap();
    open(&host, "b", "sleep 30; true").unwrap();
    host.close_workspace(&ws()).unwrap();
    assert!(!host.sessions.has_session("a") && !host.sessions.has_session("b"));
    assert!(host
        .layout_snapshot(&viewer(), &ClientBootId::new("boot"))
        .unwrap()
        .workspaces
        .is_empty());
}

/// Writes `chunk` to `session`'s `cat` and waits for its echo in the emulator.
fn chunk(host: &TerminalHost, session: &PtySessionId, chunk: &str) {
    host.write(
        session,
        format!("{chunk}\n").as_bytes(),
        crate::domain::InputOrigin::Person,
    )
    .unwrap();
    let deadline = std::time::Instant::now() + WAIT;
    while !host
        .read_terminal_text(session, u32::MAX, crate::emulator::TextMode::Normal)
        .unwrap()
        .text
        .contains(chunk)
    {
        assert!(
            std::time::Instant::now() < deadline,
            "{chunk} never arrived"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn a_viewer_attaching_after_another_detached_its_view_sees_every_chunk() {
    let (_sink, host) = host();
    open(&host, "cat", "cat").unwrap();
    let session = sid("cat");
    chunk(&host, &session, "one");

    host.detach_view(&viewer(), &session).unwrap();
    for c in ["two", "three", "four"] {
        chunk(&host, &session, c);
    }

    let b = ViewerId::new("other");
    host.layout_snapshot(&b, &ClientBootId::new("boot-b"))
        .unwrap();
    let replay = host
        .subscribe(&session, &ViewportId::new("vp-b"))
        .unwrap()
        .snapshot
        .vt;
    let at = |c: &str| {
        replay
            .find(c)
            .unwrap_or_else(|| panic!("{c} missing: {replay:?}"))
    };
    assert!(at("one") < at("two") && at("two") < at("three") && at("three") < at("four"));
    assert_eq!(state_of(&host, "cat"), Some(EntryState::Live));
}

#[test]
fn the_session_operations_work_through_the_domain_contract() {
    let (_sink, host) = host();
    open(&host, "cat", "cat").unwrap();
    let domain: &dyn TerminalDomain = &host;
    let session = sid("cat");
    domain
        .write(&session, b"ping\n", InputOrigin::Person)
        .unwrap();
    let deadline = std::time::Instant::now() + WAIT;
    let mut seen = String::new();
    while !seen.contains("ping") {
        assert!(std::time::Instant::now() < deadline, "no echo: {seen:?}");
        seen = domain
            .read_terminal_text(&session, u32::MAX, crate::emulator::TextMode::Normal)
            .unwrap()
            .text;
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(domain
        .subscribe(&session, &ViewportId::new("vp"))
        .unwrap()
        .snapshot
        .vt
        .contains("ping"));
    let text = domain
        .read_terminal_text(&session, 5, crate::emulator::TextMode::Normal)
        .unwrap();
    assert!(text.text.contains("ping"), "{text:?}");
    #[cfg(not(feature = "e2e-dump"))]
    assert_eq!(
        domain.debug_dump(&session).unwrap_err().0,
        crate::domain::DEBUG_DUMP_UNSUPPORTED
    );
    domain.resize(&viewer(), &session, 120, 40).unwrap();
    // The line reaches the process (the confirm verdict is the protocol's own,
    // tested with the runtime).
    domain
        .submit_line(&session, "pong", 5, 5, 200, 0, InputOrigin::Person)
        .unwrap();
    let deadline = std::time::Instant::now() + WAIT;
    let mut echoed = String::new();
    while !echoed.contains("pong") {
        assert!(std::time::Instant::now() < deadline, "no echo: {echoed:?}");
        echoed = domain
            .read_terminal_text(&session, u32::MAX, crate::emulator::TextMode::Normal)
            .unwrap()
            .text;
        std::thread::sleep(Duration::from_millis(5));
    }
    domain.kill(&session).unwrap();
    assert_eq!(state_of(&host, "cat"), None);
}

#[test]
fn a_relaunch_frees_the_exited_sessions_it_prunes() {
    let (sink, host) = host();
    open(&host, "live", "sleep 30; true").unwrap();
    open(&host, "dead", "exit 4").unwrap();
    wait_for_state(&host, "dead", EntryState::is_exited);
    let rev_before = host
        .layout_snapshot(&viewer(), &ClientBootId::new("boot"))
        .unwrap()
        .rev;

    let relaunched = host
        .layout_snapshot(&viewer(), &ClientBootId::new("boot-2"))
        .unwrap();
    assert_eq!(relaunched.rev, rev_before + 1);
    assert_eq!(state_of(&host, "dead"), None);
    assert!(
        !host.sessions.has_session("dead"),
        "its scrollback is freed"
    );
    assert_eq!(
        layout_changes(&sink).last().map(|c| c.0),
        Some(rev_before + 1)
    );
    assert!(host.sessions.has_session("live"));
    host.close_workspace(&ws()).unwrap();
}

#[test]
fn a_spawn_that_registers_another_session_is_never_placed() {
    let (_sink, host) = host();
    let wrong = host.open_tab(
        request("asked-for"),
        Box::new(|| spawn(&host.sessions, sh("sleep 30; true"), registration("other"))),
    );
    assert_eq!(wrong, Err(LayoutError::SessionGone(sid("asked-for"))));
    assert_eq!(state_of(&host, "asked-for"), None);
    host.sessions.kill("other");
    assert!(
        host.reserve_tab(&request("asked-for")).is_ok(),
        "the id is free again"
    );
}

/// A spawn that panics leaves no reservation behind.
#[test]
fn a_panicking_spawn_frees_the_session_id() {
    let (_sink, host) = host();
    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        host.open_tab(request("boom"), Box::new(|| panic!("spawn blew up")))
    }));
    assert!(panicked.is_err());
    assert!(
        host.reserve_tab(&request("boom")).is_ok(),
        "the id is free again"
    );
}

#[test]
fn opening_an_id_already_in_the_registry_is_refused() {
    let (_sink, host) = host();
    spawn(&host.sessions, sh("sleep 30; true"), registration("taken")).unwrap();
    let spawned = std::cell::Cell::new(false);
    let refused = host.open_tab(
        request("taken"),
        Box::new(|| {
            spawned.set(true);
            Ok(())
        }),
    );
    assert_eq!(refused, Err(LayoutError::AlreadyPlaced(sid("taken"))));
    assert!(!spawned.get(), "no spawn displaces the running session");
    assert!(host.sessions.has_session("taken"));
    host.sessions.kill("taken");
}

#[test]
fn the_dead_session_cap_never_evicts_an_exited_entry() {
    let (_sink, host) = host();
    let ids: Vec<String> = (0..10).map(|i| format!("gone-{i}")).collect();
    for id in &ids {
        open(&host, id, "exit 0").unwrap();
        wait_for_state(&host, id, EntryState::is_exited);
    }
    // One more spawn runs the cap pass over ten unviewed dead sessions.
    open(&host, "trigger", "sleep 30; true").unwrap();
    for id in &ids {
        assert!(host.sessions.has_session(id), "{id} kept its scrollback");
        assert!(state_of(&host, id).is_some_and(|s| s.is_exited()));
    }
    host.close_workspace(&ws()).unwrap();
}

/// A respawn whose spawn panics is abandoned, not left half-done: the tab is
/// not "already restarting" forever, and the next Restart runs.
#[test]
fn a_panicking_respawn_spawn_releases_the_hold() {
    let (_sink, host) = host();
    open(&host, "rp", "printf 'HISTORY\\n'; exit 3").unwrap();
    wait_for_state(&host, "rp", EntryState::is_exited);

    let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        host.respawn_tab(&sid("rp"), Box::new(|| panic!("spawn blew up")))
    }));
    assert!(panicked.is_err());
    assert!(state_of(&host, "rp").is_some_and(|s| s.is_exited()));

    let entry = host
        .respawn_tab(
            &sid("rp"),
            Box::new(|| spawn(&host.sessions, sh("sleep 60"), registration("rp"))),
        )
        .expect("the next restart is not refused as already in progress");
    assert_eq!(entry.state, EntryState::Live);
    let _ = host.kill(&sid("rp"));
}

/// An exited entry whose id still runs a process, as the host would see a
/// process that outlived its terminal: the layout heard its end-of-stream
/// exit (no status), the process lives on. `silent` also ends its output.
fn outlived(host: &TerminalHost, session: &str, silent: bool) {
    open(host, session, "sleep 60").unwrap();
    if silent {
        let sessions = host.sessions.sessions.lock().unwrap();
        sessions.get(session).unwrap().runtime.end_output();
    }
    host.apply(host.layout.on_exit(&sid(session), None));
    assert!(state_of(host, session).is_some_and(|s| s.is_exited()));
}

/// A process that closed its terminal but kept running shows nothing and takes
/// no input: Restart reaps it and starts a new one — it is never revived as the
/// tab's live process (only a respawn's own process is).
#[test]
fn a_process_that_outlived_its_terminal_is_replaced_not_revived() {
    let (_sink, host) = host();
    outlived(&host, "orphan", true);

    let mut spawned = false;
    host.respawn_tab(
        &sid("orphan"),
        Box::new(|| {
            spawned = true;
            spawn(&host.sessions, sh("sleep 60"), registration("orphan"))
        }),
    )
    .unwrap();
    // (Its entry's state is not asserted: this stand-in's reader still runs, so
    // the reap's kill reports one more exit under the id — a real silent
    // process reported its end-of-stream exit long before.)
    assert!(
        spawned,
        "a new process was started, the silent one not revived"
    );
    assert!(
        !host.output_ended(&sid("orphan")),
        "the new process, talking"
    );
    let _ = host.kill(&sid("orphan"));
}

/// A process still talking under an exited entry that no respawn started is
/// not adopted as the tab's new life: the restart is refused as still running,
/// and the next one is not held up.
#[test]
fn only_a_respawns_own_process_is_revived() {
    let (_sink, host) = host();
    outlived(&host, "stray", false);

    let refused = host.respawn_tab(&sid("stray"), Box::new(|| panic!("never spawns")));
    assert_eq!(refused, Err(LayoutError::Running(sid("stray"))));
    assert!(state_of(&host, "stray").is_some_and(|s| s.is_exited()));
    let again = host.respawn_tab(&sid("stray"), Box::new(|| panic!("never spawns")));
    assert_eq!(
        again,
        Err(LayoutError::Running(sid("stray"))),
        "no hold left behind"
    );
    let _ = host.kill(&sid("stray"));
}

#[test]
fn conflicting_cwd_is_refused_before_spawn_including_pending_reservations() {
    let (_, host) = host();
    let mut first = request("cwd-first");
    first.descriptor.as_mut().unwrap().worktree_path = Some("/one".into());
    host.reserve_tab(&first).unwrap();
    let mut second = request("cwd-second");
    second.descriptor.as_mut().unwrap().worktree_path = Some("/two".into());
    let result = host.open_tab(second.clone(), Box::new(|| panic!("must not spawn")));
    assert!(matches!(result, Err(LayoutError::CwdConflict(_))));
    host.finish_tab(first, Err("cancelled".into())).unwrap_err();
    host.reserve_tab(&second).unwrap();
}

#[test]
fn existing_tabs_keep_their_host_directory() {
    let (_, host) = host();
    let mut first = request("cwd-live");
    first.descriptor.as_mut().unwrap().worktree_path = Some("/one".into());
    host.open_tab(
        first,
        Box::new(|| spawn(&host.sessions, sh("sleep 30"), registration("cwd-live"))),
    )
    .unwrap();
    let mut second = request("cwd-other");
    second.descriptor.as_mut().unwrap().worktree_path = Some("/two".into());
    assert!(matches!(
        host.open_tab(second, Box::new(|| panic!("must not spawn"))),
        Err(LayoutError::CwdConflict(_))
    ));
    host.kill(&sid("cwd-live")).unwrap();
}

#[test]
fn a_tab_with_its_own_folder_opens_beside_the_workspace_folder_tabs() {
    let (_, host) = host();
    let (base, seat) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (base_dir, seat_dir) = (base.path().to_str().unwrap(), seat.path().to_str().unwrap());
    let in_base = |session: &str| {
        let mut open = request(session);
        open.descriptor.as_mut().unwrap().worktree_path = Some(base.path().to_path_buf());
        open
    };
    let live = |open: OpenTab| {
        let session = open.session.as_str().to_string();
        host.open_tab(
            open,
            Box::new(|| spawn(&host.sessions, sh("sleep 30"), registration(&session))),
        )
    };
    // The lead runs in the workspace's folder; a seat opens beside it in its own folder.
    live(in_base("lead")).unwrap();
    live(OpenTab {
        cwd: Some(seat.path().to_path_buf()),
        ..in_base("seat")
    })
    .unwrap();
    // A later shared tab still opens: the workspace kept its folder.
    live(in_base("shared")).unwrap();
    let layout = host
        .layout_snapshot(&viewer(), &ClientBootId::new("boot"))
        .unwrap()
        .workspaces
        .remove(&ws())
        .unwrap();
    assert_eq!(
        layout.descriptor.worktree_path.as_deref(),
        Some(base.path())
    );
    assert_eq!(
        layout
            .tab_dirs
            .keys()
            .map(|s| s.as_str())
            .collect::<Vec<_>>(),
        ["seat"]
    );
    assert_eq!(layout.tab_dir(&sid("seat")), Some(seat.path()));
    // Each tab counts where it runs.
    let sessions = |dir: &str| {
        let mut found: Vec<String> = host
            .worktree_usage(dir)
            .unwrap()
            .entries
            .into_iter()
            .map(|(_, tab)| tab.session.as_str().to_string())
            .collect();
        found.sort();
        found
    };
    assert_eq!(sessions(seat_dir), ["seat"]);
    assert_eq!(sessions(base_dir), ["lead", "shared"]);
    // A tab whose own folder is pending is counted there before it is placed.
    let mut pending = in_base("pending");
    pending.cwd = Some(seat.path().to_path_buf());
    host.reserve_tab(&pending).unwrap();
    assert_eq!(
        host.worktree_usage(seat_dir).unwrap().opening,
        vec![sid("pending")]
    );
    assert!(host.worktree_usage(base_dir).unwrap().opening.is_empty());
    host.finish_tab(pending, Err("cancelled".into()))
        .unwrap_err();
    for session in ["lead", "seat", "shared"] {
        host.kill(&sid(session)).unwrap();
    }
}

#[test]
fn cleanup_counts_cold_and_warm_sessions_until_finish_tab() {
    for warm in [false, true] {
        let (_sink, host) = host();
        let source = tempfile::tempdir().unwrap();
        let cwd = source.path().to_str().unwrap();
        let mut open = request("opening");
        open.descriptor.as_mut().unwrap().worktree_path = Some(source.path().to_path_buf());
        host.reserve_tab(&open).unwrap();
        if warm {
            let mut member = registration("pool");
            member.is_pool_member = true;
            spawn(&host.sessions, sh("cat"), member).unwrap();
            let removing = crate::remote_workspace::removal::begin_removal(cwd).unwrap();
            let refused = host.handoff_warm_member(
                &sid("pool"),
                &sid("opening"),
                cwd,
                80,
                24,
                SessionMeta::default(),
            );
            assert!(refused.unwrap_err().to_string().contains("removing"));
            assert!(host.sessions.has_session("pool"));
            drop(removing);
            host.handoff_warm_member(
                &sid("pool"),
                &sid("opening"),
                cwd,
                80,
                24,
                SessionMeta::default(),
            )
            .unwrap();
        } else {
            let admission = crate::remote_workspace::removal::admit_spawn(cwd).unwrap();
            spawn(&host.sessions, sh("cat"), registration("opening")).unwrap();
            drop(admission);
        }
        // Spawn/Handoff returned and released admission, but FinishTab has not run.
        assert!(host.tab_entries().unwrap().is_empty());
        let removing = crate::remote_workspace::removal::begin_removal(cwd).unwrap();
        assert_eq!(
            host.worktree_usage(cwd).unwrap().opening,
            vec![sid("opening")]
        );
        drop(removing);
        host.finish_tab(open, Ok(())).unwrap();
        assert_eq!(
            host.worktree_usage(cwd).unwrap().entries[0].1.session,
            sid("opening")
        );
        host.kill(&sid("opening")).unwrap();
    }
}

/// How `asking` puts its session's CLI on a permission ask.
#[derive(Clone, Copy, Debug)]
enum Ask {
    /// A permission prompt that names no tool.
    NoPayload,
    /// A tool's permission prompt.
    Tool,
    /// An AskUserQuestion wait.
    Question,
}

/// Open `session` over `cat` as its Claude, waiting on `ask`.
fn asking(host: &TerminalHost, session: &str, ask: Ask) {
    use crate::activity::{Event, Report, Scope, State};
    use crate::agent_cli::AgentCli;
    let owner = host.activity().clone();
    let writer = owner
        .prepare_native(session, AgentCli::Claude, "unused")
        .unwrap();
    open(host, session, "cat").unwrap();
    // Opening commits the prepared invocation to `cat`, so `cat` reports.
    let cat = host
        .session_facts()
        .into_iter()
        .find(|facts| facts.session.as_str() == session)
        .and_then(|facts| facts.pid)
        .unwrap();
    let report = |n: u32, event, tool: Option<&str>, reason: Option<&str>| {
        owner
            .report_for_test(
                &writer,
                cat,
                Report {
                    provider: AgentCli::Claude,
                    event,
                    scope: Scope::Main,
                    report_id: format!("r{n}"),
                    provider_session: Some("provider".into()),
                    turn: None,
                    tool: tool.map(str::to_string),
                    tool_name: tool.map(|_| "Bash".to_string()),
                    reason: reason.map(str::to_string),
                    agent: None,
                    subagents: None,
                },
            )
            .unwrap()
    };
    report(0, Event::Started, None, None);
    let waiting = match ask {
        Ask::NoPayload => report(1, Event::Waiting, None, None),
        Ask::Tool => {
            report(1, Event::ToolStarted, Some("asked"), None);
            report(2, Event::Waiting, Some("asked"), None)
        }
        Ask::Question => report(1, Event::Waiting, None, Some("question")),
    };
    assert_eq!(waiting.state, State::NeedsPermission, "{ask:?}");
}

/// The text `session`'s terminal shows once `marker` reached it.
fn shown_after(host: &TerminalHost, session: &str, marker: &str) -> String {
    let deadline = std::time::Instant::now() + WAIT;
    loop {
        let text = host
            .read_terminal_text(&sid(session), u32::MAX, crate::emulator::TextMode::Normal)
            .unwrap()
            .text;
        if text.contains(marker) {
            return text;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "no {marker:?}: {text:?}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn an_agents_input_is_refused_while_its_session_asks() {
    use crate::domain::{is_ask_open, InputOrigin};
    for ask in [Ask::NoPayload, Ask::Tool, Ask::Question] {
        let (_sink, host) = host();
        asking(&host, "asker", ask);
        let session = sid("asker");
        let domain: &dyn TerminalDomain = &host;
        let refused: [(&str, Result<(), PortUnavailable>); 5] = [
            ("digit", domain.write(&session, b"7", InputOrigin::Agent)),
            (
                "type",
                domain.write(&session, b"typed-agent", InputOrigin::Agent),
            ),
            (
                "paste",
                domain.write(
                    &session,
                    b"\x1b[200~pasted-agent\x1b[201~",
                    InputOrigin::Agent,
                ),
            ),
            ("enter", domain.write(&session, b"\r", InputOrigin::Agent)),
            (
                "submit",
                domain
                    .submit_line(
                        &session,
                        "submitted-agent",
                        5,
                        5,
                        200,
                        1,
                        InputOrigin::Agent,
                    )
                    .map(|_| ()),
            ),
        ];
        for (kind, result) in refused {
            assert!(
                result.as_ref().is_err_and(|error| is_ask_open(&error.0)),
                "{ask:?} {kind}: {result:?}"
            );
        }
        assert!(domain
            .submit_shell_line(&session, "shell-agent", 5, 200, InputOrigin::Agent)
            .is_err_and(|error| is_ask_open(&error.0)));
        // Escape denies and passes; the person's typing always goes through.
        domain.write(&session, b"\x1b", InputOrigin::Agent).unwrap();
        domain
            .write(&session, b"person\n", InputOrigin::Person)
            .unwrap();
        let shown = shown_after(&host, "asker", "person");
        for marker in ["7", "agent"] {
            assert!(!shown.contains(marker), "{ask:?} wrote {marker}: {shown:?}");
        }
        // Ctrl-C interrupts and passes (it ends `cat`).
        domain.write(&session, b"\x03", InputOrigin::Agent).unwrap();
        domain.kill(&session).unwrap();
    }
}

#[test]
fn a_person_and_an_admitted_answer_are_written_while_asking_and_anyone_without_an_ask() {
    use crate::domain::InputOrigin;
    let (_sink, host) = host();
    asking(&host, "asker", Ask::Tool);
    let domain: &dyn TerminalDomain = &host;
    let session = sid("asker");
    domain
        .submit_line(&session, "composer-line", 5, 5, 200, 0, InputOrigin::Person)
        .unwrap();
    domain
        .write(&session, b"answer\n", InputOrigin::PermissionAnswer)
        .unwrap();
    let shown = shown_after(&host, "asker", "answer");
    assert!(shown.contains("composer-line"), "{shown:?}");
    domain.kill(&session).unwrap();

    open(&host, "free", "cat").unwrap();
    let free = sid("free");
    domain
        .write(&free, b"agent-free\n", InputOrigin::Agent)
        .unwrap();
    shown_after(&host, "free", "agent-free");
    domain.kill(&free).unwrap();
}
