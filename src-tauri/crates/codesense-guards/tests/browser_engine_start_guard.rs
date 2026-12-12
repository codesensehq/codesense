// SPDX-License-Identifier: MIT
//! One way to start the Browser's engine.
//!
//! CEF must not initialize inside a run loop's callout: its message pump adds run-loop observers
//! as it starts, which then see that loop's exit without its entry, and Chromium's pump CHECKs —
//! the app crashes as a Browser tab opens. A main-thread closure (`run_on_main_thread`) can run
//! inside a callout, so the engine starts only from `sendEvent:` on an application-defined event,
//! when no run loop is running (`on_start_event` in `src/browser/engine.rs`). This guard pins that
//! path: CEF's `initialize` is called once, in `fn start`; `start` is reached only from
//! `on_start_event`; `on_start_event` only from `sendEvent:`; and opening a tab never starts it.
//!
//! Std-only, like the other guards: point `CODESENSE_GUARD_ROOT` at another `src-tauri` to run it
//! on that tree.

use codesense_guards::guard_support::app_root;
use std::fs;
use std::path::{Path, PathBuf};

const ENGINE: &str = "src/browser/engine.rs";

/// `text` without `//` comments, so prose that names a function doesn't count as a call.
fn code_only(text: &str) -> String {
    text.lines()
        .map(|line| match line.find("//") {
            Some(at) => &line[..at],
            None => line,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The body of `fn <name>` (from its signature to the next top-level item).
fn body<'a>(code: &'a str, signature: &str) -> &'a str {
    let start = code.find(signature).unwrap_or_else(|| panic!("{signature} is gone from the engine"));
    let rest = &code[start..];
    let end = rest[1..].find("\nfn ").or_else(|| rest[1..].find("\npub fn ")).map_or(rest.len(), |e| e + 1);
    &rest[..end]
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn cef_initializes_once_in_start() {
    let app = app_root();
    let mut files = Vec::new();
    rust_files(&app.join("src"), &mut files);
    let callers: Vec<String> = files
        .iter()
        .filter(|path| {
            fs::read_to_string(path).is_ok_and(|text| code_only(&text).contains("initialize(Some("))
        })
        .map(|path| path.display().to_string())
        .collect();
    assert!(
        callers.len() == 1 && callers[0].ends_with(ENGINE),
        "CEF's initialize belongs only in {ENGINE}'s `fn start`; found in:\n{}",
        callers.join("\n")
    );
    let code = code_only(&fs::read_to_string(app.join(ENGINE)).expect("read the engine"));
    assert_eq!(code.matches("initialize(Some(").count(), 1, "one initialize call");
    assert!(body(&code, "fn start(").contains("initialize(Some("), "initialize is in `fn start`");
}

#[test]
fn the_engine_starts_only_from_send_event() {
    let code = code_only(&fs::read_to_string(app_root().join(ENGINE)).expect("read the engine"));
    // `start` is reached once, from the start event.
    let calls = code.matches(" start(app").count() - code.matches("fn start(app").count();
    assert_eq!(calls, 1, "`start` is called only from `on_start_event`");
    assert!(body(&code, "fn on_start_event(").contains(" start(app"));
    // A profile not chosen yet is no failure to keep: it is resolved before `start`, whose
    // failures are kept for the app's life.
    assert!(!body(&code, "fn start(").contains("root_for"), "`start` must not resolve the profile");
    // `on_start_event` runs only from `sendEvent:`, outside every run loop.
    assert_eq!(code.matches("on_start_event()").count(), 2, "defined once, called once");
    let send_event = &code[code.find("method(sendEvent:)").expect("the sendEvent: override")..];
    let send_event = &send_event[..send_event.find("msg_send![super(self), sendEvent").expect("super")];
    assert!(send_event.contains("on_start_event()"), "the start runs from `sendEvent:`");
    assert!(body(&code, "fn on_start_event(").contains("in_run_loop()"), "never inside a run loop");
    // Opening a tab waits for the start; it never starts the engine itself.
    let open = body(&code, "pub fn open(");
    assert!(!open.contains("start("), "`open` must not start the engine");
}
