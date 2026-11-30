// SPDX-License-Identifier: MIT
/**
 * A layout undo step applied back over the live layout. A snapshot (`layout-undo.ts`) holds the
 * tree and each tile's tabs in order, never which tab shows, so the restored layout picks it: a
 * tile shows a tab it gets back, else the tab it shows now, else its first.
 */
import { sameTree, type LayoutSnapshot } from "./layout-undo";
import { leafWorkspaceIds } from "./mosaic-tree";
import type { TileLayout } from "./tile-keys";
import { tabsOf, withCell } from "./tile-tabs";

/** `snapshot` over `current`: its tree, `current`'s own when it is the same layout (so a step
 *  that only moved tabs redraws no tile), and each of its tiles' tabs. A tile the step takes out
 *  of the tree loses its tabs; a cell of no tile in either tree keeps its entry. */
export function restoreLayout(snapshot: LayoutSnapshot, current: TileLayout): TileLayout {
  const tree = sameTree(snapshot.tree, current.tree) ? current.tree : snapshot.tree;
  let cells = current.cells;
  const tiles = leafWorkspaceIds(tree);
  for (const gone of leafWorkspaceIds(current.tree))
    if (!tiles.includes(gone) && cells.has(gone)) cells = withCell(cells, gone, null);
  for (const tile of tiles) {
    const keys = snapshot.tabs[tile] ?? [tile];
    const now = tabsOf(current.cells, tile);
    if (keys.length === now.keys.length && keys.every((k, i) => k === now.keys[i])) continue;
    const back = keys.find((k) => !now.keys.includes(k));
    const active = back ?? (keys.includes(now.active) ? now.active : keys[0]);
    const own = keys.length === 1 && keys[0] === tile;
    cells = withCell(cells, tile, own ? null : { keys: [...keys], active });
  }
  return { tree, cells };
}
