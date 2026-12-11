// SPDX-License-Identifier: MIT
/**
 * Agent presence, read from one stream: the platform action events Rust emits as
 * `app:action-event` (`src-tauri/src/apps/actions.rs`), each naming its agent in `by`, and the
 * session status the agents list already shows. Pure: the store and the listener live beside it.
 *
 * Per agent session it keeps where the agent last acted (tile, app, target), what it did and why,
 * and a short log of its steps, which the strip and Recap replay. An event with no `by` is the
 * person's own (a tile calling its verb) and is never presence.
 */
import type { AgentStatus } from "@/shared/lib/agent-status-config";

/** The states presence draws, one mark each: working, thinking, waiting for you, done, paused,
 *  stuck. */
export type PresenceState =
  | "working"
  | "thinking"
  | "waiting"
  | "done"
  | "paused"
  | "stuck"
  | "idle";

/** Who acted, as the event names it. */
interface ActionActor {
  agent: string;
  session: string;
}

/** One `app:action-event` payload: a view action (declared or generic) or an app verb. */
export interface ActionEvent {
  kind: "view-action" | "app-verb";
  /** `started`, `step` (a paced op's progress, with `rect`) or `finished` for a view action;
   *  `paused`/`resumed` when the person pauses or resumes the agent;
   *  `held`, `cancelled`, `sent` or `failed` for a verb. */
  phase: string;
  /** The frame id or host tile key; a verb event has none. */
  tile?: string;
  app?: string | null;
  target?: Record<string, unknown>;
  what?: unknown;
  why?: string | null;
  by?: ActionActor;
  at: number;
  ok?: boolean;
  status?: string;
  reason?: string;
  /** On a `step`: the target's box, relative to the tile. */
  rect?: { x: number; y: number; w: number; h: number };
  /** On a `step`: the driver's step (`moving`, `acting`, `yielded`, `done`). */
  step?: string;
  /** On a `step`: the same step measured again (its element scrolled or reflowed), so only its
   *  rect is news: never a new step, and its time stays. */
  follow?: boolean;
}

/** One step in an agent's log. A started step takes its outcome when its `finished` arrives. */
export interface PresenceStep {
  kind: ActionEvent["kind"];
  tile: string | null;
  app: string | null;
  target: Record<string, unknown> | null;
  what: string;
  why: string | null;
  phase: string;
  ok?: boolean;
  at: number;
}

export interface AgentPresence {
  session: string;
  agent: string;
  /** Where it last acted: a verb event keeps the tile of the step before it. */
  tile: string | null;
  app: string | null;
  target: Record<string, unknown> | null;
  what: string;
  why: string | null;
  at: number;
  /** Paused by the person (talking to it at its cursor); its next action waits. */
  paused: boolean;
  /** The target's box in its tile, from the latest driver step; null until a step names one. */
  rect: { x: number; y: number; w: number; h: number } | null;
  /** The latest driver step's name (`moving`, `acting`, …); null for any other event. */
  step: string | null;
  /** Newest last, at most {@link PRESENCE_LOG_MAX}. */
  log: PresenceStep[];
}

export type PresenceBySession = Readonly<Record<string, AgentPresence>>;

/** How many steps an agent's log keeps. */
export const PRESENCE_LOG_MAX = 50;

/** How long a done card stays while the person works elsewhere (in another tile or workspace). */
export const DONE_ELSEWHERE_MS = 30_000;

const whatOf = (what: unknown): string => (typeof what === "string" ? what : "");

/** The presence after `event`: the same object when the event is not presence. */
export function applyActionEvent(
  bySession: PresenceBySession,
  event: ActionEvent,
): PresenceBySession {
  const by = event.by;
  if (!by?.session) return bySession;
  const prev = bySession[by.session];
  if (event.phase === "paused" || event.phase === "resumed") {
    // A pause names no target: it changes the state, not where the agent is or its log.
    if (!prev) return bySession;
    return { ...bySession, [by.session]: { ...prev, paused: event.phase === "paused" } };
  }
  // The same step measured again: its target moved in its tile, and nothing else changed.
  if (event.phase === "step" && event.follow) {
    if (!prev || !event.rect || (event.tile && event.tile !== prev.tile)) return bySession;
    return { ...bySession, [by.session]: { ...prev, rect: event.rect } };
  }
  const tile = event.tile ?? prev?.tile ?? null;
  const step: PresenceStep = {
    kind: event.kind,
    tile,
    app: event.app ?? prev?.app ?? null,
    target: event.target ?? null,
    what: whatOf(event.what),
    why: event.why ?? null,
    phase: event.phase,
    ...(event.ok === undefined ? {} : { ok: event.ok }),
    at: event.at,
  };
  const log = [...(prev?.log ?? [])];
  const last = log[log.length - 1];
  if (event.phase === "step") {
    // A driver step moves the agent within its op: its position, never a log entry.
  } else if (
    event.phase === "finished" &&
    last?.phase === "started" &&
    last.tile === step.tile &&
    last.what === step.what
  ) {
    log[log.length - 1] = { ...last, phase: "finished", ok: step.ok, at: step.at };
  } else {
    log.push(step);
  }
  return {
    ...bySession,
    [by.session]: {
      session: by.session,
      agent: by.agent,
      tile,
      app: step.app,
      target: step.target ?? prev?.target ?? null,
      what: step.what,
      why: step.why ?? prev?.why ?? null,
      at: event.at,
      paused: prev?.paused ?? false,
      rect:
        event.rect ?? (event.phase === "step" || tile === prev?.tile ? (prev?.rect ?? null) : null),
      step: event.phase === "step" && typeof event.step === "string" ? event.step : null,
      log: log.slice(-PRESENCE_LOG_MAX),
    },
  };
}

/** The presence state for a session's status, as the agents list reports it. `waiting` is whether
 *  the session is in the needs-you set (the host derives it once; presence only reads it). A
 *  failed, crashed, errored, dropped or stalled session is stuck (its own mark), though the
 *  needs-you count still holds it. `paused` is presence's own: an agent paused while the person
 *  talks to it. */
export function presenceStateOf(status: AgentStatus | undefined, waiting: boolean): PresenceState {
  switch (status) {
    case "failed":
    case "crashed":
    case "errored":
    case "dropped":
    case "stalled":
      return "stuck";
    default:
      break;
  }
  if (waiting) return "waiting";
  switch (status) {
    case "running":
    case "tool-running":
      return "working";
    case "thinking":
      return "thinking";
    case "completed":
    case "done":
      return "done";
    default:
      return "idle";
  }
}

/** Whether a done card is gone: the person acknowledged it, or has worked elsewhere for
 *  {@link DONE_ELSEWHERE_MS} since it appeared. `elsewhereSince` is null while the person is
 *  in the agent's tile. */
export function doneCardExpired(card: {
  acked: boolean;
  elsewhereSince: number | null;
  now: number;
}): boolean {
  if (card.acked) return true;
  return card.elsewhereSince !== null && card.now - card.elsewhereSince >= DONE_ELSEWHERE_MS;
}
