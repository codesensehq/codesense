// SPDX-License-Identifier: MIT
//! The crash notice: when an agent some session launched exits with an error, CodeSense
//! tells its launcher (or, once the launcher has ended, the human) once per crash. The
//! crashed agent's tile reads the notice's time back from the launcher's inbox.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

use codesense_pty_core::activity::Exit;

use super::NoteExtras;
use crate::commands::dashboard_launch::LaunchTeam;

/// One crashed session, with the launch facts its notice needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CrashedSession {
    pub handle: String,
    pub session_id: String,
    pub name: String,
    pub launched_by: Option<String>,
    pub team: Option<LaunchTeam>,
    /// The crash's own id: a new crash of the same session has another.
    pub crash_id: String,
    pub exit: Option<Exit>,
    /// Why it ended in the tile's own words (`end_reason`), never the host's raw token.
    pub reason: Option<String>,
}

/// Effects of the crash sweep, run outside every lock like the deadline sweep's.
pub(crate) trait CrashNoticePort {
    fn crashed(&self) -> Vec<CrashedSession>;
    /// Post the notice: the store's answer, or `None` when it can't be sent yet.
    fn note(
        &self,
        crashed: &CrashedSession,
        text: &str,
        extras: NoteExtras<'_>,
    ) -> Option<Result<(), String>>;
}

/// Names for the common signal numbers, as the tile's reason line shows them.
fn signal_name(signal: &str) -> String {
    let number = signal
        .trim()
        .rsplit(|c: char| !c.is_ascii_digit())
        .next()
        .and_then(|digits| digits.parse::<u32>().ok());
    let name = match number {
        Some(1) => "SIGHUP",
        Some(2) => "SIGINT",
        Some(3) => "SIGQUIT",
        Some(6) => "SIGABRT",
        Some(9) => "SIGKILL",
        Some(11) => "SIGSEGV",
        Some(13) => "SIGPIPE",
        Some(15) => "SIGTERM",
        _ => return signal.to_string(),
    };
    name.to_string()
}

/// "‹agent› exited with an error", then how it ended when that is known.
pub(crate) fn notice_text(crashed: &CrashedSession) -> String {
    let head = format!("{} exited with an error", crashed.name);
    let reason = crashed
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty());
    let how = match &crashed.exit {
        Some(Exit {
            signal: Some(signal),
            ..
        }) => Some(format!("Stopped by {}", signal_name(signal))),
        Some(Exit {
            code: Some(code), ..
        }) => Some(match reason {
            Some(reason) => format!("Exited with code {code}: {reason}"),
            None => format!("Exited with code {code}"),
        }),
        _ => reason.map(|reason| format!("Exited: {reason}")),
    };
    match how {
        Some(how) => format!("{head}: {how}"),
        None => head,
    }
}

/// The notice's idempotency key: one per crash of one session.
pub(crate) fn crash_request_id(crashed: &CrashedSession) -> String {
    let hash = crate::weft::inbox::request_payload_hash(&serde_json::json!([
        crashed.session_id,
        crashed.crash_id
    ]));
    format!("{}:crash:{}", crashed.session_id, &hash[..16])
}

/// A click that opens the crashed session, its needs-you kind, and the once-per-crash id.
pub(crate) fn crash_extras<'a>(crashed: &CrashedSession, request_id: &'a str) -> NoteExtras<'a> {
    use crate::weft::inbox::{MessageKind, MessageOnClick};
    NoteExtras {
        on_click: Some(MessageOnClick::GotoAgent {
            agent_id: crashed.session_id.clone(),
        }),
        kind: Some(MessageKind::NeedsYou),
        request_id: Some(request_id),
    }
}

/// One notice per crash of a launched agent; a failed notice retries on the next pass.
/// `sent` holds the request ids already stored this run. After a restart the store's
/// request id keeps a second copy out: it refuses the id as reused when the notice now goes
/// to someone else or reads otherwise, and that refusal means the crash was told.
pub(crate) fn sweep_crashes(port: &dyn CrashNoticePort, sent: &Mutex<HashSet<String>>) {
    for crashed in port.crashed() {
        if crashed.launched_by.is_none() {
            continue;
        }
        let request_id = crash_request_id(&crashed);
        if sent.lock().unwrap().contains(&request_id) {
            continue;
        }
        let text = notice_text(&crashed);
        match port.note(&crashed, &text, crash_extras(&crashed, &request_id)) {
            Some(Ok(())) => {}
            Some(Err(error)) if error.contains(crate::weft::inbox::REQUEST_REUSED) => {}
            None => continue,
            Some(Err(error)) => {
                log::warn!(target: "agents", "crash notice for {} failed: {error}", crashed.handle);
                continue;
            }
        }
        sent.lock().unwrap().insert(request_id);
    }
}

struct AppCrashNoticePort {
    app: tauri::AppHandle,
}

impl CrashNoticePort for AppCrashNoticePort {
    fn crashed(&self) -> Vec<CrashedSession> {
        use tauri::Manager;
        let (Some(launch), Some(hub)) = (
            self.app
                .try_state::<crate::commands::dashboard_launch::DashboardLaunchState>(),
            self.app.try_state::<crate::live_hub::LiveHub>(),
        ) else {
            return Vec::new();
        };
        launch
            .snapshot()
            .into_iter()
            .filter(|row| row.meta.launched_by.is_some())
            .filter_map(|row| {
                let session_id = row.session_id?;
                let snapshot = hub.activity_snapshot_of(&session_id)?;
                let crash_id = crate::live_hub::agent_marks::crash_id(&snapshot)?;
                let name = row.meta.display_name.clone().unwrap_or_else(|| {
                    row.handle
                        .rsplit('/')
                        .next()
                        .unwrap_or(&row.handle)
                        .to_string()
                });
                Some(CrashedSession {
                    handle: row.handle,
                    session_id,
                    name,
                    launched_by: row.meta.launched_by,
                    team: row.meta.team,
                    crash_id,
                    reason: codesense_pty_core::activity::end_reason(&snapshot),
                    exit: snapshot.exit,
                })
            })
            .collect()
    }

    fn note(
        &self,
        crashed: &CrashedSession,
        text: &str,
        extras: NoteExtras<'_>,
    ) -> Option<Result<(), String>> {
        crate::commands::dashboard_launch::deadline::try_deliver_note(
            &self.app,
            crashed.launched_by.as_deref(),
            crashed.team.as_ref(),
            text,
            extras,
        )
    }
}

/// The request ids stored since launch.
static SENT: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

pub(crate) fn run_crash_sweep(app: &tauri::AppHandle) {
    sweep_crashes(&AppCrashNoticePort { app: app.clone() }, &SENT);
}

#[cfg(test)]
#[path = "crash_notice_tests.rs"]
mod tests;
