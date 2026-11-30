// SPDX-License-Identifier: MIT
/**
 * The tab menu's moves from the command palette: Split Tab Right and Split Tab Down split the
 * acting tile's shown tab off as its right-click menu's rows do, and Move Tab to… opens that
 * tab's own menu under it, where Move to ▸ lists the places it can go. The acting tile is the
 * focused tile with tabs of its own, else the one focused last before focus went to the palette
 * (`actingTabTileOf`).
 *
 * Move Tab to… only asks (`requestTileTabMenu`); the bar that shows the tab opens the menu.
 *
 * Each returns false, doing nothing, with the flag off or no such tile.
 */
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { actingTabTileOf, tileLayoutOf } from "./tile-key-actions";
import { splitTileTab } from "./tile-menu-moves";
import { requestTileTabMenu } from "./tile-tab-menu-request";

/** The acting tile of `teamKey` and its shown tab, or null. */
function actingTab(teamKey: string): { cell: string; key: string } | null {
  const cell = actingTabTileOf(teamKey);
  if (!cell) return null;
  return { cell, key: tabsOf(tileLayoutOf(teamKey).cells, cell).active };
}

/** Split Tab Right and Split Tab Down: the acting tile's shown tab off into a new tile beside it. */
export function splitActingTileTab(way: "right" | "down", teamKey = getActiveTeamKey()): boolean {
  const tab = teamKey ? actingTab(teamKey) : null;
  return !!tab && splitTileTab(teamKey, tab.cell, tab.key, way);
}

/** Move Tab to…: asks for the acting tile's shown tab's own menu, with its Move to ▸. */
export function openActingTileTabMenu(teamKey = getActiveTeamKey()): boolean {
  const tab = teamKey ? actingTab(teamKey) : null;
  if (!tab) return false;
  requestTileTabMenu(tab.key);
  return true;
}
