// SPDX-License-Identifier: MIT
/**
 * What a "Not found" tile's buttons do on the active team's tiles. Open match puts the match in
 * the gone file's place, a tab in its tab's place, so the tile keeps its place and size. Remove
 * closes the gone file's tab, or its tile when it is the last, as ⌘W does, with Undo on the status
 * line. Find focuses the nav's search. Each commits on the person path every tile op takes, and
 * records one layout undo step.
 */
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { useUiStore } from "@/shared/stores/ui-store";
import type { KitOp } from "@/shared/tiling/kit-op";
import { leafWorkspaceIds, replaceLeafWorkspaceId } from "@/shared/tiling/mosaic-tree";
import type { TileLayout } from "@/shared/tiling/tile-keys";
import { parseTileRef, tileKeyOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { replaceTab, tabsOf, withCell } from "@/shared/tiling/tile-tabs";

import { appTileKeyOf } from "./app-tile-title";
import {
  closeTabIn,
  commitTileLayout,
  openKeyInTiles,
  tileLayoutOf,
  tileNameOf,
  undoTileLayout,
} from "./tile-key-actions";

/** The tile that holds `key`, as its id or one of its tabs, or null. */
export function cellHolding(layout: TileLayout, key: string): string | null {
  const leaves = leafWorkspaceIds(layout.tree);
  return leaves.find((cell) => tabsOf(layout.cells, cell).keys.includes(key)) ?? null;
}

/** `layout` with `to` in `from`'s place in `cell`: its tab, and its id when `from` names the
 *  tile. Null when `cell` does not hold `from`. */
export function replaceKey(
  layout: TileLayout,
  cell: string,
  from: string,
  to: string,
): TileLayout | null {
  const tabs = tabsOf(layout.cells, cell);
  if (!tabs.keys.includes(from)) return null;
  const cells = replaceTab(withCell(layout.cells, cell, tabs), cell, from, to);
  if (cell !== from) return { tree: layout.tree, cells: plain(cells, cell) };
  const renamed = withCell(withCell(cells, cell, null), to, cells.get(cell) ?? null);
  return { tree: replaceLeafWorkspaceId(layout.tree, from, to), cells: plain(renamed, to) };
}

/** `cells` with no entry for `cell` when it holds only its own key. */
function plain(cells: TileLayout["cells"], cell: string): TileLayout["cells"] {
  const tabs = tabsOf(cells, cell);
  return tabs.keys.length === 1 && tabs.keys[0] === cell ? withCell(cells, cell, null) : cells;
}

/** The tile key of `match`, a path in the team of the doc `ref`; null when either is not one. */
export function matchKeyOf(ref: string, match: string): string | null {
  const gone = tileRefOfKey(ref);
  if (gone?.kind !== "file") return null;
  const parsed = parseTileRef({ ...gone, path: match });
  return parsed.ok ? tileKeyOf(parsed.ref) : null;
}

/** Opens `match` in the place of the gone `ref`. A match already open elsewhere is shown where
 *  it is. False when the active team's tiles don't hold `ref`. */
export function openMatch(ref: string, match: string): boolean {
  const teamKey = getActiveTeamKey();
  const to = matchKeyOf(ref, match);
  return !!teamKey && !!to && showInGonePlace(teamKey, ref, to);
}

/** Shows `to` in the place of the gone `from` in `teamKey`'s tiles, as one layout undo step: a
 *  moved file's match, or another worktree's diff where a gone worktree's was. A `to` already open
 *  elsewhere is shown where it is. False when the tiles don't hold `from`. */
export function showInGonePlace(teamKey: string, from: string, to: string): boolean {
  if (from === to) return false;
  const layout = tileLayoutOf(teamKey);
  if (cellHolding(layout, to)) return openKeyInTiles(teamKey, to);
  const cell = cellHolding(layout, from);
  const next = cell && replaceKey(layout, cell, from, to);
  if (!next) return false;
  const gesture: KitOp | undefined =
    cell === from && tabsOf(layout.cells, cell).keys.length === 1
      ? { op: "replace", from, to }
      : undefined;
  return commitTileLayout(teamKey, next, { gesture: "notFound.openMatch" }, gesture);
}

/** Closes the gone `ref`'s tab, or its tile when it is the last, as ⌘W does, with Undo on the
 *  status line. False when the active team's tiles don't hold `ref`. */
export async function removeNotFound(ref: string): Promise<boolean> {
  const teamKey = getActiveTeamKey();
  if (!teamKey) return false;
  const cell = cellHolding(tileLayoutOf(teamKey), ref);
  if (!cell) return false;
  const name = tileNameOf(teamKey, ref);
  if (!(await closeTabIn(teamKey, cell, ref, { gesture: "notFound.remove" }))) return false;
  postStatusLine({
    kind: "undo",
    text: `Removed ${name}`,
    action: { label: "Undo", run: () => void undoTileLayout(teamKey) },
  });
  return true;
}

/** Focuses the nav's search, where a moved file can be found by name. */
export function findInNav(): void {
  useUiStore.getState().requestFocusLeftNavSearch();
}

/** Puts each app page `scope`'s tiles hold by a file's key (`doc:` or `docpath:`, a layout saved
 *  before app tiles had their own key, or a file opened from the nav) in its app tile's key: an
 *  app's tile is one tile, never a file's. A page whose app tile is already open closes, and
 *  the app tile shows. True when anything moved. */
export async function adoptAppTileKeys(scope: string): Promise<boolean> {
  const held = tileLayoutOf(scope);
  const keys = leafWorkspaceIds(held.tree).flatMap((cell) => tabsOf(held.cells, cell).keys);
  let moved = false;
  for (const from of keys) {
    const to = appTileKeyOf(from);
    if (!to) continue;
    const layout = tileLayoutOf(scope);
    const cell = cellHolding(layout, from);
    if (!cell) continue;
    if (cellHolding(layout, to)) {
      if (await closeTabIn(scope, cell, from, { gesture: "tab.close" })) moved = true;
    } else if (showInGonePlace(scope, from, to)) moved = true;
  }
  return moved;
}
