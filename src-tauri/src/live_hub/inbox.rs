// SPDX-License-Identifier: MIT
use crate::commands::{
    agent_inbox::{Announced, SessionUnread, UnreadByHandle},
    dashboard_launch::LaunchTeam,
};
use crate::weft::inbox::{InboxMessage, MessageKind, HUMAN};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub const INBOX_FIELDS: &[&str] = &[
    "unread",
    "oldestUnreadAt",
    "groupUnread",
    "groupReadId",
    "mailNotice",
    "notifiedAt",
];
#[cfg(test)]
thread_local! {
    /// Runs where the view's rows are materialised, so a test can park that work.
    pub(super) static VIEW_HOOK: std::cell::RefCell<Option<Box<dyn Fn()>>> = const { std::cell::RefCell::new(None) };
}
pub fn team_key(team: &LaunchTeam) -> String {
    super::view_key::team_key(&team.org, &team.team)
}
/// The teams whose count rows differ between two `count_rows` snapshots: a changed row, a new
/// team, or a retired team whose row is gone. These are the teams a legacy reader must
/// re-read after a pass.
pub fn changed_count_teams(
    before: &[(Option<String>, Value)],
    after: &[(Option<String>, Value)],
) -> Vec<LaunchTeam> {
    let team_of =
        |row: &Value| -> Option<LaunchTeam> { serde_json::from_value(row["team"].clone()).ok() };
    let moved = after
        .iter()
        .filter(|(key, row)| !before.iter().any(|(k, r)| k == key && r == row))
        .chain(
            before
                .iter()
                .filter(|(key, _)| !after.iter().any(|(k, _)| k == key)),
        )
        .filter_map(|(_, row)| team_of(row));
    let mut out: Vec<LaunchTeam> = Vec::new();
    for team in moved {
        if !out.contains(&team) {
            out.push(team);
        }
    }
    out
}
pub fn message_key(team: &LaunchTeam, id: i64) -> String {
    format!("message:{}/{}/{id}", team.org, team.team)
}
/// The `messageDelivery` topic: where each message the human sent to a session stands.
pub const DELIVERY_TOPIC: &str = "messageDelivery";
pub fn delivery_key(team: &LaunchTeam, id: i64) -> String {
    format!("delivery:{}/{}/{id}", team.org, team.team)
}
/// The delivery row of a message the human sent to a session: `queued` until its agent
/// is told about it (a confirmed notice) or it is read, then `delivered`, at
/// `deliveredAtMs` (when told, else when read: mail read before any notice still has a
/// delivered time). `None` for any other message; role mail and withdrawn mail carry their
/// own `delivery`.
pub(crate) fn delivery_row(team: &LaunchTeam, m: &IndexRecord) -> Option<Value> {
    if m.from != HUMAN
        || m.to == HUMAN
        || Option::is_some(&m.delivery)
        || Option::is_some(&m.role)
        || Option::is_some(&m.via)
    {
        return None;
    }
    let delivered_at = m.told_at_ms.or(m.read_at_ms);
    let state = if Option::is_some(&delivered_at) {
        "delivered"
    } else {
        "queued"
    };
    Some(
        json!({"id":delivery_key(team,m.id),"messageId":m.id,"team":team,"to":m.to,"state":state,"toldAtMs":m.told_at_ms,"deliveredAtMs":delivered_at}),
    )
}
/// Drops the rows of a pass's `inbox` upserts that the same pass removes. A topic patch
/// applies removes before upserts, so a row both re-projected and deleted would come back.
pub(crate) fn drop_removed(updates: &mut Vec<(Option<String>, Value)>, removes: &[String]) {
    if <[String]>::is_empty(removes) {
        return;
    }
    let gone: BTreeSet<&str> = removes.iter().map(String::as_str).collect();
    Vec::retain(updates, |(_, row)| {
        Value::as_str(&row["id"]).is_none_or(|id| !BTreeSet::contains(&gone, id))
    });
}
/// How many full rows a team keeps per recipient class: the newest this many messages to the
/// human and the newest this many to agents, the readers' cap.
pub(crate) const INBOX_WINDOW: usize = crate::weft::inbox::INBOX_LIST_LIMIT as usize;
/// The recipient classes `InboxScope` splits mail into: to the human, and to agents.
const CLASSES: usize = 2;
fn class_of(to: &str) -> usize {
    usize::from(to != HUMAN)
}
/// What the projection keeps of every message of a team's history, in its window or not: the
/// fields the unread and needs sets, the delivery rows, the kind, the conversation keys and the
/// summaries read. No text and no attachments.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IndexRecord {
    pub id: i64,
    pub created_at_ms: i64,
    pub from: String,
    pub to: String,
    pub role: Option<String>,
    /// The kind the sender set, as stored.
    pub kind: Option<MessageKind>,
    pub reply_to: Option<String>,
    pub via: Option<String>,
    /// The kind it counts as, for the holders and sessions it was last projected with.
    pub resolved: MessageKind,
    /// Its delivery's state, when it carries one.
    pub delivery: Option<crate::weft::inbox::InboxDeliveryState>,
    pub read_at_ms: Option<i64>,
    pub withdrawn_at_ms: Option<i64>,
    pub archived_at_ms: Option<i64>,
    pub told_at_ms: Option<i64>,
    pub in_reply_to: Option<i64>,
    pub story_id: Option<String>,
    /// Its conversation key over the team's whole history.
    pub conversation: String,
    /// The summaries' preview, kept only on a record they count.
    pub preview: Option<String>,
    /// The hashes of the images it carries as cached attachments: the media route serves one
    /// only for a message that carries it.
    pub media: Vec<String>,
}
impl IndexRecord {
    fn of(m: &InboxMessage, resolved: MessageKind, conversation: String) -> Self {
        use crate::commands::agent_read_model::{summarized, Conversed};
        IndexRecord {
            id: m.id,
            created_at_ms: m.created_at_ms,
            from: m.from.clone(),
            to: m.to.clone(),
            role: m.role.clone(),
            kind: m.kind,
            reply_to: m.reply_to.clone(),
            via: m.via.clone(),
            resolved,
            delivery: Option::map(Option::as_ref(&m.delivery), |d| d.state),
            read_at_ms: m.read_at_ms,
            withdrawn_at_ms: m.withdrawn_at_ms,
            archived_at_ms: m.archived_at_ms,
            told_at_ms: m.told_at_ms,
            in_reply_to: m.in_reply_to,
            story_id: m.story_id.clone(),
            conversation,
            preview: summarized(&Conversed::conversation_parts(m)).then(|| Conversed::preview(m)),
            media: m
                .attachments
                .iter()
                .filter(|a| a.state == "cached")
                .filter_map(|a| a.sha256.clone())
                .collect(),
        }
    }
    /// [`crate::commands::agent_inbox::message_kind`] of the message it records.
    fn kind_for(
        &self,
        holders: &crate::weft::inbox::RoleHolders,
        sessions: &crate::commands::agent_inbox::KnownSessions,
    ) -> MessageKind {
        crate::commands::agent_inbox::resolved_kind(
            &self.from,
            self.kind,
            self.reply_to.as_deref(),
            self.via.as_deref(),
            holders,
            sessions,
        )
    }
    /// The [`crate::commands::agent_inbox::RosterView`] of the message it records.
    fn roster_view(
        &self,
        host: &dyn crate::commands::agent_inbox::InboxHost,
        sessions: &crate::commands::agent_inbox::KnownSessions,
    ) -> crate::commands::agent_inbox::RosterView {
        let reply_to = crate::commands::agent_inbox::shown_reply_to(self.reply_to.clone());
        crate::commands::agent_inbox::RosterView::of(
            host,
            sessions,
            &self.from,
            &self.to,
            reply_to.as_deref(),
        )
    }
}
impl crate::commands::agent_read_model::Conversed for IndexRecord {
    fn conversation_parts(&self) -> crate::commands::agent_read_model::ConversationParts<'_> {
        crate::commands::agent_read_model::ConversationParts {
            id: self.id,
            in_reply_to: self.in_reply_to,
            from: &self.from,
            to: &self.to,
            role: self.role.as_deref(),
            created_at_ms: self.created_at_ms,
            read_at_ms: self.read_at_ms,
            withdrawn_at_ms: self.withdrawn_at_ms,
            archived_at_ms: self.archived_at_ms,
        }
    }
    fn preview(&self) -> String {
        self.preview.clone().unwrap_or_default()
    }
}
/// A pending needs-you card older than its window: what `team_cards` shows of it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct PinnedCard {
    summary: Option<String>,
    text: String,
}
#[derive(Default, Clone)]
pub(crate) struct TeamInbox {
    /// Full messages, only those in their class's window: per class, the newest run of it.
    windows: [BTreeMap<i64, (InboxMessage, MessageKind)>; CLASSES],
    /// Per class, the newest id its window left out. A message newer than it joins the window;
    /// no older one does, so each window stays the newest run of its class.
    left_out: [Option<i64>; CLASSES],
    /// Per class, how many messages of the team's whole history it has.
    totals: [usize; CLASSES],
    /// Every message of the team's history.
    records: BTreeMap<i64, IndexRecord>,
    /// The pending needs-you cards no window holds.
    pinned: BTreeMap<i64, PinnedCard>,
    unread: BTreeMap<String, BTreeSet<(i64, i64)>>,
    needs: BTreeMap<String, BTreeSet<i64>>,
    announced: BTreeMap<String, Announced>,
    holders: crate::weft::inbox::RoleHolders,
    conversations: Arc<Vec<crate::commands::agent_read_model::ConversationSummary>>,
}
impl TeamInbox {
    /// The full message `id`, when its window holds it.
    fn held(&self, id: i64) -> Option<&(InboxMessage, MessageKind)> {
        let record = self.records.get(&id)?;
        self.windows[class_of(&record.to)].get(&id)
    }
    /// Whether `record` is a pending needs-you card: in the needs set.
    fn is_card(&self, record: &IndexRecord) -> bool {
        self.needs
            .get(&record.from)
            .is_some_and(|ids| BTreeSet::contains(ids, &record.id))
    }
    /// Gives the record `id` the kind `kind` in the index: its needs-you card comes or goes.
    fn rekind(&mut self, id: i64, kind: MessageKind) {
        let Some(mut record) = self.records.remove(&id) else {
            return;
        };
        self.index(&record, false);
        record.resolved = kind;
        self.index(&record, true);
        if !self.is_card(&record) {
            self.pinned.remove(&id);
        }
        self.records.insert(id, record);
    }
    fn session_unread(&self, team: &LaunchTeam, recipient: &str) -> Option<SessionUnread> {
        let entries = self
            .unread
            .get(recipient)
            .filter(|entries| !entries.is_empty())?;
        Some(SessionUnread {
            count: entries.len() as u32,
            oldest_at_ms: entries.first().map(|(at, _)| *at),
            newest_id: entries.iter().map(|(_, id)| *id).max(),
            team: team.clone(),
            announced: self.announced.get(recipient).cloned(),
        })
    }
    fn index(&mut self, m: &IndexRecord, add: bool) {
        let kind = m.resolved;
        let pending = m.delivery.map_or(
            m.read_at_ms.is_none() && m.withdrawn_at_ms.is_none(),
            |state| state == crate::weft::inbox::InboxDeliveryState::Queued,
        );
        if !pending {
            return;
        }
        let recipient = m
            .role
            .as_ref()
            .map(|role| format!("#{role}"))
            .unwrap_or_else(|| m.to.clone());
        if recipient != HUMAN || (m.from != HUMAN && m.archived_at_ms.is_none()) {
            let entries = self.unread.entry(recipient).or_default();
            if add {
                entries.insert((m.created_at_ms, m.id));
            } else {
                entries.remove(&(m.created_at_ms, m.id));
            }
        }
        if m.to == HUMAN
            && m.from != HUMAN
            && kind == MessageKind::NeedsYou
            && m.archived_at_ms.is_none()
        {
            let entries = self.needs.entry(m.from.clone()).or_default();
            if add {
                entries.insert(m.id);
            } else {
                entries.remove(&m.id);
            }
        }
    }
}
/// `team`'s needs-you cards to the human that still wait on them, as needs-you inputs.
fn team_cards(team: &LaunchTeam, state: &TeamInbox) -> Vec<super::needs_you::CardInput> {
    state
        .needs
        .iter()
        .flat_map(|(from, ids)| ids.iter().map(move |id| (from, *id)))
        .filter_map(|(from, id)| {
            let (summary, text) = match TeamInbox::held(state, id) {
                Some((m, _)) => (m.summary.clone(), m.text.clone()),
                None => {
                    let card = state.pinned.get(&id)?;
                    (card.summary.clone(), card.text.clone())
                }
            };
            Some(super::needs_you::CardInput {
                message_id: id,
                from: from.clone(),
                org: Some(team.org.clone()),
                team: Some(team.team.clone()),
                summary,
                text,
                work_item: None,
            })
        })
        .collect()
}
#[derive(Clone)]
pub(crate) struct InboxProjection {
    /// Team history is shared copy-on-write: ordinary no-mail refreshes never deep-copy messages.
    teams: BTreeMap<String, (LaunchTeam, Arc<TeamInbox>)>,
    pub session_fields: BTreeMap<String, Value>,
    known_sessions: Vec<crate::commands::agent_inbox::KnownSession>,
    session_unread: UnreadByHandle,
    /// The rows of the messages the windows hold.
    pub bridge_rows: BTreeMap<String, TeamRows>,
    /// How many full rows each team keeps per recipient class.
    window: usize,
    /// Per team, the messages outside the windows whose `inbox` row changed without a read: the
    /// pass reads them again by id.
    rereads: BTreeMap<String, (LaunchTeam, BTreeSet<i64>)>,
}
impl Default for InboxProjection {
    fn default() -> Self {
        Self::with_window(INBOX_WINDOW)
    }
}
/// A team's message rows. Rows are shared, so a reader takes handles under the hub lock and
/// builds its view after releasing it.
pub(crate) type TeamRows = Arc<BTreeMap<i64, Arc<crate::commands::agent_inbox::InboxRow>>>;
/// A team's projected state, shared with the view built from it: a read the window cannot
/// answer selects from its index and serves the rows its windows hold. A view compares and
/// prints without it.
#[derive(Clone, Default)]
pub(crate) struct InboxIndex(Option<Arc<TeamInbox>>);
impl std::fmt::Debug for InboxIndex {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("InboxIndex")
    }
}
impl PartialEq for InboxIndex {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}
impl Eq for InboxIndex {}
/// What a view needs from the projection: shared handles, cheap to take under the hub lock.
pub(crate) struct ViewParts {
    rows: Option<TeamRows>,
    index: InboxIndex,
    human_unread: u32,
    conversations: Arc<Vec<crate::commands::agent_read_model::ConversationSummary>>,
    truncated: bool,
    class_counts: crate::commands::agent_inbox::InboxClassCounts,
}
impl ViewParts {
    /// Clones every held row; call it with the hub lock released.
    pub(crate) fn build(self) -> crate::commands::agent_inbox::InboxView {
        #[cfg(test)]
        VIEW_HOOK.with(|hook| {
            if let Some(hook) = hook.borrow().as_ref() {
                hook();
            }
        });
        crate::commands::agent_inbox::InboxView {
            messages: self
                .rows
                .iter()
                .flat_map(|rows| rows.values().rev().map(|row| (**row).clone()))
                .collect(),
            human_unread: self.human_unread,
            conversations: self.conversations.as_ref().clone(),
            has_more: false,
            matched: 0,
            thread_sessions: None,
            truncated: self.truncated,
            class_counts: self.class_counts,
            index: self.index,
        }
    }
}
impl InboxProjection {
    /// A projection keeping `window` full rows per team and recipient class (`usize::MAX`:
    /// every row).
    pub(crate) fn with_window(window: usize) -> Self {
        InboxProjection {
            teams: BTreeMap::new(),
            session_fields: BTreeMap::new(),
            known_sessions: Vec::new(),
            session_unread: UnreadByHandle::default(),
            bridge_rows: BTreeMap::new(),
            window,
            rereads: BTreeMap::new(),
        }
    }
    pub(crate) fn view_parts(&self, team: &LaunchTeam) -> ViewParts {
        let key = team_key(team);
        let state = self.teams.get(&key).map(|(_, s)| s);
        let human_unread = state
            .and_then(|s| s.unread.get(HUMAN))
            .map(|set| set.len() as u32)
            .unwrap_or(0);
        let totals = state.map_or([0; CLASSES], |s| s.totals);
        ViewParts {
            rows: self.bridge_rows.get(&key).cloned(),
            index: InboxIndex(state.cloned()),
            human_unread,
            conversations: state.map(|s| s.conversations.clone()).unwrap_or_default(),
            truncated: state.is_some_and(|s| {
                s.records.len() > s.windows.iter().map(BTreeMap::len).sum::<usize>()
            }),
            class_counts: crate::commands::agent_inbox::InboxClassCounts {
                to_human: totals[0],
                to_agents: totals[1],
            },
        }
    }
    /// Rebuilds the summaries and the conversation keys over every record of `team`, then
    /// re-keys the held rows whose key moved.
    fn index_conversations(&mut self, team: &LaunchTeam) {
        let key = team_key(team);
        let (team, state) = self.teams.get_mut(&key).expect("team exists");
        let state = Arc::make_mut(state);
        state.conversations = Arc::new(crate::commands::agent_read_model::conversation_summaries(
            team,
            &state.records,
        ));
        let moved: Vec<(i64, String)> = state
            .records
            .values()
            .map(|record| {
                (
                    record.id,
                    crate::commands::agent_read_model::conversation_key(record, &state.records),
                )
            })
            .filter(|(id, conversation)| state.records[id].conversation != *conversation)
            .collect();
        for (id, conversation) in moved {
            if let Some(record) = state.records.get_mut(&id) {
                record.conversation = conversation;
            }
        }
        let Some(rows) = self.bridge_rows.get_mut(&key) else {
            return;
        };
        // Off the hub model lock we can COW-update the shared row map in place,
        // cloning only rows whose conversation key actually changed.
        let rows = Arc::make_mut(rows);
        for (id, row) in rows.iter_mut() {
            let Some(record) = state.records.get(id) else {
                continue;
            };
            if row.conversation != record.conversation {
                let mut cloned = (**row).clone();
                cloned.conversation = record.conversation.clone();
                *row = Arc::new(cloned);
            }
        }
    }
    /// Full message rows held across every team: its class windows.
    pub fn message_count(&self) -> usize {
        self.teams
            .values()
            .flat_map(|(_, inbox)| inbox.windows.iter())
            .map(BTreeMap::len)
            .sum()
    }
    /// Messages indexed across every team's whole history.
    pub fn indexed_count(&self) -> usize {
        self.teams
            .values()
            .map(|(_, inbox)| inbox.records.len())
            .sum()
    }
    pub fn contains_team(&self, team: &LaunchTeam) -> bool {
        self.teams.contains_key(&team_key(team))
    }
    /// Every team the projection holds.
    pub fn held_teams(&self) -> Vec<LaunchTeam> {
        self.teams
            .iter()
            .map(|(_, (team, _))| team.clone())
            .collect()
    }
    pub fn human_unread_total(&self) -> u32 {
        self.teams
            .values()
            .filter_map(|(_, state)| state.unread.get(HUMAN))
            .map(|entries| entries.len() as u32)
            .sum()
    }
    pub fn retain_teams(&mut self, allowed: &BTreeSet<String>) -> Vec<String> {
        let retired: Vec<_> = self
            .teams
            .keys()
            .filter(|key| !allowed.contains(*key))
            .cloned()
            .collect();
        let mut removes = Vec::new();
        for key in retired {
            let (team, state) = self.teams.remove(&key).unwrap();
            removes.extend(state.records.keys().map(|id| message_key(&team, *id)));
            removes.push(format!("counts:{key}"));
            self.bridge_rows.remove(&key);
            self.rereads.remove(&key);
            self.session_fields
                .retain(|_, fields| fields["team"] != json!(team));
        }
        self.session_unread
            .found
            .retain(|_, unread| allowed.contains(&team_key(&unread.team)));
        removes
    }
    fn ensure_team(&mut self, team: &LaunchTeam) -> &mut Arc<TeamInbox> {
        let key = team_key(team);
        if !self.teams.contains_key(&key) {
            self.teams
                .insert(key.clone(), (team.clone(), Arc::new(TeamInbox::default())));
        }
        &mut self.teams.get_mut(&key).unwrap().1
    }
    /// The `messageDelivery` patch for an inbox pass: the delivery rows of its projected
    /// message rows, and the delivery ids of its removed messages and of projected
    /// messages that have none.
    pub fn delivery_patch(
        &self,
        updates: &[(Option<String>, Value)],
        removes: &[String],
    ) -> (Vec<(Option<String>, Value)>, Vec<String>) {
        let mut gone: Vec<String> = removes
            .iter()
            .filter_map(|key| str::strip_prefix(key, "message:"))
            .map(|rest| format!("delivery:{rest}"))
            .collect();
        let mut rows = Vec::new();
        for (scope, row) in updates {
            let (Some(scope), Some(id)) = (scope, Value::as_i64(&row["messageId"])) else {
                continue;
            };
            let Some((team, state)) = self.teams.get(scope) else {
                continue;
            };
            let Some(record) = state.records.get(&id) else {
                continue;
            };
            match delivery_row(team, record) {
                Some(row) => rows.push((Some(scope.clone()), row)),
                None => gone.push(delivery_key(team, id)),
            }
        }
        (rows, gone)
    }
    pub fn put(&mut self, team: &LaunchTeam, message: InboxMessage, kind: MessageKind) {
        self.place(team, message, kind);
    }
    /// [`Self::put`], answering whether its class window holds the message. A message joins
    /// its window when it is newer than every message the window left out, and the window
    /// then drops its oldest row past `window`. A message outside it is indexed only: an
    /// update never brings it back, and a pending needs-you card keeps its summary and text.
    fn place(&mut self, team: &LaunchTeam, message: InboxMessage, kind: MessageKind) -> bool {
        let window = self.window;
        let (id, class) = (message.id, class_of(&message.to));
        let state = self.ensure_team(team);
        if state.windows[class].get(&id) == Some(&(message.clone(), kind)) {
            return true;
        }
        let state = Arc::make_mut(state);
        let conversation = match state.records.remove(&id) {
            Some(old) => {
                state.index(&old, false);
                old.conversation
            }
            None => {
                state.totals[class] += 1;
                String::new()
            }
        };
        let record = IndexRecord::of(&message, kind, conversation);
        state.index(&record, true);
        let card = state.is_card(&record);
        state.records.insert(id, record);
        let held = state.windows[class].contains_key(&id)
            || Option::is_none_or(state.left_out[class], |left_out| id > left_out);
        let mut evicted = None;
        if held {
            state.pinned.remove(&id);
            state.windows[class].insert(id, (message, kind));
            if state.windows[class].len() > window {
                if let Some((old, (m, _))) = state.windows[class].pop_first() {
                    state.left_out[class] = Some(old);
                    if state.records.get(&old).is_some_and(|r| state.is_card(r)) {
                        let card = PinnedCard {
                            summary: m.summary,
                            text: m.text,
                        };
                        state.pinned.insert(old, card);
                    }
                    evicted = Some(old);
                }
            }
        } else if card {
            let card = PinnedCard {
                summary: message.summary,
                text: message.text,
            };
            state.pinned.insert(id, card);
        } else {
            state.pinned.remove(&id);
        }
        if let Some(old) = evicted {
            if let Some(rows) = self.bridge_rows.get_mut(&team_key(team)) {
                Arc::make_mut(rows).remove(&old);
            }
        }
        // A message older than every row of a full window is admitted and evicted at once.
        held && evicted != Some(id)
    }
    pub fn remove(&mut self, team: &LaunchTeam, id: i64) {
        if let Some(rows) = self.bridge_rows.get_mut(&team_key(team)) {
            Arc::make_mut(rows).remove(&id);
        }
        if let Some((_, state)) = self.teams.get_mut(&team_key(team)) {
            let state = Arc::make_mut(state);
            if let Some(old) = state.records.remove(&id) {
                state.index(&old, false);
                let class = class_of(&old.to);
                state.totals[class] -= 1;
                state.windows[class].remove(&id);
                state.pinned.remove(&id);
            }
        }
    }
    /// The messages outside the windows whose `inbox` rows the next pass must read again, per
    /// team; taking them clears them.
    pub fn take_rereads(&mut self) -> BTreeMap<String, (LaunchTeam, BTreeSet<i64>)> {
        std::mem::take(&mut self.rereads)
    }
    fn reread(&mut self, team: &LaunchTeam, id: i64) {
        self.rereads
            .entry(team_key(team))
            .or_insert_with(|| (team.clone(), BTreeSet::new()))
            .1
            .insert(id);
    }
    pub fn set_announced(&mut self, team: &LaunchTeam, announced: BTreeMap<String, Announced>) {
        let state = Arc::make_mut(self.ensure_team(team));
        state.announced = announced;
    }
    pub fn counts(&self, team: &LaunchTeam) -> Value {
        let key = team_key(team);
        let state = self.teams.get(&key).map(|(_, s)| s);
        let recipients: BTreeMap<_, _> = state
            .into_iter()
            .flat_map(|s| s.unread.iter())
            .map(|(k, v)| (k.clone(), v.len()))
            .collect();
        // The set's cards by sender, so this count and the set cannot drift.
        let cards = super::needs_you::NeedsYouInputs {
            cards: state.map(|s| team_cards(team, s)).unwrap_or_default(),
            ..Default::default()
        };
        let needs = super::needs_you::cards_by_sender(&super::needs_you::needs_you(&cards));
        let fields: BTreeMap<_, _> = self
            .session_fields
            .iter()
            .filter(|(_, v)| v["team"] == json!(team))
            .map(|(h, v)| (h.clone(), v.clone()))
            .collect();
        json!({"id":format!("counts:{key}"),"rowType":"counts","team":team,"humanUnread":recipients.get(HUMAN).copied().unwrap_or(0),"recipients":recipients,"needsYouBySender":needs,"sessions":fields})
    }
    /// Every team's needs-you cards to the human that still wait on them: the cards
    /// `needsYouBySender` counts.
    pub(crate) fn needs_you_cards(&self) -> Vec<super::needs_you::CardInput> {
        self.teams
            .values()
            .flat_map(|(team, state)| team_cards(team, state))
            .collect()
    }
    pub fn count_rows(&self) -> Vec<(Option<String>, Value)> {
        self.teams
            .values()
            .map(|(team, _)| (Some(team_key(team)), self.counts(team)))
            .collect()
    }
    pub fn unread(&self) -> UnreadByHandle {
        self.session_unread.clone()
    }
    fn all_unread(&self) -> UnreadByHandle {
        let mut out = UnreadByHandle::default();
        for (team, state) in self.teams.values() {
            for recipient in state
                .unread
                .keys()
                .filter(|r| r.as_str() != HUMAN && !r.starts_with('#'))
            {
                if let Some(summary) = state.session_unread(team, recipient) {
                    out.found.insert(recipient.clone(), summary);
                }
            }
        }
        out
    }
    pub fn fill_session_fields(&mut self, rows: &[crate::mcp::session_list::SessionListRow]) {
        let mut joined = rows.to_vec();
        let mut unread = self.all_unread();
        // Direct session mail belongs to its launch team's inbox; cross-team rollups use recipients.
        for row in &joined {
            if let Some(team) = &row.team {
                if let Some((_, state)) = self.teams.get(&team_key(team)) {
                    if let Some(summary) = state.session_unread(team, &row.handle) {
                        unread.found.insert(row.handle.clone(), summary);
                    } else {
                        unread.found.remove(&row.handle);
                    }
                } else {
                    unread.failed.insert(row.handle.clone());
                }
            }
        }
        crate::mcp::session_list::with_unread(&mut joined, &unread);
        self.session_unread = unread;
        self.session_fields = joined
            .iter()
            .map(|row| {
                let source = serde_json::to_value(row).unwrap();
                let mut fields = serde_json::Map::new();
                fields.insert("team".into(), source["team"].clone());
                for field in INBOX_FIELDS {
                    fields.insert((*field).into(), source[*field].clone());
                }
                (row.handle.clone(), Value::Object(fields))
            })
            .collect();
    }
    pub fn apply_batch(
        &mut self,
        host: &dyn crate::commands::agent_inbox::InboxHost,
        sessions: &crate::commands::agent_inbox::KnownSessions,
        team: &LaunchTeam,
        batch: InboxBatch,
        asked: &[i64],
    ) -> (Vec<(Option<String>, Value)>, Vec<String>) {
        let found: BTreeSet<_> = batch.messages.iter().map(|m| m.id).collect();
        let removes = asked
            .iter()
            .filter(|id| !found.contains(id))
            .map(|id| {
                self.remove(team, *id);
                message_key(team, *id)
            })
            .collect();
        self.set_announced(team, batch.announced);
        let state = Arc::make_mut(&mut self.teams.get_mut(&team_key(team)).unwrap().1);
        let mut messages: BTreeMap<_, _> = batch.messages.into_iter().map(|m| (m.id, m)).collect();
        let mut rekinded = Vec::new();
        if state.holders != batch.holders {
            // Only messages whose kind is inferred can change when a sender joins a role.
            for (message, _) in state
                .windows
                .iter()
                .flat_map(BTreeMap::values)
                .filter(|(m, _)| m.kind.is_none())
            {
                messages
                    .entry(message.id)
                    .or_insert_with(|| message.clone());
            }
            // One outside the windows changes kind in the index now; its row is read again.
            rekinded = state
                .records
                .values()
                .filter(|r| r.kind.is_none() && !messages.contains_key(&r.id))
                .filter(|r| TeamInbox::held(state, r.id).is_none())
                .map(|r| (r.id, IndexRecord::kind_for(r, &batch.holders, sessions)))
                .filter(|(id, kind)| state.records[id].resolved != *kind)
                .collect::<Vec<_>>();
            for (id, kind) in &rekinded {
                state.rekind(*id, *kind);
            }
        }
        state.holders = batch.holders.clone();
        for (id, _) in rekinded {
            self.reread(team, id);
        }
        // A message this batch read is projected now; a re-read queued for it is done.
        let key = team_key(team);
        if let Some((_, queued)) = self.rereads.get_mut(&key) {
            BTreeSet::retain(queued, |id| !found.contains(id));
            if BTreeSet::is_empty(queued) {
                self.rereads.remove(&key);
            }
        }
        let reactions = batch.reactions;
        let mut updates: Vec<(Option<String>, Value)> = messages
            .into_values()
            .map(|message| {
                // Only a row the batch read carries fresh reactions; a row re-projected for
                // its kind or its session keeps the ones it had.
                let on_message: Option<Vec<_>> = found.contains(&message.id).then(|| {
                    reactions
                        .iter()
                        .filter(|r| r.message_id == message.id)
                        .collect()
                });
                self.project_message(
                    host,
                    sessions,
                    team,
                    &batch.holders,
                    message,
                    on_message.as_deref(),
                )
            })
            .collect();
        self.index_conversations(team);
        // Every projected row takes its key from the index, in its window or not.
        let state = &self.teams[&team_key(team)].1;
        for (_, row) in &mut updates {
            if let Some(record) =
                Value::as_i64(&row["messageId"]).and_then(|id| state.records.get(&id))
            {
                row["message"]["conversation"] = json!(record.conversation);
                row["conversation"]["conversation"] = json!(record.conversation);
            }
        }
        (updates, removes)
    }
    fn project_message(
        &mut self,
        host: &dyn crate::commands::agent_inbox::InboxHost,
        sessions: &crate::commands::agent_inbox::KnownSessions,
        team: &LaunchTeam,
        holders: &crate::weft::inbox::RoleHolders,
        message: InboxMessage,
        reactions: Option<&[&crate::weft::reactions::Reaction]>,
    ) -> (Option<String>, Value) {
        let kind = crate::commands::agent_inbox::message_kind(&message, holders, sessions);
        let mut bridge = message_row(host, sessions, holders, team, message.clone());
        let mut conversation = crate::commands::agent_read_model::conversation_message(
            host,
            sessions,
            holders,
            team,
            message.clone(),
        );
        // Presentation refreshes reuse the full-history key; a write batch reindexes it below.
        if let Some(existing) = self
            .bridge_rows
            .get(&team_key(team))
            .and_then(|rows| rows.get(&message.id))
        {
            bridge.conversation = existing.conversation.clone();
            conversation.conversation = existing.conversation.clone();
            bridge.reactions = existing.reactions.clone();
        }
        if let Some(reactions) = reactions {
            bridge.reactions = crate::weft::reactions::group_reactions(reactions);
        }
        conversation.reactions = bridge.reactions.clone();
        let (id, created_at, told_at) = (message.id, message.created_at_ms, message.told_at_ms);
        let held = self.place(team, message, kind);
        let row = json!({"id":message_key(team,id),"rowType":"message","team":team,"messageId":id,"createdAt":created_at,"toldAtMs":told_at,"message":bridge,"conversation":conversation});
        if held {
            Arc::make_mut(self.bridge_rows.entry(team_key(team)).or_default())
                .insert(id, Arc::new(bridge));
        }
        (Some(team_key(team)), row)
    }
    pub fn refresh_sessions(
        &mut self,
        host: &dyn crate::commands::agent_inbox::InboxHost,
        rows: &[crate::mcp::session_list::SessionListRow],
    ) -> Vec<(Option<String>, Value)> {
        use crate::commands::agent_inbox::{KnownSession, KnownSessions};
        let next: Vec<_> = rows.iter().map(KnownSession::from).collect();
        if next == self.known_sessions {
            return Vec::new();
        }
        // Presentation can name either a handle or its tab session. Reproject affected
        // cached messages without rereading SQLite or recounting unchanged mail.
        let changed: BTreeSet<_> = self
            .known_sessions
            .iter()
            .chain(&next)
            .filter(|s| {
                self.known_sessions
                    .iter()
                    .find(|old| old.handle == s.handle)
                    != next.iter().find(|new| new.handle == s.handle)
            })
            .flat_map(|s| std::iter::once(s.handle.clone()).chain(s.session.clone()))
            .collect();
        let before = KnownSessions::new(std::mem::replace(&mut self.known_sessions, next.clone()));
        let sessions = KnownSessions::new(next);
        // A held message is reprojected. One outside the windows changes kind in the index
        // now, and its row is read again only when its kind or what it shows of the session
        // list changes: a session that starts or ends changes only the rows that reply to it.
        let mut affected = Vec::new();
        let mut outside = Vec::new();
        for (team, state) in self.teams.values() {
            for record in state.records.values().filter(|r| {
                changed.contains(&r.from)
                    || changed.contains(&r.to)
                    || r.reply_to.as_ref().is_some_and(|to| changed.contains(to))
            }) {
                match TeamInbox::held(state, record.id) {
                    Some((m, _)) => affected.push((team.clone(), state.holders.clone(), m.clone())),
                    None => {
                        let kind = IndexRecord::kind_for(record, &state.holders, &sessions);
                        if kind != record.resolved
                            || IndexRecord::roster_view(record, host, &before)
                                != IndexRecord::roster_view(record, host, &sessions)
                        {
                            outside.push((team.clone(), record.id, kind));
                        }
                    }
                }
            }
        }
        for (team, id, kind) in outside {
            if let Some((_, state)) = self.teams.get_mut(&team_key(&team)) {
                Arc::make_mut(state).rekind(id, kind);
            }
            self.reread(&team, id);
        }
        affected
            .into_iter()
            .map(|(team, holders, m)| {
                self.project_message(host, &sessions, &team, &holders, m, None)
            })
            .collect()
    }
    pub fn join(&self, rows: &mut [crate::mcp::session_list::SessionListRow]) {
        for row in rows {
            if let Some(fields) = self.session_fields.get(&row.handle) {
                row.unread = fields["unread"].as_u64().map(|n| n as u32);
                row.oldest_unread_at = fields["oldestUnreadAt"].as_str().map(str::to_string);
                // A stored `held` may predate the row's hold lifting: the row's current
                // `held` decides.
                row.mail_notice = match fields["mailNotice"].as_str() {
                    Some("pending" | "held") => Some(crate::mcp::session_list::MailNotice::Pending),
                    Some("told") => Some(crate::mcp::session_list::MailNotice::Told),
                    _ => None,
                };
                crate::mcp::session_list::mark_held(row);
                row.notified_at = fields["notifiedAt"].as_str().map(str::to_string);
                row.group_unread = fields["groupUnread"].as_u64().unwrap_or(0) as u32;
                row.group_read_id = fields["groupReadId"].as_i64().unwrap_or(0);
            }
        }
    }
}

/// The same bounded SQL read and application path serves production and write-seam tests.
pub(crate) struct InboxBatch {
    messages: Vec<InboxMessage>,
    reactions: Vec<crate::weft::reactions::Reaction>,
    holders: crate::weft::inbox::RoleHolders,
    announced: BTreeMap<String, Announced>,
}
pub(crate) async fn read_batch(
    path: std::path::PathBuf,
    initial: bool,
    ids: Vec<i64>,
) -> Result<InboxBatch, String> {
    #[cfg(test)]
    let counted = path.clone();
    crate::commands::agent_inbox::with_store("live_hub.inbox", path, move |store| {
        #[cfg(test)]
        count_store_read(&counted, if initial { 0 } else { ids.len() }, 0);
        let messages = if initial {
            let mut out = Vec::new();
            let mut before = None;
            loop {
                #[cfg(test)]
                count_store_read(&counted, 0, 1);
                let page = crate::weft::inbox::inbox_page(store, before, 200)?;
                let len = page.len();
                before = page.last().map(|m| m.id);
                out.extend(page);
                if len < 200 {
                    break;
                }
            }
            out
        } else {
            crate::weft::inbox::inbox_rows_by_id(store, &ids)?
        };
        let reactions = if initial {
            crate::weft::reactions::reactions_all(store)?
        } else {
            crate::weft::reactions::reactions_for(store, &ids)?
        };
        Ok(InboxBatch {
            messages,
            reactions,
            holders: crate::weft::inbox::role_holders(store)?,
            announced: crate::weft::inbox::inbox_announced(store)?,
        })
    })
    .await?
}

/// The row a reader shows for `message`, with its media presented: what the projection holds
/// for a message its window keeps, and what a read builds for one it reads from the store.
/// Its conversation key and reactions are the caller's to set.
pub(crate) fn message_row(
    host: &dyn crate::commands::agent_inbox::InboxHost,
    sessions: &crate::commands::agent_inbox::KnownSessions,
    holders: &crate::weft::inbox::RoleHolders,
    team: &LaunchTeam,
    message: InboxMessage,
) -> crate::commands::agent_inbox::InboxRow {
    let mut row = crate::commands::agent_inbox::inbox_row(host, sessions, holders, message);
    host.present_media(team, &mut row.attachments);
    row
}

/// The store rows a test's reads took, per store: rows read by id, and pages of the whole
/// inbox.
#[cfg(test)]
pub(crate) static STORE_READS: std::sync::Mutex<BTreeMap<std::path::PathBuf, (usize, usize)>> =
    std::sync::Mutex::new(BTreeMap::new());
#[cfg(test)]
pub(crate) fn count_store_read(path: &std::path::Path, rows: usize, pages: usize) {
    let mut reads = STORE_READS.lock().unwrap();
    let entry = reads.entry(path.to_path_buf()).or_default();
    entry.0 += rows;
    entry.1 += pages;
}
#[cfg(test)]
pub(crate) fn store_reads(path: &std::path::Path) -> (usize, usize) {
    STORE_READS
        .lock()
        .unwrap()
        .get(path)
        .copied()
        .unwrap_or_default()
}

#[path = "inbox_select.rs"]
pub(crate) mod select;

#[cfg(test)]
#[path = "inbox_window_tests.rs"]
mod window_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn human_unread_total_includes_every_cached_team_and_excludes_self_mail() {
        let dir = tempfile::tempdir().unwrap();
        let mut projection = InboxProjection::default();
        for name in ["default", "design"] {
            let team = LaunchTeam {
                org: "acme".into(),
                team: name.into(),
            };
            let store =
                crate::weft::WeftStore::open(dir.path().join(format!("{name}.sqlite3"))).unwrap();
            for from in ["worker", HUMAN] {
                let id = crate::weft::inbox::inbox_insert(
                    &store, from, HUMAN, "mail", None, None, None, None, None,
                )
                .unwrap();
                let message = crate::weft::inbox::inbox_get(&store, id).unwrap().unwrap();
                let kind = message.effective_kind();
                projection.put(&team, message, kind);
            }
            assert_eq!(projection.counts(&team)["humanUnread"], 1);
        }
        assert_eq!(projection.human_unread_total(), 2);
    }

    #[test]
    fn changed_count_teams_names_changed_new_and_retired_teams_only() {
        let row = |team: &str, unread: u32| {
            (
                Some(format!("acme:{team}")),
                json!({"id": format!("counts:acme:{team}"), "team": {"org": "acme", "team": team}, "humanUnread": unread}),
            )
        };
        let named = |names: &[&str]| -> Vec<LaunchTeam> {
            names
                .iter()
                .map(|team| LaunchTeam {
                    org: "acme".into(),
                    team: (*team).into(),
                })
                .collect()
        };
        let before = vec![row("web", 1), row("ops", 0), row("old", 2)];
        assert!(changed_count_teams(&before, &before).is_empty());
        // `web` changed, `old` retired and `new` arrived; `ops` didn't move.
        let after = vec![row("web", 2), row("ops", 0), row("new", 0)];
        assert_eq!(
            changed_count_teams(&before, &after),
            named(&["web", "new", "old"])
        );
    }

    /// Fields computed while a notice was held read `pending` once the hold lifts: only
    /// the row's current `held` makes it read `held`.
    #[test]
    fn a_stored_held_notice_reads_pending_once_its_hold_lifts() {
        use crate::mcp::session_list::{with_held, HeldNotice, MailNotice};
        let state = crate::commands::dashboard_launch::DashboardLaunchState::new(3);
        state.register("held", "s-held", Some("codesense"));
        let rows = state
            .snapshot()
            .into_iter()
            .map(|e| crate::commands::dashboard_launch::session_row(e, true))
            .collect();
        let mut rows =
            crate::mcp::session_list::session_list_rows_with_tabs(rows, |_| None, None, |_| None);
        let mut projection = InboxProjection::default();
        projection.session_fields.insert(
            "held".into(),
            serde_json::json!({"unread": 1, "mailNotice": "held"}),
        );
        with_held(&mut rows, |_| {
            Some(HeldNotice {
                gate: "tools".into(),
                since_ms: 1,
            })
        });
        projection.join(&mut rows);
        assert_eq!(rows[0].mail_notice, Some(MailNotice::Held));
        with_held(&mut rows, |_| None);
        projection.join(&mut rows);
        assert_eq!(rows[0].mail_notice, Some(MailNotice::Pending));
        assert_eq!(rows[0].held, None);
    }
}
