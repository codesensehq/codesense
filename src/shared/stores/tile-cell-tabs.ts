// SPDX-License-Identifier: MIT
/**
 * The window's tabs per tile cell, by team: each cell's ordered tile keys and the one it shows,
 * the map the tile host reads as `cellTabs` for the team on screen. The tab bar changes it
 * (`use-cell-tabs.ts`), and so does a terminal moved into a tile (`moveTerminalTabToTile`). A
 * cell with no entry holds one tab, its own leaf id. Every change goes through the pure ops of
 * `tile-tabs.ts`.
 *
 * A cell is a leaf id, and teams share leaf ids (each team has its own Notes or root workspace),
 * so one team's cells are never another's: a tab placed in one team's cell is not a tab of the
 * cell of that id in another team's tree.
 */
import { create } from "zustand";

import type { CellTabsMap } from "@/shared/tiling/tile-tabs";

const NO_TABS: CellTabsMap = new Map();

/** Each team's cells, by team key. */
export type TeamCellTabs = Readonly<Record<string, CellTabsMap>>;

interface TileCellTabsState {
  byTeam: TeamCellTabs;
  /** Replaces `teamKey`'s cells with `change(cells)`; a change that returns the same map
   *  changes nothing. */
  update(teamKey: string, change: (cells: CellTabsMap) => CellTabsMap): void;
}

export const useTileCellTabs = create<TileCellTabsState>((set) => ({
  byTeam: {},
  update: (teamKey, change) =>
    set((s) => {
      const before = cellsOfTeam(s.byTeam, teamKey);
      const cells = change(before);
      return cells === before ? s : { byTeam: { ...s.byTeam, [teamKey]: cells } };
    }),
}));

/** `teamKey`'s cells. */
export function cellsOfTeam(byTeam: TeamCellTabs, teamKey: string): CellTabsMap {
  return byTeam[teamKey] ?? NO_TABS;
}

/** Every tile key a cell of `cells` holds as a tab, of the cells `isCell` accepts. */
export function heldCellTabKeys(
  cells: CellTabsMap,
  isCell: (cell: string) => boolean = () => true,
): Set<string> {
  const keys = new Set<string>();
  for (const [cell, tabs] of cells) if (isCell(cell)) for (const key of tabs.keys) keys.add(key);
  return keys;
}

/** The cell of `cells` holding `key` as a tab, of the cells `isCell` accepts, or null. */
export function cellHoldingTab(
  cells: CellTabsMap,
  key: string,
  isCell: (cell: string) => boolean = () => true,
): string | null {
  for (const [cell, tabs] of cells) if (isCell(cell) && tabs.keys.includes(key)) return cell;
  return null;
}
