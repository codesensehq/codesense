// SPDX-License-Identifier: MIT
//! The reactions sidecar `chats/<slug>.reactions.json`: the emoji people and agents put on a
//! chat's messages. The log is append-only and never rewritten, so reactions live beside it as
//! the media do, keyed by message id and read back as grouped `reactions` on each row. The row
//! type, the emoji rule, the grouping and the toggle rule are `weft::reactions`'s: this file only
//! keeps them in a JSON file (the inbox keeps them in its SQLite store). Writes go through
//! `write_json_atomic` under the store lock; a corrupt or unreadable file reads as no reactions,
//! and the next write replaces it.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::super::index::{chats_dir, log_path, workspace_slug};
use super::super::model::WorkspaceChatMessage;
use super::{read_messages, validate_workspace_id, ChatStoreError, WorkspaceChatStore};
use crate::shared::json_io::{read_json, write_json_atomic, JsonIoError};
use crate::weft::reactions::{
    group_reactions, react_outcome, validate_emoji, ReactOutcome, Reaction,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
struct ChatReactionsSidecar {
    /// Oldest first, as the inbox lists its rows.
    #[serde(default)]
    reactions: Vec<Reaction>,
}

fn sidecar_path(home: &Path, workspace: &str) -> PathBuf {
    chats_dir(home).join(format!("{}.reactions.json", workspace_slug(workspace)))
}

fn load(path: &Path) -> ChatReactionsSidecar {
    match read_json::<ChatReactionsSidecar>(path) {
        Ok(sidecar) => sidecar,
        Err(JsonIoError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            ChatReactionsSidecar::default()
        }
        Err(e) => {
            log::warn!(
                target: "workspace_chat",
                "reactions sidecar {} unreadable, reading rows without reactions: {e}",
                path.display(),
            );
            ChatReactionsSidecar::default()
        }
    }
}

impl WorkspaceChatStore {
    /// `messages` with the reactions the sidecar of `workspace` holds for them, grouped by
    /// emoji in first-seen order.
    pub(super) fn overlay_reactions(&self, workspace: &str, messages: &mut [WorkspaceChatMessage]) {
        if messages.is_empty() {
            return;
        }
        let Ok(home) = self.home() else {
            return;
        };
        let sidecar = load(&sidecar_path(&home, workspace));
        if sidecar.reactions.is_empty() {
            return;
        }
        for message in messages {
            let rows: Vec<&Reaction> = sidecar
                .reactions
                .iter()
                .filter(|r| r.message_id == message.message_id)
                .collect();
            message.reactions = group_reactions(&rows);
        }
    }

    /// Toggle (`remove` None), add (`Some(false)`) or remove (`Some(true)`) `reactor`'s
    /// `emoji` on message `message_id` of `workspace`'s chat. The emoji is held to
    /// `weft::reactions::validate_emoji`; a message the log does not hold is refused.
    pub fn react(
        &self,
        workspace: &str,
        message_id: i64,
        reactor: &str,
        emoji: &str,
        remove: Option<bool>,
    ) -> Result<ReactOutcome, ChatStoreError> {
        let workspace = validate_workspace_id(workspace)?;
        let emoji =
            validate_emoji(emoji).map_err(|e| ChatStoreError::InvalidReaction(e.to_string()))?;
        let reactor = reactor.trim();
        if reactor.is_empty() {
            return Err(ChatStoreError::InvalidReaction("reactor is blank".into()));
        }
        let inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let home = inner.home.as_ref().ok_or(ChatStoreError::NotInstalled)?;
        let log = log_path(home, &workspace_slug(&workspace));
        let held = log.exists()
            && read_messages(&log, Some(message_id - 1), 1)?
                .iter()
                .any(|m| m.message_id == message_id);
        if !held {
            return Err(ChatStoreError::UnknownMessage(message_id));
        }
        let path = sidecar_path(home, &workspace);
        let mut sidecar = load(&path);
        let at = sidecar
            .reactions
            .iter()
            .position(|r| r.message_id == message_id && r.reactor == reactor && r.emoji == emoji);
        let outcome = react_outcome(at.is_some(), remove);
        match (outcome, at) {
            (ReactOutcome::Removed, Some(at)) => {
                sidecar.reactions.remove(at);
            }
            (ReactOutcome::Added, _) => sidecar.reactions.push(Reaction {
                message_id,
                reactor: reactor.to_string(),
                emoji: emoji.to_string(),
                created_at_ms: chrono::Utc::now().timestamp_millis(),
            }),
            _ => return Ok(outcome),
        }
        write_json_atomic(&path, &sidecar)?;
        Ok(outcome)
    }
}
