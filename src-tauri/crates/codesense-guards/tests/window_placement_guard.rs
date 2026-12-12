// SPDX-License-Identifier: MIT
//! Only `windows/placement.rs` moves, sizes or maximizes a window.
//!
//! - **Builders.** No `*WindowBuilder::new(..)` chain calls [`BUILDER`], and no path call
//!   `*WindowBuilder::<name>(..)` names one: a window opens at the size and place
//!   `placement::place` gives it, applied by `apply_placement`. [`ANY_RECEIVER`] fail with
//!   arguments on any receiver, and so does a `position` with two, so a builder held in a
//!   variable is caught too.
//! - **Setters.** No file under `src/` or a `crates/*/src/` other than [`OWNER`] calls
//!   [`SETTERS`], as a method or a path call, unless `window_placement_allowlist.txt` lists the
//!   file with its reason (a `tar` header's `set_size` is not a window's).
//! - **Capabilities.** No capability under `capabilities/` grants the frontend [`GRANTS`].
//! - **Monitors.** No file other than [`OWNER`] calls `available_monitors`, and none other than
//!   [`OWNER`] and [`RUNNERS`] calls `run_monitor_step`: one read of the list feeds `place()`
//!   and one runner reacts to its changes. [`OWNER`] starts no timer for it: no `interval`, no
//!   `thread::spawn`, and no `sleep` inside a loop body (the settle window is a deadline).
//!
//! Test code is scanned too. Calls are parsed with `syn`, so spacing and line breaks do not
//! hide them, and `Iterator::position` is not a builder's. Macro bodies are scanned too: an
//! invocation's tokens parse as expressions or as statements, and tokens that parse as neither
//! are read for the same call shapes. Point `CODESENSE_GUARD_ROOT` at
//! another `src-tauri` to run it on that tree. The seeded cases live under
//! `tests/fixtures/window_placement/`.

use codesense_guards::guard_support::{app_root, resolve, source_label, source_roots};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use syn::visit::{self, Visit};

/// The one file that places windows, as [`source_label`] names it.
const OWNER: &str = "windows/placement.rs";

/// The files besides [`OWNER`] that may call `run_monitor_step`: the window-event hook and
/// `.setup()`.
const RUNNERS: [&str; 1] = ["lib.rs"];

/// Builder calls that would place a window before `apply_placement` does.
const BUILDER: [&str; 5] = [
    "inner_size",
    "position",
    "center",
    "maximized",
    "fullscreen",
];

/// The [`BUILDER`] names no other type uses with arguments: they fail on any receiver. A
/// window's `inner_size()` getter takes none.
const ANY_RECEIVER: [&str; 3] = ["inner_size", "maximized", "fullscreen"];

/// Whether a method call of `name` with `args` arguments is a window builder's on any receiver:
/// [`ANY_RECEIVER`] with arguments, or `position(x, y)`. `Iterator::position` takes one argument
/// and a store's takes three.
fn builder_on_any_receiver(name: &str, args: usize) -> bool {
    (ANY_RECEIVER.contains(&name) && args > 0) || (name == "position" && args == 2)
}

/// Window calls that move, size or maximize a window.
const SETTERS: [&str; 7] = [
    "set_position",
    "set_size",
    "set_outer_position",
    "center",
    "maximize",
    "set_maximized",
    "set_fullscreen",
];

/// Capability grants that would let the frontend do the same.
const GRANTS: [&str; 6] = [
    "core:window:allow-set-position",
    "core:window:allow-set-size",
    "core:window:allow-center",
    "core:window:allow-maximize",
    "core:window:allow-set-maximized",
    "core:window:allow-set-fullscreen",
];

/// Whether `expr`, under method calls, parentheses, `?` and references, starts at a call to a
/// `*WindowBuilder::new`.
fn builder_chain(mut expr: &syn::Expr) -> bool {
    loop {
        match expr {
            syn::Expr::MethodCall(call) => expr = &call.receiver,
            syn::Expr::Paren(inner) => expr = &inner.expr,
            syn::Expr::Try(inner) => expr = &inner.expr,
            syn::Expr::Reference(inner) => expr = &inner.expr,
            syn::Expr::Call(call) => {
                let syn::Expr::Path(path) = &*call.func else {
                    return false;
                };
                let segments: Vec<_> = path.path.segments.iter().collect();
                return segments.len() >= 2
                    && segments[segments.len() - 1].ident == "new"
                    && segments[segments.len() - 2]
                        .ident
                        .to_string()
                        .ends_with("WindowBuilder");
            }
            _ => return false,
        }
    }
}

/// The watched calls in one file: `(line, name)`.
#[derive(Default)]
struct Scan {
    builder: Vec<(usize, String)>,
    setters: Vec<(usize, String)>,
    /// `available_monitors` and `run_monitor_step` calls.
    monitors: Vec<(usize, String)>,
    /// `interval`, `thread::spawn` and a `sleep` inside a loop body.
    timers: Vec<(usize, String)>,
    /// How many loop bodies the visitor is inside.
    loops: usize,
}

impl Scan {
    /// Takes the calls `other` found in the parsed body of a macro, which it borrows only here.
    fn absorb(&mut self, other: Scan) {
        self.builder.extend(other.builder);
        self.setters.extend(other.setters);
        self.monitors.extend(other.monitors);
        self.timers.extend(other.timers);
    }

    /// The calls in the tokens of a macro that parse as neither expressions nor statements, read
    /// as a textual guard would: `.name(..)`, `Path::name(..)`, `name(..)` and the groups inside.
    fn tokens(&mut self, stream: proc_macro2::TokenStream) {
        use proc_macro2::{Delimiter, TokenTree};
        let trees: Vec<TokenTree> = stream.into_iter().collect();
        let punct = |at: usize, back: usize, ch: char| {
            at.checked_sub(back)
                .and_then(|index| trees.get(index))
                .is_some_and(|tree| matches!(tree, TokenTree::Punct(p) if p.as_char() == ch))
        };
        let ident = |at: usize, back: usize| match at.checked_sub(back).and_then(|i| trees.get(i)) {
            Some(TokenTree::Ident(ident)) => Some(ident.to_string()),
            _ => None,
        };
        for (at, tree) in trees.iter().enumerate() {
            if let TokenTree::Group(group) = tree {
                self.tokens(group.stream());
            }
            let TokenTree::Ident(name) = tree else {
                continue;
            };
            let Some(TokenTree::Group(args)) = trees.get(at + 1) else {
                continue;
            };
            if args.delimiter() != Delimiter::Parenthesis {
                continue;
            }
            if ident(at, 1).as_deref() == Some("fn") {
                continue;
            }
            let (name, line) = (name.to_string(), name.span().start().line);
            let method = punct(at, 1, '.');
            let path = punct(at, 1, ':') && punct(at, 2, ':');
            let owner = if path { ident(at, 3) } else { None };
            let builder = if method {
                builder_on_any_receiver(&name, top_level_args(args.stream()))
            } else {
                BUILDER.contains(&name.as_str())
                    && owner.as_deref().is_some_and(|o| o.ends_with("WindowBuilder"))
            };
            if builder {
                self.builder.push((line, name.clone()));
            }
            let names: Vec<String> = owner.iter().cloned().chain([name.clone()]).collect();
            self.watch(line, &name, Some(&names));
            if SETTERS.contains(&name.as_str()) {
                self.setters.push((line, name));
            }
        }
    }

    fn watch(&mut self, line: usize, name: &str, path: Option<&[String]>) {
        if name == "available_monitors" || name == "run_monitor_step" {
            self.monitors.push((line, name.to_owned()));
        }
        let spawn =
            name == "spawn" && path.is_some_and(|p| p.len() >= 2 && p[p.len() - 2] == "thread");
        if name == "interval" || spawn || (name == "sleep" && self.loops > 0) {
            let name = if spawn { "thread::spawn" } else { name };
            self.timers.push((line, name.to_owned()));
        }
    }

    fn in_loop(&mut self, body: &syn::Block) {
        self.loops += 1;
        self.visit_block(body);
        self.loops -= 1;
    }
}

impl<'ast> Visit<'ast> for Scan {
    fn visit_expr_method_call(&mut self, call: &'ast syn::ExprMethodCall) {
        let name = call.method.to_string();
        let line = call.method.span().start().line;
        let any_receiver = builder_on_any_receiver(&name, call.args.len());
        if any_receiver || BUILDER.contains(&name.as_str()) && builder_chain(&call.receiver) {
            self.builder.push((line, name.clone()));
        }
        self.watch(line, &name, None);
        if SETTERS.contains(&name.as_str()) {
            self.setters.push((line, name));
        }
        visit::visit_expr_method_call(self, call);
    }

    fn visit_expr_call(&mut self, call: &'ast syn::ExprCall) {
        if let syn::Expr::Path(path) = &*call.func {
            let segments: Vec<_> = path.path.segments.iter().collect();
            if let [.., owner, last] = segments[..] {
                let name = last.ident.to_string();
                if BUILDER.contains(&name.as_str())
                    && owner.ident.to_string().ends_with("WindowBuilder")
                {
                    self.builder.push((last.ident.span().start().line, name.clone()));
                }
            }
            if let Some(last) = path.path.segments.last() {
                let name = last.ident.to_string();
                let names: Vec<String> = path
                    .path
                    .segments
                    .iter()
                    .map(|s| s.ident.to_string())
                    .collect();
                self.watch(
                    last.ident.span().start().line,
                    &name,
                    Some(names.as_slice()),
                );
                if SETTERS.contains(&name.as_str()) {
                    self.setters.push((last.ident.span().start().line, name));
                }
            }
        }
        visit::visit_expr_call(self, call);
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        use syn::parse::Parser;
        let tokens = mac.tokens.clone();
        let mut inner = Scan {
            loops: self.loops,
            ..Scan::default()
        };
        if let Ok(args) = syn::punctuated::Punctuated::<syn::Expr, syn::Token![,]>::parse_terminated
            .parse2(tokens.clone())
        {
            args.iter().for_each(|arg| inner.visit_expr(arg));
        } else if let Ok(stmts) = syn::Block::parse_within.parse2(tokens.clone()) {
            stmts.iter().for_each(|stmt| inner.visit_stmt(stmt));
        } else {
            inner.tokens(tokens);
        }
        self.absorb(inner);
    }

    fn visit_expr_loop(&mut self, expr: &'ast syn::ExprLoop) {
        self.in_loop(&expr.body);
    }

    fn visit_expr_while(&mut self, expr: &'ast syn::ExprWhile) {
        self.visit_expr(&expr.cond);
        self.in_loop(&expr.body);
    }

    fn visit_expr_for_loop(&mut self, expr: &'ast syn::ExprForLoop) {
        self.visit_expr(&expr.expr);
        self.in_loop(&expr.body);
    }
}

/// The comma-separated arguments in `stream`, not counting a trailing comma.
fn top_level_args(stream: proc_macro2::TokenStream) -> usize {
    use proc_macro2::TokenTree;
    let trees: Vec<_> = stream.into_iter().collect();
    let comma = |tree: &TokenTree| matches!(tree, TokenTree::Punct(p) if p.as_char() == ',');
    match trees.last() {
        None => 0,
        Some(last) => trees.iter().filter(|tree| comma(tree)).count() + usize::from(!comma(last)),
    }
}

fn scan(file: &str, text: &str) -> Scan {
    let parsed = syn::parse_file(text).unwrap_or_else(|error| panic!("parse {file}: {error}"));
    let mut scan = Scan::default();
    scan.visit_file(&parsed);
    scan
}

/// The allowlist: file to reason. A row without a reason fails.
fn allowlist(text: &str) -> BTreeMap<String, String> {
    let mut rows = BTreeMap::new();
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (path, reason) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
        assert!(
            !reason.trim().is_empty(),
            "window_placement_allowlist.txt: `{path}` has no reason"
        );
        rows.insert(path.to_owned(), reason.trim().to_owned());
    }
    rows
}

/// The violations in `rust` (`(label, source)`) and `capabilities` (`(name, json)`).
fn violations(
    rust: &[(String, String)],
    capabilities: &[(String, String)],
    allowed: &BTreeMap<String, String>,
) -> Vec<String> {
    let mut found = Vec::new();
    for (file, text) in rust {
        let scan = scan(file, text);
        for (line, name) in scan.builder {
            found.push(format!(
                "{file}:{line}: a window builder calls `.{name}(`: open it unplaced and let placement::apply_placement place it"
            ));
        }
        if file == OWNER {
            for (line, name) in scan.timers {
                found.push(format!(
                    "{file}:{line}: `{name}` in {OWNER}: the monitor step runs on events, and its settle window is a deadline, not a timer"
                ));
            }
            continue;
        }
        for (line, name) in scan.monitors {
            if name == "run_monitor_step" && RUNNERS.contains(&file.as_str()) {
                continue;
            }
            found.push(format!(
                "{file}:{line}: `{name}` outside {OWNER}: read monitors through placement::read_monitors and react through the hook's one runner"
            ));
        }
        if allowed.contains_key(file) {
            continue;
        }
        for (line, name) in scan.setters {
            found.push(format!(
                "{file}:{line}: `{name}` outside {OWNER}: place windows through placement::apply_placement, or list a call that is not on a window in window_placement_allowlist.txt"
            ));
        }
    }
    for (name, json) in capabilities {
        for grant in GRANTS {
            if json.contains(&format!("\"{grant}\"")) {
                found.push(format!(
                    "capabilities/{name} grants {grant}: only placement.rs places windows"
                ));
            }
        }
    }
    found
}

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let mut entries: Vec<_> = fs::read_dir(dir)
        .unwrap_or_else(|error| panic!("read {}: {error}", dir.display()))
        .map(|entry| entry.expect("read entry").path())
        .collect();
    entries.sort();
    for path in entries {
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

fn tree_rust() -> Vec<(String, String)> {
    let mut paths = Vec::new();
    for root in source_roots() {
        rust_files(&root, &mut paths);
    }
    paths
        .into_iter()
        .map(|path| (source_label(&path), fs::read_to_string(&path).unwrap()))
        .collect()
}

fn tree_capabilities() -> Vec<(String, String)> {
    let dir = app_root().join("capabilities");
    let mut entries: Vec<_> = fs::read_dir(&dir)
        .unwrap_or_else(|error| panic!("read {}: {error}", dir.display()))
        .map(|entry| entry.expect("read entry").path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    entries.sort();
    entries
        .into_iter()
        .map(|path| {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            (name, fs::read_to_string(&path).unwrap())
        })
        .collect()
}

fn tree_allowlist() -> BTreeMap<String, String> {
    allowlist(&fs::read_to_string(resolve("tests/window_placement_allowlist.txt")).unwrap())
}

#[test]
fn only_placement_places_windows() {
    let rust = tree_rust();
    assert!(rust.len() > 100, "scanned only {} Rust files", rust.len());
    assert!(
        rust.iter().any(|(file, _)| file == OWNER),
        "{OWNER} is missing"
    );
    let found = violations(&rust, &tree_capabilities(), &tree_allowlist());
    assert!(found.is_empty(), "{}", found.join("\n"));
}

#[test]
fn every_allowlisted_file_still_calls_a_watched_name() {
    let app = app_root();
    for (file, reason) in tree_allowlist() {
        let path = [app.join("src").join(&file), app.join(&file)]
            .into_iter()
            .find(|path| path.is_file());
        let text = path.map(|path| fs::read_to_string(path).unwrap());
        let hits = text.map_or(0, |text| scan(&file, &text).setters.len());
        assert!(
            hits > 0,
            "{file} ({reason}) no longer calls a watched name: drop its row"
        );
    }
}

// --- the seeded cases ---------------------------------------------------------------------------

fn fixture(name: &str) -> String {
    let path = resolve(&format!("tests/fixtures/window_placement/{name}"));
    fs::read_to_string(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

/// The violations of the Rust fixture `name` scanned as `file`, with `allowed` listed.
fn seeded(file: &str, name: &str, allowed: &[&str]) -> Vec<String> {
    let allowed = allowed
        .iter()
        .map(|path| (path.to_string(), "seeded".to_owned()))
        .collect();
    violations(&[(file.to_owned(), fixture(name))], &[], &allowed)
}

#[test]
fn a_maximize_and_a_set_fullscreen_outside_placement_fail() {
    let found = seeded("commands/window.rs", "maximize_and_fullscreen.rs", &[]);
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found[0].contains("`maximize`"), "{found:?}");
    assert!(found[1].contains("`set_fullscreen`"), "{found:?}");
}

#[test]
fn a_capability_granting_set_position_fails() {
    let capabilities = [(
        "seeded.json".to_owned(),
        fixture("capability_set_position.json"),
    )];
    let found = violations(&[], &capabilities, &BTreeMap::new());
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].contains("allow-set-position"), "{found:?}");
}

#[test]
fn a_tar_set_size_passes_in_a_listed_file_and_fails_in_another() {
    let listed = "license/updates.rs";
    assert_eq!(
        seeded(listed, "tar_set_size.rs", &[listed]),
        Vec::<String>::new()
    );
    let found = seeded("license/other.rs", "tar_set_size.rs", &[listed]);
    assert_eq!(found.len(), 1, "{found:?}");
}

#[test]
fn iterator_position_is_not_a_builder() {
    assert_eq!(
        seeded("commands/list.rs", "iterator_position.rs", &[]),
        Vec::<String>::new()
    );
}

#[test]
fn a_builder_with_inner_size_fails() {
    let found = seeded("windows/moves.rs", "builder_inner_size.rs", &[]);
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].contains(".inner_size("), "{found:?}");
}

#[test]
fn a_builder_call_by_path_fails() {
    let found = seeded("windows/moves.rs", "builder_ufcs.rs", &[]);
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found[0].contains(".inner_size("), "{found:?}");
    assert!(found[1].contains(".position("), "{found:?}");
}

#[test]
fn a_builder_held_in_a_variable_fails() {
    let found = seeded("windows/moves.rs", "builder_held.rs", &[]);
    assert_eq!(found.len(), 3, "{found:?}");
    assert!(found[0].contains(".inner_size("), "{found:?}");
    assert!(found[1].contains(".maximized("), "{found:?}");
    assert!(found[2].contains(".fullscreen("), "{found:?}");
}

#[test]
fn a_two_argument_position_on_a_held_builder_fails() {
    let found = seeded("windows/moves.rs", "builder_position_held.rs", &[]);
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].contains(".position("), "{found:?}");
}

#[test]
fn calls_inside_macro_bodies_fail() {
    let found = seeded("windows/moves.rs", "macro_bodies.rs", &[]);
    assert_eq!(found.len(), 8, "{found:?}");
    for call in [
        ".inner_size(",
        ".position(",
        ".maximized(",
        "`set_size`",
        "`maximize`",
        "`available_monitors`",
        "`run_monitor_step`",
    ] {
        assert!(found.iter().any(|line| line.contains(call)), "{call}: {found:?}");
    }
    let sizes = found.iter().filter(|line| line.contains("`set_size`")).count();
    assert_eq!(sizes, 2, "{found:?}");
}

#[test]
fn a_timer_inside_a_macro_body_in_placement_fails() {
    let found = seeded(OWNER, "macro_timers.rs", &[]);
    assert_eq!(found.len(), 3, "{found:?}");
    assert!(found[0].contains("`interval`"), "{found:?}");
    assert!(found[1].contains("`thread::spawn`"), "{found:?}");
    assert!(found[2].contains("`sleep`"), "{found:?}");
}

#[test]
fn macro_bodies_without_watched_calls_pass() {
    assert_eq!(
        seeded("commands/list.rs", "macro_clean.rs", &[]),
        Vec::<String>::new()
    );
}

#[test]
fn apply_placements_own_calls_pass() {
    assert_eq!(
        seeded(OWNER, "apply_placement.rs", &[]),
        Vec::<String>::new()
    );
    let found = seeded("windows/moves.rs", "apply_placement.rs", &[]);
    assert_eq!(found.len(), 4, "the same calls elsewhere fail: {found:?}");
}

#[test]
fn an_allowlist_row_without_a_reason_fails() {
    let result = std::panic::catch_unwind(|| allowlist("license/updates.rs\n"));
    assert!(result.is_err(), "a row without a reason was accepted");
}

#[test]
fn available_monitors_outside_placement_fails_and_alone_in_placement_passes() {
    let found = seeded("windows/persist.rs", "available_monitors.rs", &[]);
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].contains("`available_monitors`"), "{found:?}");
    assert_eq!(
        seeded(OWNER, "available_monitors.rs", &[]),
        Vec::<String>::new()
    );
}

#[test]
fn read_monitors_outside_placement_passes() {
    assert_eq!(
        seeded("windows/persist.rs", "read_monitors.rs", &[]),
        Vec::<String>::new()
    );
}

#[test]
fn run_monitor_step_outside_placement_and_the_hook_fails() {
    let found = seeded("windows/moves.rs", "run_monitor_step.rs", &[]);
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].contains("`run_monitor_step`"), "{found:?}");
    assert_eq!(
        seeded("lib.rs", "run_monitor_step.rs", &[]),
        Vec::<String>::new()
    );
}

#[test]
fn a_timer_in_placement_fails() {
    let found = seeded(OWNER, "monitor_timers.rs", &[]);
    assert_eq!(found.len(), 3, "{found:?}");
    assert!(found[0].contains("`interval`"), "{found:?}");
    assert!(found[1].contains("`thread::spawn`"), "{found:?}");
    assert!(found[2].contains("`sleep`"), "{found:?}");
}

#[test]
fn the_settle_deadline_passes() {
    assert_eq!(
        seeded(OWNER, "settle_deadline.rs", &[]),
        Vec::<String>::new()
    );
}
