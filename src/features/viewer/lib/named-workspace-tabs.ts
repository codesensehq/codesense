// SPDX-License-Identifier: MIT
/**
 * A named workspace's joined tile tabs, with tiles on: the files, dashboards and rooms joined to
 * its tile live in the window's cell tabs (`tile-cell-tabs`), keyed by the workspace's id, which
 * is its leaf id. This keeps the slice's record of them current, so a saved workspace autosaves
 * them, puts them back when it reopens, and drops them when it is discarded.
 *
 * The record holds only the joined keys, never the workspace's own id. A terminal's or an
 * agent's tab joined to it is kept too: its session outlives the app and comes back there. A recorded key another tile shows when the
 * workspace restores (a copy's tabs, the original still showing them) is shared, not owned: the
 * record keeps it while the workspace's cell changes, until the cell shows it itself. So is every
 * recorded key when an open put none of them back (after a restart, an MCP ensure): the cell's
 * first change keeps them rather than saving the cell alone over the record.
 */
import {
  namedWorkspaceRows,
  setNamedWorkspaceTabs,
  type NamedWorkspaceTabs,
} from "@/shared/stores/named-workspaces";
import {
  cellsOfTeam,
  restoreCellTabs,
  savesTab,
  useTileCellTabs,
} from "@/shared/stores/tile-cell-tabs";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tabsOf, withCell, type CellTabsMap } from "@/shared/tiling/tile-tabs";

/** Whether `key` is a tab a workspace's record keeps: one a tile kind names, a terminal's too. */
function keepsKey(id: string, key: string): boolean {
  return key !== id && savesTab(key);
}

/** Per workspace, the recorded keys another tile showed when it restored. */
const sharedKeys = new Map<string, readonly string[]>();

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
  const keys = saved.keys.filter((key) => key !== id);
  let shared: string[] = [];
  useTileCellTabs.getState().update(teamKey, (cells) => {
    const restored = restoreCellTabs(cells, id, { ...saved, keys }, leaves);
    shared = restored.shared;
    return restored.cells;
  });
  if (shared.length > 0) sharedKeys.set(id, shared);
  else sharedKeys.delete(id);
}

/** Workspace `id`'s record from its cell in `cells`: the joined tabs, then the shared keys its
 *  cell doesn't show. */
function recordOf(cells: CellTabsMap, id: string): NamedWorkspaceTabs | undefined {
  const joined = joinedTabsOf(cells, id);
  const shared = (sharedKeys.get(id) ?? []).filter((key) => !joined?.keys.includes(key));
  if (shared.length === 0) return joined;
  return { ...joined, keys: [...(joined?.keys ?? []), ...shared] };
}

/** Forgets each of workspace `id`'s shared keys its cell showed in `before` and no longer does:
 *  the person closed it there, or moved it out. */
function dropClosedShared(id: string, before: CellTabsMap, cells: CellTabsMap): void {
  const shared = sharedKeys.get(id);
  if (!shared || !before.has(id)) return;
  const was = tabsOf(before, id).keys;
  const now = tabsOf(cells, id).keys;
  const kept = shared.filter((key) => !was.includes(key) || now.includes(key));
  if (kept.length !== shared.length) sharedKeys.set(id, kept);
}

/** Forgets every workspace's shared keys, so a test starts with none. */
export function resetSharedTabsForTests(): void {
  sharedKeys.clear();
}

/** Drops workspace `id`'s cell, and so the tabs joined to it, in every team. */
export function dropJoinedTabs(id: string): void {
  sharedKeys.delete(id);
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
      const rows = namedWorkspaceRows();
      // A deleted workspace's shared keys go with it, so a new one by its id starts with none.
      for (const id of sharedKeys.keys()) if (!rows.some((r) => r.id === id)) sharedKeys.delete(id);
      for (const row of rows) {
        if (!row.open || cells.get(row.id) === before.get(row.id)) continue;
        if (!before.has(row.id) && row.tabs && !sharedKeys.has(row.id)) {
          const shown = tabsOf(cells, row.id).keys;
          sharedKeys.set(
            row.id,
            row.tabs.keys.filter((key) => !shown.includes(key)),
          );
        }
        dropClosedShared(row.id, before, cells);
        setNamedWorkspaceTabs(row.id, recordOf(cells, row.id));
      }
    }
  });
}
