// SPDX-License-Identifier: MIT
/**
 * The window's tabs per tile cell: each cell's ordered tile keys and the one it shows, the one
 * map the tile host reads as `cellTabs`. The tab bar changes it (`use-cell-tabs.ts`), and so does
 * a terminal moved into a tile (`moveTerminalTabToTile`). A cell with no entry holds one tab, its
 * own leaf id. Every change goes through the pure ops of `tile-tabs.ts`.
 */
import { create } from "zustand";

import type { CellTabsMap } from "@/shared/tiling/tile-tabs";

const NO_TABS: CellTabsMap = new Map();

interface TileCellTabsState {
  cells: CellTabsMap;
  /** Replaces the map with `change(cells)`; a change that returns the same map changes nothing. */
  update(change: (cells: CellTabsMap) => CellTabsMap): void;
}

export const useTileCellTabs = create<TileCellTabsState>((set) => ({
  cells: NO_TABS,
  update: (change) =>
    set((s) => {
      const cells = change(s.cells);
      return cells === s.cells ? s : { cells };
    }),
}));

/** Every tile key a cell of this window holds as a tab. */
export function heldCellTabKeys(cells: CellTabsMap): Set<string> {
  const keys = new Set<string>();
  for (const tabs of cells.values()) for (const key of tabs.keys) keys.add(key);
  return keys;
}

/** The cell holding `key` as a tab, or null. */
export function cellHoldingTab(cells: CellTabsMap, key: string): string | null {
  for (const [cell, tabs] of cells) if (tabs.keys.includes(key)) return cell;
  return null;
}
