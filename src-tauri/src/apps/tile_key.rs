// SPDX-License-Identifier: MIT
//! An app tile's one identity: `app:private:<org>/<app>/<tile>` or
//! `app:team:<org>:<team>/<app>/<tile>` (`crate::groups::leaf_id`), for the page
//! `content/apps/<app>/tiles/<tile>.html` of the person's Private content or a team's. However
//! the file is named (`file:`, `doc:`, `docpath:`, a saved layout), it opens as that one tile,
//! never as a file's.
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use crate::groups::leaf_id::{leaf_ref_problem, org_team_rest, Layer};
use crate::records::binding::Binding;
use crate::records::schema::Scope;

const TILE_EXT: &str = ".html";

/// The app tile key a `doc:` or `docpath:` key names when its file is an app's tile; `None` for
/// any other key, which keeps its own identity.
pub(crate) fn canonical_key(leaf: &str) -> Option<String> {
    let key = if let Some(rest) = leaf.strip_prefix("doc:") {
        let (org, team, path) = org_team_rest(rest)?;
        let mut parts = path.split('/');
        let (app, tile) = match [(); 5].map(|()| parts.next()) {
            [Some("apps"), Some(app), Some("tiles"), Some(file), None] => {
                (app, file.strip_suffix(TILE_EXT)?)
            }
            _ => return None,
        };
        format!("app:team:{org}:{team}/{app}/{tile}")
    } else if let Some(rest) = leaf.strip_prefix("docpath:") {
        let (_, _, path) = org_team_rest(rest)?;
        return private_key_of_path(Path::new(path));
    } else {
        return None;
    };
    leaf_ref_problem(&key, Layer::Private)
        .is_none()
        .then_some(key)
}

/// The key of a page in the person's Private content of an org,
/// `…/users/<id>/scratch/orgs/<org>/content/apps/<app>/tiles/<tile>.html`; `None` for any other
/// path. An org is one or two segments.
pub(crate) fn private_key_of_path(path: &Path) -> Option<String> {
    let parts: Vec<&str> = path
        .components()
        .map(|c| match c {
            Component::Normal(part) => part.to_str(),
            _ => Some(""),
        })
        .collect::<Option<_>>()?;
    let n = parts.len();
    if n < 10 {
        return None;
    }
    let ["content", "apps", app, "tiles", file] = &parts[n - 5..] else {
        return None;
    };
    let tile = file.strip_suffix(TILE_EXT)?;
    let before = &parts[..n - 5];
    let at = before.iter().rposition(|p| *p == "orgs")?;
    if at < 3 || before[at - 1] != "scratch" || before[at - 3] != "users" {
        return None;
    }
    let org = before[at + 1..].join("/");
    let key = format!("app:private:{org}/{app}/{tile}");
    leaf_ref_problem(&key, Layer::Private)
        .is_none()
        .then_some(key)
}

/// An app tile key's parts: its scope, org, team (a team app's), app and tile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AppTileKey {
    pub(crate) scope: Scope,
    pub(crate) org: String,
    pub(crate) team: Option<String>,
    pub(crate) app: String,
    pub(crate) tile: String,
}

/// The parts of a valid app tile key; `None` for any other key.
pub(crate) fn parse(key: &str) -> Option<AppTileKey> {
    if leaf_ref_problem(key, Layer::Private).is_some() {
        return None;
    }
    let rest = key.strip_prefix("app:")?;
    let (scope, owner) = rest.split_once(':')?;
    let (owner, tile) = owner.rsplit_once('/')?;
    let (owner, app) = owner.rsplit_once('/')?;
    let (scope, org, team) = match scope {
        "private" => (Scope::Private, owner.to_owned(), None),
        _ => {
            let (org, team) = owner.rsplit_once(':')?;
            (Scope::Team, org.to_owned(), Some(team.to_owned()))
        }
    };
    Some(AppTileKey {
        scope,
        org,
        team,
        app: app.to_owned(),
        tile: tile.to_owned(),
    })
}

/// Where an app tile is: its page, the content folder it is served from, and its tab name.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedAppTile {
    pub path: String,
    pub content_root: String,
    pub title: String,
}

/// The page an app tile key names under `binding`'s roots, with its tab name from the manifest
/// (the app's id in title case when the manifest cannot be read).
pub(crate) fn resolve(binding: &Binding, key: &AppTileKey) -> Result<ResolvedAppTile, String> {
    let root = match key.scope {
        Scope::Private => binding.private_root.clone(),
        _ => binding.team_root.clone().ok_or_else(|| {
            format!(
                "the team {} has no content here",
                key.team.as_deref().unwrap_or("")
            )
        })?,
    };
    let content = crate::context_repo::content_root(&root);
    let package = content.join("apps").join(&key.app);
    let file = format!("tiles/{}{TILE_EXT}", key.tile);
    let path: PathBuf = package.join(&file);
    if !path.is_file() {
        return Err(format!("no app tile {} in apps/{}", file, key.app));
    }
    let title = match super::read_package(&package, key.scope).manifest {
        Ok(manifest) => {
            let tile = Iterator::find(
                &mut manifest.tiles.iter().map(super::manifest::TileEntry::decl),
                |t| t.file == file,
            );
            match tile {
                Some(tile) => manifest.tile_title(&tile),
                None => manifest.display_title(),
            }
        }
        Err(_) => title_case(&key.app),
    };
    Ok(ResolvedAppTile {
        path: path.to_string_lossy().into_owned(),
        content_root: content.to_string_lossy().into_owned(),
        title,
    })
}

/// An app's id as a name: `github-prs` reads "Github Prs".
pub(crate) fn title_case(app: &str) -> String {
    app.split(['-', '_'])
        .filter(|word| !str::is_empty(word))
        .map(|word| {
            let mut chars = word.chars();
            chars.next().map_or_else(String::new, |first| {
                first.to_uppercase().chain(chars).collect()
            })
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// The content folder an app's page is served from: the `content` folder holding its package.
/// `None` for a page that is not an app's tile.
pub(crate) fn content_root_of(document: &Path) -> Option<PathBuf> {
    let tiles = document.parent()?;
    let package = tiles.parent()?;
    let apps = package.parent()?;
    let content = apps.parent()?;
    let named = |dir: &Path, name: &str| dir.file_name().is_some_and(|n| n == name);
    (named(tiles, "tiles")
        && named(apps, "apps")
        && named(content, "content")
        && document
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(TILE_EXT)))
    .then(|| content.to_path_buf())
}

/// One installed app's tile, as the + menus list it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAppTile {
    /// Its tile key: `app:private:<org>/<app>/<tile>` or `app:team:<org>:<team>/<app>/<tile>`.
    pub key: String,
    /// Its tab name: the app's title, then the tile's (`Manifest::tile_title`).
    pub title: String,
    /// The package's `icon.svg` or `icon.png` as a data URI, when it has one.
    pub icon: Option<String>,
}

/// The icon files a package may hold, in the order they are looked for, with their media type.
const ICON_FILES: [(&str, &str); 2] = [("icon.svg", "image/svg+xml"), ("icon.png", "image/png")];
/// An icon larger than this is left out, so a menu row never carries a large image.
const MAX_ICON_BYTES: u64 = 64 * 1024;

fn icon_of(package: &Path) -> Option<String> {
    use base64::Engine as _;
    ICON_FILES.iter().find_map(|(name, mime)| {
        let path = package.join(name);
        let meta = std::fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || meta.len() > MAX_ICON_BYTES {
            return None;
        }
        let bytes = std::fs::read(&path).ok()?;
        let data = base64::engine::general_purpose::STANDARD.encode(bytes);
        Some(format!("data:{mime};base64,{data}"))
    })
}

/// Every installed app's tiles `binding` can see, Private first, then the team's, each package's
/// tiles in manifest order. A tile is listed only when its page `tiles/<tile>.html` is there; a
/// package that fails validation lists nothing. Read each time, so an install or a removal shows
/// at the next call.
pub(crate) fn installed_tiles(
    binding: &Binding,
    org: &str,
    team: Option<&str>,
) -> Vec<InstalledAppTile> {
    let mut rows = vec![];
    for (scope, package) in super::packages(binding) {
        let Ok(manifest) = &package.manifest else {
            continue;
        };
        let icon = icon_of(&package.dir);
        for entry in &manifest.tiles {
            let tile = entry.decl();
            let Some(stem) = tile
                .file
                .strip_prefix("tiles/")
                .and_then(|file| file.strip_suffix(TILE_EXT))
            else {
                continue;
            };
            if stem.contains('/') || !package.dir.join(&tile.file).is_file() {
                continue;
            }
            let key = match (scope, team) {
                (Scope::Private, _) => format!("app:private:{org}/{}/{stem}", package.folder),
                (_, Some(team)) => format!("app:team:{org}:{team}/{}/{stem}", package.folder),
                (_, None) => continue,
            };
            if leaf_ref_problem(&key, Layer::Private).is_some() {
                continue;
            }
            rows.push(InstalledAppTile {
                key,
                title: manifest.tile_title(&tile),
                icon: icon.clone(),
            });
        }
    }
    rows
}

/// `list_app_tiles`: every installed app's tiles in `org`'s Private content and `team`'s, for
/// the + menus.
#[tauri::command]
pub async fn list_app_tiles<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    org: String,
    team: Option<String>,
) -> Result<Vec<InstalledAppTile>, String> {
    let (home, user_id) = crate::commands::route_to_context::resolve_ambient(&app).await?;
    let binding = Binding::from_context(&home, &user_id.into(), &org, team.as_deref())?;
    Ok(installed_tiles(&binding, &org, team.as_deref()))
}

/// `resolve_app_tile`: the page, content folder and tab name of an app tile key.
#[tauri::command]
pub async fn resolve_app_tile<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    key: String,
) -> Result<ResolvedAppTile, String> {
    let parsed = parse(&key).ok_or_else(|| format!("{key:?} is not an app tile key"))?;
    let (home, user_id) = crate::commands::route_to_context::resolve_ambient(&app).await?;
    let binding =
        Binding::from_context(&home, &user_id.into(), &parsed.org, parsed.team.as_deref())?;
    resolve(&binding, &parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_doc_or_docpath_key_of_an_app_page_is_the_app_tile() {
        assert_eq!(
            canonical_key("doc:acme/app:core/apps/github-prs/tiles/pulls.html").as_deref(),
            Some("app:team:acme/app:core/github-prs/pulls")
        );
        assert_eq!(
            canonical_key(
                "docpath:acme:core//h/users/42/scratch/orgs/acme/app/content/apps/gmail/tiles/inbox.html"
            )
            .as_deref(),
            Some("app:private:acme/app/gmail/inbox")
        );
        assert_eq!(
            canonical_key("docpath:acme:core//h/users/42/scratch/orgs/acme/content/apps/gmail/tiles/inbox.html")
                .as_deref(),
            Some("app:private:acme/gmail/inbox")
        );
        for other in [
            "doc:acme:core/notes/plan.md",
            "doc:acme:core/apps/gmail/inbox.html",
            "doc:acme:core/apps/gmail/tiles/inbox.md",
            "doc:acme:core/x/apps/gmail/tiles/inbox.html",
            "docpath:acme:core//work/repo/content/apps/gmail/tiles/inbox.html",
            "agent:acme:core/dev",
        ] {
            assert_eq!(canonical_key(other), None, "{other}");
        }
    }

    #[test]
    fn an_app_tile_key_reads_back_as_its_parts() {
        let key = parse("app:team:acme/app:core/github-prs/pulls").unwrap();
        assert_eq!(key.scope, Scope::Team);
        assert_eq!(
            (key.org.as_str(), key.team.as_deref()),
            ("acme/app", Some("core"))
        );
        assert_eq!(
            (key.app.as_str(), key.tile.as_str()),
            ("github-prs", "pulls")
        );
        let key = parse("app:private:acme/gmail/inbox").unwrap();
        assert_eq!((key.scope, key.team), (Scope::Private, None));
        assert!(parse("doc:acme:core/a.md").is_none());
    }

    #[test]
    fn an_app_page_is_served_from_its_own_content_folder() {
        assert_eq!(
            content_root_of(Path::new(
                "/h/scratch/orgs/acme/content/apps/gmail/tiles/inbox.html"
            )),
            Some(PathBuf::from("/h/scratch/orgs/acme/content"))
        );
        assert_eq!(
            content_root_of(Path::new("/h/content/notes/inbox.html")),
            None
        );
    }

    #[test]
    fn the_example_gmail_tile_resolves_with_its_tab_name() {
        let dir = tempfile::tempdir().unwrap();
        let example = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../codesense-docs/getting-started/content/examples/apps/gmail");
        let package = dir.path().join("content/apps/gmail");
        std::fs::create_dir_all(package.join("tiles")).unwrap();
        std::fs::copy(example.join("app.yaml"), package.join("app.yaml")).unwrap();
        std::fs::copy(
            example.join("tiles/inbox.html"),
            package.join("tiles/inbox.html"),
        )
        .unwrap();
        let binding = Binding {
            caller: Default::default(),
            profile: "42".into(),
            org: "acme".into(),
            team: None,
            private_root: dir.path().to_path_buf(),
            scratch_repo: dir.path().to_path_buf(),
            team_root: None,
        };
        let resolved = resolve(&binding, &parse("app:private:acme/gmail/inbox").unwrap()).unwrap();
        assert_eq!(resolved.title, "Gmail Inbox");
        assert!(resolved
            .path
            .ends_with("content/apps/gmail/tiles/inbox.html"));
        assert_eq!(
            PathBuf::from(&resolved.content_root),
            dir.path().join("content")
        );
    }
}
