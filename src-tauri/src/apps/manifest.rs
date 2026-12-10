// SPDX-License-Identifier: MIT
//! An app package's manifest, `apps/<id>/app.yaml`, the rules `app_validate` checks, and the
//! records collections it declares. The package format is `design/SV-APPS/app-spec.md` Part 1.
//!
//! Only the fields this engine acts on are read. Others (`verbs`, `retention`, `tiles`) are
//! allowed and ignored until the stories that give them behaviour.
use std::collections::BTreeMap;
use std::path::{Component, Path};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::commands::field_schema::{canonical_field_type, FieldDef};
use crate::commands::frontmatter_fields::validate_field_name;
use crate::records::schema::{Collection, IdRule, Mode, Options, Scope};

/// How often an app syncs when its manifest names no `interval`.
pub(crate) const DEFAULT_INTERVAL: Duration = Duration::from_secs(5 * 60);
/// The shortest `interval` a manifest may ask for.
const MIN_INTERVAL: Duration = Duration::from_secs(60);

/// One problem with a package: where it is (a dotted path into the manifest) and why. A
/// `warning` is reported but does not stop the package from loading.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Finding {
    pub(crate) path: String,
    pub(crate) reason: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) warning: bool,
}

fn finding(path: impl Into<String>, reason: impl Into<String>) -> Finding {
    Finding {
        path: path.into(),
        reason: reason.into(),
        warning: false,
    }
}

fn warning(path: impl Into<String>, reason: impl Into<String>) -> Finding {
    Finding {
        warning: true,
        ..finding(path, reason)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Manifest {
    pub(crate) app: String,
    /// The app's name, as its tiles' tabs show it ("Gmail"). Optional: the app's id stands in.
    #[serde(default)]
    pub(crate) title: Option<String>,
    #[serde(default)]
    pub(crate) scope: Option<String>,
    #[serde(default)]
    pub(crate) server: Option<String>,
    #[serde(default)]
    pub(crate) read_tools: Vec<String>,
    #[serde(default)]
    pub(crate) collections: BTreeMap<String, CollectionDecl>,
    #[serde(default)]
    pub(crate) connector: Option<String>,
    #[serde(default)]
    pub(crate) interval: Option<String>,
    /// A note for agents: what the app is for and how to use it. Required.
    #[serde(default)]
    pub(crate) how_to: Option<String>,
    #[serde(default)]
    pub(crate) tiles: Vec<TileEntry>,
    /// Data verbs as declared. The verb gate gives them behaviour; `app_describe` lists them.
    #[serde(default)]
    pub(crate) verbs: BTreeMap<String, VerbDecl>,
}

/// A tile: `{file, actions, anchors}`, or a bare file name from packages written before view
/// actions (loaded with a warning, as a tile with no actions and no anchors).
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub(crate) enum TileEntry {
    File(String),
    Tile(TileDecl),
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct TileDecl {
    pub(crate) file: String,
    /// The tile's name after its app's, on its tab ("Inbox" reads "Gmail Inbox"). Optional: a
    /// tile with none shows its app's title alone. A tab never shows the tile's file.
    #[serde(default)]
    pub(crate) title: Option<String>,
    /// View actions an agent may ask the open tile to take, by namespaced name. Required, even
    /// when empty.
    #[serde(default)]
    pub(crate) actions: Option<BTreeMap<String, ActionDecl>>,
    /// Anchor types the tile hints at. Optional: the platform derives anchors from the view
    /// snapshot, the frame and the page itself, so an app with none still works.
    #[serde(default)]
    pub(crate) anchors: Option<Vec<String>>,
    /// Instance settings (`design/SV-ARCH` AD-23): what one open instance of the tile shows,
    /// like a filter or a focus, typed like action arguments, with optional defaults. Each
    /// instance keeps its own values (`super::settings`).
    #[serde(default)]
    pub(crate) settings: BTreeMap<String, FieldDecl>,
}

impl Manifest {
    /// The app's name: its `title`, else its id in title case (`github-prs` reads "Github Prs").
    pub(crate) fn display_title(&self) -> String {
        match self.title.as_deref().map(str::trim) {
            Some(title) if !title.is_empty() => title.to_owned(),
            _ => self
                .app
                .split(['-', '_'])
                .filter(|word| !word.is_empty())
                .map(|word| {
                    let mut chars = word.chars();
                    chars.next().map_or_else(String::new, |first| {
                        first.to_uppercase().chain(chars).collect()
                    })
                })
                .collect::<Vec<_>>()
                .join(" "),
        }
    }

    /// A tile's tab name: its app's name, then the tile's `title` when it has one ("Gmail
    /// Inbox"). Never the tile's file.
    pub(crate) fn tile_title(&self, tile: &TileDecl) -> String {
        let app = self.display_title();
        match tile.title.as_deref().map(str::trim) {
            Some(title) if !title.is_empty() => format!("{app} {title}"),
            _ => app,
        }
    }
}

impl TileEntry {
    /// The tile as a declaration; a bare file name has no actions and no anchors.
    pub(crate) fn decl(&self) -> TileDecl {
        match self {
            Self::File(file) => TileDecl {
                file: file.clone(),
                title: None,
                actions: Some(BTreeMap::new()),
                anchors: Some(vec![]),
                settings: BTreeMap::new(),
            },
            Self::Tile(decl) => decl.clone(),
        }
    }
}

/// A view action: its typed arguments and what it does, for agents.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ActionDecl {
    #[serde(default)]
    pub(crate) args: BTreeMap<String, FieldDecl>,
    #[serde(default)]
    pub(crate) description: Option<String>,
}

/// A data verb as declared: `app.call` runs it (`super::verbs`), `app_describe` lists it.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct VerbDecl {
    #[serde(default)]
    pub(crate) args: BTreeMap<String, FieldDecl>,
    /// `always` or `never`; absent means `never`.
    #[serde(default)]
    pub(crate) confirm: Option<String>,
    #[serde(default)]
    pub(crate) description: Option<String>,
    /// The write tool on the app's own `server` this verb calls.
    #[serde(default)]
    pub(crate) tool: Option<String>,
    /// The tool's arguments: `"$args.<name>"` or a constant. Without it, the verb's arguments
    /// pass through as the tool's.
    #[serde(default)]
    pub(crate) map: Option<BTreeMap<String, serde_json::Value>>,
    /// How long a confirmed `confirm: always` verb waits, with Cancel, before it runs.
    #[serde(default)]
    pub(crate) hold: Option<String>,
}

/// The rules for one data verb, each finding at `verbs.<name>…`.
fn verb_findings(app: &str, name: &str, verb: &VerbDecl) -> Vec<Finding> {
    let at = format!("verbs.{name}");
    let mut out = vec![];
    if !name.starts_with(&format!("{app}.")) {
        out.push(finding(
            &at,
            format!("verb names start with the app id: {app}.…"),
        ));
    }
    if !matches!(verb.confirm.as_deref(), None | Some("always" | "never")) {
        out.push(finding(format!("{at}.confirm"), "use always or never"));
    }
    if verb.tool.as_deref().is_some_and(|t| t.trim().is_empty()) {
        out.push(finding(
            format!("{at}.tool"),
            "name a tool on the app's server",
        ));
    }
    if let Some(hold) = &verb.hold {
        match parse_interval(hold) {
            Some(_) if !verb.confirms() => out.push(finding(
                format!("{at}.hold"),
                "only a confirm: always verb holds",
            )),
            Some(d) if d.is_zero() || d > MAX_HOLD => {
                out.push(finding(format!("{at}.hold"), "hold between 1s and 60s"))
            }
            Some(_) => {}
            None => out.push(finding(
                format!("{at}.hold"),
                "write a number and s, like 10s",
            )),
        }
    }
    for (arg, def) in &verb.args {
        if field_type(FieldDecl::kind(def)).is_none() {
            out.push(finding(
                format!("{at}.args.{arg}"),
                "use text, number, boolean, yes-no, choice, date or list",
            ));
        }
    }
    for (key, value) in verb.map.iter().flatten() {
        if let Some(arg) = value.as_str().and_then(|v| v.strip_prefix("$args.")) {
            if !verb.args.contains_key(arg) {
                out.push(finding(
                    format!("{at}.map.{key}"),
                    format!("{arg} is not one of the verb's args"),
                ));
            }
        }
    }
    out
}

/// The longest `hold` a verb may ask for.
pub(crate) const MAX_HOLD: Duration = Duration::from_secs(60);

impl VerbDecl {
    /// Whether the person confirms each call.
    pub(crate) fn confirms(&self) -> bool {
        self.confirm.as_deref() == Some("always")
    }

    /// The hold after confirm, when the verb declares one.
    pub(crate) fn hold(&self) -> Option<Duration> {
        self.hold.as_deref().and_then(parse_interval)
    }
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct CollectionDecl {
    #[serde(default)]
    pub(crate) mode: Option<String>,
    #[serde(default)]
    pub(crate) id: Option<String>,
    #[serde(default)]
    pub(crate) title: Option<String>,
    #[serde(default)]
    pub(crate) order: Vec<String>,
    #[serde(default)]
    pub(crate) fields: BTreeMap<String, FieldDecl>,
    /// `files`: a live collection's published rows are also written as markdown files that
    /// agents can grep (`super::file_cache`).
    #[serde(default)]
    pub(crate) cache: Option<String>,
}

impl CollectionDecl {
    /// Whether the collection's published rows are written to the app's file cache.
    pub(crate) fn caches_files(&self) -> bool {
        self.cache.as_deref() == Some("files")
    }
}

/// A field as `name: type`, or as `name: {type, allowedValues, required}`.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub(crate) enum FieldDecl {
    Type(String),
    Full {
        #[serde(rename = "type")]
        kind: String,
        #[serde(default, rename = "allowedValues", alias = "allowed_values")]
        allowed_values: Vec<String>,
        #[serde(default)]
        required: bool,
        /// The value a tile setting has until one is saved. Settings only.
        #[serde(default)]
        default: Option<serde_json::Value>,
    },
}

impl FieldDecl {
    /// The declared default, for a tile setting.
    pub(crate) fn default_value(&self) -> Option<&serde_json::Value> {
        match self {
            Self::Full { default, .. } => default.as_ref(),
            Self::Type(_) => None,
        }
    }

    pub(crate) fn kind(&self) -> &str {
        match self {
            Self::Type(kind) | Self::Full { kind, .. } => kind,
        }
    }
}

/// The type a manifest field may have, as the records store names it.
pub(crate) fn field_type(kind: &str) -> Option<&'static str> {
    match kind.trim() {
        "boolean" => Some("boolean"),
        "list" => Some("list"),
        other => canonical_field_type(other),
    }
}

/// Whether `file` is a non-empty path that stays inside the package.
fn relative_inside(file: &str) -> bool {
    !str::is_empty(file)
        && Iterator::all(&mut Path::new(file).components(), |c| {
            matches!(c, Component::Normal(_))
        })
}

/// `5m`, `30s`, `1h`: a number and a unit.
pub(crate) fn parse_interval(text: &str) -> Option<Duration> {
    let text = text.trim();
    let split = str::find(text, |c: char| !c.is_ascii_digit())?;
    let (number, unit) = text.split_at(split);
    let number: u64 = Result::ok(str::parse::<u64>(number))?;
    let seconds = match unit {
        "s" => number,
        "m" => number.checked_mul(60)?,
        "h" => number.checked_mul(3600)?,
        _ => return None,
    };
    Some(Duration::from_secs(seconds))
}

impl Manifest {
    /// Parses `app.yaml`; a file that is not a manifest is one finding at its root.
    pub(crate) fn parse(text: &str) -> Result<Self, Vec<Finding>> {
        serde_yaml::from_str(text).map_err(|e| vec![finding("app.yaml", e.to_string())])
    }

    /// The name of the app's own sync collection: its `settings`, `status` and watermarks.
    pub(crate) fn sync_collection(&self) -> String {
        format!("{}-sync", self.app)
    }

    pub(crate) fn interval(&self) -> Duration {
        self.interval
            .as_deref()
            .and_then(parse_interval)
            .unwrap_or(DEFAULT_INTERVAL)
    }

    /// Every rule a package must pass before the engine serves it. `folder` is the name of the
    /// package's folder; `scope` is the content root it was found in.
    pub(crate) fn validate(&self, folder: &str, scope: Scope) -> Vec<Finding> {
        let mut out = vec![];
        if !crate::records::is_valid_id(&self.app) {
            out.push(finding(
                "app",
                "use letters, digits, '.', '_' or '-', starting with a letter or digit",
            ));
        } else if self.app != folder {
            out.push(finding(
                "app",
                format!("must match the package folder name, apps/{folder}/"),
            ));
        }
        match self.scope.as_deref() {
            None => {}
            Some("private") if scope == Scope::Private => {}
            Some("team") if scope == Scope::Team => {}
            Some("private" | "team") => out.push(finding(
                "scope",
                "must match where the package is: private in your Private content, team in a \
                 team's content",
            )),
            Some(_) => out.push(finding("scope", "use private or team")),
        }
        if self
            .server
            .as_deref()
            .is_none_or(|s| str::is_empty(s.trim()))
        {
            out.push(finding(
                "server",
                "name the id of an MCP server in config/mcp-servers.yml",
            ));
        }
        if Vec::is_empty(&self.read_tools) {
            out.push(finding(
                "read_tools",
                "list the server's read tools the app's sync may call",
            ));
        }
        if let Some(interval) = &self.interval {
            match parse_interval(interval) {
                Some(d) if d >= MIN_INTERVAL => {}
                Some(_) => out.push(finding("interval", "the shortest interval is 1m")),
                None => out.push(finding("interval", "write a number and s, m or h, like 5m")),
            }
        }
        if let Some(connector) = &self.connector {
            if !relative_inside(connector) {
                out.push(finding(
                    "connector",
                    "name a file inside the package, like connector.yaml",
                ));
            }
        }
        if self
            .how_to
            .as_deref()
            .is_none_or(|h| str::is_empty(h.trim()))
        {
            out.push(finding(
                "how_to",
                "write a note for agents: what the app is for and how to use it",
            ));
        }
        if self
            .title
            .as_deref()
            .is_some_and(|t| str::is_empty(t.trim()))
        {
            out.push(finding("title", "name the app, or leave title out"));
        }
        for (i, tile) in self.tiles.iter().enumerate() {
            let at = format!("tiles.{i}");
            let decl = match tile {
                TileEntry::File(_) => {
                    out.push(warning(
                        &at,
                        "write the tile as {file, actions, anchors}; a bare file name has no \
                         view actions",
                    ));
                    continue;
                }
                TileEntry::Tile(decl) => decl,
            };
            if !relative_inside(&decl.file) {
                out.push(finding(
                    format!("{at}.file"),
                    "name a file inside the package",
                ));
            }
            if decl
                .title
                .as_deref()
                .is_some_and(|t| str::is_empty(t.trim()))
            {
                out.push(finding(
                    format!("{at}.title"),
                    "name the tile, or leave title out",
                ));
            }
            for (name, setting) in &decl.settings {
                let at = format!("{at}.settings.{name}");
                if let Err(reason) = validate_field_name(name) {
                    out.push(finding(&at, reason));
                }
                if field_type(FieldDecl::kind(setting)).is_none() {
                    out.push(finding(
                        &at,
                        "use text, number, boolean, yes-no, choice, date or list",
                    ));
                } else if let Some(default) = setting.default_value() {
                    if !super::settings::fits(setting, default) {
                        out.push(finding(
                            format!("{at}.default"),
                            format!("the default must be a {}", FieldDecl::kind(setting)),
                        ));
                    }
                }
            }
            match &decl.actions {
                None => out.push(finding(
                    format!("{at}.actions"),
                    "declare the tile's view actions; write actions: {} for none",
                )),
                Some(actions) => {
                    for (name, action) in actions {
                        let at = format!("{at}.actions.{name}");
                        if !name
                            .strip_prefix(&format!("{}.", self.app))
                            .is_some_and(|rest| {
                                !str::is_empty(rest) && validate_field_name(rest).is_ok()
                            })
                        {
                            out.push(finding(
                                &at,
                                format!("view actions are named {}.<name>", self.app),
                            ));
                        }
                        if action
                            .description
                            .as_deref()
                            .is_none_or(|d| str::is_empty(d.trim()))
                        {
                            out.push(finding(
                                format!("{at}.description"),
                                "say what the action does, for agents",
                            ));
                        }
                        for (arg, def) in &action.args {
                            if field_type(FieldDecl::kind(def)).is_none() {
                                out.push(finding(
                                    format!("{at}.args.{arg}"),
                                    "use text, number, boolean, yes-no, choice, date or list",
                                ));
                            }
                        }
                    }
                }
            }
        }
        let sync = self.sync_collection();
        for (name, decl) in &self.collections {
            let at = format!("collections.{name}");
            if !crate::records::is_valid_id(name) {
                out.push(finding(&at, "use letters, digits, '.', '_' or '-'"));
            } else if !name.starts_with(&format!("{}-", self.app)) {
                out.push(finding(
                    &at,
                    format!("collection names start with the app id: {}-…", self.app),
                ));
            } else if *name == sync {
                out.push(finding(
                    &at,
                    format!("{sync} is the app's own sync collection"),
                ));
            }
            match decl.mode.as_deref() {
                Some("live" | "cached" | "owned") => {}
                Some(_) => out.push(finding(format!("{at}.mode"), "use live, cached or owned")),
                None => out.push(finding(
                    format!("{at}.mode"),
                    "declare live, cached or owned",
                )),
            }
            match decl.cache.as_deref() {
                None => {}
                Some("files") if decl.mode.as_deref() == Some("live") => {}
                Some("files") => out.push(finding(
                    format!("{at}.cache"),
                    "only a live collection writes a file cache",
                )),
                Some(_) => out.push(finding(format!("{at}.cache"), "use files")),
            }
            if !matches!(decl.id.as_deref(), None | Some("slug" | "generated")) {
                out.push(finding(format!("{at}.id"), "use slug or generated"));
            }
            if let Some(title) = &decl.title {
                if !decl.fields.contains_key(title) {
                    out.push(finding(format!("{at}.title"), "name one of the fields"));
                }
            }
            for (field, def) in &decl.fields {
                let at = format!("{at}.fields.{field}");
                if let Err(reason) = validate_field_name(field) {
                    out.push(finding(&at, reason));
                }
                if field_type(FieldDecl::kind(def)).is_none() {
                    out.push(finding(
                        &at,
                        "use text, number, boolean, yes-no, choice, date or list",
                    ));
                }
            }
        }
        for (name, verb) in &self.verbs {
            out.extend(verb_findings(&self.app, name, verb));
        }
        out
    }

    /// The records collections this app declares, plus its sync collection. Call only on a
    /// manifest that validated.
    pub(crate) fn collections(&self, scope: Scope) -> Vec<Collection> {
        let mut out: Vec<Collection> = self
            .collections
            .iter()
            .map(|(name, decl)| {
                let fields = decl
                    .fields
                    .iter()
                    .map(|(field, def)| {
                        let (allowed_values, required) = match def {
                            FieldDecl::Type(_) => (vec![], false),
                            FieldDecl::Full {
                                allowed_values,
                                required,
                                ..
                            } => (allowed_values.clone(), *required),
                        };
                        (
                            field.clone(),
                            FieldDef {
                                name: field.clone(),
                                r#type: field_type(FieldDecl::kind(def)).map(str::to_string),
                                allowed_values,
                                required,
                                official: false,
                            },
                        )
                    })
                    .collect();
                Collection {
                    name: name.clone(),
                    scope,
                    folder: Path::new("records").join(name),
                    id: if decl.id.as_deref() == Some("generated") {
                        IdRule::Generated
                    } else {
                        IdRule::Slug
                    },
                    title: decl.title.clone(),
                    fields,
                    order: decl.order.clone(),
                    options: Options::default(),
                    mode: match decl.mode.as_deref() {
                        Some("live") => Mode::Live,
                        Some("cached") => Mode::Cached,
                        _ => Mode::Owned,
                    },
                }
            })
            .collect();
        out.push(sync_collection(&self.sync_collection(), scope));
        out
    }
}

/// `<app>-sync`: one `settings` row (the on switch), one `status` row and one `watermark` row
/// per synced label or list. People and agents write `settings`; the runner writes the rest.
fn sync_collection(name: &str, scope: Scope) -> Collection {
    let fields = [
        ("kind", "text"),
        ("enabled", "boolean"),
        ("state", "text"),
        ("message", "text"),
        ("lastSyncAt", "text"),
        ("rowsWritten", "number"),
        ("label", "text"),
        ("newestId", "text"),
        ("newestAt", "text"),
    ]
    .into_iter()
    .map(|(field, kind)| {
        (
            field.to_string(),
            FieldDef {
                name: field.into(),
                r#type: Some(kind.into()),
                allowed_values: vec![],
                required: false,
                official: false,
            },
        )
    })
    .collect();
    Collection {
        name: name.into(),
        scope,
        folder: Path::new("records").join(name),
        id: IdRule::Slug,
        title: None,
        fields,
        order: vec![],
        options: Options::default(),
        mode: Mode::Owned,
    }
}
