// SPDX-License-Identifier: MIT
//! The pin list of an agent thread. A thread is keyed by the saved agent and the story
//! its session was launched with, so every session of that agent on that story names
//! the same list. A pin is a message of this store; message ids are per store, so the
//! store a pin lives in is the team half of its key. A pin whose message is archived or
//! withdrawn stays in the table but drops out of [`pins_list`], and returns if the
//! message is restored. A thread shows at most [`PIN_CAP`] pins; each may carry a
//! [`PinPreview`], the headline its view shows while folded. A pin may instead hold a tile
//! (a file, a doc, a dashboard: [`PinnedTile`]); its id is the negative [`tile_pin_id`] of
//! the tile's key, so every verb that takes a message id takes a tile pin's too, and the
//! cap counts both kinds.

use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};

use super::sqlite::{write_audit_public, WvValidation, WvWriteResult};
use super::store::WeftStore;

const PINS: &str = "wv_pins";

/// The most pins a thread shows (design pick 6). Pinning past it is refused.
pub const PIN_CAP: usize = 3;

/// The largest preview, as stored JSON.
const PREVIEW_MAX_BYTES: usize = 4096;

/// The most characters of a pinned message's text that its pin carries.
pub const PINNED_TEXT_MAX_CHARS: usize = 2000;

/// The thread a pin list belongs to: the saved agent id (without a revision) and the story id (empty when the
/// session was launched with no story).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadKey {
    pub agent_id: String,
    pub story_id: String,
}

/// The saved agent an agent id or launch stamp names: the id before `@` (a new revision of it
/// continues its threads), trimmed. The one rule for a thread's agent: [`ThreadKey::new`], the
/// session record's thread and the registry's thread all key by it.
pub fn saved_agent(agent: &str) -> &str {
    str::trim(Option::unwrap_or(Iterator::next(&mut str::split(agent, '@')), agent))
}

impl ThreadKey {
    /// A thread is a saved agent and a story; no story is `""`, one thread per saved agent
    /// whose sessions are the ones the roster lists (the thread read's rule).
    pub fn new(agent_id: &str, story_id: Option<&str>) -> WvWriteResult<Self> {
        let agent_id = saved_agent(agent_id);
        if str::is_empty(agent_id) {
            return Err(invalid("a pin thread needs a saved agent id"));
        }
        Ok(Self {
            agent_id: agent_id.to_owned(),
            story_id: story_id.map(str::trim).unwrap_or_default().to_owned(),
        })
    }
}

/// How a pinned view is doing, as its status dot shows it.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, schemars::JsonSchema,
)]
#[serde(rename_all = "kebab-case")]
pub enum PinStatus {
    OnTrack,
    Running,
    NeedsYou,
    NotUpdating,
}

/// One part of a [`PinChart::Stack`].
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
pub struct PinStackPart {
    pub label: String,
    pub value: f64,
}

/// The small chart of a preview. `label` says what it shows in words, for a screen
/// reader and for a pane too small to draw it.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PinChart {
    /// One segment per item, each with its status (ACs traced, review rounds).
    Segments {
        segments: Vec<PinStatus>,
        label: String,
    },
    /// A share done, 0 to 100 (test files run).
    Progress { percent: f64, label: String },
    /// Parts of a whole by size (stories by stage, spend by runtime).
    Stack {
        parts: Vec<PinStackPart>,
        label: String,
    },
}

/// What a folded pin shows of its view: a short name, a headline value and unit, a
/// status, a small chart and its key lines. Every field is optional.
#[derive(
    Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize, schemars::JsonSchema,
)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PinPreview {
    /// A few words for the line of chips ("QA", "Review").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short_name: Option<String>,
    /// The headline value ("5 of 5", "0H 0M 0L", "$20.70").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// What the value counts ("ACs traced").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<PinStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chart: Option<PinChart>,
    /// Up to three key lines, most important first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lines: Vec<String>,
}

impl PinPreview {
    /// Refuse a preview too large to fold into a pin, naming the field.
    pub fn check(&self) -> Result<(), String> {
        fn text(name: &str, value: Option<&str>, max: usize) -> Result<(), String> {
            match value {
                Some(v) if v.chars().count() > max => {
                    Err(format!("preview {name} is longer than {max} characters"))
                }
                _ => Ok(()),
            }
        }
        text("shortName", self.short_name.as_deref(), 24)?;
        text("value", self.value.as_deref(), 32)?;
        text("unit", self.unit.as_deref(), 64)?;
        if self.lines.len() > 3 {
            return Err("a preview has at most 3 lines".into());
        }
        for line in &self.lines {
            text("line", Some(line), 160)?;
        }
        let Some(chart) = &self.chart else {
            return Ok(());
        };
        let (count, label) = match chart {
            PinChart::Segments { segments, label } => (Some((segments.len(), 24)), label),
            PinChart::Progress { percent, label } => {
                if !(0.0..=100.0).contains(percent) {
                    return Err("a progress chart's percent is 0 to 100".into());
                }
                (None, label)
            }
            PinChart::Stack { parts, label } => {
                for part in parts {
                    text("chart part label", Some(&part.label), 32)?;
                    if !part.value.is_finite() || part.value < 0.0 {
                        return Err("a stack chart part's value is a number 0 or more".into());
                    }
                }
                (Some((parts.len(), 8)), label)
            }
        };
        text("chart label", Some(label), 160)?;
        match count {
            Some((n, max)) if n == 0 || n > max => Err(format!("a chart has 1 to {max} parts")),
            _ => Ok(()),
        }
    }

    /// The preview as stored, once [`Self::check`] passes and it fits the store.
    fn stored(&self) -> WvWriteResult<String> {
        self.check().map_err(|e| invalid(&e))?;
        let json = serde_json::to_string(self).map_err(|e| invalid(&e.to_string()))?;
        if json.len() > PREVIEW_MAX_BYTES {
            return Err(invalid(&format!(
                "a preview is at most {PREVIEW_MAX_BYTES} bytes as JSON"
            )));
        }
        Ok(json)
    }
}

/// One live pin of a thread, in its place in the list: a message's, or a tile's.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    /// The pinned message's id; a tile pin's is its key's [`tile_pin_id`].
    pub message_id: i64,
    pub position: u32,
    pub pinned_by: String,
    pub pinned_at_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<PinPreview>,
    /// When the preview was last sent, so a pin that stops updating can say since when.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_at_ms: Option<i64>,
    /// What its message says, so every seat of the thread names the pin the same way,
    /// whether or not the message is in that seat's own mail. Absent on a tile pin.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<PinnedMessage>,
    /// The tile a tile pin opens. Absent on a message pin.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tile: Option<PinnedTile>,
}

/// A pinned tile: its tile key (the ref `tile_open` takes), and the name and kind its face
/// shows, read from the key.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedTile {
    pub key: String,
    pub name: String,
    pub kind: String,
}

/// The longest tile key a pin holds.
const TILE_KEY_MAX: usize = 1024;

impl PinnedTile {
    /// The tile `key` names, its face read from the key: the kind is the part before the
    /// first `:`, the name the key's last path segment. Refuses a blank or overlong key, or
    /// one with no kind.
    pub fn from_key(key: &str) -> Result<Self, String> {
        let key = key.trim();
        if key.is_empty() {
            return Err("a tile pin needs a tile key".into());
        }
        if key.len() > TILE_KEY_MAX {
            return Err(format!("a tile key is at most {TILE_KEY_MAX} bytes"));
        }
        let Some((kind, rest)) = key.split_once(':') else {
            return Err(format!(
                "{key:?} is not a tile key, such as doc:<org>:<team>/<path>"
            ));
        };
        if kind.is_empty() || rest.is_empty() {
            return Err(format!(
                "{key:?} is not a tile key, such as doc:<org>:<team>/<path>"
            ));
        }
        let name = rest
            .trim_end_matches('/')
            .rsplit(['/', ':'])
            .next()
            .filter(|n| !n.is_empty())
            .unwrap_or(rest);
        Ok(Self {
            key: key.to_owned(),
            name: name.to_owned(),
            kind: kind.to_owned(),
        })
    }
}

/// The pin id of the tile `key`: negative, so it never meets a message id, and the same for
/// the same key every time (FNV-1a), so a tile pins once per thread and unpins by its key.
pub fn tile_pin_id(key: &str) -> i64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.trim().bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    -((hash >> 1) as i64) - 1
}

/// A pinned message as its pin names it: who sent it and when, how it renders, the sender's
/// one-line summary and the first [`PINNED_TEXT_MAX_CHARS`] characters of its text.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedMessage {
    pub from: String,
    pub created_at_ms: i64,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

/// What a pin or unpin call did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PinOutcome {
    Pinned,
    Unpinned,
    /// The pin was already there and its preview was replaced.
    Updated,
    /// The pin was already there (a pin) or already gone (an unpin).
    Unchanged,
    /// An unpinned pin came back as it was (see [`pin_restore`]).
    Restored,
    /// A new pin took a pin's place in one step (see [`pin_replace`]).
    Replaced,
}

fn invalid(msg: &str) -> super::sqlite::WvWriteError {
    WvValidation(msg.to_string()).into()
}

/// A pin row is live while its message is: a tile pin always is.
const LIVE: &str = "(p.tile IS NOT NULL OR EXISTS (SELECT 1 FROM wv_inbox m \
                    WHERE m.id = p.message_id AND m.archived_at IS NULL \
                    AND m.withdrawn_at IS NULL))";

/// The thread's pinned message ids in list order: the shown ones (live, at most
/// [`PIN_CAP`]) first, then the rest: live past the cap (a restore can bring one back
/// over it) and those whose message is archived or withdrawn, kept so a restore brings
/// them back in place.
fn ordered(tx: &Transaction, thread: &ThreadKey) -> WvWriteResult<(Vec<i64>, Vec<i64>)> {
    let mut stmt = tx.prepare_cached(&format!(
        "SELECT p.message_id, {LIVE} FROM wv_pins p \
         WHERE p.agent_id = ?1 AND p.story_id = ?2 AND p.removed_at IS NULL \
         ORDER BY p.position, p.id"
    ))?;
    let rows = stmt
        .query_map(params![thread.agent_id, thread.story_id], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let (live, gone): (Vec<_>, Vec<_>) = rows.into_iter().partition(|(_, live)| *live);
    let mut shown: Vec<i64> = live.into_iter().map(|(id, _)| id).collect();
    let mut rest = shown.split_off(shown.len().min(PIN_CAP));
    rest.extend(gone.into_iter().map(|(id, _)| id));
    Ok((shown, rest))
}

/// Number the thread's pins 0.. in `order`, auditing each row whose place moved.
fn renumber(tx: &Transaction, thread: &ThreadKey, order: &[i64]) -> WvWriteResult<()> {
    for (position, message_id) in order.iter().enumerate() {
        let row: Option<(i64, i64)> = tx
            .query_row(
                "SELECT id, position FROM wv_pins \
                 WHERE agent_id = ?1 AND story_id = ?2 AND message_id = ?3",
                params![thread.agent_id, thread.story_id, message_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if let Some((id, old)) = row {
            if old != position as i64 {
                tx.execute(
                    "UPDATE wv_pins SET position = ?2 WHERE id = ?1",
                    params![id, position as i64],
                )?;
                write_audit_public(tx, PINS, "mutate", id)?;
            }
        }
    }
    Ok(())
}

/// Pin message `message_id` into `thread` at `position` among its live pins (the end
/// when omitted or past it), with an optional `preview`. Refuses a message this store
/// does not hold or that is archived or withdrawn, and a pin past [`PIN_CAP`]. Pinning
/// a message already pinned leaves it where it is, replacing its preview when one is
/// given.
pub fn pin_add(
    store: &WeftStore,
    thread: &ThreadKey,
    message_id: i64,
    pinned_by: &str,
    position: Option<u32>,
    preview: Option<&PinPreview>,
) -> WvWriteResult<PinOutcome> {
    add(
        store, thread, message_id, None, pinned_by, position, preview,
    )
}

/// Pin `tile` into `thread` as [`pin_add`] pins a message: at `position`, with an optional
/// `preview`, within [`PIN_CAP`] counted across both kinds. Pinning a tile already pinned
/// leaves it where it is, replacing its preview when one is given. Its pin id is
/// [`tile_pin_id`] of its key.
pub fn pin_add_tile(
    store: &WeftStore,
    thread: &ThreadKey,
    tile: &PinnedTile,
    pinned_by: &str,
    position: Option<u32>,
    preview: Option<&PinPreview>,
) -> WvWriteResult<PinOutcome> {
    let id = tile_pin_id(&tile.key);
    add(store, thread, id, Some(tile), pinned_by, position, preview)
}

fn add(
    store: &WeftStore,
    thread: &ThreadKey,
    message_id: i64,
    tile: Option<&PinnedTile>,
    pinned_by: &str,
    position: Option<u32>,
    preview: Option<&PinPreview>,
) -> WvWriteResult<PinOutcome> {
    let pinned_by = pinned_by.trim();
    if str::is_empty(pinned_by) {
        return Err(invalid("pinned_by is blank"));
    }
    let preview = preview.map(PinPreview::stored).transpose()?;
    let tile = tile
        .map(|t| serde_json::to_string(t).map_err(|e| invalid(&e.to_string())))
        .transpose()?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut conn = WeftStore::conn(store)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let live = tile.is_some()
        || tx
            .query_row(
                "SELECT 1 FROM wv_inbox WHERE id = ?1 AND archived_at IS NULL \
                 AND withdrawn_at IS NULL",
                params![message_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
    if !live {
        return Err(invalid(&format!("no message {message_id}")));
    }
    let (mut order, gone) = ordered(&tx, thread)?;
    if order.contains(&message_id) {
        let Some(preview) = preview else {
            return Ok(PinOutcome::Unchanged);
        };
        let id: i64 = tx.query_row(
            "SELECT id FROM wv_pins WHERE agent_id = ?1 AND story_id = ?2 AND message_id = ?3",
            params![thread.agent_id, thread.story_id, message_id],
            |r| r.get(0),
        )?;
        tx.execute(
            "UPDATE wv_pins SET preview = ?2, preview_at = ?3 WHERE id = ?1",
            params![id, preview, now],
        )?;
        write_audit_public(&tx, PINS, "mutate", id)?;
        rusqlite::Transaction::commit(tx)?;
        return Ok(PinOutcome::Updated);
    }
    if order.len() >= PIN_CAP {
        return Err(invalid(&format!(
            "a thread holds at most {PIN_CAP} pins; unpin one first"
        )));
    }
    let preview_at = preview.as_ref().map(|_| now);
    // A message unpinned earlier keeps its row (for a restore); pinning it again is a new
    // pin, so the row starts over.
    tx.execute(
        "DELETE FROM wv_pins WHERE agent_id = ?1 AND story_id = ?2 AND message_id = ?3 \
         AND removed_at IS NOT NULL",
        params![thread.agent_id, thread.story_id, message_id],
    )?;
    tx.execute(
        "INSERT INTO wv_pins \
         (agent_id, story_id, message_id, position, pinned_by, created_at, preview, preview_at, \
         tile) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            thread.agent_id,
            thread.story_id,
            message_id,
            -1,
            pinned_by,
            now,
            preview,
            preview_at,
            tile
        ],
    )?;
    write_audit_public(&tx, PINS, "append", tx.last_insert_rowid())?;
    let at = position.map_or(order.len(), |p| (p as usize).min(order.len()));
    order.insert(at, message_id);
    order.extend(gone);
    renumber(&tx, thread, &order)?;
    rusqlite::Transaction::commit(tx)?;
    Ok(PinOutcome::Pinned)
}

/// Unpin message `message_id` from `thread`; the pins after it move up. The pin is
/// removed softly: its row keeps who pinned it, when, its preview and its place, so
/// [`pin_restore`] can bring it back as it was.
pub fn pin_remove(
    store: &WeftStore,
    thread: &ThreadKey,
    message_id: i64,
) -> WvWriteResult<PinOutcome> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut conn = WeftStore::conn(store)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let id: Option<i64> = tx
        .query_row(
            "SELECT id FROM wv_pins WHERE agent_id = ?1 AND story_id = ?2 AND message_id = ?3 \
             AND removed_at IS NULL",
            params![thread.agent_id, thread.story_id, message_id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(id) = id else {
        return Ok(PinOutcome::Unchanged);
    };
    tx.execute(
        "UPDATE wv_pins SET removed_at = ?2 WHERE id = ?1",
        params![id, now],
    )?;
    write_audit_public(&tx, PINS, "mutate", id)?;
    let (mut order, gone) = ordered(&tx, thread)?;
    order.extend(gone);
    renumber(&tx, thread, &order)?;
    rusqlite::Transaction::commit(tx)?;
    Ok(PinOutcome::Unpinned)
}

/// Pin message `message_id` into `thread` in place of the shown pin `replaces`, in one
/// step: `replaces` is unpinned softly (so [`pin_restore_replacing`] can bring it back as
/// it was) and the new pin takes its place, so nothing else moves. It works at
/// [`PIN_CAP`], since the list's length doesn't change. Refused, changing nothing, when
/// `replaces` is no longer a shown pin (the list moved on), when the message is already
/// pinned, unknown, archived or withdrawn, or when `pinned_by` is blank.
pub fn pin_replace(
    store: &WeftStore,
    thread: &ThreadKey,
    message_id: i64,
    replaces: i64,
    pinned_by: &str,
) -> WvWriteResult<PinOutcome> {
    let pinned_by = pinned_by.trim();
    if str::is_empty(pinned_by) {
        return Err(invalid("pinned_by is blank"));
    }
    let now = chrono::Utc::now().timestamp_millis();
    let mut conn = WeftStore::conn(store)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let live = tx
        .query_row(
            "SELECT 1 FROM wv_inbox WHERE id = ?1 AND archived_at IS NULL AND withdrawn_at IS NULL",
            params![message_id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !live {
        return Err(invalid(&format!("no message {message_id}")));
    }
    let (mut order, gone) = ordered(&tx, thread)?;
    // Any live pin row counts, shown or kept past the cap (a message that left and came back).
    if order.contains(&message_id) || gone.contains(&message_id) {
        return Err(invalid(&format!("message {message_id} is already pinned")));
    }
    let Some(at) = Iterator::position(&mut order.iter(), |id| *id == replaces) else {
        return Err(invalid(&format!(
            "message {replaces} is no longer pinned here; the list changed"
        )));
    };
    let old: i64 = tx.query_row(
        "SELECT id FROM wv_pins WHERE agent_id = ?1 AND story_id = ?2 AND message_id = ?3",
        params![thread.agent_id, thread.story_id, replaces],
        |r| r.get(0),
    )?;
    rusqlite::Connection::execute(
        &tx,
        "UPDATE wv_pins SET removed_at = ?2 WHERE id = ?1",
        params![old, now],
    )?;
    write_audit_public(&tx, PINS, "mutate", old)?;
    // A message unpinned earlier keeps its row (for a restore); pinning it again is a new
    // pin, so the row starts over.
    rusqlite::Connection::execute(
        &tx,
        "DELETE FROM wv_pins WHERE agent_id = ?1 AND story_id = ?2 AND message_id = ?3 \
         AND removed_at IS NOT NULL",
        params![thread.agent_id, thread.story_id, message_id],
    )?;
    rusqlite::Connection::execute(
        &tx,
        "INSERT INTO wv_pins \
         (agent_id, story_id, message_id, position, pinned_by, created_at, preview, preview_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL)",
        params![
            thread.agent_id,
            thread.story_id,
            message_id,
            at as i64,
            pinned_by,
            now
        ],
    )?;
    write_audit_public(&tx, PINS, "append", tx.last_insert_rowid())?;
    order[at] = message_id;
    order.extend(gone);
    renumber(&tx, thread, &order)?;
    rusqlite::Transaction::commit(tx)?;
    Ok(PinOutcome::Replaced)
}

/// Bring back message `message_id`'s unpinned pin in `thread` as it was: who pinned it,
/// when, its preview, and its place in the list (the end when the list is shorter now).
/// The Undo of an unpin. A pin that is live is `Unchanged`; a message never pinned here,
/// one archived or withdrawn since, or a list at [`PIN_CAP`] is refused.
pub fn pin_restore(
    store: &WeftStore,
    thread: &ThreadKey,
    message_id: i64,
) -> WvWriteResult<PinOutcome> {
    restore(store, thread, message_id, None)
}

/// The Undo of [`pin_replace`], in one step: the pin `replacing` (the one that took
/// `message_id`'s place) is unpinned, and `message_id`'s pin comes back as it was, in its
/// place. When `replacing` has already gone, only the restore happens. Refused, changing
/// nothing, as [`pin_restore`] is, including when the list has no room for it.
pub fn pin_restore_replacing(
    store: &WeftStore,
    thread: &ThreadKey,
    message_id: i64,
    replacing: i64,
) -> WvWriteResult<PinOutcome> {
    restore(store, thread, message_id, Some(replacing))
}

fn restore(
    store: &WeftStore,
    thread: &ThreadKey,
    message_id: i64,
    replacing: Option<i64>,
) -> WvWriteResult<PinOutcome> {
    let mut conn = WeftStore::conn(store)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let row: Option<(i64, i64, Option<i64>, bool)> = tx
        .query_row(
            &format!(
                "SELECT p.id, p.position, p.removed_at, {LIVE} FROM wv_pins p \
                 WHERE p.agent_id = ?1 AND p.story_id = ?2 AND p.message_id = ?3"
            ),
            params![thread.agent_id, thread.story_id, message_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((id, place, removed_at, live)) = row else {
        return Err(invalid(&format!(
            "message {message_id} has no pin to restore"
        )));
    };
    if Option::is_none(&removed_at) {
        return Ok(PinOutcome::Unchanged);
    }
    if !live {
        return Err(invalid(&format!("no message {message_id}")));
    }
    // The pin that took this one's place goes first, in the same step, if it is still there.
    if let Some(replacing) = replacing {
        let now = chrono::Utc::now().timestamp_millis();
        let new: Option<i64> = tx
            .query_row(
                "SELECT id FROM wv_pins WHERE agent_id = ?1 AND story_id = ?2 \
                 AND message_id = ?3 AND removed_at IS NULL",
                params![thread.agent_id, thread.story_id, replacing],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(new) = new {
            rusqlite::Connection::execute(
                &tx,
                "UPDATE wv_pins SET removed_at = ?2 WHERE id = ?1",
                params![new, now],
            )?;
            write_audit_public(&tx, PINS, "mutate", new)?;
        }
    }
    let (mut order, gone) = ordered(&tx, thread)?;
    if order.len() >= PIN_CAP {
        return Err(invalid(&format!(
            "a thread holds at most {PIN_CAP} pins; unpin one first"
        )));
    }
    rusqlite::Connection::execute(
        &tx,
        "UPDATE wv_pins SET removed_at = NULL WHERE id = ?1",
        params![id],
    )?;
    write_audit_public(&tx, PINS, "mutate", id)?;
    let at = usize::try_from(place).unwrap_or(0).min(order.len());
    order.insert(at, message_id);
    order.extend(gone);
    renumber(&tx, thread, &order)?;
    rusqlite::Transaction::commit(tx)?;
    Ok(PinOutcome::Restored)
}

/// Put `thread`'s shown pins in `message_ids` order. The ids must be exactly the pins
/// [`pins_list`] returns, each once. True when the order changed: asking for the order it
/// already has writes nothing.
pub fn pins_reorder(
    store: &WeftStore,
    thread: &ThreadKey,
    message_ids: &[i64],
) -> WvWriteResult<bool> {
    let mut conn = WeftStore::conn(store)?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (live, gone) = ordered(&tx, thread)?;
    let mut asked = message_ids.to_vec();
    asked.sort_unstable();
    let mut held = live.clone();
    held.sort_unstable();
    if asked != held {
        return Err(invalid(
            "messageIds must list every pinned message of the thread exactly once",
        ));
    }
    if message_ids == &live[..] {
        return Ok(false);
    }
    let mut order = message_ids.to_vec();
    order.extend(gone);
    renumber(&tx, thread, &order)?;
    rusqlite::Transaction::commit(tx)?;
    Ok(true)
}

/// `thread`'s shown pins (live, at most [`PIN_CAP`]) in list order, numbered from 0, each
/// with what its message says.
pub fn pins_list(store: &WeftStore, thread: &ThreadKey) -> WvWriteResult<Vec<Pin>> {
    let conn = WeftStore::conn(store)?;
    let mut stmt = conn.prepare_cached(
        "SELECT p.message_id, p.pinned_by, p.created_at, p.preview, p.preview_at, \
         m.sender, m.created_at, substr(m.text, 1, ?4), m.content_type, m.summary, p.tile \
         FROM wv_pins p LEFT JOIN wv_inbox m ON m.id = p.message_id AND p.tile IS NULL \
         WHERE p.agent_id = ?1 AND p.story_id = ?2 AND p.removed_at IS NULL \
         AND (p.tile IS NOT NULL \
         OR (m.id IS NOT NULL AND m.archived_at IS NULL AND m.withdrawn_at IS NULL)) \
         ORDER BY p.position, p.id LIMIT ?3",
    )?;
    let rows = stmt
        .query_map(
            params![
                thread.agent_id,
                thread.story_id,
                PIN_CAP as i64,
                PINNED_TEXT_MAX_CHARS as i64
            ],
            |r| {
                let tile = r
                    .get::<_, Option<String>>(10)?
                    .and_then(|json| serde_json::from_str::<PinnedTile>(&json).ok());
                let message = match tile {
                    Some(_) => None,
                    None => Some(PinnedMessage {
                        from: r.get(5)?,
                        created_at_ms: r.get(6)?,
                        text: r.get(7)?,
                        content_type: r.get(8)?,
                        summary: r.get(9)?,
                    }),
                };
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                    message,
                    tile,
                ))
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .enumerate()
        .map(
            |(
                position,
                (message_id, pinned_by, pinned_at_ms, preview, preview_at_ms, message, tile),
            )| {
                Pin {
                    message_id,
                    position: position as u32,
                    pinned_by,
                    pinned_at_ms,
                    preview: preview.and_then(|json| Result::ok(serde_json::from_str(&json))),
                    preview_at_ms,
                    message,
                    tile,
                }
            },
        )
        .collect())
}

/// The threads that pin any of `message_ids`, so a change to those messages can
/// refresh their lists.
pub fn pin_threads_for(store: &WeftStore, message_ids: &[i64]) -> WvWriteResult<Vec<ThreadKey>> {
    const CHUNK: usize = 500;
    let conn = WeftStore::conn(store)?;
    let mut found = std::collections::BTreeSet::new();
    for ids in message_ids.chunks(CHUNK) {
        let marks = vec!["?"; ids.len()].join(",");
        let mut stmt = rusqlite::Connection::prepare(
            &conn,
            &format!(
                "SELECT DISTINCT agent_id, story_id FROM wv_pins WHERE message_id IN ({marks})"
            ),
        )?;
        let rows = stmt.query_map(rusqlite::params_from_iter(ids), |r| {
            Ok(ThreadKey {
                agent_id: r.get(0)?,
                story_id: r.get(1)?,
            })
        })?;
        for row in rows {
            found.insert(row?);
        }
    }
    Ok(found.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::weft::inbox::{inbox_insert, inbox_mark_archived_many, inbox_unarchive_many};

    fn open_temp() -> (tempfile::TempDir, WeftStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = WeftStore::open(dir.path().join("weft.sqlite3")).unwrap();
        (dir, store)
    }

    fn message(store: &WeftStore) -> i64 {
        inbox_insert(
            store, "agent-a", "human", "a view", None, None, None, None, None,
        )
        .unwrap()
    }

    fn thread(story: Option<&str>) -> ThreadKey {
        ThreadKey::new("team/claude-dev", story).unwrap()
    }

    fn ids(store: &WeftStore, thread: &ThreadKey) -> Vec<i64> {
        pins_list(store, thread)
            .unwrap()
            .iter()
            .map(|p| p.message_id)
            .collect()
    }

    fn tile(key: &str) -> PinnedTile {
        PinnedTile::from_key(key).unwrap()
    }

    #[test]
    fn a_tile_key_reads_as_its_face_and_a_stable_negative_id() {
        assert_eq!(
            tile(" doc:acme:core/reports/q3.xlsx "),
            PinnedTile {
                key: "doc:acme:core/reports/q3.xlsx".into(),
                name: "q3.xlsx".into(),
                kind: "doc".into(),
            }
        );
        assert_eq!(tile("dashboard:team:acme:core/spend").name, "spend");
        assert_eq!(tile("story-page:DEMO-1").name, "DEMO-1");
        for bad in ["", "  ", "plain", ":x", "doc:"] {
            assert!(PinnedTile::from_key(bad).is_err(), "{bad:?}");
        }
        let id = tile_pin_id("doc:acme:core/a.md");
        assert!(id < 0);
        assert_eq!(id, tile_pin_id(" doc:acme:core/a.md"));
        assert_ne!(id, tile_pin_id("doc:acme:core/b.md"));
    }

    #[test]
    fn tile_pins_share_the_list_and_cap_with_message_pins_and_never_drop_out() {
        let (_d, store) = open_temp();
        let t = thread(Some("DEMO-1"));
        let (a, b) = (message(&store), message(&store));
        let sheet = tile("doc:acme:core/q3.xlsx");
        pin_add(&store, &t, a, "agent", None, None).unwrap();
        assert_eq!(
            pin_add_tile(&store, &t, &sheet, "agent", Some(0), None).unwrap(),
            PinOutcome::Pinned
        );
        assert_eq!(
            pin_add_tile(&store, &t, &sheet, "agent", None, None).unwrap(),
            PinOutcome::Unchanged
        );
        let sheet_id = tile_pin_id(&sheet.key);
        assert_eq!(ids(&store, &t), vec![sheet_id, a]);
        let listed = pins_list(&store, &t).unwrap();
        assert_eq!(listed[0].tile.as_ref(), Some(&sheet));
        assert!(listed[0].message.is_none());
        assert!(listed[1].tile.is_none() && listed[1].message.is_some());
        pin_add(&store, &t, b, "agent", None, None).unwrap();
        let err = pin_add_tile(
            &store,
            &t,
            &tile("doc:acme:core/plan.md"),
            "agent",
            None,
            None,
        )
        .unwrap_err();
        assert!(err.to_string().contains("at most 3"), "{err}");
        // Unpin, restore and reorder take the tile pin's id as a message id.
        pin_remove(&store, &t, sheet_id).unwrap();
        assert_eq!(ids(&store, &t), vec![a, b]);
        assert_eq!(
            pin_restore(&store, &t, sheet_id).unwrap(),
            PinOutcome::Restored
        );
        assert!(pins_reorder(&store, &t, &[a, b, sheet_id]).unwrap());
        assert_eq!(ids(&store, &t), vec![a, b, sheet_id]);
        // Archiving every message leaves the tile pin.
        inbox_mark_archived_many(&store, &[a, b]).unwrap();
        assert_eq!(ids(&store, &t), vec![sheet_id]);
    }

    #[test]
    fn a_thread_needs_an_agent_and_defaults_its_story_to_empty() {
        assert!(ThreadKey::new(" ", Some("DEMO-1")).is_err());
        assert_eq!(ThreadKey::new("a", None).unwrap().story_id, "");
        assert_eq!(
            ThreadKey::new(" a ", Some(" DEMO-1 ")).unwrap().story_id,
            "DEMO-1"
        );
    }

    #[test]
    fn a_threads_agent_is_the_saved_agent_without_its_revision() {
        let key = |agent| ThreadKey::new(agent, Some("DEMO-1")).unwrap();
        assert_eq!(key("team/dev@3"), key("team/dev@4"));
        assert_eq!(key("team/dev@3"), key("team/dev"));
        assert_eq!(key("team/dev@3").agent_id, "team/dev");
        assert_ne!(key("team/dev@3"), key("team/qa@3"));
        assert!(ThreadKey::new("@3", None).is_err());
    }

    #[test]
    fn pins_append_insert_at_a_position_and_number_from_zero() {
        let (_d, store) = open_temp();
        let t = thread(Some("DEMO-1"));
        let (a, b, c) = (message(&store), message(&store), message(&store));
        assert_eq!(
            pin_add(&store, &t, a, "human", None, None).unwrap(),
            PinOutcome::Pinned
        );
        pin_add(&store, &t, b, "human", None, None).unwrap();
        pin_add(&store, &t, c, "human", Some(0), None).unwrap();
        assert_eq!(ids(&store, &t), vec![c, a, b]);
        let positions: Vec<u32> = pins_list(&store, &t)
            .unwrap()
            .iter()
            .map(|p| p.position)
            .collect();
        assert_eq!(positions, vec![0, 1, 2]);
        pin_remove(&store, &t, b).unwrap();
        let d = message(&store);
        pin_add(&store, &t, d, "human", Some(99), None).unwrap();
        assert_eq!(ids(&store, &t), vec![c, a, d]);
    }

    #[test]
    fn pinning_twice_is_unchanged_and_keeps_its_place() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b) = (message(&store), message(&store));
        pin_add(&store, &t, a, "human", None, None).unwrap();
        pin_add(&store, &t, b, "human", None, None).unwrap();
        assert_eq!(
            pin_add(&store, &t, a, "human", Some(5), None).unwrap(),
            PinOutcome::Unchanged
        );
        assert_eq!(ids(&store, &t), vec![a, b]);
    }

    #[test]
    fn unpin_closes_the_gap_and_a_second_unpin_is_unchanged() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b, c) = (message(&store), message(&store), message(&store));
        for id in [a, b, c] {
            pin_add(&store, &t, id, "human", None, None).unwrap();
        }
        assert_eq!(pin_remove(&store, &t, b).unwrap(), PinOutcome::Unpinned);
        assert_eq!(pin_remove(&store, &t, b).unwrap(), PinOutcome::Unchanged);
        let pins = pins_list(&store, &t).unwrap();
        assert_eq!(
            pins.iter()
                .map(|p| (p.message_id, p.position))
                .collect::<Vec<_>>(),
            vec![(a, 0), (c, 1)]
        );
    }

    fn row_times(store: &WeftStore, t: &ThreadKey, id: i64) -> (String, i64, Option<i64>) {
        let p = pins_list(store, t)
            .unwrap()
            .into_iter()
            .find(|p| p.message_id == id)
            .unwrap();
        (p.pinned_by, p.pinned_at_ms, p.preview_at_ms)
    }

    #[test]
    fn a_store_from_before_soft_unpin_migrates_forward_and_keeps_its_pins() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("weft.sqlite3");
        // The pins table as main shipped it, with one pin, and no removed_at column.
        {
            let conn = rusqlite::Connection::open(&path).unwrap();
            conn.execute_batch(
                "CREATE TABLE wv_pins (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL,
                    story_id TEXT NOT NULL DEFAULT '', message_id INTEGER NOT NULL,
                    position INTEGER NOT NULL, pinned_by TEXT NOT NULL, created_at INTEGER NOT NULL,
                    preview TEXT, preview_at INTEGER, UNIQUE (agent_id, story_id, message_id));
                 INSERT INTO wv_pins (agent_id, story_id, message_id, position, pinned_by, created_at)
                    VALUES ('team/claude-dev', '', 1, 0, 'agent-a', 7);",
            )
            .unwrap();
        }
        let store = WeftStore::open(&path).unwrap();
        let a = message(&store);
        assert_eq!(a, 1);
        let t = thread(None);
        assert_eq!(ids(&store, &t), vec![a]);
        assert_eq!(pin_remove(&store, &t, a).unwrap(), PinOutcome::Unpinned);
        assert_eq!(pin_restore(&store, &t, a).unwrap(), PinOutcome::Restored);
        assert_eq!(row_times(&store, &t, a), ("agent-a".to_string(), 7, None));
    }

    #[test]
    fn restore_brings_an_unpinned_pin_back_in_its_place_as_it_was() {
        let (_d, store) = open_temp();
        let t = thread(Some("DEMO-1"));
        let (a, b, c) = (message(&store), message(&store), message(&store));
        let preview = PinPreview {
            short_name: Some("Plan".into()),
            ..Default::default()
        };
        pin_add(&store, &t, a, "human", None, None).unwrap();
        pin_add(&store, &t, b, "agent-a", None, Some(&preview)).unwrap();
        pin_add(&store, &t, c, "human", None, None).unwrap();
        let before = row_times(&store, &t, b);
        assert_eq!(pin_remove(&store, &t, b).unwrap(), PinOutcome::Unpinned);
        assert_eq!(ids(&store, &t), vec![a, c]);
        assert_eq!(pin_restore(&store, &t, b).unwrap(), PinOutcome::Restored);
        assert_eq!(ids(&store, &t), vec![a, b, c]);
        assert_eq!(row_times(&store, &t, b), before);
        let restored = pins_list(&store, &t).unwrap().remove(1);
        assert_eq!(
            restored.preview.and_then(|p| p.short_name),
            Some("Plan".to_string())
        );
        // A pin that is live, or was never pinned, has nothing to restore.
        assert_eq!(pin_restore(&store, &t, b).unwrap(), PinOutcome::Unchanged);
        assert!(pin_restore(&store, &t, message(&store)).is_err());
    }

    #[test]
    fn restore_waits_for_room_under_the_cap_and_a_new_pin_starts_afresh() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b, c, d) = (
            message(&store),
            message(&store),
            message(&store),
            message(&store),
        );
        for id in [a, b, c] {
            pin_add(&store, &t, id, "agent-a", None, None).unwrap();
        }
        pin_remove(&store, &t, a).unwrap();
        pin_add(&store, &t, d, "human", None, None).unwrap();
        assert!(pin_restore(&store, &t, a).is_err(), "three are pinned");
        assert_eq!(ids(&store, &t), vec![b, c, d]);
        // Pinning a removed message again is a new pin: by whoever pins it, now, at the end.
        pin_remove(&store, &t, d).unwrap();
        assert_eq!(
            pin_add(&store, &t, a, "human", None, None).unwrap(),
            PinOutcome::Pinned
        );
        assert_eq!(ids(&store, &t), vec![b, c, a]);
        assert_eq!(row_times(&store, &t, a).0, "human");
        assert_eq!(pin_remove(&store, &t, a).unwrap(), PinOutcome::Unpinned);
        assert_eq!(pin_remove(&store, &t, a).unwrap(), PinOutcome::Unchanged);
        assert_eq!(pin_threads_for(&store, &[a]).unwrap(), vec![t.clone()]);
    }

    fn full_thread(store: &WeftStore, t: &ThreadKey) -> (i64, i64, i64) {
        let (a, b, c) = (message(store), message(store), message(store));
        let preview = PinPreview {
            short_name: Some("Tests".into()),
            ..Default::default()
        };
        pin_add(store, t, a, "agent-a", None, None).unwrap();
        pin_add(store, t, b, "agent-a", None, Some(&preview)).unwrap();
        pin_add(store, t, c, "human", None, None).unwrap();
        (a, b, c)
    }

    #[test]
    fn replace_takes_the_old_pins_place_at_the_cap_and_undo_puts_both_back_as_they_were() {
        let (_d, store) = open_temp();
        let t = thread(Some("DEMO-1"));
        let (a, b, c) = full_thread(&store, &t);
        let before = row_times(&store, &t, b);
        let d = message(&store);
        assert_eq!(
            pin_replace(&store, &t, d, b, "human").unwrap(),
            PinOutcome::Replaced
        );
        // The new pin is in the old one's place; nothing else moved, and the list stays full.
        assert_eq!(ids(&store, &t), vec![a, d, c]);
        assert_eq!(row_times(&store, &t, d).0, "human");
        // One Undo: the new pin goes and the old one comes back as it was, in its place.
        assert_eq!(
            pin_restore_replacing(&store, &t, b, d).unwrap(),
            PinOutcome::Restored
        );
        assert_eq!(ids(&store, &t), vec![a, b, c]);
        assert_eq!(row_times(&store, &t, b), before);
        let restored = pins_list(&store, &t).unwrap().remove(1);
        assert_eq!(
            restored.preview.and_then(|p| p.short_name),
            Some("Tests".to_string())
        );
    }

    #[test]
    fn replace_is_refused_and_changes_nothing_when_the_list_moved_on() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b, c) = full_thread(&store, &t);
        let d = message(&store);
        // The pin the person chose left before the swap: refused, nothing changed.
        pin_remove(&store, &t, b).unwrap();
        assert!(pin_replace(&store, &t, d, b, "human").is_err());
        assert_eq!(ids(&store, &t), vec![a, c]);
        // A message already pinned is never pinned twice, and the one it would replace stays.
        assert!(pin_replace(&store, &t, c, a, "human").is_err());
        assert_eq!(ids(&store, &t), vec![a, c]);
        // An unknown message, and a blank pinner, are refused too.
        assert!(pin_replace(&store, &t, 9_999, a, "human").is_err());
        assert!(pin_replace(&store, &t, d, a, " ").is_err());
        assert_eq!(ids(&store, &t), vec![a, c]);
    }

    #[test]
    fn replace_with_a_message_pinned_past_the_cap_is_refused_in_words_not_by_the_table() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b, c) = full_thread(&store, &t);
        // a leaves (archived), d takes the free place, then a comes back: four live pins, a
        // past the cap.
        inbox_mark_archived_many(&store, &[a]).unwrap();
        let d = message(&store);
        pin_add(&store, &t, d, "human", None, None).unwrap();
        inbox_unarchive_many(&store, &[a], &[]).unwrap();
        assert_eq!(ids(&store, &t), vec![b, c, d]);
        match pin_replace(&store, &t, a, b, "human") {
            Err(super::super::sqlite::WvWriteError::Invalid(reason)) => {
                assert!(reason.0.contains("already pinned"), "{}", reason.0)
            }
            other => panic!("expected the worded refusal, got {other:?}"),
        }
        assert_eq!(ids(&store, &t), vec![b, c, d]);
    }

    #[test]
    fn undo_of_a_replace_restores_the_old_pin_while_there_is_room_and_never_past_the_cap() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b, c) = full_thread(&store, &t);
        let (d, e) = (message(&store), message(&store));
        pin_replace(&store, &t, d, b, "human").unwrap();
        // The agent took the new pin off and filled the list again: Undo can't fit the old
        // one back, so it is refused and the list stays as the agent left it.
        pin_remove(&store, &t, d).unwrap();
        pin_add(&store, &t, e, "agent-a", None, None).unwrap();
        assert!(pin_restore_replacing(&store, &t, b, d).is_err());
        assert_eq!(ids(&store, &t), vec![a, c, e]);
        // With room again, the old pin comes back in its place though the new one is gone.
        pin_remove(&store, &t, e).unwrap();
        assert_eq!(
            pin_restore_replacing(&store, &t, b, d).unwrap(),
            PinOutcome::Restored
        );
        assert_eq!(ids(&store, &t), vec![a, b, c]);
    }

    #[test]
    fn reorder_takes_exactly_the_live_pins() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b, c) = (message(&store), message(&store), message(&store));
        for id in [a, b, c] {
            pin_add(&store, &t, id, "human", None, None).unwrap();
        }
        assert!(pins_reorder(&store, &t, &[c, a, b]).unwrap());
        assert_eq!(ids(&store, &t), vec![c, a, b]);
        assert!(
            !pins_reorder(&store, &t, &[c, a, b]).unwrap(),
            "the order it already has is no change"
        );
        for bad in [vec![c, a], vec![c, a, b, b], vec![c, a, 999], vec![]] {
            assert!(pins_reorder(&store, &t, &bad).is_err(), "{bad:?}");
        }
        assert_eq!(ids(&store, &t), vec![c, a, b]);
    }

    #[test]
    fn threads_are_separate_by_agent_and_by_story() {
        let (_d, store) = open_temp();
        let a = message(&store);
        let story_one = thread(Some("DEMO-1"));
        let story_two = thread(Some("DEMO-2"));
        let other_agent = ThreadKey::new("team/codex-dev", Some("DEMO-1")).unwrap();
        pin_add(&store, &story_one, a, "human", None, None).unwrap();
        assert_eq!(ids(&store, &story_one), vec![a]);
        assert!(ids(&store, &story_two).is_empty());
        assert!(ids(&store, &other_agent).is_empty());
        pin_add(&store, &other_agent, a, "agent-b", None, None).unwrap();
        assert_eq!(pin_threads_for(&store, &[a]).unwrap(), {
            let mut both = vec![story_one, other_agent];
            both.sort();
            both
        });
    }

    #[test]
    fn unknown_archived_and_withdrawn_messages_are_refused() {
        let (_d, store) = open_temp();
        let t = thread(None);
        assert!(pin_add(&store, &t, 999, "human", None, None).is_err());
        let a = message(&store);
        assert!(pin_add(&store, &t, a, " ", None, None).is_err());
        inbox_mark_archived_many(&store, &[a]).unwrap();
        assert!(pin_add(&store, &t, a, "human", None, None).is_err());
        let to_agent = inbox_insert(
            &store, "human", "agent-a", "hi", None, None, None, None, None,
        )
        .unwrap();
        crate::weft::role_inbox::withdraw_message(&store, to_agent, 1).unwrap();
        assert!(pin_add(&store, &t, to_agent, "human", None, None).is_err());
    }

    #[test]
    fn an_archived_or_withdrawn_pin_drops_out_and_a_restore_brings_it_back_in_place() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b, c) = (message(&store), message(&store), message(&store));
        for id in [a, b, c] {
            pin_add(&store, &t, id, "human", None, None).unwrap();
        }
        inbox_mark_archived_many(&store, &[b]).unwrap();
        assert_eq!(ids(&store, &t), vec![a, c]);
        let positions: Vec<u32> = pins_list(&store, &t)
            .unwrap()
            .iter()
            .map(|p| p.position)
            .collect();
        assert_eq!(positions, vec![0, 1]);
        // A reorder names only the live pins; the archived one keeps its row.
        pins_reorder(&store, &t, &[c, a]).unwrap();
        inbox_unarchive_many(&store, &[b], &[]).unwrap();
        assert_eq!(ids(&store, &t), vec![c, a, b]);

        pin_remove(&store, &t, a).unwrap();
        let to_agent = inbox_insert(
            &store, "human", "agent-a", "hi", None, None, None, None, None,
        )
        .unwrap();
        pin_add(&store, &t, to_agent, "human", Some(0), None).unwrap();
        crate::weft::role_inbox::withdraw_message(&store, to_agent, 1).unwrap();
        assert_eq!(ids(&store, &t), vec![c, b]);
    }

    #[test]
    fn a_thread_shows_at_most_three_pins_and_refuses_a_fourth() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b, c, d) = (
            message(&store),
            message(&store),
            message(&store),
            message(&store),
        );
        for id in [a, b, c] {
            pin_add(&store, &t, id, "human", None, None).unwrap();
        }
        let refused = pin_add(&store, &t, d, "human", None, None).unwrap_err();
        assert!(refused.to_string().contains("at most 3 pins"), "{refused}");
        assert_eq!(ids(&store, &t), vec![a, b, c]);

        // An archived pin frees its place; restoring it puts a fourth live pin past the
        // cap, which stays hidden until a shown one goes.
        inbox_mark_archived_many(&store, &[b]).unwrap();
        pin_add(&store, &t, d, "human", None, None).unwrap();
        assert_eq!(ids(&store, &t), vec![a, c, d]);
        inbox_unarchive_many(&store, &[b], &[]).unwrap();
        assert_eq!(ids(&store, &t), vec![a, c, d]);
        assert!(pin_add(&store, &t, b, "human", None, None).is_err());
        pins_reorder(&store, &t, &[d, c, a]).unwrap();
        assert_eq!(ids(&store, &t), vec![d, c, a]);
        pin_remove(&store, &t, c).unwrap();
        assert_eq!(ids(&store, &t), vec![d, a, b]);
    }

    fn preview(value: &str) -> PinPreview {
        PinPreview {
            short_name: Some("QA".into()),
            value: Some(value.into()),
            unit: Some("ACs traced".into()),
            status: Some(PinStatus::OnTrack),
            chart: Some(PinChart::Segments {
                segments: vec![PinStatus::OnTrack, PinStatus::NeedsYou],
                label: "1 of 2 traced".into(),
            }),
            lines: vec!["Checks green on the merged head".into()],
        }
    }

    #[test]
    fn a_pin_carries_its_preview_and_a_repin_replaces_it_in_place() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let (a, b) = (message(&store), message(&store));
        pin_add(&store, &t, a, "agent-a", None, Some(&preview("1 of 2"))).unwrap();
        pin_add(&store, &t, b, "agent-a", None, None).unwrap();
        let pins = pins_list(&store, &t).unwrap();
        assert_eq!(pins[0].preview, Some(preview("1 of 2")));
        assert!(pins[0].preview_at_ms.is_some());
        assert_eq!(
            (pins[1].preview.as_ref(), pins[1].preview_at_ms),
            (None, None)
        );

        assert_eq!(
            pin_add(&store, &t, a, "agent-a", Some(1), Some(&preview("2 of 2"))).unwrap(),
            PinOutcome::Updated
        );
        assert_eq!(
            pin_add(&store, &t, a, "agent-a", None, None).unwrap(),
            PinOutcome::Unchanged
        );
        let pins = pins_list(&store, &t).unwrap();
        assert_eq!(pins[0].message_id, a);
        assert_eq!(pins[0].preview, Some(preview("2 of 2")));
    }

    #[test]
    fn a_preview_that_cannot_fold_into_a_pin_is_refused() {
        let (_d, store) = open_temp();
        let t = thread(None);
        let a = message(&store);
        let progress = |percent: f64| PinPreview {
            chart: Some(PinChart::Progress {
                percent,
                label: "files run".into(),
            }),
            ..PinPreview::default()
        };
        let bad = [
            PinPreview {
                lines: vec!["a".into(), "b".into(), "c".into(), "d".into()],
                ..PinPreview::default()
            },
            PinPreview {
                value: Some("x".repeat(33)),
                ..PinPreview::default()
            },
            progress(101.0),
            progress(f64::NAN),
            PinPreview {
                chart: Some(PinChart::Segments {
                    segments: vec![],
                    label: "none".into(),
                }),
                ..PinPreview::default()
            },
            PinPreview {
                chart: Some(PinChart::Stack {
                    parts: vec![PinStackPart {
                        label: "Claude".into(),
                        value: -1.0,
                    }],
                    label: "spend".into(),
                }),
                ..PinPreview::default()
            },
        ];
        for preview in &bad {
            assert!(
                pin_add(&store, &t, a, "human", None, Some(preview)).is_err(),
                "{preview:?}"
            );
        }
        assert!(ids(&store, &t).is_empty());
        pin_add(&store, &t, a, "human", None, Some(&progress(67.0))).unwrap();
    }

    #[test]
    fn a_preview_reads_from_camel_case_json_and_refuses_unknown_fields() {
        let preview: PinPreview = serde_json::from_value(serde_json::json!({
            "shortName": "Spend",
            "value": "$20.70",
            "status": "not-updating",
            "chart": {"kind": "stack", "label": "By runtime",
                      "parts": [{"label": "Claude", "value": 14.2}]},
            "lines": ["no budget set"],
        }))
        .unwrap();
        assert_eq!(preview.status, Some(PinStatus::NotUpdating));
        assert!(preview.check().is_ok());
        assert!(serde_json::from_value::<PinPreview>(serde_json::json!({"title": "x"})).is_err());
    }

    #[test]
    fn pins_survive_a_restart_of_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("weft.sqlite3");
        let t = thread(Some("DEMO-1"));
        let (a, b) = {
            let store = WeftStore::open(&path).unwrap();
            let (a, b) = (message(&store), message(&store));
            pin_add(&store, &t, a, "human", None, None).unwrap();
            pin_add(&store, &t, b, "agent-a", Some(0), Some(&preview("5 of 5"))).unwrap();
            (a, b)
        };
        let reopened = WeftStore::open(&path).unwrap();
        let pins = pins_list(&reopened, &t).unwrap();
        assert_eq!(
            pins.iter()
                .map(|p| (p.message_id, p.position, p.pinned_by.as_str()))
                .collect::<Vec<_>>(),
            vec![(b, 0, "agent-a"), (a, 1, "human")]
        );
        assert_eq!(pins[0].preview, Some(preview("5 of 5")));
    }
}
