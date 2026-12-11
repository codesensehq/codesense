// SPDX-License-Identifier: MIT
//! A streaming scan: partial trees that show the shape first and read
//! nothing, and a stop that keeps what the scan has as its final tree.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::{Duration, Instant};

use super::super::super::partial::{Sink, MAX_PARTIAL_INTERVAL_MS, PARTIAL_INTERVAL_MS};
use super::super::super::{DocRef, ScanProgress};
use super::*;

/// A streaming scan of `content` through the command's path, with a partial
/// due at every `every`th tick.
fn stream_scan(
    cache: Option<&SharedScanParseCache>,
    content: &Path,
    every: usize,
) -> (
    Result<DerivedPipelineTree, String>,
    Vec<DerivedPipelineTree>,
) {
    let sent = Sent::default();
    seams::take_counts();
    seams::set_partial_every(Some(every));
    let result = scan_and_heal_index(
        None,
        cache,
        content,
        "",
        "",
        "",
        &default_summary_headings(),
        &MetadataValidityConfig::default(),
        ScanBudget::for_command(Some(sink_into(&sent)), Instant::now()),
    );
    seams::set_partial_every(None);
    (result, parsed(&sent))
}

/// The partials in `sent`, parsed.
fn parsed(sent: &Sent) -> Vec<DerivedPipelineTree> {
    sent.take()
        .iter()
        .map(|json| serde_json::from_str(json).unwrap())
        .collect()
}

/// The rows a tree shows for files: its docs, stories and main docs, and
/// how many of them are pending.
fn rows(tree: &DerivedPipelineTree) -> (usize, usize) {
    let mut rows = 0;
    let mut pending = 0;
    for node in nodes(tree) {
        rows += node.docs.len() + node.stories.len() + node.main_doc.iter().count();
        pending += node.docs.iter().filter(|doc| doc.pending).count();
        pending += node.main_doc.iter().filter(|main| main.pending).count();
    }
    (rows, pending)
}

fn progress(tree: &DerivedPipelineTree) -> ScanProgress {
    tree.progress
        .expect("a streaming scan's tree says how far it got")
}

#[test]
fn the_first_partial_lists_shape_with_zero_reads() {
    let m = mixed();
    let (result, sent) = stream_scan(None, &m.own, 1);
    result.unwrap();
    // The walk's partials come before any read: every file is pending.
    let walked: Vec<&DerivedPipelineTree> = sent
        .iter()
        .filter(|partial| progress(partial).dirs_pending > 0)
        .collect();
    let last = walked.last().expect("a partial while the walk ran");
    let shown = progress(last);
    assert_eq!(rows(last), (shown.files_seen, shown.files_pending));
    assert_eq!(shown.files_seen, shown.files_pending, "nothing read yet");
    assert!(nodes(last).iter().all(|node| node.stories.is_empty()));
    let unlisted = nodes(last).iter().filter(|node| node.pending).count();
    assert_eq!(unlisted, shown.dirs_pending);
    assert!(nodes(last)
        .iter()
        .filter(|node| node.pending)
        .all(|node| node.docs.is_empty() && node.sub_epics.is_empty()));
}

#[test]
fn partials_cost_no_io() {
    let m = mixed();
    let plain = scan_full(
        None,
        Some(&fresh_cache()),
        &m.own,
        "",
        &default_summary_headings(),
    );
    let plain_counts = seams::take_counts().unwrap();
    let (streamed, sent) = stream_scan(Some(&fresh_cache()), &m.own, 1);
    assert_eq!(seams::take_counts().unwrap(), plain_counts);
    assert_eq!(json(&streamed.unwrap()), json(&plain.unwrap()));

    assert!(sent.len() > 2, "{} partials", sent.len());
    let shown: Vec<ScanProgress> = sent.iter().map(progress).collect();
    assert!(shown.iter().all(|progress| !progress.stopped));
    assert!(shown
        .windows(2)
        .all(|pair| pair[0].files_seen <= pair[1].files_seen));
    // Once every dir is listed, `resolve` only ever reads.
    let resolving: Vec<&ScanProgress> = shown.iter().filter(|p| p.dirs_pending == 0).collect();
    assert!(resolving
        .windows(2)
        .all(|pair| pair[0].files_pending >= pair[1].files_pending));
}

#[test]
fn a_mid_dir_tick_is_consistent() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    for n in 0..500 {
        write(
            &root.join(format!("big/story-{n}.md")),
            &format!("{STORY}---\n# {n}\n"),
        );
    }
    // Ticks: the root unlisted, its one entry, the root listed, then one per
    // entry of `big`. The 4th, inside `big`, is the first due.
    let (result, sent) = stream_scan(None, root, 4);
    result.unwrap();
    let walked: Vec<&DerivedPipelineTree> = sent
        .iter()
        .filter(|partial| progress(partial).dirs_pending > 0)
        .collect();
    let [inside] = &walked[..] else {
        panic!("one partial while `big` lists, not {}", walked.len());
    };
    let [big] = &inside.sub_epics[..] else {
        panic!("`big` is shown");
    };
    assert!(
        big.pending && big.docs.is_empty(),
        "none of its children yet"
    );
    assert_eq!(progress(inside).files_seen, 0);
}

#[test]
fn a_dead_sink_stops_partials_not_the_scan() {
    let m = mixed();
    let plain = scan_full(None, None, &m.own, "", &default_summary_headings()).unwrap();
    let sends = Rc::new(Cell::new(0));
    let counted = Rc::clone(&sends);
    let sink: Sink = Box::new(move |_| {
        counted.set(counted.get() + 1);
        if counted.get() == 2 {
            return Err("the receiver is gone".into());
        }
        Ok(())
    });
    seams::set_partial_every(Some(1));
    let result = scan_and_heal_index(
        None,
        None,
        &m.own,
        "",
        "",
        "",
        &default_summary_headings(),
        &MetadataValidityConfig::default(),
        ScanBudget::for_command(Some(sink), Instant::now()),
    );
    seams::set_partial_every(None);
    assert_eq!(sends.get(), 2, "no send after the failed one");
    assert_eq!(json(&result.unwrap()), json(&plain));
}

#[test]
fn partials_share_one_channel() {
    use std::str::FromStr;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use tauri::ipc::{InvokeResponseBody, JavaScriptChannelId};

    // What reached the webview: the channel's callback, the message index,
    // the partial and whether the scan had returned its final tree.
    type Seen = Arc<Mutex<Vec<(u32, usize, String, bool)>>>;
    let seen = Seen::default();
    let into = Arc::clone(&seen);
    let returned = Arc::new(AtomicBool::new(false));
    let after = Arc::clone(&returned);
    let app = tauri::test::mock_builder()
        .channel_interceptor(move |_, callback, index, body| {
            let InvokeResponseBody::Json(json) = body else {
                panic!("a partial is JSON");
            };
            let late = after.load(Ordering::SeqCst);
            into.lock()
                .unwrap()
                .push((callback.0, index, json.clone(), late));
            true
        })
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
        .build()
        .unwrap();
    let webview = Clone::clone(AsRef::<tauri::Webview<_>>::as_ref(&window));
    let channel = JavaScriptChannelId::from_str("__CHANNEL__:7")
        .unwrap()
        .channel_on::<_, InvokeResponseBody>(webview);

    // The channel's sink, with a flag its drop sets: once the scan has
    // dropped it, nothing can reach the channel after the final tree.
    struct Dropped(Rc<Cell<bool>>);
    impl Drop for Dropped {
        fn drop(&mut self) {
            self.0.set(true);
        }
    }
    let dropped = Rc::new(Cell::new(false));
    let guard = Dropped(Rc::clone(&dropped));
    let mut send = super::super::super::channel_sink(channel);
    let sink: Sink = Box::new(move |json| {
        let _ = &guard;
        send(json)
    });

    let m = mixed();
    seams::set_partial_every(Some(1));
    let result = scan_and_heal_index(
        None,
        None,
        &m.own,
        "",
        "",
        "",
        &default_summary_headings(),
        &MetadataValidityConfig::default(),
        ScanBudget::for_command(Some(sink), Instant::now()),
    );
    seams::set_partial_every(None);
    returned.store(true, Ordering::SeqCst);
    assert!(dropped.get(), "the scan drops the channel when it returns");
    let tree = result.unwrap();

    // The final tree is the command's answer, never a partial.
    assert!(tree.progress.is_none(), "a complete tree");
    let seen = seen.lock().unwrap();
    assert!(seen.len() >= 2, "{} partials", seen.len());
    for (at, (callback, index, json, late)) in seen.iter().enumerate() {
        assert_eq!(*callback, 7, "every partial on the one channel");
        assert_eq!(*index, at, "indexes rise from 0 on one channel");
        assert!(!late, "nothing is sent after the final tree");
        let partial: DerivedPipelineTree = serde_json::from_str(json).unwrap();
        assert!(!progress(&partial).stopped);
    }
}

/// A team's content with no parent: a README and 12 docs at the root, and
/// 3 notes in `sub`. 16 files to read.
fn small() -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write(&root.join("README.md"), "# Root\n\n## Purpose\n\nSmall.\n");
    for n in 0..12 {
        write(
            &root.join(format!("doc-{n:02}.md")),
            &format!("# Doc {n}\n"),
        );
    }
    for n in 0..3 {
        write(
            &root.join(format!("sub/note-{n}.md")),
            &format!("# Note {n}\n"),
        );
    }
    tmp
}

const SMALL_FILES: usize = 16;

#[test]
fn a_stream_stop_in_walk_is_final_kept_and_unpruned() {
    let tmp = small();
    let cache = fresh_cache();
    scan(None, &cache, tmp.path());
    assert_eq!(cached_files(&cache), SMALL_FILES);

    seams::set_list_budget(Some(1));
    let (result, _) = stream_scan(Some(&cache), tmp.path(), 1);
    seams::set_list_budget(None);
    let tree = result.unwrap();
    let shown = progress(&tree);
    assert!(shown.stopped);
    assert_eq!(shown.dirs_pending, 1);
    assert_eq!(rows(&tree), (13, 13), "every listed file pending");
    assert_eq!(shown.files_pending, 13);
    assert!(tree.sub_epics[0].pending);
    assert_eq!(cached_files(&cache), SMALL_FILES, "nothing pruned");
}

#[test]
fn a_stream_stop_in_walk_merges_no_parent_file_into_an_unlisted_dir() {
    let (_tmp, own) = layered();
    write(
        &own.join("notes/own-note.md"),
        "# Own note
",
    );
    seams::set_list_budget(Some(1));
    let (result, _) = stream_scan(None, &own, 1);
    seams::set_list_budget(None);
    let tree = result.unwrap();
    let [notes] = &tree.sub_epics[..] else {
        panic!("one sub-dir: {:#?}", tree.sub_epics);
    };
    assert!(notes.pending, "the walk stopped before `notes`");
    assert!(
        notes.docs.is_empty() && notes.sub_epics.is_empty(),
        "{notes:#?}"
    );
    assert_eq!(inherited_rows(&tree, "mid"), (0, 0));
    assert_eq!(inherited_rows(&tree, "top"), (0, 0));
    let shown = progress(&tree);
    assert!(shown.stopped);
    assert_eq!((shown.files_seen, shown.files_pending), (2, 2));
}

#[test]
fn a_stream_stop_in_resolve_is_final_kept_and_unpruned() {
    let tmp = small();
    let cache = fresh_cache();
    let k = 5;
    seams::set_read_budget(Some(k));
    let (result, _) = stream_scan(Some(&cache), tmp.path(), 1);
    seams::set_read_budget(None);
    let tree = result.unwrap();
    let shown = progress(&tree);
    assert!(shown.stopped);
    assert_eq!(shown.dirs_pending, 0);
    assert_eq!(shown.files_pending, SMALL_FILES - k);
    assert_eq!(rows(&tree), (SMALL_FILES, SMALL_FILES - k));
    assert!(
        !tree.main_doc.as_ref().unwrap().pending,
        "the main doc first"
    );
    assert_eq!(cached_files(&cache), k, "the k parses were kept");

    let (_, (hits, inline, _)) = scan(None, &cache, tmp.path());
    assert_eq!((hits, inline), (k, SMALL_FILES - k), "the retry resumes");
}

/// A child team with two parent layers, nearest first: `mid` shares 2 notes
/// and `top` 3. The child has `own.md` and `gone.md`.
fn layered() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    write(
        &root.join("org.yml"),
        "slug: acme/ctx\ndisplay_name: Acme\ncreated_at: \"2026-01-01T00:00:00Z\"\n",
    );
    write(
        &root.join("people.yml"),
        "people:\n  - github_user_id: 1\n    github_username: alice\n",
    );
    write(
        &root.join("teams.yml"),
        "teams:\n  - name: child\n    parent_team: mid\n  - name: mid\n    parent_team: top\n  - name: top\n",
    );
    for team in ["child", "mid", "top"] {
        write(
            &root.join(team).join("config/sharing.yml"),
            "share: ['content/**']\n",
        );
    }
    write(&root.join("child/content/own.md"), "# Own\n");
    write(&root.join("child/content/gone.md"), "# Gone\n");
    for n in 1..=2 {
        write(
            &root.join(format!("mid/content/notes/m{n}.md")),
            &format!("# Mid {n}\n"),
        );
    }
    for n in 1..=3 {
        write(
            &root.join(format!("top/content/notes/t{n}.md")),
            &format!("# Top {n}\n"),
        );
    }
    let own = root.join("child/content");
    (tmp, own)
}

/// The rows `tree` shows from `team`, and how many of them are pending.
fn inherited_rows(tree: &DerivedPipelineTree, team: &str) -> (usize, usize) {
    let rows: Vec<&DocRef> = nodes(tree)
        .into_iter()
        .flat_map(|node| &node.docs)
        .filter(|doc| doc.source_team.as_deref() == Some(team))
        .collect();
    let pending = rows.iter().filter(|doc| doc.pending).count();
    (rows.len(), pending)
}

#[test]
fn overlay_ticks_follow_the_cadence() {
    let (_tmp, own) = layered();
    let (result, sent) = stream_scan(None, &own, 1);
    let tree = result.unwrap();
    assert_eq!(inherited_rows(&tree, "mid"), (2, 0));
    assert_eq!(inherited_rows(&tree, "top"), (3, 0));
    assert!(tree.progress.is_none(), "a complete tree");

    let layers: Vec<(usize, usize)> = sent
        .iter()
        .map(|partial| {
            (
                inherited_rows(partial, "mid").0,
                inherited_rows(partial, "top").0,
            )
        })
        .collect();
    assert!(
        layers
            .iter()
            .all(|&(mid, top)| matches!(mid, 0 | 2) && matches!(top, 0 | 3)),
        "no partial carries a half-read layer: {layers:?}"
    );
    assert!(
        layers.contains(&(2, 0)),
        "a layer shows once it merges: {layers:?}"
    );
    // An overlay partial shows the own walk done; the walk's own partials
    // come first, with dirs still to list.
    for partial in &sent {
        if inherited_rows(partial, "mid").0 + inherited_rows(partial, "top").0 == 0 {
            continue;
        }
        let shown = progress(partial);
        assert_eq!((shown.files_pending, shown.dirs_pending), (0, 0));
        assert!(!shown.stopped);
    }
}

#[test]
fn a_stream_stop_in_overlay_is_final_kept_and_unpruned() {
    let (tmp, own) = layered();
    let cache = fresh_cache();
    scan(None, &cache, &own);
    assert_eq!(cached_files(&cache), 7);
    fs::remove_file(own.join("gone.md")).unwrap();
    for n in 1..=2 {
        write(
            &tmp.path().join(format!("mid/content/notes/m{n}.md")),
            &format!("# Mid {n}, edited\n"),
        );
    }

    // The two edited mid notes are read; the stop comes at top's first.
    seams::set_read_budget(Some(2));
    let (result, sent) = stream_scan(Some(&cache), &own, 1);
    seams::set_read_budget(None);
    let tree = result.unwrap();
    assert_eq!(inherited_rows(&tree, "mid"), (2, 0));
    assert_eq!(inherited_rows(&tree, "top"), (3, 3), "unread, pending");
    let shown = progress(&tree);
    assert!(shown.stopped);
    // Seen and pending count the same files: `own.md` and the 5 inherited.
    assert_eq!((shown.files_seen, shown.files_pending), (6, 3));
    assert_eq!(cached_files(&cache), 7, "nothing pruned");
    // `mid` merges before `top`'s first file, where the scan stops: a
    // partial showing `mid` would have been sent after the stop.
    assert!(!sent.is_empty());
    assert!(
        sent.iter()
            .all(|partial| inherited_rows(partial, "mid").0 == 0),
        "no partial after the stop"
    );
}

#[test]
fn a_slow_overlay_sends_a_partial_at_least_every_10s() {
    let (tmp, own) = layered();
    for n in 4..=30 {
        write(
            &tmp.path().join(format!("top/content/notes/t{n}.md")),
            &format!("# Top {n}\n"),
        );
    }
    let at = Rc::new(RefCell::new(Vec::new()));
    let into = Rc::clone(&at);
    let sink: Sink = Box::new(move |_| {
        into.borrow_mut()
            .push(seams::partial_clock_elapsed().unwrap());
        Ok(())
    });
    // Each reading of the partial clock is 2 s on, so a partial costs 2 s,
    // and eight times that is past the most time between partials.
    let step = Duration::from_secs(2);
    seams::set_partial_clock_step(Some(step));
    let result = scan_and_heal_index(
        None,
        None,
        &own,
        "",
        "",
        "",
        &default_summary_headings(),
        &MetadataValidityConfig::default(),
        ScanBudget::for_command(Some(sink), Instant::now()),
    );
    seams::set_partial_clock_step(None);
    assert_eq!(inherited_rows(&result.unwrap(), "top"), (30, 0));

    let at = at.take();
    assert!(at.len() >= 3, "{at:?}");
    let gaps: Vec<Duration> = at.windows(2).map(|pair| pair[1] - pair[0]).collect();
    let most = Duration::from_millis(MAX_PARTIAL_INTERVAL_MS) + 2 * step;
    assert!(gaps.iter().all(|&gap| gap <= most), "{gaps:?}");
    assert!(
        gaps.iter()
            .any(|&gap| gap > Duration::from_millis(PARTIAL_INTERVAL_MS)),
        "the cost, not the least interval, sets the gap: {gaps:?}"
    );
}
