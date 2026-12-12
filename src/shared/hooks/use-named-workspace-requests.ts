// SPDX-License-Identifier: MIT
import { getActiveTeamKey } from "@/shared/lib/team-key";
import {
  filterWorkspaceRows,
  isFiltered,
  type WorkspaceListFilter,
} from "@/shared/lib/workspace-list-filter";
import { parentMapOf } from "@/features/workspaces-nav/lib/workspace-placement";
import { handlePaneRequest } from "@/features/shell/slots/pane-workspaces";
import { useEffect } from "react";
import { listenScoped } from "@/shared/windows/listen-scoped";

import { handleFileRequest } from "@/features/viewer/lib/file-ops";
import {
  deleteNamedWorkspaceTile,
  runningInNamedWorkspace,
  stopNamedWorkspace,
  workingInNamedWorkspace,
} from "@/features/viewer/lib/named-workspaces-app";
import { handleTileGroupRequest } from "@/features/viewer/lib/tile-group-requests";
import { handleWorkspaceRequest, teamOf } from "@/features/viewer/lib/workspace-requests";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { logger } from "@/shared/lib/logger";
import {
  createNamedWorkspace,
  deleteNamedWorkspace,
  FOREMAN_WORKSPACE_STAYS,
  namedWorkspaceById,
  namedWorkspaceByName,
  namedWorkspaceRows,
  openNamedWorkspace,
  setNamedWorkspaceAgents,
  type NamedWorkspaceAgent,
  type NamedWorkspaceRow,
} from "@/shared/stores/named-workspaces";
import { holdNamedWorkspaceRequest, resolveNamedWorkspaceRequest } from "@/tauri/commands";
import { NAMED_WORKSPACE_REQUEST_EVENT, type NamedWorkspaceRequestPayload } from "@/tauri/events";

/** A store row as the MCP tools see it: the creator flattened to the session that made it, and
 *  `running` the live tabs it holds, which the delete rule reads. */
type NamedWorkspaceWireRow = NamedWorkspaceRow & { createdBySession?: string; running: number };

function toWire(row: NamedWorkspaceRow): NamedWorkspaceWireRow {
  const running = runningInNamedWorkspace(row.id);
  return typeof row.createdBy === "string"
    ? { ...row, running }
    : { ...row, running, createdBySession: row.createdBy.agentSession };
}

function rowOf(id: unknown): NamedWorkspaceRow {
  const row = typeof id === "string" ? namedWorkspaceById(id) : undefined;
  if (!row) throw new Error(`No workspace ${String(id)}`);
  return row;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * Run one MCP named-workspace request against the store and return its reply. `close` stops a
 * workspace's agents and terminals and keeps it listed, closed (asking first, through
 * `confirmationNeeded`, when an agent is working); `delete` removes one, which Rust has already checked (only its creator,
 * and with the person's confirmation when anything runs in it). `list` adds `running`, the
 * live tabs it holds, for that check. The Foreman workspace's close and delete are refused with
 * the reason.
 */
export async function handleNamedWorkspaceRequest(
  op: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (op) {
    case "list": {
      const rows = namedWorkspaceRows().map(toWire);
      const filter: WorkspaceListFilter = {
        open: typeof args.open === "boolean" ? args.open : undefined,
        parent: typeof args.parent === "string" ? args.parent.trim() : undefined,
        query: text(args.query),
        limit: typeof args.limit === "number" && args.limit > 0 ? args.limit : undefined,
        cursor: text(args.cursor),
      };
      // No filter: the reply as it always was, every row.
      if (!isFiltered(filter)) return rows;
      const parents = parentMapOf(getActiveTeamKey());
      return filterWorkspaceRows(rows, filter, (id) => parents[id]);
    }
    case "ensure": {
      const name = text(args.name);
      if (!name) throw new Error("A workspace needs a name");
      const found = namedWorkspaceByName(name);
      if (found) {
        if (!found.open) openNamedWorkspace(found.id);
        return { ...toWire(rowOf(found.id)), created: false };
      }
      const session = text(args.createdBySession);
      const cwd = text(args.cwd);
      const id = createNamedWorkspace({
        name,
        ...(cwd ? { cwd } : {}),
        createdBy: session ? { agentSession: session } : "person",
      });
      return { ...toWire(rowOf(id)), created: true };
    }
    case "addAgent": {
      const row = rowOf(args.id);
      const sessionId = text(args.sessionId);
      const handle = text(args.handle);
      const agent: NamedWorkspaceAgent = {
        agentKey: text(args.agentKey) ?? "builtin/claude",
        cwd: text(args.cwd) ?? row.cwd ?? "",
        ...(sessionId ? { sessionId } : {}),
        ...(handle ? { handle } : {}),
        launchedHere: true,
      };
      // The tab may already be recorded from the workspace's running tabs: it gains the
      // launch's names in place.
      const known = sessionId ? row.agents.findIndex((a) => a.sessionId === sessionId) : -1;
      setNamedWorkspaceAgents(
        row.id,
        known < 0
          ? [...row.agents, agent]
          : row.agents.map((a, i) => (i === known ? { ...a, ...agent } : a)),
      );
      return { id: row.id, agents: rowOf(row.id).agents.length };
    }
    case "close": {
      const row = rowOf(args.id);
      if (isForemanWorkspaceId(row.id)) throw new Error(FOREMAN_WORKSPACE_STAYS);
      // As the Workspaces list closes: a deliberate stop of its agents and terminals, never of a
      // working agent without the person's yes.
      const working = workingInNamedWorkspace(row.id);
      if (working.length > 0 && args.confirm !== true)
        return { id: row.id, status: "confirmationNeeded", working };
      stopNamedWorkspace(row.id);
      return { id: row.id, status: "closed" };
    }
    case "delete": {
      const row = rowOf(args.id);
      if (isForemanWorkspaceId(row.id)) throw new Error(FOREMAN_WORKSPACE_STAYS);
      // As the Workspaces list deletes: an open one closes, the agents launched into it stop,
      // and its child workspaces move up a level.
      await deleteNamedWorkspaceTile(teamOf(args), row.id);
      // With tiles off nothing is open to close: the record still goes.
      if (namedWorkspaceById(row.id)) await deleteNamedWorkspace(row.id);
      return { id: row.id, status: "deleted" };
    }
    default:
      if (op.startsWith("tile.")) return handleTileGroupRequest(op, args);
      if (op.startsWith("pane.")) return handlePaneRequest(op, args);
      if (op.startsWith("file.")) return handleFileRequest(op, args);
      if (op.startsWith("workspace.")) return handleWorkspaceRequest(op, args);
      throw new Error(`Unknown workspace request ${op}`);
  }
}

/** Ops that can outlast the tool's 20-second wait while the window works on them: a close that
 *  asks the person first (a shell's confirm), an export that renders. They are held at once, so
 *  the tool waits for the person's answer rather than report a window that did not answer. */
const HELD_OPS = new Set(["tile.close", "file.export"]);

/** Answer one request: the reply, or the error it hit, goes back to the waiting tool. */
export async function answerNamedWorkspaceRequest(
  payload: NamedWorkspaceRequestPayload,
  reply: typeof resolveNamedWorkspaceRequest = resolveNamedWorkspaceRequest,
  hold: typeof holdNamedWorkspaceRequest = holdNamedWorkspaceRequest,
): Promise<void> {
  let result: unknown = null;
  let error: string | null = null;
  if (HELD_OPS.has(payload.op))
    await hold(payload.requestId).catch((e: unknown) =>
      logger.warn("mcp", `named workspace hold ${payload.requestId} failed: ${String(e)}`),
    );
  try {
    result = await handleNamedWorkspaceRequest(payload.op, payload.args ?? {});
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await reply(payload.requestId, result, error).catch((e: unknown) =>
    logger.warn("mcp", `named workspace reply ${payload.requestId} failed: ${String(e)}`),
  );
}

/** Mount the MCP named-workspace request listener once at app root (App.tsx). */
export function useNamedWorkspaceRequests(): void {
  useEffect(() => {
    const unlisten = listenScoped<NamedWorkspaceRequestPayload>(
      NAMED_WORKSPACE_REQUEST_EVENT,
      "main-only",
      (event) => {
        void answerNamedWorkspaceRequest(event.payload);
      },
    );
    return () => {
      unlisten.then(safeUnlisten).catch(() => {});
    };
  }, []);
}
