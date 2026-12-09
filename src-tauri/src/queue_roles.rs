// SPDX-License-Identifier: MIT
//! Shared identity for durable team queues, stored beside the team's avatar packs.
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use rmcp::schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::commands::config_cache::{dir_stamp, file_stamp, ConfigCache, FileStamp};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RoleConfig {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub default_handler: Option<String>,
    /// `global`, `story:<id>` or `workspace:<id>`; absent reads as `global`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    /// When the record was first made, epoch milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<i64>,
    /// The role's state note; the handoff packet lives here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Who may take the role: saved-agent keys, or `any`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub takers: Option<Takers>,
    /// How the role shows in chat when it has a face of its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona: Option<RolePersona>,
}

/// A persona: the name and face a role chats under, beside its own name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RolePersona {
    pub name: String,
    /// A face as launches name one: `pack:id`, `#rrggbb` or an emoji.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub enum AnyTaker {
    #[serde(rename = "any")]
    Any,
}

/// Who may take a role: any session, or only the listed saved-agent keys.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum Takers {
    Any(AnyTaker),
    Agents(Vec<String>),
}

impl Takers {
    pub fn any() -> Self {
        Takers::Any(AnyTaker::Any)
    }
}

impl RoleConfig {
    /// A record for `id` with only the id set; `name` is the id prettified.
    pub fn new(id: &str) -> Self {
        RoleConfig {
            id: id.to_string(),
            name: role_label(id, None, None),
            icon: None,
            default_handler: None,
            scope: None,
            created_at: None,
            note: None,
            takers: None,
            persona: None,
        }
    }

    /// The readable label a session claiming this role shows: its persona's name, else its
    /// saved name (a saved Agent's), else one derived from its id ([`role_label`]). A name
    /// that is only the old default derivation ([`prettify`]) counts as no saved name.
    pub fn label(&self) -> String {
        let saved = Some(self.name.as_str()).filter(|name| *name != prettify(&self.id));
        role_label(&self.id, self.persona.as_ref(), saved)
    }

    /// `global`, `story:<id>` or `workspace:<id>`.
    pub fn scope_or_global(&self) -> &str {
        self.scope.as_deref().unwrap_or("global")
    }

    /// The record as the role tools return it.
    pub fn record(&self) -> serde_json::Value {
        serde_json::json!({
            "id": self.id,
            "displayName": self.name,
            "scope": self.scope_or_global(),
            "createdAt": self.created_at,
            "note": self.note,
            "takers": self.takers.clone().unwrap_or(Takers::Agents(vec![])),
            "persona": self.persona,
        })
    }
}

/// A role id as a name: `research-helper` is "Research Helper"; `team/role` is
/// "Role (team)".
pub fn prettify(id: &str) -> String {
    let (team, role) = match id.split_once('/') {
        Some((team, role)) => (Some(team), role),
        None => (None, id),
    };
    let words = role
        .split(|c: char| c == '-' || c == '_' || c == '.' || c.is_whitespace())
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut chars = w.chars();
            chars
                .next()
                .map(|c| c.to_uppercase().chain(chars).collect::<String>())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ");
    match team {
        Some(team) => format!("{words} ({team})"),
        None => words,
    }
}

/// The readable label of role `role_id` as a tab shows it: the persona's name when the role
/// has one, else `agent_name` (the saved Agent's name when the role id is a saved Agent), else
/// a label derived from the id. A scoped role `<role>:<scope>` reads `<scope> <Last role word>`
/// (`sv-story-lead:AB-151` is `AB-151 Lead`); an unscoped role reads its hyphen-separated
/// words capitalised, one- and two-letter words in upper case and a run of digits kept on its
/// word (`coordinator` is `Coordinator`, `lane-w-lead` is `Lane W Lead`, `sv-103-lead` is
/// `SV-103 Lead`). A team-prefixed id (`team/role`) names its team in parentheses, as
/// [`prettify`] does.
pub fn role_label(
    role_id: &str,
    persona: Option<&RolePersona>,
    agent_name: Option<&str>,
) -> String {
    if let Some(name) = persona.map(|p| p.name.trim()).filter(|n| !n.is_empty()) {
        return name.to_string();
    }
    if let Some(name) = agent_name.map(str::trim).filter(|n| !n.is_empty()) {
        return name.to_string();
    }
    let (team, role) = match role_id.trim().split_once('/') {
        Some((team, role)) => (Some(team), role),
        None => (None, role_id.trim()),
    };
    let words = match role.split_once(':') {
        Some((role, scope)) if !scope.trim().is_empty() => {
            let last = role.rsplit('-').find(|w| !w.is_empty()).unwrap_or(role);
            format!("{} {}", scope.trim(), label_word(last))
        }
        _ => {
            let mut words: Vec<String> = Vec::new();
            for word in role.split('-').filter(|w| !w.is_empty()) {
                let digits = word.chars().all(|c| c.is_ascii_digit());
                match words.last_mut() {
                    Some(previous) if digits => {
                        previous.push('-');
                        previous.push_str(word);
                    }
                    _ => words.push(label_word(word)),
                }
            }
            words.join(" ")
        }
    };
    match team {
        Some(team) => format!("{words} ({team})"),
        None => words,
    }
}

/// One word of a derived role label: capitalised, or upper case when it has at most two letters.
fn label_word(word: &str) -> String {
    if word.chars().count() <= 2 {
        return word.to_uppercase();
    }
    let mut chars = word.chars();
    chars
        .next()
        .map(|c| c.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

pub fn valid_scope(scope: &str) -> Result<(), String> {
    let ok = scope == "global"
        || ["story:", "workspace:"].iter().any(|p| {
            scope
                .strip_prefix(p)
                .is_some_and(|id| !id.trim().is_empty())
        });
    if ok {
        Ok(())
    } else {
        Err("scope must be global, story:<id> or workspace:<id>".into())
    }
}

pub fn normalize_role(role: &str) -> Result<String, String> {
    let id = role.trim().strip_prefix("role:").unwrap_or(role.trim());
    if id.is_empty() || id == "human" {
        return Err("a role needs a non-blank queue id other than human".into());
    }
    Ok(id.to_string())
}

fn path(content: &Path, id: &str) -> PathBuf {
    // Encode queue ids into filenames without changing their addresses.
    let key: String = id
        .bytes()
        .map(|b| {
            if b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_' {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect();
    content.join("roles").join(format!("{key}.yaml"))
}

/// The role id a file at `path` holds the record of: the inverse of [`path`], `None` for
/// any file that is not `roles/<encoded id>.yaml`.
pub fn id_from_record_path(path: &Path) -> Option<String> {
    if path.extension()? != "yaml" || path.parent()?.file_name()? != "roles" {
        return None;
    }
    let stem = path.file_stem()?.to_str()?.as_bytes();
    let mut id = Vec::new();
    let mut i = 0;
    while i < stem.len() {
        if stem[i] == b'%' {
            let hex = std::str::from_utf8(stem.get(i + 1..i + 3)?).ok()?;
            id.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            id.push(stem[i]);
            i += 1;
        }
    }
    String::from_utf8(id).ok().filter(|id| !id.is_empty())
}

pub fn list(content: &Path) -> Result<Vec<RoleConfig>, String> {
    list_for(content, &Default::default())
}

pub(crate) fn list_for(
    content: &Path,
    scope: &crate::context_repo::caller_scope::CallerScope,
) -> Result<Vec<RoleConfig>, String> {
    use crate::agents::content_reader::ContentReader;
    let dir = content.join("roles");
    let entries = match scope.list(&dir) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut out = Vec::new();
    for entry in entries {
        let path = dir.join(entry);
        if !scope.allows(&path) {
            continue;
        }
        if path.extension().and_then(|s| s.to_str()) != Some("yaml") {
            continue;
        }
        let config: RoleConfig = serde_yaml::from_str(&scope.read_admitted(&path)?)
            .map_err(|e| format!("{}: {e}", path.display()))?;
        out.push(config);
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

type RolesStamp = (
    (Option<FileStamp>, Vec<(OsString, Option<FileStamp>)>),
    Vec<Option<FileStamp>>,
);

/// Role configs read by the app's hot paths, by content folder and caller scope.
pub(crate) static ROLE_CONFIGS: ConfigCache<(PathBuf, String), RolesStamp, Vec<RoleConfig>> =
    ConfigCache::new();

/// [`list_for`], kept until the `roles/` folder or an entry in it moves, a file that
/// decides what the scope admits moves (the team's own `config/sharing.yml`, and for a
/// team scope the org's `teams.yml` and `org.yml` and each ancestor's
/// `config/sharing.yml`), or [`save`] writes.
pub(crate) fn list_for_cached(
    content: &Path,
    scope: &crate::context_repo::caller_scope::CallerScope,
) -> Result<Vec<RoleConfig>, String> {
    let mut files = vec![content
        .parent()
        .unwrap_or(content)
        .join("config/sharing.yml")];
    files.extend(crate::context_repo::caller_scope::CallerScope::admission_files(scope));
    ConfigCache::get(
        &ROLE_CONFIGS,
        &(content.to_path_buf(), scope.cache_key().to_string()),
        || {
            let stamps = files.iter().map(PathBuf::as_path).map(file_stamp).collect();
            (dir_stamp(&content.join("roles")), stamps)
        },
        || list_for(content, scope),
    )
}

pub fn save(content: &Path, mut config: RoleConfig) -> Result<RoleConfig, String> {
    config.id = normalize_role(&config.id)?;
    config.name = config.name.trim().to_string();
    if config.name.is_empty() {
        return Err("give the role a display name".into());
    }
    if config
        .icon
        .as_deref()
        .is_some_and(|v| crate::avatars::parse_face_ref(v).is_none())
    {
        return Err("icon must be a pack:id reference, or null for the default piece".into());
    }
    if let Some(scope) = config.scope.as_deref() {
        valid_scope(scope)?;
    }
    let dest = path(content, &config.id);
    // A save that doesn't name the record fields (the settings screen doesn't) keeps them.
    if let Some(existing) = read_one(&dest)? {
        config.scope = config.scope.or(existing.scope);
        config.created_at = config.created_at.or(existing.created_at);
        config.note = config.note.or(existing.note);
        config.takers = config.takers.or(existing.takers);
        config.persona = config.persona.or(existing.persona);
    }
    config
        .created_at
        .get_or_insert_with(|| chrono::Utc::now().timestamp_millis());
    std::fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
    let yaml = serde_yaml::to_string(&config).map_err(|e| e.to_string())?;
    crate::content_engine::atomic_io::write_tmp_fsync_rename(&dest, yaml.as_bytes())
        .map_err(|e| e.to_string())?;
    ConfigCache::invalidate(&ROLE_CONFIGS);
    Ok(config)
}

fn read_one(dest: &Path) -> Result<Option<RoleConfig>, String> {
    match std::fs::read_to_string(dest) {
        Ok(yaml) => serde_yaml::from_str(&yaml)
            .map(Some)
            .map_err(|e| format!("{}: {e}", dest.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// The record of role `id`, if one exists.
pub fn get(content: &Path, id: &str) -> Result<Option<RoleConfig>, String> {
    read_one(&path(content, &normalize_role(id)?))
}

/// What a create call asks for. Unset fields take the defaults.
#[derive(Debug, Default, Clone)]
pub struct RoleCreate {
    pub display_name: Option<String>,
    pub scope: Option<String>,
    pub note: Option<String>,
    pub takers: Option<Takers>,
}

/// Make the record for `id`, or return the one that exists, untouched. Creating is an
/// idempotent upsert, so two agents creating the same role at once is harmless: the
/// second returns the first's record. `created` says whether this call made it.
pub fn create(content: &Path, id: &str, request: RoleCreate) -> Result<(RoleConfig, bool), String> {
    let id = normalize_role(id)?;
    let dest = path(content, &id);
    if let Some(existing) = read_one(&dest)? {
        return Ok((existing, false));
    }
    let mut config = RoleConfig::new(&id);
    if let Some(name) = request.display_name.map(|n| n.trim().to_string()) {
        if !name.is_empty() {
            config.name = name;
        }
    }
    if let Some(scope) = request.scope {
        valid_scope(&scope)?;
        config.scope = Some(scope);
    }
    config.note = request.note;
    config.takers = Some(request.takers.unwrap_or_else(Takers::any));
    config.created_at = Some(chrono::Utc::now().timestamp_millis());
    std::fs::create_dir_all(dest.parent().unwrap()).map_err(|e| e.to_string())?;
    let yaml = serde_yaml::to_string(&config).map_err(|e| e.to_string())?;
    // Exclusive create: of two racing creators one wins and the other reads its record.
    match write_new(&dest, yaml.as_bytes()) {
        Ok(()) => {
            ConfigCache::invalidate(&ROLE_CONFIGS);
            Ok((config, true))
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let existing = read_one(&dest)?.ok_or("role record vanished while creating it")?;
            Ok((existing, false))
        }
        Err(e) => Err(e.to_string()),
    }
}

fn write_new(dest: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = dest.with_extension(format!("yaml.new-{}", uuid::Uuid::new_v4()));
    std::fs::File::create(&tmp)?.write_all(bytes)?;
    // hard_link fails if `dest` exists, which is the exclusive create we need.
    let linked = std::fs::hard_link(&tmp, dest);
    let _ = std::fs::remove_file(&tmp);
    linked
}

/// Whether `takers` lets a CLI session take the role with `role_take`: only a role
/// that is new, or one open to any taker.
pub fn open_to_take(existing: Option<&RoleConfig>) -> bool {
    match existing {
        None => true,
        Some(r) => r.takers == Some(Takers::any()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context_repo::caller_scope::CallerScope;

    #[test]
    fn case_distinct_roles_keep_separate_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let lower = RoleConfig {
            id: "qa".into(),
            name: "Quality".into(),
            icon: Some("builtin-chess:rook".into()),
            default_handler: Some("acme/dev/qa-handler".into()),
            scope: None,
            created_at: None,
            note: None,
            takers: None,
            persona: None,
        };
        let upper = RoleConfig {
            id: "QA".into(),
            name: "Quality Assurance".into(),
            icon: Some("builtin-chess:knight".into()),
            default_handler: Some("acme/dev/QA-handler".into()),
            scope: None,
            created_at: None,
            note: None,
            takers: None,
            persona: None,
        };

        let lower = save(tmp.path(), lower).unwrap();
        let upper = save(tmp.path(), upper).unwrap();

        assert_eq!(list(tmp.path()).unwrap(), vec![upper, lower]);
        assert!(tmp.path().join("roles/qa.yaml").is_file());
        assert!(tmp.path().join("roles/%51%41.yaml").is_file());
    }

    #[test]
    fn rename_and_icon_changes_preserve_the_queue_and_handler() {
        let tmp = tempfile::tempdir().unwrap();
        let mut role = RoleConfig {
            id: "reviewer".into(),
            name: "Reviewer".into(),
            icon: None,
            default_handler: Some("acme/dev/review-bot".into()),
            scope: None,
            created_at: None,
            note: None,
            takers: None,
            persona: None,
        };
        role = save(tmp.path(), role).unwrap();
        role.name = "Review".into();
        role.icon = Some("builtin-chess:knight".into());
        let role = save(tmp.path(), role).unwrap();
        assert_eq!(list(tmp.path()).unwrap(), vec![role]);
    }

    #[test]
    fn a_record_path_names_the_role_it_holds() {
        let content = Path::new("/ctx/content");
        for id in ["qa", "QA", "lead-2", "a b", "ünï"] {
            assert_eq!(
                id_from_record_path(&path(content, id)).as_deref(),
                Some(id),
                "{id}"
            );
        }
        assert_eq!(id_from_record_path(Path::new("/ctx/content/roles/x.md")), None);
        assert_eq!(id_from_record_path(Path::new("/ctx/content/notes/x.yaml")), None);
        assert_eq!(id_from_record_path(Path::new("/ctx/content/roles/%ZZ.yaml")), None);
    }

    #[test]
    fn list_for_cached_until_roles_change() {
        let _armed = crate::commands::config_cache::arm_this_thread();
        let tmp = tempfile::tempdir().unwrap();
        let content = tmp.path().join("content");
        let scope = Default::default();
        let key = (content.clone(), CallerScope::cache_key(&scope).to_string());
        let role = RoleConfig {
            id: "reviewer".into(),
            name: "Reviewer".into(),
            icon: None,
            default_handler: None,
            scope: None,
            created_at: None,
            note: None,
            takers: None,
            persona: None,
        };
        let mut role = save(&content, role).unwrap();
        assert_eq!(
            list_for_cached(&content, &scope).unwrap(),
            vec![role.clone()]
        );
        assert_eq!(
            list_for_cached(&content, &scope).unwrap(),
            vec![role.clone()]
        );
        let reads = ROLE_CONFIGS.reads(&key);
        assert_eq!(
            (reads.stamps, reads.loads),
            (1, 1),
            "second read: no file read"
        );

        std::fs::write(
            content.join("roles/reviewer.yaml"),
            "id: reviewer\nname: Hand edited\n",
        )
        .unwrap();
        ROLE_CONFIGS.expire();
        assert_eq!(
            list_for_cached(&content, &scope).unwrap()[0].name,
            "Hand edited",
            "an unreported edit shows once the window closes"
        );

        role.name = "Saved".into();
        let role = save(&content, role).unwrap();
        assert_eq!(
            list_for_cached(&content, &scope).unwrap(),
            vec![role],
            "a save shows at once"
        );
    }

    #[test]
    fn list_for_cached_until_an_ancestor_sharing_changes() {
        use crate::context_repo::inheritance::{team_view, test_fixture};
        let _armed = crate::commands::config_cache::arm_this_thread();
        let (_tmp, root) = test_fixture();
        // The child reads the grand team's roles through the parent: both hops share them.
        let share = "share:\n  - content/roles/**\n";
        std::fs::write(root.join("grand/config/sharing.yml"), share).unwrap();
        std::fs::write(root.join("parent/config/sharing.yml"), share).unwrap();
        let content = root.join("grand/content");
        let role = RoleConfig {
            id: "reviewer".into(),
            name: "Reviewer".into(),
            icon: None,
            default_handler: None,
            scope: None,
            created_at: None,
            note: None,
            takers: None,
            persona: None,
        };
        let role = save(&content, role).unwrap();
        let child = || CallerScope::Team(team_view(&root, "acme/ctx", "child"));
        assert_eq!(list_for_cached(&content, &child()).unwrap(), vec![role]);

        // A hand edit to the middle hop's sharing, which no app event reports.
        std::fs::write(root.join("parent/config/sharing.yml"), "share: []\n").unwrap();
        ROLE_CONFIGS.expire();
        assert_eq!(
            list_for_cached(&content, &child()).unwrap(),
            Vec::new(),
            "the parent's sharing.yml is in the stamp, so the child's list reloads"
        );
        let key = (content, CallerScope::cache_key(&child()).to_string());
        let reads = ROLE_CONFIGS.reads(&key);
        assert_eq!((reads.stamps, reads.loads), (2, 2));
    }

    #[test]
    fn prettify_turns_an_id_into_a_name() {
        assert_eq!(prettify("research-helper"), "Research Helper");
        assert_eq!(prettify("coordinator"), "Coordinator");
        assert_eq!(prettify("alpha/qa_lead"), "Qa Lead (alpha)");
    }

    /// The label a claimed role shows, persona first, then the saved
    /// Agent's name, then one derived from the id.
    #[test]
    fn role_label_prefers_the_persona_then_the_agent_name_then_derives_one() {
        let persona = RolePersona {
            name: "Ada".into(),
            avatar: None,
        };
        assert_eq!(
            role_label("coordinator", Some(&persona), Some("Sprint Lead")),
            "Ada"
        );
        assert_eq!(
            role_label("coordinator", None, Some("Sprint Lead")),
            "Sprint Lead"
        );
        assert_eq!(role_label("coordinator", None, Some("  ")), "Coordinator");
        assert_eq!(role_label("coordinator", None, None), "Coordinator");
        assert_eq!(role_label("lane-w-lead", None, None), "Lane W Lead");
        assert_eq!(role_label("sv-103-lead", None, None), "SV-103 Lead");
        assert_eq!(
            role_label("sv-story-lead:AB-151", None, None),
            "AB-151 Lead"
        );
        assert_eq!(role_label("alpha/qa-lead", None, None), "QA Lead (alpha)");
    }

    #[test]
    fn a_records_label_ignores_the_old_default_name_but_keeps_a_saved_one() {
        let mut role = RoleConfig::new("sv-story-lead:AB-151");
        assert_eq!(role.name, "AB-151 Lead");
        assert_eq!(role.label(), "AB-151 Lead");
        // A record written by an older build carries the old derivation as its name.
        role.name = prettify("sv-story-lead:AB-151");
        assert_eq!(role.label(), "AB-151 Lead");
        role.name = "Story Lead".into();
        assert_eq!(role.label(), "Story Lead");
        role.persona = Some(RolePersona {
            name: "Ada".into(),
            avatar: Some("#ff8800".into()),
        });
        assert_eq!(role.label(), "Ada");
    }

    #[test]
    fn create_is_an_idempotent_upsert_that_keeps_the_first_record() {
        let tmp = tempfile::tempdir().unwrap();
        let (first, made) = create(tmp.path(), "research-helper", RoleCreate::default()).unwrap();
        assert!(made);
        assert_eq!(first.name, "Research Helper");
        assert_eq!(first.scope_or_global(), "global");
        assert_eq!(first.takers, Some(Takers::any()));
        assert!(first.created_at.is_some());

        let again = RoleCreate {
            display_name: Some("Someone Else".into()),
            note: Some("late".into()),
            ..RoleCreate::default()
        };
        let (second, made) = create(tmp.path(), "role:research-helper", again).unwrap();
        assert!(!made);
        assert_eq!(second, first);
        assert_eq!(list(tmp.path()).unwrap(), vec![first]);
    }

    #[test]
    fn two_creators_at_once_leave_one_record() {
        let tmp = tempfile::tempdir().unwrap();
        let content = tmp.path().to_path_buf();
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let content = content.clone();
                std::thread::spawn(move || {
                    let request = RoleCreate {
                        note: Some(format!("from {i}")),
                        ..RoleCreate::default()
                    };
                    create(&content, "lead", request).unwrap()
                })
            })
            .collect();
        let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|(_, made)| *made).count(), 1);
        let stored = get(&content, "lead").unwrap().unwrap();
        assert!(results.iter().all(|(r, _)| r == &stored));
        assert_eq!(list(&content).unwrap().len(), 1);
    }

    #[test]
    fn create_checks_the_scope() {
        let tmp = tempfile::tempdir().unwrap();
        for bad in ["team", "story:", "workspace: "] {
            let request = RoleCreate {
                scope: Some(bad.into()),
                ..RoleCreate::default()
            };
            assert!(create(tmp.path(), "x", request).is_err(), "{bad}");
        }
        let request = RoleCreate {
            scope: Some("story:abc".into()),
            ..RoleCreate::default()
        };
        assert_eq!(
            create(tmp.path(), "x", request)
                .unwrap()
                .0
                .scope_or_global(),
            "story:abc"
        );
    }

    #[test]
    fn a_settings_save_keeps_the_record_fields_it_does_not_send() {
        let tmp = tempfile::tempdir().unwrap();
        let request = RoleCreate {
            note: Some("state".into()),
            takers: Some(Takers::Agents(vec!["acme/dev/coordinator".into()])),
            scope: Some("workspace:w1".into()),
            ..RoleCreate::default()
        };
        let (made, _) = create(tmp.path(), "lead", request).unwrap();
        let mut edit = RoleConfig::new("lead");
        edit.name = "Lead".into();
        let saved = save(tmp.path(), edit).unwrap();
        assert_eq!(saved.name, "Lead");
        assert_eq!(saved.created_at, made.created_at);
        assert_eq!(saved.note.as_deref(), Some("state"));
        assert_eq!(saved.scope.as_deref(), Some("workspace:w1"));
        assert_eq!(saved.takers, made.takers);
    }

    #[test]
    fn takers_read_as_any_or_a_list_and_round_trip() {
        let any: RoleConfig = serde_yaml::from_str("id: a\nname: A\ntakers: any\n").unwrap();
        assert_eq!(any.takers, Some(Takers::any()));
        let some: RoleConfig =
            serde_yaml::from_str("id: a\nname: A\ntakers: [acme/dev/x]\n").unwrap();
        assert_eq!(some.takers, Some(Takers::Agents(vec!["acme/dev/x".into()])));
        assert!(serde_yaml::from_str::<RoleConfig>("id: a\nname: A\ntakers: nobody\n").is_err());
        let old: RoleConfig = serde_yaml::from_str("id: a\nname: A\n").unwrap();
        assert_eq!(old.takers, None);
        assert_eq!(
            serde_yaml::to_string(&any).unwrap().contains("takers: any"),
            true
        );
    }

    #[test]
    fn role_take_is_open_to_a_new_role_or_one_that_takes_any() {
        assert!(open_to_take(None));
        let mut role = RoleConfig::new("x");
        assert!(!open_to_take(Some(&role)), "an old record names no takers");
        role.takers = Some(Takers::Agents(vec!["acme/dev/x".into()]));
        assert!(!open_to_take(Some(&role)));
        role.takers = Some(Takers::any());
        assert!(open_to_take(Some(&role)));
    }
}

/// Missing keeps a saved default; JSON null explicitly clears it.
pub fn nullable_role<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

pub fn effective_role(
    saved: Option<&str>,
    choice: Option<&Option<String>>,
) -> Result<Option<String>, String> {
    match choice {
        None => saved.map(normalize_role).transpose(),
        Some(None) => Ok(None),
        Some(Some(role)) => normalize_role(role).map(Some),
    }
}
