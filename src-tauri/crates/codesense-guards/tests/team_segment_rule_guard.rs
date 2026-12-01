// SPDX-License-Identifier: MIT
//! A team rename has one team-folder rule: `rewriteTeamSegment` in
//! `src/shared/windows/team-rekey.ts` and `rewrite_team_segment` in
//! `src-tauri/src/windows/item_key.rs`, pinned to each other by `fixtures/team-rekey.json`.
//!
//! The scan reads every `.rs`, `.ts` and `.tsx` source under the frontend's `src/`, the app's
//! `src/` and each crate's `src/`, test files and comment lines left out, and fails on a line
//! that spells the team folders `content`, `install`, `repos` and `libraries` together, as a
//! regex alternation, a list of strings or a match arm. A second copy of the rule could drift from the
//! fixture, so a rename would rewrite a ref on one side and not the other.
//!
//! The one named exception is `src/shared/lib/migrate-flatten-team-paths.ts`, the one-time
//! flatten of `/_team/<name>/` paths, which matches a different segment.
//!
//! Std-only apart from `regex` and `walkdir`, like the other guards: point
//! `CODESENSE_GUARD_ROOT` at another `src-tauri` to run it on that tree.

use codesense_guards::guard_support::app_root;
use std::path::Path;

/// The files that may spell the rule, relative to the repo root.
const ALLOWED: [&str; 3] = [
    "src/shared/windows/team-rekey.ts",
    "src-tauri/src/windows/item_key.rs",
    "src/shared/lib/migrate-flatten-team-paths.ts",
];

/// The team folders spelled together: a regex alternation, or quoted strings in a list or a
/// match arm.
fn rule() -> regex::Regex {
    regex::Regex::new(
        r#"content\s*\|\s*install\s*\|\s*repos\s*\|\s*libraries|["'`]content["'`]\s*[,|]\s*["'`]install["'`]\s*[,|]\s*["'`]repos["'`]\s*[,|]\s*["'`]libraries["'`]"#,
    )
    .unwrap()
}

/// Whether `label` is a test file the scan leaves out.
fn is_test(label: &str) -> bool {
    label.contains(".test.")
        || label.contains(".spec.")
        || label.ends_with("_tests.rs")
        || label.ends_with("/tests.rs")
        || label.contains("/tests/")
        || label.contains("/__tests__/")
}

/// The lines of `text` that spell the rule, comment lines left out, 1-based.
fn rule_lines(text: &str, rule: &regex::Regex) -> Vec<usize> {
    text.lines()
        .enumerate()
        .filter(|(_, line)| {
            let trimmed = line.trim_start();
            !(trimmed.starts_with("//") || trimmed.starts_with('*') || trimmed.starts_with("/*"))
        })
        .filter(|(_, line)| rule.is_match(line.split("//").next().unwrap_or("")))
        .map(|(n, _)| n + 1)
        .collect()
}

/// Every scanned source under `repo` as `(label, text)`.
fn sources(repo: &Path) -> Vec<(String, String)> {
    let mut roots = vec![repo.join("src"), repo.join("src-tauri/src")];
    if let Ok(crates) = std::fs::read_dir(repo.join("src-tauri/crates")) {
        roots.extend(crates.flatten().map(|entry| entry.path().join("src")));
    }
    let mut out = vec![];
    for root in roots {
        for entry in walkdir::WalkDir::new(&root).into_iter().flatten() {
            let path = entry.path();
            let is_code = path
                .extension()
                .is_some_and(|e| e == "rs" || e == "ts" || e == "tsx");
            if !is_code || !entry.file_type().is_file() {
                continue;
            }
            let label = path
                .strip_prefix(repo)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if is_test(&label) {
                continue;
            }
            if let Ok(text) = std::fs::read_to_string(path) {
                out.push((label, text));
            }
        }
    }
    out
}

#[test]
fn the_team_folder_rule_is_spelled_only_where_it_is_shared() {
    let repo = app_root().join("..");
    let rule = rule();
    let sources = sources(&repo);
    assert!(
        sources.iter().any(|(label, _)| label.ends_with(".ts")),
        "the scan read no .ts file under {}",
        repo.display()
    );
    let mut offenders = vec![];
    let mut spelled = vec![];
    for (label, text) in &sources {
        let lines = rule_lines(text, &rule);
        if lines.is_empty() {
            continue;
        }
        if ALLOWED.contains(&label.as_str()) {
            spelled.push(label.clone());
            continue;
        }
        offenders.extend(lines.into_iter().map(|n| format!("{label}:{n}")));
    }
    assert!(
        offenders.is_empty(),
        "the team-folder rule is spelled outside team-rekey.ts and item_key.rs; call \
         rewriteTeamSegment or rewrite_team_segment instead:\n{}",
        offenders.join("\n")
    );
    for shared in &ALLOWED[..2] {
        assert!(
            spelled.iter().any(|label| label == shared),
            "{shared} no longer spells the team-folder rule; update this guard with it"
        );
    }
}

#[test]
fn self_test_the_scan_finds_each_spelling_and_skips_comments_and_tests() {
    let rule = rule();
    let text = "const A = /(content|install|repos|libraries)/;\n\
                // (content|install|repos|libraries)\n\
                 * `content|install|repos|libraries`\n\
                const B: [&str; 4] = [\"content\", \"install\", \"repos\", \"libraries\"];\n\
                const C = ['content', 'install', 'repos', 'libraries'];\n\
                const D = [\"content\", \"install\"];\n\
                \"content\" | \"install\" | \"repos\" | \"libraries\" => true,\n";
    assert_eq!(rule_lines(text, &rule), [1, 4, 5, 7]);
    assert!(is_test("src/shared/windows/team-rekey.test.ts"));
    assert!(is_test("src-tauri/src/groups/rewrite_refs_tests.rs"));
    assert!(!is_test("src/shared/windows/team-rekey.ts"));
}
