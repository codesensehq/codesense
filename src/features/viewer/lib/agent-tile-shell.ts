// SPDX-License-Identifier: MIT
/**
 * ⌘T with the tiles flag on over a focused agent tile: a new shell tab in that tile, in front and
 * focused (`openNewShellInTile`). The tile's workspace and window own it, so it is not also a tab
 * of the CLI workspace. The shell starts on this Mac, as ⌘T's always does, even when the agent
 * runs on another machine or that machine is offline.
 *
 * With the flag off, no tile focused, or a focused tile showing anything but an agent, nothing
 * opens here and ⌘T runs today's new terminal tab.
 */
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { focusedTabTileOf } from "./tile-key-actions";
import { openNewShellInTile } from "./tile-new-shell";

/** Opens a new shell tab in the focused agent tile of `teamKey`. True when it does; false, opening
 *  nothing, so the caller runs today's ⌘T. */
export function newShellInFocusedAgentTile(teamKey = getActiveTeamKey()): boolean {
  const cell = teamKey ? focusedTabTileOf(teamKey) : null;
  if (!teamKey || !cell) return false;
  const shown = tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), cell).active;
  if (tileKindOf(shown) !== "agent") return false;
  void openNewShellInTile(teamKey, { cell });
  return true;
}
