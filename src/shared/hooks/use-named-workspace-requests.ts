// SPDX-License-Identifier: MIT
import { useEffect } from "react";
import { listenScoped } from "@/shared/windows/listen-scoped";

import { handleFileRequest } from "@/features/viewer/lib/file-ops";
import { handleTileGroupRequest } from "@/features/viewer/lib/tile-group-requests";
import { handleWorkspaceRequest } from "@/features/viewer/lib/workspace-requests";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { logger } from "@/shared/lib/logger";
import {
  closeNamedWorkspace,
  createNamedWorkspace,
  FOREMAN_WORKSPACE_STAYS,
  namedWorkspaceById,
  namedWorkspaceByName,
  namedWorkspaceRows,
  openNamedWorkspace,
  saveNamedWorkspace,
  setNamedWorkspaceAgents,
  type NamedWorkspaceAgent,
  type NamedWorkspaceRow,
} from "@/shared/stores/named-workspaces";
import { resolveNamedWorkspaceRequest } from "@/tauri/commands";
import { NAMED_WORKSPACE_REQUEST_EVENT, type NamedWorkspaceRequestPayload } from "@/tauri/events";

/** A store row as the MCP tools see it: the creator flattened to the session that made it. */
type NamedWorkspaceWireRow = NamedWorkspaceRow & { createdBySession?: string };

function toWire(row: NamedWorkspaceRow): NamedWorkspaceWireRow {
  return typeof row.createdBy === "string"
    ? row
    : { ...row, createdBySession: row.createdBy.agentSession };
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
 * Run one MCP named-workspace request against the store and return its reply. The close
 * rule (who may discard unprompted) was decided in Rust; `action` says what to do:
 * `discard` throws it away, `close` closes a saved one, `ask` shows the person Save /
 * Discard / Cancel and answers `asked` at once, without waiting for the choice. The Foreman
 * workspace's close is refused with the reason.
 */
export async function handleNamedWorkspaceRequest(
  op: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (op) {
    case "list":
      return namedWorkspaceRows().map(toWire);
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
    case "save": {
      const row = rowOf(args.id);
      await saveNamedWorkspace(row.id);
      return { id: row.id, status: "saved" };
    }
    case "close": {
      const row = rowOf(args.id);
      // Refused whatever the action, so the tool hears why rather than "asked" or "cancelled".
      if (isForemanWorkspaceId(row.id)) throw new Error(FOREMAN_WORKSPACE_STAYS);
      if (args.action === "ask") {
        closeNamedWorkspace(row.id, { interactive: true }).catch((e: unknown) =>
          logger.warn("mcp", `workspace_close of ${row.id} failed: ${String(e)}`),
        );
        return { id: row.id, status: "asked" };
      }
      const outcome = await closeNamedWorkspace(row.id, {
        discard: args.action === "discard",
        interactive: false,
      });
      return { id: row.id, status: outcome };
    }
    default:
      if (op.startsWith("tile.")) return handleTileGroupRequest(op, args);
      if (op.startsWith("file.")) return handleFileRequest(op, args);
      if (op.startsWith("workspace.")) return handleWorkspaceRequest(op, args);
      throw new Error(`Unknown workspace request ${op}`);
  }
}

/** Answer one request: the reply, or the error it hit, goes back to the waiting tool. */
export async function answerNamedWorkspaceRequest(
  payload: NamedWorkspaceRequestPayload,
  reply: typeof resolveNamedWorkspaceRequest = resolveNamedWorkspaceRequest,
): Promise<void> {
  let result: unknown = null;
  let error: string | null = null;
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
