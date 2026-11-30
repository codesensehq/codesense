// SPDX-License-Identifier: MIT
//! The frontend reaches main's tab remap and team rekey through the windows module, so an item a
//! satellite holds follows them.
//!
//! - **`remapTabPath(`** is called, outside `shared/stores/viewer-store.ts` (which defines it),
//!   only from `shared/windows/remap.ts`, which also remaps the satellite that holds the key.
//! - **`rekeyTeam(`** is called, outside `viewer-store.ts`, only from
//!   `shared/windows/rekey-team.ts`, which rekeys the registry first (`org-store.ts` calls
//!   `rekeyTeamEverywhere`).
//! - **Skipped:** test files (`*.test.*`, `*.spec.*`, anything under `test/`) and comment lines.
//!
//! A call is the name, then optional spaces, then `(`, as a method (`s.remapTabPath(`) or a bare
//! call. Point `CODESENSE_GUARD_ROOT` at another `src-tauri` to run it on that tree.

use codesense_guards::guard_support::app_root;
use regex::Regex;
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

/// The store that defines both.
const STORE: &str = "shared/stores/viewer-store.ts";

/// Each guarded call and the one file (under `../src`) that may make it.
const CALLERS: [(&str, &str); 2] = [
    ("remapTabPath", "shared/windows/remap.ts"),
    ("rekeyTeam", "shared/windows/rekey-team.ts"),
];

/// Whether a frontend file (relative to `../src`) is test code.
fn test_file(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    name.contains(".test.") || name.contains(".spec.") || file.starts_with("test/")
}

fn comment_line(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("//") || t.starts_with('*') || t.starts_with("/*")
}

/// Every call outside its one caller, as `src/<file>:<line>: ...`, for `(file, text)` sources.
fn violations(sources: &[(String, String)]) -> Vec<String> {
    let calls: Vec<(Regex, &str, &str)> = CALLERS
        .iter()
        .map(|(name, owner)| {
            let re = Regex::new(&format!(r"\b{name}\s*\(")).expect("call pattern");
            (re, *name, *owner)
        })
        .collect();
    let mut found = Vec::new();
    for (file, text) in sources {
        if test_file(file) || file == STORE {
            continue;
        }
        for (n, line) in text.lines().enumerate() {
            if comment_line(line) {
                continue;
            }
            for (re, name, owner) in &calls {
                if file != owner && re.is_match(line) {
                    found.push(format!(
                        "src/{file}:{}: calls `{name}(`; only src/{owner} calls it",
                        n + 1
                    ));
                }
            }
        }
    }
    found
}

fn frontend_root() -> PathBuf {
    app_root()
        .join("../src")
        .canonicalize()
        .expect("frontend src")
}

fn sources_under(root: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for entry in WalkDir::new(root)
        .sort_by_file_name()
        .into_iter()
        .filter_entry(|e| e.file_name() != "node_modules")
    {
        let entry = entry.expect("walk entry");
        let path = entry.path();
        if !path
            .extension()
            .is_some_and(|ext| ext == "ts" || ext == "tsx")
        {
            continue;
        }
        let file = path
            .strip_prefix(root)
            .unwrap()
            .to_string_lossy()
            .replace('\\', "/");
        out.push((file, fs::read_to_string(path).unwrap()));
    }
    out
}

#[test]
fn main_remaps_and_rekeys_only_through_the_windows_module() {
    let sources = sources_under(&frontend_root());
    assert!(sources.len() > 100, "scanned only {} files", sources.len());
    let found = violations(&sources);
    assert!(found.is_empty(), "{}", found.join("\n"));
}

#[test]
fn both_callers_exist_and_make_their_call() {
    let root = frontend_root();
    for (name, owner) in CALLERS {
        let text = fs::read_to_string(root.join(owner)).unwrap_or_default();
        assert!(
            Regex::new(&format!(r"\b{name}\s*\("))
                .unwrap()
                .is_match(&text),
            "src/{owner} no longer calls `{name}(`"
        );
    }
}

// --- the seeded cases ---------------------------------------------------------------------------

fn seeded(file: &str, text: &str) -> Vec<String> {
    violations(&[(file.to_owned(), text.to_owned())])
}

#[test]
fn a_method_call_from_another_file_fails() {
    let found = seeded(
        "features/nav/actions.ts",
        "const s = useViewerStore.getState();\ns.remapTabPath(team, a, b);\n",
    );
    assert_eq!(
        found,
        vec![
            "src/features/nav/actions.ts:2: calls `remapTabPath(`; only src/shared/windows/remap.ts calls it"
                .to_owned()
        ]
    );
}

#[test]
fn a_destructured_bare_call_and_a_spaced_call_fail() {
    let found = seeded(
        "shared/stores/org-store.ts",
        "const { rekeyTeam } = store;\nrekeyTeam(org, a, b);\nstore.rekeyTeam (org, a, b);\n",
    );
    assert_eq!(found.len(), 2, "{found:?}");
    assert!(found[0].starts_with("src/shared/stores/org-store.ts:2:"));
    assert!(found[1].starts_with("src/shared/stores/org-store.ts:3:"));
}

#[test]
fn the_owners_the_store_tests_and_comments_pass() {
    assert!(seeded("shared/windows/remap.ts", "s.remapTabPath(t, a, b);").is_empty());
    assert!(seeded("shared/windows/rekey-team.ts", "s.rekeyTeam(o, a, b);").is_empty());
    assert!(seeded(
        STORE,
        "remapTabPath: (t, a, b) => {\nget().rekeyTeam(o, a, b);"
    )
    .is_empty());
    assert!(seeded("features/nav/actions.test.ts", "s.remapTabPath(t, a, b);").is_empty());
    assert!(seeded(
        "features/nav/actions.ts",
        "// it calls remapTabPath(t, a, b)\n"
    )
    .is_empty());
}

#[test]
fn the_other_owner_does_not_cover_a_call() {
    let found = seeded("shared/windows/remap.ts", "s.rekeyTeam(o, a, b);");
    assert_eq!(found.len(), 1, "{found:?}");
}

#[test]
fn a_longer_name_is_not_the_call() {
    assert!(seeded(
        "features/nav/actions.ts",
        "remapTabPathLater(t);\nmyrekeyTeam(o);"
    )
    .is_empty());
}
