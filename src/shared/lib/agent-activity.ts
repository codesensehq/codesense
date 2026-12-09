// SPDX-License-Identifier: MIT
import type { AgentStatus } from "./agent-status-config";
import { MARK_TONE, type StatusMarkKind } from "./status-mark";

/**
 * The one agent-activity vocabulary for list rows: what an agent, or a workspace of agents, is
 * doing as the Agents list says it. The Agents list, its Running rows, the Workspaces list (a
 * workspace row, its roll-up and its nested agent rows) and the header breadcrumb's siblings all
 * read a state from here and draw it with `AgentActivityIcon`; no surface keeps its own
 * state → icon table (`agent-activity-map.guard.test.ts` fails on one).
 *
 * - `needs`: waits on the person (a question, an approval, a block, needs-you mail).
 * - `errored`: failed, crashed, or can't launch.
 * - `running`: at work.
 * - `idle`: finished its turn, parked at a prompt.
 * - `unknown`: alive, not seen yet.
 * - `exited`: ended.
 * - `offline`: its machine is disconnected.
 */
export type AgentActivityState =
  | "needs"
  | "errored"
  | "running"
  | "idle"
  | "unknown"
  | "exited"
  | "offline";

export interface AgentActivityLook {
  /** The status-mark glyph the icon draws (`StatusMark`'s `mark`, the icon's `data-icon`). */
  icon: StatusMarkKind;
  /** The theme colour token the glyph and its words take. */
  tone: string;
  /** The state in words: the icon's accessible name and tooltip. */
  label: string;
}

const look = (icon: StatusMarkKind, label: string): AgentActivityLook => ({
  icon,
  tone: MARK_TONE[icon],
  label,
});

/** The one state → icon / colour / label mapping. */
export const AGENT_ACTIVITY: Readonly<Record<AgentActivityState, AgentActivityLook>> = {
  needs: look("question", "Needs you"),
  errored: look("error", "Error"),
  running: look("thinking", "Working"),
  idle: look("ready", "Ready"),
  unknown: look("unknown", "Not seen yet"),
  exited: look("ended", "Ended"),
  offline: look("offline", "Machine offline"),
};

/**
 * Every state, most urgent first. A roll-up over several agents (a workspace row, a collapsed
 * workspace's descendants, a breadcrumb sibling) shows the first state any of them is in:
 * needs you > errored > running > idle > unknown > exited > offline. This is the Agents list's
 * own order (a row waiting on you reads `needs` before it reads can't-launch or running).
 */
export const AGENT_ACTIVITY_ORDER: readonly AgentActivityState[] = [
  "needs",
  "errored",
  "running",
  "idle",
  "unknown",
  "exited",
  "offline",
];

/** The states quiet enough that a workspace row doesn't show them. */
const QUIET: ReadonlySet<AgentActivityState> = new Set(["idle", "unknown", "exited", "offline"]);

/** Whether a state says nothing a workspace row should draw (no state at all is quiet too). */
export function isQuietActivity(state: AgentActivityState | undefined): boolean {
  return state === undefined || QUIET.has(state);
}

/**
 * The one aggregate rule: the most urgent state among `states` by {@link AGENT_ACTIVITY_ORDER};
 * undefined when there are none.
 */
export function workspaceActivity(
  states: Iterable<AgentActivityState | undefined>,
): AgentActivityState | undefined {
  let top: AgentActivityState | undefined;
  for (const s of states)
    if (
      s !== undefined &&
      (top === undefined || AGENT_ACTIVITY_ORDER.indexOf(s) < AGENT_ACTIVITY_ORDER.indexOf(top))
    )
      top = s;
  return top;
}

/** The activity each projected session status reads as. */
const OF_STATUS: Readonly<Record<AgentStatus, AgentActivityState>> = {
  "awaiting-answer": "needs",
  paused: "needs",
  blocked: "needs",
  dropped: "needs",
  failed: "errored",
  crashed: "errored",
  errored: "errored",
  running: "running",
  thinking: "running",
  "tool-running": "running",
  idle: "idle",
  stalled: "idle",
  unknown: "unknown",
  completed: "exited",
  done: "exited",
};

/**
 * A live agent session's activity: offline when its machine is, needs when the host's needs-you
 * set holds it (`waiting`), else what its projected status says. A known end survives its machine
 * going offline.
 */
export function agentActivity(
  status: AgentStatus,
  { waiting = false, offline = false }: { waiting?: boolean; offline?: boolean } = {},
): AgentActivityState {
  const state = OF_STATUS[status];
  if (offline) return state === "exited" || status === "crashed" ? state : "offline";
  return waiting ? "needs" : state;
}
