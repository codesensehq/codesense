// SPDX-License-Identifier: MIT
//! `windows.json` has one writer, and no window code copies a Layout.
//!
//! - **One writer.** Any literal or macro that can produce `windows.json`, in any case, is a
//!   violation, except in the writer's own name constants. A literal is any string, raw, byte,
//!   C string, char or byte char literal, in code or in a macro's tokens. Every macro is judged
//!   on each of its literals and on all of them joined (`concat!` by any path, nested or not,
//!   and `format!("{}{}", "windows", ".json")` alike), a `stringify!` on the tokens it spells,
//!   and an `include!`, `include_str!` or `include_bytes!` on the text of the file it names. A
//!   format macro (`format!`, `format_args!`, `write!`, the `print!` and `panic!` families and
//!   the log levels) is also judged with its literal arguments put in their placeholders, so
//!   `format!("{}.json", "windows")` and `format!("{s}.json", s = "windows")` count. A call of a
//!   `macro_rules!` defined in the same file is judged on its literals joined before and after
//!   each arm body's, and on that body with each `$` fragment bound, in order, to the call's
//!   literals and scanned like any macro's tokens, so `json_name!("windows")` with a body
//!   `concat!($s, ".json")` or `format!("{}.json", $s)` counts. The
//!   guard reads that file where rustc does: a literal is relative to the scanned file, and
//!   `env!("CARGO_MANIFEST_DIR")` in a `concat!` of literals is the scanned file's crate, one of
//!   the source roots' crates (never the nearest `Cargo.toml`). An include whose path it can't
//!   read, and any include in a `macro_rules!` body (rustc reads that one where the macro is
//!   called), is a violation.
//! - **Every production file is scanned.** A `#[path]` module, `cfg_attr` ones included, must
//!   load a `.rs` file under the source roots other than the writer, and from window code one
//!   under `windows/`. Test code is skipped only by its `cfg`: items under `cfg(test)` or
//!   `cfg(all(test, ..))`, `#[test]` functions, and files that only such items load (by `mod`
//!   or `include!`). A file's name never skips it.
//! - **The writer's exemption is narrow.** In `windows/persist.rs` the name may appear only in
//!   the private top-level constants of [`NAME_CONSTS`], and those may be used only inside the
//!   private writer fns of [`WRITER_FNS`], which may return only the types in
//!   [`WRITER_RETURNS`]. Neither may hold a nested item (`fn`, `impl`, `mod`, `macro_rules!`,
//!   `const`, `static` or any other), an item keyword in a macro's tokens, or a macro other than
//!   the `log::` ones, since each could hand the name out. So a `pub` constant, a re-export, a
//!   path fn or a format string that hands the name or a path built from it out of the writer
//!   fns is a violation.
//! - **The writer's module tree has its rules but not its exemption.** A file module of the
//!   writer (what a `mod` in it loads, by rustc's path rules, `#[path]` ones included, and what
//!   those load in turn) and any text the writer or such a module includes may not name
//!   `windows.json` or use a name constant by any path (`super::FILE_NAME`,
//!   `crate::windows::persist::FILE_NAME`, a `use` alias), not even in a fn named like a writer
//!   fn: the exemption is only in `windows/persist.rs`. Such a module, a journal say, may do
//!   anything else, and reaches `windows.json` only by calling the writer's fns.
//! - **No Layout copy.** Nothing under `windows/` names the Layout folder (`config/layouts`,
//!   owned by the Layout store): any literal, macro output or included word with a path segment
//!   `layouts` (any case, `\` read as `/`, so `./layouts`, `config//layouts` and
//!   `cfg/../layouts` count), whatever call it feeds: `join`, `push`, UFCS, a constant segment,
//!   a collected path.
//!
//! **Trust boundary.** This is a tripwire for honest code, not a barrier against a contributor
//! who sets out to hide a second writer: review covers that. Its rules are simple and
//! conservative, and a false positive is fixed at the site. What it still can't see:
//!
//! - a name built at runtime (from chars, bytes, a split, an env var or a file read) or put
//!   together from separate literals (`d.join("windows").with_extension("json")`, or
//!   `let stem = "windows";` then `format!("{stem}.json")`);
//! - a name substituted from a value that isn't a literal: a format argument or a macro
//!   argument that is a variable, a constant or another macro's output;
//! - what a writer fn hands out through an argument, a closure or a field of its return value,
//!   and what the sink it passes the path to does with it;
//! - code a macro expands to beyond its tokens: a proc macro or derive, or a `macro_rules!`
//!   defined in another file, whether its body names the constants (called in the writer file
//!   outside its writer fns) or joins its arguments into the name;
//! - a `log` module of the crate's own that shadows the `log` crate in the writer fns;
//! - a `cfg_attr` nested in another `cfg_attr`, and the includes of an included file, whose
//!   text is read but not parsed.
//!
//! Point `CODESENSE_GUARD_ROOT` at another checkout's `src-tauri` to run it there; the seeded
//! cases live under `tests/fixtures/window_persist/`.

// This guard skips test code by `cfg` alone, so it leaves the file-name helper unused.
#[allow(dead_code)]
mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};

use codesense_guards::guard_support;
use common::{names_test, rust_files};
use proc_macro2::{Span, TokenStream, TokenTree};
use syn::punctuated::Punctuated;
use syn::spanned::Spanned;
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

/// The only macros a writer fn or a name constant may call: `log::<level>!`.
const LOG_LEVELS: [&str; 5] = ["trace", "debug", "info", "warn", "error"];

/// The keywords that start an item, which a macro's tokens in a writer fn or a name constant
/// may not hold.
const ITEM_KEYWORDS: [&str; 13] = [
    "fn",
    "impl",
    "mod",
    "macro_rules",
    "const",
    "static",
    "trait",
    "struct",
    "enum",
    "union",
    "type",
    "use",
    "extern",
];

/// The macros whose first lone string literal is a format string.
const FORMAT_MACROS: [&str; 17] = [
    "format",
    "format_args",
    "write",
    "writeln",
    "print",
    "println",
    "eprint",
    "eprintln",
    "panic",
    "unreachable",
    "todo",
    "unimplemented",
    "trace",
    "debug",
    "info",
    "warn",
    "error",
];

/// What a value the guard can't read becomes in a placeholder, so no name is made up around it.
const UNKNOWN: &str = "\0";

/// The window code that may never name the Layout folder.
const WINDOWS_DIR: &str = "windows/";

/// Whether `text` names the file in any case: case-insensitive volumes open `Windows.json` as
/// the same file.
fn names_windows_file(text: &str) -> bool {
    text.to_ascii_lowercase().contains("windows.json")
}

/// Whether `text` has a path segment `layouts` (any case, `\` read as `/`). Empty and `.`
/// segments never match, so `./layouts`, `config//layouts` and `cfg/../layouts` count.
fn names_layout_folder(text: &str) -> bool {
    text.to_ascii_lowercase()
        .split(['/', '\\'])
        .any(|segment| segment == "layouts")
}

/// Whether an included file's `text` has a word, of path characters, that names the Layout
/// folder.
fn text_names_layout_folder(text: &str) -> bool {
    text.split(|c: char| !(c.is_alphanumeric() || "._-/\\".contains(c)))
        .any(names_layout_folder)
}

/// The value of a string, raw, byte, C string, char or byte char literal; `None` for a number
/// or a bool.
fn lit_text(lit: &syn::Lit) -> Option<String> {
    match lit {
        syn::Lit::Str(lit) => Some(lit.value()),
        syn::Lit::ByteStr(lit) => Some(String::from_utf8_lossy(&lit.value()).into_owned()),
        syn::Lit::CStr(lit) => Some(lit.value().to_string_lossy().into_owned()),
        syn::Lit::Char(lit) => Some(lit.value().to_string()),
        syn::Lit::Byte(lit) => Some(char::from(lit.value()).to_string()),
        _ => None,
    }
}

fn literal_text(token: &proc_macro2::Literal) -> Option<String> {
    lit_text(&syn::Lit::new(token.clone()))
}

/// Every literal in `stream`, groups and nested macros included, in order.
fn literal_tokens(stream: TokenStream) -> Vec<proc_macro2::Literal> {
    let mut out = vec![];
    for tree in stream {
        match tree {
            TokenTree::Group(group) => out.extend(literal_tokens(group.stream())),
            TokenTree::Literal(literal) => out.push(literal),
            TokenTree::Ident(_) | TokenTree::Punct(_) => {}
        }
    }
    out
}

/// Every literal in `stream`, groups and nested macros included, joined.
fn joined_literals(stream: TokenStream) -> String {
    literal_tokens(stream)
        .iter()
        .filter_map(literal_text)
        .collect()
}

fn is_comma(tree: &TokenTree) -> bool {
    matches!(tree, TokenTree::Punct(p) if p.as_char() == ',')
}

/// An argument's text when it is one literal, else [`UNKNOWN`].
fn argument(tokens: &[TokenTree]) -> String {
    match tokens {
        [TokenTree::Literal(literal)] => {
            literal_text(literal).unwrap_or_else(|| UNKNOWN.to_owned())
        }
        _ => UNKNOWN.to_owned(),
    }
}

/// What a format macro's tokens make: its format string, the first argument that is a lone
/// string literal, with each placeholder (`{}`, `{0}`, `{name}`) replaced by its argument.
/// `None` when the tokens hold no format string.
fn formatted(stream: &TokenStream) -> Option<String> {
    let trees: Vec<TokenTree> = stream.clone().into_iter().collect();
    let args: Vec<&[TokenTree]> = trees.split(is_comma).collect();
    let (at, template) = args.iter().enumerate().find_map(|(i, arg)| match *arg {
        [TokenTree::Literal(literal)] => match syn::Lit::new(literal.clone()) {
            syn::Lit::Str(template) => Some((i, template.value())),
            _ => None,
        },
        _ => None,
    })?;
    let mut positional = vec![];
    let mut named = BTreeMap::new();
    for arg in &args[at + 1..] {
        match *arg {
            [TokenTree::Ident(name), TokenTree::Punct(eq), value @ ..]
                if eq.as_char() == '=' && eq.spacing() == proc_macro2::Spacing::Alone =>
            {
                named.insert(name.to_string(), argument(value));
            }
            value => positional.push(argument(value)),
        }
    }
    let mut out = String::new();
    let mut next = 0;
    let mut chars = template.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '{' | '}' if chars.peek() == Some(&c) => {
                chars.next();
                out.push(c);
            }
            '{' => {
                let spec: String = chars.by_ref().take_while(|c| *c != '}').collect();
                let (arg, format) = spec.split_once(':').unwrap_or((spec.as_str(), ""));
                // A `.*` precision takes the next positional argument before the value.
                if format.contains(".*") {
                    next += 1;
                }
                let value = if arg.is_empty() {
                    next += 1;
                    positional.get(next - 1)
                } else if let Ok(index) = arg.parse::<usize>() {
                    positional.get(index)
                } else {
                    named.get(arg)
                };
                out.push_str(value.map_or(UNKNOWN, String::as_str));
            }
            c => out.push(c),
        }
    }
    Some(out)
}

/// The arm bodies of every `macro_rules!` a file defines, by name: as items, or in another
/// macro's tokens.
#[derive(Default)]
struct LocalMacros(BTreeMap<String, Vec<TokenStream>>);

/// Records the bodies of `arms`, each the group after a `=>`, as `name`'s.
fn define_rules(macros: &mut LocalMacros, name: String, arms: TokenStream) {
    let trees: Vec<TokenTree> = arms.into_iter().collect();
    let bodies = macros.0.entry(name).or_default();
    for arm in trees.windows(3) {
        if let [TokenTree::Punct(eq), TokenTree::Punct(gt), TokenTree::Group(body)] = arm {
            if eq.as_char() == '=' && gt.as_char() == '>' {
                bodies.push(body.stream());
            }
        }
    }
}

/// Records each `macro_rules! name { .. }` in `stream`, nested ones included.
fn nested_rules(macros: &mut LocalMacros, stream: TokenStream) {
    let trees: Vec<TokenTree> = stream.into_iter().collect();
    for (i, tree) in trees.iter().enumerate() {
        if let TokenTree::Group(group) = tree {
            nested_rules(macros, group.stream());
        }
        let window = &trees[i..trees.len().min(i + 4)];
        if let [rules, bang, TokenTree::Ident(name), TokenTree::Group(arms)] = window {
            if matches!(rules, TokenTree::Ident(rules) if rules == "macro_rules")
                && matches!(bang, TokenTree::Punct(bang) if bang.as_char() == '!')
            {
                define_rules(macros, name.to_string(), arms.stream());
            }
        }
    }
}

impl<'ast> Visit<'ast> for LocalMacros {
    fn visit_item_macro(&mut self, item: &'ast syn::ItemMacro) {
        if let Some(name) = item
            .ident
            .as_ref()
            .filter(|_| item.mac.path.is_ident("macro_rules"))
        {
            define_rules(self, name.to_string(), item.mac.tokens.clone());
        }
        visit::visit_item_macro(self, item);
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        nested_rules(self, mac.tokens.clone());
    }
}

/// `body` with each `$` fragment replaced by the call's literal in `args` it binds to, in
/// order of first use, or by an [`UNKNOWN`] one past them.
fn bind(body: TokenStream, args: &[proc_macro2::Literal], bound: &mut Vec<String>) -> TokenStream {
    let trees: Vec<TokenTree> = body.into_iter().collect();
    let mut out = vec![];
    let mut i = 0;
    while i < trees.len() {
        match (&trees[i], trees.get(i + 1)) {
            (TokenTree::Punct(dollar), Some(TokenTree::Ident(fragment)))
                if dollar.as_char() == '$' && fragment != "crate" =>
            {
                let fragment = fragment.to_string();
                let at = match bound.iter().position(|b| *b == fragment) {
                    Some(at) => at,
                    None => {
                        bound.push(fragment);
                        bound.len() - 1
                    }
                };
                let literal = args
                    .get(at)
                    .cloned()
                    .unwrap_or_else(|| proc_macro2::Literal::string(UNKNOWN));
                out.push(TokenTree::Literal(literal));
                i += 1;
            }
            (TokenTree::Group(group), _) => {
                let mut inner =
                    proc_macro2::Group::new(group.delimiter(), bind(group.stream(), args, bound));
                inner.set_span(group.span());
                out.push(TokenTree::Group(inner));
            }
            (tree, _) => out.push(tree.clone()),
        }
        i += 1;
    }
    out.into_iter().collect()
}

/// What a call with `call` tokens of a local `macro_rules!` arm with `body` may make: the
/// call's literals joined before and after the body's, and the body with its fragments bound.
fn expansion(body: &TokenStream, call: &TokenStream) -> ([String; 2], TokenStream) {
    let args = literal_tokens(call.clone());
    let theirs: String = args.iter().filter_map(literal_text).collect();
    let own = joined_literals(body.clone());
    let bound = bind(body.clone(), &args, &mut vec![]);
    ([format!("{theirs}{own}"), format!("{own}{theirs}")], bound)
}

/// `path` with `.` dropped and each `..` taken back, without touching the disk.
fn normal(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// The crate `dir` is in: the deepest of the known `crates` above it. A `Cargo.toml` that is
/// not one of them, such as a decoy beside a source, is never taken for the crate's.
fn crate_root<'a>(dir: &Path, crates: &'a [PathBuf]) -> Option<&'a Path> {
    let dir = normal(dir);
    crates
        .iter()
        .filter(|root| dir.starts_with(root))
        .max_by_key(|root| root.components().count())
        .map(PathBuf::as_path)
}

/// The file an include's argument names, for a source in `dir`: a literal relative to `dir`,
/// or a `concat!` of literals and `env!("CARGO_MANIFEST_DIR")`, which is `dir`'s crate among
/// `crates`. `None` for any other argument.
fn include_path(dir: &Path, crates: &[PathBuf], stream: &TokenStream) -> Option<PathBuf> {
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
                joined.push_str(&crate_root(dir, crates)?.to_string_lossy());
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

/// Whether `path` is `log::<level>`, the one macro a writer fn may call.
fn is_log_macro(path: &syn::Path) -> bool {
    let names: Vec<String> = path.segments.iter().map(|s| s.ident.to_string()).collect();
    let [log, level] = &names[..] else {
        return false;
    };
    log == "log" && LOG_LEVELS.contains(&level.as_str())
}

/// An item's attributes; none for an item kind `syn` doesn't name.
fn item_attrs(item: &syn::Item) -> &[syn::Attribute] {
    match item {
        syn::Item::Const(i) => &i.attrs,
        syn::Item::Enum(i) => &i.attrs,
        syn::Item::ExternCrate(i) => &i.attrs,
        syn::Item::Fn(i) => &i.attrs,
        syn::Item::ForeignMod(i) => &i.attrs,
        syn::Item::Impl(i) => &i.attrs,
        syn::Item::Macro(i) => &i.attrs,
        syn::Item::Mod(i) => &i.attrs,
        syn::Item::Static(i) => &i.attrs,
        syn::Item::Struct(i) => &i.attrs,
        syn::Item::Trait(i) => &i.attrs,
        syn::Item::TraitAlias(i) => &i.attrs,
        syn::Item::Type(i) => &i.attrs,
        syn::Item::Union(i) => &i.attrs,
        syn::Item::Use(i) => &i.attrs,
        _ => &[],
    }
}

/// The tree the scan walks.
#[derive(Default)]
struct Tree {
    /// The crate roots `env!("CARGO_MANIFEST_DIR")` may name.
    crates: Vec<PathBuf>,
    /// Every `.rs` file scanned, by its path, with its label.
    files: BTreeMap<PathBuf, String>,
    /// The writer and the files in its module tree, which get its rules.
    writer_tree: BTreeSet<PathBuf>,
}

/// A `mod name;` or an `include!` that loads another file.
struct Load {
    /// The file it is in, and its line there.
    from: PathBuf,
    line: usize,
    /// Where rustc may find the file. Every candidate is kept, since how `from` was itself
    /// loaded decides between some of them.
    to: Vec<PathBuf>,
    /// Whether only a test build loads it.
    test: bool,
    /// Where each of its `path` attributes may point, one list per attribute; an empty list
    /// for a value the guard can't read.
    named: Vec<Vec<PathBuf>>,
}

/// A folder a module's file modules load from; `stem` is the file's name when it may be a
/// non-`mod.rs` file, whose modules live in a folder of that name.
#[derive(Clone)]
struct ModDir {
    dir: PathBuf,
    stem: Option<String>,
}

/// The folder `dir`'s child modules load from by default.
fn mod_base(dir: &ModDir) -> PathBuf {
    match &dir.stem {
        Some(stem) => dir.dir.join(stem),
        None => dir.dir.clone(),
    }
}

/// The `path` attributes on a module, `#[path = ".."]` and `#[cfg_attr(.., path = "..")]`,
/// each with whether it always holds. `None` for a value the guard can't read.
fn module_paths(attrs: &[syn::Attribute]) -> Vec<(Option<String>, bool)> {
    let mut out = vec![];
    for attr in attrs {
        if attr.path().is_ident("path") {
            out.push((path_value(&attr.meta), true));
        } else if attr.path().is_ident("cfg_attr") {
            let Ok(args) =
                attr.parse_args_with(Punctuated::<syn::Meta, syn::Token![,]>::parse_terminated)
            else {
                continue;
            };
            for meta in args.iter().skip(1).filter(|m| m.path().is_ident("path")) {
                out.push((path_value(meta), false));
            }
        }
    }
    out
}

fn path_value(meta: &syn::Meta) -> Option<String> {
    let syn::Meta::NameValue(pair) = meta else {
        return None;
    };
    let syn::Expr::Lit(syn::ExprLit {
        lit: syn::Lit::Str(value),
        ..
    }) = &pair.value
    else {
        return None;
    };
    Some(value.value())
}

/// Collects a file's [`Load`]s.
struct Loads<'a> {
    from: &'a Path,
    dirs: Vec<ModDir>,
    test: bool,
    out: Vec<Load>,
}

impl<'ast> Visit<'ast> for Loads<'_> {
    fn visit_item(&mut self, item: &'ast syn::Item) {
        let outer = self.test;
        self.test |= names_test(item_attrs(item));
        visit::visit_item(self, item);
        self.test = outer;
    }

    fn visit_impl_item_fn(&mut self, f: &'ast syn::ImplItemFn) {
        let outer = self.test;
        self.test |= names_test(&f.attrs);
        visit::visit_impl_item_fn(self, f);
        self.test = outer;
    }

    fn visit_item_mod(&mut self, m: &'ast syn::ItemMod) {
        let paths = module_paths(&m.attrs);
        let name = m.ident.to_string();
        let Some((_, items)) = &m.content else {
            let always = paths.iter().any(|(_, always)| *always);
            let named: Vec<Vec<PathBuf>> = paths
                .iter()
                .map(|(path, _)| match path {
                    Some(path) => self.dirs.iter().map(|dir| dir.dir.join(path)).collect(),
                    None => vec![],
                })
                .collect();
            let mut to: Vec<PathBuf> = named.iter().flatten().cloned().collect();
            if !always {
                for dir in &self.dirs {
                    let base = mod_base(dir);
                    to.push(base.join(format!("{name}.rs")));
                    to.push(base.join(&name).join("mod.rs"));
                }
            }
            self.out.push(Load {
                from: self.from.to_path_buf(),
                line: m.ident.span().start().line,
                to,
                test: self.test,
                named,
            });
            return;
        };
        let inner = match paths.iter().find(|(_, always)| *always) {
            Some((Some(path), _)) => self
                .dirs
                .iter()
                .map(|dir| ModDir {
                    dir: dir.dir.join(path),
                    stem: None,
                })
                .collect(),
            _ => self
                .dirs
                .iter()
                .map(|dir| ModDir {
                    dir: mod_base(dir).join(&name),
                    stem: None,
                })
                .collect(),
        };
        let outer = std::mem::replace(&mut self.dirs, inner);
        for item in items {
            self.visit_item(item);
        }
        self.dirs = outer;
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        if !mac
            .path
            .segments
            .last()
            .is_some_and(|s| s.ident == "include")
        {
            return;
        }
        if let Ok(path) = syn::parse2::<syn::LitStr>(mac.tokens.clone()) {
            let dir = self.from.parent().unwrap_or(Path::new(""));
            self.out.push(Load {
                from: self.from.to_path_buf(),
                line: path.span().start().line,
                to: vec![dir.join(path.value())],
                test: self.test,
                named: vec![],
            });
        }
    }
}

/// Every file `file` (at `path`) loads, by rustc's rules for `mod` and `include!`.
fn loads(path: &Path, file: &syn::File) -> Vec<Load> {
    let dir = path.parent().unwrap_or(Path::new("")).to_path_buf();
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let mut dirs = vec![ModDir {
        dir: dir.clone(),
        stem: None,
    }];
    if !["mod.rs", "lib.rs", "main.rs"].contains(&&*name) {
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        dirs.push(ModDir {
            dir,
            stem: Some(stem.into_owned()),
        });
    }
    let mut loads = Loads {
        from: path,
        dirs,
        test: names_test(&file.attrs),
        out: vec![],
    };
    loads.visit_file(file);
    loads.out
}

/// The files only a test build loads: each is loaded, and every load of it is under a test
/// `cfg` or in another such file. A file nothing loads, such as a crate root, is scanned.
fn test_only(loads: &[Load], files: &BTreeMap<PathBuf, String>) -> BTreeSet<PathBuf> {
    let mut by_file: BTreeMap<PathBuf, Vec<&Load>> = BTreeMap::new();
    for load in loads {
        let targets: BTreeSet<PathBuf> = load
            .to
            .iter()
            .map(|to| normal(to))
            .filter(|to| files.contains_key(to))
            .collect();
        for target in targets {
            by_file.entry(target).or_default().push(load);
        }
    }
    let mut only = BTreeSet::new();
    loop {
        let before = only.len();
        for (file, by) in &by_file {
            if by
                .iter()
                .all(|load| load.test || only.contains(&normal(&load.from)))
            {
                only.insert(file.clone());
            }
        }
        if only.len() == before {
            return only;
        }
    }
}

/// The writer and every file it loads, by `mod` (every candidate rustc may pick) or
/// `include!`, and what those load in turn.
fn writer_tree(loads: &[Load], files: &BTreeMap<PathBuf, String>) -> BTreeSet<PathBuf> {
    let mut found: BTreeSet<PathBuf> = files
        .iter()
        .filter(|(_, label)| *label == WRITER)
        .map(|(path, _)| path.clone())
        .collect();
    loop {
        let more: BTreeSet<PathBuf> = loads
            .iter()
            .filter(|load| found.contains(&normal(&load.from)))
            .flat_map(|load| load.to.iter().map(|to| normal(to)))
            .filter(|to| files.contains_key(to) && !found.contains(to))
            .collect();
        if more.is_empty() {
            return found;
        }
        found.extend(more);
    }
}

/// What the production `#[path]` modules in `loads` (of the file `label`) load that the scan
/// can't vouch for: a file it doesn't scan, the writer a second time, or, from window code, a
/// file outside window code.
fn path_violations(label: &str, loads: &[Load], tree: &Tree) -> Vec<String> {
    let mut found = vec![];
    for load in loads.iter().filter(|load| !load.test) {
        for named in &load.named {
            let targets: Vec<&String> = named
                .iter()
                .filter_map(|to| tree.files.get(&normal(to)))
                .collect();
            let what = if targets.is_empty() {
                "a `path` attribute loads a file the guard doesn't scan"
            } else if targets.iter().any(|target| *target == WRITER) {
                "a `path` attribute loads the writer a second time"
            } else if label.starts_with(WINDOWS_DIR)
                && targets
                    .iter()
                    .any(|target| !target.starts_with(WINDOWS_DIR))
            {
                "a `path` attribute loads window code from outside `windows/`"
            } else {
                continue;
            };
            found.push(format!("{label}:{}: {what}", load.line));
        }
    }
    found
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
    /// The scanned file's folder, which an include's literal path is relative to.
    dir: Option<&'a Path>,
    /// The crate roots `env!("CARGO_MANIFEST_DIR")` may name.
    crates: &'a [PathBuf],
    /// Whether this file is the writer, whose name constants may name `windows.json`.
    writer: bool,
    /// Whether this file is the writer or in its module tree, where the name constants may be
    /// used only in the writer's writer fns.
    writer_tree: bool,
    /// The `macro_rules!` this file defines.
    local_macros: &'a LocalMacros,
    /// Whether the scan is in a local macro's body bound to a call's literals.
    expanding: bool,
    /// Whether this file is window code, which may never name the Layout folder.
    window_code: bool,
    context: Context,
    /// How deep in modules, impls, traits and blocks the scan is; 0 is the file's top level.
    depth: usize,
    /// Whether the scan is in a `macro_rules!` body.
    rules: bool,
    found: Vec<String>,
}

impl Scan<'_> {
    fn flag(&mut self, span: Span, what: String) {
        let line = span.start().line;
        self.found.push(format!("{}:{line}: {what}", self.label));
    }

    fn in_exemption(&self) -> bool {
        self.context != Context::Other
    }

    fn text(&mut self, span: Span, text: &str) {
        let exempt = self.writer && self.context == Context::NameConst;
        if !exempt && names_windows_file(text) {
            self.flag(span, format!("{text:?} names the windows file"));
        }
        if self.writer_tree && self.context != Context::WriterFn {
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
        if self.writer_tree
            && self.context != Context::WriterFn
            && NAME_CONSTS.iter().any(|n| ident == n)
        {
            self.flag(
                ident.span(),
                format!("`{ident}` is used outside the writer fns"),
            );
        }
    }

    /// A macro call: `name` is its path's last segment and `stream` its tokens.
    fn macro_call(&mut self, name: &str, span: Span, stream: &TokenStream) {
        let joined = joined_literals(stream.clone());
        self.text(span, &joined);
        if FORMAT_MACROS.contains(&name) {
            if let Some(text) = formatted(stream) {
                self.text(span, &text);
            }
        }
        // One level: a local macro called in a bound body is judged on its tokens alone.
        let local_macros = self.local_macros;
        for body in local_macros.0.get(name).into_iter().flatten() {
            if self.expanding {
                break;
            }
            let (joined, bound) = expansion(body, stream);
            for text in joined {
                self.text(span, &text);
            }
            let outer = std::mem::replace(&mut self.expanding, true);
            Scan::tokens(self, bound);
            self.expanding = outer;
        }
        match name {
            "stringify" => {
                let spelled = spelled(stream);
                self.text(span, &spelled);
            }
            "include" | "include_str" | "include_bytes" => Scan::read_include(self, span, stream),
            _ => {}
        }
    }

    fn read_include(&mut self, span: Span, stream: &TokenStream) {
        if self.rules {
            self.flag(
                span,
                "an include in a `macro_rules!` body is read where the macro is called".to_owned(),
            );
            return;
        }
        let Some(path) = self
            .dir
            .and_then(|dir| include_path(dir, self.crates, stream))
        else {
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
        if self.writer_tree {
            if let Some(name) = NAME_CONSTS.iter().find(|name| content.contains(*name)) {
                self.flag(
                    span,
                    format!("includes {}, which reaches `{name}`", path.display()),
                );
            }
        }
        if self.window_code && text_names_layout_folder(&content) {
            self.flag(
                span,
                format!("includes {}, which names the Layout folder", path.display()),
            );
        }
    }

    /// Visits `stream` as a `macro_rules!` body.
    fn rules_body(&mut self, stream: TokenStream) {
        let outer = std::mem::replace(&mut self.rules, true);
        self.tokens(stream);
        self.rules = outer;
    }

    /// A macro's tokens: each literal and ident, and each macro call and `macro_rules!` inside
    /// them.
    fn tokens(&mut self, stream: TokenStream) {
        let trees: Vec<TokenTree> = stream.into_iter().collect();
        let mut rules_at = None;
        for (i, tree) in trees.iter().enumerate() {
            match tree {
                TokenTree::Group(group) if rules_at == Some(i) => {
                    Scan::rules_body(self, group.stream())
                }
                TokenTree::Group(group) => self.tokens(group.stream()),
                TokenTree::Literal(literal) => {
                    if let Some(text) = literal_text(literal) {
                        self.text(literal.span(), &text);
                    }
                }
                TokenTree::Ident(ident) => {
                    self.ident(ident);
                    if Scan::in_exemption(self) && ITEM_KEYWORDS.iter().any(|k| ident == k) {
                        self.flag(
                            ident.span(),
                            format!("`{ident}` in a writer fn's macro can define an item"),
                        );
                    }
                    let bang =
                        matches!(trees.get(i + 1), Some(TokenTree::Punct(p)) if p.as_char() == '!');
                    if !bang {
                        continue;
                    }
                    if ident == "macro_rules" {
                        rules_at = Some(i + 3);
                    } else if let Some(TokenTree::Group(group)) = trees.get(i + 2) {
                        if Scan::in_exemption(self) {
                            self.flag(
                                ident.span(),
                                format!("`{ident}!` in a writer fn's macro can expand to anything"),
                            );
                        }
                        Scan::macro_call(self, &ident.to_string(), ident.span(), &group.stream());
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
        if Scan::in_exemption(self) {
            self.flag(
                item.span(),
                "an item in a writer fn or a name constant can carry the name out".to_owned(),
            );
        }
        if !names_test(item_attrs(item)) {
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
            visit::visit_item_fn(self, f);
            return;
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
        if let Some(text) = lit_text(lit) {
            self.text(lit.span(), &text);
        }
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        let last = mac.path.segments.last();
        let name = last.map(|s| s.ident.to_string()).unwrap_or_default();
        let span = last.map_or_else(Span::call_site, |s| s.ident.span());
        if Scan::in_exemption(self) && !is_log_macro(&mac.path) {
            self.flag(
                span,
                format!("`{name}!` in a writer fn or a name constant can expand to anything"),
            );
        }
        if mac.path.is_ident("macro_rules") {
            Scan::rules_body(self, mac.tokens.clone());
        } else {
            Scan::macro_call(self, &name, span, &mac.tokens);
            self.tokens(mac.tokens.clone());
        }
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
/// may, or that no window code may. `file` is where it is, for its includes and `#[path]`
/// modules, and `tree` what the scan walks.
fn violations_in(label: &str, src: &str, file: Option<&Path>, tree: &Tree) -> Vec<String> {
    let syntax = syn::parse_file(src).unwrap_or_else(|e| panic!("parse {label}: {e}"));
    if names_test(&syntax.attrs) {
        return vec![];
    }
    let mut local_macros = <LocalMacros as Default>::default();
    local_macros.visit_file(&syntax);
    let mut scan = Scan {
        label,
        dir: file.and_then(Path::parent),
        crates: &tree.crates,
        writer: label == WRITER,
        writer_tree: label == WRITER
            || file.is_some_and(|file| tree.writer_tree.contains(&normal(file))),
        local_macros: &local_macros,
        expanding: false,
        window_code: label.starts_with(WINDOWS_DIR),
        context: Context::Other,
        depth: 0,
        rules: false,
        found: vec![],
    };
    scan.visit_file(&syntax);
    if let Some(file) = file {
        scan.found
            .extend(path_violations(label, &loads(file, &syntax), tree));
    }
    scan.found.sort();
    scan.found.dedup();
    scan.found
}

fn violations(label: &str, src: &str) -> Vec<String> {
    violations_in(label, src, None, &<Tree as Default>::default())
}

#[test]
fn only_persist_writes_windows_json_and_no_window_code_names_a_layout_file() {
    let roots = guard_support::source_roots();
    let mut paths = vec![];
    for root in &roots {
        rust_files(root, &mut paths);
    }
    let mut tree = Tree {
        crates: roots
            .iter()
            .filter_map(|root| root.parent())
            .map(normal)
            .collect(),
        files: paths
            .iter()
            .map(|path| (normal(path), guard_support::source_label(path)))
            .collect(),
        writer_tree: BTreeSet::new(),
    };
    let sources: Vec<(PathBuf, String, String)> = tree
        .files
        .iter()
        .map(|(path, label)| {
            let src = std::fs::read_to_string(path).unwrap();
            (path.clone(), label.clone(), src)
        })
        .collect();
    let mut all = vec![];
    for (path, _, src) in &sources {
        // A file that doesn't parse alone (an `include!` fragment) loads nothing; it is still
        // judged below unless only test code loads it.
        if let Ok(syntax) = syn::parse_file(src) {
            all.extend(loads(path, &syntax));
        }
    }
    let tests = test_only(&all, &tree.files);
    tree.writer_tree = writer_tree(&all, &tree.files);
    let mut found = vec![];
    let mut saw_writer = false;
    for (path, label, src) in &sources {
        saw_writer |= label == WRITER;
        if !tests.contains(path) {
            found.extend(violations_in(label, src, Some(path.as_path()), &tree));
        }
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

/// The fixtures as a tree: the guard crate is the one known crate, and each seeded file has
/// the label its rows need.
fn fixture_tree() -> Tree {
    let dir = fixture_dir();
    let files = [
        ("persist_writer.rs", WRITER),
        ("second_writer.rs", "commands/other.rs"),
        ("layouts_join.rs", "windows/layout_copy.rs"),
    ];
    Tree {
        crates: vec![normal(Path::new(env!("CARGO_MANIFEST_DIR")))],
        files: files
            .into_iter()
            .map(|(name, label)| (normal(&dir.join(name)), label.to_owned()))
            .collect(),
        writer_tree: BTreeSet::new(),
    }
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
        // Every literal kind, and any macro's literals joined.
        r#"fn f() -> &'static str { concat!("windows", '.', "json") }"#,
        r#"fn f() -> String { format!("{}{}", "windows", ".json") }"#,
        r#"fn f() -> Vec<u8> { vec![b'w', b'i', b'n', b'd', b'o', b'w', b's', b'.', b'j', b's', b'o', b'n'] }"#,
        // Any case.
        r#"fn f() -> &'static str { "Windows.JSON" }"#,
        r#"fn f() -> &'static str { concat!("WINDOWS", ".json") }"#,
        // Literal arguments put in a format string's placeholders.
        r#"fn f() -> String { format!("{}.json", "windows") }"#,
        r#"fn f() -> String { format!("{stem}.json", stem = "windows") }"#,
        r#"fn f() -> String { format!("{1}{0}", ".json", "windows") }"#,
        r#"fn f() -> String { format!("{:.*}.json", 7, "windows") }"#,
        r#"fn f(o: &mut String) { let _ = std::fmt::Write::write_fmt(o, format_args!("{}.json", "windows")); }"#,
        r#"fn f(o: &mut String) { let _ = write!(o, "{}.json", "windows"); }"#,
        r#"fn f() { println!("{}.json", "windows"); }"#,
        r#"fn f() { log::warn!(target: "x", "{}.json", "windows"); }"#,
        // A same-file `macro_rules!` that joins its arguments with its body.
        r#"macro_rules! json_name { ($s:literal) => { concat!($s, ".json") }; } fn f() -> &'static str { json_name!("windows") }"#,
        r#"macro_rules! stem { ($s:literal) => { concat!("windows", $s) }; } fn f() -> &'static str { stem!(".json") }"#,
        r#"macro_rules! name { ($a:literal, $b:literal) => { concat!($a, ".", $b) }; } fn f() -> &'static str { name!("windows", "json") }"#,
        r#"fn f() -> String { macro_rules! named { ($s:expr) => { format!("{}.json", $s) }; } named!("windows") }"#,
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
        r#"fn f() -> &'static str { include!("included_name.txt") }"#,
        r#"fn f() -> &'static str { include_str!("missing.txt") }"#,
        r#"fn f() -> &'static str { include!("missing.rs") }"#,
        r#"fn f() -> &'static str { include_str!(concat!(env!("OUT_DIR"), "/x")) }"#,
        // A manifest-relative include is read, and caught when its file names it.
        r#"fn f() -> &'static str { include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/window_persist/included_name.txt")) }"#,
        // An include in a `macro_rules!` body is read where the macro is called, even when the
        // file beside the definition names neither.
        r#"macro_rules! m { () => { include_str!("layouts_join.rs") } }"#,
        r#"macro_rules! m { () => { include!("layouts_join.rs") } }"#,
        r#"macro_rules! faces { ($f:literal) => { include_bytes!(concat!("faces/", $f)) }; }"#,
        r#"wrap! { macro_rules! m { () => { include_str!("layouts_join.rs") } } }"#,
        // A `#[path]` module must load a file the guard scans, and never the writer again.
        r#"#[path = "../../persist_extra.txt"] mod extra;"#,
        r#"#[path = "nowhere/extra.rs"] mod extra;"#,
        r#"#[cfg_attr(unix, path = "missing.rs")] mod extra;"#,
        r#"#[path = "persist_writer.rs"] mod again;"#,
    ];
    let dir = fixture_dir();
    let tree = fixture_tree();
    for src in elsewhere {
        assert!(
            !violations_in("lib.rs", src, Some(dir.join("lib.rs").as_path()), &tree).is_empty(),
            "missed: {src}"
        );
    }
    // A file's name skips nothing: only its `cfg`, or what loads it, makes it test code.
    let writer = r#"fn f(d: &std::path::Path) { std::fs::write(d.join("windows.json"), b""); }"#;
    for label in [
        "windows/persist_tests.rs",
        "commands/tests.rs",
        "x/tests/x.rs",
    ] {
        assert!(!violations(label, writer).is_empty(), "missed in {label}");
    }
    // The writer's exemption: only private top-level name constants, used only by the private
    // writer fns, which return no path or string and hold no item and no macro but `log::`.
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
        // No nested item, in a writer fn or a name constant's initializer.
        format!("{name} fn read_bak() -> bool {{ impl S {{ pub fn path_in(d: &std::path::Path) -> std::path::PathBuf {{ d.join(FILE_NAME) }} }} true }}"),
        format!("{name} fn read_bak() -> bool {{ fn inner() -> &'static str {{ FILE_NAME }} !inner().is_empty() }}"),
        format!("{name} fn is_tmp(n: &str) -> bool {{ mod m {{}} n.is_empty() }}"),
        format!("{name} fn is_tmp(n: &str) -> bool {{ const N: &str = FILE_NAME; n == N }}"),
        format!("{name} fn is_tmp(n: &str) -> bool {{ static N: &str = FILE_NAME; n == N }}"),
        format!("{name} fn is_tmp() -> bool {{ macro_rules! leak {{ () => {{ FILE_NAME }} }} true }}"),
        r#"const FILE_NAME: &str = { #[macro_export] macro_rules! leak { () => { "windows.json" } } "windows.json" };"#.to_owned(),
        r#"const FILE_NAME: &str = { fn f() {} "windows.json" };"#.to_owned(),
        // No macro but `log::`, and no item keyword in a macro's tokens.
        format!("{name} fn is_tmp() -> bool {{ thread_local! {{ static N: &'static str = FILE_NAME; }} true }}"),
        format!("{name} fn is_tmp(n: &str) -> bool {{ log::warn!(\"{{}}\", {{ struct S; n }}); true }}"),
        format!("{name} fn is_tmp(n: &str) -> bool {{ log::warn!(\"{{}}\", format!(\"{{n}}\")); true }}"),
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
        r#"fn f() -> &'static str { concat!("lay", 'o', "uts") }"#,
        // Any spelling path joining normalises.
        r#"fn f(d: &std::path::Path) -> std::path::PathBuf { d.join("./layouts") }"#,
        r#"fn f(d: &std::path::Path) -> std::path::PathBuf { d.join("config//layouts") }"#,
        r#"fn f(d: &std::path::Path) -> std::path::PathBuf { d.join("config/./layouts") }"#,
        r#"fn f(d: &std::path::Path) -> std::path::PathBuf { d.join("cfg/../Layouts") }"#,
        r#"fn f(d: &std::path::Path) -> std::path::PathBuf { d.join(".\\LAYOUTS") }"#,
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
    // Window code may not include a file that names the Layout folder, nor load code from
    // outside `windows/`.
    let from_window_code = [
        r#"const T: &str = include_str!("layouts_join.rs");"#,
        r#"#[path = "second_writer.rs"] mod elsewhere;"#,
    ];
    for src in from_window_code {
        assert!(
            !violations_in(
                "windows/registry.rs",
                src,
                Some(dir.join("registry.rs").as_path()),
                &tree
            )
            .is_empty(),
            "missed in window code: {src}"
        );
    }
}

#[test]
fn a_decoy_cargo_toml_never_moves_the_manifest_dir() {
    // rustc's `CARGO_MANIFEST_DIR` is the crate's, whatever `Cargo.toml` sits beside a source.
    let base = std::env::temp_dir().join(format!("window-persist-decoy-{}", std::process::id()));
    let commands = base.join("src").join("commands");
    std::fs::create_dir_all(&commands).unwrap();
    std::fs::write(base.join("x.txt"), "windows.json").unwrap();
    std::fs::write(commands.join("Cargo.toml"), "[package]\nname = \"decoy\"\n").unwrap();
    std::fs::write(commands.join("x.txt"), "nothing to see").unwrap();
    let src = r#"const X: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/x.txt"));"#;
    let file = commands.join("other.rs");
    let known = Tree {
        crates: vec![normal(&base)],
        files: BTreeMap::new(),
        writer_tree: BTreeSet::new(),
    };
    let in_the_crate = violations_in("commands/other.rs", src, Some(file.as_path()), &known);
    let unknown = <Tree as Default>::default();
    let in_no_crate = violations_in("commands/other.rs", src, Some(file.as_path()), &unknown);
    std::fs::remove_dir_all(&base).unwrap();
    assert!(
        !in_the_crate.is_empty(),
        "the crate's own x.txt names the file"
    );
    assert!(
        !in_no_crate.is_empty(),
        "a source in no known crate has no manifest dir the guard can read"
    );
}

#[test]
fn the_writers_module_tree_gets_its_rules_without_its_exemption() {
    let base = std::env::temp_dir().join(format!("window-persist-tree-{}", std::process::id()));
    let src = base.join("src");
    let name = r#"const FILE_NAME: &str = "windows.json"; const BAK_NAME: &str = "windows.json.bak"; const TMP_PREFIXES: [&str; 1] = [".windows.json."];"#;
    let sources = [
        (
            "windows/persist.rs",
            format!("{name} mod journal; mod alias; mod by_crate; mod globbed; mod writer_fn; mod clean;"),
        ),
        // A child module may read its parent's private constants; the guard may not let it.
        (
            "windows/persist/journal.rs",
            "pub(crate) fn write_journal(d: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> { std::fs::write(d.join(super::FILE_NAME), bytes) }".to_owned(),
        ),
        (
            "windows/persist/alias.rs",
            "use super::BAK_NAME as NAME; pub(crate) fn bak(d: &std::path::Path) -> std::path::PathBuf { d.join(NAME) }".to_owned(),
        ),
        (
            "windows/persist/by_crate.rs",
            "pub(crate) fn tmp(n: &str) -> bool { crate::windows::persist::TMP_PREFIXES.iter().any(|p| n.starts_with(p)) }".to_owned(),
        ),
        (
            "windows/persist/globbed.rs",
            r#"use super::*; pub(crate) fn name() -> String { format!("{FILE_NAME}") }"#.to_owned(),
        ),
        // A writer fn's name grants nothing outside the writer.
        (
            "windows/persist/writer_fn.rs",
            "fn write_windows_file(d: &std::path::Path) -> bool { d.join(super::FILE_NAME).exists() }".to_owned(),
        ),
        // A module that names neither passes, and what it loads is in the tree too.
        (
            "windows/persist/clean.rs",
            r#"mod deep; pub(crate) fn journal_path(d: &std::path::Path) -> std::path::PathBuf { d.join("journal.log") }"#.to_owned(),
        ),
        (
            "windows/persist/clean/deep.rs",
            "pub(crate) fn len() -> usize { super::super::FILE_NAME.len() }".to_owned(),
        ),
    ];
    for (path, text) in &sources {
        let path = src.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
    }
    std::fs::write(
        src.join("windows/persist/body.in"),
        "fn write_journal(d: &std::path::Path) { let _ = std::fs::write(d.join(FILE_NAME), b\"\"); }",
    )
    .unwrap();
    let files: BTreeMap<PathBuf, String> = sources
        .iter()
        .map(|(path, _)| (normal(&src.join(path)), (*path).to_owned()))
        .collect();
    let mut all = vec![];
    for (path, text) in &sources {
        all.extend(loads(
            &normal(&src.join(path)),
            &syn::parse_file(text).unwrap(),
        ));
    }
    let tree = Tree {
        crates: vec![normal(&base)],
        writer_tree: writer_tree(&all, &files),
        files,
    };
    let found: BTreeMap<&str, Vec<String>> = sources
        .iter()
        .map(|(path, text)| {
            let file = src.join(path);
            (
                *path,
                violations_in(path, text, Some(file.as_path()), &tree),
            )
        })
        .collect();
    // Text the writer includes gets the rules too.
    let writer = src.join(WRITER);
    let included = violations_in(
        WRITER,
        &format!(r#"{name} include!("persist/body.in");"#),
        Some(writer.as_path()),
        &tree,
    );
    std::fs::remove_dir_all(&base).unwrap();
    for (path, found) in &found {
        let clean = ["windows/persist.rs", "windows/persist/clean.rs"].contains(path);
        assert_eq!(found.is_empty(), clean, "{path}: {found:?}");
    }
    assert!(
        !included.is_empty(),
        "an include whose text uses `FILE_NAME`"
    );
}

#[test]
fn only_files_that_test_code_loads_are_skipped() {
    let root = Path::new("/r");
    let sources = [
        (
            "lib.rs",
            r#"mod a; mod b_tests; #[cfg(test)] mod tests; #[cfg(test)] #[path = "c_tests.rs"] mod c;
               #[cfg(test)] mod t { include!("inc_tests.rs"); } fn f() { include!("prod_inc.rs"); }"#,
        ),
        (
            "a.rs",
            r#"#[cfg(test)] mod tests { #[path = "deep_tests.rs"] mod deep; } #[cfg(all(test, unix))] mod helpers;"#,
        ),
        ("a/tests/deep_tests.rs", ""),
        ("a/helpers.rs", ""),
        ("b_tests.rs", ""),
        ("tests/mod.rs", "mod nested;"),
        ("tests/nested.rs", ""),
        ("c_tests.rs", ""),
        ("inc_tests.rs", ""),
        ("prod_inc.rs", ""),
        ("orphan_tests.rs", ""),
    ];
    let files: BTreeMap<PathBuf, String> = sources
        .iter()
        .map(|(name, _)| (normal(&root.join(name)), (*name).to_owned()))
        .collect();
    let mut all = vec![];
    for (name, src) in sources {
        all.extend(loads(
            &normal(&root.join(name)),
            &syn::parse_file(src).unwrap(),
        ));
    }
    let only = test_only(&all, &files);
    let only: BTreeSet<&str> = files
        .iter()
        .filter(|(path, _)| only.contains(*path))
        .map(|(_, label)| label.as_str())
        .collect();
    assert_eq!(
        only,
        BTreeSet::from([
            "a/helpers.rs",
            "a/tests/deep_tests.rs",
            "c_tests.rs",
            "inc_tests.rs",
            "tests/mod.rs",
            "tests/nested.rs",
        ]),
        "b_tests.rs is loaded by production code, and nothing loads orphan_tests.rs"
    );
}

#[test]
fn test_code_and_other_folders_pass() {
    let writer = r#"fn f(d: &std::path::Path) { std::fs::write(d.join("windows.json"), b""); }"#;
    assert!(violations("x.rs", &format!("#[cfg(test)] mod tests {{ {writer} }}")).is_empty());
    assert!(violations("x.rs", r#"#[test] fn t() { let _ = "windows.json"; }"#).is_empty());
    let layouts = r#"fn f(d: &std::path::Path) { let _ = d.join("config/layouts"); }"#;
    assert!(
        violations("layouts/store.rs", layouts).is_empty(),
        "the Layout store's own folder is not window code"
    );
    let words = r#"fn f() { let _ = ("Saved layouts", "layout/", "layouts.json", "mylayouts"); log::info!(target: "windows", "layouts {}", 1); }"#;
    assert!(
        violations("windows/registry.rs", words).is_empty(),
        "a word that is not a `layouts` path segment passes in window code"
    );
    let joined = r#"fn f() { log::info!(target: "windows", "json read"); let _ = format!("{}/{}", "windows", "json"); }"#;
    assert!(
        violations("lib.rs", joined).is_empty(),
        "joined literals that never spell the name pass"
    );
    let substituted = r#"macro_rules! json_name { ($s:literal) => { concat!($s, ".json") }; }
        fn f(n: u32) -> [String; 3] { [format!("windows{}.json", n), format!("{}.json", "window"), json_name!("panes").to_owned()] }"#;
    assert!(
        violations("lib.rs", substituted).is_empty(),
        "a runtime value never completes the name, nor literals that substitute to another"
    );
    let cased =
        r#"fn f() -> bool { cfg!(target_os = "windows") && !"Windows JSON export".is_empty() }"#;
    assert!(
        violations("lib.rs", cased).is_empty(),
        "the word Windows alone passes"
    );
    let own_name =
        r#"pub const FILE_NAME: &str = "disconnect.log"; fn f() -> &'static str { FILE_NAME }"#;
    assert!(
        violations("commands/disconnect_log.rs", own_name).is_empty(),
        "a `FILE_NAME` outside the writer's module tree is another file's"
    );
    let rules = r#"macro_rules! label { ($x:expr) => { format!("pane-{}", $x) }; }"#;
    assert!(
        violations("lib.rs", rules).is_empty(),
        "a `macro_rules!` with no include passes"
    );
    let writer_fn = r#"const FILE_NAME: &str = "windows.json"; fn is_tmp(n: &str) -> bool { let check = |p: &str| n.starts_with(p); log::warn!(target: "windows", "{FILE_NAME} checked"); check(FILE_NAME) }"#;
    assert!(
        violations(WRITER, writer_fn).is_empty(),
        "a writer fn with a closure and a `log::` call passes"
    );
    let dir = fixture_dir();
    let tree = fixture_tree();
    let lib = dir.join("lib.rs");
    let manifest = r#"const T: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/window_persist/layouts_join.rs"));"#;
    assert!(
        violations_in("lib.rs", manifest, Some(lib.as_path()), &tree).is_empty(),
        "a manifest-relative include the guard can read passes when its file names neither"
    );
    for src in [
        r#"const T: &str = include_str!("layouts_join.rs");"#,
        r#"mod caps { include!("layouts_join.rs"); }"#,
    ] {
        assert!(
            violations_in("lib.rs", src, Some(lib.as_path()), &tree).is_empty(),
            "an included file that names neither passes outside window code: {src}"
        );
    }
    for src in [
        r#"#[path = "second_writer.rs"] mod elsewhere;"#,
        r#"#[cfg_attr(unix, path = "second_writer.rs")] mod elsewhere;"#,
        r#"#[cfg(test)] #[path = "../../x.txt"] mod t;"#,
    ] {
        assert!(
            violations_in("lib.rs", src, Some(lib.as_path()), &tree).is_empty(),
            "a `path` module the guard scans, or a test one, passes: {src}"
        );
    }
    let window_path = r#"#[path = "layouts_join.rs"] mod layout_copy;"#;
    assert!(
        violations_in(
            "windows/registry.rs",
            window_path,
            Some(dir.join("registry.rs").as_path()),
            &tree
        )
        .is_empty(),
        "window code may load window code by `path`"
    );
}
