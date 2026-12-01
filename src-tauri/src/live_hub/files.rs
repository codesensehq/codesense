// SPDX-License-Identifier: MIT
//! Cached directory views driven by the existing context-file-change event.
use crate::commands::file_surface::{self, ContentAccess, ListFiles};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};
use tauri::{Listener, Manager};

#[derive(Clone)]
pub(super) struct FileView {
    pub access: ContentAccess,
    pub args: ListFiles,
    pub team_key: String,
    /// Team-relative coordinates stay stable across content layers.
    pub root: PathBuf,
    pub rows: BTreeMap<String, Value>,
    /// Each child folder's entries, which the fill brings, so an event under one updates its
    /// summary.
    pub folder_rows: BTreeMap<String, BTreeMap<String, Value>>,
    pub fill: FillState,
}
#[derive(Default)]
pub(super) struct Files {
    pub views: BTreeMap<String, FileView>,
    pub pending: BTreeSet<PathBuf>,
    pub agents_changed: bool,
    pub inherited: BTreeSet<PathBuf>,
    /// Landed fills by view key, which the next refresh applies.
    pub fills: BTreeMap<String, Fill>,
    /// The ids of fills still reading.
    pub in_flight: BTreeSet<u64>,
}

/// Keep `fill` for the next refresh unless a newer fill of the view landed first.
fn land(files: &mut Files, key: String, fill: Fill) {
    files.in_flight.remove(&fill.id);
    if files
        .fills
        .get(&key)
        .is_none_or(|landed| landed.id < fill.id)
    {
        files.fills.insert(key, fill);
    }
}

/// Re-arm each view whose running fill can no longer land: it isn't reading and its result
/// is gone, dropped by a failed refresh or a panic in [`compute`].
fn rearm(files: &mut Files) {
    for (key, view) in files.views.iter_mut() {
        let Some(id) = view.fill.running else {
            continue;
        };
        if !files.in_flight.contains(&id)
            && files.fills.get(key).is_none_or(|landed| landed.id != id)
        {
            view.fill.running = None;
            view.fill.needed = true;
        }
    }
}

/// A running fill's place in [`Files::in_flight`], given up when its task ends, even by a
/// panic.
struct InFlight<R: tauri::Runtime> {
    app: tauri::AppHandle<R>,
    id: u64,
}
impl<R: tauri::Runtime> Drop for InFlight<R> {
    fn drop(&mut self) {
        let hub = self.app.state::<super::LiveHub>();
        let Ok(mut model) = hub.model.lock() else {
            return;
        };
        model.files.in_flight.remove(&self.id);
    }
}

/// Where a view's fill stands. A painted view lists entries only; its fill adds each folder's
/// summary and the git tints. Every event that changes a row stamps it from one counter, so
/// a fill that started before the stamp never overwrites that row.
#[derive(Clone, Default)]
pub(super) struct FillState {
    /// The view lacks summaries or tints that a fill would add.
    pub needed: bool,
    /// The running fill's id.
    pub running: Option<u64>,
    events: u64,
    /// The counter at the last reset: a fill that started before it is dropped whole.
    reset_at: u64,
    /// The counter at each row's last event, by row key.
    touched: BTreeMap<String, u64>,
}
impl FillState {
    fn needing(needed: bool) -> Self {
        Self {
            needed,
            running: None,
            events: 0,
            reset_at: 0,
            touched: BTreeMap::new(),
        }
    }
    fn stamp_event(&mut self, key: &str) {
        self.events += 1;
        self.touched.insert(key.to_owned(), self.events);
    }
    fn mark_relisted(&mut self) {
        self.events += 1;
        self.reset_at = self.events;
        self.touched.clear();
        self.needed = true;
    }
    fn startable(&self) -> bool {
        self.needed && self.running.is_none()
    }
}

/// What one fill reads: a view's root and child folders, as they stood at one event count.
pub(super) struct FillJob {
    id: u64,
    start: u64,
    access: ContentAccess,
    root: PathBuf,
    folders: Vec<String>,
}

/// A fill's result: the root's tints and each child folder's entries, untinted.
pub(super) struct Fill {
    id: u64,
    start: u64,
    tints: file_surface::Tints,
    folders: BTreeMap<String, BTreeMap<String, Value>>,
}

/// Start `view`'s fill: the job [`compute`] reads.
pub(super) fn begin_fill(view: &mut FileView) -> FillJob {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    view.fill.needed = false;
    view.fill.running = Some(id);
    FillJob {
        id,
        start: view.fill.events,
        access: view.access.clone(),
        root: view.root.clone(),
        folders: view
            .rows
            .iter()
            .filter(|(_, row)| file_surface::is_folder(row))
            .map(|(key, _)| key.clone())
            .collect(),
    }
}

/// Read a fill from disk: the root's status scoped to it first, then each child folder's
/// entries in row order. It reads one level below the root, never two.
pub(super) fn compute(job: &FillJob) -> Fill {
    Fill {
        id: job.id,
        start: job.start,
        tints: job.access.dir_tints(&job.root),
        folders: job
            .folders
            .iter()
            .map(|folder| {
                let entries = job.access.lite_rows(Some(folder)).unwrap_or_default();
                (folder.clone(), rows(json!({ "rows": entries })))
            })
            .collect(),
    }
}

/// Merge `fill` onto `view`: each folder's summary and entries, and every row's tint. A row
/// an event changed since the fill started keeps its own fields, and a folder among them
/// takes a fresh fill.
pub(super) fn apply(view: &mut FileView, fill: Fill) {
    let FileView {
        rows,
        folder_rows,
        fill: state,
        ..
    } = view;
    if state.running != Some(fill.id) {
        return;
    }
    state.running = None;
    if state.reset_at > fill.start {
        return;
    }
    let Fill {
        tints, mut folders, ..
    } = fill;
    for (key, row) in rows.iter_mut() {
        if state.touched.get(key).is_some_and(|at| *at > fill.start) {
            state.needed |= file_surface::is_folder(row);
            continue;
        }
        if !file_surface::is_folder(row) {
            retint(&tints, row);
            continue;
        }
        let Some(mut entries) = folders.remove(key) else {
            continue;
        };
        file_surface::folder_summary(row, entries.values());
        for entry in entries.values_mut() {
            retint(&tints, entry);
        }
        folder_rows.insert(key.clone(), entries);
    }
    state.touched.clear();
}

/// Replace `row`'s git tint with what `tints` holds for it: none when the file is clean.
fn retint(tints: &file_surface::Tints, row: &mut Value) {
    if let Some(fields) = row.as_object_mut() {
        for field in file_surface::TINT_FIELDS {
            fields.remove(field);
        }
    }
    file_surface::apply_tints(tints, std::iter::once(row));
}

/// Run `view`'s fill on the blocking pool. Its result waits in [`Files::fills`] for the next
/// refresh, the one writer of a view.
fn start_fill<R: tauri::Runtime>(app: &tauri::AppHandle<R>, key: &str, view: &mut FileView) {
    let job = begin_fill(view);
    let hub = app.state::<super::LiveHub>();
    hub.model.lock().unwrap().files.in_flight.insert(job.id);
    let reading = InFlight {
        app: app.clone(),
        id: job.id,
    };
    let key = key.to_owned();
    tokio::task::spawn_blocking(move || {
        let fill = compute(&job);
        let hub = reading.app.state::<super::LiveHub>();
        land(&mut hub.model.lock().unwrap().files, key, fill);
        super::LiveHub::invalidate(&hub, super::FILES);
    });
}
fn rows(value: Value) -> BTreeMap<String, Value> {
    value["rows"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| (r["relativePath"].as_str().unwrap().into(), r.clone()))
        .collect()
}

fn key(base: &str, args: &ListFiles, access: &ContentAccess) -> String {
    format!(
        "{base}|files:{}",
        json!([
            args.scope.as_deref().unwrap_or("team"),
            args.team,
            args.story_id,
            args.agent_id,
            args.dir,
            access.own,
            access.caller.cache_key()
        ])
    )
}

fn is_installed_dir<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    base: &str,
    args: &ListFiles,
) -> bool {
    app.try_state::<super::LiveHub>().is_some_and(|hub| {
        hub.model
            .lock()
            .unwrap()
            .nav_files
            .get(base)
            .is_some_and(|native| native.installed_dir(args.dir.as_deref().unwrap_or("")))
    })
}

/// One listing for subscriptions and direct `files.list`: the raw rows (an installed folder has
/// no physical directory) and those rows with the native overlay applied.
pub(crate) async fn list_native<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    access: &ContentAccess,
    args: &ListFiles,
    base: &str,
) -> Result<(Value, Vec<Value>), String> {
    let values = listing(app, access, args, base, true).await?;
    let raw = values["rows"].as_array().cloned().unwrap_or_default();
    Ok((values, native_listing(app, access, args, base, raw)))
}

/// The raw rows; an installed folder has no physical directory. `tint: false` leaves git
/// tints to the caller.
async fn listing<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    access: &ContentAccess,
    args: &ListFiles,
    base: &str,
    tint: bool,
) -> Result<Value, String> {
    if is_installed_dir(app, base, args) {
        return Ok(json!({"rows":[]}));
    }
    file_surface::list_with(app.clone(), access.clone(), args.clone(), base, tint).await
}

/// `raw` with the native overlay applied.
fn native_listing<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    access: &ContentAccess,
    args: &ListFiles,
    base: &str,
    raw: Vec<Value>,
) -> Vec<Value> {
    app.try_state::<super::LiveHub>()
        .and_then(|hub| {
            hub.model
                .lock()
                .unwrap()
                .nav_files
                .get(base)
                .map(|native| native.listing(access, args, raw.clone()))
        })
        .unwrap_or(raw)
}

#[tauri::command]
pub async fn file_surface_prepare_view<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    frame_id: String,
    args: ListFiles,
) -> Result<String, String> {
    let (access, base) = file_surface::access(&app, &args, Some(&frame_id)).await?;
    let key = key(&base, &args, &access);
    {
        let hub = app.state::<super::LiveHub>();
        let model = hub.model.lock().unwrap();
        if model.files.views.contains_key(&key)
            && model.projections.has_view_subscribers("files", &key)
        {
            return Ok(key);
        }
    }
    let installed = is_installed_dir(&app, &base, &args);
    let root = if installed {
        PathBuf::from(args.dir.as_deref().unwrap())
    } else {
        access.logical_path(std::path::Path::new(args.dir.as_deref().unwrap_or("")))?
    };
    // First paint lists the folder's entries only, and its fill adds the summaries and tints.
    // A story or agent listing has no folders, so its one call tints it.
    let scoped = matches!(args.scope.as_deref(), Some("story" | "agent"));
    let rows = rows(listing(&app, &access, &args, &base, scoped).await?);
    let delivered = native_listing(
        &app,
        &access,
        &args,
        &base,
        rows.values().cloned().collect(),
    );
    let hub = app.state::<super::LiveHub>();
    let mut model = hub.model.lock().unwrap();
    model.projections.replace_view(
        "files",
        &key,
        delivered
            .into_iter()
            .map(|r| (Some(base.clone()), r))
            .collect(),
    )?;
    model.files.views.insert(
        key.clone(),
        FileView {
            access,
            args,
            team_key: base,
            root,
            rows,
            folder_rows: BTreeMap::new(),
            fill: FillState::needing(!scoped && !installed),
        },
    );
    drop(model);
    super::LiveHub::invalidate(&hub, super::FILES);
    Ok(key)
}

/// Known content roots affected by a dropped-event scope, including inherited layers.
pub(crate) fn recovery_roots<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    scope: Option<&std::path::Path>,
    activation: bool,
) -> BTreeSet<(PathBuf, Option<PathBuf>)> {
    let Some(hub) = app.try_state::<super::LiveHub>() else {
        return BTreeSet::new();
    };
    let model = hub.model.lock().unwrap();
    let mut roots = BTreeSet::new();
    for view in model.files.views.values() {
        let own_affected = scope.is_none_or(|path| {
            crate::content_engine::dispatcher::paths_overlap(&view.access.own, path)
                || view.access.logical_path(path).is_ok()
                || view.access.view.as_ref().is_some_and(|inheritance| {
                    inheritance
                        .inherited
                        .iter()
                        .any(|layer| layer.content().overlaps(path))
                })
        });
        if own_affected {
            roots.insert((view.access.own.clone(), None));
        }
        if let Some(inheritance) = &view.access.view {
            for layer in &inheritance.inherited {
                let content = layer.content();
                if scope.is_none_or(|path| {
                    content.overlaps(path)
                        || (activation
                            && crate::content_engine::dispatcher::paths_overlap(
                                &view.access.own,
                                path,
                            ))
                }) {
                    roots.insert((
                        content.event_root().to_path_buf(),
                        Some(view.access.own.clone()),
                    ));
                }
            }
        }
    }
    roots
}

pub(super) fn start<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    let handle = app.clone();
    app.listen_any("context-file-change", move |event| {
        let Ok(payload) = serde_json::from_str::<Value>(event.payload()) else {
            return;
        };
        let Some(path) = payload["file_path"].as_str() else {
            return;
        };
        let hub = handle.state::<super::LiveHub>();
        let mut model = hub.model.lock().unwrap();
        model.files.pending.insert(path.into());
        if let Some(root) = payload["inherited_by"].as_str() {
            model.files.inherited.insert(root.into());
        }
        drop(model);
        hub.invalidate(super::FILES);
    });
    for event in ["agents:changed", "agents-changed"] {
        let handle = app.clone();
        app.listen_any(event, move |_| {
            let hub = handle.state::<super::LiveHub>();
            hub.model.lock().unwrap().files.agents_changed = true;
            hub.invalidate(super::FILES);
        });
    }
}

/// A row's `id`, its physical path.
fn row_id(row: &Value) -> Option<&str> {
    match &row["id"] {
        Value::String(id) => Some(&id[..]),
        _ => None,
    }
}

/// Relist a view's entries, for a fill to complete. Until it lands, each row keeps what the
/// fill added to the previous row of its `id`, so counts and tints never flash off.
fn reset(view: &mut FileView) {
    let previous: BTreeMap<String, Value> = std::mem::take(&mut view.rows)
        .into_values()
        .filter_map(|row| Some((row_id(&row)?.to_owned(), row)))
        .collect();
    view.rows = rows(json!({"rows":view.access.lite_rows(view.root.to_str()).unwrap_or_default()}));
    for row in view.rows.values_mut() {
        let Some(old) = row_id(row).and_then(|id| previous.get(id)) else {
            continue;
        };
        let folder = file_surface::is_folder(row);
        if folder != file_surface::is_folder(old) {
            continue;
        }
        for field in if folder {
            &file_surface::SUMMARY_FIELDS[..]
        } else {
            &file_surface::TINT_FIELDS[..]
        } {
            if let Some(value) = old.get(*field) {
                row[*field] = value.clone();
            }
        }
    }
    view.folder_rows.clear();
    view.fill.mark_relisted();
}

/// Roots and child keys are logical. Physical paths only admit and identify files.
fn update(view: &mut FileView, paths: &BTreeMap<PathBuf, PathBuf>) {
    for (physical, logical) in paths {
        if view.root.starts_with(logical) {
            reset(view);
            return;
        }
        let Some(parent) = logical.parent().and_then(|p| p.to_str()) else {
            continue;
        };
        let key = logical.to_string_lossy().into_owned();
        let children = if std::path::Path::new(parent) == view.root {
            view.fill.stamp_event(&key);
            &mut view.rows
        } else if let Some(children) = view.folder_rows.get_mut(parent) {
            view.fill.stamp_event(parent);
            children
        } else {
            // A child folder the fill hasn't listed yet: the fill reads it fresh.
            if view.rows.get(parent).is_some_and(file_surface::is_folder) {
                view.fill.stamp_event(parent);
                view.fill.needed = true;
            }
            continue;
        };
        let Some(previous) = children
            .get(&key)
            .filter(|row| !file_surface::is_folder(row))
        else {
            reset(view);
            return;
        };
        let Ok(mut row) = view.access.row_for_path(physical) else {
            reset(view);
            return;
        };
        if row["id"] != previous["id"] {
            let Ok(winner) = view.access.row_for_logical_path(logical) else {
                reset(view);
                return;
            };
            // Only a farther, shadowed layer leaves the cached winner unchanged.
            if winner["id"] == previous["id"] {
                continue;
            }
            row = winner;
        }
        if file_surface::is_folder(&row) != file_surface::is_folder(previous) {
            reset(view);
            return;
        }
        view.access.tint_rows(std::slice::from_mut(&mut row));
        children.insert(key, row);
        if let Some(summary) = view.rows.get_mut(parent) {
            if let Some(children) = view.folder_rows.get(parent) {
                file_surface::folder_summary(summary, children.values());
            }
        }
    }
}

pub(super) async fn refresh(app: &tauri::AppHandle) -> Result<(), String> {
    refresh_with(app, |view| async move {
        file_surface::list_with_access(app.clone(), view.access, view.args, &view.team_key).await
    })
    .await
}

async fn refresh_with<R, F, Fut>(app: &tauri::AppHandle<R>, resolve: F) -> Result<(), String>
where
    R: tauri::Runtime,
    F: Fn(FileView) -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    let (paths, inherited, agents_changed, mut fills, views) = {
        let hub = app.state::<super::LiveHub>();
        let mut model = hub.model.lock().unwrap();
        rearm(&mut model.files);
        let fills = std::mem::take(&mut model.files.fills);
        // A view with a fill to apply or start is visited before its first subscriber too, so
        // that subscriber's snapshot holds the filled rows.
        let views = model
            .files
            .views
            .iter()
            .filter(|(key, view)| {
                model.projections.has_view_subscribers("files", key)
                    || fills.contains_key(*key)
                    || view.fill.startable()
            })
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect::<BTreeMap<_, _>>();
        (
            std::mem::take(&mut model.files.pending),
            std::mem::take(&mut model.files.inherited),
            std::mem::take(&mut model.files.agents_changed),
            fills,
            views,
        )
    };
    let mut updated = Vec::new();
    for (key, mut view) in views {
        let fill = fills.remove(&key);
        let changed: BTreeMap<_, _> = paths
            .iter()
            .filter_map(|physical| {
                let logical = view.access.logical_path(physical).ok()?;
                (logical.starts_with(&view.root) || view.root.starts_with(&logical))
                    .then(|| (physical.clone(), logical))
            })
            .collect();
        let event = inherited.iter().any(|root| view.access.own == *root)
            || (agents_changed && view.args.scope.as_deref() == Some("agent"))
            || !changed.is_empty();
        if !event && fill.is_none() && !view.fill.startable() {
            continue;
        }
        if matches!(view.args.scope.as_deref(), Some("story" | "agent")) {
            if !event {
                continue;
            }
            match resolve(view.clone()).await {
                Ok(value) => view.rows = rows(value),
                Err(error) if error == "File not found" => view.rows.clear(),
                Err(error) => {
                    log::warn!("files view {key}: {error}");
                    continue;
                }
            }
        } else if event || fill.is_some() {
            // The fill first: an event in this batch re-reads its row from disk after it.
            view = crate::commands::await_blocking("files.delta", move || {
                if let Some(fill) = fill {
                    apply(&mut view, fill);
                }
                update(&mut view, &changed);
                Ok(view)
            })
            .await?;
        }
        if view.fill.startable() {
            start_fill(app, &key, &mut view);
        }
        updated.push((key, view));
    }
    let mut deltas = Vec::new();
    {
        let hub = app.state::<super::LiveHub>();
        let mut model = hub.model.lock().unwrap();
        for (key, view) in updated {
            let base = key.split('|').next().unwrap().to_owned();
            let delivered = view.rows.values().cloned().collect::<Vec<_>>();
            let delivered = model
                .nav_files
                .get(&base)
                .map(|native| native.listing(&view.access, &view.args, delivered.clone()))
                .unwrap_or(delivered);
            deltas.extend(
                model.projections.replace_view(
                    "files",
                    &key,
                    delivered
                        .into_iter()
                        .map(|r| (Some(base.clone()), r))
                        .collect(),
                )?,
            );
            model.files.views.insert(key, view);
        }
    }
    super::publish(app, deltas);
    Ok(())
}

#[cfg(any(test, feature = "bench-support"))]
pub(crate) mod bench;

#[cfg(test)]
#[path = "files_tests.rs"]
mod tests;

#[cfg(test)]
mod caller_scope_tests {
    use super::*;
    use crate::context_repo::caller_scope::tests::AppFixture;
    #[test]
    fn prepared_live_files_isolate_parent_and_child_in_both_warm_orders() {
        for child_first in [false, true] {
            let f = AppFixture::new();
            f.app.manage(f.fixture.service());
            f.app.manage(super::super::LiveHub::default());
            let child = f.frame(&f.fixture.path("parent", "panes/parent.html"), "workspace");
            let store = f
                .app
                .state::<std::sync::Arc<crate::dashboard_stream::frame::FrameStore>>();
            let mut grant = child.grant.clone();
            grant.team.as_mut().unwrap().team = "parent".into();
            let parent = store.mint(
                9321,
                grant,
                f.fixture.path("parent", "content").display().to_string(),
                child.document_path.clone(),
                child.asset_folder.clone(),
                child.policy.clone(),
                None,
            );
            tauri::async_runtime::block_on(async {
                let mut keys = BTreeMap::new();
                for (name, frame) in if child_first {
                    [("child", &child), ("parent", &parent)]
                } else {
                    [("parent", &parent), ("child", &child)]
                } {
                    let args = ListFiles {
                        team: Some("parent".into()),
                        ..Default::default()
                    };
                    let key = file_surface_prepare_view(
                        f.app.handle().clone(),
                        frame.frame_id.clone(),
                        args,
                    )
                    .await
                    .unwrap();
                    let hub = f.app.state::<super::super::LiveHub>();
                    let mut model = hub.model.lock().unwrap();
                    let snapshot = model
                        .projections
                        .subscribe_window(name, "files", &key, None, None)
                        .unwrap();
                    let text = serde_json::to_string(&snapshot).unwrap();
                    assert!(text.contains("shared.md"));
                    assert_eq!(text.contains("secret.md"), name == "parent");
                    keys.insert(name, key);
                }
                assert_ne!(keys["child"], keys["parent"]);
                let private = crate::context_repo::scratch_space::ensure_org_space(
                    &f.fixture.home,
                    &crate::domain::Principal::from(1u64),
                    "acme/ctx",
                )
                .unwrap()
                .0;
                std::fs::create_dir_all(private.content_dir()).unwrap();
                std::fs::write(private.content_dir().join("private-positive.md"), "private")
                    .unwrap();
                for (args, expected) in [
                    (ListFiles::default(), "secret.md"),
                    (
                        ListFiles {
                            team: Some("sibling".into()),
                            ..Default::default()
                        },
                        "secret.md",
                    ),
                    (
                        ListFiles {
                            scope: Some("private".into()),
                            ..Default::default()
                        },
                        "private-positive.md",
                    ),
                ] {
                    let key = file_surface_prepare_view(
                        f.app.handle().clone(),
                        child.frame_id.clone(),
                        args,
                    )
                    .await
                    .unwrap();
                    let hub = f.app.state::<super::super::LiveHub>();
                    let mut model = hub.model.lock().unwrap();
                    let snapshot = model
                        .projections
                        .subscribe_window("control", "files", &key, None, None)
                        .unwrap();
                    assert!(serde_json::to_string(&snapshot).unwrap().contains(expected));
                }
                let hidden = f.fixture.write("parent", "content/new-hidden.md", "hidden");
                f.app
                    .state::<super::super::LiveHub>()
                    .model
                    .lock()
                    .unwrap()
                    .files
                    .pending
                    .insert(hidden);
                refresh_with(f.app.handle(), |view| {
                    let app = f.app.handle().clone();
                    async move {
                        file_surface::list_with_access(app, view.access, view.args, &view.team_key)
                            .await
                    }
                })
                .await
                .unwrap();
                let hub = f.app.state::<super::super::LiveHub>();
                let mut model = hub.model.lock().unwrap();
                let child_snapshot = model.projections.snapshot("files", &keys["child"]).unwrap();
                assert!(!serde_json::to_string(&child_snapshot)
                    .unwrap()
                    .contains("new-hidden.md"));
                let parent_snapshot = model
                    .projections
                    .snapshot("files", &keys["parent"])
                    .unwrap();
                assert!(serde_json::to_string(&parent_snapshot)
                    .unwrap()
                    .contains("new-hidden.md"));

                assert!(model.files.views[&keys["child"]]
                    .access
                    .caller
                    .allows(&f.fixture.path("parent", "content/shared.md")));
                assert!(!model.files.views[&keys["child"]]
                    .access
                    .caller
                    .allows(&f.fixture.path("parent", "content/secret.md")));
            });
        }
    }
}
