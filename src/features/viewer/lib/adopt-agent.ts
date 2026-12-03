// SPDX-License-Identifier: MIT
/**
 * A click on a running agent that sits in no workspace adopts it into the current named
 * workspace: it is recorded there as not launched there, so Discard never stops it, and its tab
 * moves in. With no named workspace open, or the current one the Foreman's, it goes into a new
 * "Untitled ‹n›". The agent keeps running in the same session throughout; it is never stopped
 * or relaunched.
 */
import { isForemanAgent } from "@/features/foreman/open-foreman";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import {
  namedWorkspaceById,
  setNamedWorkspaceAgents,
  type NamedWorkspaceAgent,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

import { joinAgentList, useAgentListProjectionStore } from "./agent-list-projection";
import {
  activeNamedWorkspace,
  expectAgentTab,
  newNamedWorkspace,
  TERMINAL_AGENT,
} from "./named-workspaces-app";
import { readShowInputs, resolveAgentShow, showAgent, type ShowOutcome } from "./show-agent";

/** Whether the agent running in `sessionId` (or under `handle`) is listed in no workspace of
 *  `teamKey`: the Workspaces list's "No workspace" row. */
export function sitsInNoWorkspace(teamKey: string, row: AgentSessionRow): boolean {
  const projection = useAgentListProjectionStore.getState();
  const viewer = useViewerStore.getState();
  const nodes = joinAgentList(
    projection.references,
    projection.sessions ?? [],
    viewer.workspaces,
    viewer.softClosedWorkspaces,
  ).get(teamKey);
  const stack = [...(nodes ?? [])];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.row.handle === row.handle || (row.sessionId && node.row.sessionId === row.sessionId))
      return !node.workspace;
    stack.push(...node.children);
  }
  return false;
}

/** Whether named workspace `id` is the Foreman's: the Foreman made it or runs in it. */
export function isForemanWorkspace(id: string, sessions: readonly AgentSessionRow[]): boolean {
  const row = namedWorkspaceById(id);
  if (!row) return false;
  if (row.agents.some((a) => isForemanAgent(a.agentKey))) return true;
  const creator = typeof row.createdBy === "string" ? null : row.createdBy.agentSession;
  return sessions.some(
    (s) =>
      isForemanAgent(s.agentRevision) &&
      ((creator && (s.sessionId === creator || s.handle === creator)) ||
        (s.sessionId && row.agents.some((a) => a.sessionId === s.sessionId))),
  );
}

/** The record an adopted agent gets: never launched there, so Discard leaves it running. */
export function adoptedAgent(
  row: AgentSessionRow,
  sessionId: string,
  cwd: string,
  prior?: NamedWorkspaceAgent,
): NamedWorkspaceAgent {
  const name = row.displayName?.trim();
  return {
    ...prior,
    agentKey: prior?.agentKey ?? row.agentRevision?.split("@")[0] ?? TERMINAL_AGENT,
    cwd: prior?.cwd ?? row.workspace ?? cwd,
    ...(name && !prior?.name ? { name } : {}),
    sessionId,
    handle: row.handle,
    launchedHere: false,
  };
}

/** Records `row` in workspace `id` as adopted, in place of any record of its session. */
function record(id: string, row: AgentSessionRow, sessionId: string): void {
  const ws = namedWorkspaceById(id);
  if (!ws) return;
  const prior = ws.agents.find((a) => a.sessionId === sessionId);
  const agent = adoptedAgent(row, sessionId, ws.cwd ?? "", prior);
  expectAgentTab(sessionId);
  setNamedWorkspaceAgents(id, [...ws.agents.filter((a) => a.sessionId !== sessionId), agent]);
}

/** Drops the record of `sessionId` from workspace `id`, when its tab never came in. */
function unrecord(id: string, sessionId: string): void {
  const ws = namedWorkspaceById(id);
  if (!ws?.agents.some((a) => a.sessionId === sessionId)) return;
  setNamedWorkspaceAgents(
    id,
    ws.agents.filter((a) => a.sessionId !== sessionId),
  );
}

/**
 * Adopts running agent `row`, which sits in no workspace, into the current named workspace (or
 * a new "Untitled ‹n›") and shows it there. One that can't be adopted here (tiles off, ended,
 * still starting, headless, on another machine, or with a tab on a tile) is shown as any click
 * shows it.
 */
export async function adoptAgentIntoWorkspace(
  teamKey: string,
  row: AgentSessionRow,
): Promise<ShowOutcome> {
  const sessionId = row.sessionId;
  const plan = sessionId ? resolveAgentShow(row, readShowInputs(row, teamKey)) : null;
  if (!sessionId || plan?.kind !== "adopt" || !(await tilesEnabled()))
    return showAgent(row, { teamKey });
  const sessions = useAgentListProjectionStore.getState().sessions ?? [];
  const current = activeNamedWorkspace(teamKey);
  const id =
    current && !isForemanWorkspace(current, sessions) ? current : await newNamedWorkspace(teamKey);
  if (!id) return showAgent(row, { teamKey });
  // Recorded before its tab moves in, so the tab joins as adopted rather than launched here.
  record(id, row, sessionId);
  const outcome = await showAgent(row, { teamKey, into: id });
  if ("shown" in outcome && outcome.shown === "adopted") record(id, row, sessionId);
  else unrecord(id, sessionId);
  return outcome;
}
