// SPDX-License-Identifier: MIT
/**
 * The words and choices of a tile that can't work: an agent that crashed, an agent whose machine
 * is offline, a view that failed or stopped updating, a diff whose worktree is gone. Each body
 * (`agent-failed-body.tsx`, `agent-offline-body.tsx`, `view-failed-body.tsx`,
 * `diff-gone-body.tsx`) reads its text and its actions from here, and so does the agent tile's ⋯
 * for its Stop… rule. No tile caption exists yet, so a body shows its doing-now line as its
 * headline.
 */
import { clockTime } from "@/features/machines/lib/machine-file-path";
import type { StatusMarkKind } from "@/shared/lib/status-mark";
import { exitWords } from "@/shared/lib/terminal-dot-words";

/** How a process ended, as its host reported it. */
export interface ExitFacts {
  code: number | null;
  signal?: string | null;
}

/** Why the agent stopped: its signal, else its exit code with the agent's own reason. */
export function crashReason(exit: ExitFacts | null, reason: string | null): string {
  const why = reason?.trim() || null;
  if (exit?.signal) return `Stopped by ${exitWords(exit)}`;
  if (exit && exit.code !== null) {
    return why ? `Exited with code ${exit.code}: ${why}` : `Exited with code ${exit.code}`;
  }
  return why ? `Exited: ${why}` : "Exited with an error";
}

/** "‹lead› was told at ‹time›." */
export function toldLine(lead: string, atMs: number): string {
  return `${lead} was told at ${clockTime(atMs)}.`;
}

export type CrashActionId = "ask" | "restart" | "open-cli" | "close";

export interface TileAction<Id extends string> {
  id: Id;
  label: string;
  primary: boolean;
}

/** Ask the launching lead first; with no lead, Restart leads. */
export function crashActions(lead: string | null): TileAction<CrashActionId>[] {
  const rest: TileAction<CrashActionId>[] = [
    { id: "restart", label: "Restart", primary: lead === null },
    { id: "open-cli", label: "Open CLI", primary: false },
    { id: "close", label: "Close tile", primary: false },
  ];
  return lead === null ? rest : [{ id: "ask", label: `Ask ${lead}`, primary: true }, ...rest];
}

/** The crashed agent's doing-now line. */
export function crashDoingNow(agent: string): string {
  return `${agent} exited with an error`;
}

export function offlineHeadline(machine: string): string {
  return `${machine} is offline. It may still be running there.`;
}

/** The offline agent's doing-now line. */
export function offlineCaption(agent: string, machine: string): string {
  return `${agent} on ${machine}, offline`;
}

export function offlineStopReason(machine: string): string {
  return `${machine} is offline: it can be stopped once it reconnects.`;
}

/** What an agent tile can't do: run (it crashed) or be reached (its machine is offline). */
export type AgentTileProblem = { kind: "crashed" } | { kind: "offline"; machine: string };

/** The name an offline machine goes by when its label is unknown. */
const UNKNOWN_MACHINE = "Its machine";

export type StopItemRule =
  | { shown: false }
  | { shown: true; disabled: boolean; reason: string | null };

/** The ⋯ Stop… item: gone for a crashed agent (nothing runs), dimmed with why while its machine
 *  is offline, as it is otherwise. */
export function stopItemRule(state: AgentTileProblem | { kind: "running" }): StopItemRule {
  switch (state.kind) {
    case "crashed":
      return { shown: false };
    case "offline":
      return { shown: true, disabled: true, reason: offlineStopReason(state.machine) };
    case "running":
      return { shown: true, disabled: false, reason: null };
  }
}

/** The ⋯ Stop… item of a running agent tile, dimmed while `machine` is offline. */
export function agentStopRule(
  offline: boolean,
  machine: string | null,
): Extract<StopItemRule, { shown: true }> {
  return offline
    ? { shown: true, disabled: true, reason: offlineStopReason(machine ?? UNKNOWN_MACHINE) }
    : { shown: true, disabled: false, reason: null };
}

/** Which problem an agent tile has. An offline machine comes first: what it last said can't be
 *  confirmed until it reconnects. A clean end is no problem (the ended placeholder shows it). */
export function agentTileProblem(facts: {
  alive: boolean;
  crashed: boolean;
  inboxState: string | null;
  machine: string | null;
}): AgentTileProblem | null {
  if (facts.inboxState === "offline") {
    return { kind: "offline", machine: facts.machine ?? UNKNOWN_MACHINE };
  }
  return facts.crashed ? { kind: "crashed" } : null;
}

/** The mark an agent's tab shows for its problem. */
export function agentTabMark(problem: AgentTileProblem | null): "crashed" | "offline" | null {
  return problem?.kind ?? null;
}

/** A view that failed to load, or stopped updating since a time. */
export type ViewProblem = { kind: "failed"; message: string } | { kind: "stale"; sinceMs: number };

export type ViewActionId = "reload" | "open-source";

export interface ViewProblemCopy {
  mark: StatusMarkKind;
  headline: string;
  detail: string | null;
  actions: ViewActionId[];
}

/** A failed view offers Reload only; a stopped one, a hollow dot, Reload and its source. */
export function viewProblemCopy(problem: ViewProblem): ViewProblemCopy {
  if (problem.kind === "failed") {
    return {
      mark: "error",
      headline: "This view failed to load.",
      detail: problem.message,
      actions: ["reload"],
    };
  }
  return {
    mark: "ready",
    headline: `Not updating since ${clockTime(problem.sinceMs)}.`,
    detail: null,
    actions: ["reload", "open-source"],
  };
}

export function diffGoneCopy(prNumber: number | null): {
  headline: string;
  merged: string | null;
} {
  return {
    headline: "This worktree is gone",
    merged: prNumber === null ? null : `Its story merged in #${prNumber}.`,
  };
}
