// SPDX-License-Identifier: MIT
/**
 * Puts one tile key in another's place, in the cell that holds it: a gone worktree's diff tile
 * shows another worktree's diff where it was. A key no cell lists as a tab is a one-tab cell,
 * the leaf of its own id.
 */
import { cellHoldingTab, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { replaceTab } from "@/shared/tiling/tile-tabs";

/** Replaces `from` with `to` in `teamKey`'s cells. False when there is nothing to change. */
export function replaceKeyInTiles(teamKey: string, from: string, to: string): boolean {
  if (from === to) return false;
  let changed = false;
  useTileCellTabs.getState().update(teamKey, (cells) => {
    const cell = cellHoldingTab(cells, from) ?? from;
    const next = replaceTab(cells, cell, from, to);
    changed = next !== cells;
    return next;
  });
  return changed;
}
