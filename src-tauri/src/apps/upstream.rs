// SPDX-License-Identifier: MIT
//! The seam between an app's connector and the outside: [`Upstream`] is how a connector calls
//! its server, and [`Connector`] is what the runner runs. The real upstream is the hub, called
//! as [`Caller::App`]; tests use a fake that answers from fixtures.
use std::sync::Arc;

use async_trait::async_trait;
use rmcp::model::CallToolResult;
use serde_json::{Map, Value};

use crate::mcp::hub::{CallError, Caller, Hub};
use crate::records::binding::Binding;
use crate::records::{Actor, BodyEdit, Mode};

use super::Manifest;

/// One server, as an app's sync reaches it.
#[async_trait]
pub(crate) trait Upstream: Send + Sync {
    async fn call(&self, tool: &str, args: Map<String, Value>)
        -> Result<CallToolResult, CallError>;
}

/// The hub, as app `app` calls its own server: only the read tools its manifest lists.
pub(crate) struct HubUpstream {
    hub: Arc<Hub>,
    caller: Caller,
    server: String,
}

impl HubUpstream {
    pub(crate) fn for_app(hub: Arc<Hub>, manifest: &Manifest) -> Self {
        let server = manifest.server.clone().unwrap_or_default();
        Self {
            hub,
            caller: Caller::App {
                app: manifest.app.clone(),
                server: server.clone(),
                read_tools: manifest.read_tools.clone(),
            },
            server,
        }
    }
}

#[async_trait]
impl Upstream for HubUpstream {
    async fn call(
        &self,
        tool: &str,
        args: Map<String, Value>,
    ) -> Result<CallToolResult, CallError> {
        self.hub.call(&self.caller, &self.server, tool, args).await
    }
}

/// Why a run ended short of `ok`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum RunError {
    /// The hub or the server refused or failed.
    Call(CallError),
    /// The package asks for something the engine cannot run; the text is the engine's own.
    Setup(String),
    /// A record could not be written.
    Store(String),
}

impl From<CallError> for RunError {
    fn from(error: CallError) -> Self {
        Self::Call(error)
    }
}

/// What a connector works with during one run: the upstream, and writes to the app's cached
/// collections. It cannot write anything else.
pub(crate) struct Run<'a> {
    pub(crate) upstream: &'a dyn Upstream,
    pub(crate) manifest: &'a Manifest,
    binding: Binding,
    actor: Actor,
    rows_written: u64,
}

impl<'a> Run<'a> {
    pub(crate) fn new(
        upstream: &'a dyn Upstream,
        manifest: &'a Manifest,
        binding: Binding,
    ) -> Self {
        Self {
            upstream,
            manifest,
            binding,
            actor: app_actor(&manifest.app),
            rows_written: 0,
        }
    }

    pub(crate) fn rows_written(&self) -> u64 {
        self.rows_written
    }

    /// Writes one row of one of the app's cached collections: creates it, or changes the given
    /// fields and the body. A row whose content is unchanged is not rewritten and adds no
    /// commit. Returns whether anything changed.
    pub(crate) async fn upsert(
        &mut self,
        collection: &str,
        id: &str,
        fields: Vec<(String, Value)>,
        body: Option<String>,
    ) -> Result<bool, RunError> {
        let declared = self.manifest.collections.get(collection);
        if declared.and_then(|d| d.mode.as_deref()) != Some("cached") {
            return Err(RunError::Setup(format!(
                "{collection} is not one of this app's cached collections"
            )));
        }
        let store = self.binding.resolve(collection).map_err(RunError::Store)?;
        debug_assert_eq!(store.collection.mode, Mode::Cached);
        let (id, actor) = (id.to_string(), self.actor.clone());
        let changed = tokio::task::spawn_blocking(move || {
            match store.read(&id) {
                Ok(_) => {
                    let edit = body.map(BodyEdit::Replace).unwrap_or(BodyEdit::Keep);
                    store.write(&id, &edit, &fields, &actor, None)
                }
                Err(_) => store.create(
                    Some(&id),
                    &fields,
                    body.as_deref().unwrap_or(""),
                    &actor,
                    None,
                ),
            }
            .map(|written| written.changed)
        })
        .await
        .map_err(|e| RunError::Store(e.to_string()))?
        .map_err(RunError::Store)?;
        self.rows_written += u64::from(changed);
        Ok(changed)
    }
}

/// The actor an app's own writes carry in history: `app:<id>`.
pub(crate) fn app_actor(app: &str) -> Actor {
    Actor::agent(&format!("app:{app}"), None, None)
}

/// A connector form the engine can run.
#[async_trait]
pub(crate) trait Connector: Send + Sync {
    async fn run(&self, run: &mut Run<'_>) -> Result<(), RunError>;
}
