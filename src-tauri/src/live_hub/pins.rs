// SPDX-License-Identifier: MIT
//! The `pins` topic: one view per team and agent thread, prepared when a page subscribes
//! and re-read when the thread's list changes or a message of the team is archived,
//! withdrawn or restored (a pin drops out or comes back with its message).

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::Manager;

use crate::commands::agent_inbox::pins::{pins_from_human, PinOp, PinResult};
use crate::commands::agent_inbox::AppInboxHost;
use crate::commands::dashboard_launch::LaunchTeam;
use crate::weft::pins::{Pin, ThreadKey};

pub const TOPIC: &str = "pins";

/// Every prepared pins view, by view key.
#[derive(Default)]
pub struct PinViews(Mutex<BTreeMap<String, (LaunchTeam, ThreadKey)>>);

impl PinViews {
    /// No view is prepared yet.
    pub fn new() -> Self {
        Self(Mutex::new(BTreeMap::new()))
    }

    /// Stop re-reading the view `key`, once nothing subscribes to it; true when it was
    /// prepared.
    pub fn drop_view(&self, key: &str) -> bool {
        self.0
            .lock()
            .map(|mut views| views.remove(key).is_some())
            .unwrap_or_default()
    }
}

/// A key part with `%` and `:` percent-encoded, so no part can run into the next. Ids that
/// carry neither (every id today: `/` and `@` stay as they are) keep their key. The `/`
/// between org and team is not escaped, so uniqueness there relies on team slugs never
/// containing `/`. The page's `pinsViewKey` (`html-bridge.ts`) writes the same key.
fn key_part(part: &str) -> String {
    str::replace(&str::replace(part, "%", "%25"), ":", "%3A")
}

/// The view key of `thread`'s list in `team`'s store.
pub fn view_key(team: &LaunchTeam, thread: &ThreadKey) -> String {
    format!(
        "pins:{}/{}:{}:{}",
        key_part(&team.org),
        key_part(&team.team),
        key_part(&thread.agent_id),
        key_part(&thread.story_id)
    )
}

/// The view's rows, scoped to the view's key, ordered by their place in the list.
pub fn rows(
    key: &str,
    team: &LaunchTeam,
    thread: &ThreadKey,
    pins: &[Pin],
) -> Vec<(Option<String>, Value)> {
    pins.iter()
        .map(|pin| {
            (
                Some(key.to_owned()),
                json!({
                    "id": pin.message_id.to_string(),
                    "messageId": pin.message_id,
                    "position": pin.position,
                    "order": pin.position,
                    "pinnedBy": pin.pinned_by,
                    "pinnedAtMs": pin.pinned_at_ms,
                    "preview": pin.preview,
                    "previewAtMs": pin.preview_at_ms,
                    "message": pin.message,
                    "tile": pin.tile,
                    "org": team.org,
                    "team": team.team,
                    "agentId": thread.agent_id,
                    "storyId": thread.story_id,
                }),
            )
        })
        .collect()
}

async fn read(
    app: &tauri::AppHandle,
    team: &LaunchTeam,
    thread: &ThreadKey,
) -> Result<Vec<Pin>, String> {
    let host = AppInboxHost { app: app.clone() };
    let story = (!str::is_empty(&thread.story_id)).then_some(&*thread.story_id);
    match pins_from_human(&host, team, &thread.agent_id, story, PinOp::Read).await? {
        PinResult::Pins { list, .. } => Ok(list.pins),
        PinResult::Invalid { message } => Err(message),
    }
}

async fn refresh_view(
    app: &tauri::AppHandle,
    key: &str,
    team: &LaunchTeam,
    thread: &ThreadKey,
) -> Result<(), String> {
    let pins = read(app, team, thread).await?;
    super::replace_view(app, TOPIC, key, rows(key, team, thread, &pins))
}

/// Prepare `thread`'s view in `team` for a subscriber and return its key.
pub async fn prepare(
    app: &tauri::AppHandle,
    team: LaunchTeam,
    thread: ThreadKey,
) -> Result<String, String> {
    let key = view_key(&team, &thread);
    refresh_view(app, &key, &team, &thread).await?;
    app.state::<PinViews>()
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .insert(key.clone(), (team, thread));
    Ok(key)
}

/// The last subscriber of the view `key` left: drop it, so a view is not re-read for ever.
pub fn drop_view<R: tauri::Runtime>(app: &tauri::AppHandle<R>, key: &str) {
    if let Some(views) = app.try_state::<PinViews>() {
        views.drop_view(key);
    }
}

/// Re-read the prepared views of `team`: only `thread`'s when given, else all of them.
pub fn refresh(app: &tauri::AppHandle, team: LaunchTeam, thread: Option<ThreadKey>) {
    let Some(views) = app.try_state::<PinViews>() else {
        return;
    };
    let due: Vec<_> = views
        .0
        .lock()
        .map(|views| {
            views
                .iter()
                .filter(|(_, (t, k))| *t == team && thread.as_ref().is_none_or(|want| want == k))
                .map(|(key, (t, k))| (key.clone(), t.clone(), k.clone()))
                .collect()
        })
        .unwrap_or_default();
    if Vec::is_empty(&due) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for (key, team, thread) in due {
            if let Err(error) = refresh_view(&app, &key, &team, &thread).await {
                log::warn!("pins projection: {error}");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_view_with_no_subscriber_left_is_dropped_and_the_others_stay() {
        let views = PinViews::new();
        let team = LaunchTeam {
            org: "acme".into(),
            team: "core".into(),
        };
        let thread = ThreadKey::new("acme/core/dev", None).unwrap();
        let (a, b) = ("pins:a", "pins:b");
        for key in [a, b] {
            views
                .0
                .lock()
                .unwrap()
                .insert(key.to_owned(), (team.clone(), thread.clone()));
        }
        assert!(views.drop_view(a));
        assert!(!views.drop_view(a), "forgetting twice finds nothing");
        assert_eq!(views.0.lock().unwrap().len(), 1);
        assert!(views.drop_view(b));
    }

    #[test]
    fn a_part_with_a_colon_cannot_collide_with_its_neighbour() {
        let team = LaunchTeam {
            org: "acme".into(),
            team: "core".into(),
        };
        // The same two keys `html-bridge.test.ts` asserts for the page.
        let key = |agent: &str, story: &str| {
            view_key(&team, &ThreadKey::new(agent, Some(story)).unwrap())
        };
        assert_eq!(key("a:b", "c"), "pins:acme/core:a%3Ab:c");
        assert_eq!(key("a", "b:c"), "pins:acme/core:a:b%3Ac");
        assert_eq!(key("100%", "x"), "pins:acme/core:100%25:x");
        // Ids with `/` and `@` are as they were.
        assert_eq!(
            key("acme/core/dev@x", "S-1"),
            "pins:acme/core:acme/core/dev:S-1"
        );
    }

    #[test]
    fn a_view_is_keyed_by_team_and_thread_and_rows_carry_their_place() {
        let team = LaunchTeam {
            org: "acme".into(),
            team: "core".into(),
        };
        let thread = ThreadKey::new("acme/core/dev", Some("DEMO-1")).unwrap();
        let key = view_key(&team, &thread);
        assert_eq!(key, "pins:acme/core:acme/core/dev:DEMO-1");
        let pin = |message_id, position| Pin {
            message_id,
            position,
            pinned_by: "human".into(),
            pinned_at_ms: 1,
            preview: None,
            preview_at_ms: None,
            message: Some(crate::weft::pins::PinnedMessage {
                from: "dev".into(),
                created_at_ms: 1,
                text: format!("message {message_id}"),
                content_type: None,
                summary: None,
            }),
            tile: None,
        };
        let mut previewed = pin(3, 1);
        previewed.preview = Some(crate::weft::pins::PinPreview {
            value: Some("48 passed".into()),
            ..Default::default()
        });
        previewed.preview_at_ms = Some(2);
        let rows = rows(&key, &team, &thread, &[pin(7, 0), previewed]);
        assert_eq!(rows[0].1["preview"], Value::Null);
        assert_eq!(rows[1].1["preview"]["value"], "48 passed");
        assert_eq!(rows[1].1["previewAtMs"], 2);
        assert_eq!(rows[0].1["message"]["text"], "message 7");
        assert!(rows
            .iter()
            .all(|(scope, _)| scope.as_deref() == Some(key.as_str())));
        assert_eq!(rows[0].1["id"], "7");
        assert_eq!(rows[1].1["order"], 1);
        assert_eq!(rows[1].1["storyId"], "DEMO-1");
        let mut topics = super::super::projection::TopicRegistry::default();
        topics.replace_view(TOPIC, &key, rows).unwrap();
        let snapshot = topics.snapshot(TOPIC, &key).unwrap();
        let ids: Vec<_> = snapshot
            .snapshot
            .iter()
            .map(|r| r["messageId"].clone())
            .collect();
        assert_eq!(ids, vec![json!(7), json!(3)]);
        assert!(topics
            .snapshot(TOPIC, "pins:acme/other:acme/core/dev:DEMO-1")
            .unwrap()
            .snapshot
            .is_empty());
    }
}
