// SPDX-License-Identifier: MIT
//! The app crate has one env lock: `ENV_LOCK`, taken through
//! `content_engine::test_support::env_guard()`.
//!
//! The env is process-wide and the app's tests run as threads of one process, so a test that
//! moves `HOME` under some other lock still races every test under `env_guard()`. The scan reads
//! all of the app's `src/` in two passes, with comments and the insides of string and char
//! literals blanked first:
//!
//! 1. **Index the locks.** Every `static` unit lock (`Mutex<()>`, `RwLock<()>`,
//!    `ReentrantMutex<()>`, bare or in one `OnceLock`/`LazyLock`/`Lazy`/`OnceCell`), and every
//!    fn that hands one out (`-> &'static Mutex<()>`, `-> MutexGuard<'static, ()>`, the guard
//!    alone or in a `LockResult`/`Result`). A static or fn with an `ENV`, `HOME` or `PATH` word in
//!    its name counts whatever the lock holds. A static or fn inside a fn body is reachable from
//!    its own file only. Not indexed: the crate lock, `env_guard`, and fns that call `env_guard()`.
//! 2. **Flag the files that change the env** (`set_var(`, `remove_var(`) and name a lock they
//!    can reach: a static as a word, a fn as a call. Each finding names the file and line, the
//!    declaration it reaches (its own file's first, else every one), and points to the crate
//!    lock. A lock that must stay goes in `private_env_lock_allowlist.txt` with its reason.
//!
//! Data mutexes (`Mutex<Vec<..>>`) and per-key lock maps hold state, not a bare lock, and are
//! not indexed unless their name says env. Each sibling crate is its own test process and cannot
//! reach the app's lock, so only the app's `src/` is scanned.
//!
//! Std-only, like the other guards: point `CODESENSE_GUARD_ROOT` at another `src-tauri` to
//! run it on that tree.

/// Only `rust_files` is used here; the test-code helpers serve other guards.
#[allow(dead_code)]
mod common;

use codesense_guards::guard_support::{app_root, locate, read, source_label};
use common::rust_files;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::ops::Range;

const ALLOWLIST: &str = "private_env_lock_allowlist.txt";

/// The crate lock's file (relative to the app's `src/`), its `static` and its fn.
const OWNER: (&str, [&str; 2]) = ("content_engine/mod.rs", ["ENV_LOCK", "env_guard"]);

/// The module of [`OWNER`]'s file that holds the crate lock.
const OWNER_MODULE: &str = "test_support";

/// Where every finding points.
const SHARED: &str = "crate::content_engine::test_support::env_guard()";

/// The calls that change the process env.
const ENV_CALLS: [&str; 2] = ["set_var(", "remove_var("];

/// The one-time wrappers a lock may sit in.
const WRAPPERS: [&str; 4] = ["OnceLock<", "LazyLock<", "Lazy<", "OnceCell<"];

/// The locks, as their last path segment's name.
const LOCK_KINDS: [&str; 3] = ["Mutex", "RwLock", "ReentrantMutex"];

/// The guards a lock fn may hand out, as their last path segment's name.
const GUARD_KINDS: [&str; 4] = [
    "MutexGuard",
    "RwLockReadGuard",
    "RwLockWriteGuard",
    "ReentrantMutexGuard",
];

/// The results a guard may come in.
const RESULTS: [&str; 2] = ["LockResult<", "Result<"];

/// The name words that make a lock of any payload an env lock, in any case.
const ENV_WORDS: [&str; 3] = ["ENV", "HOME", "PATH"];

/// The fewest words an allowlist reason may have.
const REASON_WORDS: usize = 3;

fn ident(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// The number of `#`s of a raw string starting at `chars[i]` (`r"`, `r#"`, `br"`).
fn raw_string_hashes(chars: &[char], i: usize) -> Option<usize> {
    let before_ok = |j: usize| j == 0 || !ident(chars[j - 1]);
    if chars[i] != 'r' || !(before_ok(i) || (chars[i - 1] == 'b' && before_ok(i - 1))) {
        return None;
    }
    let hashes = chars[i + 1..].iter().take_while(|&&c| c == '#').count();
    (chars.get(i + 1 + hashes) == Some(&'"')).then_some(hashes)
}

/// The length of a char literal starting at `chars[i]` (`'x'`, `'\n'`, `'\u{1F600}'`), or
/// `None` for a lifetime.
fn char_literal_len(chars: &[char], i: usize) -> Option<usize> {
    match chars.get(i + 1) {
        Some('\\') => chars[(i + 3).min(chars.len())..]
            .iter()
            .take(10)
            .position(|&c| c == '\'')
            .map(|end| end + 4),
        Some(_) => (chars.get(i + 2) == Some(&'\'')).then_some(3),
        None => None,
    }
}

/// `source` with comments and the insides of string and char literals turned to spaces,
/// newlines kept, so every match is code and every line number holds.
fn blank(source: &str) -> String {
    let chars: Vec<char> = source.chars().collect();
    let space = |c: char| if c == '\n' { '\n' } else { ' ' };
    let mut out = String::with_capacity(source.len());
    let mut i = 0;
    while i < chars.len() {
        let (c, next) = (chars[i], chars.get(i + 1).copied());
        if c == '/' && next == Some('/') {
            while i < chars.len() && chars[i] != '\n' {
                out.push(' ');
                i += 1;
            }
        } else if c == '/' && next == Some('*') {
            let mut depth = 0usize;
            while i < chars.len() {
                let pair = (chars[i], chars.get(i + 1).copied());
                if pair == ('/', Some('*')) || pair == ('*', Some('/')) {
                    depth = if pair.0 == '/' { depth + 1 } else { depth - 1 };
                    out.push_str("  ");
                    i += 2;
                    if depth == 0 {
                        break;
                    }
                } else {
                    out.push(space(chars[i]));
                    i += 1;
                }
            }
        } else if let Some(hashes) = raw_string_hashes(&chars, i) {
            let open = 2 + hashes;
            out.extend(&chars[i..i + open]);
            i += open;
            let closes =
                |j: usize| chars[j] == '"' && (1..=hashes).all(|k| chars.get(j + k) == Some(&'#'));
            while i < chars.len() && !closes(i) {
                out.push(space(chars[i]));
                i += 1;
            }
            let close = (1 + hashes).min(chars.len() - i);
            out.extend(&chars[i..i + close]);
            i += close;
        } else if c == '"' {
            out.push('"');
            i += 1;
            while i < chars.len() && chars[i] != '"' {
                let width = if chars[i] == '\\' { 2 } else { 1 };
                for &c in chars[i..].iter().take(width) {
                    out.push(space(c));
                }
                i += width;
            }
            if i < chars.len() {
                out.push('"');
                i += 1;
            }
        } else if let Some(len) = (c == '\'').then(|| char_literal_len(&chars, i)).flatten() {
            out.push('\'');
            out.extend(std::iter::repeat(' ').take(len - 2));
            out.push('\'');
            i += len;
        } else {
            out.push(c);
            i += 1;
        }
    }
    out
}

/// Whether `code[at..]` starts the word `keyword` (`'static` is a lifetime, not a word).
fn keyword_at(code: &str, at: usize, keyword: &str) -> bool {
    let before = code[..at].chars().next_back();
    let after = code[at + keyword.len()..].chars().next();
    code[at..].starts_with(keyword)
        && !before.is_some_and(|c| c == '\'' || ident(c))
        && !after.is_some_and(ident)
}

/// `code` up to the `}` closing the `{` it starts with (all of it if unclosed).
fn block(code: &str) -> &str {
    let mut depth = 0usize;
    for (at, c) in code.char_indices() {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return &code[..=at];
                }
            }
            _ => {}
        }
    }
    code
}

/// The byte ranges of the outermost fn bodies in `code`.
fn fn_bodies(code: &str) -> Vec<Range<usize>> {
    let mut bodies = Vec::new();
    // Per open `{`, whether it opens a fn body; a `fn` waiting for its body; `(`/`[` depth.
    let (mut frames, mut pending, mut nesting) = (Vec::new(), false, 0usize);
    let mut outer = None;
    for (at, c) in code.char_indices() {
        match c {
            'f' if keyword_at(code, at, "fn") => pending = true,
            '(' | '[' => nesting += 1,
            ')' | ']' => nesting = nesting.saturating_sub(1),
            ';' if nesting == 0 => pending = false,
            '{' => {
                if pending && outer.is_none() {
                    outer = Some(at);
                }
                frames.push(pending);
                pending = false;
            }
            '}' => {
                pending = false;
                if frames.pop() == Some(true) && !frames.contains(&true) {
                    if let Some(start) = outer.take() {
                        bodies.push(start..at + 1);
                    }
                }
            }
            _ => {}
        }
    }
    bodies
}

/// The byte offset of the start of each line of `code`.
fn line_starts(code: &str) -> Vec<usize> {
    std::iter::once(0)
        .chain(code.match_indices('\n').map(|(at, _)| at + 1))
        .collect()
}

/// `(offset, text)` for each `keyword` in `code`, the text running from after `keyword` to the
/// first of `stops`.
fn spans<'a>(code: &'a str, keyword: &str, stops: [char; 2]) -> Vec<(usize, &'a str)> {
    code.match_indices(keyword)
        .filter(|&(at, _)| keyword_at(code, at, keyword))
        .map(|(at, _)| {
            let rest = &code[at + keyword.len()..];
            (at, &rest[..rest.find(stops).unwrap_or(rest.len())])
        })
        .collect()
}

/// The leading identifier of `text` and what follows it.
fn name_of(text: &str) -> (&str, &str) {
    let text = text.trim_start();
    text.split_at(text.find(|c: char| !ident(c)).unwrap_or(text.len()))
}

/// `ty` from its last `::` before the first `<`: `std::sync::Mutex<()>` is `Mutex<()>`.
fn last_segment(ty: &str) -> &str {
    let head = ty.find('<').map_or(ty, |at| &ty[..at]);
    head.rfind("::").map_or(ty, |at| &ty[at + 2..])
}

fn squeeze(ty: &str) -> String {
    ty.chars().filter(|c| !c.is_whitespace()).collect()
}

/// `ty`'s last segment, out of one wrapper, with whitespace and trailing commas removed.
fn lock_type(ty: &str) -> String {
    let ty = squeeze(ty);
    let ty = last_segment(ty.trim_end_matches(','));
    let ty = match WRAPPERS.iter().find_map(|wrapper| ty.strip_prefix(wrapper)) {
        Some(inner) => inner
            .strip_suffix('>')
            .map_or("", |inner| last_segment(inner.trim_end_matches(','))),
        None => ty,
    };
    ty.to_owned()
}

/// Whether `ty` is a lock: of `()` only when `unit`, else of anything.
fn is_lock(ty: &str, unit: bool) -> bool {
    let ty = lock_type(ty);
    LOCK_KINDS.iter().any(|kind| {
        if unit {
            ty == format!("{kind}<()>")
        } else {
            ty.starts_with(&format!("{kind}<"))
        }
    })
}

/// The first generic argument of `ty` if `ty` is one of [`RESULTS`], else `ty`.
fn unwrap_result(ty: &str) -> &str {
    let Some(inner) = RESULTS.iter().find_map(|result| ty.strip_prefix(result)) else {
        return ty;
    };
    let mut depth = 0usize;
    for (at, c) in inner.char_indices() {
        match c {
            '<' => depth += 1,
            '>' | ',' if depth == 0 => return &inner[..at],
            '>' => depth -= 1,
            _ => {}
        }
    }
    inner
}

/// Whether `ty` (whitespace removed) is a `'static` guard, alone or in a result: of `()` only
/// when `unit`, else of anything.
fn is_guard(ty: &str, unit: bool) -> bool {
    let ty = last_segment(unwrap_result(last_segment(ty)));
    GUARD_KINDS.iter().any(|kind| {
        if unit {
            ty == format!("{kind}<'static,()>")
        } else {
            ty.starts_with(&format!("{kind}<'static,"))
        }
    })
}

fn env_named(name: &str) -> bool {
    name.split('_')
        .any(|word| ENV_WORDS.iter().any(|env| word.eq_ignore_ascii_case(env)))
}

/// A lock declared in one file: its name, line, whether it is a fn, and whether it sits in a
/// fn body (and so is reachable from its own file only).
struct Decl {
    name: String,
    line: usize,
    call: bool,
    local: bool,
}

/// Each lock `code` declares: its `static` locks and the fns that hand one out.
fn decls(code: &str) -> Vec<Decl> {
    let starts = line_starts(code);
    let bodies = fn_bodies(code);
    let decl = |at: usize, name: &str, call: bool| Decl {
        name: name.to_owned(),
        line: starts.partition_point(|&start| start <= at),
        call,
        local: bodies.iter().any(|body| body.contains(&at)),
    };
    let statics = spans(code, "static", ['=', ';'])
        .into_iter()
        .filter_map(|(at, text)| {
            let text = text.trim_start();
            let (name, rest) = name_of(text.strip_prefix("mut ").unwrap_or(text));
            let ty = rest.trim_start().strip_prefix(':')?;
            let lock = is_lock(ty, !env_named(name));
            (!name.is_empty() && lock).then(|| decl(at, name, false))
        });
    let crate_call = format!("{}(", OWNER.1[1]);
    let fns = spans(code, "fn", ['{', ';'])
        .into_iter()
        .filter_map(|(at, text)| {
            let (name, rest) = name_of(text);
            let rest = rest.split_whitespace().collect::<Vec<_>>().join(" ");
            let returns = squeeze(rest.split(" where ").next()?.rsplit_once("->")?.1);
            let unit = !env_named(name);
            let lock = match returns.strip_prefix("&'static") {
                Some(ty) => is_lock(ty, unit),
                None => is_guard(&returns, unit),
            };
            let body = &code[at + "fn".len() + text.len()..];
            let wraps_crate_lock = body.starts_with('{') && block(body).contains(&crate_call);
            (!name.is_empty() && lock && !wraps_crate_lock).then(|| decl(at, name, true))
        });
    statics.chain(fns).collect()
}

/// Where a lock is declared.
struct Site {
    label: String,
    line: usize,
    local: bool,
}

/// Every lock declared in `code` (`(label, blanked source)`) by `(name, is a fn)`, the crate
/// lock excepted.
fn index(code: &[(String, String)]) -> BTreeMap<(String, bool), Vec<Site>> {
    let mut locks: BTreeMap<_, Vec<Site>> = BTreeMap::new();
    for (label, code) in code {
        for Decl {
            name,
            line,
            call,
            local,
        } in decls(code)
        {
            if label == OWNER.0 && OWNER.1.contains(&name.as_str()) {
                continue;
            }
            let site = Site {
                label: label.clone(),
                line,
                local,
            };
            locks.entry((name, call)).or_default().push(site);
        }
    }
    locks
}

/// Whether `line` names `name`: a static as a word, a fn as a call (not a method, not its
/// declaration).
fn names(line: &str, name: &str, call: bool) -> bool {
    line.match_indices(name).any(|(at, _)| {
        let before = &line[..at];
        let after = &line[at + name.len()..];
        if before.chars().next_back().is_some_and(ident) || after.starts_with(ident) {
            return false;
        }
        !call
            || (after.trim_start().starts_with('(')
                && !before.ends_with('.')
                && !before.trim_end().ends_with("fn"))
    })
}

fn cite(sites: &[&Site]) -> String {
    let at: Vec<String> = sites
        .iter()
        .map(|site| format!("{}:{}", site.label, site.line))
        .collect();
    at.join(" or ")
}

/// The allowlist's `(path, name)` rows by line, and a problem for each row whose reason is
/// shorter than [`REASON_WORDS`] and for each repeated row.
fn allowlist_rows(text: &str) -> (BTreeMap<(String, String), usize>, Vec<String>) {
    let mut rows = BTreeMap::new();
    let mut problems = Vec::new();
    for (n, row) in text.lines().enumerate() {
        let (n, row) = (n + 1, row.trim());
        if row.is_empty() || row.starts_with('#') {
            continue;
        }
        let words: Vec<&str> = row.split_whitespace().collect();
        if words.len() < 2 + REASON_WORDS {
            problems.push(format!(
                "{ALLOWLIST}:{n}: `{row}` needs a reason of at least {REASON_WORDS} words: `<path> <name> <reason>`"
            ));
        }
        if let [path, name, ..] = words.as_slice() {
            let key = (path.to_string(), name.to_string());
            if let Some(&first) = rows.get(&key) {
                problems.push(format!(
                    "{ALLOWLIST}:{n}: `{path} {name}` repeats line {first}"
                ));
            } else {
                rows.insert(key, n);
            }
        }
    }
    (rows, problems)
}

/// One message per file in `files` (`(label, source)`) that changes the env and names a lock
/// it can reach that the allowlist does not hold, and one per bad or stale allowlist row.
fn findings(files: &[(String, String)], allowlist: &str) -> Vec<String> {
    let (rows, mut problems) = allowlist_rows(allowlist);
    let code: Vec<(String, String)> = files
        .iter()
        .map(|(label, source)| (label.clone(), blank(source)))
        .collect();
    let locks = index(&code);
    let mut hits = BTreeSet::new();
    for (label, code) in &code {
        if !ENV_CALLS.iter().any(|call| code.contains(call)) {
            continue;
        }
        let lines: Vec<&str> = code.lines().collect();
        for ((name, call), sites) in &locks {
            let key = (label.clone(), name.clone());
            let reachable: Vec<&Site> = sites
                .iter()
                .filter(|site| !site.local || site.label == *label)
                .collect();
            if reachable.is_empty() || hits.contains(&key) || !code.contains(name.as_str()) {
                continue;
            }
            let Some(line) = lines.iter().position(|line| names(line, name, *call)) else {
                continue;
            };
            let own: Vec<&Site> = reachable
                .iter()
                .copied()
                .filter(|site| site.label == *label)
                .collect();
            let declared = cite(if own.is_empty() { &reachable } else { &own });
            if !rows.contains_key(&key) {
                problems.push(format!(
                    "{label}:{}: names `{name}`, a lock declared at {declared}, beside env changes; use the crate env lock ({SHARED} in tests), or list `{label} {name}` in {ALLOWLIST} with a reason",
                    line + 1
                ));
            }
            hits.insert(key);
        }
    }
    for ((path, name), n) in &rows {
        if !hits.contains(&(path.clone(), name.clone())) {
            problems.push(format!(
                "{ALLOWLIST}:{n}: `{path}` no longer names `{name}` beside env changes; delete the row"
            ));
        }
    }
    problems
}

#[test]
fn no_private_env_lock_beside_env_changes() {
    let mut paths = Vec::new();
    rust_files(&app_root().join("src"), &mut paths);
    paths.sort();
    assert!(!paths.is_empty(), "no app sources under the guard root");
    let files: Vec<(String, String)> = paths
        .iter()
        .map(|path| {
            let source = fs::read_to_string(path)
                .unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
            (source_label(path), source)
        })
        .collect();
    let found = findings(&files, &read(&format!("tests/{ALLOWLIST}")));
    assert!(found.is_empty(), "{}", found.join("\n"));
}

#[test]
fn the_crate_lock_is_where_findings_point() {
    let (file, [lock, guard]) = OWNER;
    let code = blank(&fs::read_to_string(locate(file)).expect("read the crate lock's file"));
    let module = code
        .match_indices("mod")
        .find(|&(at, _)| keyword_at(&code, at, "mod") && name_of(&code[at + 3..]).0 == OWNER_MODULE)
        .and_then(|(at, _)| code[at..].find('{').map(|open| block(&code[at + open..])))
        .unwrap_or_else(|| panic!("{file} no longer has `mod {OWNER_MODULE}`; update SHARED"));
    let found = decls(module);
    for (name, call, what) in [(lock, false, "static"), (guard, true, "fn")] {
        assert!(
            found.iter().any(|decl| decl.name == name && decl.call == call),
            "{file} `mod {OWNER_MODULE}` no longer declares the {what} `{name}` as a lock; update OWNER and SHARED"
        );
    }
}

/// A test module with `decl` on line 3, changing `HOME` when `env` holds.
fn fixture(decl: &str, env: bool) -> String {
    let call = if env {
        "std::env::set_var(\"HOME\", \"/home/me\");"
    } else {
        "let _ = std::env::var(\"HOME\");"
    };
    format!("#[cfg(test)]\nmod tests {{\n    {decl}\n    #[test]\n    fn moves_home() {{\n        {call}\n    }}\n}}\n")
}

fn one(label: &str, source: String) -> Vec<(String, String)> {
    vec![(label.to_owned(), source)]
}

fn files(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs
        .iter()
        .map(|(label, source)| (label.to_string(), source.to_string()))
        .collect()
}

/// A fn body that names `uses` and changes `HOME`.
fn user(uses: &str) -> String {
    format!("fn t() {{\n    {uses}\n    std::env::set_var(\"HOME\", \"/home/me\");\n}}\n")
}

#[test]
fn self_test_a_planted_private_env_lock_fails() {
    let planted = fixture(
        "static HOME_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());",
        true,
    );
    let found = findings(&one("demo/home.rs", planted), "");
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(
        found[0]
            .starts_with("demo/home.rs:3: names `HOME_LOCK`, a lock declared at demo/home.rs:3,"),
        "{}",
        found[0]
    );
    assert!(found[0].contains(SHARED), "{}", found[0]);

    let removes = fixture("static L: Mutex<()> = Mutex::new(());", true)
        .replace("set_var(\"HOME\", \"/home/me\")", "remove_var(\"HOME\")");
    assert_eq!(findings(&one("demo/home.rs", removes), "").len(), 1);
}

#[test]
fn self_test_every_lock_kind_and_wrapper_is_seen() {
    let cases = [
        "static L: Mutex<()> = Mutex::new(());",
        "pub(crate) static L: std::sync::RwLock<()> = std::sync::RwLock::new(());",
        "static L: parking_lot::ReentrantMutex<()> = parking_lot::const_reentrant_mutex(());",
        "static L: parking_lot::RwLock<()> = parking_lot::const_rwlock(());",
        "static L: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());",
        "static mut L: Mutex<()> = Mutex::new(());",
        "static L: OnceLock<Mutex<()>> = OnceLock::new();",
        "static L: std::sync::LazyLock<std::sync::RwLock<()>> = std::sync::LazyLock::new(Default::default);",
        "static L: once_cell::sync::Lazy<Mutex<()>> = once_cell::sync::Lazy::new(Default::default);",
        "static L: once_cell::sync::OnceCell<ReentrantMutex<()>> = once_cell::sync::OnceCell::new();",
        "static L: std::sync::LazyLock<\n        std::sync::Mutex<()>,\n    > = std::sync::LazyLock::new(Default::default);",
    ];
    let wanted = LOCK_KINDS.map(|kind| format!("{kind}<()>"));
    for spelled in wanted.iter().map(String::as_str).chain(WRAPPERS) {
        assert!(
            cases.iter().any(|case| case.contains(spelled)),
            "no case for {spelled}"
        );
    }
    for decl in cases {
        let found = findings(&one("demo/home.rs", fixture(decl, true)), "");
        assert_eq!(found.len(), 1, "missed {decl}: {found:?}");
    }
}

#[test]
fn self_test_every_guard_kind_and_result_is_seen() {
    let seen = [
        "fn g() -> MutexGuard<'static, ()>",
        "fn g() -> std::sync::RwLockReadGuard<'static, ()>",
        "fn g() -> std::sync::RwLockWriteGuard<'static, ()>",
        "fn g() -> parking_lot::ReentrantMutexGuard<'static, ()>",
        "fn g() -> std::sync::LockResult<std::sync::MutexGuard<'static, ()>>",
        "fn g() -> Result<MutexGuard<'static, ()>, PoisonError<MutexGuard<'static, ()>>>",
        "fn g() -> &'static parking_lot::ReentrantMutex<()>",
        "fn home_g() -> MutexGuard<'static, Option<PathBuf>>",
        "fn env_g() -> &'static Mutex<Vec<String>>",
    ];
    for kind in GUARD_KINDS.iter().chain(&RESULTS) {
        assert!(
            seen.iter()
                .any(|sig| sig.contains(&format!("::{kind}")) || sig.contains(&format!(" {kind}"))),
            "no case for {kind}"
        );
    }
    let quiet = [
        "fn g() -> MutexGuard<'static, Vec<u8>>",
        "fn g() -> &'static Mutex<HashMap<String, u8>>",
        "fn g() -> Result<(), PoisonError<MutexGuard<'static, ()>>>",
    ];
    for (sig, flagged) in seen
        .iter()
        .map(|s| (s, true))
        .chain(quiet.iter().map(|s| (s, false)))
    {
        let support = format!("pub(crate) {sig} {{\n    todo!()\n}}\n");
        let name = name_of(&sig["fn".len()..]).0;
        let caller = user(&format!("let _g = {name}();"));
        let found = findings(
            &files(&[("demo/support.rs", &support), ("demo/user.rs", &caller)]),
            "",
        );
        assert_eq!(found.len(), usize::from(flagged), "{sig}: {found:?}");
    }
}

#[test]
fn self_test_an_env_named_lock_of_any_payload_is_seen() {
    for decl in [
        "static SAVED_HOME: Mutex<Option<String>> = Mutex::new(None);",
        "static ENV: OnceLock<RwLock<Vec<String>>> = OnceLock::new();",
        "static PATH_GATE: Mutex<bool> = Mutex::new(false);",
    ] {
        let found = findings(&one("demo/home.rs", fixture(decl, true)), "");
        assert_eq!(found.len(), 1, "missed {decl}: {found:?}");
    }
}

#[test]
fn self_test_a_lock_from_another_file_is_seen() {
    let support = "pub(crate) static HOME_LOCK: Mutex<()> = Mutex::new(());\n\
                   static GATE: Mutex<()> = Mutex::new(());\n\
                   pub(crate) fn status_write_lock() -> std::sync::MutexGuard<'static, ()> {\n    GATE.lock().unwrap()\n}\n\
                   pub(crate) fn writer() -> &'static std::sync::Mutex<()> {\n    &GATE\n}\n\
                   pub(crate) fn home_guard() -> std::sync::MutexGuard<'static, ()> {\n    crate::content_engine::test_support::env_guard()\n}\n";
    for (uses, name, decl_line) in [
        (
            "let _g = crate::demo::support::HOME_LOCK.lock();",
            "HOME_LOCK",
            1,
        ),
        (
            "let _g = super::support::status_write_lock();",
            "status_write_lock",
            3,
        ),
        ("let _g = writer().lock();", "writer", 6),
    ] {
        let caller = user(uses);
        let found = findings(
            &files(&[("demo/support.rs", support), ("demo/user.rs", &caller)]),
            "",
        );
        assert_eq!(found.len(), 1, "{found:?}");
        let want = format!(
            "demo/user.rs:2: names `{name}`, a lock declared at demo/support.rs:{decl_line},"
        );
        assert!(found[0].starts_with(&want), "{}", found[0]);
    }
    let owner = "pub(crate) mod test_support {\n    static ENV_LOCK: Mutex<()> = Mutex::new(());\n    \
                 pub(crate) fn env_guard() -> MutexGuard<'static, ()> {\n        ENV_LOCK.lock().unwrap()\n    }\n}\n";
    for quiet in [
        "fn t() {\n    let _g = crate::demo::support::HOME_LOCK.lock();\n}\n".to_owned(),
        user("let writer = out.writer();"),
        user("let _g = MY_HOME_LOCK.lock();"),
        user("let _g = crate::content_engine::test_support::env_guard();"),
        user("let _g = super::support::home_guard();"),
    ] {
        let found = findings(
            &files(&[
                ("demo/support.rs", support),
                (OWNER.0, owner),
                ("demo/user.rs", &quiet),
            ]),
            "",
        );
        assert!(found.is_empty(), "flagged {quiet}: {found:?}");
    }
}

#[test]
fn self_test_strings_comments_and_fn_local_statics_are_not_names() {
    let support =
        "fn f() {\n    static M: Mutex<()> = Mutex::new(());\n    let _g = M.lock();\n}\n\
                   pub(crate) static G: Mutex<()> = Mutex::new(());\n";
    for quiet in [
        user("let chip = \"M-series\";"),
        user("let _g = M.lock();"),
        user("let chip = r#\"G \"quoted\" here\"#;"),
        user("let chip = \"say \\\"G\\\" twice\"; let c = '\"'; let q = ['\\\'','G']; let d = \"G\";"),
        user("/* G.lock() */ let s = \"/* G */\";"),
        "fn t() {\n    let _g = G.lock();\n    let s = \"std::env::set_var(\";\n}\n".to_owned(),
    ] {
        let found = findings(
            &files(&[("demo/support.rs", support), ("demo/user.rs", &quiet)]),
            "",
        );
        assert!(found.is_empty(), "flagged {quiet}: {found:?}");
    }
    let own = user("static M: Mutex<()> = Mutex::new(()); let _g = M.lock();");
    let found = findings(
        &files(&[("demo/support.rs", support), ("demo/user.rs", &own)]),
        "",
    );
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(
        found[0].starts_with("demo/user.rs:2: names `M`, a lock declared at demo/user.rs:2,"),
        "{}",
        found[0]
    );
    let named = user("let _g = G.lock();");
    let found = findings(
        &files(&[("demo/support.rs", support), ("demo/user.rs", &named)]),
        "",
    );
    assert_eq!(found.len(), 1, "{found:?}");
}

#[test]
fn self_test_a_reused_name_cites_what_the_file_reaches() {
    let decl = "pub(crate) static DUP_LOCK: Mutex<()> = Mutex::new(());\n";
    let caller = user("let _g = DUP_LOCK.lock();");
    let found = findings(
        &files(&[
            ("demo/a.rs", decl),
            ("demo/b.rs", decl),
            ("demo/user.rs", &caller),
        ]),
        "",
    );
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(
        found[0].contains("declared at demo/a.rs:1 or demo/b.rs:1,"),
        "{}",
        found[0]
    );

    let own = format!("{decl}{caller}");
    let found = findings(&files(&[("demo/a.rs", decl), ("demo/user.rs", &own)]), "");
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(
        found[0].contains("declared at demo/user.rs:1,"),
        "{}",
        found[0]
    );
}

#[test]
fn self_test_other_statics_and_comments_pass() {
    for (decl, env) in [
        ("static L: Mutex<()> = Mutex::new(());", false),
        (
            "static EVENTS: Mutex<Vec<String>> = Mutex::new(Vec::new());",
            true,
        ),
        (
            "static SEEN: Mutex<Option<HashMap<PathBuf, usize>>> = Mutex::new(None);",
            true,
        ),
        (
            "static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();",
            true,
        ),
        (
            "static LOGIN_SHELL_PATH: OnceLock<String> = OnceLock::new();",
            true,
        ),
        ("fn lock() -> &'static Mutex<()> { todo!() }", true),
        ("// static L: Mutex<()> = Mutex::new(());", true),
    ] {
        let found = findings(&one("demo/home.rs", fixture(decl, env)), "");
        assert!(found.is_empty(), "flagged {decl}: {found:?}");
    }
    let commented_env = fixture("static L: Mutex<()> = Mutex::new(());", false).replace(
        "let _ = ",
        "// std::env::set_var(\"HOME\", \"/\"); let _ = ",
    );
    assert!(findings(&one("demo/home.rs", commented_env), "").is_empty());
    let owner = fixture("static ENV_LOCK: Mutex<()> = Mutex::new(());", true);
    assert!(findings(&one(OWNER.0, owner), "").is_empty());
}

#[test]
fn self_test_the_allowlist_needs_a_reason_once_and_a_hit() {
    let planted = || {
        one(
            "demo/home.rs",
            fixture("static L: Mutex<()> = Mutex::new(());", true),
        )
    };
    let reasoned = "# comment\n\ndemo/home.rs L guards a child's env only\n";
    assert_eq!(findings(&planted(), reasoned), Vec::<String>::new());

    for (row, problem) in [
        (
            "demo/home.rs L\n",
            "`demo/home.rs L` needs a reason of at least 3 words",
        ),
        (
            "demo/home.rs L too short\n",
            "`demo/home.rs L too short` needs a reason of at least 3 words",
        ),
    ] {
        let found = findings(&planted(), row);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(
            found[0].starts_with(&format!("{ALLOWLIST}:1: {problem}")),
            "{}",
            found[0]
        );
    }

    let twice = format!("{reasoned}demo/home.rs L guards it a second time\n");
    let found = findings(&planted(), &twice);
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(
        found[0].starts_with(&format!("{ALLOWLIST}:4: `demo/home.rs L` repeats line 3")),
        "{}",
        found[0]
    );

    let stale = findings(&one("demo/home.rs", fixture("", true)), reasoned);
    assert_eq!(stale.len(), 1, "{stale:?}");
    assert!(
        stale[0].contains("no longer names `L` beside env changes"),
        "{}",
        stale[0]
    );
}
