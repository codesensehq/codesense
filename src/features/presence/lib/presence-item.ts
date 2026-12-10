// SPDX-License-Identifier: MIT
/**
 * One presence item: everything a presence surface draws for an agent, joined from what CodeSense
 * already has, so no surface falls back to initials or a bare "needs you".
 *
 * - **identity**: the agent's name and its face from the avatar system (`resolveAgentFace`), which
 *   always resolves to a face: a picked or launch-named avatar, the agent's own, or one dealt
 *   stably from the team's pack.
 * - **context**: the task it serves (its latest progress note, else its story, else how it was
 *   started), who asked (its lead agent, else the person; with the message when one is known),
 *   step N of M from `signal_progress`, and the current action's `why`.
 * - **waiting**: when it needs you, the reason (the needs-you kind), its question or note, and
 *   what it is blocked on (the held action from its log, when there is one).
 */
import { resolveAgentFace, type AgentFace } from "@/features/viewer/lib/agent-list-view";
import type { NeedsYouKind } from "@/shared/lib/terminal-ai-status";
import type { AgentSessionRow, SessionProgress } from "@/tauri/commands";
import { presenceStateOf, type AgentPresence, type PresenceState } from "./presence-model";

export interface PresenceAskedBy {
  kind: "person" | "agent";
  /** The lead agent's handle; null for the person. */
  handle: string | null;
  /** The inbox message the task came in, when it is known. */
  messageId: number | null;
}

export interface PresenceContext {
  task: string | null;
  askedBy: PresenceAskedBy;
  step: { n: number; of: number } | null;
  why: string | null;
}

export interface PresenceWaiting {
  reason: NeedsYouKind;
  /** The agent's question or note, as it wrote it (untrusted text). */
  text: string | null;
  /** The action it is held on: the app, the verb or control, and its why. */
  blockedOn: { app: string | null; what: string; why: string | null } | null;
}

export interface PresenceItem {
  session: string;
  name: string;
  face: AgentFace;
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
  | "needsYouKind"
  | "launcher"
  | "startedWith"
> & { storyId?: string | null };

const BLOCKING_PHASES = new Set(["held", "started"]);

/** The presence item for one agent session. `presence` is null for an agent that has not acted
 *  in a tile yet; `askedIn` is the message its task came in, when the engine knows it. */
export function presenceItemOf(input: {
  row: PresenceRow;
  presence: AgentPresence | null;
  progress?: SessionProgress | null;
  askedIn?: number | null;
  faces?: Parameters<typeof resolveAgentFace>[1]["faces"];
}): PresenceItem {
  const { row, presence, progress } = input;
  const name = row.rowNames?.primary || row.displayName || presence?.agent || row.handle;
  const state = presenceStateOf(row.effectiveStatus);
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
    session: row.sessionId ?? presence?.session ?? row.handle,
    name,
    face: resolveAgentFace(row, { name, faces: input.faces }),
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
      state === "needs"
        ? {
            reason: row.needsYouKind ?? "attention",
            text: note,
            blockedOn: held ? { app: held.app, what: held.what, why: held.why } : null,
          }
        : null,
  };
}
