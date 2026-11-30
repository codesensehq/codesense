// SPDX-License-Identifier: MIT
/**
 * The session an agent tile key names. An agent key is `agent:<org>:<team>/<name>`, where
 * `<name>` is the slash-free last segment of the agent's session handle
 * `_worker/<org>/<team>/<name>`, unique within its team; the key never carries the handle's
 * slashes. This resolves a key back to that handle and the session running under it, read from
 * the app's session list (`useInboxSessions`). A handle can be reused by a later run, so the
 * answer is read again for each check, never kept. The other way, a terminal's session names
 * its tile key: an agent's key, or the session id for a shell.
 */
import type { SessionListRow } from "@/tauri/commands";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

export type AgentKeySession =
  | { state: "running"; handle: string; sessionId: string }
  | { state: "exited"; handle: string }
  /** No agent of that handle is listed, the session list is not read yet, or the key is not an
   *  agent key. */
  | { state: "unknown" };

const UNKNOWN: AgentKeySession = { state: "unknown" };

/** The session handle an agent key names, or null for any other key. */
export function handleOfAgentKey(key: string): string | null {
  const ref = tileRefOfKey(key);
  return ref?.kind === "agent" ? `_worker/${ref.org}/${ref.team}/${ref.name}` : null;
}

/** The agent key a session handle names, or null for a handle no agent has. */
export function agentKeyOfHandle(handle: string): string | null {
  const parts = handle.split("/");
  if (parts[0] !== "_worker" || parts.length < 4) return null;
  const [team, name] = parts.slice(-2);
  const key = `agent:${parts.slice(1, -2).join("/")}:${team}/${name}`;
  return handleOfAgentKey(key) === handle ? key : null;
}

/** The tile key of the terminal running `sessionId`: its agent's key when `rows` list it under
 *  an agent's handle, else the session id, a shell's key. */
export function terminalTileKeyOf(
  sessionId: string,
  rows: readonly SessionListRow[] | null,
): string {
  const row = rows?.find((r) => r.sessionId === sessionId);
  return (row && agentKeyOfHandle(row.handle)) ?? sessionId;
}

/** The session `key` names in `rows` (null while the list is not read). */
export function sessionOfAgentKey(
  key: string,
  rows: readonly SessionListRow[] | null,
): AgentKeySession {
  const handle = handleOfAgentKey(key);
  if (!handle || !rows) return UNKNOWN;
  const row = rows.find((r) => r.handle === handle);
  if (!row) return UNKNOWN;
  if (row.state === "exited") return { state: "exited", handle };
  return row.sessionId ? { state: "running", handle, sessionId: row.sessionId } : UNKNOWN;
}

/** The running session `key` names in `rows`, or null (exited, unknown, or the list not read). */
export function runningSessionOfAgentKey(
  key: string,
  rows: readonly SessionListRow[] | null,
): string | null {
  const found = sessionOfAgentKey(key, rows);
  return found.state === "running" ? found.sessionId : null;
}
