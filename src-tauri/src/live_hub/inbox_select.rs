// SPDX-License-Identifier: MIT
//! The reads a class window cannot answer: one selection over the index of a team's whole
//! history, then the rows it selects, from the window or read from the store by id.
use std::collections::{BTreeMap, HashMap, HashSet};

use super::{InboxIndex, IndexRecord};
use crate::commands::agent_inbox::{InboxHost, InboxRow, InboxScope, KnownSessions};
use crate::commands::dashboard_launch::LaunchTeam;
use crate::weft::inbox::{MessageKind, HUMAN};

/// What an inbox read admits: every filter of `inbox`, `list_messages`, `live.inbox` and the
/// media route.
#[derive(Debug, Clone, Default)]
pub(crate) struct InboxFilter {
    pub scope: InboxScope,
    /// The thread of these addresses: the messages from or to them, then every reply under
    /// those, to a fixpoint. Empty admits nothing.
    pub addresses: Option<Vec<String>>,
    pub kind: Option<MessageKind>,
    pub story: Option<String>,
    pub conversation: Option<String>,
    /// Only messages older than this id.
    pub before: Option<i64>,
    /// Only mail from or to the human.
    pub human_only: bool,
    /// Only messages carrying this image hash as a cached image.
    pub media: Option<String>,
}

/// What a filter reads of one message: a row's fields or its index record's.
pub(crate) struct Fields<'a> {
    id: i64,
    from: &'a str,
    to: &'a str,
    in_reply_to: Option<i64>,
    kind: MessageKind,
    story: Option<&'a str>,
    conversation: &'a str,
    /// It carries the filter's image hash as a cached image, or the filter names none.
    media: bool,
}

impl InboxFilter {
    /// `scope` with no other filter.
    pub(crate) fn scope(scope: InboxScope) -> Self {
        InboxFilter {
            scope,
            ..Default::default()
        }
    }
    /// Whether it filters by scope alone: the newest rows of a class window answer it.
    pub(crate) fn is_scope_only(&self) -> bool {
        self.addresses.is_none()
            && self.kind.is_none()
            && self.story.is_none()
            && self.conversation.is_none()
            && self.before.is_none()
            && !self.human_only
            && self.media.is_none()
    }
    /// Whether `row` carries its image hash as a cached image, as presented; true when it
    /// names none.
    pub(crate) fn carries_cached(&self, row: &InboxRow) -> bool {
        self.media
            .as_deref()
            .is_none_or(|sha| crate::media::cached_attachment(&row.attachments, sha).is_some())
    }
    pub(crate) fn of_row<'a>(&self, row: &'a InboxRow) -> Fields<'a> {
        Fields {
            id: row.message_id,
            from: &row.from,
            to: &row.to,
            in_reply_to: row.in_reply_to,
            kind: row.kind,
            story: row.story_id.as_deref(),
            conversation: &row.conversation,
            media: InboxFilter::carries_cached(self, row),
        }
    }
    fn of_record<'a>(&self, record: &'a IndexRecord) -> Fields<'a> {
        Fields {
            id: record.id,
            from: &record.from,
            to: &record.to,
            in_reply_to: record.in_reply_to,
            kind: record.resolved,
            story: record.story_id.as_deref(),
            conversation: &record.conversation,
            media: self
                .media
                .as_deref()
                .is_none_or(|sha| record.media.iter().any(|m| m == sha)),
        }
    }
    /// The ids of `messages` (ascending by id) it admits, newest first: every one, never cut
    /// at a limit, so their count is the read's `matched`.
    pub(crate) fn select(&self, messages: &[Fields]) -> Vec<i64> {
        // Addresses that name nothing admit nothing: no need to walk the history.
        if self.addresses.as_ref().is_some_and(Vec::is_empty) {
            return Default::default();
        }
        let thread = self.addresses.as_deref().map(|a| thread(messages, a));
        messages
            .iter()
            .rev()
            .filter(|m| InboxFilter::admits(self, m, thread.as_ref()))
            .map(|m| m.id)
            .collect()
    }
    fn admits(&self, m: &Fields, thread: Option<&HashSet<i64>>) -> bool {
        thread.is_none_or(|ids| ids.contains(&m.id))
            && InboxScope::admits(&self.scope, m.to)
            && (!self.human_only || m.from == HUMAN || m.to == HUMAN)
            && self.kind.is_none_or(|kind| m.kind == kind)
            && self.story.as_deref().is_none_or(|s| m.story == Some(s))
            && self
                .conversation
                .as_deref()
                .is_none_or(|c| m.conversation == c)
            && self.before.is_none_or(|before| m.id < before)
            && m.media
    }
}

/// The ids of `messages` (ascending by id) in the thread of `addresses`: from or to one of
/// them, or a reply under one in the thread. One ascending pass takes every reply newer than
/// its parent; the fixpoint after it takes a parent newer than its reply, and a cycle stops
/// it because the set only grows.
fn thread(messages: &[Fields], addresses: &[String]) -> HashSet<i64> {
    let named = |address: &str| addresses.iter().any(|a| a == address);
    let mut ids = HashSet::new();
    for m in messages {
        if named(m.from) || named(m.to) || m.in_reply_to.is_some_and(|p| ids.contains(&p)) {
            ids.insert(m.id);
        }
    }
    loop {
        let before = ids.len();
        for m in messages {
            if m.in_reply_to.is_some_and(|p| ids.contains(&p)) {
                ids.insert(m.id);
            }
        }
        if ids.len() == before {
            return ids;
        }
    }
}

impl InboxIndex {
    /// Whether the view carries the projection's index: every view a projection builds does,
    /// `fresh_projection`'s too, until a read takes it off.
    pub(crate) fn is_some(&self) -> bool {
        self.0.is_some()
    }
    /// The ids `filter` admits over the team's whole history, newest first; `None` without
    /// an index.
    pub(crate) fn select(&self, filter: &InboxFilter) -> Option<Vec<i64>> {
        let state = self.0.as_ref()?;
        let fields: Vec<_> = state
            .records
            .values()
            .map(|r| filter.of_record(r))
            .collect();
        Some(filter.select(&fields))
    }
    /// What reading `ids` from the store needs of the index, taken from it: the role holders
    /// and each id's conversation key. The read then holds no reference to the projection,
    /// whose next pass would otherwise copy it. An id the index lacks is not read.
    pub(crate) fn continuation(&self, ids: &[i64]) -> Continuation {
        let Some(state) = self.0.as_ref() else {
            return Default::default();
        };
        Continuation {
            holders: state.holders.clone(),
            conversations: ids
                .iter()
                .filter_map(|id| Some((*id, state.records.get(id)?.conversation.clone())))
                .collect(),
        }
    }
}

/// The rows a read takes from the store by id, and what the index says of them.
#[derive(Default)]
pub(crate) struct Continuation {
    holders: crate::weft::inbox::RoleHolders,
    conversations: BTreeMap<i64, String>,
}

impl Continuation {
    /// The rows, read from the store at `path` by id in one batch, as the projection holds a
    /// row: its kind from the index's role holders, its conversation key from the index, its
    /// reactions and its media presented. Nothing read is kept, and no ids read nothing.
    pub(crate) async fn read_rows(
        self,
        host: &dyn InboxHost,
        sessions: &KnownSessions,
        team: &LaunchTeam,
        path: std::path::PathBuf,
    ) -> Result<BTreeMap<i64, InboxRow>, String> {
        let Continuation {
            holders,
            mut conversations,
        } = self;
        if conversations.first_key_value().is_none() {
            return Ok(Default::default());
        }
        let ids = conversations.keys().copied().collect();
        let batch = super::read_batch(path, false, ids).await?;
        let mut reactions: HashMap<i64, Vec<_>> = Default::default();
        for reaction in &batch.reactions {
            reactions
                .entry(reaction.message_id)
                .or_default()
                .push(reaction);
        }
        let mut rows: BTreeMap<i64, InboxRow> = Default::default();
        for message in batch.messages {
            let Some(conversation) = conversations.remove(&message.id) else {
                continue;
            };
            let reacted = reactions.remove(&message.id).unwrap_or_default();
            let mut row = super::message_row(host, sessions, &holders, team, message);
            row.conversation = conversation;
            row.reactions = crate::weft::reactions::group_reactions(&reacted);
            rows.insert(row.message_id, row);
        }
        Ok(rows)
    }
}
