// SPDX-License-Identifier: MIT
/**
 * `tile_move` with `sessionId`: a live session that sits in a workspace's terminal strip moves
 * into the tiles on screen as a tab: into the group `to.group` names (or beside it on `to.side`),
 * else the tile a new tab opens in. It is the same session (the same PTY, scrollback, inbox and
 * identity), retagged, never restarted; afterwards it is an ordinary tile tab, which later moves
 * take by `tab`. One undo step, by the agent that asked; keyboard focus stays where it is.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectSessionHome, useViewerStore } from "@/shared/stores/viewer-store";
import type { LayoutActor } from "@/shared/tiling/layout-undo";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import type { TileDropSide } from "@/shared/tiling/zones";

import {
  recordTileLayoutChange,
  tileForNewTab,
  tileLayoutOf,
  tileNameOf,
} from "./tile-key-actions";
import { terminalTileKeyOf } from "./session-of-agent-key";
import { openTerminalInTile, type TileTarget } from "./tile-terminals";

/** Where the session goes: a group (by its tile id), and a side of it for a new group. */
export interface StripSessionTarget {
  group: string | null;
  side: TileDropSide | null;
}

/** A side as a split beside a group, or null for joining it as a tab. */
function splitOf(
  side: TileDropSide | null,
): { axis: "row" | "column"; side: "before" | "after" } | null {
  switch (side) {
    case "left":
      return { axis: "row", side: "before" };
    case "right":
      return { axis: "row", side: "after" };
    case "top":
      return { axis: "column", side: "before" };
    case "bottom":
      return { axis: "column", side: "after" };
    default:
      return null;
  }
}

/** Moves `session` from its workspace's terminal strip into the tiles on screen. Throws a message
 *  the tool returns when it is not a running session in a strip, or the tiles refuse it. */
export function moveStripSession(
  session: string,
  target: StripSessionTarget,
  by: LayoutActor,
): { moved: true; session: string; tab: string; tileId: string; group: string } {
  const teamKey = getActiveTeamKey();
  const state = useViewerStore.getState();
  const home = selectSessionHome(state, session);
  if (!home || home.teamKey !== teamKey) {
    throw new Error(`no running session ${session} in this team's workspaces; see list_sessions`);
  }
  const rows = useInboxSessionsStore.getState().sessions;
  const key = terminalTileKeyOf(session, rows);
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  if (cellHoldingTab(cells, key) !== null) {
    throw new Error(`${session} is a tile tab already: move it with tile_move's tab`);
  }
  const split = splitOf(target.side);
  const into = target.group ?? tileForNewTab(teamKey, key);
  if (!into) throw new Error("every tile is full: give to.group and a side to split it out");
  const where: TileTarget = split ? { beside: into, ...split } : { cell: into };
  const ref = tileRefOfKey(key) ?? { kind: "shell", tabId: session };
  const before = tileLayoutOf(teamKey);
  const opened = openTerminalInTile(teamKey, ref, where, rows);
  if (opened.status === "refused") throw new Error(opened.reason);
  recordTileLayoutChange(teamKey, before, by);
  const tileId = split ? opened.key : into;
  return { moved: true, session, tab: opened.key, tileId, group: tileNameOf(teamKey, tileId) };
}
