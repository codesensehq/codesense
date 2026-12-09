// SPDX-License-Identifier: MIT
//! A context repo has one team. When a repo is created or attached with none, it gets
//! the default one, so the app always has a team to show and to save Shared agents to.
//! A repo that already has teams keeps them, and the active one stays active.
use std::path::Path;

use crate::context_repo::{codesense_docs, RegistryEdit};
use crate::domain::Principal;

/// The name of the team a context repo with no team gets.
pub const DEFAULT_CONTEXT_TEAM_NAME: &str = "shared";

/// Whether a just-created or just-attached repo needs the default team: it loaded, it
/// has no team at all (an archived team still counts), and it is not the read-only docs.
pub(crate) fn needs_default_team(result: &super::org::ConnectOrgResult) -> bool {
    !codesense_docs::is_docs_slug(&result.org_slug)
        && result
            .loaded_org
            .org
            .as_ref()
            .is_some_and(|org| org.teams.is_empty())
}

/// The registry edit that creates the default team. The local adapter fills in the
/// creator from the selected profile.
pub(crate) fn default_team_edit() -> RegistryEdit {
    RegistryEdit::CreateTeam {
        team_name: DEFAULT_CONTEXT_TEAM_NAME.to_string(),
        creator_id: 0,
        creator_username: String::new(),
        creator_display_name: None,
        creator_avatar_url: None,
    }
}

/// Give a repo with no team the default one, through the same edit as the UI's New
/// team, and return the result with the org reloaded. Best-effort: the repo is already
/// connected, so a failed create is logged and the result is returned unchanged.
pub(crate) async fn ensure_default_team<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    home: &Path,
    principal: &Principal,
    mut result: super::org::ConnectOrgResult,
) -> super::org::ConnectOrgResult {
    if !needs_default_team(&result) {
        return result;
    }
    if let Err(error) = super::registry_local::commit_registry_edit_for_profile(
        app,
        home,
        principal,
        &result.org_slug,
        default_team_edit(),
    )
    .await
    {
        log::warn!(
            "Context repo {} connected, but its {DEFAULT_CONTEXT_TEAM_NAME} team was not created: {error}",
            result.org_slug
        );
        return result;
    }
    result.loaded_org =
        super::registry::load_attached_org(&result.org_slug, Path::new(&result.org_root));
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn created(home: &Path, root: &Path) -> super::super::org::ConnectOrgResult {
        super::super::local_organization::create_at(
            home,
            &Principal::local_guest(),
            "Example",
            root,
        )
        .unwrap()
    }

    #[test]
    fn a_new_repo_with_no_team_needs_the_default_team() {
        let tmp = tempfile::tempdir().unwrap();
        let result = created(&tmp.path().join("state"), &tmp.path().join("context"));
        assert!(needs_default_team(&result));
    }

    #[test]
    fn the_docs_repo_and_an_unloadable_repo_never_get_one() {
        let tmp = tempfile::tempdir().unwrap();
        let mut result = created(&tmp.path().join("state"), &tmp.path().join("context"));
        let mut docs = result.clone();
        docs.org_slug = codesense_docs::bundle_info().slug.clone();
        assert!(!needs_default_team(&docs));
        result.loaded_org.org = None;
        assert!(!needs_default_team(&result));
    }

    #[tokio::test]
    async fn the_default_team_is_created_once_and_an_existing_team_is_kept() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("state");
        let root = tmp.path().join("context");
        let principal = Principal::local_guest();
        let (create_home, create_root) = (home.clone(), root.clone());
        let result = tokio::task::spawn_blocking(move || created(&create_home, &create_root))
            .await
            .unwrap();
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        super::super::registry_local::commit_registry_edit(
            app.handle(),
            &home,
            &principal,
            "example",
            default_team_edit(),
        )
        .await
        .unwrap();
        let loaded = super::super::registry::load_attached_org("example", &root);
        let names: Vec<_> = loaded
            .org
            .as_ref()
            .unwrap()
            .teams
            .iter()
            .map(|t| t.name.as_str())
            .collect();
        assert_eq!(names, [DEFAULT_CONTEXT_TEAM_NAME]);
        // Reloaded, the repo has its team, so nothing more is created.
        let reloaded = super::super::org::ConnectOrgResult {
            loaded_org: loaded,
            ..result
        };
        assert!(!needs_default_team(&reloaded));
    }
}
