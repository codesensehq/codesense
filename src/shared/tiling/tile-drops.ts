// SPDX-License-Identifier: MIT
/**
 * The drag's ops over a layout: what a drop on a zone does. A tab dropped on a tile's centre
 * joins that tile, shown there; on an edge it splits off into a tile of its own on that side,
 * its own tile's edge included when that tile has another tab. A tile dragged by its tab bar
 * swaps places with the tile whose centre it is dropped on, and re-docks on an edge. The keys'
 * ops (`tile-keys.ts`) take and place the tab, so a drag and its keyboard twin are one change.
 *
 * Every op is pure and returns null when it refuses or changes nothing, so the zones offered
 * (`dragZoneTiles`) are only the drops that move something.
 */
import {
  findLeafPath,
  leafWorkspaceIds,
  moveLeaf,
  swapLeaves,
  type Axis,
  type SplitSide,
} from "./mosaic-tree";
import { joinTaken, splitTaken, takeTab, type TileLayout, type TileRename } from "./tile-keys";
import { tabsOf } from "./tile-tabs";
import {
  TILE_EDGE_SIDES,
  type TileDragKind,
  type TileDropSide,
  type TileEdgeSide,
  type ZoneRect,
  type ZoneTile,
} from "./zones";

/** What a drag holds: a tile's tab, or the tile itself. */
export type TileDragSource =
  | { kind: Extract<TileDragKind, "tab">; cell: string; key: string }
  | { kind: Extract<TileDragKind, "tile">; cell: string };

/** Where a drag is dropped: a tile and one of its zones. */
export interface TileDropZone {
  tileId: string;
  side: TileDropSide;
}

/** A drop's layout, and what it did. */
export interface TileDrop {
  layout: TileLayout;
  /** The tile the dragged tab or tile is now. */
  cell: string;
  /** The tile a tab's drop closed, its last tab gone. */
  closed: string | null;
  /** The tile a namesake tab's drop renamed. */
  renamed: TileRename | null;
}

/** The split each edge makes. */
const EDGE_SPLIT: Record<TileEdgeSide, { axis: Axis; side: SplitSide }> = {
  left: { axis: "row", side: "before" },
  right: { axis: "row", side: "after" },
  top: { axis: "column", side: "before" },
  bottom: { axis: "column", side: "after" },
};

const ALL_SIDES: readonly TileDropSide[] = [...TILE_EDGE_SIDES, "center"];

/** Drops `source` on `zone`. Null when the drop is refused or moves nothing: a tile onto itself,
 *  a tab onto its own tile's centre, a one-tab tile's tab onto its own edge, a full tile, a tile
 *  re-docked on the edge it holds, or a tile not in the tree. */
export function dropAt(
  layout: TileLayout,
  source: TileDragSource,
  zone: TileDropZone,
): TileDrop | null {
  const { tree } = layout;
  const { tileId, side } = zone;
  if (!tree || !findLeafPath(tree, source.cell) || !findLeafPath(tree, tileId)) return null;
  if (source.kind === "tile") {
    if (tileId === source.cell) return null;
    const next =
      side === "center"
        ? swapLeaves(tree, source.cell, tileId)
        : moveLeaf(tree, source.cell, { targetWorkspaceId: tileId, ...EDGE_SPLIT[side] });
    if (next === tree) return null;
    return {
      layout: { tree: next, cells: layout.cells },
      cell: source.cell,
      closed: null,
      renamed: null,
    };
  }
  const own = tileId === source.cell;
  // A tab joins only another tile; its own tile's edge pulls it off only beside another tab.
  if (own && (side === "center" || tabsOf(layout.cells, tileId).keys.length < 2)) return null;
  const taken = takeTab(layout, source.cell, source.key);
  if (!taken) return null;
  if (side === "center") return joinTaken(taken, source.key, tileId);
  const { axis, side: at } = EDGE_SPLIT[side];
  return splitTaken(taken, source.key, own ? taken.source : tileId, axis, at);
}

/**
 * The tiles as the zone rule sees them during a drag of `source`: each leaf with a rect, its
 * disabled sides the drops `dropAt` refuses and the sides `blocked` names for it (say a
 * workspace leaf's centre, whose tabs are the workspace's own). A leaf with no rect is left out.
 */
export function dragZoneTiles(
  layout: TileLayout,
  source: TileDragSource,
  rects: ReadonlyMap<string, ZoneRect>,
  blocked?: (tileId: string) => readonly TileDropSide[],
): ZoneTile[] {
  const tiles: ZoneTile[] = [];
  for (const id of leafWorkspaceIds(layout.tree)) {
    const rect = rects.get(id);
    if (!rect) continue;
    const off = blocked?.(id) ?? [];
    const disabledSides = ALL_SIDES.filter(
      (side) => off.includes(side) || !dropAt(layout, source, { tileId: id, side }),
    );
    tiles.push({ id, rect, disabledSides });
  }
  return tiles;
}
