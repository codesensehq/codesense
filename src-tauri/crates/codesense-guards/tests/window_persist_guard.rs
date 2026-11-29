// SPDX-License-Identifier: MIT
//! `windows.json` has one writer, and no window code copies a Layout.
//!
//! - **One writer.** Any literal or macro that can produce `windows.json` is a violation,
//!   except in the writer's own name constants. A literal is a string, raw, byte or C string,
//!   in code or in any macro's tokens; a macro is a `concat!` (any path, nested ones
//!   included) whose literals join into the name, a `stringify!` whose tokens spell it, or an
//!   `include_str!` or `include_bytes!` whose file names it (or whose path the guard can't
//!   read: it reads a literal, or a `concat!` of literals and `env!("CARGO_MANIFEST_DIR")`).
//! - **The writer's exemption is narrow.** In `windows/persist.rs` the name may appear only in
//!   the private top-level constants of [`NAME_CONSTS`], and those may be used only inside the
//!   private writer fns of [`WRITER_FNS`], which may return only the types in
//!   [`WRITER_RETURNS`]. So a `pub` constant, a re-export, a path fn or a format string that
//!   hands the name or a path built from it out of the writer fns is a violation.
//! - **No Layout copy.** Nothing under `windows/` names the Layout folder (`config/layouts`,
//!   owned by the Layout store): any literal or macro output holding `config/layouts` or
//!   `layouts/`, or equal to `layouts` (any case), whatever call it feeds: `join`, `push`, UFCS,
//!   a constant segment, a collected path.
//!
//! What it still can't see: a name built at runtime (from chars, bytes, a split or an env
//! var), a `concat!` mixing literals with a nested `stringify!`, an include whose path a
//! `macro_rules!` template builds from `$` metavariables, what a writer fn hands out
//! through an argument, a closure, a static or a field of its return value, and what the sink
//! a writer fn passes the path to does with it. It is a tripwire for slips, not a proof. Test
//! code is skipped: items under `cfg(test)` or `cfg(all(test, ..))`, `#[test]` functions, and
//! files only tests include. Point `CODESENSE_GUARD_ROOT` at another checkout's `src-tauri`
//! to run it there; the seeded cases live under `tests/fixtures/window_persist/`.

mod common;

use std::path::{Path, PathBuf};

use codesense_guards::guard_support;
use common::{is_test_file, names_test, rust_files};
use proc_macro2::{Span, TokenStream, TokenTree};
use syn::visit::{self, Visit};

/// The one writer of `windows.json`.
const WRITER: &str = "windows/persist.rs";

/// The writer's private top-level constants that hold the file's names.
const NAME_CONSTS: [&str; 3] = ["FILE_NAME", "BAK_NAME", "TMP_PREFIXES"];

/// The writer's private top-level fns that may use [`NAME_CONSTS`].
const WRITER_FNS: [&str; 4] = [
    "read_windows_file",
    "read_bak",
    "write_windows_file",
    "is_tmp",
];

/// The only names a writer fn's return type may use: none of them is a path or a string.
const WRITER_RETURNS: [&str; 6] = ["std", "io", "Result", "bool", "WindowsFile", "ReadSource"];

/// The window code that may never name the Layout folder.
const WINDOWS_DIR: &str = "windows/";

fn names_windows_file(text: &str) -> bool {
    text.contains("windows.json")
}

fn names_layout_folder(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    text.contains("config/layouts")
        || text.contains("layouts/")
        || text.contains("layouts\\")
        || text.trim_matches(|c| c == '/' || c == '\\') == "layouts"
}

/// The value of a string, raw, byte or C string literal; `None` for any other literal.
fn literal_text(token: &proc_macro2::Literal) -> Option<String> {
    match syn::parse_str::<syn::Lit>(&token.to_string()).ok()? {
        syn::Lit::Str(lit) => Some(lit.value()),
        syn::Lit::ByteStr(lit) => Some(String::from_utf8_lossy(&lit.value()).into_owned()),
        syn::Lit::CStr(lit) => Some(lit.value().to_string_lossy().into_owned()),
        _ => None,
    }
}

/// Every string-like literal in `stream`, groups and nested macros included, joined.
fn joined_literals(stream: TokenStream) -> String {
    let mut out = String::new();
    for tree in stream {
        match tree {
            TokenTree::Group(group) => out.push_str(&joined_literals(group.stream())),
            TokenTree::Literal(literal) => out.extend(literal_text(&literal)),
            TokenTree::Ident(_) | TokenTree::Punct(_) => {}
        }
    }
    out
}

/// Whether `stream` is a `macro_rules!` template's: it holds a `$` metavariable.
fn is_template(stream: &TokenStream) -> bool {
    stream.clone().into_iter().any(|tree| match tree {
        TokenTree::Punct(punct) => punct.as_char() == '$',
        TokenTree::Group(group) => is_template(&group.stream()),
        TokenTree::Ident(_) | TokenTree::Literal(_) => false,
    })
}

/// The file an include's argument names, for a source in `dir`: a literal relative to `dir`,
/// or a `concat!` of literals and `env!("CARGO_MANIFEST_DIR")`, which is the nearest folder
/// above `dir` holding a `Cargo.toml`. `None` for any other argument.
fn include_path(dir: &Path, stream: &TokenStream) -> Option<PathBuf> {
    if let Ok(path) = syn::parse2::<syn::LitStr>(stream.clone()) {
        return Some(dir.join(path.value()));
    }
    let trees: Vec<TokenTree> = stream.clone().into_iter().collect();
    let [TokenTree::Ident(name), TokenTree::Punct(bang), TokenTree::Group(args)] = &trees[..]
    else {
        return None;
    };
    if name != "concat" || bang.as_char() != '!' {
        return None;
    }
    let args: Vec<TokenTree> = args.stream().into_iter().collect();
    let mut joined = String::new();
    for part in args.split(|tree| matches!(tree, TokenTree::Punct(p) if p.as_char() == ',')) {
        match part {
            [] => {}
            [TokenTree::Literal(literal)] => joined.push_str(&literal_text(literal)?),
            [TokenTree::Ident(env), TokenTree::Punct(bang), TokenTree::Group(var)]
                if env == "env"
                    && bang.as_char() == '!'
                    && var.stream().to_string() == "\"CARGO_MANIFEST_DIR\"" =>
            {
                let manifest = dir.ancestors().find(|d| d.join("Cargo.toml").is_file())?;
                joined.push_str(&manifest.to_string_lossy());
            }
            _ => return None,
        }
    }
    Some(PathBuf::from(joined))
}

/// What `stringify!` makes of `stream`, without the spaces it may put between tokens.
fn spelled(stream: &TokenStream) -> String {
    stream.to_string().split_whitespace().collect()
}

/// Where the scan is in the writer file.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Context {
    Other,
    /// The initializer of one of [`NAME_CONSTS`], declared private at the top level.
    NameConst,
    /// The body of one of [`WRITER_FNS`].
    WriterFn,
}

struct Scan<'a> {
    label: &'a str,
    /// The scanned file's folder, which an `include_str!` path is relative to.
    dir: Option<&'a Path>,
    /// Whether this file is the writer, whose name constants may name `windows.json`.
    writer: bool,
    /// Whether this file is window code, which may never name the Layout folder.
    window_code: bool,
    context: Context,
    /// How deep in modules, impls, traits and blocks the scan is; 0 is the file's top level.
    depth: usize,
    found: Vec<String>,
}

impl Scan<'_> {
    fn flag(&mut self, span: Span, what: String) {
        let line = span.start().line;
        self.found.push(format!("{}:{line}: {what}", self.label));
    }

    fn text(&mut self, span: Span, text: &str) {
        let exempt = self.writer && self.context == Context::NameConst;
        if !exempt && names_windows_file(text) {
            self.flag(span, format!("{text:?} names the windows file"));
        }
        if self.writer && self.context != Context::WriterFn {
            if let Some(name) = NAME_CONSTS.iter().find(|name| text.contains(*name)) {
                self.flag(
                    span,
                    format!("{text:?} reaches `{name}` outside the writer fns"),
                );
            }
        }
        if self.window_code && names_layout_folder(text) {
            self.flag(span, format!("{text:?} names the Layout folder"));
        }
    }

    fn ident(&mut self, ident: &proc_macro2::Ident) {
        if self.writer
            && self.context != Context::WriterFn
            && NAME_CONSTS.iter().any(|n| ident == n)
        {
            self.flag(
                ident.span(),
                format!("`{ident}` is used outside the writer fns"),
            );
        }
    }

    /// A macro that can make a name out of more than one literal: `name` is its path's last
    /// segment and `stream` its tokens.
    fn special_macro(&mut self, name: &str, span: Span, stream: &TokenStream) {
        match name {
            "concat" => {
                let joined = joined_literals(stream.clone());
                self.text(span, &joined);
            }
            "stringify" => {
                let spelled = spelled(stream);
                self.text(span, &spelled);
            }
            "include_str" | "include_bytes" => self.include(span, stream),
            _ => {}
        }
    }

    fn include(&mut self, span: Span, stream: &TokenStream) {
        if is_template(stream) {
            return;
        }
        let Some(path) = self.dir.and_then(|dir| include_path(dir, stream)) else {
            self.flag(span, "includes a path the guard can't read".to_owned());
            return;
        };
        let Ok(bytes) = std::fs::read(&path) else {
            self.flag(
                span,
                format!("includes {}, which the guard can't read", path.display()),
            );
            return;
        };
        let content = String::from_utf8_lossy(&bytes);
        if names_windows_file(&content) {
            self.flag(
                span,
                format!("includes {}, which names the windows file", path.display()),
            );
        }
        if self.window_code && names_layout_folder(&content) {
            self.flag(
                span,
                format!("includes {}, which names the Layout folder", path.display()),
            );
        }
    }

    /// A macro's tokens: each literal and ident, and each macro call inside them.
    fn tokens(&mut self, stream: TokenStream) {
        let trees: Vec<TokenTree> = stream.into_iter().collect();
        for (i, tree) in trees.iter().enumerate() {
            match tree {
                TokenTree::Group(group) => self.tokens(group.stream()),
                TokenTree::Literal(literal) => {
                    if let Some(text) = literal_text(literal) {
                        self.text(literal.span(), &text);
                    }
                }
                TokenTree::Ident(ident) => {
                    self.ident(ident);
                    let bang =
                        matches!(trees.get(i + 1), Some(TokenTree::Punct(p)) if p.as_char() == '!');
                    if let (true, Some(TokenTree::Group(group))) = (bang, trees.get(i + 2)) {
                        self.special_macro(&ident.to_string(), ident.span(), &group.stream());
                    }
                }
                TokenTree::Punct(_) => {}
            }
        }
    }

    /// Visits `f` with `context`, then restores the one before.
    fn within(&mut self, context: Context, f: impl FnOnce(&mut Self)) {
        let before = self.context;
        self.context = context;
        f(self);
        self.context = before;
    }

    fn deeper(&mut self, f: impl FnOnce(&mut Self)) {
        self.depth += 1;
        f(self);
        self.depth -= 1;
    }

    /// A const or static: one of [`NAME_CONSTS`] in the writer must stay private at the top
    /// level, and only its initializer may name the file.
    fn constant(
        &mut self,
        vis: &syn::Visibility,
        ident: &syn::Ident,
        ty: &syn::Type,
        expr: &syn::Expr,
    ) {
        let name_const = self.writer && NAME_CONSTS.iter().any(|n| ident == n);
        let private = matches!(vis, syn::Visibility::Inherited) && self.depth == 0;
        if name_const && !private {
            self.flag(
                ident.span(),
                format!("`{ident}` must stay a private top-level constant"),
            );
        }
        let context = if name_const && private {
            Context::NameConst
        } else {
            Context::Other
        };
        self.within(context, |scan| {
            scan.visit_type(ty);
            scan.visit_expr(expr);
        });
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

    fn visit_item_mod(&mut self, m: &'ast syn::ItemMod) {
        self.deeper(|scan| visit::visit_item_mod(scan, m));
    }

    fn visit_item_impl(&mut self, i: &'ast syn::ItemImpl) {
        self.deeper(|scan| visit::visit_item_impl(scan, i));
    }

    fn visit_item_trait(&mut self, t: &'ast syn::ItemTrait) {
        self.deeper(|scan| visit::visit_item_trait(scan, t));
    }

    fn visit_block(&mut self, b: &'ast syn::Block) {
        self.deeper(|scan| visit::visit_block(scan, b));
    }

    fn visit_item_const(&mut self, c: &'ast syn::ItemConst) {
        self.constant(&c.vis, &c.ident, &c.ty, &c.expr);
    }

    fn visit_item_static(&mut self, s: &'ast syn::ItemStatic) {
        self.constant(&s.vis, &s.ident, &s.ty, &s.expr);
    }

    fn visit_item_fn(&mut self, f: &'ast syn::ItemFn) {
        let ident = &f.sig.ident;
        if !(self.writer && WRITER_FNS.iter().any(|n| ident == n)) {
            return visit::visit_item_fn(self, f);
        }
        if !matches!(f.vis, syn::Visibility::Inherited) || self.depth != 0 {
            self.flag(
                ident.span(),
                format!("writer fn `{ident}` must stay a private top-level fn"),
            );
        }
        if let syn::ReturnType::Type(_, ty) = &f.sig.output {
            let mut names = Idents::default();
            names.visit_type(ty);
            if let Some(name) = names
                .0
                .iter()
                .find(|n| !WRITER_RETURNS.contains(&n.as_str()))
            {
                self.flag(
                    ident.span(),
                    format!("writer fn `{ident}` returns `{name}`, which could carry the name out"),
                );
            }
        }
        self.within(Context::WriterFn, |scan| visit::visit_item_fn(scan, f));
    }

    fn visit_ident(&mut self, ident: &'ast proc_macro2::Ident) {
        self.ident(ident);
    }

    fn visit_lit(&mut self, lit: &'ast syn::Lit) {
        let text = match lit {
            syn::Lit::Str(lit) => lit.value(),
            syn::Lit::ByteStr(lit) => String::from_utf8_lossy(&lit.value()).into_owned(),
            syn::Lit::CStr(lit) => lit.value().to_string_lossy().into_owned(),
            _ => return,
        };
        self.text(lit.span(), &text);
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        if let Some(last) = mac.path.segments.last() {
            self.special_macro(&last.ident.to_string(), last.ident.span(), &mac.tokens);
        }
        self.tokens(mac.tokens.clone());
        visit::visit_macro(self, mac);
    }
}

/// Every ident in a type.
#[derive(Default)]
struct Idents(Vec<String>);

impl<'ast> Visit<'ast> for Idents {
    fn visit_ident(&mut self, ident: &'ast proc_macro2::Ident) {
        self.0.push(ident.to_string());
    }
}

/// What `src`, scanned as `label` (relative to its source root), does that only the writer
/// may, or that no window code may. `dir` is the file's folder, for `include_str!`.
fn violations_in(label: &str, src: &str, dir: Option<&Path>) -> Vec<String> {
    if is_test_file(label) {
        return vec![];
    }
    let file = syn::parse_file(src).unwrap_or_else(|e| panic!("parse {label}: {e}"));
    if names_test(&file.attrs) {
        return vec![];
    }
    let mut scan = Scan {
        label,
        dir,
        writer: label == WRITER,
        window_code: label.starts_with(WINDOWS_DIR),
        context: Context::Other,
        depth: 0,
        found: vec![],
    };
    scan.visit_file(&file);
    scan.found.sort();
    scan.found.dedup();
    scan.found
}

fn violations(label: &str, src: &str) -> Vec<String> {
    violations_in(label, src, None)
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
        found.extend(violations_in(&label, &src, file.parent()));
    }
    assert!(saw_writer, "{WRITER} is where the guard expects the writer");
    assert!(
        found.is_empty(),
        "only {WRITER}'s writer fns name windows.json, and no window code names the Layout \
         folder:\n{}",
        found.join("\n")
    );
}

fn fixture_dir() -> PathBuf {
    guard_support::resolve("tests/fixtures/window_persist")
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
    let found = violations(WRITER, &fixture("persist_writer.rs"));
    assert!(found.is_empty(), "{found:?}");
}

#[test]
fn planted_forms_are_caught() {
    let elsewhere = [
        r#"const F: &str = "windows.json.bak";"#,
        r#"fn f() -> String { format!("{}/windows.json", "d") }"#,
        r#"fn f() -> &'static str { concat!("windows", ".json") }"#,
        r#"#[cfg(not(test))] fn f() { let _ = "windows.json"; }"#,
        r#"#[cfg(any(test, feature = "x"))] fn f() { let _ = "windows.json"; }"#,
        // A `concat!` by any path, nested, or inside another macro.
        r#"fn f() -> &'static str { std::concat!("windows", ".json") }"#,
        r#"fn f() -> &'static str { core::concat!("windows", ".json") }"#,
        r#"fn f() -> &'static str { concat!("windows", concat!(".js", "on")) }"#,
        r#"fn f() -> Vec<&'static str> { vec![concat!("windows", ".json")] }"#,
        // Byte, C and raw strings, in code and in a macro's tokens.
        r#"fn f() -> &'static [u8] { b"windows.json" }"#,
        r#"fn f() -> &'static std::ffi::CStr { c"windows.json" }"#,
        r##"fn f() -> &'static str { r#"windows.json"# }"##,
        r#"fn f() -> Vec<u8> { vec![0; b"windows.json".len()] }"#,
        // Tokens that spell it.
        r#"fn f() -> &'static str { stringify!(windows.json) }"#,
        // An included file that names it, or a path the guard can't read.
        r#"fn f() -> &'static str { include_str!("included_name.txt") }"#,
        r#"fn f() -> &'static [u8] { include_bytes!("included_name.txt") }"#,
        r#"fn f() -> &'static str { include_str!("missing.txt") }"#,
        r#"fn f() -> &'static str { include_str!(concat!(env!("OUT_DIR"), "/x")) }"#,
        // A manifest-relative include is read, and caught when its file names it.
        r#"fn f() -> &'static str { include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/window_persist/included_name.txt")) }"#,
    ];
    let dir = fixture_dir();
    for src in elsewhere {
        assert!(
            !violations_in("lib.rs", src, Some(&dir)).is_empty(),
            "missed: {src}"
        );
    }
    // The writer's exemption: only private top-level name constants, used only by the private
    // writer fns, which return no path or string.
    let name = r#"const FILE_NAME: &str = "windows.json";"#;
    let in_the_writer = [
        r#"pub const FILE_NAME: &str = "windows.json";"#.to_owned(),
        r#"pub(crate) const FILE_NAME: &str = "windows.json";"#.to_owned(),
        r#"pub(super) static BAK_NAME: &str = "windows.json.bak";"#.to_owned(),
        r#"const OTHER: &str = "windows.json";"#.to_owned(),
        r#"mod inner { const FILE_NAME: &str = "windows.json"; }"#.to_owned(),
        r#"fn write_windows_file() -> bool { let _ = "windows.json"; true }"#.to_owned(),
        format!("{name} pub fn windows_path(d: &std::path::Path) -> std::path::PathBuf {{ std::path::Path::join(d, FILE_NAME) }}"),
        format!("{name} pub use self::FILE_NAME as NAME;"),
        format!("{name} const ALIAS: &str = FILE_NAME;"),
        format!(r#"{name} pub fn name() -> String {{ format!("{{FILE_NAME}}") }}"#),
        format!("{name} pub fn name() -> String {{ format!(\"{{}}\", FILE_NAME) }}"),
        format!("{name} pub(crate) fn write_windows_file() -> bool {{ !FILE_NAME.is_empty() }}"),
        format!("{name} fn write_windows_file(d: &std::path::Path) -> std::path::PathBuf {{ d.join(FILE_NAME) }}"),
        format!("{name} fn read_bak() -> &'static str {{ FILE_NAME }}"),
        format!("{name} impl S {{ fn read_bak(&self) -> bool {{ !FILE_NAME.is_empty() }} }}"),
    ];
    for src in &in_the_writer {
        assert!(
            !violations(WRITER, src).is_empty(),
            "missed in the writer: {src}"
        );
    }
    let window_code = [
        r#"fn f(d: &std::path::Path) { let _ = d.join("config/layouts/a.json"); }"#,
        r#"fn f(d: &mut std::path::PathBuf) { d.push("layouts"); }"#,
        r#"fn f() -> String { format!("{}/layouts/{}", "a", "b") }"#,
        r#"fn f() -> &'static str { concat!("config/", "layouts") }"#,
        // Any call shape: UFCS, a constant segment, a collected path, a joined macro.
        r#"fn f(d: &std::path::Path) -> std::path::PathBuf { std::path::Path::join(d, "layouts") }"#,
        r#"fn f(p: &mut std::path::PathBuf) { std::path::PathBuf::push(p, "Layouts") }"#,
        r#"const L: &str = "layouts"; fn f(d: &std::path::Path) -> std::path::PathBuf { d.join(L) }"#,
        r#"fn f() -> std::path::PathBuf { ["config", "layouts"].iter().collect() }"#,
        r#"fn f(d: &std::path::Path) -> std::path::PathBuf { d.join("config").join(concat!("lay", "outs")) }"#,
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
    let template =
        r#"macro_rules! faces { ($f:literal) => { include_bytes!(concat!("faces/", $f)) }; }"#;
    assert!(
        violations("lib.rs", template).is_empty(),
        "a template's include path is built where it is called"
    );
    let manifest = r#"const T: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/window_persist/layouts_join.rs"));"#;
    assert!(
        violations_in("lib.rs", manifest, Some(&fixture_dir())).is_empty(),
        "a manifest-relative include the guard can read passes when its file names neither"
    );
    let plain = r#"const T: &str = include_str!("layouts_join.rs");"#;
    assert!(
        violations_in("lib.rs", plain, Some(&fixture_dir())).is_empty(),
        "an included file that names neither passes outside window code"
    );
}
