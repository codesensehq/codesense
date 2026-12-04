// SPDX-License-Identifier: MIT
//! `set_viewer_state`'s check of a patch's `activeTab` and `openTabs`, before anything is
//! applied: a change the viewer would not show is refused with the field named, never reported
//! as done.

use serde_json::Value;

/// Why `patch`'s tab fields can't be applied, or `None` when they can (or it has none).
///
/// With tiles on, files open as tiles and the viewer draws neither field, so both are refused.
/// With them off, each `activeTab` entry must name a tab open in its team: one in the patch's
/// `openTabs` for that team when it sets them, else in `current`'s.
pub(crate) fn tab_patch_error(patch: &Value, current: &Value, tiles: bool) -> Option<String> {
    let active = patch.get("activeTab");
    if tiles {
        let field = if active.is_some() {
            "activeTab"
        } else if patch.get("openTabs").is_some() {
            "openTabs"
        } else {
            return None;
        };
        return Some(format!("{field}: tiles are on; open a file with tile_open"));
    }
    let active = active?;
    let Some(entries) = active.as_object() else {
        return Some("activeTab: must be an object of {teamKey: file path}".to_owned());
    };
    for (team, path) in entries {
        let Some(path) = path.as_str().filter(|p| !p.is_empty()) else {
            return Some(format!("activeTab: {team} needs a file path"));
        };
        let tabs = patch
            .get("openTabs")
            .and_then(|tabs| tabs.get(team))
            .or_else(|| current.get("openTabs").and_then(|tabs| tabs.get(team)));
        let open = tabs
            .and_then(Value::as_array)
            .is_some_and(|tabs| tabs.iter().any(|tab| tab["path"] == path));
        if !open {
            return Some(format!(
                "activeTab: {path} has no open tab in {team}; set it in openTabs too"
            ));
        }
    }
    None
}

/// Why `patch` can't open or close the right pane, or `None` when it can (or doesn't try). With
/// the right slot on (the viewer's `current` says `rightSlot`), the right pane and its bar are
/// gone, so `rightPaneOpen` is refused rather than reported as done.
pub(crate) fn right_slot_patch_error(patch: &Value, current: &Value) -> Option<String> {
    let slot = current.get("rightSlot").and_then(Value::as_bool) == Some(true);
    (slot && patch.get("rightPaneOpen").is_some()).then(|| {
        "rightPaneOpen: the right slot is on, so there is no right pane; open the surface with tile_open"
            .to_owned()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn current() -> Value {
        json!({"openTabs": {"acme:dev": [{"path": "/c/a.md", "name": "a"}, {"path": "/c/b.md", "name": "b"}]},
               "activeTab": {"acme:dev": "/c/a.md"}})
    }

    #[test]
    fn an_open_tab_can_be_made_active() {
        let patch = json!({"activeTab": {"acme:dev": "/c/b.md"}});
        assert_eq!(tab_patch_error(&patch, &current(), false), None);
    }

    #[test]
    fn a_tab_the_patch_opens_can_be_made_active() {
        let patch = json!({"openTabs": {"acme:dev": [{"path": "/c/new.md", "name": "new"}]},
                           "activeTab": {"acme:dev": "/c/new.md"}});
        assert_eq!(tab_patch_error(&patch, &current(), false), None);
    }

    #[test]
    fn a_file_with_no_tab_is_refused_naming_active_tab() {
        let patch = json!({"activeTab": {"acme:dev": "/c/none.md"}});
        assert_eq!(
            tab_patch_error(&patch, &current(), false).as_deref(),
            Some("activeTab: /c/none.md has no open tab in acme:dev; set it in openTabs too")
        );
    }

    #[test]
    fn an_unknown_team_or_a_blank_path_is_refused() {
        let unknown = json!({"activeTab": {"acme:nope": "/c/a.md"}});
        assert!(tab_patch_error(&unknown, &current(), false)
            .is_some_and(|e| e.starts_with("activeTab: ")));
        let blank = json!({"activeTab": {"acme:dev": ""}});
        assert!(tab_patch_error(&blank, &current(), false)
            .is_some_and(|e| e.starts_with("activeTab: ")));
        let shape = json!({"activeTab": "/c/a.md"});
        assert!(tab_patch_error(&shape, &current(), false)
            .is_some_and(|e| e.starts_with("activeTab: ")));
    }

    #[test]
    fn with_tiles_on_tab_fields_are_refused_for_tile_open() {
        let active = json!({"activeTab": {"acme:dev": "/c/b.md"}});
        assert_eq!(
            tab_patch_error(&active, &current(), true).as_deref(),
            Some("activeTab: tiles are on; open a file with tile_open")
        );
        let open = json!({"openTabs": {"acme:dev": []}});
        assert_eq!(
            tab_patch_error(&open, &current(), true).as_deref(),
            Some("openTabs: tiles are on; open a file with tile_open")
        );
    }

    #[test]
    fn other_fields_pass() {
        let patch = json!({"rightPaneOpen": true});
        assert_eq!(tab_patch_error(&patch, &current(), true), None);
        assert_eq!(tab_patch_error(&patch, &current(), false), None);
    }

    #[test]
    fn right_pane_open_is_refused_with_the_right_slot_on() {
        let patch = json!({"rightPaneOpen": true});
        let slot = json!({"rightSlot": true});
        let message = right_slot_patch_error(&patch, &slot).expect("refused");
        assert!(message.starts_with("rightPaneOpen:"), "{message}");
        assert!(message.contains("right slot"), "{message}");
        assert!(right_slot_patch_error(&json!({"rightPaneOpen": false}), &slot).is_some());
    }

    #[test]
    fn right_pane_open_passes_with_the_right_slot_off_and_other_fields_pass_with_it_on() {
        let patch = json!({"rightPaneOpen": true});
        assert_eq!(right_slot_patch_error(&patch, &current()), None);
        assert_eq!(
            right_slot_patch_error(&patch, &json!({"rightSlot": false})),
            None
        );
        let other = json!({"navLens": "agents"});
        assert_eq!(
            right_slot_patch_error(&other, &json!({"rightSlot": true})),
            None
        );
    }
}
