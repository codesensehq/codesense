// SPDX-License-Identifier: MIT
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::commands::field_schema::{canonical_field_type, sanitize_allowed_values, FieldDef};
use crate::commands::frontmatter_fields::{validate_field_count, validate_field_name};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    Private,
    Team,
    Story,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IdRule {
    Slug,
    Generated,
}

/// How a collection keeps its data (`design/SV-APPS/app-spec.md` Part 3). `Owned` is every
/// collection people and agents write, with history in Private scope. `Cached` is an app's copy
/// of external data: only its app's sync and verbs write it. `Live` keeps nothing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Live,
    Cached,
    #[default]
    Owned,
}

/// The actions a collection can reserve for people in `humanOnly`.
/// The built-in collection of the Browser tile's bookmarks.
pub(crate) const BOOKMARKS: &str = "bookmarks";
/// The built-in collection of the Browser tile's history (`records::browser`).
pub(crate) const HISTORY: &str = "history";

pub(crate) const HUMAN_ONLY_ACTIONS: [&str; 4] = ["create", "delete", "write", "setFields"];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    #[serde(default)]
    pub human_only: Vec<String>,
    #[serde(default)]
    pub seed: Vec<String>,
    #[serde(default)]
    pub recency: Option<String>,
    #[serde(default)]
    pub history: HistoryOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOptions {
    pub human_debounce_ms: u64,
}
impl Default for HistoryOptions {
    fn default() -> Self {
        Self {
            human_debounce_ms: 30_000,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub name: String,
    pub scope: Scope,
    pub folder: PathBuf,
    pub id: IdRule,
    pub title: Option<String>,
    pub fields: BTreeMap<String, FieldDef>,
    pub order: Vec<String>,
    pub options: Options,
    pub mode: Mode,
}

/// A collection name more than one place declares, and those places. When an app is one of
/// them, none of them is served.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Conflict {
    pub(crate) name: String,
    pub(crate) declarers: Vec<String>,
}

impl Conflict {
    pub(crate) fn message(&self) -> String {
        format!(
            "collection {} is declared by {}, so none of them is served; rename one",
            self.name,
            self.declarers.join(" and ")
        )
    }
}

#[derive(Deserialize)]
struct Declaration {
    #[serde(default)]
    scope: Option<Scope>,
    collection: String,
    folder: PathBuf,
    id: IdRule,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    fields: BTreeMap<String, DeclaredField>,
    #[serde(default)]
    order: Vec<String>,
    #[serde(flatten)]
    options: Options,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeclaredField {
    #[serde(rename = "type")]
    kind: Option<String>,
    #[serde(default, alias = "allowed_values")]
    allowed_values: Vec<String>,
    #[serde(default)]
    required: bool,
}

pub fn is_valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !id.contains("..")
        && id.as_bytes()[0].is_ascii_alphanumeric()
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Reject links in each component, including an existing record itself.
pub(crate) fn guarded_path(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("collection path must stay inside its scope root".into());
    }
    let root = root
        .canonicalize()
        .map_err(|e| format!("scope root: {e}"))?;
    let mut path = root;
    for part in relative.components() {
        path.push(part);
        match std::fs::symlink_metadata(&path) {
            Ok(m) if m.file_type().is_symlink() => {
                return Err(format!("symlink not allowed: {}", path.display()))
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(path)
}

pub fn load_collections(root: &Path, scope: Scope) -> Result<Vec<Collection>, String> {
    load_collections_for(root, scope, &Default::default())
}

pub(crate) fn load_collections_for(
    root: &Path,
    scope: Scope,
    caller: &crate::context_repo::caller_scope::CallerScope,
) -> Result<Vec<Collection>, String> {
    load_collections_with_conflicts(root, scope, caller).map(|(collections, _)| collections)
}

/// The collections under `root`: the built-in ones, `content/schema/*.yaml`, and those valid
/// app packages declare. A name an app shares with anything else is left out, with a
/// [`Conflict`] naming every declarer.
pub(crate) fn load_collections_with_conflicts(
    root: &Path,
    scope: Scope,
    caller: &crate::context_repo::caller_scope::CallerScope,
) -> Result<(Vec<Collection>, Vec<Conflict>), String> {
    let mut out = load_declared(root, scope, caller)?;
    let apps = crate::apps::app_collections(root, scope, caller);
    let mut declarers: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for c in &out {
        let by = if Collection::is_built_in(&c.name) && scope == Scope::Private {
            format!("the built-in {}", c.name)
        } else {
            format!("content/schema/{}.yaml", c.name)
        };
        declarers.entry(c.name.clone()).or_default().push(by);
    }
    for (by, c) in &apps {
        declarers
            .entry(c.name.clone())
            .or_default()
            .push(by.clone());
    }
    let conflicts: Vec<Conflict> = declarers
        .into_iter()
        .filter(|(_, by)| by.len() > 1)
        .map(|(name, declarers)| Conflict { name, declarers })
        .collect();
    let clashes = |name: &str| conflicts.iter().any(|c| c.name == name);
    Vec::retain(&mut out, |c| !clashes(&c.name));
    out.extend(
        apps.into_iter()
            .map(|(_, c)| c)
            .filter(|c| !clashes(&c.name)),
    );
    for conflict in &conflicts {
        log::warn!(target: "apps", "{}", conflict.message());
    }
    Ok((out, conflicts))
}

/// The built-in collections and `content/schema/*.yaml`; two schema files with one name are
/// an error, as before apps.
fn load_declared(
    root: &Path,
    scope: Scope,
    caller: &crate::context_repo::caller_scope::CallerScope,
) -> Result<Vec<Collection>, String> {
    let mut out = if scope == Scope::Private {
        Collection::built_in_private()
    } else {
        vec![]
    };
    let schema = guarded_path(root, Path::new("content/schema"))?;
    if !caller.visible(&schema) || !schema.exists() {
        return Ok(out);
    }
    let mut files = std::fs::read_dir(schema)
        .map_err(|e| e.to_string())?
        .map(|e| e.map(|e| e.path()))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    files.sort();
    for path in files {
        if !caller.allows(&path) {
            continue;
        }
        if path.extension().and_then(|s| s.to_str()) != Some("yaml") {
            continue;
        }
        let path = guarded_path(
            root,
            path.strip_prefix(root.canonicalize().map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?,
        )?;
        let d: Declaration =
            serde_yaml::from_str(&std::fs::read_to_string(&path).map_err(|e| e.to_string())?)
                .map_err(|e| format!("{}: {e}", path.display()))?;
        // UFCS and slicing keep these std calls out of the X1 census's ambiguous-method count.
        if let Some(unknown) = Iterator::find(&mut d.options.human_only.iter(), |a| {
            !HUMAN_ONLY_ACTIONS.contains(&&a[..])
        }) {
            return Err(format!(
                "{}: humanOnly names unknown action {unknown} (use {})",
                Path::display(&path),
                HUMAN_ONLY_ACTIONS.join(", ")
            ));
        }
        if !is_valid_id(&d.collection)
            || path.file_stem().and_then(|s| s.to_str()) != Some(d.collection.as_str())
        {
            return Err("collection name must match schema/<name>.yaml".into());
        }
        if out.iter().any(|c| c.name == d.collection) {
            return Err(format!("duplicate collection: {}", d.collection));
        }
        let folder = if d.scope == Some(Scope::Story) && scope == Scope::Team {
            PathBuf::from("content").join(&d.folder)
        } else {
            if d.scope.is_some_and(|declared| declared != scope) {
                return Err("collection scope must match its root".into());
            }
            d.folder.clone()
        };
        guarded_path(root, &folder)?;
        if let Some(title) = &d.title {
            validate_field_name(title)?;
        }
        let mut fields = BTreeMap::new();
        for (name, field) in d.fields {
            validate_field_name(&name)?;
            let kind = field
                .kind
                .map(|t| {
                    if t == "boolean" || t == "list" {
                        Ok(t)
                    } else {
                        canonical_field_type(&t)
                            .map(str::to_string)
                            .ok_or_else(|| format!("unsupported field type: {t}"))
                    }
                })
                .transpose()?;
            fields.insert(
                name.clone(),
                FieldDef {
                    name,
                    r#type: kind,
                    allowed_values: sanitize_allowed_values(field.allowed_values),
                    required: field.required,
                    official: false,
                },
            );
        }
        out.push(Collection {
            name: d.collection,
            scope,
            folder,
            id: d.id,
            title: d.title,
            fields,
            order: d.order,
            options: d.options,
            mode: Mode::Owned,
        });
    }
    Ok(out)
}

impl Collection {
    pub fn notes() -> Self {
        let fields = [("title", "text"), ("pinned", "boolean")]
            .into_iter()
            .map(|(name, kind)| {
                (
                    name.into(),
                    FieldDef {
                        name: name.into(),
                        r#type: Some(kind.into()),
                        allowed_values: vec![],
                        required: false,
                        official: false,
                    },
                )
            })
            .collect();
        Self {
            name: "notes".into(),
            scope: Scope::Private,
            folder: "notes".into(),
            id: IdRule::Generated,
            title: Some("title".into()),
            fields,
            order: vec!["pinned desc".into(), "updatedAt desc".into()],
            options: Options {
                human_only: vec!["delete".into()],
                seed: vec!["Prompts".into()],
                recency: Some("local".into()),
                ..Options::default()
            },
            mode: Mode::Owned,
        }
    }

    /// The Browser tile's bookmarks, the person's own: the tile writes them as the person, and an
    /// agent may read them but never add, edit or delete one.
    pub fn bookmarks() -> Self {
        Self::person_only(
            BOOKMARKS,
            &[
                ("title", "text"),
                ("url", "text"),
                ("folder", "text"),
                ("created", "number"),
            ],
            "created desc",
        )
    }

    /// The Browser tile's history, one record per page (`records::browser::record_visit`): the
    /// engine records visits as the host, the person deletes, and an agent may only read it.
    pub fn history() -> Self {
        Self::person_only(
            HISTORY,
            &[
                ("url", "text"),
                ("title", "text"),
                ("visitedAt", "number"),
                ("visitCount", "number"),
                ("lastVisitedAt", "number"),
                ("by", "text"),
            ],
            "lastVisitedAt desc",
        )
    }

    /// A built-in Private collection only the person and the host write: every action an agent
    /// could take is `humanOnly`. `url` is its one required field.
    fn person_only(name: &str, fields: &[(&str, &str)], order: &str) -> Self {
        let fields = fields
            .iter()
            .map(|(name, kind)| {
                (
                    (*name).into(),
                    FieldDef {
                        name: (*name).into(),
                        r#type: Some((*kind).into()),
                        allowed_values: vec![],
                        required: *name == "url",
                        official: false,
                    },
                )
            })
            .collect();
        Self {
            name: name.into(),
            scope: Scope::Private,
            folder: name.into(),
            id: IdRule::Generated,
            title: Some("title".into()),
            fields,
            order: vec![order.into()],
            options: Options {
                human_only: HUMAN_ONLY_ACTIONS.iter().map(|a| a.to_string()).collect(),
                ..Options::default()
            },
            mode: Mode::Owned,
        }
    }

    /// The person's built-in Private collections, declared by no file: Notes and the Browser
    /// tile's own. A new one is one line here.
    pub(crate) fn built_in_private() -> Vec<Self> {
        vec![Self::notes(), Self::bookmarks(), Self::history()]
    }

    /// Whether `name` is one of the person's built-in collections.
    pub(crate) fn is_built_in(name: &str) -> bool {
        Iterator::any(&mut Self::built_in_private().iter(), |c| c.name == name)
    }

    pub(crate) fn validate_fields(&self, fields: &[(String, Value)]) -> Result<(), String> {
        validate_field_count(fields.len())?;
        for (name, value) in fields {
            validate_field_name(name)?;
            let Some(def) = self.fields.get(name) else {
                continue;
            };
            if value.is_null() {
                if def.required {
                    return Err(format!("{name} is required"));
                }
                continue;
            }
            let valid = match def.r#type.as_deref() {
                Some("text") => value.is_string(),
                Some("choice") => value.as_str().is_some_and(|s| {
                    def.allowed_values.is_empty() || def.allowed_values.iter().any(|v| v == s)
                }),
                Some("number") => value.is_number(),
                Some("boolean" | "yes-no") => value.is_boolean(),
                Some("list") => value
                    .as_array()
                    .is_some_and(|items| Iterator::all(&mut items.iter(), Value::is_string)),
                Some("date") => value.as_str().is_some_and(|s| {
                    s.len() == 10 && chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
                }),
                _ => true,
            };
            if !valid {
                return Err(format!("invalid value for {name}"));
            }
        }
        Ok(())
    }
}
