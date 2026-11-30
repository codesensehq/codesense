// SPDX-License-Identifier: MIT
//! Every way back to a hidden `main` goes through `windows::lifecycle::show_main`.
//!
//! The Dock's `RunEvent::Reopen` arm in `src/lib.rs` and the tray's `open_codesense` in
//! `src/commands/terminal_server_tray.rs` each call `show_main`, which shows the app before
//! `main`, so neither keeps its own copy of the order. The scan reads the arm and the function
//! body as text, comments dropped.
//!
//! Std-only, like the other guards: point `CODESENSE_GUARD_ROOT` at another `src-tauri` to
//! run it on that tree.

use codesense_guards::guard_support::app_root;
use std::fs;

/// The call each way back makes.
const CALL: &str = "lifecycle::show_main(";

/// `source` with every `//` comment dropped, line by line.
fn code(source: &str) -> String {
    source
        .lines()
        .map(|line| line.split("//").next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The text from `start` to the end of the brace-matched block that opens after `start`'s
/// first `then` (`=>` for a match arm, whose pattern may hold braces).
fn block_from<'a>(source: &'a str, start: &str, then: &str) -> Option<&'a str> {
    let at = source.find(start)?;
    let rest = &source[at..];
    let then = rest.find(then)?;
    let open = then + rest[then..].find('{')?;
    let mut depth = 0usize;
    for (i, c) in rest[open..].char_indices() {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&rest[..open + i + 1]);
                }
            }
            _ => {}
        }
    }
    None
}

/// `file`, relative to the app's own `src/` (crates have a `lib.rs` too).
fn read(file: &str) -> String {
    code(&fs::read_to_string(app_root().join("src").join(file)).expect("read a source file"))
}

#[test]
fn reopen_calls_show_main() {
    let lib = read("lib.rs");
    let arm = block_from(&lib, "tauri::RunEvent::Reopen", "=>").expect("lib.rs has a Reopen arm");
    assert!(arm.contains(CALL), "the Reopen arm must call {CALL}: {arm}");
}

#[test]
fn open_codesense_calls_show_main() {
    let tray = read("commands/terminal_server_tray.rs");
    let body = block_from(&tray, "fn open_codesense(", ")").expect("open_codesense exists");
    assert!(
        body.contains(CALL),
        "open_codesense must call {CALL}: {body}"
    );
}

#[test]
fn self_test_the_scan_reads_one_block_without_comments() {
    let source = "fn open_codesense(app: &A) {\n    // windows::lifecycle::show_main(app);\n    if x { y(); }\n}\nfn other() { windows::lifecycle::show_main(app); }\n";
    let source = code(source);
    let body = block_from(&source, "fn open_codesense(", ")").unwrap();
    assert!(
        !body.contains(CALL),
        "a comment or a later fn counted: {body}"
    );
    let called =
        "fn open_codesense(app: &A) {\n    if x { windows::lifecycle::show_main(app); }\n}\n";
    assert!(block_from(&code(called), "fn open_codesense(", ")")
        .unwrap()
        .contains(CALL));
    let arm = "Event::Reopen { .. } => {\n    lifecycle::show_main(app);\n}\n_ => {}\n";
    assert!(block_from(arm, "Event::Reopen", "=>")
        .unwrap()
        .contains(CALL));
}
