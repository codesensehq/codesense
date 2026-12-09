// SPDX-License-Identifier: MIT
//! The parameters of the deprecated `workspace_group_*` aliases. They run against the viewer's
//! workspace tree through the named-workspace bridge; the old flat groups are no longer kept.
use serde::Deserialize;

#[derive(Debug, Clone, Default, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupParams {
    #[serde(alias = "team_key")]
    pub team_key: Option<String>,
    #[serde(alias = "group_id")]
    pub group_id: Option<String>,
    pub name: Option<String>,
    #[serde(alias = "workspace_ids")]
    pub workspace_ids: Option<Vec<String>>,
    #[serde(alias = "story_ids")]
    pub story_ids: Option<Vec<String>>,
    #[serde(alias = "workspace_id")]
    pub workspace_id: Option<String>,
    #[serde(alias = "story_id")]
    pub story_id: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::GroupParams;

    #[test]
    fn group_params_read_either_key_case() {
        let camel: GroupParams = serde_json::from_value(
            serde_json::json!({"teamKey":"a:one","groupId":"g","workspaceIds":["w"]}),
        )
        .unwrap();
        let snake: GroupParams = serde_json::from_value(
            serde_json::json!({"team_key":"a:one","group_id":"g","workspace_ids":["w"]}),
        )
        .unwrap();
        for params in [camel, snake] {
            assert_eq!(params.team_key.as_deref(), Some("a:one"));
            assert_eq!(params.group_id.as_deref(), Some("g"));
            assert_eq!(params.workspace_ids, Some(vec!["w".to_string()]));
        }
    }
}
