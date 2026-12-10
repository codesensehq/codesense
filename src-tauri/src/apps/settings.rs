// SPDX-License-Identifier: MIT
//! Instance settings (`design/SV-ARCH` AD-23): one package, many open instances, each with its
//! own settings, such as a filter, the senders it focuses on or its sort. A tile declares them
//! in its manifest entry as a `settings` schema, typed like action arguments, with optional
//! defaults. The tile reads and changes its own with `codesense.app.settings()` and
//! `setSettings(patch)`, an agent with `tile_settings`, and every change reaches the open tile
//! through `onSettings`.
//!
//! Values are stored engine-local, in the person's own CodeSense home
//! (`~/.codesense/users/<user>/app-instances/<app>/<instance hash>.json`), never in a context
//! repo, so a team workspace's tile keeps a personal setting with the person. Reads report the
//! **effective** values: the defaults, then the saved values the schema still declares. A saved
//! key the schema no longer has is kept on disk and ignored, so editing a package never breaks
//! what was saved.
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use super::manifest::{FieldDecl, Manifest};
use crate::dashboard_stream::frame::FrameRecord;

/// The folder under a user's CodeSense home that holds instance settings.
pub(crate) const ROOT: &str = "app-instances";

/// One tile's settings schema, by setting name.
pub(crate) type Schema = BTreeMap<String, FieldDecl>;

pub(crate) use super::actions::fits;


/// The settings schema of the tile at `file` (relative to the package, like
/// `tiles/inbox.html`); empty when the tile declares none.
pub(crate) fn schema(manifest: &Manifest, file: &str) -> Schema {
    Iterator::find(
        &mut manifest.tiles.iter().map(super::manifest::TileEntry::decl),
        |t| t.file == file,
    )
    .map(|t| t.settings)
    .unwrap_or_default()
}

/// What the instance shows: each declared setting's default, then each saved value the schema
/// still declares and that still fits its type. Anything else saved is ignored.
pub(crate) fn effective(schema: &Schema, saved: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for (name, decl) in schema {
        if let Some(default) = decl.default_value() {
            out.insert(name.clone(), default.clone());
        }
        if let Some(value) = saved
            .get(name)
            .filter(|v| !Value::is_null(v) && fits(decl, v))
        {
            out.insert(name.clone(), value.clone());
        }
    }
    out
}

/// The saved values after `patch`: each key must be a declared setting and its value must fit;
/// `null` clears a saved value back to its default. Saved keys the schema no longer declares are
/// kept as they were.
pub(crate) fn patched(
    schema: &Schema,
    saved: &Map<String, Value>,
    patch: &Value,
) -> Result<Map<String, Value>, String> {
    let Value::Object(patch) = patch else {
        return Err("the patch must be an object of setting values".into());
    };
    let mut next = saved.clone();
    for (name, value) in patch {
        let Some(decl) = schema.get(name) else {
            return Err(format!(
                "this tile has no setting {name}; app_describe lists them"
            ));
        };
        if Value::is_null(value) {
            next.remove(name);
        } else if fits(decl, value) {
            next.insert(name.clone(), value.clone());
        } else {
            return Err(format!("{name} must be {}", FieldDecl::kind(decl)));
        }
    }
    Ok(next)
}

/// The instance a frame shows, when it has one that outlives the frame.
///
/// Interim (AD-23): the frontend names the instance when it mints the frame, as the tile key
/// plus the stable id of the workspace the tile was opened in. The tile host keeps one body per
/// tile key, so until the workspace saved-state story (AD-15) lets one window show the same file
/// as two tiles, two workspaces showing the same app tile share the settings of the one that
/// opened it. A frame minted with no instance (a pane, a test harness) keeps its settings in
/// memory for its own life only.
pub(crate) fn instance_of(frame: &FrameRecord) -> Option<&str> {
    frame.instance.as_deref()
}

/// Where an instance's settings are saved: one file per instance, named by a hash of its id so
/// any id is a safe file name.
pub(crate) fn instance_file(
    codesense_home: &Path,
    user_id: u64,
    app: &str,
    instance: &str,
) -> PathBuf {
    let hash = Sha256::digest(instance.as_bytes());
    let name: String = hash[..12].iter().map(|b| format!("{b:02x}")).collect();
    codesense_home
        .join("users")
        .join(user_id.to_string())
        .join(ROOT)
        .join(app)
        .join(format!("{name}.json"))
}

/// Saved values for frames with no instance, by frame id. Tauri-managed; gone with the frame.
#[derive(Default)]
pub(crate) struct FrameSettings(Mutex<BTreeMap<String, Map<String, Value>>>);

/// Where one frame's settings live.
pub(crate) enum Place {
    File(PathBuf),
    Frame(String),
}

impl Place {
    pub(crate) fn of(frame: &FrameRecord, app: &str, codesense_home: &Path, user_id: u64) -> Self {
        match instance_of(frame) {
            Some(instance) => Self::File(instance_file(codesense_home, user_id, app, instance)),
            None => Self::Frame(frame.frame_id.clone()),
        }
    }

    /// The saved values; none when nothing was saved or the file is unreadable.
    pub(crate) fn load(&self, memory: &FrameSettings) -> Map<String, Value> {
        match self {
            Self::File(path) => Result::ok(std::fs::read_to_string(path))
                .and_then(|text| Result::ok(serde_json::from_str::<Value>(&text)))
                .and_then(|doc| match doc.get("values") {
                    Some(Value::Object(values)) => Some(values.clone()),
                    _ => None,
                })
                .unwrap_or_default(),
            Self::Frame(id) => memory
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(id)
                .cloned()
                .unwrap_or_default(),
        }
    }

    pub(crate) fn save(
        &self,
        memory: &FrameSettings,
        instance: Option<&str>,
        values: &Map<String, Value>,
    ) -> Result<(), String> {
        match self {
            Self::File(path) => {
                let dir = path.parent().ok_or("the settings file has no folder")?;
                std::fs::create_dir_all(dir).map_err(|e| format!("settings folder: {e}"))?;
                let doc = json!({ "instance": instance, "values": values });
                let text = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .ok_or("the settings file has no name")?;
                crate::records::io::atomic_write(dir, name, text.as_bytes())
            }
            Self::Frame(id) => {
                memory
                    .0
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(id.clone(), values.clone());
                Ok(())
            }
        }
    }
}

/// One frame's settings, as both the tile and an agent see them.
pub(crate) struct Instance<'a> {
    pub(crate) frame: &'a FrameRecord,
    pub(crate) tile: &'a super::view::AppTile,
}

impl Instance<'_> {
    fn schema(&self) -> Schema {
        schema(&self.tile.manifest, &self.tile.tile)
    }

    /// The effective settings, and the schema they follow.
    pub(crate) async fn read<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
    ) -> Result<Map<String, Value>, String> {
        let (place, memory) = self.place(app).await?;
        Ok(effective(&self.schema(), &place.load(&memory)))
    }

    /// Applies `patch`, saves it, and tells every open frame of this instance. Returns the
    /// effective settings after the change.
    pub(crate) async fn change<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        patch: &Value,
    ) -> Result<Map<String, Value>, String> {
        let schema = self.schema();
        let (place, memory) = self.place(app).await?;
        let next = patched(&schema, &place.load(&memory), patch)?;
        Place::save(&place, &memory, instance_of(self.frame), &next)?;
        let settings = effective(&schema, &next);
        let frames = match instance_of(self.frame) {
            Some(instance) => tauri::Manager::try_state::<
                std::sync::Arc<crate::dashboard_stream::frame::FrameStore>,
            >(app)
            .map(|store| store.showing_instance(instance))
            .unwrap_or_default(),
            None => vec![self.frame.frame_id.clone()],
        };
        let payload = json!({ "frameIds": frames, "settings": settings });
        if crate::windows::emit_to_owner(app, "app:settings-changed", payload).is_err() {
            log::debug!(target: "apps", "settings change not pushed: no main window");
        }
        Ok(settings)
    }

    async fn place<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
    ) -> Result<(Place, std::sync::Arc<FrameSettings>), String> {
        let (home, user_id) = crate::commands::route_to_context::resolve_ambient(app).await?;
        let memory = tauri::Manager::try_state::<std::sync::Arc<FrameSettings>>(app)
            .map(|s| s.inner().clone())
            .ok_or("the settings store is not running")?;
        Ok((
            Place::of(self.frame, &self.tile.app, &home, user_id),
            memory,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::schema::Scope;

    /// A fixture tile with three settings, two with defaults.
    const APP: &str = r#"
app: fixture
server: fixture-server
read_tools: [list_threads]
how_to: Read the inbox with tile_read; change what it shows with tile_settings.
tiles:
  - file: tiles/inbox.html
    actions: {}
    settings:
      label: { type: choice, allowedValues: [inbox, unread, sent], default: inbox }
      focusSenders: list
      refreshSeconds: { type: number, default: 60 }
"#;

    fn manifest(text: &str) -> Manifest {
        Manifest::parse(text).unwrap()
    }

    fn values(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn effective_settings_are_the_defaults_then_what_was_saved() {
        let schema = schema(&manifest(APP), "tiles/inbox.html");
        assert_eq!(
            effective(&schema, &Map::new()),
            values(json!({"label": "inbox", "refreshSeconds": 60}))
        );
        let saved = values(json!({
            "label": "unread",
            "focusSenders": ["ada@example.com"],
            "retired": "kept on disk, ignored",
            "refreshSeconds": "not a number any more",
        }));
        assert_eq!(
            effective(&schema, &saved),
            values(
                json!({"label": "unread", "focusSenders": ["ada@example.com"], "refreshSeconds": 60})
            )
        );
        assert!(schema_of_missing_tile_is_empty());
    }

    fn schema_of_missing_tile_is_empty() -> bool {
        schema(&manifest(APP), "tiles/other.html").is_empty()
    }

    #[test]
    fn a_patch_must_name_declared_settings_with_fitting_values_and_null_clears() {
        let schema = schema(&manifest(APP), "tiles/inbox.html");
        let saved = values(json!({"label": "sent", "retired": 1}));
        let next = patched(
            &schema,
            &saved,
            &json!({"focusSenders": ["grace@example.com"]}),
        )
        .unwrap();
        assert_eq!(
            next,
            values(json!({"label": "sent", "retired": 1, "focusSenders": ["grace@example.com"]}))
        );
        let cleared = patched(&schema, &next, &json!({"label": null})).unwrap();
        assert!(!cleared.contains_key("label"));
        assert_eq!(effective(&schema, &cleared)["label"], "inbox");
        for (patch, reason) in [
            (json!({"colour": "red"}), "no setting colour"),
            (json!({"label": "archive"}), "label must be choice"),
            (
                json!({"refreshSeconds": "fast"}),
                "refreshSeconds must be number",
            ),
            (json!({"focusSenders": [1]}), "focusSenders must be list"),
            (json!(["label"]), "must be an object"),
        ] {
            let error = patched(&schema, &saved, &patch).unwrap_err();
            assert!(error.contains(reason), "{patch}: {error}");
        }
    }

    #[test]
    fn app_validate_checks_each_setting_and_its_default() {
        assert_eq!(manifest(APP).validate("fixture", Scope::Private), vec![]);
        for (from, to, path) in [
            (
                "focusSenders: list",
                "focusSenders: bag",
                "tiles.0.settings.focusSenders",
            ),
            (
                "default: inbox }",
                "default: archive }",
                "tiles.0.settings.label.default",
            ),
            (
                "default: 60 }",
                "default: soon }",
                "tiles.0.settings.refreshSeconds.default",
            ),
            (
                "      focusSenders: list",
                "      9lives: list",
                "tiles.0.settings.9lives",
            ),
        ] {
            let text = APP.replacen(from, to, 1);
            assert_ne!(text, APP, "{from}");
            let found = manifest(&text).validate("fixture", Scope::Private);
            assert!(found.iter().any(|f| f.path == path), "{from}: {found:?}");
        }
    }

    #[test]
    fn app_describe_lists_each_tile_setting_with_its_default() {
        let m = manifest(APP);
        let package = super::super::Package {
            folder: "fixture".into(),
            dir: PathBuf::from("/fixture"),
            manifest: Ok(m.clone()),
            warnings: vec![],
        };
        let d = super::super::describe::describe(&package, &m, "private", |_| PathBuf::from("/c"));
        assert_eq!(
            d["tiles"][0]["settings"],
            json!({
                "label": {"type": "choice", "allowedValues": ["inbox", "unread", "sent"], "default": "inbox"},
                "focusSenders": {"type": "list"},
                "refreshSeconds": {"type": "number", "default": 60},
            })
        );
    }

    #[test]
    fn each_instance_has_its_own_file_and_saved_values_survive_a_reload() {
        let home = tempfile::tempdir().unwrap();
        let a = instance_file(
            home.path(),
            42,
            "fixture",
            "doc:acme:ctx/apps/fixture/tiles/inbox.html@ws-1",
        );
        let b = instance_file(
            home.path(),
            42,
            "fixture",
            "doc:acme:ctx/apps/fixture/tiles/inbox.html@ws-2",
        );
        assert_ne!(a, b);
        assert!(a.starts_with(home.path().join("users/42").join(ROOT).join("fixture")));
        let memory = FrameSettings::default();
        let place = Place::File(a.clone());
        place
            .save(
                &memory,
                Some("ws-1 instance"),
                &values(json!({"label": "sent"})),
            )
            .unwrap();
        assert_eq!(
            Place::File(a).load(&memory),
            values(json!({"label": "sent"}))
        );
        assert_eq!(Place::File(b).load(&memory), Map::new());
        let frame = Place::Frame("frame-1".into());
        frame
            .save(&memory, None, &values(json!({"label": "unread"})))
            .unwrap();
        assert_eq!(frame.load(&memory), values(json!({"label": "unread"})));
        assert_eq!(Place::Frame("frame-2".into()).load(&memory), Map::new());
    }
}
