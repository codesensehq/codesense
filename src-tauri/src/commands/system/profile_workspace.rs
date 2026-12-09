// SPDX-License-Identifier: MIT
//! Only workspace choices are profile scoped. Global preferences stay at their old paths.
use serde_json::{Map, Value};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Mutex,
};
static IO: Mutex<()> = Mutex::new(());
/// Each app-state file's dashboard policies as last read or written under `IO`, so a
/// dashboard verb checks its policy without profile I/O or parsing the file.
static POLICIES: Mutex<BTreeMap<PathBuf, Policies>> = Mutex::new(BTreeMap::new());
struct Policies {
    /// Each profile's `dashboardPolicy`, `None` when its workspace has none.
    scoped: BTreeMap<String, Option<Value>>,
    /// The policy `load` returns for a profile without one of its own.
    unscoped: Value,
    /// `load` would first attribute legacy fields to a profile without a workspace.
    claimable: bool,
}
const STORAGE: &str = "localProfileWorkspacesV1";
const LEGACY: &str = "unassignedLegacyWorkspaceV1";
const UNATTRIBUTED: &str = "legacyWorkspaceUnattributedV1";
const ORG: &[&str] = &[
    "activeOrgSlug",
    "activeTeamName",
    "lastTeamByOrgSlug",
    "shownTeamsByOrgSlug",
    "disabledOrgSlugs",
];
// SW-DNS-2: `dashboardPrefs` holds each dashboard's own settings (`codesense.prefs`);
// a profile's dashboards never see another profile's.
const TOP: &[&str] = &[
    "org",
    "repos",
    "worktreeSetupApprovals",
    "dashboardPrefs",
    "dashboardPolicy",
];
const VIEWER: &[&str] = &[
    "schemaVersion",
    "openTabs",
    "activeTab",
    "drillPaths",
    "teamPipelineRepoPath",
    // The CLI's chrome, one value for every team: shown, layout, split, expanded, Agents dock.
    "cliChrome",
    "navCollapsed",
    // The Agents pane's folded teams and workspaces, the teams it hides, and its arrow filter on
    // one workspace.
    "agentsPaneFolds",
    "agentsPaneHiddenTeams",
    "agentsWorkspaceFilter",
    "foregroundLayout",
    "foregroundLayoutByRail",
    "trayMode",
    "rightPaneSplitRatio",
    "rightPaneViewMode",
    "boardSprintFilter",
    "pipelineSprintFilter",
    "boardAssigneeFilter",
    "boardStructureScope",
    "boardSwimlanesOn",
    "boardLaneCollapse",
    "statusNavExpandedPaths",
    "pipelineScope",
    // SW-XS-15: the left-nav context pivot ("Context for ‹Agent› · in ‹Repo›") is a
    // workspace choice. It replaced `selectedSourceRepo` / `selectedContextId`.
    "selectedAgentContext",
    "workspaces",
    "softClosedWorkspaces",
    // The shared order of a team's workspaces (tray pills and Agents pane cards) goes with them.
    "workspaceOrderByTeam",
    "namedGroupsByTeam",
    // Where a workspace sits in the Workspaces list, by context repo, and the teams whose old
    // groups were already turned into parents (a key with no team part is an older version's flag
    // for a whole repo, and counts for every team of it).
    "workspaceParentsByRepo",
    "workspaceParentsMigrated",
    // The workspace the Workspaces list is drilled into, by context repo.
    "workspaceDrillByRepo",
    // The computed tray order the shared order applies over; it only makes sense beside it.
    "trayBaseOrderByTeam",
    "activeWorkspace",
    // This viewer's focused remote tab travels with the profile's workspace focus.
    "terminalViewerFocus",
    // Remote cells and divider trees use workspace keys, so they follow the profile too.
    "terminalViewerGrid",
    "terminalTabGridSizes",
    "openedTeams",
];
// The old flat workspace groups and their versions, by team. A load still returns them so the
// viewer can turn them into nested workspaces once. A save keeps a team's entries on disk until
// `workspaceParentsMigrated` flags that team (or, from an older version, its whole repo): the
// migration runs after the state is back, so a save before it finished, a quit during it, or a
// run with tiles off never loses them. A flagged team's entries are dropped.
const RETIRED_VIEWER: &[&str] = &["customGroupsByTeam", "workspaceGroupVersionsByTeam"];
const PARENTS_MIGRATED: &str = "workspaceParentsMigrated";
// Pre-v15 saves still need these fields attributed to their original profile
// before the frontend's one-time cliChrome seed. They are never global settings.
const LEGACY_VIEWER: &[&str] = &[
    "terminalVisible",
    "layoutMode",
    "lastTerminalMode",
    "terminalSplitRatio",
    "previousSplitRatio",
    "workspacePanelCollapsed",
    "workspacePanelWidth",
    "cliTeamKey",
];
fn read(path: &Path) -> Result<Value, String> {
    let value = read_disk(path);
    match &value {
        Ok(value) => remember(path, value),
        Err(_) => forget(path),
    }
    value
}
fn read_disk(path: &Path) -> Result<Value, String> {
    match std::fs::read(path) {
        Ok(bytes) => {
            let value: Value = serde_json::from_slice(&bytes)
                .map_err(|e| format!("Invalid saved workspace state: {e}"))?;
            if !value.is_object() {
                return Err("Saved workspace state must be an object".into());
            }
            for key in [STORAGE, LEGACY] {
                if value.get(key).is_some_and(|v| !v.is_object()) {
                    return Err(format!("Invalid saved workspace section: {key}"));
                }
            }
            if let Some(profiles) = value.get(STORAGE).and_then(Value::as_object) {
                for (principal, workspace) in profiles {
                    crate::domain::Principal::parse_local(principal)
                        .map_err(|_| "Invalid saved workspace profile key".to_string())?;
                    if !workspace.is_object() {
                        return Err("Invalid saved workspace profile entry".into());
                    }
                }
            }
            Ok(value)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::json!({})),
        Err(e) => Err(e.to_string()),
    }
}
#[cfg(test)]
thread_local! {
    static WRITE_HOOK: std::cell::RefCell<Option<Box<dyn Fn()>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(super) fn with_write_hook<T>(hook: impl Fn() + 'static, run: impl FnOnce() -> T) -> T {
    struct Reset;
    impl Drop for Reset {
        fn drop(&mut self) {
            WRITE_HOOK.with(|hook| {
                hook.replace(None);
            });
        }
    }
    WRITE_HOOK.with(|slot| {
        slot.replace(Some(Box::new(hook)));
    });
    let _reset = Reset;
    run()
}

fn write(path: &Path, value: &Value) -> Result<(), String> {
    #[cfg(test)]
    WRITE_HOOK.with(|hook| {
        if let Some(hook) = hook.borrow().as_ref() {
            hook();
        }
    });
    crate::content_engine::atomic_io::write_tmp_plain_fsync_rename(
        path,
        &serde_json::to_vec(value).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    remember(path, value);
    Ok(())
}
fn remember(path: &Path, value: &Value) {
    let storage = value.get(STORAGE).and_then(Value::as_object);
    let policies = Policies {
        scoped: storage
            .into_iter()
            .flatten()
            .map(|(principal, workspace)| {
                (principal.clone(), workspace.get("dashboardPolicy").cloned())
            })
            .collect(),
        unscoped: value
            .get("dashboardPolicy")
            .cloned()
            .unwrap_or_else(|| serde_json::json!({})),
        claimable: storage.is_none() || claims_legacy(value),
    };
    POLICIES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(path.to_path_buf(), policies);
}
fn forget(path: &Path) {
    POLICIES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(path);
}
/// A change to `path` seen by the file watcher, the app's own saves included: keep the
/// file's policies, read under `IO` so an in-process write cannot interleave. Verbs keep
/// the last kept policy meanwhile and never fall back to a load.
pub(crate) fn outside_change(path: &Path) {
    match crate::shared::lock_ext::lock_named(&IO, "app-state I/O") {
        Ok(_io) => {
            let _ = read(path);
        }
        Err(_) => forget(path),
    }
}
/// The `dashboardPolicy` that `load(path, Some(principal))` would return, from memory.
/// `None` when only a load can tell: the file was never read, or it would first be migrated.
pub(super) fn cached_policy(path: &Path, principal: &str) -> Option<Value> {
    let policies = POLICIES.lock().unwrap_or_else(|e| e.into_inner());
    let file = policies.get(path)?;
    match file.scoped.get(principal) {
        Some(Some(policy)) => Some(policy.clone()),
        None if file.claimable => None,
        _ => Some(file.unscoped.clone()),
    }
}
fn take_workspace(value: &mut Value) -> Value {
    let mut scoped = Map::new();
    let object = value.as_object_mut().expect("validated object");
    for key in TOP {
        if let Some(value) = object.remove(*key) {
            scoped.insert((*key).into(), value);
        }
    }
    if let Some(viewer) = object.get_mut("viewer").and_then(Value::as_object_mut) {
        let mut fields = Map::new();
        for key in VIEWER.iter().chain(LEGACY_VIEWER.iter()) {
            if let Some(value) = viewer.remove(*key) {
                fields.insert((*key).into(), value);
            }
        }
        if !fields.is_empty() {
            scoped.insert("viewer".into(), Value::Object(fields));
        }
    }
    if let Some(org) = scoped.get_mut("org").and_then(Value::as_object_mut) {
        org.retain(|key, _| ORG.contains(&key.as_str()));
    }
    Value::Object(scoped)
}
// Older profile-aware versions left remote grids global. Attribute those fields
// once to the source/active profile before switching, preserving an already
// scoped value. Without a principal retain the normal unassigned legacy policy.
fn migrate_global_grids(value: &mut Value, principal: Option<&str>) -> bool {
    let mut grids = Map::new();
    if let Some(viewer) = value.get_mut("viewer").and_then(Value::as_object_mut) {
        for key in ["terminalViewerGrid", "terminalTabGridSizes"] {
            if let Some(field) = viewer.remove(key) {
                grids.insert(key.into(), field);
            }
        }
    }
    if grids.is_empty() {
        return false;
    }
    let destination = if let Some(principal) = principal {
        value[STORAGE]
            .as_object_mut()
            .expect("validated storage")
            .entry(principal)
            .or_insert_with(|| serde_json::json!({}))
    } else {
        value
            .as_object_mut()
            .expect("validated object")
            .entry(LEGACY)
            .or_insert_with(|| serde_json::json!({}))
    };
    let viewer = destination
        .as_object_mut()
        .expect("validated workspace")
        .entry("viewer")
        .or_insert_with(|| serde_json::json!({}));
    if let Some(viewer) = viewer.as_object_mut() {
        for (key, field) in grids {
            viewer.entry(key).or_insert(field);
        }
    }
    true
}

/// A profile without a workspace of its own would be given the unassigned legacy one.
fn claims_legacy(value: &Value) -> bool {
    value.get(LEGACY).is_some() && value.get(UNATTRIBUTED).is_none()
}
fn prepare(value: &mut Value, principal: Option<&str>) -> bool {
    let mut changed = false;
    if value.get(STORAGE).is_none() {
        changed = true;
        let legacy = take_workspace(value);
        value[STORAGE] = serde_json::json!({});
        if !legacy.as_object().expect("object").is_empty() {
            value[LEGACY] = legacy;
        }
    }
    // An unassigned snapshot is retained when there is no selected namespace.
    // It can be attributed once, before a switch publishes its destination.
    if let Some(principal) = principal {
        if claims_legacy(value) && value[STORAGE].get(principal).is_none() {
            changed = true;
            let legacy = value
                .as_object_mut()
                .expect("object")
                .remove(LEGACY)
                .expect("present");
            value[STORAGE][principal] = legacy;
        }
    }
    // A grid-only entry must not prevent an eligible legacy workspace from
    // being attributed above. Merge fields only after that workspace is known.
    let grids_changed = migrate_global_grids(value, principal);
    changed || grids_changed
}
pub(super) fn preserve_legacy(path: &Path, principal: Option<&str>) -> Result<(), String> {
    let _io = crate::shared::lock_ext::lock_named(&IO, "app-state I/O")
        .map_err(|_| "Workspace state unavailable")?;
    let mut value = read(path)?;
    prepare(&mut value, principal);
    if principal.is_none() && value.get(LEGACY).is_some() {
        value[UNATTRIBUTED] = Value::Bool(true);
    }
    write(path, &value)
}
pub(super) fn load(path: &Path, principal: Option<&str>) -> Result<String, String> {
    let _io = crate::shared::lock_ext::lock_named(&IO, "app-state I/O")
        .map_err(|_| "Workspace state unavailable")?;
    let mut value = read(path)?;
    if prepare(&mut value, principal) {
        write(path, &value)?;
    }
    let scoped = principal.and_then(|p| value[STORAGE].get(p)).cloned();
    let object = value.as_object_mut().expect("validated object");
    object.remove(STORAGE);
    object.remove(LEGACY);
    object.remove(UNATTRIBUTED);
    if let Some(Value::Object(scoped)) = scoped {
        for (key, fields) in scoped {
            if key == "viewer" {
                let viewer = object.entry(key).or_insert_with(|| serde_json::json!({}));
                if let (Some(dst), Some(src)) = (viewer.as_object_mut(), fields.as_object()) {
                    dst.extend(src.clone());
                }
            } else {
                object.insert(key, fields);
            }
        }
    }
    serde_json::to_string(&value).map_err(|e| e.to_string())
}
pub(super) fn save(path: &Path, principal: &str, incoming: &str) -> Result<(), String> {
    save_value(path, principal, incoming, false).map(|_| ())
}

pub(super) fn save_value(
    path: &Path,
    principal: &str,
    incoming: &str,
    patch: bool,
) -> Result<Value, String> {
    let mut incoming: Value = serde_json::from_str(incoming).map_err(|e| e.to_string())?;
    if !incoming.is_object() {
        return Err("Workspace state must be an object".into());
    }
    let _io = crate::shared::lock_ext::lock_named(&IO, "app-state I/O")
        .map_err(|_| "Workspace state unavailable")?;
    let mut disk = read(path)?;
    prepare(&mut disk, Some(principal));
    if incoming.get("viewer").is_none() {
        incoming["viewer"] = serde_json::json!({});
    }
    let mut workspace = take_workspace(&mut incoming);
    if patch {
        let mut merged = disk[STORAGE][principal].clone();
        merge_fields(&mut merged, &workspace);
        workspace = merged;
    }
    let previous = disk[STORAGE][principal]
        .get("viewer")
        .and_then(Value::as_object)
        .cloned();
    // The flags this save puts on disk, else the ones already there.
    let flags = workspace
        .get("viewer")
        .and_then(|viewer| viewer.get(PARENTS_MIGRATED))
        .or_else(|| previous.as_ref().and_then(|p| p.get(PARENTS_MIGRATED)))
        .cloned();
    retire_old_groups(&mut workspace, previous.as_ref(), flags.as_ref());
    disk[STORAGE][principal] = workspace;
    let global = disk.get("viewer").and_then(Value::as_object).cloned();
    for (key, value) in incoming.as_object().expect("validated object") {
        if key != STORAGE && key != LEGACY && key != UNATTRIBUTED {
            if patch {
                merge_fields(&mut disk[key], value);
            } else {
                disk[key] = value.clone();
            }
        }
    }
    // Groups a pre-profile version left global go by the flags of the profile saving now.
    retire_old_groups(&mut disk, global.as_ref(), flags.as_ref());
    write(path, &disk)?;
    Ok(disk)
}

/// Whether `flags` (`workspaceParentsMigrated`) marks team `team_key`'s old groups as moved into
/// nested workspaces: its own key, or an older version's flag for its whole repo (the org part).
fn groups_migrated(flags: Option<&Value>, team_key: &str) -> bool {
    let Some(flags) = flags.and_then(Value::as_object) else {
        return false;
    };
    let repo = team_key.split_once(':').map_or(team_key, |(org, _)| org);
    [team_key, repo]
        .iter()
        .any(|key| flags.get(*key) == Some(&Value::Bool(true)))
}

/// Keeps, in `state["viewer"]`, the old flat groups and versions of every team `flags` does not
/// mark migrated: the incoming entries, else those in `previous` (the viewer saved before), so a
/// save that leaves them out, as the app's saves do, keeps them on disk. A flagged team's entries
/// are dropped, and a key with none left goes.
fn retire_old_groups(
    state: &mut Value,
    previous: Option<&Map<String, Value>>,
    flags: Option<&Value>,
) {
    let viewer = state.get("viewer").and_then(Value::as_object);
    let mut kept: Vec<(&str, Map<String, Value>)> = Vec::new();
    for key in RETIRED_VIEWER {
        let mut entries = Map::new();
        let sources = [
            previous.and_then(|p| p.get(*key)),
            viewer.and_then(|v| v.get(*key)),
        ];
        for found in sources.into_iter().flatten().filter_map(Value::as_object) {
            for (team, value) in found {
                if !groups_migrated(flags, team) {
                    entries.insert(team.clone(), value.clone());
                }
            }
        }
        kept.push((key, entries));
    }
    let Some(object) = state.as_object_mut() else {
        return;
    };
    if kept.iter().all(|(_, entries)| entries.is_empty()) && !object.contains_key("viewer") {
        return;
    }
    let viewer = object
        .entry("viewer")
        .or_insert_with(|| Value::Object(Map::new()));
    let Some(viewer) = viewer.as_object_mut() else {
        return;
    };
    for (key, entries) in kept {
        if entries.is_empty() {
            viewer.remove(key);
        } else {
            viewer.insert(key.into(), Value::Object(entries));
        }
    }
}

fn merge_fields(destination: &mut Value, patch: &Value) {
    if let Some(fields) = patch.as_object() {
        if !destination.is_object() {
            *destination = serde_json::json!({});
        }
        for (key, value) in fields {
            if value.is_null() {
                destination.as_object_mut().unwrap().remove(key);
            } else {
                merge_fields(&mut destination[key], value);
            }
        }
    } else {
        *destination = patch.clone();
    }
}

/// Initialize the existing workspace namespace under the same lock as load/save.
pub(crate) fn read_prefs_source(path: &Path, principal: &str) -> Result<Value, String> {
    let _io = IO.lock().map_err(|_| "Workspace state unavailable")?;
    let mut value = read(path)?;
    let before = value.clone();
    prepare(&mut value, Some(principal));
    if value != before {
        write(path, &value)?;
    }
    Ok(value)
}

/// Read-only projection: an observation cannot claim an unassigned legacy workspace.
pub(crate) fn prefs_view(value: &Value, principal: Option<&str>) -> Value {
    let mut disk = value.clone();
    if !disk.is_object() {
        disk = serde_json::json!({});
    }
    prepare(&mut disk, None);
    if let Some(principal) = principal {
        disk[STORAGE][principal]
            .as_object()
            .cloned()
            .map(Value::Object)
            .unwrap_or_else(|| serde_json::json!({}))
    } else {
        let mut global = serde_json::json!({});
        for key in ["viewer", "shortcuts"] {
            if let Some(value) = disk.get(key) {
                global[key] = value.clone();
            }
        }
        global
    }
}

#[cfg(test)]
mod tests {
    /// Old flat groups for `teams`, saved as a pre-profile version and as profile 41 did.
    fn write_old_groups(path: &Path, teams: &[&str], flags: Value) -> Value {
        let groups =
            serde_json::json!([{"id":"g","name":"Release checks","workspaceIds":["closed-story"]}]);
        let by_team: Map<String, Value> = teams
            .iter()
            .map(|team| (team.to_string(), groups.clone()))
            .collect();
        let versions: Map<String, Value> = teams
            .iter()
            .map(|team| (team.to_string(), serde_json::json!(7)))
            .collect();
        std::fs::write(
            path,
            serde_json::json!({
                "viewer": {"settings": {"theme": "dark"}, "customGroupsByTeam": by_team},
                "localProfileWorkspacesV1": {"41": {"viewer": {
                    "openedTeams": teams,
                    "customGroupsByTeam": by_team,
                    "workspaceGroupVersionsByTeam": versions,
                    "workspaceParentsMigrated": flags,
                    "namedGroupsByTeam": {"a:one": [{"id":"n","name":"Morning","workspaceIds":[]}]},
                }}},
            })
            .to_string(),
        )
        .unwrap();
        groups
    }

    fn loaded(path: &Path) -> Value {
        serde_json::from_str(&load(path, Some("41")).unwrap()).unwrap()
    }

    #[test]
    fn old_workspace_groups_stay_on_disk_until_their_team_is_flagged_migrated() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let groups = write_old_groups(&path, &["a:one"], serde_json::json!({}));

        let first = loaded(&path);
        assert_eq!(first["viewer"]["customGroupsByTeam"]["a:one"], groups);
        assert_eq!(first["viewer"]["workspaceGroupVersionsByTeam"]["a:one"], 7);

        // The app's saves never carry the old groups. Two saves before the migration flags the
        // team, one whole and one patch: the groups and their versions survive both.
        save(
            &path,
            "41",
            r#"{"viewer":{"openedTeams":["a:one","b:two"],"settings":{"theme":"light"}}}"#,
        )
        .unwrap();
        save_value(&path, "41", r#"{"viewer":{"openedTeams":["a:one"]}}"#, true).unwrap();
        let again = loaded(&path);
        assert_eq!(again["viewer"]["customGroupsByTeam"]["a:one"], groups);
        assert_eq!(again["viewer"]["workspaceGroupVersionsByTeam"]["a:one"], 7);
        assert_eq!(again["viewer"]["openedTeams"], serde_json::json!(["a:one"]));
        let disk: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(disk["viewer"]["customGroupsByTeam"]["a:one"], groups);

        // Once the team is flagged, the next save drops them everywhere and keeps the rest.
        save_value(
            &path,
            "41",
            r#"{"viewer":{"workspaceParentsMigrated":{"a:one":true}}}"#,
            true,
        )
        .unwrap();
        let after = loaded(&path);
        for field in RETIRED_VIEWER {
            assert!(
                after["viewer"].get(*field).is_none(),
                "{field} survived the save after the migration"
            );
        }
        let disk: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert!(disk["viewer"].get("customGroupsByTeam").is_none());
        assert_eq!(after["viewer"]["openedTeams"], serde_json::json!(["a:one"]));
        assert_eq!(after["viewer"]["settings"]["theme"], "light");
        assert_eq!(after["viewer"]["workspaceParentsMigrated"]["a:one"], true);
    }

    #[test]
    fn an_older_versions_whole_repo_flag_retires_the_groups_of_every_team_in_that_repo() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let groups = write_old_groups(
            &path,
            &["a:one", "a:two", "b:one"],
            serde_json::json!({"a": true}),
        );

        save(&path, "41", r#"{"viewer":{"openedTeams":["b:one"]}}"#).unwrap();
        let after = loaded(&path);
        let kept = after["viewer"]["customGroupsByTeam"].as_object().unwrap();
        assert_eq!(kept.keys().collect::<Vec<_>>(), ["b:one"]);
        assert_eq!(kept["b:one"], groups);
        let versions = after["viewer"]["workspaceGroupVersionsByTeam"]
            .as_object()
            .unwrap();
        assert_eq!(versions.keys().collect::<Vec<_>>(), ["b:one"]);
        // A flag for a team the save never saw drops nothing else, and a wrong flag value is no flag.
        save_value(
            &path,
            "41",
            r#"{"viewer":{"workspaceParentsMigrated":{"a":true,"b:one":"yes"}}}"#,
            true,
        )
        .unwrap();
        assert_eq!(
            loaded(&path)["viewer"]["customGroupsByTeam"]["b:one"],
            groups
        );
    }

    use super::*;

    fn write_policy(path: &Path, policy: Value) {
        std::fs::write(
            path,
            serde_json::json!({STORAGE: {"41": {"dashboardPolicy": policy}}}).to_string(),
        )
        .unwrap();
    }

    #[test]
    fn load_refreshes_the_kept_dashboard_policy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        write_policy(&path, serde_json::json!({"preset": "open"}));
        assert_eq!(
            cached_policy(&path, "41"),
            None,
            "nothing kept before a read"
        );
        load(&path, Some("41")).unwrap();
        assert_eq!(
            cached_policy(&path, "41"),
            Some(serde_json::json!({"preset": "open"}))
        );
        write_policy(&path, serde_json::json!({"preset": "team-safe"}));
        assert_eq!(
            cached_policy(&path, "41"),
            Some(serde_json::json!({"preset": "open"})),
            "the kept policy is served from memory"
        );
        load(&path, Some("41")).unwrap();
        assert_eq!(
            cached_policy(&path, "41"),
            Some(serde_json::json!({"preset": "team-safe"}))
        );
    }

    #[test]
    fn save_refreshes_the_kept_dashboard_policy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        write_policy(&path, serde_json::json!({"preset": "open"}));
        load(&path, Some("41")).unwrap();
        save(&path, "41", r#"{"dashboardPolicy":{"preset":"team-safe"}}"#).unwrap();
        assert_eq!(
            cached_policy(&path, "41"),
            Some(serde_json::json!({"preset": "team-safe"}))
        );
    }

    #[test]
    fn save_value_patch_refreshes_the_kept_dashboard_policy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        write_policy(&path, serde_json::json!({"preset": "open"}));
        load(&path, Some("41")).unwrap();
        save_value(
            &path,
            "41",
            r#"{"dashboardPolicy":{"switches":{"privateInstall":true}}}"#,
            true,
        )
        .unwrap();
        let expected = serde_json::json!({"preset": "open", "switches": {"privateInstall": true}});
        assert_eq!(cached_policy(&path, "41"), Some(expected.clone()));
        let loaded: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(loaded["dashboardPolicy"], expected);
    }

    #[test]
    fn an_outside_edit_replaces_the_kept_dashboard_policy() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        write_policy(&path, serde_json::json!({"preset": "open"}));
        load(&path, Some("41")).unwrap();
        write_policy(&path, serde_json::json!({"preset": "team-safe"}));
        outside_change(&path);
        assert_eq!(
            cached_policy(&path, "41"),
            Some(serde_json::json!({"preset": "team-safe"}))
        );
        std::fs::write(&path, "{ not json").unwrap();
        outside_change(&path);
        assert_eq!(
            cached_policy(&path, "41"),
            None,
            "an unreadable file keeps nothing, so the next verb loads it"
        );
    }

    #[test]
    fn cp3_unchanged_load_does_not_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        save(&path, "41", r#"{"viewer":{"settings":{"theme":"dark"}}}"#).unwrap();
        let writes = std::rc::Rc::new(std::cell::Cell::new(0));
        let counted = writes.clone();
        with_write_hook(
            move || counted.set(counted.get() + 1),
            || {
                load(&path, Some("41")).unwrap();
                load(&path, Some("42")).unwrap();
                load(&path, None).unwrap();
            },
        );
        assert_eq!(writes.get(), 0, "unchanged loads must not enter the writer");
    }

    #[test]
    fn legacy_cli_chrome_stays_with_its_original_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"org":{"activeOrgSlug":"a","activeTeamName":"one"},"viewer":{"schemaVersion":14,"layoutMode":{"a:one":"console"},"terminalVisible":{"a:one":true},"workspacePanelWidth":{"a:one":300}}}"#).unwrap();
        let first: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(first["viewer"]["layoutMode"]["a:one"], "console");
        let other: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert!(other["viewer"].get("layoutMode").is_none());
        assert!(other["viewer"].get("terminalVisible").is_none());
        assert!(other["viewer"].get("workspacePanelWidth").is_none());
        let again: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(again["viewer"]["workspacePanelWidth"]["a:one"], 300);
    }
    #[test]
    fn profiles_restore_independently_and_global_settings_survive() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"org":{"activeOrgSlug":"A"},"viewer":{"openTabs":{"A":["secret"]},"settings":{"theme":"dark"}},"shortcuts":{"a":1}}"#).unwrap();
        let a: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(a["org"]["activeOrgSlug"], "A");
        let b: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert!(b.get("org").is_none());
        assert!(b["viewer"].get("openTabs").is_none());
        assert_eq!(b["viewer"]["settings"]["theme"], "dark");
        save(
            &path,
            "42",
            r#"{"org":{"activeOrgSlug":"B"},"viewer":{"settings":{"theme":"light"}}}"#,
        )
        .unwrap();
        let a: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(a["org"]["activeOrgSlug"], "A");
        assert_eq!(a["viewer"]["settings"]["theme"], "light");
        assert!(a.get(STORAGE).is_none());
        assert_eq!(a["shortcuts"]["a"], 1);
    }
    #[test]
    fn the_agent_context_pivot_is_scoped_to_its_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"viewer":{"settings":{"theme":"dark"}}}"#).unwrap();
        load(&path, Some("41")).unwrap();
        save(
            &path,
            "41",
            r#"{"viewer":{"selectedAgentContext":{"acme:default":{"agentKey":"acme/default/barb","repoSlug":"github.com/acme/codesense"}}}}"#,
        )
        .unwrap();
        let a: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(
            a["viewer"]["selectedAgentContext"]["acme:default"]["agentKey"],
            "acme/default/barb"
        );
        let b: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert!(
            b["viewer"].get("selectedAgentContext").is_none(),
            "another profile never sees this profile's pivot"
        );
        // Neither profile's write leaks it into the global viewer section on disk.
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(disk["viewer"].get("selectedAgentContext").is_none());
        assert!(!VIEWER.contains(&"selectedSourceRepo") && !VIEWER.contains(&"selectedContextId"));
    }
    #[test]
    fn the_cli_chrome_and_focus_are_scoped_to_their_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"viewer":{"settings":{"theme":"dark"}}}"#).unwrap();
        load(&path, Some("41")).unwrap();
        save(
            &path,
            "41",
            r#"{"viewer":{"settings":{"theme":"dark"},"cliChrome":{"visible":true,"layoutMode":"console","lastTerminalMode":"console","splitRatio":0.4,"expanded":true,"agentsDockCollapsed":true,"agentsDockWidth":280},"activeWorkspace":{"acme/widgets:ops":"ws-2"},"foregroundLayout":{"acme/widgets:ops":{"preset":"columns"}}}}"#,
        )
        .unwrap();
        let a: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(a["viewer"]["cliChrome"]["layoutMode"], "console");
        assert_eq!(a["viewer"]["cliChrome"]["expanded"], true);
        assert_eq!(a["viewer"]["cliChrome"]["agentsDockWidth"], 280);
        assert_eq!(a["viewer"]["activeWorkspace"]["acme/widgets:ops"], "ws-2");
        assert_eq!(
            a["viewer"]["foregroundLayout"]["acme/widgets:ops"]["preset"],
            "columns"
        );
        let b: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        for key in ["cliChrome", "activeWorkspace", "foregroundLayout"] {
            assert!(
                b["viewer"].get(key).is_none(),
                "another profile never sees {key}"
            );
        }
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(disk["viewer"].get("cliChrome").is_none());
        assert!(disk["viewer"].get("activeWorkspace").is_none());
        assert_eq!(disk["viewer"]["settings"]["theme"], "dark");
    }
    #[test]
    fn remote_tab_focus_is_scoped_to_its_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let key = "acme/widgets:ops|ws-2";
        let saved = serde_json::json!({"viewer": {"terminalViewerFocus": {key: "remote-second"}}});
        save(&path, "41", &saved.to_string()).unwrap();
        let other: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert!(other["viewer"].get("terminalViewerFocus").is_none());
        save(&path, "42", r#"{"viewer":{"terminalViewerFocus":{}}}"#).unwrap();
        let restored: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(
            restored["viewer"]["terminalViewerFocus"][key],
            "remote-second"
        );
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(disk["viewer"].get("terminalViewerFocus").is_none());
    }
    #[test]
    fn global_grids_upgrade_into_an_existing_profile_map_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let saved = serde_json::json!({
            STORAGE: {"41": {"viewer": {"workspaces": {"a:one": []}}}, "42": {"viewer": {"terminalViewerGrid": {"own": {"preset": "columns"}}}}},
            "viewer": {"terminalViewerGrid": {"a:one|w": {"preset": "rows"}}, "terminalTabGridSizes": {"a:one|w": {"sizes": [30,70]}}, "settings": {"theme": "dark"}}
        });
        std::fs::write(&path, saved.to_string()).unwrap();
        // The active/source principal is prepared before a profile switch.
        preserve_legacy(&path, Some("41")).unwrap();
        let other: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert_eq!(
            other["viewer"]["terminalViewerGrid"],
            saved[STORAGE]["42"]["viewer"]["terminalViewerGrid"]
        );
        assert!(other["viewer"].get("terminalTabGridSizes").is_none());
        let original: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        for field in ["terminalViewerGrid", "terminalTabGridSizes"] {
            assert_eq!(original["viewer"][field], saved["viewer"][field]);
        }
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(disk["viewer"].get("terminalViewerGrid").is_none());
        assert!(disk["viewer"].get("terminalTabGridSizes").is_none());
        assert_eq!(disk["viewer"]["settings"]["theme"], "dark");
    }
    #[test]
    fn eligible_legacy_workspace_is_attributed_before_global_grids() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let saved = serde_json::json!({
            STORAGE: {"42": {"org": {"activeOrgSlug": "other"}}},
            LEGACY: {"org": {"activeOrgSlug": "original"}, "viewer": {"workspaces": {"a:one": [{"id": "w"}]}, "activeWorkspace": {"a:one": "w"}}},
            "viewer": {"terminalViewerGrid": {"a:one|w": {"preset": "rows"}}, "terminalTabGridSizes": {"a:one|w": {"sizes": [30,70]}}, "settings": {"theme": "dark"}}
        });
        std::fs::write(&path, saved.to_string()).unwrap();
        let original: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(original["org"]["activeOrgSlug"], "original");
        assert_eq!(
            original["viewer"]["workspaces"],
            saved[LEGACY]["viewer"]["workspaces"]
        );
        assert_eq!(
            original["viewer"]["activeWorkspace"],
            saved[LEGACY]["viewer"]["activeWorkspace"]
        );
        for field in ["terminalViewerGrid", "terminalTabGridSizes"] {
            assert_eq!(original["viewer"][field], saved["viewer"][field]);
        }
        let disk = read(&path).unwrap();
        assert!(disk.get(LEGACY).is_none());
        assert_eq!(disk[STORAGE]["42"], saved[STORAGE]["42"]);
    }
    #[test]
    fn global_grid_migration_keeps_the_destination_grid_and_fills_missing_dividers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let saved = serde_json::json!({
            STORAGE: {"41": {"viewer": {"terminalViewerGrid": {"own": {"preset": "columns"}}}}},
            "viewer": {"terminalViewerGrid": {"conflict": {"preset": "rows"}}, "terminalTabGridSizes": {"own": {"sizes": [30,70]}}}
        });
        std::fs::write(&path, saved.to_string()).unwrap();
        let original: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(
            original["viewer"]["terminalViewerGrid"],
            saved[STORAGE]["41"]["viewer"]["terminalViewerGrid"]
        );
        assert_eq!(
            original["viewer"]["terminalTabGridSizes"],
            saved["viewer"]["terminalTabGridSizes"]
        );
        let disk = read(&path).unwrap();
        assert!(disk["viewer"].get("terminalViewerGrid").is_none());
        assert!(disk["viewer"].get("terminalTabGridSizes").is_none());
        let other: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert!(other["viewer"].get("terminalViewerGrid").is_none());
        assert!(other["viewer"].get("terminalTabGridSizes").is_none());
    }
    #[test]
    fn remote_tab_grid_and_dividers_are_scoped_to_their_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let key = "acme/widgets:ops|ws-2";
        let saved = serde_json::json!({"viewer": {
            "terminalViewerGrid": {key: {"paned": [{"session": "remote", "member": "box/remote"}], "preset": "rows", "collapsed": false}},
            "terminalTabGridSizes": {key: {"preset": "rows", "root": {"kind": "leaf", "workspaceId": "remote"}}}
        }});
        save(&path, "41", &saved.to_string()).unwrap();
        let other: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        for field in ["terminalViewerGrid", "terminalTabGridSizes"] {
            assert!(
                other["viewer"].get(field).is_none(),
                "{field} leaked into another profile"
            );
        }
        save(
            &path,
            "42",
            r#"{"viewer":{"terminalViewerGrid":{},"terminalTabGridSizes":{}}}"#,
        )
        .unwrap();
        let restored: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        for field in ["terminalViewerGrid", "terminalTabGridSizes"] {
            assert_eq!(restored["viewer"][field], saved["viewer"][field]);
        }
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        for field in ["terminalViewerGrid", "terminalTabGridSizes"] {
            assert!(disk["viewer"].get(field).is_none());
        }
    }
    #[test]
    fn mosaic_leaves_in_either_key_form_round_trip_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        // A leaf saved before leaves carried an id, one saved with both keys, and an id-only
        // leaf (an agent or a doc from any team): the layouts are opaque to the profile copy.
        let root = serde_json::json!({
            "kind": "split",
            "axis": "row",
            "sizes": [25, 25, 50],
            "children": [
                {"kind": "leaf", "workspaceId": "ws-1"},
                {"kind": "leaf", "id": "ws-2", "workspaceId": "ws-2"},
                {"kind": "leaf", "id": "agent:acme/widgets:ops/reviewer"}
            ]
        });
        let layout =
            serde_json::json!({"sizes": [], "direction": "row", "preset": "custom", "root": root});
        let saved = serde_json::json!({"viewer": {
            "foregroundLayout": {"acme/widgets:ops": layout},
            "foregroundLayoutByRail": {"acme/widgets:ops": {"epic": layout}},
            "terminalTabGridSizes": {"acme/widgets:ops|ws-1": {"preset": "rows", "root": root}}
        }});
        save(&path, "41", &saved.to_string()).unwrap();
        let loaded: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        for field in [
            "foregroundLayout",
            "foregroundLayoutByRail",
            "terminalTabGridSizes",
        ] {
            assert_eq!(
                serde_json::to_string(&loaded["viewer"][field]).unwrap(),
                serde_json::to_string(&saved["viewer"][field]).unwrap(),
                "{field} changed on its way through the profile"
            );
        }
    }
    #[test]
    fn dashboard_prefs_are_scoped_to_their_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"viewer":{"settings":{"theme":"dark"}}}"#).unwrap();
        load(&path, Some("41")).unwrap();
        save(
            &path,
            "41",
            r#"{"dashboardPrefs":{"pane:/ctx/acme/default/panes/pipeline.html":{"data":{"details":"full"},"at":1}}}"#,
        )
        .unwrap();
        let a: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(
            a["dashboardPrefs"]["pane:/ctx/acme/default/panes/pipeline.html"]["data"]["details"],
            "full"
        );
        let b: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert!(
            b.get("dashboardPrefs").is_none(),
            "another profile never sees this profile's dashboard prefs"
        );
        // Not left at the top level of the file, where every profile would read it.
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(disk.get("dashboardPrefs").is_none());
    }
    #[test]
    fn workspace_order_by_team_is_scoped_to_its_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"viewer":{"settings":{"theme":"dark"}}}"#).unwrap();
        load(&path, Some("41")).unwrap();
        save(
            &path,
            "41",
            r#"{"viewer":{"settings":{"theme":"dark"},"workspaceOrderByTeam":{"acme/widgets:core":["ws-2","ws-1"]}}}"#,
        )
        .unwrap();
        let a: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(
            a["viewer"]["workspaceOrderByTeam"]["acme/widgets:core"],
            serde_json::json!(["ws-2", "ws-1"])
        );
        let b: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert!(
            b["viewer"].get("workspaceOrderByTeam").is_none(),
            "another profile never sees this profile's workspace order"
        );
        // Not left in the top-level viewer section, where every profile would read it.
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(disk["viewer"].get("workspaceOrderByTeam").is_none());
        assert_eq!(disk["viewer"]["settings"]["theme"], "dark");
    }
    #[test]
    fn workspace_order_and_its_tray_base_travel_together_per_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"viewer":{"settings":{"theme":"dark"}}}"#).unwrap();
        load(&path, Some("41")).unwrap();
        save(
            &path,
            "41",
            r#"{"viewer":{"workspaceOrderByTeam":{"acme/widgets:core":["ws-2","ws-1"]},"trayBaseOrderByTeam":{"acme/widgets:core":["ws-1","ws-2"]},"workspaceParentsByRepo":{"acme/widgets":{"ws-2":"ws-1"}},"workspaceParentsMigrated":{"acme/widgets":true},"workspaceDrillByRepo":{"acme/widgets":"ws-1"},"agentsPaneFolds":{"acme/widgets:core":true},"agentsWorkspaceFilter":{"teamKey":"acme/widgets:core","workspaceId":"ws-1"}}}"#,
        )
        .unwrap();
        let a: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(
            a["viewer"]["workspaceOrderByTeam"]["acme/widgets:core"],
            serde_json::json!(["ws-2", "ws-1"])
        );
        assert_eq!(
            a["viewer"]["trayBaseOrderByTeam"]["acme/widgets:core"],
            serde_json::json!(["ws-1", "ws-2"])
        );
        assert_eq!(
            a["viewer"]["workspaceParentsByRepo"]["acme/widgets"]["ws-2"],
            "ws-1"
        );
        assert_eq!(
            a["viewer"]["workspaceParentsMigrated"]["acme/widgets"],
            true
        );
        assert_eq!(a["viewer"]["workspaceDrillByRepo"]["acme/widgets"], "ws-1");
        assert_eq!(a["viewer"]["agentsPaneFolds"]["acme/widgets:core"], true);
        assert_eq!(a["viewer"]["agentsWorkspaceFilter"]["workspaceId"], "ws-1");
        let b: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        for key in [
            "workspaceOrderByTeam",
            "trayBaseOrderByTeam",
            "workspaceParentsByRepo",
            "workspaceParentsMigrated",
            "workspaceDrillByRepo",
            "agentsPaneFolds",
            "agentsWorkspaceFilter",
        ] {
            assert!(
                b["viewer"].get(key).is_none(),
                "another profile never sees {key}"
            );
        }
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert!(disk["viewer"].get("workspaceOrderByTeam").is_none());
        assert!(disk["viewer"].get("trayBaseOrderByTeam").is_none());
        assert!(!VIEWER.contains(&"agentTreeCollapsed"));
    }
    #[test]
    fn the_agents_pane_folds_hidden_teams_and_filter_are_scoped_to_their_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"viewer":{"settings":{"theme":"dark"}}}"#).unwrap();
        load(&path, Some("41")).unwrap();
        save(
            &path,
            "41",
            r#"{"viewer":{"settings":{"theme":"dark"},"agentsPaneFolds":{"acme/widgets:core":true},"agentsPaneHiddenTeams":["acme/widgets:ops"],"agentsWorkspaceFilter":{"teamKey":"acme/widgets:core","workspaceId":"ws-1"}}}"#,
        )
        .unwrap();
        let a: Value = serde_json::from_str(&load(&path, Some("41")).unwrap()).unwrap();
        assert_eq!(a["viewer"]["agentsPaneFolds"]["acme/widgets:core"], true);
        assert_eq!(
            a["viewer"]["agentsPaneHiddenTeams"],
            serde_json::json!(["acme/widgets:ops"])
        );
        assert_eq!(a["viewer"]["agentsWorkspaceFilter"]["workspaceId"], "ws-1");
        let b: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        for key in [
            "agentsPaneFolds",
            "agentsPaneHiddenTeams",
            "agentsWorkspaceFilter",
        ] {
            assert!(
                b["viewer"].get(key).is_none(),
                "another profile never sees {key}"
            );
        }
        // None of them is left in the global viewer section, where every profile would read it.
        let disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        for key in [
            "agentsPaneFolds",
            "agentsPaneHiddenTeams",
            "agentsWorkspaceFilter",
        ] {
            assert!(
                disk["viewer"].get(key).is_none(),
                "{key} stays in its profile"
            );
        }
        assert_eq!(disk["viewer"]["settings"]["theme"], "dark");
    }
    #[test]
    fn ambiguous_legacy_snapshot_is_preserved_without_claiming_the_destination() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        std::fs::write(&path, r#"{"org":{"activeOrgSlug":"unattributed"}}"#).unwrap();
        let chooser: Value = serde_json::from_str(&load(&path, None).unwrap()).unwrap();
        assert!(chooser.get("org").is_none());
        preserve_legacy(&path, None).unwrap();
        let selected: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
        assert!(selected.get("org").is_none());
        assert_eq!(
            read(&path).unwrap()[LEGACY]["org"]["activeOrgSlug"],
            "unattributed"
        );
    }
    #[test]
    fn no_principal_archives_global_grids_without_importing_them() {
        for preserve_first in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("state.json");
            let saved = serde_json::json!({
                STORAGE: {"41": {"org": {"activeOrgSlug": "existing"}}},
                LEGACY: {"org": {"activeOrgSlug": "unassigned"}},
                "viewer": {
                    "terminalViewerGrid": {"a:one|w": {"preset": "rows"}},
                    "terminalTabGridSizes": {"a:one|w": {"sizes": [30, 70]}},
                    "settings": {"theme": "dark"}
                }
            });
            std::fs::write(&path, saved.to_string()).unwrap();
            if preserve_first {
                preserve_legacy(&path, None).unwrap();
            }
            let chooser: Value = serde_json::from_str(&load(&path, None).unwrap()).unwrap();
            for field in ["terminalViewerGrid", "terminalTabGridSizes"] {
                assert!(chooser["viewer"].get(field).is_none());
                assert_eq!(
                    read(&path).unwrap()[LEGACY]["viewer"][field],
                    saved["viewer"][field]
                );
            }
            preserve_legacy(&path, None).unwrap();
            let selected: Value = serde_json::from_str(&load(&path, Some("42")).unwrap()).unwrap();
            let disk = read(&path).unwrap();
            for field in ["terminalViewerGrid", "terminalTabGridSizes"] {
                assert!(selected["viewer"].get(field).is_none());
                assert!(disk["viewer"].get(field).is_none());
                assert_eq!(disk[LEGACY]["viewer"][field], saved["viewer"][field]);
                assert!(disk[STORAGE].get("42").is_none());
            }
            assert_eq!(disk[STORAGE]["41"], saved[STORAGE]["41"]);
            assert_eq!(disk[LEGACY]["org"], saved[LEGACY]["org"]);
            assert_eq!(selected["viewer"]["settings"]["theme"], "dark");
        }
    }
    #[test]
    fn malformed_saved_profile_map_is_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        let bytes = format!(r#"{{"{STORAGE}":[]}}"#);
        std::fs::write(&path, &bytes).unwrap();
        assert!(save(&path, "41", "{}").is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), bytes);
    }
    #[test]
    fn malformed_profile_entries_reject_load_save_and_legacy_attribution_without_byte_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state.json");
        for map in [
            serde_json::json!({"41":null}),
            serde_json::json!({"42":[]}),
            serde_json::json!({"41":5}),
            serde_json::json!({"../41":{}}),
            serde_json::json!({"041":{}}),
        ] {
            let bytes =
                serde_json::to_vec(&serde_json::json!({STORAGE:map,"shortcuts":{"keep":true}}))
                    .unwrap();
            std::fs::write(&path, &bytes).unwrap();
            assert!(load(&path, Some("41")).is_err());
            assert!(save(&path, "41", "{}").is_err());
            assert!(preserve_legacy(&path, Some("41")).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
        }
    }
}
