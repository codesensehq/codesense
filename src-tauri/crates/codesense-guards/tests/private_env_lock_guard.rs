// SPDX-License-Identifier: MIT
//! The app crate has one env lock: `ENV_LOCK`, taken through
//! `content_engine::test_support::env_guard()`.
//!
//! The env is process-wide and the app's tests run as threads of one process, so a test that
//! moves `HOME` under some other lock still races every test under `env_guard()`. The scan reads
//! all of the app's `src/` in two passes:
//!
//! 1. **Index the locks.** Every `static` unit lock (`Mutex<()>`, `RwLock<()>`,
//!    `ReentrantMutex<()>`, bare or in one `OnceLock`/`LazyLock`/`Lazy`/`OnceCell`), every
//!    `static` lock of any payload whose name has an `ENV`, `HOME` or `PATH` word, and every fn
//!    that hands one out (`-> &'static Mutex<()>`, `-> MutexGuard<'static, ()>`), wherever it is
//!    declared. The crate lock and `env_guard` are not indexed.
//! 2. **Flag the files that change the env** (`set_var(`, `remove_var(`) and name one of them:
//!    the static as a word, the fn as a call. Each finding names the file and line and points to
//!    the crate lock. A lock that must stay goes in `private_env_lock_allowlist.txt` with its
//!    reason.
//!
//! Data mutexes (`Mutex<Vec<..>>`) and per-key lock maps hold state, not a bare lock, and are
//! not indexed unless their name says env. Each sibling crate is its own test process and cannot
//! reach the app's lock, so only the app's `src/` is scanned. The scan reads text, comments
//! dropped line by line.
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

const ALLOWLIST: &str = "private_env_lock_allowlist.txt";

/// The crate lock's file (relative to the app's `src/`), its `static` and its fn.
const OWNER: (&str, [&str; 2]) = ("content_engine/mod.rs", ["ENV_LOCK", "env_guard"]);

/// Where every finding points.
const SHARED: &str = "crate::content_engine::test_support::env_guard()";

/// The calls that change the process env.
const ENV_CALLS: [&str; 2] = ["set_var(", "remove_var("];

/// The one-time wrappers a lock may sit in.
const WRAPPERS: [&str; 4] = ["OnceLock<", "LazyLock<", "Lazy<", "OnceCell<"];

/// The locks, as their last path segment's name.
const LOCK_KINDS: [&str; 3] = ["Mutex", "RwLock", "ReentrantMutex"];

/// The guards a lock fn may hand out, whitespace removed.
const GUARDS: [&str; 3] = [
    "MutexGuard<'static,()>",
    "RwLockReadGuard<'static,()>",
    "RwLockWriteGuard<'static,()>",
];

/// The name words that make a lock of any payload an env lock.
const ENV_WORDS: [&str; 3] = ["ENV", "HOME", "PATH"];

/// The fewest words an allowlist reason may have.
const REASON_WORDS: usize = 3;

fn code(line: &str) -> &str {
    line.split("//").next().unwrap_or("")
}

fn ident(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn changes_env(source: &str) -> bool {
    source
        .lines()
        .map(code)
        .any(|line| ENV_CALLS.iter().any(|call| line.contains(call)))
}

/// `ty` from its last `::` before the first `<`: `std::sync::Mutex<()>` is `Mutex<()>`.
fn last_segment(ty: &str) -> &str {
    let head = ty.find('<').map_or(ty, |at| &ty[..at]);
    head.rfind("::").map_or(ty, |at| &ty[at + 2..])
}

/// `ty`'s last segment, out of one wrapper, with whitespace and trailing commas removed.
fn lock_type(ty: &str) -> String {
    let ty: String = ty.chars().filter(|c| !c.is_whitespace()).collect();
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

fn env_named(name: &str) -> bool {
    name.split('_').any(|word| ENV_WORDS.contains(&word))
}

/// `(line, text)` for each `keyword` that starts a word in `source` (comments dropped;
/// `'static` is a lifetime), the text running from after `keyword` to the first of `stops`,
/// over as many lines as it takes.
fn spans(source: &str, keyword: &str, stops: [char; 2]) -> Vec<(usize, String)> {
    let lines: Vec<&str> = source.lines().map(code).collect();
    let mut found = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        for (at, _) in line.match_indices(keyword) {
            let before = line[..at].chars().next_back();
            if before.is_some_and(|c| c == '\'' || ident(c)) {
                continue;
            }
            let mut text = line[at + keyword.len()..].to_owned();
            for next in &lines[i + 1..] {
                if text.contains(stops) {
                    break;
                }
                text.push(' ');
                text.push_str(next);
            }
            let text = text.split(stops).next().unwrap_or("").to_owned();
            found.push((i + 1, text));
        }
    }
    found
}

/// The leading identifier of `text` and what follows it.
fn name_of(text: &str) -> (&str, &str) {
    let text = text.trim_start();
    text.split_at(text.find(|c: char| !ident(c)).unwrap_or(text.len()))
}

/// `(line, name)` of each `static` lock in `source`: a unit lock, or a lock of any payload with
/// an env word in its name.
fn statics(source: &str) -> Vec<(usize, String)> {
    spans(source, "static ", ['=', ';'])
        .into_iter()
        .filter_map(|(line, text)| {
            let text = text.trim_start();
            let (name, rest) = name_of(text.strip_prefix("mut ").unwrap_or(text));
            let ty = rest.trim_start().strip_prefix(':')?;
            let lock = is_lock(ty, true) || (env_named(name) && is_lock(ty, false));
            (!name.is_empty() && lock).then(|| (line, name.to_owned()))
        })
        .collect()
}

/// `(line, name)` of each fn in `source` that hands out a unit lock or its `'static` guard.
fn lock_fns(source: &str) -> Vec<(usize, String)> {
    spans(source, "fn ", ['{', ';'])
        .into_iter()
        .filter_map(|(line, text)| {
            let (name, rest) = name_of(&text);
            let returns = rest.split(" where ").next()?.rsplit_once("->")?.1;
            let returns: String = returns.chars().filter(|c| !c.is_whitespace()).collect();
            let lock = match returns.strip_prefix("&'static") {
                Some(ty) => is_lock(ty, true),
                None => GUARDS.contains(&last_segment(&returns)),
            };
            (!name.is_empty() && lock).then(|| (line, name.to_owned()))
        })
        .collect()
}

/// A lock other code can take: its name, where it is declared, and whether it is a fn.
struct Lock {
    name: String,
    at: String,
    call: bool,
}

/// Every lock declared in `files`, the crate lock excepted.
fn index(files: &[(String, String)]) -> Vec<Lock> {
    let mut locks = Vec::new();
    for (label, source) in files {
        let found = statics(source).into_iter().map(|found| (found, false));
        for ((line, name), call) in found.chain(lock_fns(source).into_iter().map(|f| (f, true))) {
            if label == OWNER.0 && OWNER.1.contains(&name.as_str()) {
                continue;
            }
            let at = format!("{label}:{line}");
            locks.push(Lock { name, at, call });
        }
    }
    locks
}

/// Whether `line` names `lock`: a static as a word, a fn as a call (not a method, not its
/// declaration).
fn names(line: &str, lock: &Lock) -> bool {
    let name = lock.name.as_str();
    line.match_indices(name).any(|(at, _)| {
        let before = &line[..at];
        let after = &line[at + name.len()..];
        if before.chars().next_back().is_some_and(ident) || after.starts_with(ident) {
            return false;
        }
        !lock.call
            || (after.trim_start().starts_with('(')
                && !before.ends_with('.')
                && !before.trim_end().ends_with("fn"))
    })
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
/// the allowlist does not hold, and one per bad or stale allowlist row.
fn findings(files: &[(String, String)], allowlist: &str) -> Vec<String> {
    let (rows, mut problems) = allowlist_rows(allowlist);
    let locks = index(files);
    let mut hits = BTreeSet::new();
    for (label, source) in files {
        if !changes_env(source) {
            continue;
        }
        let lines: Vec<&str> = source.lines().map(code).collect();
        for lock in &locks {
            let key = (label.clone(), lock.name.clone());
            if hits.contains(&key) {
                continue;
            }
            let Some(line) = lines.iter().position(|line| names(line, lock)) else {
                continue;
            };
            if !rows.contains_key(&key) {
                problems.push(format!(
                    "{label}:{}: names `{}`, a lock declared at {}, beside env changes; use the crate env lock ({SHARED} in tests), or list `{label} {}` in {ALLOWLIST} with a reason",
                    line + 1,
                    lock.name,
                    lock.at,
                    lock.name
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
    let source = fs::read_to_string(locate(file)).expect("read the crate lock's file");
    assert!(
        statics(&source).iter().any(|(_, name)| name == lock),
        "{file} no longer declares `static {lock}`; update OWNER and SHARED"
    );
    assert!(
        lock_fns(&source).iter().any(|(_, name)| name == guard),
        "{file} no longer has `fn {guard}()` handing out the lock; update OWNER and SHARED"
    );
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
            .starts_with("demo/home.rs:3: names `HOME_LOCK`, a lock declared at demo/home.rs:3"),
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
                   pub(crate) fn writer() -> &'static std::sync::Mutex<()> {\n    &GATE\n}\n";
    for (user, name, decl_line) in [
        ("fn t() {\n    let _g = crate::demo::support::HOME_LOCK.lock();\n    std::env::set_var(\"HOME\", \"/home/me\");\n}\n", "HOME_LOCK", 1),
        ("fn t() {\n    let _g = super::support::status_write_lock();\n    std::env::set_var(\"HOME\", \"/home/me\");\n}\n", "status_write_lock", 3),
        ("fn t() {\n    let _g = writer().lock();\n    std::env::remove_var(\"HOME\");\n}\n", "writer", 6),
    ] {
        let found = findings(&files(&[("demo/support.rs", support), ("demo/user.rs", user)]), "");
        assert_eq!(found.len(), 1, "{found:?}");
        let want = format!("demo/user.rs:2: names `{name}`, a lock declared at demo/support.rs:{decl_line}");
        assert!(found[0].starts_with(&want), "{}", found[0]);
    }
    for quiet in [
        "fn t() {\n    let _g = crate::demo::support::HOME_LOCK.lock();\n}\n",
        "fn t() {\n    let writer = out.writer();\n    std::env::set_var(\"HOME\", \"/home/me\");\n}\n",
        "fn t() {\n    let _g = MY_HOME_LOCK.lock();\n    std::env::set_var(\"HOME\", \"/home/me\");\n}\n",
        "fn t() {\n    let _g = crate::content_engine::test_support::env_guard();\n    std::env::set_var(\"HOME\", \"/home/me\");\n}\n",
    ] {
        let owner = "static ENV_LOCK: Mutex<()> = Mutex::new(());\n\
                     pub(crate) fn env_guard() -> MutexGuard<'static, ()> {\n    ENV_LOCK.lock().unwrap()\n}\n";
        let found = findings(
            &files(&[("demo/support.rs", support), (OWNER.0, owner), ("demo/user.rs", quiet)]),
            "",
        );
        assert!(found.is_empty(), "flagged {quiet}: {found:?}");
    }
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
