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

/// One problem with a package: where it is (a dotted path into the manifest) and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct Finding {
    pub(crate) path: String,
    pub(crate) reason: String,
}

fn finding(path: impl Into<String>, reason: impl Into<String>) -> Finding {
    Finding {
        path: path.into(),
        reason: reason.into(),
    }
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Manifest {
    pub(crate) app: String,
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
    },
}

impl FieldDecl {
    fn kind(&self) -> &str {
        match self {
            Self::Type(kind) | Self::Full { kind, .. } => kind,
        }
    }
}

/// The type a manifest field may have, as the records store names it.
fn field_type(kind: &str) -> Option<&'static str> {
    match kind.trim() {
        "boolean" => Some("boolean"),
        "list" => Some("list"),
        other => canonical_field_type(other),
    }
}

/// `5m`, `30s`, `1h`: a number and a unit.
pub(crate) fn parse_interval(text: &str) -> Option<Duration> {
    let text = text.trim();
    let split = text.find(|c: char| !c.is_ascii_digit())?;
    let (number, unit) = text.split_at(split);
    let number: u64 = number.parse().ok()?;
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
        if self.server.as_deref().is_none_or(|s| s.trim().is_empty()) {
            out.push(finding(
                "server",
                "name the id of an MCP server in config/mcp-servers.yml",
            ));
        }
        if self.read_tools.is_empty() {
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
            let path = Path::new(connector);
            if connector.is_empty()
                || path
                    .components()
                    .any(|c| !matches!(c, Component::Normal(_)))
            {
                out.push(finding(
                    "connector",
                    "name a file inside the package, like connector.yaml",
                ));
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
                if field_type(def.kind()).is_none() {
                    out.push(finding(
                        &at,
                        "use text, number, boolean, yes-no, choice, date or list",
                    ));
                }
            }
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
                                r#type: field_type(def.kind()).map(str::to_string),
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
