// SPDX-License-Identifier: MIT
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::org::Org;
use super::raw_yaml::{
    classify_domain_error, ParseError, RawOrgComposition, RawOrgYml, RawPeopleYml, RawTeamEntry,
    RawTeamsYml, RegistryFile,
};
use crate::context_repo::path::{path_to_repo_settings_file, REPO_TEAM};

/// Inject the runtime `org_root` path into a composed `Org`.
/// Called after YAML composition because `org_root` is deployment-dependent
/// and must not be stored in the YAML registry.
fn stamp_org_root(org: Option<Org>, org_root: &Path) -> Option<Org> {
    org.map(|mut o| {
        o.org_root = org_root.display().to_string();
        o
    })
}

/// Compose the domain `Org` from a fully-read `partial`, using `dir_slug` (the
/// on-disk org directory name) as the authoritative `Org.slug`.
///
/// Returns `None` without touching `errors` when a prior file-read stage
/// already failed (`errors` non-empty). Today composition can only fail with
/// `ParseError::Invariant` — parse/utf8 errors are caught earlier in the
/// file-read stage. If that contract is ever broken by a future refactor we
/// surface the error via `errors` (rather than panic inside a Tauri command
/// handler) with a real file path, so "Open to repair" doesn't point at a
/// directory.
fn compose_org(
    partial: &PartialOrg,
    remote_url: Option<String>,
    dir_slug: String,
    org_root: &Path,
    errors: &mut Vec<FileLoadError>,
) -> Option<Org> {
    if !errors.is_empty() {
        return None;
    }
    match RawOrgComposition::from_partial(partial, remote_url).and_then(|c| c.into_org(dir_slug)) {
        Ok(org) => Some(org),
        Err(parse_err) => {
            let composition_path = match &parse_err {
                ParseError::Invariant { source, .. } => classify_domain_error(source, org_root).1,
                ParseError::Yaml { file, .. } | ParseError::InvalidUtf8 { file } => {
                    log::error!(
                        target: "domain::loaded_org",
                        "composition produced a non-Invariant ParseError (contract violation): {parse_err:?}"
                    );
                    org_root.join(file.filename())
                }
            };
            errors.push(FileLoadError::from_parse_error(
                &composition_path,
                parse_err,
            ));
            None
        }
    }
}

// ---------- Types ----------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedOrg {
    pub slug: String,
    pub root: PathBuf,
    pub org: Option<Org>,
    pub partial: PartialOrg,
    pub file_errors: Vec<FileLoadError>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PartialOrg {
    pub org_yml: Option<RawOrgYml>,
    pub people_yml: Option<RawPeopleYml>,
    pub teams_yml: Option<RawTeamsYml>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileLoadError {
    pub file: RegistryFile,
    pub path: PathBuf,
    pub kind: FileLoadErrorKind,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FileLoadErrorKind {
    NotFound,
    ReadError,
    TransientReadError,
    Parse,
    Invariant,
}

impl FileLoadError {
    pub(crate) fn from_parse_error(path: &Path, err: ParseError) -> Self {
        let (file, kind) = match &err {
            ParseError::InvalidUtf8 { file } => (*file, FileLoadErrorKind::Parse),
            ParseError::Yaml { file, .. } => (*file, FileLoadErrorKind::Parse),
            ParseError::Invariant { file, .. } => (*file, FileLoadErrorKind::Invariant),
        };
        FileLoadError {
            file,
            path: path.to_path_buf(),
            kind,
            message: err.to_string(),
        }
    }
}

/// Whether `error` hit a limit on open files, this process's or the
/// system's (`EMFILE` or `ENFILE`; `ERROR_TOO_MANY_OPEN_FILES` on Windows).
pub(crate) fn descriptor_exhausted(error: &std::io::Error) -> bool {
    codesense_platform::limits::is_open_file_limit(error)
}

/// A startup/fork burst can temporarily consume the descriptor budget.
/// Keep retries bounded and preserve the OS error for callers to classify.
pub(crate) fn retry_descriptor_io<T>(
    mut operation: impl FnMut() -> std::io::Result<T>,
) -> std::io::Result<T> {
    for delay in [20, 40, 80] {
        match operation() {
            Err(error) if descriptor_exhausted(&error) => {
                std::thread::sleep(std::time::Duration::from_millis(delay));
            }
            result => return result,
        }
    }
    operation()
}

// ---------- Loader ----------

/// Unified entry point for loading an org's registry files.
///
/// Always reads the working tree. Under the file-only model (SW-ID-8/9) the
/// working tree is the local source of truth: `git pull` merges remote changes
/// into it while preserving local WIP, so it already equals *last-pulled team
/// state + local pending edits* — exactly what the app should show, published or
/// not. `remote_url` is threaded straight through to `compose_org` so the
/// composed `Org` keeps its remote identity; it does not select the read source.
pub fn load_org(slug: impl Into<String>, org_root: &Path, remote_url: Option<String>) -> LoadedOrg {
    load_org_with_reader(slug.into(), org_root, remote_url, &mut |path| {
        std::fs::read(path)
    })
}

fn load_org_with_reader(
    slug: String,
    org_root: &Path,
    remote_url: Option<String>,
    read: &mut impl FnMut(&Path) -> std::io::Result<Vec<u8>>,
) -> LoadedOrg {
    // A context repo has no required schema: no `org.yml`, `people.yml` or `teams.yml` is read.
    // Its identity is the slug it was connected under, and it has one context (`REPO_TEAM`)
    // whose settings come from the optional `agents/_config/repo.yml`.
    let partial = PartialOrg {
        org_yml: Some(RawOrgYml {
            display_name: display_name_for(&slug),
            slug: slug.clone(),
            created_at: chrono::DateTime::<chrono::Utc>::UNIX_EPOCH,
            config_flags: Default::default(),
            tag_schema: serde_yaml::Value::Null,
        }),
        people_yml: Some(RawPeopleYml::default()),
        teams_yml: Some(RawTeamsYml {
            teams: vec![read_repo_settings(org_root, read)],
        }),
    };
    let mut errors = Vec::new();
    let org = compose_org(&partial, remote_url, slug.clone(), org_root, &mut errors);
    let org = stamp_org_root(org, org_root);

    LoadedOrg {
        slug,
        root: org_root.to_path_buf(),
        org,
        partial,
        file_errors: errors,
    }
}

/// The name a repo shows under: the last segment of its slug (`owner/repo` → `repo`).
fn display_name_for(slug: &str) -> String {
    slug.rsplit('/').next().unwrap_or(slug).to_string()
}

/// The repo context's settings (source repos, landing, agent and story pages) from
/// `agents/_config/repo.yml`. A missing or unreadable file means no settings, never an error.
fn read_repo_settings(
    org_root: &Path,
    read: &mut impl FnMut(&Path) -> std::io::Result<Vec<u8>>,
) -> RawTeamEntry {
    let path = path_to_repo_settings_file(org_root);
    let parsed = match retry_descriptor_io(|| read(&path)) {
        Ok(bytes) => parse_repo_settings(&bytes),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    };
    match parsed {
        Ok(Some(entry)) => entry,
        Ok(None) => RawTeamEntry::named(REPO_TEAM),
        Err(error) => {
            log::warn!(
                target: "domain::loaded_org",
                "ignoring unreadable repo settings {}: {error}",
                path.display()
            );
            RawTeamEntry::named(REPO_TEAM)
        }
    }
}

fn parse_repo_settings(bytes: &[u8]) -> Result<Option<RawTeamEntry>, String> {
    let text = std::str::from_utf8(bytes).map_err(|e| e.to_string())?;
    let value: serde_yaml::Value = serde_yaml::from_str(text).map_err(|e| e.to_string())?;
    let mut map = match value {
        serde_yaml::Value::Null => return Ok(None),
        serde_yaml::Value::Mapping(map) => map,
        _ => return Err("expected a mapping".to_string()),
    };
    // Teams have no settings: the file holds the repo's, under the repo context's name.
    for key in ["name", "archived", "parent_team"] {
        map.remove(key);
    }
    map.insert("name".into(), REPO_TEAM.into());
    serde_yaml::from_value(serde_yaml::Value::Mapping(map))
        .map(Some)
        .map_err(|e| e.to_string())
}

// ---------- Tests ----------

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    fn repo_team(loaded: &LoadedOrg) -> &crate::domain::Team {
        let org = loaded.org.as_ref().expect("a plain repo always loads");
        assert_eq!(org.teams.len(), 1, "one context per repo");
        &org.teams[0]
    }

    fn write_settings(root: &Path, body: &str) {
        let path = path_to_repo_settings_file(root);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }

    #[test]
    fn a_plain_repo_with_no_codesense_files_loads() {
        let td = TempDir::new().unwrap();
        let loaded = load_org("acme/notes", td.path(), None);
        assert!(loaded.file_errors.is_empty(), "{:?}", loaded.file_errors);
        let org = loaded.org.as_ref().unwrap();
        assert_eq!(org.slug, "acme/notes");
        assert_eq!(org.display_name, "notes");
        assert!(org.people.is_empty());
        let team = repo_team(&loaded);
        assert_eq!(team.name, REPO_TEAM);
        assert!(team.source_repos.is_empty() && team.landing_page.is_none());
    }

    #[test]
    fn registry_files_are_plain_files_now() {
        let td = TempDir::new().unwrap();
        fs::write(
            td.path().join("org.yml"),
            "slug: other\ndisplay_name: Other\n",
        )
        .unwrap();
        fs::write(td.path().join("teams.yml"), "teams:\n  - name: backend\n").unwrap();
        fs::write(td.path().join("people.yml"), "not: [valid").unwrap();
        let loaded = load_org("acme/ctx", td.path(), None);
        assert!(loaded.file_errors.is_empty());
        assert_eq!(loaded.org.as_ref().unwrap().display_name, "ctx");
        assert_eq!(repo_team(&loaded).name, REPO_TEAM);
    }

    #[test]
    fn repo_settings_come_from_agents_config() {
        let td = TempDir::new().unwrap();
        write_settings(
            td.path(),
            "name: ignored\nparent_team: x\narchived: true\nlanding_page: README.md\n\
             source_repos:\n  - owner: acme\n    repo: api\n",
        );
        let loaded = load_org("acme/ctx", td.path(), None);
        let team = repo_team(&loaded);
        assert_eq!(team.name, REPO_TEAM);
        assert_eq!(team.landing_page.as_deref(), Some("README.md"));
        assert_eq!(team.source_repos.len(), 1);
        assert!(
            !team.archived && team.parent_team.is_none(),
            "teams have no settings"
        );
    }

    #[test]
    fn unreadable_repo_settings_mean_none_not_an_error() {
        for body in ["not: [valid", "- a list", "\u{0}"] {
            let td = TempDir::new().unwrap();
            write_settings(td.path(), body);
            let loaded = load_org("acme/ctx", td.path(), None);
            assert!(loaded.file_errors.is_empty());
            assert!(repo_team(&loaded).source_repos.is_empty());
        }
    }

    #[test]
    fn descriptor_exhaustion_retries_the_settings_read() {
        let td = TempDir::new().unwrap();
        write_settings(td.path(), "landing_page: a.md\n");
        let mut attempts = 0;
        let loaded = load_org_with_reader("acme/ctx".into(), td.path(), None, &mut |path| {
            attempts += 1;
            if attempts <= 2 {
                Err(std::io::Error::from_raw_os_error(libc::EMFILE))
            } else {
                fs::read(path)
            }
        });
        assert_eq!(attempts, 3);
        assert_eq!(repo_team(&loaded).landing_page.as_deref(), Some("a.md"));
    }

    #[test]
    fn ordinary_io_errors_are_not_retried() {
        let mut attempts = 0;
        let result: std::io::Result<()> = retry_descriptor_io(|| {
            attempts += 1;
            Err(std::io::Error::from_raw_os_error(libc::EACCES))
        });
        assert_eq!(attempts, 1);
        assert_eq!(result.unwrap_err().raw_os_error(), Some(libc::EACCES));
    }
}
