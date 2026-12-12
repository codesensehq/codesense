// SPDX-License-Identifier: MIT
use rmcp::schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Default, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordsParams {
    pub collection: Option<String>,
    /// Org containing the collection; defaults to the session's org.
    pub org: Option<String>,
    /// Team for a shared collection; defaults to the session's team.
    pub team: Option<String>,
    /// Identity comes from the verified connection; a supplied id must name the same caller.
    pub session_id: Option<String>,
    pub id: Option<String>,
    pub fields: Option<std::collections::BTreeMap<String, Value>>,
    pub body: Option<String>,
    pub base: Option<String>,
    pub append: Option<String>,
    /// Edits to apply to the record's body, as a JSON value.
    #[schemars(with = "Option<super::AnyJson>")]
    pub patch: Option<serde_json::Value>,
    pub request_id: Option<String>,
    pub query: Option<String>,
    pub limit: Option<usize>,
    pub window: Option<[usize; 2]>,
    pub commit: Option<String>,
    pub undo: Option<bool>,
}
impl RecordsParams {
    pub fn args(&self) -> Value {
        let mut args = serde_json::to_value(self).expect("record parameters are JSON");
        args.as_object_mut()
            .unwrap()
            .retain(|k, v| !matches!(k.as_str(), "org" | "team" | "sessionId") && !v.is_null());
        args
    }
}
pub fn run(
    binding: &crate::records::binding::Binding,
    operation: &str,
    params: &RecordsParams,
    actor: &crate::records::Actor,
    index: Option<crate::context_query::ContextIndexService>,
) -> Result<Value, String> {
    match operation {
        "appList" => Ok(crate::apps::list(binding)),
        "appValidate" => {
            crate::apps::validate(binding, params.id.as_deref().ok_or("app is required")?)
        }
        _ => {
            crate::records::binding::execute(binding, operation, &params.args(), actor, index, None)
        }
    }
}

/// `app_list` and `app_validate`: an app package by its folder name, in the session's org and
/// team.
#[derive(Debug, Default, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppParams {
    /// The package's folder name, `apps/<app>/` (app_validate only).
    pub app: Option<String>,
    /// Org containing the app; defaults to the session's org.
    pub org: Option<String>,
    /// Team for a team app; defaults to the session's team.
    pub team: Option<String>,
}
impl AppParams {
    pub fn records(self) -> RecordsParams {
        RecordsParams {
            id: self.app,
            org: self.org,
            team: self.team,
            ..Default::default()
        }
    }
}

/// `app_call`: one of an app's declared data verbs, by app folder and verb name.
#[derive(Debug, Default, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppCallParams {
    /// The package's folder name, `apps/<app>/`.
    pub app: String,
    /// The verb's full name as the manifest declares it, like `gmail.draft`.
    pub verb: String,
    /// The verb's arguments, as `app_describe` lists them.
    #[schemars(with = "Option<super::AnyJson>")]
    pub args: Option<Value>,
    /// One short line: why you are calling it.
    pub why: Option<String>,
    /// Org containing the app; defaults to the session's org.
    pub org: Option<String>,
    /// Team for a team app; defaults to the session's team.
    pub team: Option<String>,
}

/// Apply the named caller's context before consulting any ambient UI state.
pub(crate) fn bind_defaults(
    params: &mut RecordsParams,
    context: Option<&crate::commands::dashboard_launch::LaunchTeam>,
) {
    if let Some(context) = context {
        if params.org.is_none() {
            params.org = Some(context.org.clone());
        }
        if params.team.is_none()
            && params.org.as_deref() == Some(&context.org)
            && !context.team.is_empty()
        {
            params.team = Some(context.team.clone());
        }
    }
}
