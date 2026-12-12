// SPDX-License-Identifier: MIT
//! The one route for an agent's tile and group writes: [`dispatch`] runs a [`TileVerb`] over the
//! group store, as `Writer::Agent`, and answers with one [`Reply`] envelope. A person writes only
//! through `group_commit`.
//!
//! A verb names the window it lands in with a [`VerbTarget`]: `window` is a window's number,
//! `"new"`, or omitted for the window the person is looking at. [`resolve_window`] is the one
//! reader of a [`WindowChoice`], and the focused case goes through `windows::target`.
//!
//! **Embedding rule.** Every placement verb's args carry the target as a named field,
//! `target: VerbTarget`, never `#[serde(flatten)]` (serde refuses `flatten` beside
//! `deny_unknown_fields`). Those verbs are `tile_open`, `tile_move` (a tab move is a `tile_move`
//! with a tab ref) and `group_show`. `open_workspace`, whose `target` is already a string, takes a
//! top-level `window: Option<WindowChoice>` instead.
//!
//! **Adding a verb.** Implement [`TileVerb`], add its `NAME` to [`TILE_VERBS`], flip its rows in
//! the golden gesture table (`tests/fixtures/tile-gestures.json`) from pending, and register the
//! tool. The cargo half of the table check fails until all three agree.
//!
//! Lock order: the window registry's lock, released; then [`DISPATCH`]; then the store's own
//! write lock. The registry lock is never held across a store call.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use serde::de::{self, DeserializeOwned, Deserializer, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::commands::GroupFileRef;
use super::ops::KitOp;
use super::shape::SavedNode;
use super::store::{GroupStore, Placed, StoreError, StoreWrite, Writer};
use crate::windows::registry::{Locked, WindowRegistry};
use crate::windows::target::{resolve_target, FocusSource, TargetAction};

/// The refusal reasons and their text, shared with the frontend.
const REFUSALS: &str = include_str!("../../../src/shared/tiling/verb-refusals.json");

/// How many times a write is re-reduced after a person's commit raced in, past the first try
/// (the frontend layout client's `REPLAYS`).
const REPLAYS: usize = 3;

/// Serializes agent writes: one verb reads the head, reduces and writes at a time.
static DISPATCH: Mutex<()> = Mutex::new(());

/// [`DISPATCH`] held: one dispatch at a time reads the head, reduces and writes.
struct DispatchGuard {
    _lock: MutexGuard<'static, ()>,
}

impl DispatchGuard {
    fn lock() -> DispatchGuard {
        let guard = DispatchGuard {
            _lock: DISPATCH.lock().unwrap_or_else(PoisonError::into_inner),
        };
        #[cfg(test)]
        DISPATCH_HELD.with(|held| held.set(true));
        guard
    }
}

#[cfg(test)]
impl Drop for DispatchGuard {
    fn drop(&mut self) {
        DISPATCH_HELD.with(|held| held.set(false));
    }
}

#[cfg(test)]
thread_local! {
    /// True while this thread's dispatch holds [`DISPATCH`], so a test can tell its own hold
    /// from another test's.
    static DISPATCH_HELD: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// The window a verb lands in, as an agent names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowChoice {
    /// The window with this number (1 is the main window).
    Number(u32),
    /// A new window.
    New,
}

/// A window number names that window, so code outside the dispatcher can pass one without
/// reading `WindowChoice` itself.
impl From<u32> for WindowChoice {
    fn from(number: u32) -> Self {
        Self::Number(number)
    }
}

impl<'de> Deserialize<'de> for WindowChoice {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Choice;

        impl Visitor<'_> for Choice {
            type Value = WindowChoice;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a window number (1 or more) or \"new\"")
            }

            fn visit_u64<E: de::Error>(self, n: u64) -> Result<WindowChoice, E> {
                match u32::try_from(n) {
                    Ok(n) if n >= 1 => Ok(WindowChoice::Number(n)),
                    _ => Err(E::invalid_value(de::Unexpected::Unsigned(n), &self)),
                }
            }

            fn visit_i64<E: de::Error>(self, n: i64) -> Result<WindowChoice, E> {
                match u64::try_from(n) {
                    Ok(n) => self.visit_u64(n),
                    Err(_) => Err(E::invalid_value(de::Unexpected::Signed(n), &self)),
                }
            }

            fn visit_str<E: de::Error>(self, s: &str) -> Result<WindowChoice, E> {
                if s == "new" {
                    Ok(WindowChoice::New)
                } else {
                    Err(E::invalid_value(de::Unexpected::Str(s), &self))
                }
            }
        }

        deserializer.deserialize_any(Choice)
    }
}

/// Where a placement verb lands: embedded in its args as `target`. Omitted or null `window`
/// means the window the person is looking at.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VerbTarget {
    #[serde(default)]
    pub window: Option<WindowChoice>,
}

/// Why a verb did nothing, typed. Each reason's text is in the shared refusals table. The
/// permission verbs (`permission_ask_read`, `permission_answer`) share the table and the
/// [`Reply`] envelope, though they aren't tile verbs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefusalReason {
    /// No ready window has the number asked for.
    NoSuchWindow,
    /// A new window was asked for, and the app can't make one here yet.
    WindowsUnavailable,
    /// The tiles flag is off.
    FlagOff,
    /// Another window shows the workspace or group; the fix names it.
    ShownIn,
    /// The session holds no permission ask.
    NoOpenAsk,
    /// The ask id isn't the one the session holds.
    StaleAsk,
    /// The ask offers no choice of that id; the fix lists the ones it does.
    UnknownChoice,
    /// The choice holds past this ask, so only a person may pick it.
    PersonOnly,
    /// The ask is answered only in its CLI.
    CliOnly,
    /// The asker or the caller runs on another machine.
    RemoteSession,
    /// The caller is the asker or in its launch chain, or a chain can't be followed.
    OwnLaunchChain,
    /// The asker and the caller aren't in one team.
    OtherTeam,
    /// The caller runs in no tab CodeSense launched or registered.
    NoCallerTab,
    /// The asker isn't an agent launch: a person's own CLI in a tab they opened.
    NotAgentLaunch,
    /// The asking session takes no automatic input now: it is held, or over its spend cap.
    SessionHeld,
    /// An agent's input into a session that waits on a permission ask: nothing was written.
    AskOpen,
    /// The ask the asker's screen shows isn't the one its card holds, so an allow isn't typed.
    AskMismatch,
    /// The ref is from another context repo and the window hasn't pinned it; the person
    /// confirms the pin first.
    PinFirst,
}

impl RefusalReason {
    /// Every reason, in the table's order.
    pub const ALL: [RefusalReason; 18] = [
        RefusalReason::NoSuchWindow,
        RefusalReason::WindowsUnavailable,
        RefusalReason::FlagOff,
        RefusalReason::ShownIn,
        RefusalReason::NoOpenAsk,
        RefusalReason::StaleAsk,
        RefusalReason::UnknownChoice,
        RefusalReason::PersonOnly,
        RefusalReason::CliOnly,
        RefusalReason::RemoteSession,
        RefusalReason::OwnLaunchChain,
        RefusalReason::OtherTeam,
        RefusalReason::NoCallerTab,
        RefusalReason::NotAgentLaunch,
        RefusalReason::SessionHeld,
        RefusalReason::AskOpen,
        RefusalReason::AskMismatch,
        RefusalReason::PinFirst,
    ];

    /// The reason's key in the refusals table.
    pub fn table_key(self) -> &'static str {
        match self {
            RefusalReason::NoSuchWindow => "noSuchWindow",
            RefusalReason::WindowsUnavailable => "windowsUnavailable",
            RefusalReason::FlagOff => "flagOff",
            RefusalReason::ShownIn => "shownIn",
            RefusalReason::NoOpenAsk => "noOpenAsk",
            RefusalReason::StaleAsk => "staleAsk",
            RefusalReason::UnknownChoice => "unknownChoice",
            RefusalReason::PersonOnly => "personOnly",
            RefusalReason::CliOnly => "cliOnly",
            RefusalReason::RemoteSession => "remoteSession",
            RefusalReason::OwnLaunchChain => "ownLaunchChain",
            RefusalReason::OtherTeam => "otherTeam",
            RefusalReason::NoCallerTab => "noCallerTab",
            RefusalReason::NotAgentLaunch => "notAgentLaunch",
            RefusalReason::SessionHeld => "sessionHeld",
            RefusalReason::AskOpen => "askOpen",
            RefusalReason::AskMismatch => "askMismatch",
            RefusalReason::PinFirst => "pinFirst",
        }
    }

    /// The kind of [`Fix`] a refusal for this reason carries, if any: `"windows"` or
    /// `"choices"`.
    pub fn fix_kind(self) -> Option<&'static str> {
        match self {
            RefusalReason::NoSuchWindow | RefusalReason::ShownIn => Some("windows"),
            RefusalReason::UnknownChoice => Some("choices"),
            _ => None,
        }
    }

    /// The person-facing text for this reason, from the refusals table.
    pub fn refusal_text(self) -> &'static str {
        refusal_table()
            .get(RefusalReason::table_key(self))
            .map(|entry| &*entry.text)
            .unwrap_or("")
    }
}

/// One entry of the refusals table.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RefusalEntry {
    text: String,
    fix: Option<String>,
}

fn refusal_table() -> &'static BTreeMap<String, RefusalEntry> {
    static TABLE: OnceLock<BTreeMap<String, RefusalEntry>> = OnceLock::new();
    TABLE.get_or_init(|| serde_json::from_str(REFUSALS).unwrap_or_default())
}

/// What a refused verb's caller can do instead.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Fix {
    /// Send the same verb again with `confirm: true`.
    Confirm { confirm: bool },
    /// Name one of these window numbers.
    Windows { windows: Vec<u32> },
    /// Name one of these choice ids.
    Choices { choices: Vec<String> },
}

/// The one reply envelope of a tile or group verb.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Reply {
    /// The verb was written; `result` is the verb's own value.
    Ok { result: Value },
    /// The args or the ops were wrong; nothing was written.
    Validation { message: String },
    /// The verb can't run now; nothing was written.
    Refused {
        reason: RefusalReason,
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fix: Option<Fix>,
    },
    /// The verb waits for the person; nothing was written yet.
    Deferred { reason: String, message: String },
}

impl Reply {
    /// A refusal for `reason`, with its text from the table.
    pub fn refused(reason: RefusalReason, fix: Option<Fix>) -> Self {
        Reply::Refused {
            reason,
            message: RefusalReason::refusal_text(reason).to_owned(),
            fix,
        }
    }

    pub(crate) fn validation(message: impl Into<String>) -> Self {
        Reply::Validation {
            message: message.into(),
        }
    }
}

/// An agent verb that changes one group file.
pub trait TileVerb {
    /// The verb's MCP tool name.
    const NAME: &'static str;
    /// The verb's args, parsed from the tool call.
    type Args: DeserializeOwned;

    /// Where the verb lands, when it places something.
    fn target(args: &Self::Args) -> Option<&VerbTarget>;

    /// The kit ops that carry out `args` on `head` (`None` for a group that doesn't exist or
    /// was deleted) in the window labelled `window`, or the reply that refuses them. It returns
    /// at least one op, since `ok` means the store placed a write: a verb with nothing to change
    /// returns [`Reply::Validation`] with a "nothing to change" message.
    fn reduce(
        head: Option<&SavedNode>,
        args: &Self::Args,
        window: &str,
    ) -> Result<Vec<KitOp>, Reply>;

    /// The `result` of an `ok` reply, once the store placed the write.
    fn result(placed: &Placed) -> Value;
}

/// Every tile verb's name: `<Verb as TileVerb>::NAME` for each `impl TileVerb`, and no other.
pub const TILE_VERBS: &[&str] = &[];

/// The window label `choice` names, or the refusal that says why there is none. Omitted is the
/// window the person is looking at; a number must be a ready window's.
pub fn resolve_window(
    registry: &WindowRegistry,
    focus: &dyn FocusSource,
    choice: Option<WindowChoice>,
) -> Result<String, Reply> {
    match choice {
        None => {
            resolve_target(registry, TargetAction::Focused, None, focus).map_err(Reply::validation)
        }
        Some(WindowChoice::Number(number)) => {
            let ready = {
                let locked = WindowRegistry::locked(registry);
                let mut ready: Vec<(u32, String)> = Vec::new();
                for label in Locked::window_labels(&locked) {
                    if Locked::is_pending(&locked, &label) {
                        continue;
                    }
                    if let Some(n) = Locked::number_of(&locked, &label) {
                        ready.push((n, label));
                    }
                }
                ready
            };
            for (n, label) in &ready {
                if *n == number {
                    return Ok(label.clone());
                }
            }
            let mut windows: Vec<u32> = ready.iter().map(|(n, _)| *n).collect();
            windows.sort_unstable();
            Err(Reply::refused(
                RefusalReason::NoSuchWindow,
                Some(Fix::Windows { windows }),
            ))
        }
        Some(WindowChoice::New) => Err(Reply::refused(RefusalReason::WindowsUnavailable, None)),
    }
}

/// The reply that holds `ops` back for the person, if any. Nothing defers yet.
fn deferred_hook(_ops: &[KitOp]) -> Option<Reply> {
    None
}

/// Runs the verb `V` with the tool call's `raw` args on the group `file`, for the MCP session
/// `session`. `tiles` is the session's tiles flag. It parses the args, resolves the window,
/// then, under [`DISPATCH`], reads the head, reduces and writes as `Writer::Agent`. When a
/// person's commit lands between the read and the write, it reads and reduces again, up to
/// [`REPLAYS`] times. `Err` is a host error; every other outcome is a [`Reply`], and only `ok`
/// wrote anything.
pub fn dispatch<V: TileVerb>(
    store: &GroupStore,
    tiles: bool,
    registry: &WindowRegistry,
    focus: &dyn FocusSource,
    session: &str,
    file: &GroupFileRef,
    raw: Value,
) -> Result<Reply, String> {
    if !tiles {
        return Ok(Reply::refused(RefusalReason::FlagOff, None));
    }
    let args: V::Args = match serde_json::from_value(raw) {
        Ok(args) => args,
        Err(error) => return Ok(Reply::validation(format!("{}: {error}", V::NAME))),
    };
    let choice = V::target(&args).and_then(|target| target.window);
    let window = match resolve_window(registry, focus, choice) {
        Ok(label) => label,
        Err(reply) => return Ok(reply),
    };
    match agent_write(store, session, file, |head| {
        let ops = V::reduce(head, &args, &window)?;
        match deferred_hook(&ops) {
            Some(reply) => Err(reply),
            None => Ok(ops),
        }
    })? {
        Ok(placed) => Ok(Reply::Ok {
            result: V::result(&placed),
        }),
        Err(reply) => Ok(reply),
    }
}

/// Writes the ops `reduce` makes of the group `file`'s head as `Writer::Agent` for `session`,
/// under [`DISPATCH`]. When a person's commit lands between the read and the write, it reads and
/// reduces again, up to [`REPLAYS`] times. `Ok(Err(reply))` is a reply that wrote nothing: one
/// `reduce` returned, or a store refusal. `Err` is a host error.
pub fn agent_write(
    store: &GroupStore,
    session: &str,
    file: &GroupFileRef,
    mut reduce: impl FnMut(Option<&SavedNode>) -> Result<Vec<KitOp>, Reply>,
) -> Result<Result<Placed, Reply>, String> {
    let _dispatch = DispatchGuard::lock();
    for _ in 0..=REPLAYS {
        let (base_rev, head) = match GroupStore::group_head(store, &file.id) {
            Ok(Some((rev, root, _))) => (rev, root),
            Ok(None) => (0, None),
            Err(error) => return store_reply(error).map(Err),
        };
        let ops = match reduce(head.as_ref()) {
            Ok(ops) => ops,
            Err(reply) => return Ok(Err(reply)),
        };
        let write = StoreWrite {
            writer: Writer::Agent {
                session: session.to_owned(),
            },
            base_rev,
            owner: file.owner,
            ops,
        };
        match GroupStore::write(store, &file.id, write) {
            Ok(placed) => return Ok(Ok(placed)),
            Err(StoreError::Conflict { .. }) => continue,
            Err(error) => return store_reply(error).map(Err),
        }
    }
    Err(format!(
        "{}: the group kept changing, so nothing was written after {REPLAYS} replays",
        file.id
    ))
}

/// The reply for a store refusal: a bad op, tree or group is the agent's to fix, and the flag
/// off is its refusal; anything else is a host error.
fn store_reply(error: StoreError) -> Result<Reply, String> {
    match error {
        StoreError::InvalidOp(_) | StoreError::InvalidTree(_) | StoreError::NotFound => {
            Ok(Reply::validation(error.to_string()))
        }
        StoreError::TilesOff => Ok(Reply::refused(RefusalReason::FlagOff, None)),
        error => Err(error.to_string()),
    }
}

/// One row of the golden gesture table, as the cargo check reads it.
#[cfg(test)]
#[derive(Debug, Clone, Deserialize)]
pub struct GestureRow {
    pub id: String,
    pub verb: Option<String>,
    pub pending: bool,
}

/// What is wrong between the gesture table, the tile verbs and the served tools, one line per
/// problem; empty when they agree. A row that isn't pending names a served tool; a pending row's
/// verb isn't a tile verb yet (the verb's change flips it); every tile verb has a row.
#[cfg(test)]
pub fn verb_table_problems(
    rows: &[GestureRow],
    tile_verbs: &[&str],
    served: &[&str],
) -> Vec<String> {
    let mut problems = Vec::new();
    for row in rows {
        let Some(verb) = row.verb.as_deref() else {
            continue;
        };
        if row.pending && tile_verbs.contains(&verb) {
            problems.push(format!(
                "{}: pending, but {verb} is a tile verb now; flip the row",
                row.id
            ));
        }
        if !row.pending && !served.contains(&verb) {
            problems.push(format!("{}: {verb} is not a served tool", row.id));
        }
    }
    for verb in tile_verbs {
        if !rows.iter().any(|row| row.verb.as_deref() == Some(*verb)) {
            problems.push(format!("{verb}: a tile verb no gesture row names"));
        }
    }
    problems
}

#[cfg(test)]
#[path = "verb_tests.rs"]
mod tests;
