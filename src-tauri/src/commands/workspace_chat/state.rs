// SPDX-License-Identifier: MIT
//! Positions persisted beside a workspace's shared log. Human viewing has a separate
//! field, so it cannot acknowledge any session's unread history.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatPosition {
    pub read: i64,
    pub told: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ChatPositions {
    #[serde(rename = "sessions")]
    pub cursors: HashMap<String, SessionChatPosition>,
    pub human: i64,
    /// A role reader's positions, by repo role: the role, not any one holder, owns them.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub roles: HashMap<String, RoleChatPosition>,
}

/// A role's read and told positions, and the lease of the take that last moved them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct RoleChatPosition {
    #[serde(default)]
    pub lease: i64,
    #[serde(flatten)]
    pub position: ChatPosition,
}

#[derive(Debug, Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatUnread {
    pub count: u32,
    pub through_id: i64,
    pub read_id: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct SessionChatPosition {
    #[serde(default)]
    pub session_id: String,
    #[serde(flatten)]
    pub position: ChatPosition,
}
