// SPDX-License-Identifier: MIT
//! What a session shows once it claims a role. Its tab, the agents pane, chat and
//! the inbox all read the launch registry's display name (through the tab's name), so a
//! claim renames the tab to the role's readable label ([`crate::queue_roles::role_label`])
//! and leaves the handle, the dated launch name included, as it was. A name a person set
//! stays.

use super::dashboard_launch::DashboardLaunchState;
use tauri::Manager;

/// `session` claimed a role whose label is `label`: show the label as its name, unless a
/// person named the tab. Best effort: a tab that cannot be renamed is logged, the claim
/// stands.
pub(crate) async fn show_claimed_role(app: &tauri::AppHandle, session: &str, label: &str) {
    let Some(launch) = app.try_state::<DashboardLaunchState>() else {
        return;
    };
    let Some(handle) = launch.claim_role_identity(session, label) else {
        return;
    };
    let renamed = super::pty_layout::rename_tab_as_app(
        app.clone(),
        super::machines::RuntimeSessionReference::Legacy(session.to_string()),
        label.to_string(),
    )
    .await;
    if let Err(error) = renamed {
        log::warn!(target: "agents::roles", "{handle}: tab not renamed to its role {label:?}: {error}");
    }
    // The tab carries its launch tags, so a restart restores the label too.
    super::dashboard_launch::tag_bound_launch(app, session).await;
    super::agent_read_model::agent_state_changed(app);
}

#[cfg(test)]
mod tests {
    use super::super::dashboard_launch::{DashboardLaunchState, LaunchMeta, LaunchRecord};

    fn launched(state: &DashboardLaunchState, handle: &str, session: &str, name: &str) {
        assert!(state
            .begin_with_provenance(
                handle,
                None,
                LaunchRecord {
                    meta: LaunchMeta {
                        display_name: Some(name.into()),
                        launched_by: Some("parent".into()),
                        ..Default::default()
                    },
                    ..Default::default()
                },
            )
            .unwrap());
        state.bind(handle, session, None).unwrap();
    }

    /// AC 1: a launcher-generated name gives way to the claimed role's label; the handle
    /// the session answers to does not move.
    #[test]
    fn a_claim_replaces_a_generated_name_and_keeps_the_handle() {
        let state = DashboardLaunchState::new(2);
        launched(
            &state,
            "sv-coordinator-20261209-0522",
            "s-1",
            "sv-coordinator-20261209-0522",
        );
        assert_eq!(
            state.claim_role_identity("s-1", "Coordinator").as_deref(),
            Some("sv-coordinator-20261209-0522")
        );
        assert_eq!(
            state
                .display_name("sv-coordinator-20261209-0522")
                .as_deref(),
            Some("Coordinator")
        );
        assert_eq!(
            state.handle_for_session("s-1").as_deref(),
            Some("sv-coordinator-20261209-0522")
        );
        // Claiming again with the same label changes nothing, so no tab rename is owed.
        assert_eq!(state.claim_role_identity("s-1", "Coordinator"), None);
        // A session the registry does not know is left alone.
        assert_eq!(state.claim_role_identity("s-none", "Coordinator"), None);
    }

    /// AC 3: a name a person typed or set by renaming the tab survives a claim; releasing
    /// the role touches no name (nothing in the release path names a session).
    #[test]
    fn a_persons_name_survives_a_claim_and_a_release_changes_nothing() {
        let state = DashboardLaunchState::new(2);
        launched(&state, "lane-w", "s-1", "lane-w-20261204-1059");
        state.mark_name_set_by_person("s-1", "Wendy");
        assert_eq!(state.claim_role_identity("s-1", "Lane W Lead"), None);
        assert_eq!(state.display_name("lane-w").as_deref(), Some("Wendy"));

        let generated = DashboardLaunchState::new(2);
        launched(&generated, "lane-s", "s-2", "lane-s-20261204-1059");
        assert_eq!(
            generated
                .claim_role_identity("s-2", "Lane S Lead")
                .as_deref(),
            Some("lane-s")
        );
        assert_eq!(
            generated.display_name("lane-s").as_deref(),
            Some("Lane S Lead")
        );
        // release_role has no name path: the label stays as the claim left it.
        assert_eq!(
            generated.display_name("lane-s").as_deref(),
            Some("Lane S Lead")
        );
        // A later rename by a person wins over the next claim.
        generated.mark_name_set_by_person("s-2", "Sam");
        assert_eq!(generated.claim_role_identity("s-2", "Lane S Lead"), None);
        assert_eq!(generated.display_name("lane-s").as_deref(), Some("Sam"));
    }
}
