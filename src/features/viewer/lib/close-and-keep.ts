// SPDX-License-Identifier: MIT
/**
 * Close and keep a story workspace: its tiles close, its arrangement is saved to the story's
 * group file for the next open, and the workspace closes over today's `closeWorkspace`.
 *
 * - Before the story merges, the agents keep running: the workspace closes as a minimized shadow
 *   that keeps its terminals, and no session ends. `close_workspace {keepSessions:true}` lands
 *   here too.
 * - Once the story merged, closing ends the story's agents. A working agent is never ended
 *   silently: the close returns it as busy, and the closing line asks ("Close when ‹agent› is
 *   done", "End ‹agent› now", "Not now"); `endBusy` is "End ‹agent› now".
 *
 * Nothing is stored for done or closed: done is the story's stage, and a closed workspace is one
 * that is not open.
 */
import type { LayoutTarget } from "@/shared/stores/layout-store-client";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { SessionListRow } from "@/tauri/commands";

import { agentKeyOfHandle } from "./session-of-agent-key";
import { storyArrangementTarget, storyPageKey, withoutLeaves } from "./story-workspace";

/** What closing and keeping needs from the app. */
export interface CloseAndKeepDeps {
  /** The tree the team's tiles show now. */
  tree: (teamKey: string) => MosaicNode | null;
  /** Shows `tree` in the team's tiles and saves it. */
  commit: (teamKey: string, tree: MosaicNode | null) => void;
  /** Saves `tree` to the story's group file. */
  saveArrangement: (target: LayoutTarget, tree: MosaicNode | null) => void;
  /** Today's workspace close; `killTerminals` ends its terminals, else they keep running. */
  closeWorkspace: (teamKey: string, workspaceId: string, opts: { killTerminals: boolean }) => void;
  /** The session list, for the story's agents. */
  sessions: () => readonly SessionListRow[] | null;
  /** Ends the agent session `handle`. */
  endSession: (handle: string) => Promise<void>;
}

/** A busy agent the closing line names. */
interface BusyAgent {
  handle: string;
  name: string;
}

export type CloseAndKeepResult =
  | { closed: true; ended: string[] }
  | { closed: false; reason: "busyAgent"; busy: BusyAgent[] };

/** The states of a session that has ended or is not known to run. */
const ENDED = new Set<SessionListRow["state"]>(["exited", "offline", "unknown"]);

/** The story's agents that closing a merged workspace ends: its live sessions. */
export function agentsClosingEnds(
  storyId: string,
  rows: readonly SessionListRow[] | null,
): SessionListRow[] {
  return (rows ?? []).filter((row) => row.story === storyId && !ENDED.has(row.state));
}

/** Whether a story's stage reads merged: done derives from the stage, never a stored flag. */
export function isMergedStage(stage: string | null | undefined): boolean {
  return /^(done|merged)$/i.test(stage?.trim() ?? "");
}

/** The story's tiles in the team's tree: its page, its agents' chats and the workspace cell. */
function storyTiles(
  storyId: string,
  workspaceId: string,
  rows: readonly SessionListRow[] | null,
): Set<string> {
  const agents = (rows ?? [])
    .filter((row) => row.story === storyId)
    .map((row) => agentKeyOfHandle(row.handle))
    .filter((key): key is string => key !== null);
  return new Set([storyPageKey(storyId), workspaceId, ...agents]);
}

/**
 * Closes story workspace `workspaceId` of `teamKey` and keeps its arrangement. `merged` ends the
 * story's agents (refusing on a working one unless `endBusy`); without it no session ends.
 */
export async function closeAndKeep(
  teamKey: string,
  workspaceId: string,
  storyId: string,
  deps: CloseAndKeepDeps,
  opts: { merged?: boolean; endBusy?: boolean } = {},
): Promise<CloseAndKeepResult> {
  const rows = deps.sessions();
  const ending = opts.merged ? agentsClosingEnds(storyId, rows) : [];
  const busy = ending.filter((row) => row.state === "running");
  if (busy.length > 0 && !opts.endBusy) {
    return {
      closed: false,
      reason: "busyAgent",
      busy: busy.map((row) => ({ handle: row.handle, name: row.displayName })),
    };
  }
  const tiles = storyTiles(storyId, workspaceId, rows);
  const root = deps.tree(teamKey);
  const others = new Set(leafWorkspaceIds(root).filter((id) => !tiles.has(id)));
  const arrangement = withoutLeaves(root, others);
  if (arrangement) deps.saveArrangement(storyArrangementTarget(teamKey, storyId), arrangement);
  deps.commit(teamKey, withoutLeaves(root, tiles));
  const ended: string[] = [];
  for (const row of ending) {
    await deps.endSession(row.handle);
    ended.push(row.handle);
  }
  deps.closeWorkspace(teamKey, workspaceId, { killTerminals: opts.merged === true });
  return { closed: true, ended };
}
