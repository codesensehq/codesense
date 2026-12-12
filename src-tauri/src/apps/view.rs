// SPDX-License-Identifier: MIT
//! App tiles and their view snapshots (`design/SV-APPS/app-spec.md` Part 3, SV-ARCH AD-3).
//!
//! An app tile is an HTML file at `content/apps/<id>/tiles/<file>.html` in a package that
//! validates ([`app_tile`]). It reads its app's server with `app.read` and says what it shows
//! with `app.view`. For each open instance (a dashboard frame) the engine keeps, in memory
//! only, the views the tile published and the reads it was handed ([`ViewStore`]); an agent
//! reads them with `tile_read`. Nothing here reaches disk except a `cache: files` collection's
//! rows, which `super::file_cache` writes.
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use super::Manifest;
use crate::commands::field_schema::FieldDef;
use crate::dashboard_stream::frame::{FrameCallerKind, FrameRecord};
use crate::records::schema::{Collection, Mode, Scope};

/// The most rows one published view may hold.
pub(crate) const MAX_ROWS: usize = 500;
/// The most bytes one published view may take, as JSON.
pub(crate) const MAX_BYTES: usize = 2 * 1024 * 1024;
/// How many of the reads handed to an instance are kept, newest last.
pub(crate) const MAX_READS: usize = 20;

/// The app package a frame's page belongs to, when the page is one of its tiles.
#[derive(Debug, Clone)]
pub(crate) struct AppTile {
    pub(crate) app: String,
    pub(crate) scope: Scope,
    /// The page's path inside the package, like `tiles/inbox.html`.
    pub(crate) tile: String,
    /// The page's file on disk: a caller may read the instance when its scope admits this file.
    pub(crate) document: PathBuf,
    pub(crate) manifest: Manifest,
}

/// Why a frame is not an app tile, in words a page author can act on.
const NOT_AN_APP_TILE: &str =
    "only a tile inside an app package (content/apps/<id>/tiles/) may call app verbs";

/// The app tile a frame shows, or why it is not one. The package is read from disk each time,
/// like schema files, and must validate; the page's path decides the app, so nothing in the
/// page can claim another one.
pub(crate) fn app_tile(frame: &FrameRecord) -> Result<AppTile, String> {
    let scope = match frame.kind {
        FrameCallerKind::Private => Scope::Private,
        FrameCallerKind::Team => Scope::Team,
        FrameCallerKind::Message | FrameCallerKind::Builtin => return Err(NOT_AN_APP_TILE.into()),
    };
    let document = Path::new(&frame.document_path);
    if !document.starts_with(&frame.content_root) {
        return Err(NOT_AN_APP_TILE.into());
    }
    let (package_dir, tile) = package_of(document).ok_or(NOT_AN_APP_TILE)?;
    let package = super::read_package(&package_dir, scope);
    let manifest = package.manifest.map_err(|findings| {
        format!(
            "apps/{}/app.yaml has {} finding(s); run app_validate",
            package.folder,
            findings.len()
        )
    })?;
    Ok(AppTile {
        app: manifest.app.clone(),
        scope,
        tile,
        document: document.to_path_buf(),
        manifest,
    })
}

/// For `<root>/content/apps/<id>/tiles/<file>.html`: the package folder and `tiles/<file>.html`.
fn package_of(document: &Path) -> Option<(PathBuf, String)> {
    let parts: Vec<&str> = document
        .components()
        .map(|c| match c {
            Component::Normal(part) => part.to_str(),
            _ => Some(""),
        })
        .collect::<Option<_>>()?;
    let n = parts.len();
    if n < 5 {
        return None;
    }
    let [content, apps, _, tiles, file] = &parts[n - 5..] else {
        return None;
    };
    if *content != "content" || *apps != "apps" || *tiles != "tiles" || !file.ends_with(".html") {
        return None;
    }
    let package = document.parent()?.parent()?.to_path_buf();
    Some((package, format!("tiles/{file}")))
}

/// What one published view holds.
#[derive(Debug, Clone)]
struct View {
    query: Value,
    rows: Vec<Value>,
    selected: Option<String>,
    state: Value,
    published_at: u64,
}

/// One read handed to the tile.
#[derive(Debug, Clone)]
struct Read {
    tool: String,
    args: Value,
    answer: Value,
    at: u64,
}

/// One open app tile instance.
#[derive(Debug, Clone)]
struct Instance {
    app: String,
    scope: Scope,
    tile: String,
    document: PathBuf,
    principal: String,
    views: BTreeMap<String, View>,
    reads: VecDeque<Read>,
}

// No `Debug` derive on the store: an instance holds mail bodies and must never be logged.
/// Every open app tile's snapshot, by frame id. Tauri-managed; in memory only.
#[derive(Default)]
pub(crate) struct ViewStore {
    instances: Mutex<HashMap<String, Instance>>,
}

impl ViewStore {
    fn with<T>(&self, f: impl FnOnce(&mut HashMap<String, Instance>) -> T) -> T {
        let mut guard = self
            .instances
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        f(&mut guard)
    }

    fn instance<'a>(
        map: &'a mut HashMap<String, Instance>,
        frame_id: &str,
        tile: &AppTile,
        principal: &str,
    ) -> &'a mut Instance {
        map.entry(frame_id.to_string()).or_insert_with(|| Instance {
            app: tile.app.clone(),
            scope: tile.scope,
            tile: tile.tile.clone(),
            document: tile.document.clone(),
            principal: principal.to_string(),
            views: BTreeMap::new(),
            reads: VecDeque::new(),
        })
    }

    /// Keeps a read the engine handed to the tile, so `tile_read` shows what it was given.
    pub(crate) fn record_read(
        &self,
        frame_id: &str,
        tile: &AppTile,
        principal: &str,
        tool: &str,
        args: &Value,
        answer: &Value,
        at: u64,
    ) {
        self.with(|map| {
            let reads = &mut Self::instance(map, frame_id, tile, principal).reads;
            reads.push_back(Read {
                tool: tool.into(),
                args: args.clone(),
                answer: answer.clone(),
                at,
            });
            while reads.len() > MAX_READS {
                reads.pop_front();
            }
        });
    }

    /// Stores a published view after checking it against its collection. A refused publish
    /// keeps the previous view. Returns the accepted rows.
    pub(crate) fn publish(
        &self,
        frame_id: &str,
        tile: &AppTile,
        principal: &str,
        payload: &Value,
        at: u64,
    ) -> Result<(String, Vec<Value>), String> {
        let (collection, view) = check_view(tile, payload, at)?;
        let rows = view.rows.clone();
        self.with(|map| {
            Self::instance(map, frame_id, tile, principal)
                .views
                .insert(collection.clone(), view);
        });
        Ok((collection, rows))
    }

    /// Drops a closed or reloaded tile's snapshot.
    pub(crate) fn drop_frame(&self, frame_id: &str) {
        self.with(|map| map.remove(frame_id));
    }

    /// Keeps only the instances whose frames are still open.
    pub(crate) fn retain(&self, open: impl Fn(&str) -> bool) {
        self.with(|map| map.retain(|id, _| open(id)));
    }

    /// The open instances of `app` (every app when `None`) that `may_read` allows, newest
    /// publish first: `{tile, app, scope, file, publishedAt}`. `may_read` gets the instance's
    /// principal and its page's file.
    pub(crate) fn list(
        &self,
        app: Option<&str>,
        may_read: impl Fn(&str, &Path) -> bool,
    ) -> Vec<Value> {
        let mut rows: Vec<(u64, Value)> = self.with(|map| {
            map.iter()
                .filter(|(_, i)| app.is_none_or(|a| a == i.app))
                .filter(|(_, i)| may_read(&i.principal, &i.document))
                .map(|(id, i)| {
                    let at = i.views.values().map(|v| v.published_at).max();
                    (
                        at.unwrap_or(0),
                        json!({
                            "tile": id,
                            "app": i.app,
                            "scope": scope_name(i.scope),
                            "file": i.tile,
                            "publishedAt": at,
                        }),
                    )
                })
                .collect()
        });
        rows.sort_by(|a, b| b.0.cmp(&a.0));
        rows.into_iter().map(|(_, row)| row).collect()
    }

    /// `tile_read` for one instance, or `None` when there is no such open instance. `may_read`
    /// gets the instance's principal and its page's file.
    pub(crate) fn read(
        &self,
        frame_id: &str,
        may_read: impl Fn(&str, &Path) -> bool,
    ) -> Result<Option<Value>, String> {
        self.with(|map| {
            let Some(i) = map.get(frame_id) else {
                return Ok(None);
            };
            if !may_read(&i.principal, &i.document) {
                return Err("denied: this tile's app data is not readable by this caller".into());
            }
            let views: Map<String, Value> = i
                .views
                .iter()
                .map(|(name, v)| {
                    (
                        name.clone(),
                        json!({
                            "query": v.query,
                            "rows": v.rows,
                            "selected": v.selected,
                            "state": v.state,
                            "publishedAt": v.published_at,
                        }),
                    )
                })
                .collect();
            let reads: Vec<Value> = i
                .reads
                .iter()
                .map(|r| json!({"tool": r.tool, "args": r.args, "at": r.at, "answer": r.answer}))
                .collect();
            Ok(Some(json!({
                "tile": frame_id,
                "app": i.app,
                "scope": scope_name(i.scope),
                "file": i.tile,
                "publishedAt": i.views.values().map(|v| v.published_at).max(),
                "views": views,
                "reads": reads,
            })))
        })
    }
}

/// Who may read or drive an open app tile: the person's own tile, when the caller's scope admits
/// the tile's page file. `user` is this Mac's person; a frame they opened carries the principal
/// `human` (`mint_frame`), while a message frame carries its sender, never theirs. `tile_read`
/// and `tile_act` both ask this.
pub(crate) fn may_read<'a>(
    scope: &'a crate::context_repo::caller_scope::CallerScope,
    user: &'a str,
) -> impl Fn(&str, &Path) -> bool + 'a {
    move |principal, document| {
        (principal == user || principal == crate::weft::inbox::HUMAN) && scope.allows(document)
    }
}

pub(crate) fn scope_name(scope: Scope) -> &'static str {
    if scope == Scope::Private {
        "private"
    } else {
        "team"
    }
}

/// Checks a publish: `{collection, rows, query?, selected?, state?}` for one of the app's live
/// collections, each row an object with a string `id` and only declared fields of their type.
fn check_view(tile: &AppTile, payload: &Value, at: u64) -> Result<(String, View), String> {
    let name = payload["collection"]
        .as_str()
        .ok_or("collection is required")?;
    let collection = tile
        .manifest
        .collections(tile.scope)
        .into_iter()
        .find(|c| c.name == name)
        .ok_or_else(|| format!("{name} is not a collection of the {} app", tile.app))?;
    if collection.mode != Mode::Live {
        return Err(format!(
            "{name} is not a live collection; a tile publishes only what it shows from live reads"
        ));
    }
    let rows = payload["rows"].as_array().ok_or("rows must be a list")?;
    if rows.len() > MAX_ROWS {
        return Err(format!("a view holds at most {MAX_ROWS} rows"));
    }
    if serde_json::to_vec(payload).map_or(usize::MAX, |b| b.len()) > MAX_BYTES {
        return Err("a view holds at most 2 MB".into());
    }
    for (index, row) in rows.iter().enumerate() {
        check_row(&collection, row).map_err(|reason| format!("rows[{index}]: {reason}"))?;
    }
    let selected = match &payload["selected"] {
        Value::Null => None,
        Value::String(id) => Some(id.clone()),
        _ => return Err("selected must be a row id".into()),
    };
    Ok((
        name.to_string(),
        View {
            query: payload["query"].clone(),
            rows: rows.clone(),
            selected,
            state: payload["state"].clone(),
            published_at: at,
        },
    ))
}

fn check_row(collection: &Collection, row: &Value) -> Result<(), String> {
    let row = row.as_object().ok_or("a row is an object")?;
    match row.get("id").and_then(Value::as_str) {
        Some(id) if !id.is_empty() && id.len() <= 256 => {}
        _ => return Err("id must be a non-empty string".into()),
    }
    for (field, value) in row {
        if field == "id" {
            continue;
        }
        let def = collection
            .fields
            .get(field)
            .ok_or_else(|| format!("{field} is not a field of {}", collection.name))?;
        if !fits(def, value) {
            return Err(format!(
                "{field} must be {}",
                def.r#type.as_deref().unwrap_or("text")
            ));
        }
    }
    Ok(())
}

/// Whether `value` fits the field's type. A missing value (`null`) always fits.
fn fits(def: &FieldDef, value: &Value) -> bool {
    match (def.r#type.as_deref().unwrap_or("text"), value) {
        (_, Value::Null) => true,
        ("number", v) => v.is_number(),
        ("boolean", v) => v.is_boolean(),
        ("yes-no", Value::Bool(_)) => true,
        ("yes-no", Value::String(s)) => s == "yes" || s == "no",
        ("list", Value::Array(items)) => items.iter().all(Value::is_string),
        ("choice", Value::String(s)) => {
            def.allowed_values.is_empty() || def.allowed_values.iter().any(|a| a == s)
        }
        ("text" | "date", Value::String(_)) => true,
        _ => false,
    }
}

/// Writes the accepted rows of a `cache: files` collection to the file cache: each row's
/// fields as frontmatter and its `body` field, when the collection declares one, as the body.
/// Returns how many files changed.
pub(crate) fn cache_rows(
    tile: &AppTile,
    collection: &str,
    rows: &[Value],
    codesense_home: &Path,
    user_id: u64,
) -> Result<usize, String> {
    let caches = tile
        .manifest
        .collections
        .get(collection)
        .is_some_and(|decl| decl.caches_files());
    if !caches {
        return Ok(0);
    }
    let dir = super::file_cache::collection_dir(codesense_home, user_id, &tile.app, collection);
    let mut written = 0;
    for row in rows {
        let Some(fields) = row.as_object() else {
            continue;
        };
        let id = fields["id"].as_str().unwrap_or_default();
        let mut front = fields.clone();
        let body = front.remove("body");
        if super::file_cache::write_row(&dir, id, &front, body.as_ref().and_then(Value::as_str))? {
            written += 1;
        }
    }
    Ok(written)
}
