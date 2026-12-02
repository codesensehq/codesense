// SPDX-License-Identifier: MIT
//! Rust mirror of the canonical per-session agent state (TS home:
//! `src/shared/lib/agent-state.ts`).
//!
//! The resolver and its precedence rules live in TypeScript. This module
//! mirrors only what the Rust side writes: the state literals, the status hook
//! events the status receiver maps, the hook → state table, the MCP signal
//! (`signal_done` / `ask_user` / `signal_progress`) → state tables, and the
//! state → terminal-dot wire projection. A parity test reads the TS source so the two
//! cannot drift.
//!
//! It is also the home of the one exit classifier (`classify_exit`) the
//! headless run outcome uses; the frontend classifies the interactive
//! `pty-exit` with its mirror (`classifyExit`). Both are checked against one
//! shared fixture (`fixtures/agent-state/exit-classification.json`).

use codesense_pty_core::activity::Event;
use codesense_pty_core::agent_cli::{adapter, permission, AgentCli, StatusHook};

/// Every canonical agent state. Keep in the TS `AGENT_STATES` order. `Blocked` is
/// distinct from `NeedsPermission`: the agent's own self-report that it is held
/// (`signal_progress {phase:"blocked"}`), carrying a reason, while
/// `NeedsPermission` is a real approval gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentState {
    Working,
    Thinking,
    NeedsPermission,
    Blocked,
    Done,
    Errored,
    Crashed,
    Idle,
}

/// Every state, in the TS `AGENT_STATES` order.
pub const AGENT_STATES: &[AgentState] = &[
    AgentState::Working,
    AgentState::Thinking,
    AgentState::NeedsPermission,
    AgentState::Blocked,
    AgentState::Done,
    AgentState::Errored,
    AgentState::Crashed,
    AgentState::Idle,
];

impl AgentState {
    /// The stable wire token (the TS literal).
    pub fn as_wire(&self) -> &'static str {
        match self {
            AgentState::Working => "working",
            AgentState::Thinking => "thinking",
            AgentState::NeedsPermission => "needs-permission",
            AgentState::Blocked => "blocked",
            AgentState::Done => "done",
            AgentState::Errored => "errored",
            AgentState::Crashed => "crashed",
            AgentState::Idle => "idle",
        }
    }

    /// Parse a wire token; off-enum is `None`.
    pub fn from_wire(s: &str) -> Option<Self> {
        AGENT_STATES.iter().copied().find(|st| st.as_wire() == s)
    }

    /// The `terminal-status-update` wire status for this state. The dot vocabulary
    /// is coarser than the full state set — `thinking` and `crashed` fold onto
    /// their nearest existing literal, and `blocked` folds to `needs-permission`
    /// (the richer kind is carried through the Needs-you lane, not the dot). `idle`
    /// is the transient clear the frontend turns into "no status" (the TS
    /// projection's `undefined`).
    pub fn terminal_dot_wire(&self) -> &'static str {
        match self {
            AgentState::Working | AgentState::Thinking => "running",
            AgentState::NeedsPermission | AgentState::Blocked => "needs-permission",
            AgentState::Done => "done",
            AgentState::Errored | AgentState::Crashed => "error",
            AgentState::Idle => "idle",
        }
    }
}

/// The status hooks the status receiver maps (TS `CLAUDE_HOOK_EVENTS`): every hook
/// event at which a CLI's own settings run CodeSense's status hook, from its adapter,
/// each once (the first CLI's, where two name the same event). The workspace hook wiring
/// registers exactly these.
pub fn status_hooks() -> impl Iterator<Item = &'static StatusHook> {
    static HOOKS: std::sync::LazyLock<Vec<&'static StatusHook>> = std::sync::LazyLock::new(|| {
        let mut seen = std::collections::HashSet::new();
        AgentCli::ALL
            .into_iter()
            .flat_map(|cli| adapter(cli).status_hooks())
            .filter(|hook| seen.insert(hook.event))
            .collect()
    });
    HOOKS.iter().copied()
}

/// The status hook at `event`, if the receiver maps it.
fn status_hook(event: &str) -> Option<&'static StatusHook> {
    status_hooks().find(|hook| hook.event == event)
}

/// The activity event a status hook reports; `None` for a hook the receiver does not map.
pub fn hook_event(event: &str) -> Option<Event> {
    status_hook(event).map(|hook| hook.reports)
}

/// Status hook event → state (TS `CLAUDE_HOOK_STATE`), through the activity event it
/// reports. `None` for an event the receiver does not map.
pub fn hook_state(event: &str) -> Option<AgentState> {
    match status_hook(event)?.reports {
        Event::Stopped => Some(AgentState::Done),
        Event::Failed => Some(AgentState::Errored),
        Event::Waiting => Some(AgentState::NeedsPermission),
        // A turn is open between its submit and its stop. Inside it the model is
        // reasoning (`thinking`) except while a tool runs, which the tool's start and
        // finish bracket (`working`).
        Event::Submitted | Event::ToolFinished => Some(AgentState::Thinking),
        Event::ToolStarted => Some(AgentState::Working),
        Event::Ended => Some(AgentState::Idle),
        Event::Started
        | Event::Interrupted
        | Event::SubagentStarted
        | Event::SubagentFinished
        | Event::Compacting
        | Event::Prompting => None,
    }
}

/// The MCP `signal_done` status values (TS `SIGNAL_DONE_OUTCOMES`).
pub const SIGNAL_DONE_OUTCOMES: &[&str] = &["success", "failed", "needs-attention"];

/// MCP `signal_done` status → state (TS `SIGNAL_DONE_STATE`). `None` for a
/// status the tool rejects.
pub fn signal_done_state(outcome: &str) -> Option<AgentState> {
    match outcome {
        "success" => Some(AgentState::Done),
        "failed" => Some(AgentState::Errored),
        // A completed outcome does not imply a permission prompt.
        "needs-attention" => Some(AgentState::Done),
        _ => None,
    }
}

/// A blocking MCP `ask_user` elicitation is open (TS `ASK_USER_STATE`).
pub const ASK_USER_STATE: AgentState = AgentState::NeedsPermission;

/// The `ask_user` resolved: it is a tool call inside a live turn, so the agent
/// is working again (TS `ASK_RESOLVED_STATE`).
pub const ASK_RESOLVED_STATE: AgentState = AgentState::Working;

/// Whether a status hook may replace a `needs-permission` on display (TS
/// `hookClearsPermission`): a tool starting while blocked is a sibling tool call, not
/// the approval.
pub fn hook_clears_permission(event: &str) -> bool {
    status_hook(event).is_none_or(|hook| hook.reports != Event::ToolStarted)
}

/// MCP `signal_progress` phase → state (TS `SIGNAL_PROGRESS_STATE`). Only
/// `blocked` means "needs a human"; every other phase is progress. `blocked` is
/// its own state, distinct from a `PermissionRequest`'s
/// `needs-permission` — the agent's own self-report that it is held, carrying a
/// reason the FE surfaces as `Blocked: <note>`.
pub fn signal_progress_state(phase: crate::roles::Phase) -> AgentState {
    use crate::roles::Phase;
    match phase {
        Phase::Blocked => AgentState::Blocked,
        Phase::Planning | Phase::Dev | Phase::Review | Phase::Pr | Phase::Done => {
            AgentState::Working
        }
    }
}

/// How a process ended, as far as its exit status says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExitClass {
    /// Exit code 0, no signal.
    Clean,
    /// Killed by a signal, or a known nonzero exit code.
    Abnormal,
    /// Neither a code nor a signal is known.
    Unknown,
}

impl ExitClass {
    /// The wire token (the TS `ExitClass` literal).
    pub fn as_wire(&self) -> &'static str {
        match self {
            ExitClass::Clean => "clean",
            ExitClass::Abnormal => "abnormal",
            ExitClass::Unknown => "unknown",
        }
    }
}

/// Classify an exit status (TS `classifyExit`). A signal wins over any code; an
/// empty signal name counts as none.
pub fn classify_exit(code: Option<i64>, signal: Option<&str>) -> ExitClass {
    if signal.is_some_and(|s| !s.is_empty()) {
        return ExitClass::Abnormal;
    }
    match code {
        Some(0) => ExitClass::Clean,
        Some(_) => ExitClass::Abnormal,
        None => ExitClass::Unknown,
    }
}

/// Classify a std process exit status (a signal death has no code).
pub fn classify_exit_status(status: Option<&std::process::ExitStatus>) -> ExitClass {
    let Some(status) = status else {
        return ExitClass::Unknown;
    };
    #[cfg(unix)]
    let signal = {
        use std::os::unix::process::ExitStatusExt;
        status.signal().map(|n| n.to_string())
    };
    #[cfg(not(unix))]
    let signal: Option<String> = None;
    classify_exit(status.code().map(i64::from), signal.as_deref())
}

/// The last agent state each session's dot showed, keyed by session id, so
/// `list_sessions` can say whether an agent is working, waiting on a person or idle.
/// Fed from the dot's write path (admitted hooks and MCP signals alike), so it agrees
/// with the dot. In memory only: the next write after a restart refills it.
#[derive(Debug, Clone, Copy)]
pub(crate) struct TurnObservation {
    pub state: AgentState,
    pub open_tools: u32,
    pub activity_at: u64,
    pub generation: u64,
    pub announced: bool,
    pub incarnation: u64,
    pub exit: Option<LegacyAgentExit>,
}
/// Exit evidence attached to the existing legacy turn observation. Host snapshots
/// remain authoritative whenever the activity protocol supplies one.
#[derive(Debug, Clone, Copy)]
pub(crate) struct LegacyAgentExit {
    pub sequence: u64,
    pub abnormal: bool,
    pub known: bool,
}
#[derive(Debug)]
pub struct SessionTurnState {
    last: std::sync::Mutex<std::collections::HashMap<String, TurnObservation>>,
    exit_sequence: std::sync::atomic::AtomicU64,
    /// Each session's permission ask and how its last one ended. In memory only, never
    /// logged or published.
    asks: std::sync::Mutex<std::collections::HashMap<String, AskSlot>>,
    ask_sequence: std::sync::atomic::AtomicU64,
    /// A nonce of this app run in every ask id, so an id read before a restart, while the
    /// asker's PTY lived on, names no ask after it.
    ask_run: String,
}

impl Default for SessionTurnState {
    fn default() -> Self {
        let run = uuid::Uuid::new_v4().simple().to_string();
        SessionTurnState {
            last: Default::default(),
            exit_sequence: Default::default(),
            asks: Default::default(),
            ask_sequence: Default::default(),
            ask_run: run[..16].to_owned(),
        }
    }
}

/// The permission ask a session holds open, with the id Rust gave it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeldAsk {
    pub ask_id: String,
    pub ask: codesense_pty_core::agent_cli::permission::PermissionAsk,
    /// Why its card holds it, when it does: then it is answered only in its CLI.
    pub hold: Option<AskHold>,
    /// The CLI session its hook named; only a hook naming that session clears it.
    pub cli: Option<String>,
}

/// Why a card holds an open ask, as the card's `AskHeld` does. Either can be a forged hook
/// covering the real prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AskHold {
    /// It came while another was open with nothing between that answered it.
    Replaced,
    /// It names a CLI session other than the one the tab is bound to.
    OtherSession,
}

/// An agent's answer to a held ask, kept until the session's next ask. No preview.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskAnswer {
    pub ask_id: String,
    /// When the ask it answers arrived (ms), which the card binds it to.
    pub ask_at_ms: u64,
    /// The answering agent's handle.
    pub by: String,
    pub choice_id: String,
    pub choice_label: String,
    pub at_ms: u64,
}

/// The right to write one admitted answer's keystroke into the asker: minted when the answer is
/// admitted, consumed by [`SessionTurnState::write_answer`], which writes only while that answer
/// still holds the ask. Neither cloned nor built elsewhere.
#[derive(Debug)]
pub struct PermissionAnswerWrite {
    session: String,
    answer: AskAnswer,
    /// For an allow, the ask its screen must show before it is typed; none for a reject.
    allows: Option<codesense_pty_core::agent_cli::permission::PermissionAsk>,
}

impl PermissionAnswerWrite {
    /// The asking session the answer is written into.
    pub fn session(&self) -> &str {
        &self.session
    }

    /// The tool of the ask an allow is checked against on screen, for a test's screen fixture.
    #[cfg(test)]
    pub fn allowed_tool(&self) -> Option<&str> {
        self.allows.as_ref().map(|ask| ask.tool.as_str())
    }
}

/// Why an admitted answer's keystroke wasn't written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AnswerWriteError {
    /// The answer no longer holds the ask: a person answered it, a hook or the session's end
    /// moved it on, or a newer ask replaced it. Nothing was written.
    Stale,
    /// An allow whose ask the asker's screen doesn't show: the held ask isn't the prompt the
    /// CLI waits on. Nothing was written.
    Mismatch,
    /// The screen read or the write failed.
    Failed(String),
}

/// What ended a held ask without an agent's answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AskDropped {
    /// A hook that clears the approval: the CLI moved on.
    Hook,
    /// A person's keystroke in its terminal.
    Input,
    /// The session ended.
    Exit,
}

/// A session's ask as [`SessionTurnState::ask_lookup`] finds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AskLookup {
    Held(HeldAsk),
    /// No ask is open to an answer; an agent answered the last one, or is answering it now.
    Answered(AskAnswer),
    /// No ask is open; the last one ended this way.
    Dropped(AskDropped),
    /// No ask has been seen.
    None,
}

/// The hooks after which the CLI waits at its own prompt (the card's `TURN_ENDS`).
const TURN_ENDS: [&str; 3] = ["Stop", "StopFailure", "SessionEnd"];

/// A session's permission ask, how its last one ended, and the CLI session its tab is bound to,
/// folded from its hooks by the card's own rule (`advanceCarriedAsk`).
#[derive(Debug, Default)]
struct AskSlot {
    held: Option<HeldAsk>,
    /// An agent's answer to the held ask while its keystroke is written: the ask stays held, a
    /// second answer refuses, and whatever ends the ask meanwhile ends this too.
    answering: Option<AskAnswer>,
    answered: Option<AskAnswer>,
    /// The CLI session the answered ask named: the hook that clears it reports the answer.
    answered_cli: Option<String>,
    dropped: Option<AskDropped>,
    /// The answer rode on a status event already.
    reported: bool,
    /// A hook ended the ask while the answer's keystroke was still being written: the answer
    /// is the agent's only once that write lands, and isn't reported before.
    unconfirmed: bool,
    /// The CLI's own session id, from the first of the tab's hooks to name one.
    cli_session: Option<String>,
    /// Held across an answer's keystroke write, and taken by a person's keystroke before it ends
    /// the ask, so the person's keystroke waits on that write in this session only. Taken
    /// before, never while, the asks lock is held.
    writing: std::sync::Arc<std::sync::Mutex<()>>,
    /// The bound CLI ended its turn.
    idle: bool,
    /// A person typed into the idle CLI since, so the next hook other than an ask that names a
    /// CLI session binds the tab afresh.
    relearn: bool,
}

impl AskSlot {
    /// Hold `held` in place of any ask before it; the tab's binding stays.
    fn hold_in(slot: &mut AskSlot, held: HeldAsk) {
        slot.held = Some(held);
        slot.answering = None;
        slot.answered = None;
        slot.answered_cli = None;
        slot.dropped = None;
        slot.reported = false;
        slot.unconfirmed = false;
    }

    /// Mark the open ask as held by its card, as an ask over it does.
    fn replace_held(slot: &mut AskSlot) {
        if let Some(held) = slot.held.as_mut() {
            held.hold = Some(AskHold::Replaced);
            held.cli = None;
        }
    }

    /// End the held ask, if any, for `why`. An answer being written when a hook ends it is the
    /// agent's: its keystroke moved the CLI on, so the answer is kept for that hook to report.
    fn end_held(slot: &mut AskSlot, why: AskDropped) {
        let Some(held) = slot.held.take() else {
            return;
        };
        match slot.answering.take() {
            Some(answer) if why == AskDropped::Hook => {
                AskSlot::keep_answer(slot, answer, held.cli);
                slot.unconfirmed = true;
            }
            _ => slot.dropped = Some(why),
        }
    }

    fn keep_answer(slot: &mut AskSlot, answer: AskAnswer, cli: Option<String>) {
        slot.answered = Some(answer);
        slot.answered_cli = cli;
        slot.dropped = None;
        slot.reported = false;
        slot.unconfirmed = false;
    }

    /// The agent's answer clearing hook `event` from the CLI session `named` reports, once: the
    /// hook that clears the answered ask on its card.
    fn report_in(slot: &mut AskSlot, event: &str, named: Option<&str>) -> Option<AskAnswer> {
        let clears = event != "PermissionRequest" && hook_clears_permission(event);
        if !clears
            || slot.reported
            || slot.unconfirmed
            || slot.held.is_some()
            || slot.answered_cli.as_deref() != named
        {
            return None;
        }
        let answer = slot.answered.clone()?;
        slot.reported = true;
        Some(answer)
    }

    fn lookup(slot: Option<&AskSlot>) -> AskLookup {
        let Some(slot) = slot else {
            return AskLookup::None;
        };
        match (&slot.held, &slot.answering, &slot.answered, slot.dropped) {
            (Some(_), Some(answer), _, _) => AskLookup::Answered(answer.clone()),
            (Some(held), None, _, _) => AskLookup::Held(held.clone()),
            (None, _, Some(answer), _) => AskLookup::Answered(answer.clone()),
            (None, _, None, Some(dropped)) => AskLookup::Dropped(dropped),
            (None, _, None, None) => AskLookup::None,
        }
    }
}
fn lock_writing(writing: &std::sync::Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    writing
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl SessionTurnState {
    pub fn record(&self, session_id: &str, state: AgentState) {
        if let Ok(mut last) = self.last.lock() {
            Self::store(&mut last, session_id, state);
        }
    }
    fn store(
        last: &mut std::collections::HashMap<String, TurnObservation>,
        session_id: &str,
        state: AgentState,
    ) {
        if state == AgentState::Idle {
            last.remove(session_id);
            return;
        }
        let previous = last.get(session_id).copied();
        let generation = previous.map_or(0, |p| p.generation);
        let open_tools = if matches!(state, AgentState::Done | AgentState::Errored) {
            0
        } else {
            previous.map_or(0, |p| p.open_tools)
        };
        last.insert(
            session_id.into(),
            TurnObservation {
                state,
                open_tools,
                generation,
                activity_at: chrono::Utc::now().timestamp_millis().max(0) as u64,
                incarnation: previous.map_or_else(
                    || chrono::Utc::now().timestamp_micros().max(0) as u64,
                    |p| p.incarnation,
                ),
                announced: previous.is_some_and(|p| p.announced),
                exit: None,
            },
        );
    }
    pub fn record_hook(&self, session_id: &str, event: &str) {
        let Some(mut state) = hook_state(event) else {
            return;
        };
        let Ok(mut last) = self.last.lock() else {
            return;
        };
        let old = last.get(session_id).copied();
        let tools = old.map_or(0, |p| p.open_tools);
        let tools = match event {
            "PreToolUse" => tools.saturating_add(1),
            "PostToolUse" | "PostToolUseFailure" => tools.saturating_sub(1),
            "Stop" | "StopFailure" | "SessionEnd" | "UserPromptSubmit" => 0,
            _ => tools,
        };
        if !hook_clears_permission(event)
            && old.is_some_and(|p| p.state == AgentState::NeedsPermission)
        {
            state = AgentState::NeedsPermission;
        }
        if state == AgentState::Thinking && tools > 0 {
            state = AgentState::Working;
        }
        Self::store(&mut last, session_id, state);
        if let Some(observation) = last.get_mut(session_id) {
            observation.open_tools = tools;
            observation.announced = true;
            if event == "UserPromptSubmit"
                || (event == "PreToolUse"
                    && old
                        .is_some_and(|p| matches!(p.state, AgentState::Done | AgentState::Errored)))
            {
                observation.generation += 1;
            }
        }
    }
    /// OSC command-end is the CLI's exit only after a CLI hook established it.
    /// A PTY exit belongs to that CLI only while its turn remains open.
    pub(crate) fn record_exit(
        &self,
        session: &str,
        code: Option<i64>,
        signalled: bool,
        pty: bool,
        requested: bool,
    ) -> bool {
        if requested {
            return false;
        }
        if !pty
            && code.is_some_and(|code| {
                [libc::SIGSTOP, libc::SIGTSTP, libc::SIGTTIN, libc::SIGTTOU]
                    .into_iter()
                    .any(|signal| code == i64::from(128 + signal))
            })
        {
            return false;
        }
        let Ok(mut last) = self.last.lock() else {
            return false;
        };
        let Some(observation) = last.get_mut(session) else {
            return false;
        };
        if !observation.announced
            || observation
                .exit
                .is_some_and(|exit| exit.known || code.is_none())
            || (pty
                && !matches!(
                    observation.state,
                    AgentState::Working
                        | AgentState::Thinking
                        | AgentState::NeedsPermission
                        | AgentState::Blocked
                ))
        {
            return false;
        }
        let abnormal = signalled
            || code.is_some_and(|code| code != 0)
            || (code.is_none()
                && matches!(
                    observation.state,
                    AgentState::Working
                        | AgentState::Thinking
                        | AgentState::NeedsPermission
                        | AgentState::Blocked
                ));
        self.drop_ask(session, AskDropped::Exit);
        observation.exit = Some(LegacyAgentExit {
            sequence: observation.exit.map_or_else(
                || {
                    self.exit_sequence
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                        + 1
                },
                |exit| exit.sequence,
            ),
            abnormal,
            known: code.is_some() || signalled,
        });
        observation.state = if abnormal {
            AgentState::Crashed
        } else if observation.state == AgentState::Errored {
            AgentState::Errored
        } else {
            AgentState::Done
        };
        observation.open_tools = 0;
        true
    }
    pub fn record_ready(&self, session_id: &str) {
        if let Ok(mut last) = self.last.lock() {
            if !last.contains_key(session_id) {
                Self::store(&mut last, session_id, AgentState::Done);
            }
        }
    }
    pub fn forget(&self, session_id: &str) {
        if let Ok(mut last) = self.last.lock() {
            last.remove(session_id);
        }
        self.lock_asks().remove(session_id);
    }

    fn lock_asks(&self) -> std::sync::MutexGuard<'_, std::collections::HashMap<String, AskSlot>> {
        self.asks.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn next_ask_id(&self) -> String {
        let n = self.ask_sequence.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
        format!("ask-{}-{n}", self.ask_run)
    }

    /// Fold the admitted Claude hook `event` into the session's held ask by its card's rule:
    /// `ask` is a `PermissionRequest`'s, `named` the CLI session the hook names. Once the tab is
    /// bound to a CLI session only that session's hooks move it, and an ask naming another is
    /// held for its CLI; an open ask clears only on a hook naming the session it came from, and
    /// one asked over another only on a person's keystroke or the session's end. Returns the
    /// agent's answer this hook reports, once.
    pub fn ask_hook(
        &self,
        session_id: &str,
        event: &str,
        named: Option<&str>,
        ask: Option<codesense_pty_core::agent_cli::permission::PermissionAsk>,
    ) -> Option<AskAnswer> {
        let is_ask = event == "PermissionRequest";
        let clears = hook_clears_permission(event);
        let named = named.filter(|id| !str::is_empty(id));
        let ask = ask.filter(|_| is_ask);
        let mut asks = self.lock_asks();
        let slot = asks.entry(session_id.to_owned()).or_default();
        let bound = slot.cli_session.clone();
        let open = slot.held.is_some();
        let learns = named.is_some()
            && named != bound.as_deref()
            && (bound.is_none() || (slot.relearn && !open && !is_ask));
        // Whether this hook names the session the open ask came from, and so may clear it.
        let owns = slot.held.as_ref().is_some_and(|held| {
            held.hold != Some(AskHold::Replaced) && held.cli.as_deref() == named
        });
        if bound.is_some() && !learns && named != bound.as_deref() {
            // Not the bound CLI's hook: its ask is held for its CLI, and it clears only an ask its
            // own session raised. One over an open ask holds that too.
            match ask {
                Some(_) if open => AskSlot::replace_held(slot),
                Some(ask) => {
                    let held = HeldAsk {
                        ask_id: self.next_ask_id(),
                        ask,
                        hold: Some(AskHold::OtherSession),
                        cli: named.map(str::to_owned),
                    };
                    AskSlot::hold_in(slot, held);
                }
                None if owns && clears => AskSlot::end_held(slot, AskDropped::Hook),
                None => {}
            }
            return AskSlot::report_in(slot, event, named);
        }
        if learns {
            slot.cli_session = named.map(str::to_owned);
        }
        slot.idle = (learns || bound.is_some()) && TURN_ENDS.contains(&event);
        slot.relearn = false;
        if is_ask && open && !owns {
            // An ask over one this hook may not clear holds the open one.
            if ask.is_some() {
                AskSlot::replace_held(slot);
            }
            return None;
        }
        if is_ask && (open || ask.is_some()) {
            match ask {
                Some(ask) => {
                    let held = HeldAsk {
                        ask_id: self.next_ask_id(),
                        ask,
                        hold: open.then_some(AskHold::Replaced),
                        cli: if open { None } else { named.map(str::to_owned) },
                    };
                    AskSlot::hold_in(slot, held);
                }
                None => AskSlot::end_held(slot, AskDropped::Hook),
            }
            return None;
        }
        if owns && clears {
            AskSlot::end_held(slot, AskDropped::Hook);
        }
        AskSlot::report_in(slot, event, named)
    }

    /// Hold `ask` as an admitted `PermissionRequest` naming no CLI session does, and return the
    /// id it is held under.
    #[cfg(test)]
    pub fn hold_ask(
        &self,
        session_id: &str,
        ask: codesense_pty_core::agent_cli::permission::PermissionAsk,
    ) -> String {
        self.ask_hook(session_id, "PermissionRequest", None, Some(ask));
        match self.ask_lookup(session_id) {
            AskLookup::Held(held) => held.ask_id,
            other => panic!("no held ask: {other:?}"),
        }
    }

    /// A person's keystroke in the session's terminal: it answers or moves past the held ask,
    /// and after it an idle CLI may be a new one (a `/clear` or a resume they typed).
    /// An answer's keystroke already being written in the session goes first.
    pub fn person_typed(&self, session_id: &str) {
        let Some(writing) = self.writing(session_id) else {
            return;
        };
        let _written = lock_writing(&writing);
        if let Some(slot) = self.lock_asks().get_mut(session_id) {
            AskSlot::end_held(slot, AskDropped::Input);
            slot.relearn = slot.idle || slot.relearn;
        }
    }

    /// Run `write`, an agent's write into `session_id`, under the session's answer write lock,
    /// so it never lands between an answer's screen check and its keystroke.
    pub fn agent_writing<T>(&self, session_id: &str, write: impl FnOnce() -> T) -> T {
        let writing = self.writing(session_id);
        let _writing = writing.as_deref().map(lock_writing);
        write()
    }

    /// `session_id`'s answer write lock, if it has a slot.
    fn writing(&self, session_id: &str) -> Option<std::sync::Arc<std::sync::Mutex<()>>> {
        let asks = self.lock_asks();
        asks.get(session_id).map(|slot| slot.writing.clone())
    }

    /// End `session_id`'s held ask, if any, for `why`. An agent's answer to an earlier ask is
    /// kept until the next ask.
    pub fn drop_ask(&self, session_id: &str, why: AskDropped) {
        if let Some(slot) = self.lock_asks().get_mut(session_id) {
            AskSlot::end_held(slot, why);
        }
    }

    /// `session_id`'s ask and how its last one ended.
    pub fn ask_lookup(&self, session_id: &str) -> AskLookup {
        AskSlot::lookup(self.lock_asks().get(session_id))
    }

    /// Answer `session_id`'s ask under one lock: `decide` sees the ask and either refuses, or
    /// gives the answer to the held ask, with the token its keystroke is written under. The ask
    /// stays held while it is written, and a second answer sees it answered;
    /// [`Self::commit_answer`] or [`Self::unanswer`] settles it.
    pub fn answer_ask<T, E>(
        &self,
        session_id: &str,
        decide: impl FnOnce(AskLookup) -> Result<(T, AskAnswer), E>,
    ) -> Result<(T, PermissionAnswerWrite), E> {
        let mut asks = self.lock_asks();
        let (value, answer) = decide(AskSlot::lookup(asks.get(session_id)))?;
        let mut allows = None;
        if let Some(slot) = asks.get_mut(session_id) {
            slot.answering = Some(answer.clone());
            allows = slot
                .held
                .as_ref()
                .filter(|held| held.ask_id == answer.ask_id)
                .map(|held| held.ask.clone())
                .filter(|ask| !ask.choice(&answer.choice_id).is_some_and(|c| c.rejects));
        }
        let token = PermissionAnswerWrite {
            session: session_id.to_owned(),
            answer,
            allows,
        };
        Ok((value, token))
    }

    /// Write `token`'s answer with `write`, under its session's write lock, only while that
    /// answer still holds the ask it was admitted for: a person's keystroke, a hook, the
    /// session's end or a newer ask since refuses it [`AnswerWriteError::Stale`] and nothing is
    /// written. An allow is typed only when the asker's screen, read with `read_screen` right
    /// before the write with the rows above the screen, shows the held ask
    /// ([`AnswerWriteError::Mismatch`] otherwise; a read that fails is a failure). The
    /// write lock orders a person's keystroke into this session after a write already under
    /// way; the asks lock is held only to check, so no other session waits on it.
    pub fn write_answer(
        &self,
        token: PermissionAnswerWrite,
        read_screen: impl FnOnce(&str) -> Result<permission::AskScreen, String>,
        write: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<(), AnswerWriteError> {
        let writing = self
            .writing(&token.session)
            .ok_or(AnswerWriteError::Stale)?;
        let _writing = lock_writing(&writing);
        let holds = self.lock_asks().get(&token.session).is_some_and(|slot| {
            std::sync::Arc::ptr_eq(&slot.writing, &writing)
                && slot
                    .held
                    .as_ref()
                    .is_some_and(|held| held.ask_id == token.answer.ask_id)
                && slot.answering.as_ref() == Some(&token.answer)
        });
        if !holds {
            return Err(AnswerWriteError::Stale);
        }
        if let Some(ask) = &token.allows {
            let screen = read_screen(&token.session).map_err(AnswerWriteError::Failed)?;
            if !permission::screen_shows_ask(&screen, ask) {
                return Err(AnswerWriteError::Mismatch);
            }
        }
        write(&token.session).map_err(AnswerWriteError::Failed)
    }

    /// The keystroke of `answer` reached the CLI: the answer ends the held ask and is kept in
    /// its place, `reported` when it resolves the card itself (no hook follows it). Returns
    /// whether the caller resolves the card with it: when `reported`, or when a hook that ended
    /// the ask during the write left the answer unreported. False, keeping nothing, when a
    /// person's keystroke, which wins, or the session's end ended the ask meanwhile.
    pub fn commit_answer(&self, session_id: &str, answer: &AskAnswer, reported: bool) -> bool {
        let mut asks = self.lock_asks();
        let Some(slot) = asks.get_mut(session_id) else {
            return false;
        };
        if slot.unconfirmed && slot.held.is_none() && slot.answered.as_ref() == Some(answer) {
            slot.unconfirmed = false;
            slot.reported = true;
            return true;
        }
        if slot.answering.as_ref() != Some(answer) {
            return false;
        }
        let (Some(held), Some(answer)) = (slot.held.take(), slot.answering.take()) else {
            return false;
        };
        AskSlot::keep_answer(slot, answer, held.cli);
        slot.reported = reported;
        reported
    }

    /// The keystroke of `answer` never reached the CLI: the ask is open to an answer again,
    /// unless anything ended it meanwhile. A hook that ended it while the answer was pending
    /// kept the answer as the agent's; it is not, so the ask ends as that hook's.
    pub fn unanswer(&self, session_id: &str, answer: &AskAnswer) {
        if let Some(slot) = self.lock_asks().get_mut(session_id) {
            if slot.answering.as_ref() == Some(answer) {
                slot.answering = None;
            } else if slot.unconfirmed && slot.answered.as_ref() == Some(answer) {
                slot.answered = None;
                slot.answered_cli = None;
                slot.unconfirmed = false;
                slot.dropped = Some(AskDropped::Hook);
            }
        }
    }

    pub fn last(&self, session_id: &str) -> Option<AgentState> {
        self.observation(session_id).map(|p| p.state)
    }
    pub(crate) fn observation(&self, session_id: &str) -> Option<TurnObservation> {
        self.last.lock().ok()?.get(session_id).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AGENT_STATE_TS: &str = include_str!("../../src/shared/lib/agent-state.ts");

    /// The body between the first `open` after `const <name>` and its `close`.
    fn ts_literal_body<'a>(src: &'a str, name: &str, open: char, close: char) -> &'a str {
        let decl = format!("const {name}");
        let at = src
            .find(&decl)
            .unwrap_or_else(|| panic!("{decl} not found in agent-state.ts"));
        let start = at
            + src[at..]
                .find(open)
                .unwrap_or_else(|| panic!("{name}: no {open}"))
            + 1;
        let end = start
            + src[start..]
                .find(close)
                .unwrap_or_else(|| panic!("{name}: no {close}"));
        &src[start..end]
    }

    fn unquote(s: &str) -> String {
        s.trim().trim_matches('"').to_string()
    }

    /// The shared hook sequences fold to the held ask the card's own fold (`advanceCarriedAsk`,
    /// which runs the same table) ends with.
    #[test]
    fn ask_hook_folds_the_shared_sequences_as_the_card_does() {
        use codesense_pty_core::agent_cli::permission::{AskPreview, PermissionAsk};
        const SEQUENCES: &str =
            include_str!("http/routes/fixtures/claude-hooks/ask-sequences.json");
        let table: serde_json::Value = serde_json::from_str(SEQUENCES).unwrap();
        for case in table["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            let turns = SessionTurnState::default();
            for (n, step) in case["steps"].as_array().unwrap().iter().enumerate() {
                if step["input"] == true {
                    turns.person_typed("tab");
                    continue;
                }
                let ask = step["ask"].as_str().map(|tool| PermissionAsk {
                    runtime: "claude".into(),
                    tool: tool.into(),
                    preview: AskPreview::none(),
                    choices: Vec::new(),
                    at_ms: 1_000 * (n as u64 + 1),
                    menu_known: false,
                    cwd: None,
                });
                let event = step["hook"].as_str().unwrap();
                turns.ask_hook("tab", event, step["cli"].as_str(), ask);
            }
            let folded = match turns.ask_lookup("tab") {
                AskLookup::Held(held) => serde_json::json!({ "held": {
                    "tool": held.ask.tool,
                    "hold": held.hold.map(|hold| match hold {
                        AskHold::Replaced => "replaced",
                        AskHold::OtherSession => "other-session",
                    }),
                    "cli": held.cli,
                } }),
                AskLookup::Dropped(AskDropped::Hook) => serde_json::json!({ "dropped": "hook" }),
                AskLookup::Dropped(AskDropped::Input) => serde_json::json!({ "dropped": "input" }),
                AskLookup::None => serde_json::json!({ "none": true }),
                other => panic!("{name}: {other:?}"),
            };
            assert_eq!(folded, case["expected"], "{name}");
        }
    }

    /// The held ask's turn ends are the card's.
    #[test]
    fn turn_ends_match_the_cards() {
        let quoted: Vec<String> = TURN_ENDS.iter().map(|e| format!("{e:?}")).collect();
        let line = format!(
            "const TURN_ENDS: readonly ClaudeHookEvent[] = [{}];",
            quoted.join(", ")
        );
        assert!(AGENT_STATE_TS.contains(&line), "{line}");
    }

    /// A `[ "a", "b" ] as const` tuple, in order.
    fn ts_tuple(name: &str) -> Vec<String> {
        ts_literal_body(AGENT_STATE_TS, name, '[', ']')
            .split(',')
            .map(unquote)
            .filter(|s| !s.is_empty())
            .collect()
    }

    /// A `{ key: "value", ... }` record; `undefined` maps to `None`. Comment
    /// lines are skipped.
    fn ts_record(name: &str) -> Vec<(String, Option<String>)> {
        ts_literal_body(AGENT_STATE_TS, name, '{', '}')
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with("//"))
            .map(|l| {
                let (k, v) = l
                    .trim_end_matches(',')
                    .split_once(':')
                    .unwrap_or_else(|| panic!("{name}: unparseable entry {l:?}"));
                let v = v.trim();
                (unquote(k), (v != "undefined").then(|| unquote(v)))
            })
            .collect()
    }

    #[test]
    fn agent_states_match_ts_tuple_in_order() {
        let rust: Vec<String> = AGENT_STATES
            .iter()
            .map(|s| s.as_wire().to_string())
            .collect();
        assert_eq!(rust, ts_tuple("AGENT_STATES"));
    }

    #[test]
    fn status_hook_events_match_ts_tuple_in_order() {
        let rust: Vec<String> = status_hooks().map(|h| h.event.to_string()).collect();
        assert_eq!(rust, ts_tuple("CLAUDE_HOOK_EVENTS"));
    }

    #[test]
    fn hook_state_matches_ts_table() {
        let ts = ts_record("CLAUDE_HOOK_STATE");
        assert_eq!(ts.len(), status_hooks().count(), "table is total: {ts:?}");
        for (event, state) in ts {
            assert_eq!(
                hook_state(&event).map(|s| s.as_wire().to_string()),
                state,
                "hook {event}"
            );
        }
    }

    #[test]
    fn terminal_dot_projection_matches_ts_table() {
        let ts = ts_record("AGENT_STATE_TERMINAL_DOT");
        assert_eq!(ts.len(), AGENT_STATES.len(), "projection is total: {ts:?}");
        for (state, dot) in ts {
            let st = AgentState::from_wire(&state)
                .unwrap_or_else(|| panic!("TS state {state:?} missing in Rust"));
            // The TS clear (`undefined`) is the wire's transient "idle".
            assert_eq!(
                st.terminal_dot_wire(),
                dot.as_deref().unwrap_or("idle"),
                "state {state}"
            );
        }
    }

    #[test]
    fn signal_done_state_matches_ts_table() {
        let ts = ts_record("SIGNAL_DONE_STATE");
        assert_eq!(ts_tuple("SIGNAL_DONE_OUTCOMES"), SIGNAL_DONE_OUTCOMES);
        assert_eq!(
            SIGNAL_DONE_OUTCOMES.len(),
            ts.len(),
            "table is total: {ts:?}"
        );
        for outcome in SIGNAL_DONE_OUTCOMES {
            assert!(signal_done_state(outcome).is_some(), "{outcome} maps");
        }
        for (outcome, state) in ts {
            assert_eq!(
                signal_done_state(&outcome).map(|s| s.as_wire().to_string()),
                state,
                "outcome {outcome}"
            );
        }
        assert_eq!(signal_done_state("done"), None);
    }

    fn ts_state_const(name: &str) -> String {
        let decl = format!("const {name}: AgentState = ");
        let at = AGENT_STATE_TS
            .find(&decl)
            .unwrap_or_else(|| panic!("{name} in TS"))
            + decl.len();
        let end = at + AGENT_STATE_TS[at..].find(';').expect("terminated");
        unquote(&AGENT_STATE_TS[at..end])
    }

    #[test]
    fn mcp_state_constants_match_ts() {
        for (name, state) in [
            ("ASK_USER_STATE", ASK_USER_STATE),
            ("ASK_RESOLVED_STATE", ASK_RESOLVED_STATE),
        ] {
            assert_eq!(state.as_wire(), ts_state_const(name), "{name}");
        }
    }

    #[test]
    fn only_pre_tool_use_leaves_needs_permission_standing() {
        assert!(AGENT_STATE_TS.contains("return event !== \"PreToolUse\";"));
        for hook in status_hooks() {
            assert_eq!(
                hook_clears_permission(hook.event),
                hook.event != "PreToolUse"
            );
        }
    }

    #[test]
    fn signal_progress_state_matches_ts_table() {
        let ts = ts_record("SIGNAL_PROGRESS_STATE");
        assert_eq!(
            ts.len(),
            crate::roles::PHASES.len(),
            "table is total: {ts:?}"
        );
        for (phase, state) in ts {
            let p = crate::roles::Phase::from_wire(&phase)
                .unwrap_or_else(|| panic!("TS phase {phase:?} missing in Rust"));
            assert_eq!(
                Some(signal_progress_state(p).as_wire().to_string()),
                state,
                "phase {phase}"
            );
        }
    }

    #[derive(serde::Deserialize)]
    struct ExitCase {
        code: Option<i64>,
        signal: Option<String>,
        requested: bool,
        class: String,
    }

    fn exit_cases() -> Vec<ExitCase> {
        #[derive(serde::Deserialize)]
        struct Fixture {
            cases: Vec<ExitCase>,
        }
        let raw = include_str!("fixtures/agent-state/exit-classification.json");
        serde_json::from_str::<Fixture>(raw)
            .expect("fixture parses")
            .cases
    }

    #[test]
    fn exit_classification_matches_the_shared_fixture() {
        let cases = exit_cases();
        assert!(cases.len() >= 10);
        for c in cases {
            let what = format!(
                "code {:?} signal {:?} requested {}",
                c.code, c.signal, c.requested
            );
            assert_eq!(
                classify_exit(c.code, c.signal.as_deref()).as_wire(),
                c.class,
                "{what}"
            );
        }
    }

    #[test]
    fn exit_class_literals_match_ts() {
        assert_eq!(ts_tuple("EXIT_CLASSES"), ["clean", "abnormal", "unknown"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_real_std_exit_status_classifies_by_code_and_signal() {
        use std::process::Command;
        let status = |script: &str| Command::new("sh").args(["-c", script]).status().unwrap();
        assert_eq!(
            classify_exit_status(Some(&status("exit 0"))),
            ExitClass::Clean
        );
        assert_eq!(
            classify_exit_status(Some(&status("exit 4"))),
            ExitClass::Abnormal
        );
        assert_eq!(
            classify_exit_status(Some(&status("kill -9 $$"))),
            ExitClass::Abnormal
        );
        assert_eq!(classify_exit_status(None), ExitClass::Unknown);
    }

    /// A number tuple `[17, 18] as const`.
    fn ts_numbers(name: &str) -> Vec<i32> {
        ts_tuple(name)
            .iter()
            .map(|n| n.parse().unwrap_or_else(|_| panic!("{name}: {n:?}")))
            .collect()
    }

    /// The stop-signal numbers the frontend treats as a suspend (128 + n is
    /// not an exit) are this host's STOP, TSTP, TTIN, TTOU.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn stop_signal_tables_match_this_hosts_signal_numbers() {
        let name = if cfg!(target_os = "macos") {
            "DARWIN_STOP_SIGNALS"
        } else {
            "LINUX_STOP_SIGNALS"
        };
        assert_eq!(
            ts_numbers(name),
            [libc::SIGSTOP, libc::SIGTSTP, libc::SIGTTIN, libc::SIGTTOU]
        );
    }

    #[test]
    fn wire_round_trips_and_rejects_off_enum() {
        for &s in AGENT_STATES {
            assert_eq!(AgentState::from_wire(s.as_wire()), Some(s));
        }
        for bad in ["", "running", "error", "Working", "needs_permission"] {
            assert_eq!(AgentState::from_wire(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_ready_agent_reads_idle_until_its_first_turn_and_never_overwrites_one() {
        let turns = SessionTurnState::default();
        turns.record_ready("s");
        assert_eq!(turns.last("s"), Some(AgentState::Done));
        turns.record_hook("s", "UserPromptSubmit");
        // A turn already began: readiness reported late leaves it standing.
        turns.record_ready("s");
        assert_eq!(turns.last("s"), Some(AgentState::Thinking));
    }
}
