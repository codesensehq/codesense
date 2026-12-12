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
 *
 * The cells live in memory; the layout's group file keeps each tile's tabs
 * (`layout-store-client.ts`), and `restoreCellTabs` puts them back at launch, as it puts back a
 * saved workspace's joined tabs. A terminal's or an agent's tab is kept with them (`savesTab`):
 * its session outlives the app, and comes back in the tile it was placed in. Each one put back
 * is noted (`restoredTerminalKeys`) until its session is reattached there or found gone.
 */
import { create } from "zustand";

import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { TABS_MAX, tabsOf, withCell, type CellTabsMap } from "@/shared/tiling/tile-tabs";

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

/** Whether `key` is a tab a closed group or workspace hands on to another tile: one a tile kind
 *  names, not a terminal's, which its session brings back itself. */
export function keepsTab(key: string): boolean {
  const kind = tileKindOf(key);
  return kind !== null && kind !== "agent" && kind !== "shell";
}

/** Whether `key` is a terminal's or an agent's tab. */
function isTerminalTab(key: string): boolean {
  const kind = tileKindOf(key);
  return kind === "agent" || kind === "shell";
}

/** Whether a bare id is a terminal session's, not a workspace's: set by the viewer store, which
 *  holds the terminal layout. A bare id is no session's until it is set. */
let isTerminalSession: (id: string) => boolean = () => false;

export function setTerminalSessionCheck(check: (id: string) => boolean): void {
  isTerminalSession = check;
}

/** Whether `key` is a tab a cell saves to get back after a restart or a reopen: one a tile kind
 *  names, an agent's included, and a bare id only while a terminal session has it (a workspace's
 *  id is not a tab to keep). Terminals and agents come back where they were placed. */
export function savesTab(key: string): boolean {
  const kind = tileKindOf(key);
  return kind === "shell" ? isTerminalSession(key) : kind !== null;
}

/** Whether `key`, saved as a tab, is put back: any key a tile kind names. A terminal's saved
 *  while its session ran; one that ended is found gone once the sessions are read. */
function restoresTab(key: string): boolean {
  return tileKindOf(key) !== null;
}

/** The terminal and agent tabs `restoreCellTabs` put back whose sessions are not settled yet:
 *  not reattached in their tile, nor found gone (`settleRestoredTerminals`). */
export const restoredTerminalKeys = new Set<string>();

/** The shell keys put back at launch, as a tile's tab or as a tile of its own. A save keeps the
 *  place of one whose session is gone (every session died with the app, say) rather than its
 *  group losing it. */
export const restoredShellKeys = new Set<string>();

/**
 * `cells` with `saved` put back in `cell`: after the tabs it holds, in their order, showing the
 * saved active one. A key another cell already holds or a tile of its own shows (`shown`, the
 * tree's leaves) is left out; each of those is in `shared`. The cell keeps its own ref, first
 * when `saved` doesn't list it. A terminal's or an agent's tab it puts back is noted in
 * `restoredTerminalKeys`.
 */
export function restoreCellTabs(
  cells: CellTabsMap,
  cell: string,
  saved: { keys: readonly string[]; active?: string },
  shown: ReadonlySet<string>,
): { cells: CellTabsMap; shared: string[] } {
  const before = tabsOf(cells, cell);
  const keys = cells.has(cell) ? [...before.keys] : [];
  const shared: string[] = [];
  for (const key of saved.keys) {
    if (keys.includes(key)) continue;
    if (key !== cell) {
      if (!restoresTab(key)) continue;
      if (shown.has(key) || cellHoldingTab(cells, key) !== null) {
        shared.push(key);
        continue;
      }
    }
    keys.push(key);
  }
  // An agent tile's own key is put back too when this restore makes its entry, so its session
  // settles into it rather than the tile saying where it shows. (A bare own key may name a
  // workspace as well as a shell, so only an agent's is.)
  for (const key of keys.slice(0, TABS_MAX)) {
    if (tileKindOf(key) === "shell") restoredShellKeys.add(key);
    if (
      key === cell
        ? tileKindOf(key) === "agent" && !cells.has(cell)
        : isTerminalTab(key) && !before.keys.includes(key)
    )
      restoredTerminalKeys.add(key);
  }
  if (!keys.includes(cell)) keys.unshift(cell);
  keys.splice(TABS_MAX);
  const active = saved.active && keys.includes(saved.active) ? saved.active : before.active;
  const same = keys.length === before.keys.length && keys.every((k, i) => k === before.keys[i]);
  if (same && active === before.active) return { cells, shared };
  return { cells: withCell(cells, cell, { keys, active }), shared };
}
