// SPDX-License-Identifier: MIT
//! No mock keychain for the Browser's engine.
//!
//! The Browser's profile encrypts its cookies with a key macOS keeps in the person's Keychain.
//! Chromium's mock-keychain switch (`--use-mock-keychain`) swaps that for a fixed key, so anyone
//! with the profile's files could read every login: it must never reach the engine's command line.
//! The engine refuses to start with one (`is_mock_keychain_switch` in `src/browser/engine.rs`,
//! the one file allowed to name it); this guard fails on any other mention, in the app's Rust
//! sources, its frontend, its scripts or its Tauri configs.
//!
//! Std-only, like the other guards: point `CODESENSE_GUARD_ROOT` at another `src-tauri` to run it
//! on that tree.

use codesense_guards::guard_support::app_root;
use std::fs;
use std::path::{Path, PathBuf};

/// The engine's own refusal (and its test), which has to name the switch to refuse it.
const ALLOWED: &str = "src/browser/engine.rs";

/// Whether `text` names a mock-keychain switch, however it is spelled.
fn names_mock_keychain(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("mock-keychain") || lower.contains("mock_keychain") || lower.contains("mockkeychain")
}

fn files_under(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if path.is_dir() {
            if name != "node_modules" && name != "target" && !name.starts_with('.') {
                files_under(&path, out);
            }
        } else if [".rs", ".ts", ".tsx", ".mjs", ".js", ".sh", ".json", ".toml"]
            .iter()
            .any(|ext| name.ends_with(ext))
        {
            out.push(path);
        }
    }
}

#[test]
fn no_mock_keychain_switch_reaches_the_engine() {
    let app = app_root();
    let repo = app.join("..");
    let mut files = Vec::new();
    for dir in [app.join("src"), app.join("crates"), repo.join("src"), repo.join("scripts")] {
        files_under(&dir, &mut files);
    }
    // The Tauri configs, which could pass arguments to the app.
    for entry in fs::read_dir(&app).expect("read src-tauri").flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "json") {
            files.push(path);
        }
    }
    let this_guard = Path::new(file!()).file_name().unwrap();
    let offenders: Vec<String> = files
        .iter()
        .filter(|path| path.file_name() != Some(this_guard))
        .filter(|path| !path.ends_with(ALLOWED))
        .filter(|path| fs::read_to_string(path).is_ok_and(|text| names_mock_keychain(&text)))
        .map(|path| path.display().to_string())
        .collect();
    assert!(
        offenders.is_empty(),
        "a mock-keychain switch would store the Browser's cookies under a fixed key; remove it \
         from:\n{}",
        offenders.join("\n")
    );
    // The engine still refuses one: the allowed file names it.
    let engine = fs::read_to_string(app.join(ALLOWED)).expect("read the engine");
    assert!(engine.contains("fn is_mock_keychain_switch"), "the engine's refusal is gone");
}

#[test]
fn every_spelling_is_caught() {
    for text in ["--use-mock-keychain", "USE_MOCK_KEYCHAIN=1", "useMockKeychain: true"] {
        assert!(names_mock_keychain(text), "{text}");
    }
    assert!(!names_mock_keychain("--use-keychain"));
}
