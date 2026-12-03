// SPDX-License-Identifier: MIT
//! `window_open_in_main`: an open from a satellite's item lands in `main`.
//!
//! A one-item satellite has no room for a second item, so a link, an open-as-tab or a
//! cross-team open from its dashboard goes to the window [`resolve_target`] picks for a viewer
//! open (`main`), which is shown and focused and handles the open as its own. A shell window
//! opens its dashboard's files itself, so a call from one is refused `opens_in_caller`. A satellite may call this, so the
//! command checks what it is given itself: the caller is a registered window, the team is a
//! known team and the path is relative inside that team's content root (no `..`, no
//! absolute path, no `virtual://` tab). A refusal emits nothing and raises nothing.
//!
//! `window_team_content_root` answers a satellite's one other question about a team: where
//! its content root is. A satellite runs no org discovery, so it has no org list to find it
//! in; this reads it from the same known roots, and writes nothing.

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;

use super::label::MAIN_LABEL;
use super::lifecycle::{self, LifecycleHost};
use super::moves::MoveHost;
use super::registry::{Locked, WindowRegistry};
use super::target::{resolve_target, MainOnly, TargetAction};

/// To `main`: open `path` in `team`, as asked.
pub const OPEN_IN_MAIN_EVENT: &str = "window:open-in-main";

/// Refusals, sent to callers as written.
pub mod reason {
    pub const UNKNOWN_CALLER: &str = "unknown_caller";
    pub const UNKNOWN_TEAM: &str = "unknown_team";
    pub const BAD_PATH: &str = "bad_path";
    /// The caller is a shell window: its dashboard's opens land in it, not in `main`.
    pub const OPENS_IN_CALLER: &str = "opens_in_caller";
}

/// An open a satellite asks `main` for. `team` is a team key (`org:team`) and `path` is
/// relative to that team's content root.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenRequest {
    pub team: String,
    pub path: String,
    #[serde(default)]
    pub edit: bool,
    #[serde(default)]
    pub open_in_new_tab: bool,
    #[serde(default)]
    pub hash: Option<String>,
}

/// What `main` is sent: the same open with `path` resolved inside the team's content root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenInMain {
    pub team: String,
    pub path: String,
    pub edit: bool,
    pub open_in_new_tab: bool,
    pub hash: Option<String>,
}

/// `path` joined to `root`, when it is a plain relative path: not empty, not a
/// `virtual://` tab, not absolute, and with no `..`.
fn resolve_inside(root: &Path, path: &str) -> Option<PathBuf> {
    if str::is_empty(path) || path.contains("://") || path.contains('\\') {
        return None;
    }
    let relative = Path::new(path);
    let plain = Iterator::all(&mut relative.components(), |c| {
        matches!(c, Component::Normal(_) | Component::CurDir)
    });
    plain.then(|| root.join(relative))
}

/// Opens `request` in the window a viewer open lands in, for the window `caller`.
/// `content_root(org, team)` is the team's content root, `None` for a team that isn't known.
pub fn open_in_main(
    host: &impl LifecycleHost,
    registry: &WindowRegistry,
    caller: &str,
    request: OpenRequest,
    content_root: impl Fn(&str, &str) -> Option<PathBuf>,
) -> Result<(), String> {
    if !Locked::has_window(&WindowRegistry::locked(registry), caller) {
        return Err(reason::UNKNOWN_CALLER.to_owned());
    }
    let root = team_root(&request.team, content_root).ok_or(reason::UNKNOWN_TEAM)?;
    let path = resolve_inside(&root, &request.path).ok_or(reason::BAD_PATH)?;
    let viewer = TargetAction::Viewer {
        caller: caller.to_owned(),
    };
    let target = resolve_target(registry, viewer, None, &MainOnly)?;
    if target != MAIN_LABEL {
        return Err(reason::OPENS_IN_CALLER.to_owned());
    }
    let open = OpenInMain {
        team: request.team,
        path: path.to_string_lossy().into_owned(),
        edit: request.edit,
        open_in_new_tab: request.open_in_new_tab,
        hash: request.hash,
    };
    let payload = serde_json::to_value(open).map_err(|e| e.to_string())?;
    lifecycle::show_main(host);
    MoveHost::send_event(host, &target, OPEN_IN_MAIN_EVENT, payload);
    Ok(())
}

/// The content root of the team key `team` (`org:team`), `None` for a key with no team or
/// a team `content_root` doesn't know.
fn team_root(team: &str, content_root: impl Fn(&str, &str) -> Option<PathBuf>) -> Option<PathBuf> {
    match str::split_once(team, ':') {
        Some((org, name)) if !str::is_empty(org) && !str::is_empty(name) && name != "_none" => {
            content_root(org, name)
        }
        _ => None,
    }
}

/// The team's own content root among the known roots.
fn team_content_root<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    org: &str,
    team: &str,
) -> Option<PathBuf> {
    let roots = crate::context_query::known_roots(app);
    Iterator::find(&mut roots.into_iter(), |root| {
        root.layer == crate::context_query::model::Layer::Team
            && root.org.as_deref() == Some(org)
            && root.team.as_deref() == Some(team)
    })
    .map(|root| root.dir)
}

/// Opens `request` in `main` for the calling window. Any window may call it.
#[tauri::command]
pub fn window_open_in_main(
    app: tauri::AppHandle,
    window: tauri::Window,
    registry: State<'_, WindowRegistry>,
    request: OpenRequest,
) -> Result<(), String> {
    open_in_main(&app, &registry, window.label(), request, |org, team| {
        team_content_root(&app, org, team)
    })
}

/// The content root of the team key `team`, for a satellite's item. Any window may call it.
#[tauri::command]
pub fn window_team_content_root(app: tauri::AppHandle, team: String) -> Result<String, String> {
    team_root(&team, |org, name| team_content_root(&app, org, name))
        .map(|root| root.to_string_lossy().into_owned())
        .ok_or_else(|| reason::UNKNOWN_TEAM.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::windows::lifecycle::bench::{satellite, Fx, Host};
    use crate::windows::lifecycle::Lifecycle;

    const ROOT: &str = "/home/me/work/acme/docs/content";

    fn known(org: &str, team: &str) -> Option<PathBuf> {
        (org == "acme" && team == "docs").then(|| PathBuf::from(ROOT))
    }

    fn request(team: &str, path: &str) -> OpenRequest {
        OpenRequest {
            team: team.to_owned(),
            path: path.to_owned(),
            edit: false,
            open_in_new_tab: true,
            hash: Some("#plan".to_owned()),
        }
    }

    #[test]
    fn the_open_goes_to_main_only_and_shows_main() {
        let (reg, life) = (WindowRegistry::new(), Lifecycle::default());
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-x", &[]);
        host.clear();
        open_in_main(
            &host,
            &reg,
            "pane-x",
            request("acme:docs", "plans/a.html"),
            known,
        )
        .unwrap();
        assert_eq!(
            host.events(OPEN_IN_MAIN_EVENT),
            vec![(
                MAIN_LABEL.to_owned(),
                serde_json::json!({
                    "team": "acme:docs",
                    "path": format!("{ROOT}/plans/a.html"),
                    "edit": false,
                    "openInNewTab": true,
                    "hash": "#plan",
                })
            )]
        );
        assert_eq!(host.count(&Fx::MainShown), 1);
        assert_eq!(host.count(&Fx::AppShown), 1);
    }

    #[test]
    fn a_call_from_a_shell_window_is_refused_with_nothing_sent() {
        let (reg, life) = (WindowRegistry::new(), Lifecycle::default());
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-x", &[]);
        let attached = std::collections::BTreeSet::from(["acme".to_owned()]);
        reg.set_repo(&host, "pane-x", "acme".into(), &attached).unwrap();
        reg.set_layout(&host, "pane-x", "pane-x", Some("acme:fg-morning".into()))
            .unwrap();
        host.clear();
        let out = open_in_main(&host, &reg, "pane-x", request("acme:docs", "a.md"), known);
        assert_eq!(out, Err(reason::OPENS_IN_CALLER.to_owned()));
        assert!(host.events(OPEN_IN_MAIN_EVENT).is_empty());
        assert_eq!(host.count(&Fx::MainShown), 0);
    }

    #[test]
    fn a_call_from_an_unknown_window_is_refused() {
        let (reg, life) = (WindowRegistry::new(), Lifecycle::default());
        let host = Host::new(&reg, &life);
        let out = open_in_main(
            &host,
            &reg,
            "pane-gone",
            request("acme:docs", "a.md"),
            known,
        );
        assert_eq!(out, Err(reason::UNKNOWN_CALLER.to_owned()));
        assert!(host.fx.borrow().is_empty());
    }

    #[test]
    fn an_unknown_team_or_a_path_outside_its_root_is_refused_with_nothing_sent() {
        let (reg, life) = (WindowRegistry::new(), Lifecycle::default());
        let host = Host::new(&reg, &life);
        satellite(&host, "pane-x", &[]);
        host.clear();
        for (team, path, why) in [
            ("acme:other", "a.md", reason::UNKNOWN_TEAM),
            ("acme", "a.md", reason::UNKNOWN_TEAM),
            ("acme:_none", "a.md", reason::UNKNOWN_TEAM),
            ("acme:docs", "../secrets.md", reason::BAD_PATH),
            ("acme:docs", "plans/../../x.md", reason::BAD_PATH),
            ("acme:docs", "/etc/passwd", reason::BAD_PATH),
            ("acme:docs", "virtual://settings", reason::BAD_PATH),
            ("acme:docs", "", reason::BAD_PATH),
            ("acme:docs", "plans\\..\\x.md", reason::BAD_PATH),
        ] {
            let out = open_in_main(&host, &reg, "pane-x", request(team, path), known);
            assert_eq!(out, Err(why.to_owned()), "{team} {path}");
        }
        assert!(host.fx.borrow().is_empty(), "{:?}", host.fx.borrow());
    }

    #[test]
    fn a_team_key_finds_its_root_and_a_key_with_no_team_finds_none() {
        assert_eq!(team_root("acme:docs", known), Some(PathBuf::from(ROOT)));
        for team in ["acme:other", "acme", "acme:_none", ":docs", "acme:", ""] {
            assert_eq!(team_root(team, known), None, "{team}");
        }
    }

    #[test]
    fn the_request_reads_its_options_as_the_renderer_sends_them() {
        let parsed: OpenRequest = serde_json::from_value(serde_json::json!({
            "team": "acme:docs",
            "path": "a.md",
            "openInNewTab": true,
        }))
        .unwrap();
        assert_eq!(
            parsed,
            OpenRequest {
                team: "acme:docs".to_owned(),
                path: "a.md".to_owned(),
                edit: false,
                open_in_new_tab: true,
                hash: None,
            }
        );
    }
}
