// SPDX-License-Identifier: MIT
//! The headless runner: every [`TICK`] it starts each enabled app whose interval has passed,
//! with no agent and no tile open.
//!
//! - **On switch.** An app runs only while its `<app>-sync/settings` row says `enabled: true`
//!   (or `yes`). With none, the runner makes no call and writes nothing.
//! - **Single flight.** A run still going when its app is next due is left alone.
//! - **Backoff.** A failed run waits twice as long as the last wait, from the app's interval up
//!   to [`MAX_BACKOFF`]; the first success resets it.
//! - **Status.** Every run ends by writing `<app>-sync/status`: `state` (`ok`, `needs-login`,
//!   `needs-approval`, `needs-setup` or `error`), a `message` in the engine's own words,
//!   `lastSyncAt` and `rowsWritten`. Neither the status nor the log carries a server's error
//!   text, a token, a header, a URL or a record body.
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::time::Instant;

use super::upstream::{app_actor, Connector, Run, RunError, Upstream};
use super::{Manifest, Package};
use crate::mcp::hub::CallError;
use crate::records::binding::Binding;
use crate::records::BodyEdit;

/// How often the runner looks for due apps.
pub(crate) const TICK: Duration = Duration::from_secs(30);
/// The longest wait after failures.
pub(crate) const MAX_BACKOFF: Duration = Duration::from_secs(30 * 60);

/// One app the runner may start: its valid package and the records it writes to.
#[derive(Clone)]
pub(crate) struct Target {
    pub(crate) package: Package,
    pub(crate) binding: Binding,
}

impl Target {
    fn manifest(&self) -> Option<&Manifest> {
        Result::ok(self.package.manifest.as_ref())
    }
    /// The same app in another root is another app: the key is the package folder's path.
    fn key(&self) -> String {
        Path::display(&self.package.dir).to_string()
    }
}

/// Where a run's upstream and connector come from: the hub and the engine's connector forms
/// in the app, fixtures in tests.
pub(crate) trait Env: Send + Sync {
    fn upstream(&self, target: &Target) -> Arc<dyn Upstream>;
    /// The connector for the package, or why the engine cannot run it.
    fn connector(&self, target: &Target) -> Result<Arc<dyn Connector>, String>;
}

#[derive(Default)]
struct Slot {
    due: Option<Instant>,
    failures: u32,
    running: Arc<AtomicBool>,
}

/// Clears an app's running flag when its run ends, panic or not.
struct Running(Arc<AtomicBool>);
impl Drop for Running {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Default, Clone)]
pub(crate) struct Runner {
    slots: Arc<Mutex<HashMap<String, Slot>>>,
}

/// The wait before the next attempt after `failures` failures in a row.
pub(crate) fn wait_after(interval: Duration, failures: u32) -> Duration {
    if failures == 0 {
        return interval;
    }
    let factor = 1u32.checked_shl(failures.min(16)).unwrap_or(u32::MAX);
    interval.saturating_mul(factor).min(MAX_BACKOFF)
}

impl Runner {
    /// Starts every target that is enabled, due and not running. Returns the started runs.
    pub(crate) fn tick(
        &self,
        targets: Vec<Target>,
        env: Arc<dyn Env>,
    ) -> Vec<tokio::task::JoinHandle<()>> {
        let now = Instant::now();
        let mut started = vec![];
        for target in targets {
            let Some(manifest) = target.manifest().cloned() else {
                continue;
            };
            if !enabled(&target.binding, &manifest) {
                continue;
            }
            let running = {
                let mut slots = self.slots.lock().unwrap_or_else(|e| e.into_inner());
                let slot = slots.entry(target.key()).or_default();
                if slot.due.is_some_and(|due| due > now)
                    || slot.running.swap(true, Ordering::SeqCst)
                {
                    continue;
                }
                slot.running.clone()
            };
            let (runner, env) = (self.clone(), env.clone());
            started.push(tokio::spawn(async move {
                let _running = Running(running);
                let outcome = run_once(&target, &manifest, env.as_ref()).await;
                let failed = outcome.is_err();
                write_status(&target.binding, &manifest, outcome).await;
                let mut slots = runner.slots.lock().unwrap_or_else(|e| e.into_inner());
                let slot = slots.entry(target.key()).or_default();
                slot.failures = if failed { slot.failures + 1 } else { 0 };
                slot.due = Some(Instant::now() + wait_after(manifest.interval(), slot.failures));
            }));
        }
        started
    }
}

/// Whether a `settings` row's fields turn its app on: `enabled: true`, or the words `yes` or
/// `true`.
pub(crate) fn is_on(fields: &std::collections::BTreeMap<String, Value>) -> bool {
    match fields.get("enabled") {
        Some(Value::Bool(on)) => *on,
        Some(Value::String(on)) => on == "yes" || on == "true",
        _ => false,
    }
}

/// Whether the app's `settings` row turns it on.
fn enabled(binding: &Binding, manifest: &Manifest) -> bool {
    binding
        .resolve(&manifest.sync_collection())
        .and_then(|store| store.read("settings"))
        .is_ok_and(|row| is_on(&row.fields))
}

async fn run_once(target: &Target, manifest: &Manifest, env: &dyn Env) -> Result<u64, RunError> {
    let connector = env.connector(target).map_err(RunError::Setup)?;
    let upstream = env.upstream(target);
    let mut run = Run::new(upstream.as_ref(), manifest, target.binding.clone());
    connector.run(&mut run).await?;
    Ok(run.rows_written())
}

/// The status row's `state` and `message` for an outcome, in the engine's own words only.
pub(crate) fn status_of(outcome: &Result<u64, RunError>, server: &str) -> (&'static str, String) {
    match outcome {
        Ok(rows) => ("ok", format!("synced; {rows} row(s) changed")),
        Err(RunError::Call(CallError::NeedsLogin { .. })) => (
            "needs-login",
            format!("{server} needs a login: log in with mcp_login, then the app tries again"),
        ),
        Err(RunError::Call(CallError::NeedsApproval { .. })) => (
            "needs-approval",
            format!("{server} starts a command you have not approved: approve it with mcp_approve"),
        ),
        Err(RunError::Call(CallError::ToolRefused { .. })) => (
            "needs-setup",
            format!(
                "the hub refused a tool this app asked {server} for: check read_tools in \
                 app.yaml and for {server} in config/mcp-servers.yml"
            ),
        ),
        Err(RunError::Call(CallError::UnknownServer | CallError::NotGranted)) => (
            "needs-setup",
            format!("{server} is not a server in this team's config/mcp-servers.yml"),
        ),
        Err(RunError::Call(CallError::Upstream(_))) => (
            "error",
            format!("{server} failed; the app tries again later"),
        ),
        Err(RunError::Call(CallError::Timeout)) => (
            "error",
            format!("{server} did not answer in time; the app tries again later"),
        ),
        Err(RunError::Setup(message)) => ("needs-setup", message.clone()),
        Err(RunError::Store(_)) => (
            "error",
            "the app's records could not be written; the app tries again later".to_string(),
        ),
    }
}

async fn write_status(binding: &Binding, manifest: &Manifest, outcome: Result<u64, RunError>) {
    let server = manifest.server.clone().unwrap_or_default();
    let (state, message) = status_of(&outcome, &server);
    log::info!(target: "apps", "app:{} sync {state}", manifest.app);
    let fields = vec![
        ("kind".to_string(), json!("status")),
        ("state".to_string(), json!(state)),
        ("message".to_string(), json!(message)),
        (
            "lastSyncAt".to_string(),
            json!(chrono::Utc::now().to_rfc3339()),
        ),
        (
            "rowsWritten".to_string(),
            json!(outcome.as_ref().copied().unwrap_or(0)),
        ),
    ];
    let (binding, collection, actor) = (
        binding.clone(),
        manifest.sync_collection(),
        app_actor(&manifest.app),
    );
    let written = tokio::task::spawn_blocking(move || {
        let store = binding.resolve(&collection)?;
        match store.read("status") {
            Ok(_) => store.write("status", &BodyEdit::Keep, &fields, &actor, None),
            Err(_) => store.create(Some("status"), &fields, "", &actor, None),
        }
    })
    .await;
    if !matches!(written, Ok(Ok(_))) {
        log::warn!(target: "apps", "app:{} status could not be written", manifest.app);
    }
}
