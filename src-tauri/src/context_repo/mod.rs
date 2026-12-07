// SPDX-License-Identifier: MIT
//! Git primitives for Epic 31's context repo surface.
//!
//! This module holds every B-layer helper that operates on context repo
//! storage: URL normalization, scaffold helpers, worktree management,
//! remote reads, etc. It's deliberately a library module (no Tauri
//! commands, no AppHandle) so primitives can be unit-tested in isolation.
//! Downstream C-layer stories add thin Tauri command wrappers when they
//! need to expose these primitives to the frontend.

pub mod attachments_io;
pub(crate) mod branch_common;
pub(crate) mod caller_scope;
pub mod codesense_docs;
mod content;
pub mod context_attachments;
pub(crate) mod inheritance;
pub mod layout_resolver;
pub mod migrate_install_tree;
mod mutate;
pub mod org_bindings;
pub(crate) mod org_enumeration;
pub mod org_slug;
mod path;
pub mod pending_org_creates;
mod remove_worktree;
pub mod sample_source_repo;
mod scaffold;
pub mod scoped_key;
pub mod scratch_space;
pub(crate) mod store;
pub(crate) mod team_pause;
mod team_rename;
mod url;
mod workdir_write;
mod worktree;

#[cfg(test)]
pub(crate) mod test_fixtures;

// Re-exports are intentionally unused at merge time — downstream
// consumers live in stories C.2 (first-launch bootstrap), C.3
// (connect-to-org), C.4 (create-new-org flow), and later B stories.
// Suppress the unused-imports warning on the public surface so the
// module can ship standalone.
/// One team's `kind` dir as that team's view sees it: `<root>/<team>/<dir>` in an
/// Old or Mixed repo, the repo-level dir in a New one. Pure path math besides the
/// layout lookup; the dir need not exist, so write destinations resolve too.
pub(crate) fn team_view_dir(
    root: &std::path::Path,
    team: &str,
    kind: DirKind,
) -> std::path::PathBuf {
    match team_scoped_dir_unchecked(root, team, kind) {
        Some(dir) => dir,
        None => root.join(kind.dir_name()),
    }
}

fn team_scoped_dir_unchecked(
    root: &std::path::Path,
    team: &str,
    kind: DirKind,
) -> Option<std::path::PathBuf> {
    (detect_layout(root) != ContextLayout::New).then(|| root.join(team).join(kind.dir_name()))
}

#[cfg(test)]
pub(crate) use path::test_repo;

#[allow(unused_imports)]
pub use branch_common::with_branch_lock;
#[allow(unused_imports)]
pub use content::{
    bootstrap_workspace_content, seed_repo_content, BootstrapError, BootstrapResult, SeedError,
    SeedOutcome,
};
#[allow(unused_imports)]
pub use mutate::{
    apply_add_identity_to_person, apply_add_person_by_name, apply_registry_edit, check_team_parent,
    pr_copy, AppliedEdit, EditContext, PrCopy, RegistryEdit, RegistryEditError,
};
#[allow(unused_imports)]
pub use path::{
    classify_epic_worktree_path, classify_epic_worktree_path_with_branch, config_root,
    content_root, default_skeleton_dirs, derive_org_root, detect_layout,
    effective_managed_root_dir, install_root, invalidate_layout, layout_dirs, libraries_root,
    notes_root, org_slug_from_org_root, override_wins_key, panes_root, path_to_branch_workspace,
    path_to_epic_workspace, path_to_install_root, path_to_integration_worktree,
    path_to_managed_org_root, path_to_managed_source_clone, path_to_org_root,
    path_to_personal_libraries_dir, path_to_registry_file, path_to_repo_content_dir,
    path_to_repo_install_dir, path_to_team_config_dir, path_to_team_content_dir,
    path_to_team_install_dir, path_to_team_libraries_dir, path_to_team_notes_dir,
    path_to_team_panes_dir, path_to_team_repo_dir, path_to_user_attachments_file,
    path_to_user_home, path_to_user_org_bindings_file, path_to_user_pending_org_creates_file,
    path_to_worker_workspace, path_to_worktree_config, read_from_origin_head, resolve_content_path,
    resolve_content_path_for_team, resolve_default_branch, resolve_managed_clone_dir,
    team_config_dir_beside_content, team_panes_dir_beside_content, team_scoped_dir,
    try_path_to_repo_content_dir, try_path_to_repo_install_dir, try_path_to_worktree_config,
    write_target, ContextLayout, DefaultBranchError, DirKind, EpicWorktreeCoords, ReadError,
    ResolvedPath, Source, ATTACHMENTS_FILE, BMAD_OUTPUT_DIR, BRANCH_DIR, CLAUDE_CONFIG_DIR,
    CODESENSE_INTERNAL_DIR, CONFIG_DIR, EPIC_DIR, INSTALLS_DIR, INSTALL_DIR, LAYER_MARKER_DIRS,
    NOTES_DIR, ORGS_DIR, ORG_BINDINGS_FILE, PANES_DIR, PENDING_ORG_CREATES_FILE, PERSONAL_DIR,
    REPOS_DIR, SOURCES_DIR, TEAM_CONTENT_DIR, USERS_DIR, WORKER_DIR, WORKTREES_DIR,
};
#[allow(unused_imports)]
pub use remove_worktree::{
    remove_integration_worktree, RemoveWorktreeError, RemoveWorktreeOutcome,
};
#[allow(unused_imports)]
pub use scaffold::{scaffold_org_context_repo, ScaffoldError, ScaffoldOrgInputs, ScaffoldOutcome};
#[allow(unused_imports)]
pub use team_rename::{rename_team, RenameTeamOutcome};
#[allow(unused_imports)]
pub use url::{canonical_remote_key, normalize_source_repo_url, NormalizedRepoUrl, RepoUrlError};
#[allow(unused_imports)]
pub use workdir_write::{write_edit_to_workdir, write_edit_to_workdir_locked};
#[allow(unused_imports)]
pub use worktree::{
    add_integration_worktree, AddWorktreeError, AddWorktreeOutcome, IntegrationWorktreeResult,
};

#[cfg(test)]
mod team_wrapper_guard;

#[cfg(test)]
mod team_view_dir_tests {
    use super::*;

    #[test]
    fn old_and_mixed_repos_keep_the_team_dir_and_a_new_one_gets_the_root() {
        let old = test_repo(ContextLayout::Old, &["alpha"]);
        let mixed = test_repo(ContextLayout::Mixed, &["alpha"]);
        for repo in [&old, &mixed] {
            for kind in DirKind::ALL {
                assert_eq!(
                    team_view_dir(repo.path(), "alpha", kind),
                    repo.path().join("alpha").join(kind.dir_name())
                );
            }
        }
        let new = test_repo(ContextLayout::New, &[]);
        for kind in DirKind::ALL {
            assert_eq!(
                team_view_dir(new.path(), "alpha", kind),
                new.path().join(kind.dir_name())
            );
        }
    }
}
