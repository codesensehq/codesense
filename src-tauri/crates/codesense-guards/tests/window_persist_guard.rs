// SPDX-License-Identifier: MIT
//! `windows.json` is named only by its writer, and no window code names the Layout folder.
//!
//! The writer subtree is `windows/persist.rs` and `windows/persist/**`, matched by label
//! exactly. Every file under the source roots (`src` and each `crates/*/src`) is scanned,
//! whatever its extension, `cfg` or name. Three rules:
//!
//! 1. **The name stays in the subtree.** Outside it, no file names `windows.json` in any ASCII
//!    case. A `.rs` file is lexed and its comments and doc attributes dropped, so prose may name
//!    the file; every literal is decoded (string, raw, byte, C string, escapes) and a
//!    `windows . json` token run (`stringify!`) counts. A `.rs` file that does not lex fails.
//!    Any other file is read as bytes.
//! 2. **The name constants stay in the subtree.** Outside it, no ident and no word of a literal
//!    is one of [`CONSTANTS`], so a `use`, a path or a `{WINDOWS_FILE}` capture fails.
//! 3. **No Layout path under `windows/`.** In any file under `windows/`, the subtree included,
//!    no decoded literal (or, in another file, no word) has a path segment `layouts` in any case,
//!    with `\` read as `/`.
//!
//! Point `CODESENSE_GUARD_ROOT` at another checkout's `src-tauri` to run it there.

use codesense_guards::guard_support;

/// The writer, whose subtree (`windows/persist/**` too) may name the file and its constants.
const WRITER: &str = "windows/persist.rs";
const WRITER_DIR: &str = "windows/persist/";
const WINDOWS_DIR: &str = "windows/";
const CONSTANTS: [&str; 3] = ["WINDOWS_FILE", "WINDOWS_BAK", "WINDOWS_TMP_PREFIXES"];

/// What the file at `label` breaks, one message per site with its label, line and rule. The
/// rules are stubs, so every red row fails.
fn violations(label: &str, bytes: &[u8]) -> Vec<String> {
    let _ = (label, bytes, WRITER_DIR, WINDOWS_DIR, CONSTANTS);
    vec![]
}

#[test]
fn only_persist_names_windows_json_and_no_window_code_names_a_layout_folder() {
    let mut found = vec![];
    let mut saw_writer = false;
    for root in guard_support::source_roots() {
        for entry in walkdir::WalkDir::new(&root).sort_by_file_name() {
            let entry = entry.expect("walk a source root");
            if entry.file_type().is_file() {
                let label = guard_support::source_label(entry.path());
                saw_writer |= label == WRITER;
                let bytes = std::fs::read(entry.path()).expect("read a source file");
                found.extend(violations(&label, &bytes));
            }
        }
    }
    assert!(saw_writer, "{WRITER} is where the guard expects the writer");
    assert!(
        found.is_empty(),
        "only {WRITER} and windows/persist/ name windows.json or its constants, and no window \
         code names the Layout folder:\n{}",
        found.join("\n")
    );
}

const OTHER: &str = "commands/other.rs";
const COPY: &str = "windows/layout_copy.rs";
const JOURNAL: &str = "windows/persist/journal.rs";

/// `(rule, label, bytes)`: a red row breaks `rule`, a green row (rule 0) breaks nothing.
#[rustfmt::skip]
const ROWS: &[(u8, &str, &[u8])] = &[
    (1, OTHER, br#""windows.json""#),
    (1, OTHER, br##"r#"windows.json"#"##),
    (1, OTHER, br#"b"windows.json" br"windows.json""#),
    (1, OTHER, br#"c"windows.json""#),
    (1, OTHER, br#""windows\x2ejson""#),
    (1, OTHER, br#"b"windows\x2ejson""#),
    (1, OTHER, b"fn f() {"),
    (1, OTHER, b"stringify!(windows.json)"),
    (1, OTHER, b"stringify!(Windows . JSON)"),
    (1, OTHER, br#""Windows.json""#),
    (1, OTHER, br#""WINDOWS.JSON""#),
    (1, OTHER, br#""windows.json.bak""#),
    (1, "agents/note.txt", b"the window state lives in windows.json"),
    (1, "agents/data.json", br#"{"file": "Windows.json"}"#),
    (1, "agents/blob.bin", b"\xff\xfeWINDOWS.JSON\x80"),
    (1, OTHER, br#"#[cfg(test)] mod tests { const N: &str = "windows.json"; }"#),
    (1, OTHER, br#"#[test] fn t() { let _ = "windows.json"; }"#),
    (1, "windows/persist_other.rs", br#""windows.json""#),
    (1, "windows/persist2/x.rs", br#""windows.json""#),
    (1, "crates/codesense-x/src/lib.rs", br#""windows.json""#),
    (2, OTHER, b"use crate::windows::persist::WINDOWS_BAK;"),
    (2, OTHER, b"crate::windows::persist::WINDOWS_FILE"),
    (2, OTHER, b"super::persist::WINDOWS_TMP_PREFIXES"),
    (2, OTHER, br#"format!("{WINDOWS_FILE} is gone")"#),
    (2, "windows/persist_other.rs", b"use super::persist::WINDOWS_FILE;"),
    (3, COPY, br#""layouts""#),
    (3, COPY, br#""./layouts""#),
    (3, COPY, br#""config\\layouts""#),
    (3, COPY, br#""Layouts""#),
    (3, "windows/x.txt", b"copied from config/layouts"),
    (3, WRITER, br#""layouts""#),
    (3, WRITER, br#""config\\layouts""#),
    (3, JOURNAL, br#""layouts""#),
    (3, JOURNAL, br#""config\\layouts""#),
    (0, WRITER, br#"const WINDOWS_FILE: &str = "windows.json"; [WINDOWS_BAK]"#),
    (0, WRITER, br#"format!("{WINDOWS_TMP_PREFIXES:?} of windows.json")"#),
    (0, JOURNAL, br#"use super::WINDOWS_FILE; format!("{WINDOWS_FILE} is windows.json")"#),
    (0, "lib.rs", b"// windows.json\nfn f() {}"),
    (0, "lib.rs", b"/// windows.json\nfn f() {}"),
    (0, "lib.rs", b"//! windows.json\nfn f() {}"),
    (0, "lib.rs", b"/* windows.json */ /** windows.json */ fn f() {}"),
    (0, "lib.rs", br#"#[doc = "windows.json"] fn f() {}"#),
    (0, "lib.rs", br#"#![doc = "windows.json"] struct S { #[doc = "windows.json"] f: u8 }"#),
    (0, OTHER, br#"const FILE_NAME: &str = "mcp-bridge-disconnect.log";"#),
    (0, OTHER, b"use super::FILE_NAME;"),
    (0, COPY, br#""mylayouts" "layouts.json" "Saved layouts""#),
    (0, "layouts/store.rs", br#""config/layouts""#),
    // The crate-wide ban on includes in a `macro_rules!` body is gone.
    (0, OTHER, br#"macro_rules! m { () => { include_str!("x.txt") } }"#),
    (0, "agents/blob.bin", b"\xff\xfe\x80\n\xc3"),
];

/// A red row must break its own rule, with a message naming its label and the rule's tag, so
/// a row meant for one rule can't pass red through another.
#[test]
fn rows() {
    let mut wrong = vec![];
    for (rule, label, bytes) in ROWS {
        let found = violations(label, bytes);
        let tag = format!(": rule {rule}: ");
        let ok = if *rule == 0 {
            found.is_empty()
        } else {
            found
                .iter()
                .any(|v| v.starts_with(&format!("{label}:")) && v.contains(&tag))
        };
        if !ok {
            let row = String::from_utf8_lossy(bytes);
            wrong.push(format!("rule {rule} row {label}: {row}\n  found {found:?}"));
        }
    }
    assert!(
        wrong.is_empty(),
        "rows that broke the wrong rules:\n{}",
        wrong.join("\n")
    );
}

#[test]
fn a_violation_names_its_line() {
    let found = violations(OTHER, b"fn f() {}\n\nconst N: &str = \"windows.json\";\n");
    let want = format!("{OTHER}:3: rule 1: names windows.json outside the writer");
    assert_eq!(found, [want]);
}
