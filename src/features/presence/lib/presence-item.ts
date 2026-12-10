// SPDX-License-Identifier: MIT
/**
 * One presence item: everything a presence surface draws for an agent, joined from what CodeSense
 * already has, so no surface falls back to initials or a bare "needs you".
 *
 * - **persona** (who it appears as: name and face) apart from **agent** (what runs: its handle and
 *   definition), so one agent definition can wear different personas. The face comes from the
 *   avatar system (`resolveAgentFace`), which always resolves to one: a picked or launch-named
 *   avatar, the agent's own, or one dealt stably from the team's pack. `persona.id` is null until
 *   personas exist as their own records; today a persona is the session's name and avatar.
 * - **context**: the task it serves (its latest progress note, else its story, else how it was
 *   started), who asked (its lead agent, else the person; with the message when one is known),
 *   step N of M from `signal_progress`, and the current action's `why`.
 * - **waiting**: when the host's needs-you set holds the session (passed in as its
 *   `AgentWaiting`; presence never decides it), the reason (the set's kind: question, permission,
 *   merge…), its question or else its latest note, and what it is blocked on (the held action from
 *   its log, when there is one).
 */
import { resolveAgentFace, type AgentFace } from "@/features/viewer/lib/agent-list-view";
import type { AgentWaiting } from "@/features/viewer/lib/agent-waiting";
import type { AgentSessionRow, SessionProgress } from "@/tauri/commands";
import { presenceStateOf, type AgentPresence, type PresenceState } from "./presence-model";

interface PresenceAskedBy {
  kind: "person" | "agent";
  /** The lead agent's handle; null for the person. */
  handle: string | null;
  /** The inbox message the task came in, when it is known. */
  messageId: number | null;
}

interface PresenceContext {
  task: string | null;
  askedBy: PresenceAskedBy;
  step: { n: number; of: number } | null;
  why: string | null;
}

interface PresenceWaiting {
  /** What it waits on, as the needs-you set says: question, permission, merge, capped, failed. */
  reason: AgentWaiting["kind"];
  /** The agent's question or note, as it wrote it (untrusted text). */
  text: string | null;
  /** The action it is held on: the app, the verb or control, and its why. */
  blockedOn: { app: string | null; what: string; why: string | null } | null;
}

/** Who the agent appears as. */
interface PresencePersona {
  id: string | null;
  name: string;
  face: AgentFace;
}

/** What runs: the session's handle and its agent definition (capabilities), when known. */
interface PresenceAgent {
  handle: string;
  definition: string | null;
}

export interface PresenceItem {
  /** The role it fills ({@link roleKeyOf}): what the tree keys on. `session` is the current one. */
  role: string;
  session: string;
  persona: PresencePersona;
  agent: PresenceAgent;
  state: PresenceState;
  tile: string | null;
  rect: AgentPresence["rect"];
  context: PresenceContext;
  waiting: PresenceWaiting | null;
}

export type PresenceRow = Pick<
  AgentSessionRow,
  | "handle"
  | "sessionId"
  | "avatar"
  | "agentRevision"
  | "displayName"
  | "rowNames"
  | "effectiveStatus"
  | "launcher"
  | "startedWith"
  | "queueRole"
> & { storyId?: string | null };

/**
 * The role an agent session fills: the key presence's tree, roster and briefings are built on, so a
 * new session that takes over the role (a handoff or a refresh) keeps its place, face and thread.
 * It is the claimed role (`register_role`/`role_take`), which survives a move to another tab, else
 * the tab's handle, which never changes across a refresh in that tab.
 */
export function roleKeyOf(row: Pick<PresenceRow, "queueRole" | "handle">): string {
  return row.queueRole?.trim() || row.handle;
}

const BLOCKING_PHASES = new Set(["held", "started"]);

/** The presence item for one agent session. `presence` is null for an agent that has not acted
 *  in a tile yet; `askedIn` is the message its task came in, when the engine knows it. */
export function presenceItemOf(input: {
  row: PresenceRow;
  presence: AgentPresence | null;
  /** The needs-you set's item for this session, when the set holds it (`useAgentWaitingStore`). */
  waiting?: AgentWaiting | null;
  progress?: SessionProgress | null;
  askedIn?: number | null;
  faces?: Parameters<typeof resolveAgentFace>[1]["faces"];
}): PresenceItem {
  const { row, presence, progress } = input;
  const name = row.rowNames?.primary || row.displayName || presence?.agent || row.handle;
  const status = presenceStateOf(row.effectiveStatus, !!input.waiting);
  // Paused by the person overrides working; it never hides needs-you or stuck.
  const state =
    presence?.paused && (status === "working" || status === "thinking") ? "paused" : status;
  const note = progress?.note?.trim() || null;
  const task =
    note ??
    (row.rowNames?.source === "progress" ? row.rowNames.secondary : null) ??
    row.storyId ??
    row.startedWith?.trim() ??
    null;
  const step =
    progress?.step !== undefined && progress.total !== undefined && progress.total > 0
      ? { n: progress.step, of: progress.total }
      : null;
  const last = presence?.log[presence.log.length - 1];
  const held = last && BLOCKING_PHASES.has(last.phase) ? last : undefined;
  return {
    role: roleKeyOf(row),
    session: row.sessionId ?? presence?.session ?? row.handle,
    persona: { id: null, name, face: resolveAgentFace(row, { name, faces: input.faces }) },
    agent: { handle: row.handle, definition: row.agentRevision?.trim() || null },
    state,
    tile: presence?.tile ?? null,
    rect: presence?.rect ?? null,
    context: {
      task: task || null,
      askedBy: {
        kind: row.launcher ? "agent" : "person",
        handle: row.launcher ?? null,
        messageId: input.askedIn ?? null,
      },
      step,
      why: presence?.why ?? null,
    },
    waiting:
      state === "waiting"
        ? {
            reason: input.waiting!.kind,
            text: input.waiting!.question ?? note,
            blockedOn: held ? { app: held.app, what: held.what, why: held.why } : null,
          }
        : null,
  };
}
