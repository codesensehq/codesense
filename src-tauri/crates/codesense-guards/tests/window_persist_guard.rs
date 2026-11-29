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
//! **Trust boundary.** This is a tripwire for honest code, not a barrier against a contributor
//! who sets out to hide a second writer. Review owns the rest:
//!
//! - a name split across literals (`concat!`, `format!`, chars, macros), substituted from a
//!   value or built at runtime;
//! - an include or a `#[path]` module whose target is outside the source roots (one inside them
//!   is scanned as its own file);
//! - what persist hands out. Review's one positive check: no `pub` or `pub(crate)` item of
//!   `windows::persist` returns the path or the name of `windows.json` or its `.bak` (the
//!   sink's `state_dir` returns the data dir, which is allowed), and the module's
//!   `pub`/`pub(crate)` surface is the one #511 defined, plus later additions reviewed the
//!   same way.
//!
//! Point `CODESENSE_GUARD_ROOT` at another checkout's `src-tauri` to run it there.

use std::str::FromStr;

use codesense_guards::guard_support;
use proc_macro2::{Delimiter::Bracket, Literal, TokenStream, TokenTree};

/// The writer, whose subtree (`windows/persist/**` too) may name the file and its constants.
const WRITER: &str = "windows/persist.rs";
const WRITER_DIR: &str = "windows/persist/";
const WINDOWS_DIR: &str = "windows/";
const CONSTANTS: [&str; 3] = ["WINDOWS_FILE", "WINDOWS_BAK", "WINDOWS_TMP_PREFIXES"];

/// Whether `text` names the file in any case: case-insensitive volumes open `Windows.json` as
/// the same file.
fn names_windows_file(text: &str) -> bool {
    text.to_ascii_lowercase().contains("windows.json")
}

/// Whether `text` has a path segment `layouts` (any case, `\` read as `/`), so `./layouts` and
/// `config\layouts` count and `mylayouts` and `layouts.json` don't.
fn names_layout_folder(text: &str) -> bool {
    text.split(['/', '\\'])
        .any(|segment| segment.eq_ignore_ascii_case("layouts"))
}

/// The words of `text`: runs of alphanumerics, `_` and the chars of `extra`.
fn words<'a>(text: &'a str, extra: &'a str) -> impl Iterator<Item = &'a str> {
    text.split(move |c: char| !(c.is_alphanumeric() || c == '_' || extra.contains(c)))
}

/// A string literal's decoded value, or the source text of any other literal.
fn literal_text(literal: &Literal) -> String {
    match syn::parse_str::<syn::Lit>(&literal.to_string()) {
        Ok(syn::Lit::Str(lit)) => lit.value(),
        Ok(syn::Lit::ByteStr(lit)) => String::from_utf8_lossy(&lit.value()).into_owned(),
        Ok(syn::Lit::CStr(lit)) => lit.value().to_string_lossy().into_owned(),
        _ => literal.to_string(),
    }
}

/// One scanned file, whether rules 1 and 2 or rule 3 hold in it, and what it has broken.
struct File<'a> {
    label: &'a str,
    outside_writer: bool,
    in_windows: bool,
    found: Vec<String>,
}

impl File<'_> {
    fn flag(&mut self, line: usize, rule: u8, what: &str) {
        let label = self.label;
        self.found
            .push(format!("{label}:{line}: rule {rule}: {what}"));
    }

    /// The rules on a literal's value or a line of another file (rule 2 on literals only).
    fn text(&mut self, line: usize, text: &str, literal: bool) {
        if self.outside_writer && names_windows_file(text) {
            self.flag(line, 1, "names windows.json outside the writer");
        }
        if self.outside_writer && literal && words(text, "").any(|w| CONSTANTS.contains(&w)) {
            self.flag(line, 2, "names a writer constant outside the writer");
        }
        let layouts = if literal {
            names_layout_folder(text)
        } else {
            words(text, ".-/\\").any(names_layout_folder)
        };
        if self.in_windows && layouts {
            self.flag(line, 3, "names the Layout folder in window code");
        }
    }

    fn tokens(&mut self, stream: TokenStream) {
        let trees: Vec<TokenTree> = stream.into_iter().collect();
        let mut i = 0;
        while i < trees.len() {
            if let Some(end) = doc_attribute_end(&trees, i) {
                i = end;
                continue;
            }
            match &trees[i] {
                TokenTree::Group(group) => self.tokens(group.stream()),
                TokenTree::Literal(literal) => {
                    self.text(literal.span().start().line, &literal_text(literal), true);
                }
                TokenTree::Ident(ident) => {
                    let line = ident.span().start().line;
                    if self.outside_writer && spells_windows_json(&trees[i..]) {
                        self.flag(line, 1, "spells windows.json in tokens outside the writer");
                    }
                    let name = ident.to_string();
                    if self.outside_writer && CONSTANTS.contains(&name.trim_start_matches("r#")) {
                        self.flag(line, 2, "names a writer constant outside the writer");
                    }
                }
                TokenTree::Punct(_) => {}
            }
            i += 1;
        }
    }
}

/// Where a `#[doc ..]` or `#![doc ..]` attribute starting at `i` ends: doc comments lex as these.
fn doc_attribute_end(trees: &[TokenTree], i: usize) -> Option<usize> {
    let is_punct =
        |at: usize, c: char| matches!(trees.get(at), Some(TokenTree::Punct(p)) if p.as_char() == c);
    let at = if is_punct(i + 1, '!') { i + 2 } else { i + 1 };
    match trees.get(at) {
        Some(TokenTree::Group(group)) if is_punct(i, '#') && group.delimiter() == Bracket => {
            let first = group.stream().into_iter().next();
            matches!(first, Some(TokenTree::Ident(ident)) if ident == "doc").then_some(at + 1)
        }
        _ => None,
    }
}

/// Whether the tokens start `windows . json` in any case (`stringify!(windows.json)`).
fn spells_windows_json(trees: &[TokenTree]) -> bool {
    let [TokenTree::Ident(a), TokenTree::Punct(dot), TokenTree::Ident(b), ..] = trees else {
        return false;
    };
    dot.as_char() == '.' && format!("{a}.{b}").eq_ignore_ascii_case("windows.json")
}

/// What the file at `label` breaks, one message per site with its label, line and rule.
fn violations(label: &str, bytes: &[u8]) -> Vec<String> {
    let mut file = File {
        label,
        outside_writer: label != WRITER && !label.starts_with(WRITER_DIR),
        in_windows: label.starts_with(WINDOWS_DIR),
        found: vec![],
    };
    if !label.ends_with(".rs") {
        for (index, line) in bytes.split(|b| *b == b'\n').enumerate() {
            file.text(index + 1, &String::from_utf8_lossy(line), false);
        }
    } else if let Some(stream) = std::str::from_utf8(bytes)
        .ok()
        .and_then(|src| TokenStream::from_str(src).ok())
    {
        file.tokens(stream);
    } else {
        file.flag(1, 1, "does not lex, so the guard can't read it");
    }
    file.found
}

#[test]
fn only_persist_names_windows_json_and_no_window_code_names_a_layout_folder() {
    let mut found = vec![];
    let (mut saw_writer, mut saw_text, mut saw_crate) = (false, false, false);
    for root in guard_support::source_roots() {
        for entry in walkdir::WalkDir::new(&root).sort_by_file_name() {
            let entry = entry.expect("walk a source root");
            if entry.file_type().is_file() {
                let label = guard_support::source_label(entry.path());
                saw_writer |= label == WRITER;
                saw_text |= !label.ends_with(".rs");
                saw_crate |= label.starts_with("crates/");
                let bytes = std::fs::read(entry.path()).expect("read a source file");
                found.extend(violations(&label, &bytes));
            }
        }
    }
    assert!(saw_writer, "{WRITER} is where the guard expects the writer");
    assert!(saw_text && saw_crate, "the walk reads all files and crates");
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
    (1, OTHER, br#"#[arg(default_value = "windows.json")] struct A;"#),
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
