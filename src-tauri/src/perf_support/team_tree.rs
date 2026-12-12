// SPDX-License-Identifier: MIT
//! A team-shaped org around a generated tree, so the scan scale harness lists a team's folder
//! as the app does: through the team's view, with that team as the caller.
//!
//! The org holds three teams. `child` owns the generated tree at `<org>/child/content`; its
//! parent team `parent` shares a few paths through `config/sharing.yml`, so the listing loops
//! one inherited layer as the app's does; `other` shares nothing. A few files sit under
//! `parent/content` and `other/content`, so inherited and other-team paths exist.
//!
//! The org's files are written here rather than through the inheritance test fixture, which
//! test builds alone hold.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::shaped_tree::{ShapeMix, ShapedTree};
use crate::commands::file_surface::ContentAccess;
use crate::context_repo::caller_scope::CallerScope;
use crate::context_repo::inheritance;

/// The org's slug, as its `org.yml` gives it.
pub(crate) const ORG_SLUG: &str = "acme/ctx";
/// The team whose content the harness lists.
pub(crate) const TEAM: &str = "child";

/// Files outside the listed team: each team's path under the org, and its text.
const TEAM_FILES: &[(&str, &str)] = &[
    ("parent/content/shared.md", "# Shared by the parent\n"),
    ("parent/content/secret.md", "# The parent's own\n"),
    (
        "parent/content/reviews/findings/parent-finding.md",
        "---\ntitle: Parent finding\nstatus: done\n---\n# Parent finding\n",
    ),
    ("other/content/secret.md", "# Another team's own\n"),
];

/// What the parent team shares with its child.
const PARENT_SHARING: &str = "share:\n  - content/shared.md\n  - content/reviews/findings/**\n";

/// Write the org's files at `org_root`: `org.yml`, `people.yml`, `teams.yml`, the parent's
/// `config/sharing.yml` and [`TEAM_FILES`]. Returns the org root canonical, so the harness's
/// paths have the shape the app's resolved paths have.
pub(crate) fn write_org(org_root: &Path) -> io::Result<PathBuf> {
    let files = [
        (
            "org.yml",
            "slug: acme/ctx\ndisplay_name: Acme\ncreated_at: \"2026-01-01T00:00:00Z\"\n",
        ),
        (
            "people.yml",
            "people:\n  - github_user_id: 1\n    github_username: harness\n",
        ),
        (
            "teams.yml",
            "teams:\n  - name: child\n    parent_team: parent\n  - name: parent\n  - name: other\n",
        ),
        ("parent/config/sharing.yml", PARENT_SHARING),
    ];
    for (relative, text) in files.iter().chain(TEAM_FILES) {
        let path = Path::join(org_root, relative);
        fs::create_dir_all(Path::parent(&path).unwrap_or(org_root))?;
        fs::write(&path, text)?;
    }
    fs::canonicalize(org_root)
}

/// The listed team's content folder under `org_root`.
pub(crate) fn content_dir(org_root: &Path) -> PathBuf {
    Path::join(org_root, TEAM).join("content")
}

/// Write the org at `org_root` and a `files`-file tree in `mix` as the listed team's content.
pub(crate) fn write_with(
    org_root: &Path,
    files: usize,
    mix: &ShapeMix,
    seed: u64,
) -> io::Result<ShapedTree> {
    let org_root = write_org(org_root)?;
    ShapedTree::write_with(&content_dir(&org_root), files, mix, seed)
}

/// The access the app builds for the listed team's own folder, with that team as the caller:
/// `access_for` after `for_page`, without the app. `content` is the team's content folder, under
/// a canonical org root.
pub(crate) fn access(content: &Path) -> Result<ContentAccess, String> {
    let org_root = Path::parent(content)
        .and_then(Path::parent)
        .ok_or_else(|| format!("{}: not a team's content folder", content.display()))?;
    let view = inheritance::team_view(org_root, ORG_SLUG, TEAM);
    let caller = CallerScope::Team(std::sync::Arc::clone(&view));
    let own = inheritance::TeamView::own_content(&view)
        .own_path()
        .ok_or("the team has no own content")?
        .to_path_buf();
    let selected = CallerScope::selected_view(&caller, view, TEAM)?;
    Ok(ContentAccess::new(own, Some(selected), caller))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_team_listing_has_the_apps_shape() {
        let tmp = tempfile::tempdir().unwrap();
        let mix = ShapeMix::measured();
        let tree = write_with(&tmp.path().join("org"), 200, &mix, 7).unwrap();
        let org_root = tmp.path().join("org").canonicalize().unwrap();
        let content = content_dir(&org_root);
        assert_eq!(tree.root().canonicalize().unwrap(), content);

        let access = access(&content).unwrap();
        let view = access.view.as_ref().unwrap();
        assert_eq!(
            view.own_content().own_path(),
            Some(access.own.as_path()),
            "the own layer is listed"
        );
        assert_eq!(access.own, content);
        let layers = access.layers();
        assert_eq!(layers.len(), 2, "the own layer and the parent's");
        assert_eq!(layers[1].1.as_deref(), Some("parent"));
        assert!(
            matches!(&access.caller, CallerScope::Team(caller) if caller.reader_team() == TEAM)
        );

        // The listing is not empty, and holds the parent's shared finding beside the team's.
        let folder = mix.review_folders()[0];
        let rows = access.lite_rows(Some(folder)).unwrap();
        assert!(rows.len() > 1, "{folder} lists the team's rows");
        let inherited: Vec<_> = rows
            .iter()
            .filter(|row| row.get("inheritedFrom").is_some())
            .map(|row| row["name"].as_str().unwrap())
            .collect();
        assert_eq!(inherited, ["parent-finding.md"]);
        let root = access.lite_rows(None).unwrap();
        assert!(root.iter().any(|row| row["name"] == "shared.md"));
        assert!(root.iter().all(|row| row["name"] != "secret.md"));
    }
}
