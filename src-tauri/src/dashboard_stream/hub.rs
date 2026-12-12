// SPDX-License-Identifier: MIT
//! The agent session broadcast hub. Agent signals (`signal_done`,
//! `post_agent_message`, `signal_progress`, routed from `mcp/handler.rs`) fan in
//! as [`StreamEvent::Session`]; in-process consumers (the routine runtime's
//! agent-done intake) subscribe. The hub also owns the scoped read-token store.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::broadcast;

use super::token::ScopedCapabilityStore;
use super::{SessionStatus, StatusDelta};

/// Broadcast channel depth: absorbs a burst without lagging a briefly-busy consumer.
const CAPACITY: usize = 256;
/// The most sessions the latest-progress and latest-done maps keep between them.
pub(crate) const LATEST_SESSIONS: usize = 1_000;

/// One item on the broadcast channel.
#[derive(Debug, Clone)]
pub enum StreamEvent {
    Session { delta: StatusDelta },
}

struct HubInner {
    tx: broadcast::Sender<StreamEvent>,
    tokens: ScopedCapabilityStore,
    /// Each session's latest `signal_progress`, by session id, so a read (the
    /// `list_sessions` row, a dashboard's `sessions()`) shows where it is now.
    /// Each entry carries the write order it was stored in.
    latest_progress: Mutex<HashMap<String, (SessionProgress, u64)>>,
    /// Each session's latest `signal_done` (status and summary), by session
    /// id: SW-AGR-19's resume brief says where it stood.
    latest_done: Mutex<HashMap<String, (String, Option<String>, i64, u64)>>,
    /// The write order of the latest entry stored in either map.
    written: AtomicU64,
    /// Each role's work group (`work_group_set`), by role key, with the write order it was set
    /// in: kept while the app runs, at most [`LATEST_SESSIONS`].
    work_groups: Mutex<HashMap<String, (String, u64)>>,
    /// The roles whose lead closed its work group (`work_group_set` with `closed`), with the
    /// write order: the roster drops their group. At most [`LATEST_SESSIONS`].
    closed_work_groups: Mutex<HashMap<String, u64>>,
}

/// A session's latest `signal_progress`: `phase` is `planning` | `dev` | `review` |
/// `pr` | `blocked` | `done`; `step`/`total` an N-of-M sub-progress; `atMs` when it
/// was reported (epoch milliseconds).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionProgress {
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// How the agent says it is going: `sunny` | `cloudy` | `struggling` | `blocked` |
    /// `steady`. A progress signal that names none keeps the last one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mood: Option<String>,
    pub at_ms: i64,
}

/// Cheaply-cloneable handle (Arc-backed) for Tauri managed state.
#[derive(Clone)]
pub struct DashboardStreamHub {
    inner: Arc<HubInner>,
}

impl DashboardStreamHub {
    pub fn new() -> Self {
        let (tx, _rx) = broadcast::channel(CAPACITY);
        Self {
            inner: Arc::new(HubInner {
                tx,
                tokens: ScopedCapabilityStore::default(),
                latest_progress: Mutex::new(HashMap::new()),
                latest_done: Mutex::new(HashMap::new()),
                written: AtomicU64::new(0),
                work_groups: Mutex::new(HashMap::new()),
                closed_work_groups: Mutex::new(HashMap::new()),
            }),
        }
    }

    /// The scoped read-token store (minted per dashboard render).
    pub fn tokens(&self) -> &ScopedCapabilityStore {
        &self.inner.tokens
    }

    /// A fresh receiver of session events.
    pub fn subscribe(&self) -> broadcast::Receiver<StreamEvent> {
        self.inner.tx.subscribe()
    }

    /// An agent `signal_done` — broadcast a session-status delta. `needs-attention`
    /// is carried verbatim (never collapsed to `failed`). Unknown status (already
    /// rejected by the MCP handler) is a no-op.
    pub fn on_session_status(&self, session_id: &str, status: &str, summary: Option<String>) {
        let Some(parsed) = SessionStatus::from_wire(status) else {
            return;
        };
        let added = self.inner.latest_done.lock().is_ok_and(|mut latest| {
            latest
                .insert(
                    session_id.to_string(),
                    (
                        status.to_string(),
                        summary.clone(),
                        now_ms(),
                        self.next_seq(),
                    ),
                )
                .is_none()
        });
        if added {
            self.bound();
        }
        let status = parsed;
        let _ = self.inner.tx.send(StreamEvent::Session {
            delta: StatusDelta::SessionStatus {
                session_id: session_id.to_string(),
                status,
                summary,
            },
        });
    }

    /// An agent `post_agent_message` — broadcast a session-message delta.
    pub fn on_session_message(&self, session_id: &str, role: &str, text: &str) {
        let _ = self.inner.tx.send(StreamEvent::Session {
            delta: StatusDelta::SessionMessage {
                session_id: session_id.to_string(),
                role: role.to_string(),
                text: text.to_string(),
            },
        });
    }

    /// An agent `signal_progress` (SW-GW-4) — broadcast a mid-run progress delta.
    /// Self-guarding like `on_session_status`: an unknown `phase` (already rejected
    /// by the MCP handler) is a no-op, never a broadcast of garbage. Returns the mood
    /// now in force: the one given, else the last the session reported.
    pub fn on_session_progress(
        &self,
        session_id: &str,
        phase: &str,
        step: Option<u32>,
        total: Option<u32>,
        note: Option<String>,
        mood: Option<String>,
    ) -> Option<String> {
        let parsed = crate::roles::Phase::from_wire(phase)?;
        let mut effective_mood = mood;
        let added = self.inner.latest_progress.lock().is_ok_and(|mut latest| {
            // A signal that names no mood keeps the last one the session reported.
            if effective_mood.is_none() {
                effective_mood = latest
                    .get(session_id)
                    .and_then(|(last, _)| last.mood.clone());
            }
            latest
                .insert(
                    session_id.to_string(),
                    (
                        SessionProgress {
                            phase: phase.to_string(),
                            step,
                            total,
                            note: note.clone(),
                            mood: effective_mood.clone(),
                            at_ms: now_ms(),
                        },
                        self.next_seq(),
                    ),
                )
                .is_none()
        });
        if added {
            self.bound();
        }
        let phase = parsed;
        let _ = self.inner.tx.send(StreamEvent::Session {
            delta: StatusDelta::SessionProgress {
                session_id: session_id.to_string(),
                phase,
                step,
                total,
                note,
                mood: effective_mood.clone(),
            },
        });
        effective_mood
    }
}

impl DashboardStreamHub {
    fn next_seq(&self) -> u64 {
        self.inner.written.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// Keep at most [`LATEST_SESSIONS`] sessions: past it, the sessions written least recently
    /// leave both maps together, since `progress_note_for_title` compares them. Called only
    /// when a signal adds an entry: an update to a kept session can't grow the maps.
    fn bound(&self) {
        let (Ok(mut progress), Ok(mut done)) = (
            self.inner.latest_progress.lock(),
            self.inner.latest_done.lock(),
        ) else {
            return;
        };
        if progress.len() + done.len() <= LATEST_SESSIONS {
            return;
        }
        let mut last: HashMap<&str, u64> = HashMap::new();
        for (session, (_, written)) in progress.iter() {
            last.insert(session.as_str(), *written);
        }
        for (session, (_, _, _, written)) in done.iter() {
            let at = last.entry(session.as_str()).or_default();
            *at = (*at).max(*written);
        }
        if last.len() <= LATEST_SESSIONS {
            return;
        }
        let mut order: Vec<_> = last.into_iter().map(|(s, at)| (at, s.to_owned())).collect();
        order.sort_unstable();
        let excess = order.len() - LATEST_SESSIONS;
        for (_, session) in order.into_iter().take(excess) {
            progress.remove(&session);
            done.remove(&session);
        }
    }

    #[cfg(test)]
    fn tracked(&self) -> (usize, usize) {
        (
            self.inner.latest_progress.lock().unwrap().len(),
            self.inner.latest_done.lock().unwrap().len(),
        )
    }

    /// The latest `signal_progress` of `session_id`, if it reported any.
    /// Sets `role`'s work group, or clears it with `None`. Past [`LATEST_SESSIONS`] roles, the
    /// one set least recently is forgotten.
    pub fn set_work_group(&self, role: &str, group: Option<String>) {
        let Ok(mut groups) = self.inner.work_groups.lock() else {
            return;
        };
        match group {
            None => {
                groups.remove(role);
            }
            Some(group) => {
                groups.insert(role.to_string(), (group, self.next_seq()));
                if groups.len() > LATEST_SESSIONS {
                    let oldest = groups
                        .iter()
                        .min_by_key(|(_, (_, at))| *at)
                        .map(|(session, _)| session.clone());
                    if let Some(oldest) = oldest {
                        groups.remove(&oldest);
                    }
                }
            }
        }
    }

    /// Marks `role`'s work group closed (its work is done) or open again. Past
    /// [`LATEST_SESSIONS`] closed roles, the one closed least recently is forgotten.
    pub fn set_work_group_closed(&self, role: &str, closed: bool) {
        let Ok(mut held) = self.inner.closed_work_groups.lock() else {
            return;
        };
        if !closed {
            HashMap::remove(&mut held, role);
            return;
        }
        let seq = self.next_seq();
        HashMap::insert(&mut held, str::to_string(role), seq);
        if HashMap::len(&held) > LATEST_SESSIONS {
            let mut oldest: Option<(String, u64)> = None;
            for (key, at) in held.iter() {
                if oldest.as_ref().is_none_or(|(_, first)| at < first) {
                    oldest = Some((key.clone(), *at));
                }
            }
            if let Some((key, _)) = oldest {
                HashMap::remove(&mut held, &key);
            }
        }
    }

    /// The roles whose work group is closed.
    pub fn closed_work_groups(&self) -> std::collections::HashSet<String> {
        let Ok(held) = self.inner.closed_work_groups.lock() else {
            return std::collections::HashSet::new();
        };
        held.keys().cloned().collect()
    }

    /// Every role's work group, by role key.
    pub fn work_groups(&self) -> HashMap<String, String> {
        self.inner
            .work_groups
            .lock()
            .map(|groups| {
                groups
                    .iter()
                    .map(|(session, (group, _))| (session.clone(), group.clone()))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn latest_progress(&self, session_id: &str) -> Option<SessionProgress> {
        self.inner
            .latest_progress
            .lock()
            .ok()
            .and_then(|latest| latest.get(session_id).map(|(progress, _)| progress.clone()))
    }
}

impl DashboardStreamHub {
    /// The latest `signal_done` of `session_id` (its status and summary), if
    /// it reported one.
    pub fn latest_done(&self, session_id: &str) -> Option<(String, Option<String>)> {
        self.inner.latest_done.lock().ok().and_then(|latest| {
            latest
                .get(session_id)
                .map(|(status, summary, _, _)| (status.clone(), summary.clone()))
        })
    }

    /// Keep completed work out of the next turn's title until fresh progress arrives.
    pub(crate) fn progress_note_for_title(&self, session_id: &str) -> Option<String> {
        let progress = self.latest_progress(session_id)?;
        if progress.phase == "blocked" {
            return None;
        }
        let latest = self.inner.latest_done.lock().ok()?;
        if latest
            .get(session_id)
            .is_some_and(|(_, _, at_ms, _)| progress.at_ms <= *at_ms)
        {
            return None;
        }
        progress.note
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

impl Default for DashboardStreamHub {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_work_group_is_kept_per_role_until_cleared() {
        let hub = DashboardStreamHub::new();
        assert!(hub.work_groups().is_empty());
        hub.set_work_group("s1", Some("venue".into()));
        hub.set_work_group("s2", Some("venue".into()));
        hub.set_work_group("s1", Some("catering".into()));
        let groups = hub.work_groups();
        assert_eq!(groups.get("s1").map(String::as_str), Some("catering"));
        assert_eq!(groups.get("s2").map(String::as_str), Some("venue"));
        hub.set_work_group("s2", None);
        assert!(!hub.work_groups().contains_key("s2"));
    }

    #[test]
    fn a_closed_work_group_stays_closed_until_opened_again() {
        let hub = DashboardStreamHub::new();
        assert!(hub.closed_work_groups().is_empty());
        hub.set_work_group("lead", Some("Q4 invoices".into()));
        hub.set_work_group_closed("lead", true);
        assert!(hub.closed_work_groups().contains("lead"));
        assert_eq!(
            hub.work_groups().get("lead").map(String::as_str),
            Some("Q4 invoices"),
            "closing keeps the group's name"
        );
        hub.set_work_group_closed("lead", false);
        assert!(hub.closed_work_groups().is_empty());
    }

    #[test]
    fn closed_work_groups_forget_the_least_recently_closed_past_the_bound() {
        let hub = DashboardStreamHub::new();
        for i in 0..=LATEST_SESSIONS {
            hub.set_work_group_closed(&format!("s{i}"), true);
        }
        let closed = hub.closed_work_groups();
        assert_eq!(closed.len(), LATEST_SESSIONS);
        assert!(!closed.contains("s0"));
    }

    #[test]
    fn work_groups_forget_the_least_recently_set_past_the_bound() {
        let hub = DashboardStreamHub::new();
        for i in 0..=LATEST_SESSIONS {
            hub.set_work_group(&format!("s{i}"), Some("g".into()));
        }
        let groups = hub.work_groups();
        assert_eq!(groups.len(), LATEST_SESSIONS);
        assert!(
            !groups.contains_key("s0"),
            "the first set is the one forgotten"
        );
        assert!(groups.contains_key(&format!("s{LATEST_SESSIONS}")));
    }

    #[test]
    fn agr19_the_latest_done_is_kept_per_session() {
        let hub = DashboardStreamHub::new();
        assert_eq!(hub.latest_done("s1"), None);
        hub.on_session_status("s1", "failed", Some("first".into()));
        hub.on_session_status("s1", "success", Some("second".into()));
        hub.on_session_status("s1", "bogus", None);
        assert_eq!(
            hub.latest_done("s1"),
            Some(("success".into(), Some("second".into())))
        );
    }

    #[test]
    fn a_mood_is_stored_kept_when_omitted_and_replaced_when_named() {
        let hub = DashboardStreamHub::new();
        let mut rx = hub.subscribe();
        let progress = |sid: &str, phase: &str, mood: Option<&str>| {
            hub.on_session_progress(sid, phase, None, None, None, mood.map(str::to_string))
        };
        assert_eq!(progress("s1", "dev", None), None);
        assert_eq!(hub.latest_progress("s1").unwrap().mood, None);
        assert_eq!(
            progress("s1", "dev", Some("sunny")).as_deref(),
            Some("sunny")
        );
        // Omitted keeps the last mood, on the stored progress and on the event.
        assert_eq!(progress("s1", "review", None).as_deref(), Some("sunny"));
        let stored = hub.latest_progress("s1").unwrap();
        assert_eq!(stored.mood.as_deref(), Some("sunny"));
        // Another session is not touched.
        assert_eq!(progress("s2", "dev", None), None);
        // `steady` clears it by naming it.
        progress("s1", "dev", Some("steady"));
        let stored = hub.latest_progress("s1").unwrap();
        assert_eq!(stored.mood.as_deref(), Some("steady"));
        let moods: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok())
            .filter_map(|event| match event {
                StreamEvent::Session {
                    delta:
                        StatusDelta::SessionProgress {
                            session_id, mood, ..
                        },
                } if session_id == "s1" => Some(mood),
                _ => None,
            })
            .collect();
        let sunny = Some("sunny".to_string());
        assert_eq!(
            moods,
            [None, sunny.clone(), sunny, Some("steady".to_string())]
        );
    }

    #[test]
    fn latest_maps_are_bounded() {
        let hub = DashboardStreamHub::new();
        // The oldest session reported both progress and a finish.
        hub.on_session_progress("s0", "dev", None, None, Some("old".into()), None);
        hub.on_session_status("s0", "success", Some("old".into()));
        for n in 1..5_000 {
            hub.on_session_progress(
                &format!("s{n}"),
                "dev",
                None,
                None,
                Some("working".into()),
                None,
            );
        }
        hub.on_session_status("s4999", "success", Some("finished".into()));
        let (progress, done) = hub.tracked();
        assert!(progress <= LATEST_SESSIONS && done <= LATEST_SESSIONS);
        assert_eq!(
            hub.latest_progress("s0"),
            None,
            "the oldest session leaves both maps"
        );
        assert_eq!(hub.latest_done("s0"), None);
        assert_eq!(
            hub.latest_done("s4999"),
            Some(("success".into(), Some("finished".into()))),
            "a finished run stays readable"
        );
        assert_eq!(
            hub.progress_note_for_title("s4999"),
            None,
            "a retained finished session keeps its note out of the title"
        );
    }

    #[test]
    fn session_signals_reach_subscribers_and_unknown_values_are_dropped() {
        let hub = DashboardStreamHub::new();
        let mut rx = hub.subscribe();
        hub.on_session_status("s1", "needs-attention", Some("why".into()));
        hub.on_session_status("s1", "bogus", None);
        hub.on_session_message("s1", "agent", "hi");
        hub.on_session_progress("s1", "not-a-phase", None, None, None, None);
        match rx.try_recv().unwrap() {
            StreamEvent::Session {
                delta:
                    StatusDelta::SessionStatus {
                        status, summary, ..
                    },
            } => {
                assert_eq!(status, SessionStatus::NeedsAttention);
                assert_eq!(summary.as_deref(), Some("why"));
            }
            other => panic!("unexpected {other:?}"),
        }
        assert!(matches!(
            rx.try_recv().unwrap(),
            StreamEvent::Session {
                delta: StatusDelta::SessionMessage { .. }
            }
        ));
        assert!(
            rx.try_recv().is_err(),
            "unknown status/phase are not broadcast"
        );
    }
}
