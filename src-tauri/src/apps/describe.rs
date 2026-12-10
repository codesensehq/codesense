// SPDX-License-Identifier: MIT
//! `app_describe`: everything an agent needs to use an app, in one answer. Its collections with
//! their fields and modes and, for a file-cached collection, the absolute folder its rows are
//! written to; each tile's view actions and anchor types; the data verbs with their confirm
//! rule; and the package's `how_to` note. `design/SV-ARCH` AD-2.
use std::path::Path;

use serde_json::{json, Map, Value};

use super::manifest::{FieldDecl, Manifest, TileEntry};
use super::Package;

/// Built-in verbs every app gets. None ships yet; `app_describe` lists the ones that exist, so
/// an agent never calls a verb the engine cannot run.
const BUILTIN_VERBS: &[&str] = &[];

/// One typed argument or setting: its type, and its allowed values, whether it is required and
/// its default when declared.
fn arg(decl: &FieldDecl) -> Value {
    let mut arg = json!({ "type": FieldDecl::kind(decl) });
    if let FieldDecl::Full {
        allowed_values,
        required,
        default,
        ..
    } = decl
    {
        if !<[String]>::is_empty(allowed_values) {
            arg["allowedValues"] = json!(allowed_values);
        }
        if *required {
            arg["required"] = json!(true);
        }
        if let Some(default) = default {
            arg["default"] = default.clone();
        }
    }
    arg
}

fn args(decls: &std::collections::BTreeMap<String, FieldDecl>) -> Value {
    Value::Object(
        decls
            .iter()
            .map(|(name, decl)| (name.clone(), arg(decl)))
            .collect(),
    )
}

/// The description of a valid package. `scope` is `private` or `team`; `cache_dir` gives a
/// file-cached collection's folder.
pub(crate) fn describe(
    package: &Package,
    manifest: &Manifest,
    scope: &str,
    cache_dir: impl Fn(&str) -> std::path::PathBuf,
) -> Value {
    let collections: Vec<Value> = manifest
        .collections
        .iter()
        .map(|(name, decl)| {
            let fields: Map<String, Value> = decl
                .fields
                .iter()
                .map(|(field, def)| (field.clone(), json!(FieldDecl::kind(def))))
                .collect();
            let cache_path = decl
                .caches_files()
                .then(|| Path::display(&cache_dir(name)).to_string());
            json!({
                "name": name,
                "mode": decl.mode,
                "title": decl.title,
                "order": decl.order,
                "fields": fields,
                "cachePath": cache_path,
            })
        })
        .collect();
    let tiles: Vec<Value> = manifest
        .tiles
        .iter()
        .map(TileEntry::decl)
        .map(|tile| {
            let title = manifest.tile_title(&tile);
            let actions: Vec<Value> = tile
                .actions
                .unwrap_or_default()
                .iter()
                .map(|(name, action)| {
                    json!({
                        "name": name,
                        "description": action.description,
                        "args": args(&action.args),
                    })
                })
                .collect();
            json!({
                "file": tile.file,
                "title": title,
                "actions": actions,
                "anchors": tile.anchors.unwrap_or_default(),
                "settings": args(&tile.settings),
            })
        })
        .collect();
    let verbs: Vec<Value> = manifest
        .verbs
        .iter()
        .map(|(name, verb)| {
            json!({
                "name": name,
                "description": verb.description,
                "args": args(&verb.args),
                "confirm": verb.confirm.as_deref().unwrap_or("never"),
            })
        })
        .collect();
    json!({
        "app": manifest.app,
        "title": manifest.display_title(),
        "scope": scope,
        "path": package.declarer(),
        "server": manifest.server,
        "readTools": manifest.read_tools,
        "howTo": manifest.how_to,
        "collections": collections,
        "tiles": tiles,
        "verbs": verbs,
        "builtinVerbs": BUILTIN_VERBS,
        "syncCollection": manifest.sync_collection(),
    })
}

/// `app_describe {app}` for the binding's roots, Private first.
pub(crate) fn describe_app(
    binding: &crate::records::binding::Binding,
    app: &str,
    codesense_home: &Path,
    user_id: u64,
) -> Result<Value, String> {
    let (scope, package) = Iterator::find(&mut super::packages(binding).into_iter(), |(_, p)| {
        p.folder == app
    })
    .ok_or_else(|| format!("no app package apps/{app}/ in your Private or team content"))?;
    let manifest = package.manifest.as_ref().map_err(|findings| {
        format!(
            "apps/{app}/app.yaml has {} problem(s); app_validate lists them",
            findings.len()
        )
    })?;
    Ok(describe(
        &package,
        manifest,
        super::scope_name(scope),
        |collection| super::file_cache::collection_dir(codesense_home, user_id, app, collection),
    ))
}
