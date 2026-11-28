// SPDX-License-Identifier: MIT
//! `windows.json` has one writer, and no window code copies a Layout.
//!
//! - **One writer.** `windows/persist.rs` is the only production source that names
//!   `windows.json` (its `.bak` and tmp names included). Its file-name constants are private,
//!   so the compiler stops any other module from reaching them; this guard catches a second
//!   literal: a string holding `windows.json`, in code or in a macro's tokens, or a `concat!`
//!   whose literals join into it.
//! - **No Layout copy.** Nothing under `windows/` builds a path into the Layout folder
//!   (`config/layouts`, owned by the Layout store): a literal holding `config/layouts` or
//!   `layouts/`, or a `join("layouts")` or `push("layouts")`.
//!
//! A syntactic guard can't be complete (a name built from runtime strings gets through); the
//! private constants stay the real boundary, and this catches the cheap slips. Test code is
//! skipped: items under `cfg(test)` or `cfg(all(test, ..))`, `#[test]` functions, and files
//! only tests include. Point `CODESENSE_GUARD_ROOT` at another checkout's `src-tauri` to run
//! it there; the seeded cases live under `tests/fixtures/window_persist/`.

mod common;

use codesense_guards::guard_support;
use common::{is_test_file, names_test, rust_files};
use proc_macro2::{TokenStream, TokenTree};
use syn::visit::{self, Visit};

/// The one writer of `windows.json`.
const WRITER: &str = "windows/persist.rs";

/// The window code that may never name the Layout folder.
const WINDOWS_DIR: &str = "windows/";

fn names_windows_file(text: &str) -> bool {
    text.contains("windows.json")
}

fn names_layout_folder(text: &str) -> bool {
    text.contains("config/layouts") || text.contains("layouts/")
}

struct Scan<'a> {
    label: &'a str,
    /// Whether this file may name `windows.json`.
    writer: bool,
    /// Whether this file is window code, which may never name the Layout folder.
    window_code: bool,
    found: Vec<String>,
}

impl Scan<'_> {
    fn flag(&mut self, span: proc_macro2::Span, what: String) {
        let line = span.start().line;
        self.found.push(format!("{}:{line}: {what}", self.label));
    }

    fn text(&mut self, span: proc_macro2::Span, text: &str) {
        if !self.writer && names_windows_file(text) {
            self.flag(span, format!("{text:?} names the windows file"));
        }
        if self.window_code && names_layout_folder(text) {
            self.flag(span, format!("{text:?} names the Layout folder"));
        }
    }

    fn tokens(&mut self, stream: TokenStream) {
        for tree in stream {
            match tree {
                TokenTree::Group(group) => self.tokens(group.stream()),
                TokenTree::Literal(literal) => {
                    if let Ok(lit) = syn::parse_str::<syn::LitStr>(&literal.to_string()) {
                        self.text(literal.span(), &lit.value());
                    }
                }
                TokenTree::Ident(_) | TokenTree::Punct(_) => {}
            }
        }
    }

    fn concat(&mut self, mac: &syn::Macro) {
        let joined: String = mac
            .tokens
            .clone()
            .into_iter()
            .filter_map(|tree| match tree {
                TokenTree::Literal(literal) => syn::parse_str::<syn::LitStr>(&literal.to_string())
                    .ok()
                    .map(|lit| lit.value()),
                _ => None,
            })
            .collect();
        self.text(mac.path.segments[0].ident.span(), &joined);
    }
}

impl<'ast> Visit<'ast> for Scan<'_> {
    fn visit_item(&mut self, item: &'ast syn::Item) {
        let attrs = match item {
            syn::Item::Fn(f) => &f.attrs,
            syn::Item::Mod(m) => &m.attrs,
            syn::Item::Impl(i) => &i.attrs,
            syn::Item::Const(c) => &c.attrs,
            syn::Item::Static(s) => &s.attrs,
            syn::Item::Struct(s) => &s.attrs,
            syn::Item::Enum(e) => &e.attrs,
            syn::Item::Use(u) => &u.attrs,
            syn::Item::Macro(m) => &m.attrs,
            syn::Item::Trait(t) => &t.attrs,
            _ => return visit::visit_item(self, item),
        };
        if !names_test(attrs) {
            visit::visit_item(self, item);
        }
    }

    /// Doc comments and attributes describe; they never write.
    fn visit_attribute(&mut self, _: &'ast syn::Attribute) {}

    fn visit_impl_item_fn(&mut self, f: &'ast syn::ImplItemFn) {
        if !names_test(&f.attrs) {
            visit::visit_impl_item_fn(self, f);
        }
    }

    fn visit_lit_str(&mut self, lit: &'ast syn::LitStr) {
        self.text(lit.span(), &lit.value());
    }

    fn visit_expr_method_call(&mut self, call: &'ast syn::ExprMethodCall) {
        let joins = call.method == "join" || call.method == "push";
        let layouts = call.args.first().and_then(|arg| match arg {
            syn::Expr::Lit(syn::ExprLit {
                lit: syn::Lit::Str(lit),
                ..
            }) => (lit.value() == "layouts").then_some(lit),
            _ => None,
        });
        if let (true, true, Some(lit)) = (self.window_code, joins, layouts) {
            let method = &call.method;
            self.flag(
                lit.span(),
                format!("`{method}(\"layouts\")` joins the Layout folder"),
            );
        }
        visit::visit_expr_method_call(self, call);
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        if mac.path.is_ident("concat") {
            self.concat(mac);
        }
        self.tokens(mac.tokens.clone());
        visit::visit_macro(self, mac);
    }
}

/// What `src`, scanned as `label` (relative to its source root), does that only the writer
/// may, or that no window code may.
fn violations(label: &str, src: &str) -> Vec<String> {
    if is_test_file(label) {
        return vec![];
    }
    let file = syn::parse_file(src).unwrap_or_else(|e| panic!("parse {label}: {e}"));
    if names_test(&file.attrs) {
        return vec![];
    }
    let mut scan = Scan {
        label,
        writer: label == WRITER,
        window_code: label.starts_with(WINDOWS_DIR),
        found: vec![],
    };
    scan.visit_file(&file);
    scan.found.sort();
    scan.found.dedup();
    scan.found
}

#[test]
fn only_persist_writes_windows_json_and_no_window_code_names_a_layout_file() {
    let mut files = vec![];
    for root in guard_support::source_roots() {
        rust_files(&root, &mut files);
    }
    files.sort();
    let mut found = vec![];
    let mut saw_writer = false;
    for file in &files {
        let label = guard_support::source_label(file);
        saw_writer |= label == WRITER;
        let src = std::fs::read_to_string(file).unwrap();
        found.extend(violations(&label, &src));
    }
    assert!(saw_writer, "{WRITER} is where the guard expects the writer");
    assert!(
        found.is_empty(),
        "only {WRITER} names windows.json, and no window code names the Layout folder:\n{}",
        found.join("\n")
    );
}

fn fixture(name: &str) -> String {
    guard_support::read(&format!("tests/fixtures/window_persist/{name}"))
}

#[test]
fn a_second_writer_fails() {
    let found = violations("commands/other.rs", &fixture("second_writer.rs"));
    assert_eq!(found.len(), 1, "{found:?}");
}

#[test]
fn a_window_file_joining_the_layout_folder_fails() {
    let found = violations("windows/layout_copy.rs", &fixture("layouts_join.rs"));
    assert!(!found.is_empty(), "{found:?}");
}

#[test]
fn the_persist_writer_passes() {
    assert!(violations(WRITER, &fixture("persist_writer.rs")).is_empty());
}

#[test]
fn planted_forms_are_caught() {
    let elsewhere = [
        r#"const F: &str = "windows.json.bak";"#,
        r#"fn f() -> String { format!("{}/windows.json", "d") }"#,
        r#"fn f() -> &'static str { concat!("windows", ".json") }"#,
        r#"#[cfg(not(test))] fn f() { let _ = "windows.json"; }"#,
        r#"#[cfg(any(test, feature = "x"))] fn f() { let _ = "windows.json"; }"#,
    ];
    for src in elsewhere {
        assert!(!violations("lib.rs", src).is_empty(), "missed: {src}");
    }
    let window_code = [
        r#"fn f(d: &std::path::Path) { let _ = d.join("config/layouts/a.json"); }"#,
        r#"fn f(d: &mut std::path::PathBuf) { d.push("layouts"); }"#,
        r#"fn f() -> String { format!("{}/layouts/{}", "a", "b") }"#,
        r#"fn f() -> &'static str { concat!("config/", "layouts") }"#,
    ];
    for src in window_code {
        assert!(
            !violations(WRITER, src).is_empty(),
            "missed in the writer: {src}"
        );
        assert!(
            !violations("windows/registry.rs", src).is_empty(),
            "missed: {src}"
        );
    }
}

#[test]
fn test_code_and_other_folders_pass() {
    let writer = r#"fn f(d: &std::path::Path) { std::fs::write(d.join("windows.json"), b""); }"#;
    assert!(violations("windows/persist_tests.rs", writer).is_empty());
    assert!(violations("x.rs", &format!("#[cfg(test)] mod tests {{ {writer} }}")).is_empty());
    assert!(violations("x.rs", r#"#[test] fn t() { let _ = "windows.json"; }"#).is_empty());
    let layouts = r#"fn f(d: &std::path::Path) { let _ = d.join("config/layouts"); }"#;
    assert!(
        violations("layouts/store.rs", layouts).is_empty(),
        "the Layout store's own folder is not window code"
    );
}
