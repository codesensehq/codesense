// SPDX-License-Identifier: MIT
//! Each window stays on one repo: a new satellite takes `main`'s, and `window_set_repo` takes
//! registered attachments only.

use super::shell::{attached, on_repo};
use super::test_host::Recorder;
use super::*;

#[test]
fn a_new_satellite_takes_mains_repo() {
    let host = Recorder::default();
    let reg = on_repo(&host, &["sat-1"]);
    assert_eq!(reg.get_slice(MAIN_LABEL, "sat-1").unwrap().repo.as_deref(), Some("org-a"));
    reg.set_repo(&host, MAIN_LABEL, "org-b".into(), &attached()).unwrap();
    assert_eq!(
        reg.get_slice(MAIN_LABEL, "sat-1").unwrap().repo.as_deref(),
        Some("org-a"),
        "a satellite ignores main's later switch"
    );
}

#[test]
fn an_unregistered_repo_is_refused() {
    let host = Recorder::default();
    let reg = on_repo(&host, &[]);
    let out = reg.set_repo(&host, MAIN_LABEL, "gone".into(), &attached()).unwrap();
    assert_eq!(out, Some(RepoRefusal::RepoNotAttached));
    assert_eq!(reg.get_slice(MAIN_LABEL, MAIN_LABEL).unwrap().repo.as_deref(), Some("org-a"));
}

#[test]
fn window_set_repo_is_main_only() {
    let acl: serde_json::Value =
        serde_json::from_str(include_str!("command_acl.json")).unwrap();
    let names: Vec<&str> =
        acl.as_array().unwrap().iter().filter_map(|r| r["name"].as_str()).collect();
    assert!(names.contains(&"window_set_repo"));
}
