// SPDX-License-Identifier: MIT
//! Work items: the one piece of work a lead launch starts, shared by every session below it.
//!
//! A work item is minted when an agent session or a routine run starts and its launcher
//! has none (a person, a routine, or an agent outside a work item), or its launcher is the
//! Foreman, which spans work items. A launch by any other session that has one inherits it,
//! a restore keeps the id it had and never mints, and a plain shell never gets one.
//! [`resolve_for_launch`] is the one place that rule lives. Each fresh-launch caller in
//! `commands::dashboard_launch` tells it whether the launcher is the Foreman, from the
//! launcher's registry entry: the remote launch and a settled opened tab through
//! [`Launcher::of`], and the local launch from [`is_foreman`] read under the same lock as
//! the launcher's work item. [`WorkItemId::mint`] is private to this module so no other
//! code can make an id.

use serde::{Deserialize, Serialize};

/// The id prefix every work item carries.
const PREFIX: &str = "wi_";
/// Hex digits after the prefix.
const DIGITS: usize = 16;

/// A work item's id: `wi_` and 16 lowercase hex digits.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct WorkItemId(String);

impl WorkItemId {
    /// A new, random id. Only [`resolve_for_launch`] calls it.
    fn mint() -> Self {
        let bits: u64 = rand::random();
        WorkItemId(format!("{PREFIX}{bits:0width$x}", width = DIGITS))
    }

    /// The id a record or a caller wrote, when it is well formed.
    pub fn parse(raw: &str) -> Option<Self> {
        let digits = raw.strip_prefix(PREFIX)?;
        (digits.len() == DIGITS
            && str::bytes(digits).all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
        .then(|| WorkItemId(raw.to_string()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for WorkItemId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl TryFrom<String> for WorkItemId {
    type Error = String;
    fn try_from(raw: String) -> Result<Self, Self::Error> {
        WorkItemId::parse(&raw).ok_or_else(|| format!("not a work item id: {raw}"))
    }
}

impl From<WorkItemId> for String {
    fn from(id: WorkItemId) -> Self {
        id.0
    }
}

/// Read a record's optional work item, as none when it is malformed, so one bad id never
/// fails the whole record it sits in. For `#[serde(deserialize_with)]`, with `default`.
pub fn deserialize_lenient<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<WorkItemId>, D::Error> {
    let raw = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(raw
        .as_ref()
        .and_then(serde_json::Value::as_str)
        .and_then(WorkItemId::parse))
}

/// How a launch reaches the registry, for [`resolve_for_launch`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LaunchKind<'a> {
    /// A new session.
    Fresh,
    /// A session coming back after a restart, with the work item it had (if any).
    Restoring(Option<&'a WorkItemId>),
}

/// The session a launch comes from, for [`resolve_for_launch`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Launcher<'a> {
    /// The launcher's work item, if it has one.
    pub work_item: Option<&'a WorkItemId>,
    /// The launcher is the Foreman, which spans work items, so it passes none on.
    pub is_foreman: bool,
}

impl<'a> Launcher<'a> {
    /// No launcher session: a person or a routine, or a restore, which reads no launcher.
    pub const NONE: Launcher<'static> = Launcher {
        work_item: None,
        is_foreman: false,
    };

    /// A launcher session from its registry entry: its work item and its `agent_revision`
    /// (`key@revision`), read from the same snapshot.
    pub fn of(work_item: Option<&'a WorkItemId>, agent_revision: Option<&str>) -> Self {
        Self {
            work_item,
            is_foreman: is_foreman(agent_revision),
        }
    }
}

/// The work item a launch records.
///
/// - A restore keeps the id it had, and never mints.
/// - A plain shell (`names_an_agent` false) never has one.
/// - An agent launched by a session that has a work item inherits it, unless that session
///   is the Foreman ([`Launcher::is_foreman`], which the caller sets from the launcher's
///   registry entry: [`Launcher::of`] on the remote and settled-tab paths, [`is_foreman`]
///   under the registry lock on the local launch).
/// - Any other agent session or routine run, launched by a person, the Foreman, a routine
///   or an agent outside a work item, mints a new one.
pub fn resolve_for_launch(
    launcher: Launcher<'_>,
    names_an_agent: bool,
    kind: LaunchKind<'_>,
) -> Option<WorkItemId> {
    match kind {
        LaunchKind::Restoring(kept) => kept.cloned(),
        LaunchKind::Fresh if !names_an_agent => None,
        LaunchKind::Fresh => Some(
            launcher
                .work_item
                .filter(|_| !launcher.is_foreman)
                .cloned()
                .unwrap_or_else(WorkItemId::mint),
        ),
    }
}

/// The most launches a chain is followed back.
pub(crate) const MAX_HOPS: usize = 8;

/// Why a record's root launcher is not known, in its `unavailable.rootLauncher`: its launch
/// chain repeats a session or runs past [`MAX_HOPS`] launches.
pub(crate) const LAUNCHER_CYCLE: &str = "launcher cycle";
/// The launcher tab the record names has no record on this Mac (a remote tab, or one never
/// recorded).
pub(crate) const PARENT_NOT_RECORDED: &str = "parent not recorded";
/// The record names no launcher, or only the app (`codesense`, `CodeSense restore`), and no
/// person.
pub(crate) const LAUNCHER_NOT_RECORDED: &str = "launcher not recorded";
/// The agent that launched it has a record, with no root launcher of its own to inherit.
pub(crate) const LAUNCHER_HAS_NO_ROOT: &str = "the launching session has no root launcher";
/// Why an older record has no work item, in its `unavailable.workItem`.
pub(crate) const PREDATES_WORK_ITEMS: &str = "predates work items";

/// The launchers that name the app and not who launched: an app launch and a restore.
const APP_LAUNCHERS: &[&str] = &["codesense", "CodeSense restore"];

/// Whether a record's `agent` (`key@revision`) is the Foreman.
pub(crate) fn is_foreman(agent: Option<&str>) -> bool {
    agent
        .map(|agent| agent.split_once('@').map_or(agent, |(key, _)| key))
        .is_some_and(|key| key == crate::verbs::foreman_launch::FOREMAN_KEY)
}

/// The root a Foreman session is: itself.
fn foreman_root(session_id: &str) -> String {
    format!("foreman:{session_id}")
}

/// The root launcher a launch by `launched_by` is, when that launcher is a root (not an agent):
/// a routine, by its `routine:<key>`, in either recorded form; else the `person` who launched
/// it, by their principal; else the launcher itself as the person, unless it only names the app.
/// The two person forms share the `person:` kind and not one id space.
pub(crate) fn classify_launcher(launched_by: Option<&str>, person: Option<&str>) -> Result<String, &'static str> {
    let launcher = launched_by.map(str::trim).filter(|l| !str::is_empty(l));
    if let Some(routine) = launcher.and_then(crate::commands::dashboard_launch::routine_of_launcher) {
        return Ok(routine);
    }
    match (person.map(str::trim).filter(|p| !str::is_empty(p)), launcher) {
        (Some(person), _) => Ok(format!("person:{person}")),
        (None, Some(launcher)) if !APP_LAUNCHERS.contains(&launcher) => Ok(format!("person:{launcher}")),
        (None, _) => Err(LAUNCHER_NOT_RECORDED),
    }
}

/// Where a launch's root launcher comes from: known when the record is composed, or copied
/// from the launching agent's record once the store is open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RootFrom {
    /// The root, or why it is not known.
    Known(Result<String, &'static str>),
    /// The root the record of this launcher tab holds.
    Launcher(String),
}

/// The root launcher a launch records, inherited and never walked: the Foreman is its own root;
/// a launch by a tab that is not an agent (`launcher_is_agent` false) has that launcher as its
/// root; a launch by an agent tab, or by a tab the registry no longer holds, inherits the root
/// the tab's record holds; a launch with no launcher tab classifies its `launched_by`. `person`
/// is the principal of whoever launched it.
pub(crate) fn root_launcher_for_launch(
    record: &crate::session_usage::record::SessionRecord,
    launcher_is_agent: Option<bool>,
    person: Option<&str>,
) -> RootFrom {
    if is_foreman(record.agent.as_deref()) {
        return RootFrom::Known(Ok(foreman_root(&record.session_id)));
    }
    let launched_by = record.launched_by.as_deref();
    match record.launched_by_session.as_deref().filter(|tab| !str::is_empty(tab)) {
        Some(tab) if launcher_is_agent != Some(false) => RootFrom::Launcher(tab.to_string()),
        _ => RootFrom::Known(classify_launcher(launched_by, person)),
    }
}

impl RootFrom {
    /// Settle `record`'s root launcher, reading the launching agent's record from `store`.
    pub(crate) fn settle(self, store: &crate::session_usage::UsageStore, record: &mut crate::session_usage::record::SessionRecord) {
        let root = match self {
            RootFrom::Known(root) => root,
            RootFrom::Launcher(tab) => match crate::session_usage::UsageStore::read_session_record(store, &tab) {
                Ok(Some(launcher)) if launcher.session_id == tab => launcher.root_launcher.ok_or(LAUNCHER_HAS_NO_ROOT),
                Ok(_) => Err(PARENT_NOT_RECORDED),
                Err(error) => {
                    log::warn!(target: "session_usage", "launcher record not read: {error}");
                    Err(PARENT_NOT_RECORDED)
                }
            },
        };
        set_root_launcher(record, root);
    }
}

/// Put `root` on `record`: the root launcher, or why it is not known.
pub(crate) fn set_root_launcher(record: &mut crate::session_usage::record::SessionRecord, root: Result<String, &'static str>) {
    match root {
        Ok(root) => {
            record.root_launcher = Some(root);
            record.unavailable.remove("rootLauncher");
        }
        Err(reason) => {
            record.root_launcher = None;
            crate::session_usage::record::SessionRecord::unavailable(record, "rootLauncher", reason);
        }
    }
}

/// The record of the session that launched `record`, when this Mac has it: the launcher tab it
/// recorded, else (an older record) the tab its `launched_by` names, else the session that held
/// the handle its `launched_by` names when `record` was written. A launcher recorded after
/// `record` is no launcher of it.
pub(crate) fn launcher_of(
    store: &crate::session_usage::UsageStore,
    record: &crate::session_usage::record::SessionRecord,
    normalize: &dyn Fn(&str) -> String,
) -> Result<Option<crate::session_usage::record::SessionRecord>, String> {
    let read = |tab: &str| crate::session_usage::UsageStore::read_session_record(store, tab);
    let launched_before = |tab: &str| -> Result<Option<crate::session_usage::record::SessionRecord>, String> {
        Ok(read(tab)?.filter(|r| r.session_id == tab && r.recorded_at_ms <= record.recorded_at_ms))
    };
    if let Some(tab) = record.launched_by_session.as_deref().filter(|t| !str::is_empty(t)) {
        return launched_before(tab);
    }
    let Some(launcher) = record.launched_by.as_deref().map(str::trim).filter(|l| !str::is_empty(l)) else {
        return Ok(None);
    };
    // A launcher recorded by its tab is that tab, or nobody when the tab was recorded later.
    if read(launcher)?.is_some_and(|r| r.session_id == launcher) {
        return launched_before(launcher);
    }
    crate::session_usage::UsageStore::handle_holder(store, &normalize(launcher), record.recorded_at_ms)
}

/// An older record's root launcher, by its launch chain ([`launcher_of`]), for the one
/// back-fill. The Foreman and a routine end the walk; a launcher that resolves to no record is
/// classified as a root, unless the record names a launcher tab this Mac has no record of. A
/// repeated session or a chain longer than [`MAX_HOPS`] launches is a [`LAUNCHER_CYCLE`]. Roots
/// already stored are not inherited, so the hop limit holds for every record.
pub(crate) fn walk_root_launcher(
    store: &crate::session_usage::UsageStore,
    record: &crate::session_usage::record::SessionRecord,
) -> Result<Result<String, &'static str>, String> {
    let same = |handle: &str| handle.to_string();
    let mut seen = std::collections::HashSet::new();
    let mut current = record.clone();
    for hop in 0..=MAX_HOPS {
        if !seen.insert(current.session_id.clone()) {
            return Ok(Err(LAUNCHER_CYCLE));
        }
        if is_foreman(current.agent.as_deref()) {
            return Ok(Ok(foreman_root(&current.session_id)));
        }
        let launched_by = current.launched_by.as_deref().map(str::trim);
        if let Some(routine) = launched_by.and_then(crate::commands::dashboard_launch::routine_of_launcher) {
            return Ok(Ok(routine));
        }
        match launcher_of(store, &current, &same)? {
            Some(_) if hop == MAX_HOPS => return Ok(Err(LAUNCHER_CYCLE)),
            Some(launcher) => current = launcher,
            None if current.launched_by_session.as_deref().is_some_and(|tab| !str::is_empty(tab)) => {
                return Ok(Err(PARENT_NOT_RECORDED));
            }
            None => return Ok(classify_launcher(launched_by, None)),
        }
    }
    Ok(Err(LAUNCHER_CYCLE))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(raw: &str) -> WorkItemId {
        WorkItemId::parse(raw).unwrap()
    }

    #[test]
    fn minted_ids_are_well_formed_and_distinct() {
        let a = WorkItemId::mint();
        let b = WorkItemId::mint();
        assert_eq!(WorkItemId::parse(a.as_str()), Some(a.clone()));
        assert_eq!(a.as_str().len(), PREFIX.len() + DIGITS);
        assert_ne!(a, b);
    }

    #[test]
    fn a_malformed_work_item_reads_as_none_and_keeps_its_record() {
        #[derive(Deserialize)]
        struct Record {
            #[serde(default, deserialize_with = "deserialize_lenient")]
            work_item: Option<WorkItemId>,
            name: String,
        }
        for (raw, expected) in [
            (
                serde_json::json!({"work_item": "wi_00000000000000a1", "name": "a"}),
                Some(id("wi_00000000000000a1")),
            ),
            (serde_json::json!({"work_item": "not-an-id", "name": "a"}), None),
            (serde_json::json!({"work_item": 7, "name": "a"}), None),
            (serde_json::json!({"work_item": null, "name": "a"}), None),
            (serde_json::json!({"name": "a"}), None),
        ] {
            let record: Record = serde_json::from_value(raw.clone()).unwrap();
            assert_eq!(record.work_item, expected, "{raw}");
            assert_eq!(record.name, "a");
        }
    }

    #[test]
    fn parse_refuses_anything_else() {
        for raw in [
            "",
            "wi_",
            "wi_00000000000000a",
            "wi_00000000000000a1f",
            "wi_00000000000000A1",
            "WI_00000000000000a1",
            "wx_00000000000000a1",
            "wi_00000000000000g1",
        ] {
            assert_eq!(WorkItemId::parse(raw), None, "{raw}");
        }
        assert!(WorkItemId::parse("wi_00000000000000a1").is_some());
    }

    #[test]
    fn serde_round_trips_and_refuses_a_bad_id() {
        let wi = id("wi_00000000000000a1");
        let json = serde_json::to_string(&wi).unwrap();
        assert_eq!(json, "\"wi_00000000000000a1\"");
        assert_eq!(serde_json::from_str::<WorkItemId>(&json).unwrap(), wi);
        assert!(serde_json::from_str::<WorkItemId>("\"nope\"").is_err());
    }

    /// The mint rule, one row per kind of launch.
    #[test]
    fn the_mint_rule() {
        let parent = id("wi_00000000000000a1");
        let kept = id("wi_00000000000000b2");
        enum Want {
            None,
            Mint,
            Is(WorkItemId),
        }
        let in_parent = Launcher {
            work_item: Some(&parent),
            is_foreman: false,
        };
        let by_foreman = Launcher {
            work_item: Some(&parent),
            is_foreman: true,
        };
        let rows: Vec<(&str, Launcher<'_>, bool, LaunchKind<'_>, Want)> = vec![
            (
                "plain shell by a person",
                Launcher::NONE,
                false,
                LaunchKind::Fresh,
                Want::None,
            ),
            (
                "plain shell by an agent in a work item",
                in_parent,
                false,
                LaunchKind::Fresh,
                Want::None,
            ),
            (
                "agent by a person or a routine",
                Launcher::NONE,
                true,
                LaunchKind::Fresh,
                Want::Mint,
            ),
            (
                "agent by an agent outside a work item",
                Launcher::NONE,
                true,
                LaunchKind::Fresh,
                Want::Mint,
            ),
            (
                "agent by an agent in a work item",
                in_parent,
                true,
                LaunchKind::Fresh,
                Want::Is(parent.clone()),
            ),
            (
                "agent by the Foreman, which has a work item",
                by_foreman,
                true,
                LaunchKind::Fresh,
                Want::Mint,
            ),
            (
                "plain shell by the Foreman",
                by_foreman,
                false,
                LaunchKind::Fresh,
                Want::None,
            ),
            (
                "restore under the Foreman keeps its own id",
                by_foreman,
                true,
                LaunchKind::Restoring(Some(&kept)),
                Want::Is(kept.clone()),
            ),
            (
                "restore keeps its id",
                Launcher::NONE,
                true,
                LaunchKind::Restoring(Some(&kept)),
                Want::Is(kept.clone()),
            ),
            (
                "restore under a launcher keeps its own id",
                in_parent,
                true,
                LaunchKind::Restoring(Some(&kept)),
                Want::Is(kept.clone()),
            ),
            (
                "restore of a session with none never mints",
                Launcher::NONE,
                true,
                LaunchKind::Restoring(None),
                Want::None,
            ),
            (
                "restored shell keeps none",
                Launcher::NONE,
                false,
                LaunchKind::Restoring(None),
                Want::None,
            ),
        ];
        for (name, launcher, agent, kind, want) in rows {
            let got = resolve_for_launch(launcher, agent, kind);
            match want {
                Want::None => assert_eq!(got, None, "{name}"),
                Want::Is(expected) => assert_eq!(got, Some(expected), "{name}"),
                Want::Mint => {
                    let got = got.unwrap_or_else(|| panic!("{name}: minted nothing"));
                    assert_ne!(Some(&got), launcher.work_item, "{name}");
                    assert_ne!(got, parent, "{name}");
                    assert_ne!(got, kept, "{name}");
                }
            }
        }
    }
}
