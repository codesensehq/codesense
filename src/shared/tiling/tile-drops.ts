// SPDX-License-Identifier: MIT
/**
 * The drag's ops over a layout: what a drop on a zone does. A tab dropped on a tile's centre
 * joins that tile, shown there; on an edge it splits off into a tile of its own on that side,
 * its own tile's edge included when that tile has another tab. A tile dragged by its tab bar
 * joins the tile whose centre it is dropped on, every tab it holds, as a drop on that tile's bar
 * does, and re-docks on an edge. A terminal
 * pressed in a workspace tile's panes joins or splits off as a tab does. The keys'
 * ops (`tile-keys.ts`) take and place the tab, so a drag and its keyboard twin are one change.
 *
 * Every op is pure and returns null when it refuses or changes nothing, so the zones offered
 * (`dragZoneTiles`) are only the drops that move something and keep the 250 px floor.
 */
import { findLeafPath, leafWorkspaceIds, moveLeaf, splitAt } from "./mosaic-tree";
import { joinTaken, splitTaken, takeTab, type TileLayout, type TileRename } from "./tile-keys";
import { openTab, tabsOf, withCell } from "./tile-tabs";
import { narrowsUnderFloor } from "./width-solver";
import {
  EDGE_SPLIT,
  TILE_EDGE_SIDES,
  type TileDragKind,
  type TileDropSide,
  type ZoneRect,
  type ZoneTile,
} from "./zones";

/** What a drag holds: a tile's tab, the tile itself, a terminal pressed by its caption in a
 *  workspace tile's panes (`cell`, the workspace; `key`, the terminal's tile key), or a tab from
 *  outside every tree (`cell`, the bar that holds it, which is no leaf: the file area's). */
export type TileDragSource =
  | { kind: Extract<TileDragKind, "tab">; cell: string; key: string }
  | { kind: Extract<TileDragKind, "tile">; cell: string }
  | { kind: "terminal"; cell: string; key: string }
  | { kind: "outside"; cell: string; key: string };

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

const ALL_SIDES: readonly TileDropSide[] = [...TILE_EDGE_SIDES, "center"];

/** Drops `source` on `zone`. Null when the drop is refused or moves nothing: a tile onto itself,
 *  a tab onto its own tile's centre, a one-tab tile's tab onto its own edge, a full tile, a tile
 *  re-docked on the edge it holds, or a tile not in the tree. A one-tab tile's tab on an edge is
 *  its tile: it moves as the tile does, sizes and all. A terminal joins or splits as a tab does,
 *  its workspace keeping its tile; one the layout already holds is refused. */
export function dropAt(
  layout: TileLayout,
  source: TileDragSource,
  zone: TileDropZone,
): TileDrop | null {
  const { tree } = layout;
  const { tileId, side } = zone;
  if (!tree || !findLeafPath(tree, tileId)) return null;
  if (source.kind === "outside") return dropOutside(layout, source.key, zone);
  if (!findLeafPath(tree, source.cell)) return null;
  if (source.kind === "terminal") return dropTerminal(layout, source.key, source.cell, zone);
  if (source.kind === "tile") {
    if (tileId === source.cell) return null;
    if (side === "center") return dropOnBar(layout, source, tileId, Number.MAX_SAFE_INTEGER);
    const next = moveLeaf(tree, source.cell, { targetWorkspaceId: tileId, ...EDGE_SPLIT[side] });
    if (next === tree) return null;
    return {
      layout: { tree: next, cells: layout.cells },
      cell: source.cell,
      closed: null,
      renamed: null,
    };
  }
  const own = tileId === source.cell;
  const only = tabsOf(layout.cells, source.cell).keys.length < 2;
  // A tab joins only another tile; its own tile's edge pulls it off only beside another tab.
  if (own && (side === "center" || only)) return null;
  if (only && side !== "center") return dropAt(layout, { kind: "tile", cell: source.cell }, zone);
  const taken = takeTab(layout, source.cell, source.key);
  if (!taken) return null;
  if (side === "center") return joinTaken(taken, source.key, tileId);
  const { axis, side: at } = EDGE_SPLIT[side];
  return splitTaken(taken, source.key, own ? taken.source : tileId, axis, at);
}

/**
 * Drops `source` on another tile's tab bar, as tabs of `cell` from its tab `index` on (clamped to
 * its tabs), the dropped tab shown there. A tab joins as it does on a centre; a tile brings every
 * tab it holds, in order, showing the one it showed, and closes. Null when the drop is refused or
 * moves nothing: a drop on its own tile's bar (that is a reorder), a tile or a cell not in the
 * tree, a tab whose key is another tile's id, a terminal, or a cell with no room.
 */
export function dropOnBar(
  layout: TileLayout,
  source: TileDragSource,
  cell: string,
  index: number,
): TileDrop | null {
  const { tree } = layout;
  if (source.kind === "outside") return dropOutsideOnBar(layout, source.key, cell, index);
  if (source.kind === "terminal" || source.cell === cell) return null;
  if (!tree || !findLeafPath(tree, source.cell) || !findLeafPath(tree, cell)) return null;
  const held = tabsOf(layout.cells, source.cell);
  const keys = source.kind === "tab" ? [source.key] : held.keys;
  const shown = source.kind === "tab" ? source.key : held.active;
  // The namesake tab goes last, so its tile closes rather than takes another tab's name.
  const order = [
    ...keys.filter((k) => k !== source.cell),
    ...keys.filter((k) => k === source.cell),
  ];
  let rest = layout;
  let left = source.cell;
  let closed: string | null = null;
  let renamed: TileRename | null = null;
  for (const key of order) {
    const taken = takeTab(rest, left, key);
    if (!taken || !findLeafPath(taken.rest.tree, cell)) return null;
    ({ rest, source: left } = taken);
    closed = taken.closed ?? closed;
    renamed = taken.renamed ?? renamed;
  }
  let cells = rest.cells;
  keys.forEach((key, i) => {
    const at = Math.min(index, tabsOf(cells, cell).keys.length) + i;
    cells = openTab(cells, cell, key, { index: at, activate: false });
  });
  const tabs = tabsOf(cells, cell);
  if (keys.some((key) => !tabs.keys.includes(key))) return null;
  cells = withCell(cells, cell, { keys: tabs.keys, active: shown });
  return { layout: { tree: rest.tree, cells }, cell, closed, renamed };
}

/** A tab from outside every tree, dropped in a gap of `cell`'s bar: it joins there, shown. Refused
 *  where the layout already holds its key, or the cell is no leaf or has no room. */
function dropOutsideOnBar(
  layout: TileLayout,
  key: string,
  cell: string,
  index: number,
): TileDrop | null {
  const { tree, cells } = layout;
  if (!tree || !findLeafPath(tree, cell) || findLeafPath(tree, key)) return null;
  if ([...cells.values()].some((t) => t.keys.includes(key))) return null;
  const opened = openTab(cells, cell, key, { index });
  if (opened === cells) return null;
  return { layout: { tree, cells: opened }, cell, closed: null, renamed: null };
}

/** A terminal out of workspace `from`'s panes, dropped as a new tab. */
function dropTerminal(
  layout: TileLayout,
  key: string,
  from: string,
  { tileId, side }: TileDropZone,
): TileDrop | null {
  const { tree, cells } = layout;
  if (!tree || findLeafPath(tree, key) || [...cells.values()].some((t) => t.keys.includes(key)))
    return null;
  if (side === "center") {
    if (tileId === from) return null;
    const opened = openTab(cells, tileId, key);
    if (opened === cells) return null;
    return { layout: { tree, cells: opened }, cell: tileId, closed: null, renamed: null };
  }
  const { axis, side: at } = EDGE_SPLIT[side];
  const next = splitAt(tree, tileId, axis, at, key);
  return { layout: { tree: next, cells }, cell: key, closed: null, renamed: null };
}

/** A tab from outside every tree, dropped as a new tab: it joins a tile's centre, shown there, or
 *  splits off into a tile of its own on an edge. Refused where the layout already holds its key. */
function dropOutside(
  layout: TileLayout,
  key: string,
  { tileId, side }: TileDropZone,
): TileDrop | null {
  const { tree, cells } = layout;
  if (!tree || findLeafPath(tree, key) || [...cells.values()].some((t) => t.keys.includes(key)))
    return null;
  if (side === "center") {
    const opened = openTab(cells, tileId, key);
    if (opened === cells) return null;
    return { layout: { tree, cells: opened }, cell: tileId, closed: null, renamed: null };
  }
  const { axis, side: at } = EDGE_SPLIT[side];
  const next = splitAt(tree, tileId, axis, at, key);
  return { layout: { tree: next, cells }, cell: key, closed: null, renamed: null };
}

/** What `dragZoneTiles` needs besides the layout and the rects. */
export interface DragZoneTilesOptions {
  /** The sides the caller blocks for a tile (say a workspace leaf's centre, whose tabs are the
   *  workspace's own). */
  blocked?: (tileId: string) => readonly TileDropSide[];
  /** The tiles' width, for the floor. Default the width the rects span. */
  width?: number;
}

/**
 * The tiles as the zone rule sees them during a drag of `source`: each leaf with a rect, its
 * disabled sides the drops `dropAt` refuses, the drops that would narrow a tile under the 250 px
 * floor (`narrowsUnderFloor`, at the tiles' width and the stored shares before and after the
 * drop), and the sides `blocked` names. A tile already under the floor refuses only the drops
 * that narrow it further, so one narrow tile never refuses a move elsewhere. A join narrows no
 * tile: a tile it closes gives its width to the one beside, and a tile its namesake tab leaves
 * keeps its width under the next tab's name, measured as the tile it was. A leaf with no rect
 * is left out.
 */
export function dragZoneTiles(
  layout: TileLayout,
  source: TileDragSource,
  rects: ReadonlyMap<string, ZoneRect>,
  options: DragZoneTilesOptions = {},
): ZoneTile[] {
  const width = options.width ?? spanOf(rects.values());
  const offered = (tileId: string, side: TileDropSide) => {
    const drop = dropAt(layout, source, { tileId, side });
    if (!drop?.layout.tree) return false;
    return !narrowsUnderFloor(layout.tree, drop.layout.tree, width, drop.renamed);
  };
  const tiles: ZoneTile[] = [];
  for (const id of leafWorkspaceIds(layout.tree)) {
    const rect = rects.get(id);
    if (!rect) continue;
    const off = options.blocked?.(id) ?? [];
    const disabledSides = ALL_SIDES.filter((side) => off.includes(side) || !offered(id, side));
    tiles.push({ id, rect, disabledSides });
  }
  return tiles;
}

/** The width a set of rects spans, left edge to right edge. */
function spanOf(rects: Iterable<ZoneRect>): number {
  let left = Infinity;
  let right = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.left);
    right = Math.max(right, r.left + r.width);
  }
  return right > left ? right - left : 0;
}
