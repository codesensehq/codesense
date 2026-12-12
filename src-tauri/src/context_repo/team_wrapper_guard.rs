// SPDX-License-Identifier: MIT
//! A guard for the one-context-root move: no non-test code outside the wrapper
//! layer calls a `path_to_team_*_dir` / `path_to_team_repo_dir` wrapper. Those
//! wrappers keep today's `<root>/<team>/<dir>` math in an Old repo, so a caller
//! that still uses one breaks the day the repo is New.
//!
//! The scan is by name, over the text of every non-test `.rs` file under `src`:
//! `#[cfg(test)]` items are skipped by brace matching, files that a
//! `#[cfg(test)] mod x;` declares are skipped, and comments and string literals
//! are blanked first. It uses only `std::fs`.
//!
//! Known part-(b) work this name-based guard cannot see, because it joins
//! `<team>/content` by hand instead of calling a wrapper:
//! - `install/frontmatter_cache.rs::for_each_indexable_dir`
//! - `commands/pipeline_scanner/inherited.rs` (the projection-layer guard)
//! - `commands/watch.rs`: the private org space's `content` dir

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// `(file under src, fn name or "*" for the whole file, why)`. A fn name is used
/// rather than a line number so an entry does not rot when the file moves.
const ALLOWED: &[(&str, &str, &str)] = &[
    (
        "context_repo/path.rs",
        "*",
        "the wrappers and the root-aware helpers built on the old team math",
    ),
    ("context_repo/mod.rs", "*", "the re-exports of the wrappers"),
    (
        "commands/watch.rs",
        "inherited_change_payload",
        "the inherited-by payload paths name the owner and active team folders (part b)",
    ),
];

const WRAPPERS: &str =
    r"\bpath_to_team_(?:content|config|notes|panes|install|libraries|repo)_dir\b";

fn src_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
}

/// Every `.rs` file under `dir`, read once. Symlinks and other non-regular entries are skipped
/// (`file_type` does not follow a link), so a link left in the tree can neither loop the walk
/// nor block it on a pipe.
fn rs_files(dir: &Path, out: &mut Vec<(PathBuf, String)>) {
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap())
        .map(|e| (e.path(), e.file_type().unwrap()))
        .collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    for (path, kind) in entries {
        if kind.is_dir() {
            rs_files(&path, out);
        } else if kind.is_file() && path.extension().is_some_and(|e| e == "rs") {
            let raw = std::fs::read_to_string(&path).unwrap();
            out.push((path, raw));
        }
    }
}

/// Blank `//` comments, `/* */` comments and `"..."` literals, keeping every
/// byte offset and newline where it was.
fn blank_comments_and_strings(src: &str) -> String {
    let b = src.as_bytes();
    let mut out = b.to_vec();
    let mut i = 0;
    while i < b.len() {
        let blank = |out: &mut Vec<u8>, from: usize, to: usize| {
            for k in from..to {
                if out[k] != b'\n' {
                    out[k] = b' ';
                }
            }
        };
        if b[i] == b'/' && b.get(i + 1) == Some(&b'/') {
            let end = src[i..].find('\n').map_or(b.len(), |n| i + n);
            blank(&mut out, i, end);
            i = end;
        } else if b[i] == b'/' && b.get(i + 1) == Some(&b'*') {
            let end = src[i + 2..].find("*/").map_or(b.len(), |n| i + 2 + n + 2);
            blank(&mut out, i, end);
            i = end;
        } else if b[i] == b'\'' && (b.get(i + 1) == Some(&b'\\') || b.get(i + 2) == Some(&b'\'')) {
            // A char literal such as '{' or '"' (a lifetime has no closing quote).
            let end = if b[i + 1] == b'\\' {
                src[i + 2..].find('\'').map_or(b.len(), |n| i + 2 + n + 1)
            } else {
                i + 3
            };
            blank(&mut out, i + 1, end.saturating_sub(1));
            i = end;
        } else if b[i] == b'r'
            && (i == 0 || !(b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_'))
            && matches!(
                src[i + 1..].trim_start_matches('#').as_bytes().first(),
                Some(b'"')
            )
        {
            let hashes = src[i + 1..].len() - src[i + 1..].trim_start_matches('#').len();
            let close = format!("\"{}", "#".repeat(hashes));
            let body = i + 1 + hashes + 1;
            let end = src[body..]
                .find(&close)
                .map_or(b.len(), |n| body + n + close.len());
            blank(&mut out, body, end.saturating_sub(close.len()));
            i = end;
        } else if b[i] == b'"' {
            let mut j = i + 1;
            while j < b.len() && b[j] != b'"' {
                j += if b[j] == b'\\' { 2 } else { 1 };
            }
            let end = (j + 1).min(b.len());
            blank(&mut out, i + 1, end.saturating_sub(1));
            i = end;
        } else {
            i += 1;
        }
    }
    String::from_utf8(out).unwrap()
}

/// Blank every `#[cfg(test)]` item: the attribute, any further attributes, and
/// the item up to its closing brace (or its `;`).
fn blank_cfg_test_items(clean: &str) -> String {
    let b = clean.as_bytes();
    let mut out = b.to_vec();
    let mut from = 0;
    while let Some(at) = clean[from..].find("#[cfg(test)]") {
        let start = from + at;
        let mut i = start + "#[cfg(test)]".len();
        let end = loop {
            match b.get(i) {
                None => break b.len(),
                Some(b'{') => {
                    let mut depth = 0usize;
                    while i < b.len() {
                        match b[i] {
                            b'{' => depth += 1,
                            b'}' => {
                                depth -= 1;
                                if depth == 0 {
                                    break;
                                }
                            }
                            _ => {}
                        }
                        i += 1;
                    }
                    break (i + 1).min(b.len());
                }
                Some(b';') => break i + 1,
                _ => i += 1,
            }
        };
        for k in start..end {
            if out[k] != b'\n' {
                out[k] = b' ';
            }
        }
        from = end;
    }
    String::from_utf8(out).unwrap()
}

/// The files that test-only code pulls in: `#[cfg(test)] mod name;` (or its
/// `#[path = "..."]`) and an `include!("...")` that sits inside test-only code.
fn test_module_files(file: &Path, raw: &str, without_tests: &str) -> Vec<PathBuf> {
    // Compiled once: this runs for every file on every pass.
    static PATTERNS: std::sync::LazyLock<[regex::Regex; 3]> = std::sync::LazyLock::new(|| {
        [
            r"#\[cfg\(test\)\]\s*((?:#\[[^\]]*\]\s*)*)(?:pub(?:\([a-z]+\))?\s+)?mod\s+(\w+)\s*;",
            r#"#\[path\s*=\s*"([^"]+)"\]"#,
            r#"include!\(\s*"([^"]+)"\s*\)"#,
        ]
        .map(|p| regex::Regex::new(p).unwrap())
    });
    let [decl, path_attr, include] = &*PATTERNS;
    let here = file.parent().unwrap();
    let stem = file.file_stem().unwrap().to_string_lossy().into_owned();
    let dir = match stem.as_str() {
        "mod" | "lib" | "main" => here.to_path_buf(),
        _ => file.with_extension(""),
    };
    let mut out = Vec::new();
    for c in decl.captures_iter(raw) {
        match path_attr.captures(&c[1]) {
            Some(p) => out.push(here.join(&p[1])),
            None => {
                out.push(dir.join(format!("{}.rs", &c[2])));
                out.push(dir.join(&c[2]).join("mod.rs"));
            }
        }
    }
    for c in include.captures_iter(raw) {
        let at = c.get(0).unwrap().start();
        if !without_tests[at..].starts_with("include!") {
            out.push(here.join(&c[1]));
        }
    }
    out
}

/// `(file under src, enclosing fn or "" if none, trimmed line)` for every
/// wrapper call outside tests.
fn hits() -> Vec<(String, String, String)> {
    let src = src_dir();
    let mut files = Vec::new();
    rs_files(&src, &mut files);
    let mut skipped = BTreeSet::new();
    // A test-only file's own `include!`s are test-only too: repeat until nothing new.
    loop {
        let before = skipped.len();
        for (file, raw) in &files {
            let without_tests = if skipped.contains(file) {
                " ".repeat(raw.len())
            } else {
                blank_cfg_test_items(&blank_comments_and_strings(raw))
            };
            skipped.extend(test_module_files(file, raw, &without_tests));
        }
        if skipped.len() == before {
            break;
        }
    }
    let wrapper = regex::Regex::new(WRAPPERS).unwrap();
    let func = regex::Regex::new(r"\bfn\s+(\w+)").unwrap();
    let mut out = Vec::new();
    for (file, raw) in files.iter().filter(|(f, _)| !skipped.contains(f)) {
        let clean = blank_cfg_test_items(&blank_comments_and_strings(raw));
        let rel = file
            .strip_prefix(&src)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        for m in wrapper.find_iter(&clean) {
            let name = func
                .captures_iter(&clean[..m.start()])
                .last()
                .map(|c| c[1].to_string())
                .unwrap_or_default();
            let line_start = clean[..m.start()].rfind('\n').map_or(0, |n| n + 1);
            let line = raw[line_start..]
                .lines()
                .next()
                .unwrap_or_default()
                .trim()
                .to_string();
            out.push((rel.clone(), name, line));
        }
    }
    out
}

fn allowed(file: &str, name: &str) -> bool {
    ALLOWED
        .iter()
        .any(|(f, n, _)| *f == file && (*n == "*" || *n == name))
}

#[test]
fn no_non_test_code_calls_a_team_path_wrapper() {
    let bad: Vec<String> = hits()
        .into_iter()
        .filter(|(file, name, _)| !allowed(file, name))
        .map(|(file, name, line)| {
            format!(
                "{file}::{} calls a team path wrapper: `{line}`",
                if name.is_empty() { "(no fn)" } else { &name }
            )
        })
        .collect();
    assert!(
        bad.is_empty(),
        "a team path wrapper keeps the old <team>/<dir> math, which a New repo does not have. \
         Use team_view_dir (one team's view of a dir), resolve_content_path / \
         resolve_content_path_for_team (read one file), write_target (write one file), \
         layout_dirs (walk) or team_scoped_dir (a team's own folder). If the site really is \
         team-scoped, add it to ALLOWED with a reason:\n{}",
        bad.join("\n")
    );
}

#[test]
fn every_allowlist_entry_still_matches_a_call() {
    let found = hits();
    let stale: Vec<String> = ALLOWED
        .iter()
        .filter(|(file, name, _)| {
            !found
                .iter()
                .any(|(f, n, _)| f == file && (*name == "*" || n == name))
        })
        .map(|(file, name, _)| format!("{file}::{name}"))
        .collect();
    assert!(
        stale.is_empty(),
        "drop these unused ALLOWED entries: {stale:?}"
    );
}

#[test]
fn the_scan_skips_test_code_and_sees_a_live_call() {
    let clean = blank_cfg_test_items(&blank_comments_and_strings(
        "fn live() { path_to_team_content_dir(r, t); }\n\
         // path_to_team_config_dir(r, t)\n\
         const S: &str = \"path_to_team_notes_dir\";\n\
         #[cfg(test)]\nmod tests { fn t() { path_to_team_panes_dir(r, t); } }\n",
    ));
    let re = regex::Regex::new(WRAPPERS).unwrap();
    let found: Vec<&str> = re.find_iter(&clean).map(|m| m.as_str()).collect();
    assert_eq!(found, ["path_to_team_content_dir"]);
}
