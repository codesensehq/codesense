// SPDX-License-Identifier: MIT
/**
 * A click on a running agent whose session names no workspace of its own (a CLI started by hand
 * outside any workspace) adopts it into the current named workspace: it is recorded there as not
 * launched there, so Discard never stops it, and its tab moves in. With no named workspace open,
 * or the current one the Foreman's or a story's, it goes into a new "Untitled ‹n›". The record
 * is what places it from then on, so the next click keeps it there. The agent keeps running in
 * the same session throughout; it is never stopped or relaunched.
 */
import { isForemanAgent } from "@/features/foreman/open-foreman";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import {
  namedWorkspaceById,
  namedWorkspaceRows,
  setNamedWorkspaceAgents,
  type NamedWorkspaceAgent,
} from "@/shared/stores/named-workspaces";
import type { AgentSessionRow } from "@/tauri/commands";

import { useAgentListProjectionStore } from "./agent-list-projection";
import {
  activeNamedWorkspace,
  expectAgentTab,
  newNamedWorkspace,
  TERMINAL_AGENT,
} from "./named-workspaces-app";

/** What an adoption record reads of the session's row. */
export type AdoptedRow = Pick<AgentSessionRow, "handle"> &
  Partial<Pick<AgentSessionRow, "agentRevision" | "workspace" | "displayName">>;

/** The named workspace whose record lists `sessionId` (launched there or adopted into it), or
 *  undefined. One launched there comes before one it was adopted into. */
export function namedWorkspaceOfSession(sessionId: string | null | undefined): string | undefined {
  if (!sessionId) return undefined;
  const rows = namedWorkspaceRows().filter((r) => r.agents.some((a) => a.sessionId === sessionId));
  const launched = rows.find((r) =>
    r.agents.some((a) => a.sessionId === sessionId && a.launchedHere !== false),
  );
  return (launched ?? rows[0])?.id;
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
  row: AdoptedRow,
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

/** Records `row` in workspace `id` as adopted, in place of any record of its session, before
 *  its tab moves in, so the tab joins as adopted rather than launched here. */
export function recordAdoption(id: string, row: AdoptedRow, sessionId: string): void {
  const ws = namedWorkspaceById(id);
  if (!ws) return;
  const prior = ws.agents.find((a) => a.sessionId === sessionId);
  const agent = adoptedAgent(row, sessionId, ws.cwd ?? "", prior);
  expectAgentTab(sessionId);
  setNamedWorkspaceAgents(id, [...ws.agents.filter((a) => a.sessionId !== sessionId), agent]);
}

/** Drops the record of `sessionId` from workspace `id`, when its tab never came in. */
export function dropAdoption(id: string, sessionId: string): void {
  const ws = namedWorkspaceById(id);
  if (!ws?.agents.some((a) => a.sessionId === sessionId)) return;
  setNamedWorkspaceAgents(
    id,
    ws.agents.filter((a) => a.sessionId !== sessionId),
  );
}

/**
 * The named workspace a session with no workspace of its own is adopted into: the current named
 * workspace, else a new "Untitled ‹n›" when the current one is the Foreman's, a story's or none.
 * Null with tiles off, or when no workspace could be opened.
 */
export async function adoptionWorkspace(teamKey: string): Promise<string | null> {
  if (!(await tilesEnabled())) return null;
  const sessions = useAgentListProjectionStore.getState().sessions ?? [];
  const current = activeNamedWorkspace(teamKey);
  const usable =
    current && !isForemanWorkspace(current, sessions) && !namedWorkspaceById(current)?.storyId;
  return usable ? current : await newNamedWorkspace(teamKey);
}
