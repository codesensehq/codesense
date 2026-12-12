// SPDX-License-Identifier: MIT
//! The present set: who may use the person's apps, kept per role with whether its face is hidden.
//! A **present** agent drives the person's tiles with `tile_act`, as the agent they are talking to
//! does; every other agent works through app verbs and files ([`super::drive::may_drive`]).
//!
//! - **Kept per role** (`crate::mcp::session_list::role_key_of`, the frontend's `roleKeyOf`): a
//!   session that takes over the role (a handoff, a refresh) keeps it.
//! - **Set by** the person (the face menu's "Let … use my apps", "Take back", "Hide" and "Take back
//!   all") and by the agent they are talking to, at their word (`present_set`).
//! - **One agent at a time**: making a role present takes every other role back.
//! - **Present ends with the agent**: a role no live session holds loses `present` the next time
//!   the set is read against the session list ([`PresentSet::retain_live`]); `hidden` stays.
//! - Kept in memory: a restart starts with nobody present.
//!
//! Every change is sent to the windows as [`PRESENT_CHANGED`] with the whole snapshot
//! (`{byRole: {<role>: {present, hidden}}}`, [`PresentSet::snapshot`]), so a mirror just replaces
//! its map.
use std::collections::BTreeMap;
use std::sync::Mutex;

use rmcp::schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Emitter;

/// The event the windows hear on every change, with the whole snapshot.
pub(crate) const PRESENT_CHANGED: &str = "presence:present-changed";

/// Why `present_set` refused to make more than one agent present.
pub(crate) const ONE_AT_A_TIME: &str =
    "presence is one agent at a time: name one role to make present; nothing changed";

/// How `present_set` changes who is present.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum PresentMode {
    /// Only this role is present ("only Kit", "you drive").
    #[default]
    Replace,
    /// This role is present ("Kit too"): presence is one agent at a time, so the others are taken
    /// back, as with `replace`.
    Add,
    /// These roles are no longer present ("hands off").
    Remove,
}

/// One role's setting. A role with neither is not kept.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub(crate) struct Control {
    /// The person let it use their apps.
    pub(crate) present: bool,
    /// Its face is hidden.
    pub(crate) hidden: bool,
}

/// The roles the person made present or hid.
#[derive(Debug, Default)]
pub(crate) struct PresentSet {
    by_role: Mutex<BTreeMap<String, Control>>,
}

impl PresentSet {
    /// Nobody present, nobody hidden.
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Runs `f` on the map, dropping the roles left with neither setting; true when the map
    /// changed.
    fn change(&self, f: impl FnOnce(&mut BTreeMap<String, Control>)) -> bool {
        let mut map = self.by_role.lock().unwrap_or_else(|p| p.into_inner());
        let before = map.clone();
        f(&mut map);
        BTreeMap::retain(&mut *map, |_, c| c.present || c.hidden);
        *map != before
    }

    /// Whether `role` is present.
    pub(crate) fn is_present(&self, role: &str) -> bool {
        let map = self.by_role.lock().unwrap_or_else(|p| p.into_inner());
        map.get(role).is_some_and(|c| c.present)
    }

    /// Whether `role` is present with its face shown: what presence draws a cursor for.
    pub(crate) fn is_drawn(&self, role: &str) -> bool {
        let map = self.by_role.lock().unwrap_or_else(|p| p.into_inner());
        map.get(role).is_some_and(|c| c.present && !c.hidden)
    }

    /// Whether any role is present.
    pub(crate) fn any_present(&self) -> bool {
        let map = self.by_role.lock().unwrap_or_else(|p| p.into_inner());
        map.values().any(|c| c.present)
    }

    /// The present roles, in order.
    pub(crate) fn present_roles(&self) -> Vec<String> {
        let map = self.by_role.lock().unwrap_or_else(|p| p.into_inner());
        map.iter()
            .filter(|(_, c)| c.present)
            .map(|(r, _)| r.clone())
            .collect()
    }

    /// The whole setting, as the event and the commands send it: `{byRole}`.
    pub(crate) fn snapshot(&self) -> Value {
        let map = self.by_role.lock().unwrap_or_else(|p| p.into_inner());
        json!({ "byRole": *map })
    }

    /// Sets `role`'s `present` and `hidden`, each only when given; true when that changed it.
    /// Presence shows one agent at a time: making `role` present takes every other role back
    /// (their hidden faces stay as they are).
    pub(crate) fn set(&self, role: &str, present: Option<bool>, hidden: Option<bool>) -> bool {
        let role = str::trim(role);
        if str::is_empty(role) {
            return false;
        }
        self.change(|map| {
            if present == Some(true) {
                for (other, control) in map.iter_mut() {
                    if other != role {
                        control.present = false;
                    }
                }
            }
            let control = map.entry(role.to_string()).or_default();
            if let Some(present) = present {
                control.present = present;
            }
            if let Some(hidden) = hidden {
                control.hidden = hidden;
            }
        })
    }

    /// Applies `mode` to who is present with the `given` roles; hidden faces stay as they are.
    /// Presence is one agent at a time: making more than one role present is refused, and making
    /// one present takes the others back. True when that changed anything.
    pub(crate) fn apply(&self, given: &[String], mode: PresentMode) -> Result<bool, &'static str> {
        let mut given: Vec<String> = given
            .iter()
            .map(|r| r.trim().to_string())
            .filter(|r| !str::is_empty(r))
            .collect();
        given.sort();
        given.dedup();
        if mode != PresentMode::Remove && given.len() > 1 {
            return Err(ONE_AT_A_TIME);
        }
        Ok(self.change(|map| {
            if mode != PresentMode::Remove {
                for control in map.values_mut() {
                    control.present = false;
                }
            }
            for role in given {
                map.entry(role).or_default().present = mode != PresentMode::Remove;
            }
        }))
    }

    /// Take back all: nobody is present; hidden faces stay hidden. True when anybody was.
    pub(crate) fn take_back_all(&self) -> bool {
        self.change(|map| {
            for control in map.values_mut() {
                control.present = false;
            }
        })
    }

    /// Ends `present` for every role no live session holds now (`live` answers per role): present
    /// ends with the agent. True when any ended.
    pub(crate) fn retain_live(&self, live: impl Fn(&str) -> bool) -> bool {
        self.change(|map| {
            for (role, control) in map.iter_mut() {
                if control.present && !live(role) {
                    control.present = false;
                }
            }
        })
    }
}

/// Reads the session list and ends `present` for every role no running session holds (present
/// ends with the agent), telling the windows when that changed anything. The rows read, or None
/// when the list could not be read.
pub(crate) async fn read_live(
    app: &tauri::AppHandle,
    set: &PresentSet,
) -> Option<Vec<crate::mcp::session_list::SessionListRow>> {
    use crate::mcp::session_list::{read_session_list, role_key_of};
    let rows = Result::ok(read_session_list(app, None).await)?;
    let live: std::collections::HashSet<String> = rows
        .iter()
        .filter(|row| crate::mcp::identity_tools::is_running(row.state))
        .map(role_key_of)
        .collect();
    if set.retain_live(|role| live.contains(role)) {
        emit_changed(app, set);
    }
    Some(rows)
}

/// Tells the windows the setting changed, with the whole snapshot.
pub(crate) fn emit_changed<R: tauri::Runtime>(app: &tauri::AppHandle<R>, set: &PresentSet) {
    let _ = app.emit(PRESENT_CHANGED, set.snapshot());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roles(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn present_is_set_per_role_and_taken_back() {
        let set = PresentSet::new();
        assert!(!set.is_present("atlas"));
        assert!(set.set("atlas", Some(true), None));
        assert!(!set.set("atlas", Some(true), None));
        assert!(set.is_present("atlas"));
        assert!(set.set("atlas", Some(false), None));
        assert!(!set.is_present("atlas"));
        assert!(!set.set("  ", Some(true), None));
        // A role with neither setting is not kept.
        assert_eq!(set.snapshot(), json!({ "byRole": {} }));
    }

    #[test]
    fn present_is_one_agent_at_a_time() {
        let set = PresentSet::new();
        set.set("atlas", Some(true), None);
        set.set("lark", None, Some(true));
        assert!(set.set("kit", Some(true), None));
        assert_eq!(set.present_roles(), roles(&["kit"]));
        // Another agent's hidden face stays hidden.
        assert!(!set.is_drawn("lark") && !set.is_present("lark"));
        assert_eq!(
            set.snapshot(),
            json!({ "byRole": { "kit": { "present": true, "hidden": false },
                                "lark": { "present": false, "hidden": true } } })
        );
    }

    #[test]
    fn present_is_drawn_only_while_its_face_shows() {
        let set = PresentSet::new();
        assert!(!set.is_drawn("atlas"));
        set.set("atlas", Some(true), None);
        assert!(set.is_drawn("atlas"));
        set.set("atlas", None, Some(true));
        assert!(set.is_present("atlas") && !set.is_drawn("atlas"));
        set.set("atlas", Some(false), Some(false));
        assert!(!set.is_drawn("atlas"));
    }

    #[test]
    fn present_snapshot_names_each_role_kept() {
        let set = PresentSet::new();
        set.set("atlas", Some(true), None);
        set.set("lark", None, Some(true));
        assert_eq!(
            set.snapshot(),
            json!({ "byRole": {
                "atlas": { "present": true, "hidden": false },
                "lark": { "present": false, "hidden": true },
            }})
        );
    }

    #[test]
    fn present_set_replaces_adds_and_removes() {
        let set = PresentSet::new();
        set.set("atlas", Some(true), None);
        assert_eq!(set.apply(&roles(&["kit"]), PresentMode::Replace), Ok(true));
        assert_eq!(set.present_roles(), roles(&["kit"]));
        // One agent at a time: `add` makes atlas the present one.
        assert_eq!(set.apply(&roles(&["atlas"]), PresentMode::Add), Ok(true));
        assert_eq!(set.present_roles(), roles(&["atlas"]));
        assert_eq!(set.apply(&roles(&["atlas"]), PresentMode::Remove), Ok(true));
        assert!(!set.any_present());
        assert_eq!(
            set.apply(&roles(&["kit", "atlas"]), PresentMode::Remove),
            Ok(false)
        );
    }

    #[test]
    fn present_set_refuses_more_than_one_present() {
        let set = PresentSet::new();
        set.set("atlas", Some(true), None);
        for mode in [PresentMode::Replace, PresentMode::Add] {
            assert_eq!(
                set.apply(&roles(&["kit", "lark"]), mode),
                Err(ONE_AT_A_TIME)
            );
        }
        assert_eq!(set.present_roles(), roles(&["atlas"]));
        // The same role named twice is one role.
        assert_eq!(
            set.apply(&roles(&["kit", " kit"]), PresentMode::Replace),
            Ok(true)
        );
        assert_eq!(set.present_roles(), roles(&["kit"]));
    }

    #[test]
    fn present_take_back_all_keeps_hidden_faces_hidden() {
        let set = PresentSet::new();
        assert!(!set.take_back_all());
        set.set("kit", Some(true), Some(true));
        assert!(set.take_back_all());
        assert!(!set.any_present());
        assert_eq!(
            set.snapshot(),
            json!({ "byRole": { "kit": { "present": false, "hidden": true } } })
        );
    }

    #[test]
    fn present_ends_with_the_agent_and_survives_a_handoff() {
        let set = PresentSet::new();
        set.set("role:atlas", Some(true), None);
        // A new session holds role:atlas (a handoff): it stays present.
        assert!(!set.retain_live(|r| r == "role:atlas"));
        assert_eq!(set.present_roles(), roles(&["role:atlas"]));
        // Nobody holds it any more (it ended): present ends.
        assert!(set.retain_live(|_| false));
        assert!(!set.any_present());
    }

    #[test]
    fn present_mode_reads_lowercase() {
        let mode: PresentMode = serde_json::from_str("\"add\"").unwrap();
        assert_eq!(mode, PresentMode::Add);
    }
}
