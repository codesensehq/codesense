// SPDX-License-Identifier: MIT
/**
 * A named workspace's joined tile tabs, with tiles on: the files, dashboards and rooms joined to
 * its tile live in the window's cell tabs (`tile-cell-tabs`), keyed by the workspace's id, which
 * is its leaf id. This keeps the slice's record of them current, so a saved workspace autosaves
 * them, puts them back when it reopens, and drops them when it is discarded.
 *
 * The record holds only the joined keys: never the workspace's own id, nor a terminal's tab,
 * which the workspace's agents bring back themselves.
 */
import {
  namedWorkspaceRows,
  setNamedWorkspaceTabs,
  type NamedWorkspaceTabs,
} from "@/shared/stores/named-workspaces";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import {
  activateTab,
  openTab,
  tabsOf,
  withCell,
  type CellTabsMap,
} from "@/shared/tiling/tile-tabs";

/** Whether `key` is a tab a workspace's record keeps: one a tile kind names, not a terminal. */
function keepsKey(id: string, key: string): boolean {
  if (key === id) return false;
  const kind = tileKindOf(key);
  return kind !== null && kind !== "agent" && kind !== "shell";
}

/** The tabs joined to workspace `id`'s cell in `cells`, or undefined for none. */
export function joinedTabsOf(cells: CellTabsMap, id: string): NamedWorkspaceTabs | undefined {
  if (!cells.has(id)) return undefined;
  const tabs = tabsOf(cells, id);
  const keys = tabs.keys.filter((key) => keepsKey(id, key));
  if (keys.length === 0) return undefined;
  return keys.includes(tabs.active) ? { keys, active: tabs.active } : { keys };
}

/** Puts `saved` back in workspace `id`'s cell for `teamKey`, after the tabs it holds and in their
 *  order, showing the saved active one. A key the cell or another cell already holds, or a tile
 *  of its own already shows, stays put. */
export function restoreJoinedTabs(
  teamKey: string,
  id: string,
  saved: NamedWorkspaceTabs | undefined,
): void {
  if (!saved || saved.keys.length === 0) return;
  const leaves = new Set(
    leafWorkspaceIds(selectForegroundTileRoot(useViewerStore.getState(), teamKey)),
  );
  useTileCellTabs.getState().update(teamKey, (cells) => {
    let next = cells;
    for (const key of saved.keys) {
      if (!keepsKey(id, key) || leaves.has(key) || cellHoldingTab(next, key) !== null) continue;
      next = openTab(next, id, key, { index: tabsOf(next, id).keys.length, activate: false });
    }
    if (saved.active && tabsOf(next, id).keys.includes(saved.active)) {
      next = activateTab(next, id, saved.active);
    }
    return next;
  });
}

/** Drops workspace `id`'s cell, and so the tabs joined to it, in every team. */
export function dropJoinedTabs(id: string): void {
  const { byTeam, update } = useTileCellTabs.getState();
  for (const teamKey of Object.keys(byTeam)) {
    if (cellsOfTeam(byTeam, teamKey).has(id)) update(teamKey, (c) => withCell(c, id, null));
  }
}

/** Keeps each open named workspace's record of its joined tabs in line with its cell; a saved
 *  one autosaves each change. A closed one is left alone, so closing never clears its record.
 *  Returns the unsubscribe. */
export function followJoinedTabs(): () => void {
  return useTileCellTabs.subscribe((s, prev) => {
    if (s.byTeam === prev.byTeam) return;
    for (const teamKey of Object.keys(s.byTeam)) {
      const cells = cellsOfTeam(s.byTeam, teamKey);
      const before = cellsOfTeam(prev.byTeam, teamKey);
      if (cells === before) continue;
      for (const row of namedWorkspaceRows()) {
        if (!row.open || cells.get(row.id) === before.get(row.id)) continue;
        setNamedWorkspaceTabs(row.id, joinedTabsOf(cells, row.id));
      }
    }
  });
}
