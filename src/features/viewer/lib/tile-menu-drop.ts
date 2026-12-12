// SPDX-License-Identifier: MIT
/**
 * What a menu move does to a layout, kept pure (no store), so the tile host harness runs the
 * menus' moves through the same op they commit: a tab moved anywhere and a whole tile moved
 * beside another are the drag's own op (`dropAt`); a whole tile moved into another joins its
 * tabs there in order. A workspace never takes a tab.
 */
import { dropAt, type TileDrop } from "@/shared/tiling/tile-drops";
import { joinTaken, takeTab, type TileLayout } from "@/shared/tiling/tile-keys";
import { activateTab, openTab, tabsOf } from "@/shared/tiling/tile-tabs";
import type { TileEdgeSide } from "@/shared/tiling/zones";

/** Where a move puts a tab or a tile: into a tile (`center`), or a new tile on a side of one. */
export interface MoveTarget {
  tileId: string;
  side: "center" | TileEdgeSide;
}

/** What a Move to ▸ menu moves: one tab of the tile, or the whole tile. */
export type MoveWhat = { kind: "tab"; key: string } | { kind: "tile" };

/** What moving `what` out of `cell` to `to` does, or null when it is refused or changes
 *  nothing. */
export function menuDropOf(
  layout: TileLayout,
  workspaces: ReadonlySet<string>,
  cell: string,
  what: MoveWhat,
  to: MoveTarget,
): TileDrop | null {
  // A whole workspace tile joins no group: its terminals stay its own.
  if (to.side === "center" && what.kind === "tile" && workspaces.has(cell)) return null;
  if (what.kind === "tab") return dropAt(layout, { kind: "tab", cell, key: what.key }, to);
  if (to.side === "center") return joinAll(layout, cell, to.tileId);
  return dropAt(layout, { kind: "tile", cell }, to);
}

/** `key` joined to `cell` unshown, so `cell` still shows what it showed, then moved from there to
 *  `to`: split off right of `cell` by default, as Open to the side does. Null when `cell` takes no
 *  more tabs or the move is refused. */
export function sideDropOf(
  layout: TileLayout,
  workspaces: ReadonlySet<string>,
  cell: string,
  key: string,
  to: MoveTarget = { tileId: cell, side: "right" },
): TileDrop | null {
  const cells = openTab(layout.cells, cell, key, { activate: false });
  if (cells === layout.cells) return null;
  return menuDropOf({ ...layout, cells }, workspaces, cell, { kind: "tab", key }, to);
}

/** Every tab of `cell` joins `into` in order, the one `cell` showed shown there, and `cell`
 *  closes. Null when `into` takes none of them. */
function joinAll(layout: TileLayout, cell: string, into: string): TileDrop | null {
  if (cell === into) return null;
  const { keys, active } = tabsOf(layout.cells, cell);
  let now = layout;
  // A tab named for its tile renames the tile as it leaves, so follow the tile's name.
  let from = cell;
  for (const key of keys) {
    const taken = takeTab(now, from, key);
    const joined = taken && joinTaken(taken, key, into);
    if (!taken || !joined) return null;
    now = joined.layout;
    from = taken.source;
  }
  const cells = activateTab(now.cells, into, active);
  return { layout: { ...now, cells }, cell: into, closed: from, renamed: null };
}
