// SPDX-License-Identifier: MIT
//! An app's file cache: one markdown file per row, outside git, that agents can grep and read
//! (`design/SV-ARCH/app-platform-architecture.md` AD-5). The path is
//! `~/.codesense/users/<user>/cache.noindex/<app>/<collection>/<file>.md`: the declared fields as
//! frontmatter with the row's real `id`, and a `body` field, when the collection declares one,
//! as the markdown body.
//!
//! Today a live collection with `cache: files` writes here from the rows its tile publishes
//! (`super::view`); the runner and `<app>.fetch` write the same files later. The cache is a
//! copy: deleting it loses nothing.
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// The cache root's name on disk; `.noindex` keeps Spotlight out of it.
pub(crate) const ROOT: &str = "cache.noindex";

/// The longest file stem kept from an id before the hash suffix.
const MAX_STEM: usize = 64;

/// `~/.codesense/users/<user>/cache.noindex`.
pub(crate) fn cache_root(codesense_home: &Path, user_id: u64) -> PathBuf {
    codesense_home
        .join("users")
        .join(user_id.to_string())
        .join(ROOT)
}

/// The folder one collection's files are in. `app` and `collection` are a validated manifest's
/// ids, so they are single path components.
pub(crate) fn collection_dir(
    codesense_home: &Path,
    user_id: u64,
    app: &str,
    collection: &str,
) -> PathBuf {
    cache_root(codesense_home, user_id)
        .join(app)
        .join(collection)
}

/// The file stem for a row id. An id of lowercase letters, digits, `-` and `_` is its own stem;
/// any other id keeps its allowed characters, lowercased, and gains a hash of the real id, so
/// two ids that differ only in case or in a dropped character never share a file on a
/// case-insensitive disk. The real id is always in the file's frontmatter.
pub(crate) fn file_stem(id: &str) -> String {
    let plain = !id.is_empty()
        && id.len() <= MAX_STEM
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_');
    if plain {
        return id.to_string();
    }
    let kept: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .map(|c| c.to_ascii_lowercase())
        .take(MAX_STEM)
        .collect();
    let hash = Sha256::digest(id.as_bytes());
    let suffix: String = hash[..6].iter().map(|b| format!("{b:02x}")).collect();
    if kept.is_empty() {
        suffix
    } else {
        format!("{kept}-{suffix}")
    }
}

/// The file's bytes: `id` then the fields in name order as YAML frontmatter, then the body.
pub(crate) fn render(id: &str, fields: &Map<String, Value>, body: Option<&str>) -> String {
    // `Map` keeps its keys sorted, so `id` is written on its own first.
    let rest: Map<String, Value> = fields
        .iter()
        .filter(|(k, _)| *k != "id")
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let mut yaml = serde_yaml::to_string(&serde_json::json!({ "id": id })).unwrap_or_default();
    if !rest.is_empty() {
        yaml.push_str(&serde_yaml::to_string(&Value::Object(rest)).unwrap_or_default());
    }
    let mut out = format!("---\n{yaml}---\n");
    if let Some(body) = body.filter(|b| !b.is_empty()) {
        out.push('\n');
        out.push_str(body);
        if !body.ends_with('\n') {
            out.push('\n');
        }
    }
    out
}

/// Writes one row's file under `dir` when its bytes changed, atomically (a temp file renamed
/// over the old one, so grep never sees half a file), with the folders 0700 and the file 0600.
/// Returns whether the file was written.
pub(crate) fn write_row(
    dir: &Path,
    id: &str,
    fields: &Map<String, Value>,
    body: Option<&str>,
) -> Result<bool, String> {
    create_private_dir(dir)?;
    let path =
        crate::records::schema::guarded_path(dir, Path::new(&format!("{}.md", file_stem(id))))?;
    let bytes = render(id, fields, body);
    if std::fs::read(&path).is_ok_and(|old| old == bytes.as_bytes()) {
        return Ok(false);
    }
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.kind().to_string())?;
    temp.write_all(bytes.as_bytes())
        .map_err(|e| e.kind().to_string())?;
    set_mode(temp.path(), 0o600)?;
    temp.persist(&path)
        .map_err(|e| e.error.kind().to_string())?;
    Ok(true)
}

/// Creates `dir` and its missing parents with mode 0700.
fn create_private_dir(dir: &Path) -> Result<(), String> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir).map_err(|e| e.kind().to_string())
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
        .map_err(|e| e.kind().to_string())
}

#[cfg(not(unix))]
fn set_mode(_: &Path, _: u32) -> Result<(), String> {
    Ok(())
}
