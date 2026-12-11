// SPDX-License-Identifier: MIT
//! The page bridge's location verbs: which content root a page lives in
//! (`codesense.context()`), and where a page may open a file
//! (`codesense.openFile`).
//!
//! Every answer comes from the user's known content roots — the context
//! index's footprint (each synced team's `content/`, each org's private space,
//! all-orgs content) — so a page can never name an arbitrary filesystem path.
//! The page itself never supplies its own location: the trusted host passes the
//! page path it renders.

use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use crate::context_query::index::IndexRoot;
use crate::context_query::model::Layer;

#[cfg(test)]
mod caller_scope_tests;
mod guide_story;
#[cfg(test)]
mod upstream_tests;

/// Where a page or file sits in the footprint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentLocation {
    /// `None` for all-orgs content.
    pub org: Option<String>,
    /// `None` for private and all-orgs content.
    pub team: Option<String>,
    pub layer: Layer,
    /// The content root's absolute directory.
    pub content_root: String,
}

/// A file a page may open, resolved inside a team's content root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenTarget {
    /// Absolute path of the file.
    pub path: String,
    pub org: String,
    pub team: String,
    pub content_root: String,
}

fn path_str(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

fn location(root: &IndexRoot) -> ContentLocation {
    ContentLocation {
        org: root.org.clone(),
        team: root.team.clone(),
        layer: root.layer,
        content_root: path_str(&root.dir),
    }
}

/// The deepest root `path` sits under. A path with `.` or `..` components is
/// never inside a root. An existing path must also resolve (through symlinks)
/// inside that root's resolved directory, so a link inside a root that points
/// out of it doesn't count; a root reached through a link still matches.
pub(crate) fn root_of<'a>(roots: &'a [IndexRoot], path: &Path) -> Option<&'a IndexRoot> {
    if path
        .components()
        .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return None;
    }
    let real = std::fs::canonicalize(path).ok();
    let lexical = roots
        .iter()
        .filter(|r| path.starts_with(&r.dir))
        .max_by_key(|r| r.dir.components().count());
    if let Some(root) = lexical {
        let Some(real) = &real else {
            return Some(root);
        };
        let resolved_root = std::fs::canonicalize(&root.dir).unwrap_or_else(|_| root.dir.clone());
        return real.starts_with(&resolved_root).then_some(root);
    }
    let real = real?;
    roots
        .iter()
        .filter_map(|r| {
            std::fs::canonicalize(&r.dir)
                .ok()
                .filter(|d| real.starts_with(d))
                .map(|d| (r, d.components().count()))
        })
        .max_by_key(|(_, depth)| *depth)
        .map(|(r, _)| r)
}

/// The content root the page at `page` lives in, or `None` outside every root.
pub(crate) fn doc_context(roots: &[IndexRoot], page: &str) -> Option<ContentLocation> {
    if page.is_empty() {
        return None;
    }
    root_of(roots, Path::new(page)).map(location)
}

/// A frame's source can be a pane beside content while its host uses a team's
/// content root. Use the document's own location before the host's fallback.
pub(crate) fn frame_source_context(
    roots: &[IndexRoot],
    page: &str,
    content_root: &str,
) -> Option<ContentLocation> {
    doc_context(roots, page)
        .or_else(|| {
            Path::new(page)
                .ancestors()
                .find(|dir| {
                    dir.file_name()
                        .is_some_and(|name| name == crate::context_repo::PANES_DIR)
                })
                .and_then(|dir| dir.parent())
                .and_then(|dir| doc_context(roots, &dir.join("content").to_string_lossy()))
        })
        .or_else(|| doc_context(roots, content_root))
}

/// Join a page-supplied relative path onto `root`, refusing any `..` that
/// would climb out of it and any absolute or prefixed component.
pub(crate) fn join_inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let mut out = root.to_path_buf();
    let mut depth = 0usize;
    for c in Path::new(rel).components() {
        match c {
            Component::Normal(s) => {
                out.push(s);
                depth += 1;
            }
            Component::CurDir => {}
            Component::ParentDir if depth > 0 => {
                out.pop();
                depth -= 1;
            }
            _ => return Err(format!("refused: {rel} leaves its content root")),
        }
    }
    if depth == 0 {
        return Err("refused: a file path is required".into());
    }
    Ok(out)
}

/// Lexically drop `.`/`..` from an absolute path (no filesystem access).
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in path.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

/// Resolve what a page asked to open to a file inside a TEAM content root.
///
/// - `team` given: `path` is relative to that team's content root, in the
///   page's own org (an absolute `path` must already sit inside that root).
/// - no `team`, absolute `path`: it must sit inside a known team content root.
/// - no `team`, relative `path`: it resolves against the page's own content
///   root (as a link in the page does).
///
/// The file must exist, and its real (symlink-resolved) location must still be
/// inside the root. Private-space and all-orgs content is not opened this way.
#[cfg(test)]
pub(crate) fn resolve_open_target(
    roots: &[IndexRoot],
    page: &str,
    path: &str,
    team: Option<&str>,
) -> Result<OpenTarget, String> {
    resolve_open_target_for(roots, page, path, team, &Default::default())
}

pub(crate) fn resolve_open_target_for(
    roots: &[IndexRoot],
    page: &str,
    path: &str,
    team: Option<&str>,
    scope: &crate::context_repo::caller_scope::CallerScope,
) -> Result<OpenTarget, String> {
    let (root, file) = locate_open_target(roots, page, path, team)?;
    if !matches!(scope, crate::context_repo::caller_scope::CallerScope::Human) {
        scope.existing(&file)?;
    }
    let real =
        std::fs::canonicalize(&file).map_err(|_| format!("not-found: {}", path_str(&file)))?;
    let real_root = std::fs::canonicalize(&root.dir)
        .map_err(|_| format!("not-found: {}", path_str(&root.dir)))?;
    if !real.starts_with(&real_root) {
        return Err(format!(
            "refused: {} links outside the team's content root",
            str::trim(path)
        ));
    }
    if !real.is_file() {
        return Err(format!("not-found: {} is not a file", path_str(&file)));
    }
    let (Some(org), Some(team)) = (root.org.clone(), root.team.clone()) else {
        return Err("refused: the content root has no team".into());
    };
    Ok(OpenTarget {
        path: path_str(&file),
        org,
        team,
        content_root: path_str(&root.dir),
    })
}

/// A file a page asked to open that this Mac's clone lacks, as the team's remote has it: read
/// from origin's default branch after a fetch, never written to the clone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpstreamFile {
    #[serde(flatten)]
    pub target: OpenTarget,
    /// The remote branch it was read from, e.g. `origin/main`.
    pub branch: String,
    pub text: String,
}

/// How long the fetch before an upstream read may take.
const UPSTREAM_FETCH_BOUND: std::time::Duration = std::time::Duration::from_secs(20);
/// The largest file shown from the remote.
const UPSTREAM_MAX_BYTES: usize = 4 * 1024 * 1024;

/// What [`resolve_open_target_for`] would open, for a file the clone here lacks: the remote is
/// fetched (fetch only: the working tree, index and branches stay as they are; agents do the
/// git), then the file is read from origin's default branch. `not-found` when it is missing
/// there too, with why the fetch failed when it did.
pub(crate) fn resolve_upstream_file(
    home: &Path,
    roots: &[IndexRoot],
    page: &str,
    path: &str,
    team: Option<&str>,
    scope: &crate::context_repo::caller_scope::CallerScope,
) -> Result<UpstreamFile, String> {
    let (root, file) = locate_open_target(roots, page, path, team)?;
    if !matches!(scope, crate::context_repo::caller_scope::CallerScope::Human) {
        crate::context_repo::caller_scope::CallerScope::require(scope, &file)?;
    }
    let missing = || format!("not-found: {}", path_str(&file));
    if Path::exists(&file) {
        return Err(format!(
            "refused: {} is on this Mac; open it there",
            path_str(&file)
        ));
    }
    let (Some(org), Some(team)) = (root.org.clone(), root.team.clone()) else {
        return Err("refused: the content root has no team".into());
    };
    let repo = git2::Repository::discover(&root.dir).map_err(|_| missing())?;
    let workdir = git2::Repository::workdir(&repo)
        .ok_or_else(missing)?
        .to_path_buf();
    drop(repo);
    // The file's path in the repo: the content root's place in the checkout, then the file's
    // place in the root (both lexical below the root, which `locate_open_target` checked).
    let real_root = std::fs::canonicalize(&root.dir).map_err(|_| missing())?;
    let real_work = std::fs::canonicalize(&workdir).map_err(|_| missing())?;
    let rel = Path::join(
        Path::strip_prefix(&real_root, &real_work).map_err(|_| missing())?,
        Path::strip_prefix(&file, &root.dir).map_err(|_| missing())?,
    );
    let fetch_failed = crate::attribution::history::HistorySource::at(&workdir)
        .ok_or_else(missing)?
        .fetch(home, None, UPSTREAM_FETCH_BOUND)
        .err();
    let unreachable = || match fetch_failed {
        Some(reason) => format!(
            "{} (the team's remote could not be read: {reason})",
            missing()
        ),
        None => missing(),
    };
    // Opened after the fetch, so its objects are seen.
    let repo = git2::Repository::open(&workdir).map_err(|_| missing())?;
    let (refname, oid) =
        crate::attribution::history::default_branch_ref(&repo).ok_or_else(unreachable)?;
    let tree =
        git2::Commit::tree(&git2::Repository::find_commit(&repo, oid).map_err(|_| unreachable())?)
            .map_err(|_| unreachable())?;
    let entry = git2::Tree::get_path(&tree, &rel).map_err(|_| unreachable())?;
    let blob = git2::Repository::find_blob(&repo, git2::TreeEntry::id(&entry))
        .map_err(|_| format!("not-found: {} is not a file", path_str(&file)))?;
    let bytes = git2::Blob::content(&blob);
    if <[u8]>::len(bytes) > UPSTREAM_MAX_BYTES {
        return Err(format!(
            "refused: {} is on the team's remote, but it is too large to show before it is on this Mac",
            path_str(&file)
        ));
    }
    let text = std::str::from_utf8(bytes)
        .ok()
        .filter(|text| !str::contains(text, '\0'))
        .ok_or_else(|| {
            format!(
                "refused: {} is on the team's remote, but only text files show before they are on this Mac",
                path_str(&file)
            )
        })?;
    Ok(UpstreamFile {
        target: OpenTarget {
            path: path_str(&file),
            org,
            team,
            content_root: path_str(&root.dir),
        },
        branch: format!(
            "origin/{}",
            crate::attribution::history::default_branch_name(&refname)
        ),
        text: str::to_owned(text),
    })
}

/// `codesense.openFile`, for a file the page's open found missing here: fetch the team's
/// remote and read it from there (see [`resolve_upstream_file`]). Opening it is the app's job.
#[tauri::command]
pub async fn bridge_open_target_upstream<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    page: String,
    path: String,
    team: Option<String>,
    frame_id: Option<String>,
) -> Result<UpstreamFile, String> {
    let scope =
        crate::context_repo::caller_scope::for_page(&app, Some(&page), frame_id.as_deref())?;
    let (home, _) = super::route_to_context::resolve_ambient(&app).await?;
    super::await_blocking("bridge_open_target_upstream", move || {
        let roots = crate::context_query::known_roots(&app);
        resolve_upstream_file(&home, &roots, &page, &path, team.as_deref(), &scope)
    })
    .await
}

/// The team content root and the file inside it that `path` names for the page at `page`,
/// before anything reads the disk: what [`resolve_open_target_for`] and
/// [`resolve_upstream_file`] both check first.
fn locate_open_target<'a>(
    roots: &'a [IndexRoot],
    page: &str,
    path: &str,
    team: Option<&str>,
) -> Result<(&'a IndexRoot, PathBuf), String> {
    let path = path.trim();
    if path.is_empty() {
        return Err("refused: a file path is required".into());
    }
    let page_root = if page.is_empty() {
        None
    } else {
        root_of(roots, Path::new(page))
    };
    let (root, file) = match team {
        Some(team) => {
            let org = page_root
                .and_then(|r| r.org.as_deref())
                .ok_or("refused: this page is in no org, so it cannot name a team")?;
            let root = roots
                .iter()
                .find(|r| {
                    r.layer == Layer::Team
                        && r.org.as_deref() == Some(org)
                        && r.team.as_deref() == Some(team)
                })
                .ok_or_else(|| format!("refused: no synced team {team:?} in org {org:?}"))?;
            let file = if Path::new(path).is_absolute() {
                normalize(Path::new(path))
            } else {
                join_inside(&root.dir, path)?
            };
            (root, file)
        }
        None if Path::new(path).is_absolute() => {
            let file = normalize(Path::new(path));
            let root = root_of(roots, &file)
                .ok_or_else(|| format!("refused: {path} is not inside a known content root"))?;
            (root, file)
        }
        None => {
            let root = page_root.ok_or(
                "refused: a relative path needs a page inside a content root; pass {team, path}",
            )?;
            (root, join_inside(&root.dir, path)?)
        }
    };
    if root.layer != Layer::Team {
        return Err(format!(
            "refused: {} is not team content (private and all-orgs files are not opened from a page)",
            path_str(&file)
        ));
    }
    if !file.starts_with(&root.dir) || file == root.dir {
        return Err(format!(
            "refused: {path} is not inside the team's content root"
        ));
    }
    Ok((root, file))
}

/// What `codesense.openFile` resolves for a page. The pinned setup page (`guide`) may open a
/// story under a synced team's `stories/` and nothing else, whatever its own scope admits;
/// every other page takes the scoped route.
pub(crate) fn resolve_open_target_granted(
    guide: bool,
    roots: &[IndexRoot],
    page: &str,
    path: &str,
    team: Option<&str>,
    scope: &crate::context_repo::caller_scope::CallerScope,
) -> Result<OpenTarget, String> {
    if guide {
        return guide_story::resolve(roots, path, team);
    }
    resolve_open_target_for(roots, page, path, team, scope)
}

/// Whether the frame is the pinned setup page: its document is read and hashed again here,
/// so a file replaced since the frame was minted loses the grant.
async fn holds_guide_grant<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    frame_id: Option<&str>,
    pages: &[crate::verbs::foreman_launch::Page],
) -> bool {
    use crate::dashboard_stream::frame::FrameStore;
    use tauri::Manager;
    let (Some(id), Some(frames)) = (frame_id, app.try_state::<std::sync::Arc<FrameStore>>()) else {
        return false;
    };
    let Some(frame) = FrameStore::by_id(&frames, id) else {
        return false;
    };
    // The page's own top-level frame only, as the pin was earned at mint: never a child, never a
    // baseline view (which renders a committed blob), and never a frame that lacks the grant
    // its bytes earned. The cheap checks come first, so the common page never resolves the docs
    // checkout.
    if frame.parent_frame.is_some()
        || frame.grant.slot == "baseline"
        || !frame
            .effective_grant
            .iter()
            .any(|held| held == crate::verbs::foreman_launch::CAPABILITY)
        || !path_str(Path::new(&frame.document_path))
            .ends_with(crate::verbs::foreman_launch::GUIDE_PAGE)
    {
        return false;
    }
    let Ok((home, principal)) = super::route_to_context::resolve_ambient(app).await else {
        return false;
    };
    let docs_root = crate::context_repo::codesense_docs::docs_root(&home, &principal.into());
    crate::verbs::foreman_launch::is_guide_page_in(pages, &docs_root, &frame.document_path)
}

/// `codesense.context()`: the content root (org, team, layer) the page at
/// `page` lives in; `null` for a page outside every known root.
#[tauri::command]
pub async fn bridge_doc_context(
    app: tauri::AppHandle,
    page: String,
) -> Result<Option<ContentLocation>, String> {
    super::await_blocking("bridge_doc_context", move || {
        let roots = crate::context_query::known_roots(&app);
        Ok(doc_context(&roots, &page))
    })
    .await
}

/// `codesense.openFile`: validate and resolve a file the page at `page` asked to
/// open (see [`resolve_open_target`]). Opening it is the app's job.
#[tauri::command]
pub async fn bridge_resolve_open_target<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    page: String,
    path: String,
    team: Option<String>,
    frame_id: Option<String>,
) -> Result<OpenTarget, String> {
    open_target_for_frame(
        &app,
        page,
        path,
        team,
        frame_id,
        crate::verbs::foreman_launch::PAGES,
    )
    .await
}

/// [`bridge_resolve_open_target`] with the page list the setup page is pinned in.
async fn open_target_for_frame<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    page: String,
    path: String,
    team: Option<String>,
    frame_id: Option<String>,
    pages: &[crate::verbs::foreman_launch::Page],
) -> Result<OpenTarget, String> {
    use crate::context_repo::caller_scope::CallerScope;
    let guide = holds_guide_grant(app, frame_id.as_deref(), pages).await;
    // The setup page's route never reads a scope, so none is built for it.
    let scope = if guide {
        CallerScope::Unknown
    } else {
        crate::context_repo::caller_scope::for_page(app, Some(&page), frame_id.as_deref())?
    };
    let app = app.clone();
    super::await_blocking("bridge_resolve_open_target", move || {
        let roots = crate::context_query::known_roots(&app);
        resolve_open_target_granted(guide, &roots, &page, &path, team.as_deref(), &scope)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fx {
        _tmp: tempfile::TempDir,
        roots: Vec<IndexRoot>,
        backend: PathBuf,
        web: PathBuf,
        private: PathBuf,
        outside: PathBuf,
    }

    fn write(p: &Path) {
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "---\nstatus: todo\n---\n").unwrap();
    }

    fn fx() -> Fx {
        let tmp = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(tmp.path()).unwrap();
        let backend = base.join("orgs/acme/ctx/backend/content");
        let web = base.join("orgs/acme/ctx/web/content");
        let other_org = base.join("orgs/globex/ctx/web/content");
        let private = base.join("scratch/orgs/acme/content");
        let outside = base.join("elsewhere");
        write(&backend.join("e/SW-1.md"));
        write(&web.join("e/WEB-1.md"));
        write(&other_org.join("GX-1.md"));
        write(&private.join("mine.md"));
        write(&outside.join("secret.md"));
        let root = |dir: &Path, org: Option<&str>, team: Option<&str>, layer| IndexRoot {
            dir: dir.to_path_buf(),
            org: org.map(String::from),
            team: team.map(String::from),
            layer,
        };
        let roots = vec![
            root(&backend, Some("acme"), Some("backend"), Layer::Team),
            root(&web, Some("acme"), Some("web"), Layer::Team),
            root(&other_org, Some("globex"), Some("web"), Layer::Team),
            root(&private, Some("acme"), None, Layer::Private),
        ];
        Fx {
            _tmp: tmp,
            roots,
            backend,
            web,
            private,
            outside,
        }
    }

    fn page(fx: &Fx) -> String {
        // A pane anchors at its content root, as the host passes it.
        path_str(&fx.backend.join("board.html"))
    }

    #[test]
    fn context_names_the_root_a_page_lives_in() {
        let fx = fx();
        let ctx = doc_context(&fx.roots, &page(&fx)).unwrap();
        assert_eq!(ctx.org.as_deref(), Some("acme"));
        assert_eq!(ctx.team.as_deref(), Some("backend"));
        assert_eq!(ctx.layer, Layer::Team);
        assert_eq!(ctx.content_root, path_str(&fx.backend));
        let private = doc_context(&fx.roots, &path_str(&fx.private.join("p.html"))).unwrap();
        assert_eq!((private.team, private.layer), (None, Layer::Private));
        assert_eq!(
            doc_context(&fx.roots, &path_str(&fx.outside.join("x.html"))),
            None
        );
        assert_eq!(doc_context(&fx.roots, ""), None);
    }

    #[test]
    fn opens_relative_absolute_and_another_teams_files() {
        let fx = fx();
        let p = page(&fx);
        let own = resolve_open_target(&fx.roots, &p, "e/SW-1.md", None).unwrap();
        assert_eq!(own.path, path_str(&fx.backend.join("e/SW-1.md")));
        assert_eq!((own.org.as_str(), own.team.as_str()), ("acme", "backend"));
        let other = resolve_open_target(&fx.roots, &p, "e/WEB-1.md", Some("web")).unwrap();
        assert_eq!(other.team, "web");
        assert_eq!(other.content_root, path_str(&fx.web));
        let abs = path_str(&fx.web.join("e/WEB-1.md"));
        let by_abs = resolve_open_target(&fx.roots, &p, &abs, None).unwrap();
        assert_eq!(
            (by_abs.path.as_str(), by_abs.team.as_str()),
            (abs.as_str(), "web")
        );
        // A cross-org absolute path inside a known team root opens too.
        let gx = path_str(&fx.roots[2].dir.join("GX-1.md"));
        assert_eq!(
            resolve_open_target(&fx.roots, &p, &gx, None).unwrap().org,
            "globex"
        );
    }

    #[test]
    fn refuses_paths_outside_known_team_roots() {
        let fx = fx();
        let p = page(&fx);
        let err = |path: &str, team: Option<&str>| {
            resolve_open_target(&fx.roots, &p, path, team).unwrap_err()
        };
        assert!(err(&path_str(&fx.outside.join("secret.md")), None).starts_with("refused:"));
        assert!(err("../../../../elsewhere/secret.md", None).starts_with("refused:"));
        assert!(err("e/../../x.md", Some("web")).starts_with("refused:"));
        assert!(err("/etc/hosts", None).starts_with("refused:"));
        assert!(err(&path_str(&fx.private.join("mine.md")), None).starts_with("refused:"));
        assert!(err("x.md", Some("nope")).starts_with("refused: no synced team"));
        // An absolute path claimed for a team must be inside that team.
        assert!(err(&path_str(&fx.web.join("e/WEB-1.md")), Some("backend")).starts_with("refused:"));
        assert!(err("e/missing.md", None).starts_with("not-found:"));
        assert!(err("e", None).starts_with("not-found:"));
        assert!(err("", None).starts_with("refused:"));
        // A relative path from a page outside every root has nothing to resolve against.
        let lost = path_str(&fx.outside.join("p.html"));
        assert!(resolve_open_target(&fx.roots, &lost, "e/SW-1.md", None)
            .unwrap_err()
            .starts_with("refused:"));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_link_out_of_the_root() {
        let fx = fx();
        std::os::unix::fs::symlink(fx.outside.join("secret.md"), fx.backend.join("leak.md"))
            .unwrap();
        let err = resolve_open_target(&fx.roots, &page(&fx), "leak.md", None).unwrap_err();
        assert!(err.starts_with("refused:"), "{err}");
    }

    #[test]
    fn root_of_refuses_dot_dot_escapes() {
        let fx = fx();
        let escape = fx.backend.join("../../../../../elsewhere/secret.md");
        assert!(escape.exists());
        assert!(root_of(&fx.roots, &escape).is_none());
        assert_eq!(
            root_of(&fx.roots, &fx.backend.join("e/SW-1.md")).map(|r| r.team.as_deref()),
            Some(Some("backend"))
        );
        // Not written yet: still placed by its lexical root.
        assert!(root_of(&fx.roots, &fx.backend.join("e/new.md")).is_some());
    }

    #[cfg(unix)]
    #[test]
    fn root_of_refuses_a_link_out_of_the_root() {
        let fx = fx();
        std::os::unix::fs::symlink(fx.outside.join("secret.md"), fx.backend.join("leak.md"))
            .unwrap();
        assert!(root_of(&fx.roots, &fx.backend.join("leak.md")).is_none());
    }
}
