// SPDX-License-Identifier: MIT
/**
 * The session an agent tile key names. An agent key is `agent:<org>:<team>/<name>`, where
 * `<name>` is the slash-free last segment of the agent's session handle
 * `_worker/<org>/<team>/<name>`, unique within its team; the key never carries the handle's
 * slashes. This resolves a key back to that handle and the session running under it, read from
 * the app's session list (`useInboxSessions`). A handle can be reused by a later run, so the
 * answer is read again for each check, never kept. The other way, a terminal's session names
 * its tile key: an agent's key, or the session id for a shell.
 *
 * A key names a role, not one session: when the session under the key has exited and a session of
 * the same saved agent was launched by it (a handoff), the key follows the chain to the newest
 * live session, so the tile never changes its key. A session follows only once its launcher has
 * exited; while the launcher runs, the session is a sibling with its own tile.
 *
 * A key whose handle no session has ever had (a worker runs under `<name>-<date>`, as a lead's
 * `sv-coordinator-20261209-0522`) names a live session of its saved agent instead: a row whose
 * `agent` is `<org>/<team>/<name>`, else, for a row that names no agent, a handle of the same org
 * and team that is the name and a date or id suffix, never a word (`dev-helper` is another agent).
 * Of several, the one the person last sent to, then the newest. Such a key is a pointer: the tile
 * holding it takes the session's own key (`liveKeyOfAgentKey`), so one session keeps one key.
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
  return (row && agentKeyOfHandle(rootRowOfRole(row, rows!).handle)) ?? sessionId;
}

/** The chain is followed this many sessions deep, the plan's last 10. */
const CHAIN_CAP = 10;

/** The session `from` hands off to: a live one of the same saved agent that `from` launched,
 *  once `from` has exited. Null for no successor (or a hand-started CLI, which has no agent). */
function successorOf(from: SessionListRow, rows: readonly SessionListRow[]): SessionListRow | null {
  if (from.state !== "exited" || !from.agent) return null;
  const launched = rows.filter(
    (r) => r !== from && r.agent === from.agent && r.launchedBy === from.handle && r.sessionId,
  );
  return [...launched].reverse().find((r) => r.state !== "exited") ?? launched.at(-1) ?? null;
}

/** The row the role of `row` runs now: `row`, or the newest live session its chain handed off to. */
function liveRowOfRole(row: SessionListRow, rows: readonly SessionListRow[]): SessionListRow {
  let tip = row;
  const seen = new Set([row.handle]);
  for (let hop = 0; hop < CHAIN_CAP; hop++) {
    const next = successorOf(tip, rows);
    if (!next || seen.has(next.handle)) break;
    seen.add(next.handle);
    tip = next;
  }
  // A chain that ended with no live session leaves the tile as it is today.
  return tip.state === "exited" ? row : tip;
}

/** The first session of the chain `row` is in: its launchers back while each has exited and runs
 *  the same saved agent. */
function rootRowOfRole(row: SessionListRow, rows: readonly SessionListRow[]): SessionListRow {
  let root = row;
  const seen = new Set([row.handle]);
  for (let hop = 0; hop < CHAIN_CAP && root.agent && root.launchedBy; hop++) {
    const launcher = rows.find(
      (r) => r.handle === root.launchedBy && r.agent === root.agent && r.state === "exited",
    );
    if (!launcher || seen.has(launcher.handle) || !agentKeyOfHandle(launcher.handle)) break;
    seen.add(launcher.handle);
    root = launcher;
  }
  return root;
}

/** A handle's tail after its name that marks a run of it: digits (a date, a time, a count) or a
 *  hex id, in dash-separated parts. A word is another agent's name. */
const RUN_SUFFIX = /^(?:-\d+)+$|^-[0-9a-f]{8}(?:-[0-9a-f]{4,12})*$/;

/** When the person last sent to a session, by its handle or session id (`noteSentTo`). */
const sentAt = new Map<string, number>();

/** Notes that the person sent to `to` (a handle or a session id) now. */
export function noteSentTo(to: string): void {
  sentAt.set(to, Date.now());
}

/** Forgets every send `noteSentTo` noted (tests). */
export function resetSentTo(): void {
  sentAt.clear();
}

function lastSentTo(row: SessionListRow): number {
  return Math.max(sentAt.get(row.handle) ?? 0, (row.sessionId && sentAt.get(row.sessionId)) || 0);
}

/** When a session started, as far as its id says (a run id carries its start in nanoseconds);
 *  0 when it says nothing. */
function startedOf(row: SessionListRow): number {
  const ns = /(\d{16,})/.exec(row.sessionId ?? "")?.[1];
  return ns ? Number(ns.slice(0, 13)) : 0;
}

/** Whether `row` runs the agent the key `ref` names without having its handle: by its saved
 *  agent, else by a run suffix on the key's name in the same org and team. */
function runsAgentOf(row: SessionListRow, ref: { org: string; team: string; name: string }) {
  if (row.agent) return row.agent === `${ref.org}/${ref.team}/${ref.name}`;
  const prefix = `_worker/${ref.org}/${ref.team}/${ref.name}`;
  return row.handle.startsWith(prefix) && RUN_SUFFIX.test(row.handle.slice(prefix.length));
}

/** The live sessions of the agent `key` names, its own handle's first, then the one the person
 *  last sent to, then the newest. Only sessions that have an agent key of their own are listed:
 *  the tile shows them under it. Empty for any other key or before the list is read. */
export function liveSessionsOfAgentKey(
  key: string,
  rows: readonly SessionListRow[] | null,
): SessionListRow[] {
  const ref = tileRefOfKey(key);
  if (ref?.kind !== "agent" || !rows) return [];
  const handle = handleOfAgentKey(key);
  const live = rows.filter(
    (r) =>
      r.state !== "exited" &&
      !!r.sessionId &&
      (r.handle === handle || runsAgentOf(r, ref)) &&
      agentKeyOfHandle(rootRowOfRole(r, rows).handle) !== null,
  );
  const order = new Map(live.map((r, i) => [r, i]));
  return live.sort(
    (a, b) =>
      Number(b.handle === handle) - Number(a.handle === handle) ||
      lastSentTo(b) - lastSentTo(a) ||
      startedOf(b) - startedOf(a) ||
      order.get(b)! - order.get(a)!,
  );
}

/** The own key of the live session a pointer key names: the key of a session of its agent when no
 *  session has had the key's handle. Null when the key names its session itself, or none runs. */
export function liveKeyOfAgentKey(
  key: string,
  rows: readonly SessionListRow[] | null,
): string | null {
  const handle = handleOfAgentKey(key);
  if (!handle || !rows || rows.some((r) => r.handle === handle)) return null;
  const [first] = liveSessionsOfAgentKey(key, rows);
  const own = first ? agentKeyOfHandle(rootRowOfRole(first, rows).handle) : null;
  return own && own !== key ? own : null;
}

/** The session `key` names in `rows` (null while the list is not read). */
export function sessionOfAgentKey(
  key: string,
  rows: readonly SessionListRow[] | null,
): AgentKeySession {
  const handle = handleOfAgentKey(key);
  if (!handle || !rows) return UNKNOWN;
  const named = rows.find((r) => r.handle === handle);
  if (!named) {
    const [live] = liveSessionsOfAgentKey(key, rows);
    return live?.sessionId
      ? { state: "running", handle: live.handle, sessionId: live.sessionId }
      : UNKNOWN;
  }
  const row = liveRowOfRole(named, rows);
  if (row.state === "exited") return { state: "exited", handle };
  return row.sessionId
    ? { state: "running", handle: row.handle, sessionId: row.sessionId }
    : UNKNOWN;
}

/** The running session `key` names in `rows`, or null (exited, unknown, or the list not read). */
export function runningSessionOfAgentKey(
  key: string,
  rows: readonly SessionListRow[] | null,
): string | null {
  const found = sessionOfAgentKey(key, rows);
  return found.state === "running" ? found.sessionId : null;
}

/** The handle of the session `key` shows now: the live session its chain handed off to, else the
 *  handle the key names. Null for a key that is not an agent key. */
export function shownHandleOfAgentKey(
  key: string,
  rows: readonly SessionListRow[] | null,
): string | null {
  const found = sessionOfAgentKey(key, rows);
  return found.state === "unknown" ? handleOfAgentKey(key) : found.handle;
}
