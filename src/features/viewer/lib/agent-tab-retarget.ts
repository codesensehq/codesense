// SPDX-License-Identifier: MIT
/**
 * An agent tab that points at a session under another key takes that key in its place: a key
 * whose handle no session has had shows its agent's live session (`liveKeyOfAgentKey`), and a
 * pick of another live session of the agent from the tile's ⋯ shows that one. The tab keeps its
 * place among its cell's tabs. One session keeps one key, so a second tile never shows it: when
 * a tile of the team holds the target already, nothing changes.
 */
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { replaceTab } from "@/shared/tiling/tile-tabs";

/** The cell of `teamKey`'s tiles that holds the tab `key`, or null. */
function cellOfAgentTab(teamKey: string, key: string): string | null {
  return cellHoldingTab(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), key);
}

/** Puts the tab `to` in the place of the tab `from` in `teamKey`'s tiles. False, with nothing
 *  changed, when no cell holds `from` as a tab or a cell holds `to` already. */
export function retargetAgentTab(teamKey: string, from: string, to: string): boolean {
  if (from === to || cellOfAgentTab(teamKey, to) !== null) return false;
  const cell = cellOfAgentTab(teamKey, from);
  if (cell === null) return false;
  useTileCellTabs.getState().update(teamKey, (cells) => replaceTab(cells, cell, from, to));
  return true;
}
