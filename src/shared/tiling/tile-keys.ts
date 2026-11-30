// SPDX-License-Identifier: MIT
/**
 * The tile keys' ops over a layout: the tree and each cell's tabs. Focus moves to the tile beside
 * (no wrap-around), a tab joins the tile beside or splits off into a new one, a tab is picked,
 * stepped or moved in its bar, a closed tile is remembered and reopened where it was, and a key
 * opened with no place lands in the focused tile.
 *
 * Every op is pure. One that changes nothing returns its input (or null, where the caller needs
 * to tell a refusal apart), so a caller records a layout change only for a real one.
 */
import {
  findLeafPath,
  leafId,
  leafWorkspaceIds,
  pruneLeaf,
  replaceLeafWorkspaceId,
  sameMosaicStructure,
  splitAt,
  type Axis,
  type MosaicNode,
  type SplitSide,
  type TilePlacementTarget,
} from "./mosaic-tree";
import type { CellTabs } from "./tile-host";
import { activateTab, closeTab, moveTab, openTab, tabsOf, type CellTabsMap } from "./tile-tabs";

/** A workspace's or a group's tiles: the tree and each cell's tabs. */
export interface TileLayout {
  tree: MosaicNode | null;
  cells: CellTabsMap;
}

/** A way a key moves focus or a tab. */
export type TileDirection = "left" | "right" | "up" | "down";

/** A leaf's place in the unit square. */
export interface UnitRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const EPSILON = 1e-6;

/** Each leaf's rect in the unit square, from its splits' sizes. */
export function leafRects(tree: MosaicNode | null): Map<string, UnitRect> {
  const rects = new Map<string, UnitRect>();
  const walk = (node: MosaicNode, rect: UnitRect) => {
    if (node.kind === "leaf") {
      rects.set(leafId(node), rect);
      return;
    }
    let offset = 0;
    node.children.forEach((child, i) => {
      const share = (node.sizes[i] ?? 100 / node.children.length) / 100;
      walk(
        child,
        node.axis === "row"
          ? { x: rect.x + rect.w * offset, y: rect.y, w: rect.w * share, h: rect.h }
          : { x: rect.x, y: rect.y + rect.h * offset, w: rect.w, h: rect.h * share },
      );
      offset += share;
    });
  };
  if (tree) walk(tree, { x: 0, y: 0, w: 1, h: 1 });
  return rects;
}

/** How far `to` lies beyond `from` that way, or null when it is not that way. */
function gapToward(from: UnitRect, to: UnitRect, direction: TileDirection): number | null {
  const gap =
    direction === "right"
      ? to.x - (from.x + from.w)
      : direction === "left"
        ? from.x - (to.x + to.w)
        : direction === "down"
          ? to.y - (from.y + from.h)
          : from.y - (to.y + to.h);
  return gap > -EPSILON ? Math.max(0, gap) : null;
}

/** How much edge two rects share across `direction`. */
function sharedEdge(a: UnitRect, b: UnitRect, direction: TileDirection): number {
  const across = direction === "left" || direction === "right";
  const [a0, a1, b0, b1] = across
    ? [a.y, a.y + a.h, b.y, b.y + b.h]
    : [a.x, a.x + a.w, b.x, b.x + b.w];
  return Math.min(a1, b1) - Math.max(a0, b0);
}

/** The tile beside `from` that way: the nearest one sharing an edge with it, the one sharing the
 *  most edge among the nearest. Null at an edge: focus never wraps around. */
export function tileNeighbour(
  tree: MosaicNode | null,
  from: string,
  direction: TileDirection,
): string | null {
  const rects = leafRects(tree);
  const origin = rects.get(from);
  if (!origin) return null;
  let best: { id: string; gap: number; edge: number } | null = null;
  for (const [id, rect] of rects) {
    if (id === from) continue;
    const gap = gapToward(origin, rect, direction);
    const edge = sharedEdge(origin, rect, direction);
    if (gap === null || edge <= EPSILON) continue;
    if (
      !best ||
      gap < best.gap - EPSILON ||
      (Math.abs(gap - best.gap) <= EPSILON && edge > best.edge + EPSILON)
    )
      best = { id, gap, edge };
  }
  return best?.id ?? null;
}

const SPLIT_OF: Record<TileDirection, { axis: Axis; side: SplitSide }> = {
  left: { axis: "row", side: "before" },
  right: { axis: "row", side: "after" },
  up: { axis: "column", side: "before" },
  down: { axis: "column", side: "after" },
};

function withCell(cells: CellTabsMap, cell: string, tabs: CellTabs | undefined): CellTabsMap {
  const next = new Map(cells);
  next.delete(cell);
  if (tabs) next.set(cell, tabs);
  return next;
}

/** `cell` renamed `to` in the tree and the tabs, its entry dropped when it reads as one tab, its
 *  own new id. */
function renameCell(layout: TileLayout, cell: string, to: string): TileLayout {
  const tabs = layout.cells.get(cell);
  const plain = tabs && tabs.keys.length === 1 && tabs.keys[0] === to && tabs.active === to;
  const cells = withCell(withCell(layout.cells, cell, undefined), to, plain ? undefined : tabs);
  return { tree: replaceLeafWorkspaceId(layout.tree, cell, to), cells };
}

/**
 * Moves the tab `key` of `cell` that way: it joins the tile beside, shown there, or, with none
 * there, splits off into a new tile of its own beside `cell`. A tile its last tab leaves closes
 * and its neighbour takes the space. A tab whose key is already a tile's id (a tile's namesake
 * tab) leaves the source renamed for the tab shown after it. Returns the layout and the tile the
 * tab is in, or null when the move is refused: a tab the cell does not hold, a full tile beside,
 * or a tile's only tab with nothing that way.
 */
export function moveTabToward(
  layout: TileLayout,
  cell: string,
  key: string,
  direction: TileDirection,
): { layout: TileLayout; cell: string } | null {
  const { tree } = layout;
  if (!tree || !findLeafPath(tree, cell)) return null;
  const tabs = tabsOf(layout.cells, cell);
  if (!tabs.keys.includes(key)) return null;
  const neighbour = tileNeighbour(tree, cell, direction);
  const left = closeTab(layout.cells, cell, key);
  if (neighbour) {
    const cells = openTab(left.cells, neighbour, key);
    if (cells === left.cells) return null;
    return {
      layout: { tree: left.emptied ? pruneLeaf(tree, cell) : tree, cells },
      cell: neighbour,
    };
  }
  if (left.emptied) return null;
  let rest: TileLayout = { tree, cells: left.cells };
  let source = cell;
  if (leafWorkspaceIds(tree).includes(key)) {
    if (key !== cell) return null;
    source = tabsOf(left.cells, cell).active;
    if (leafWorkspaceIds(tree).includes(source)) return null;
    rest = renameCell(rest, cell, source);
  }
  const { axis, side } = SPLIT_OF[direction];
  return {
    layout: { tree: splitAt(rest.tree!, source, axis, side, key), cells: rest.cells },
    cell: key,
  };
}

/** Shows tab `n` (from 1) of `cell`; 9 shows the last. A tab the bar has not got, or the one
 *  shown, changes nothing. */
export function pickTab(cells: CellTabsMap, cell: string, n: number): CellTabsMap {
  const { keys } = tabsOf(cells, cell);
  const key = n >= 9 ? keys.at(-1) : keys[n - 1];
  return key === undefined ? cells : activateTab(cells, cell, key);
}

/** Shows the next or the previous tab of `cell`, wrapping at the ends. */
export function stepTab(cells: CellTabsMap, cell: string, way: "next" | "prev"): CellTabsMap {
  const { keys, active } = tabsOf(cells, cell);
  if (keys.length < 2) return cells;
  const at = keys.indexOf(active) + (way === "next" ? 1 : -1);
  return activateTab(cells, cell, keys[(at + keys.length) % keys.length]);
}

/** Moves the tab `key` of `cell` one place left (-1) or right (1) in its bar. At an end it
 *  changes nothing. */
export function shiftTab(cells: CellTabsMap, cell: string, key: string, by: -1 | 1): CellTabsMap {
  const at = tabsOf(cells, cell).keys.indexOf(key);
  return at < 0 || at + by < 0 ? cells : moveTab(cells, cell, key, at + by);
}

/** A closed tile, as reopen needs it. */
export interface ClosedTile {
  cell: string;
  tabs: CellTabs;
  /** The tree before the close and after it: while the tree is still `after`, reopen gives back
   *  `before` exactly. */
  before: MosaicNode;
  after: MosaicNode | null;
  /** The tile it sat beside and on which side, or null when it was the only tile. */
  beside: TilePlacementTarget | null;
  /** Its percent of the split it sat in. */
  size: number;
}

/** Where a reopened tile sits from the tile it is beside. */
export type TileSideWord = "left of" | "right of" | "above" | "below";

const SIDE_WORD: Record<Axis, Record<SplitSide, TileSideWord>> = {
  row: { before: "left of", after: "right of" },
  column: { before: "above", after: "below" },
};

/** The first leaf of `node` (`edge` "first") or its last. */
function edgeLeaf(node: MosaicNode, edge: "first" | "last"): string {
  const ids = leafWorkspaceIds(node);
  return edge === "first" ? ids[0] : ids[ids.length - 1];
}

/** Closes `cell`'s tile and remembers its place, or null for a cell not in the tree. */
export function closeTile(
  layout: TileLayout,
  cell: string,
): { layout: TileLayout; memory: ClosedTile } | null {
  const { tree } = layout;
  const path = tree ? findLeafPath(tree, cell) : null;
  if (!tree || !path) return null;
  let beside: TilePlacementTarget | null = null;
  let size = 100;
  if (path.length > 0) {
    let parent = tree;
    for (const i of path.slice(0, -1)) if (parent.kind === "split") parent = parent.children[i];
    if (parent.kind === "split") {
      const at = path[path.length - 1];
      size = parent.sizes[at] ?? 100 / parent.children.length;
      const before = parent.children[at - 1];
      const next = parent.children[at + 1];
      beside = before
        ? { targetWorkspaceId: edgeLeaf(before, "last"), axis: parent.axis, side: "after" }
        : { targetWorkspaceId: edgeLeaf(next, "first"), axis: parent.axis, side: "before" };
    }
  }
  const after = pruneLeaf(tree, cell);
  const cells = withCell(layout.cells, cell, undefined);
  return {
    layout: { tree: after, cells },
    memory: { cell, tabs: tabsOf(layout.cells, cell), before: tree, after, beside, size },
  };
}

/** Sets the size of `id` in the split holding it to `size`, scaling its siblings to the rest.
 *  The split's slot that `id` was cut from goes back to the tile it was cut from first. */
function sizeNewLeaf(tree: MosaicNode, id: string, target: string, size: number): MosaicNode {
  const path = findLeafPath(tree, id);
  if (!path || path.length === 0) return tree;
  const rebuild = (node: MosaicNode, depth: number): MosaicNode => {
    if (node.kind !== "split") return node;
    const at = path[depth];
    if (depth < path.length - 1) {
      const children = node.children.map((c, i) => (i === at ? rebuild(c, depth + 1) : c));
      return { ...node, children };
    }
    const targetAt = node.children.findIndex((c) => leafId(c) === target);
    const others = node.sizes.map((s, i) => (i === targetAt ? s + node.sizes[at] : s));
    others.splice(at, 1);
    const sum = others.reduce((a, b) => a + b, 0) || 1;
    const sizes = others.map((s) => (s / sum) * (100 - size));
    sizes.splice(at, 0, size);
    return { ...node, sizes };
  };
  return rebuild(tree, 0);
}

/**
 * Reopens a closed tile where it was: while the tree is still the one its close left, exactly as
 * before; else beside the tile it sat beside, at its old size; else beside the first tile. Null
 * when its cell is already in the tree. Says which tile it is beside and on which side.
 */
export function reopenTile(
  layout: TileLayout,
  memory: ClosedTile,
): { layout: TileLayout; beside: string | null; side: TileSideWord | null } | null {
  const { tree } = layout;
  if (tree && findLeafPath(tree, memory.cell)) return null;
  const plain =
    memory.tabs.keys.length === 1 && memory.tabs.keys[0] === memory.cell ? undefined : memory.tabs;
  const cells = withCell(layout.cells, memory.cell, plain);
  const words = (target: TilePlacementTarget | null) => ({
    beside: target?.targetWorkspaceId ?? null,
    side: target ? SIDE_WORD[target.axis][target.side] : null,
  });
  if (!tree) return { layout: { tree: { kind: "leaf", id: memory.cell }, cells }, ...words(null) };
  if (memory.after && sameLayoutTree(tree, memory.after))
    return { layout: { tree: memory.before, cells }, ...words(memory.beside) };
  const target: TilePlacementTarget =
    memory.beside && findLeafPath(tree, memory.beside.targetWorkspaceId)
      ? memory.beside
      : { targetWorkspaceId: leafWorkspaceIds(tree)[0], axis: "row", side: "after" };
  const split = splitAt(tree, target.targetWorkspaceId, target.axis, target.side, memory.cell);
  return {
    layout: {
      tree: sizeNewLeaf(split, memory.cell, target.targetWorkspaceId, memory.size),
      cells,
    },
    ...words(target),
  };
}

/** Same nesting, axes, leaves and sizes (within float noise). */
function sameLayoutTree(a: MosaicNode, b: MosaicNode): boolean {
  if (!sameMosaicStructure(a, b)) return false;
  if (a.kind === "leaf" || b.kind === "leaf") return true;
  return (
    a.sizes.every((s, i) => Math.abs(s - b.sizes[i]) < 1e-9) &&
    a.children.every((child, i) => sameLayoutTree(child, b.children[i]))
  );
}

/**
 * Places `key`: a key a tile already holds is shown where it is and never copied; any other opens
 * as a tab of the focused tile, else the last-focused one, else the first. With no tree it is the
 * one tile. Another view of a file (`?session=`) is another key, so another thing.
 */
export function placeKey(
  layout: TileLayout,
  key: string,
  focus: { focused: string | null; lastFocused?: string | null },
): { layout: TileLayout; cell: string } {
  const leaves = leafWorkspaceIds(layout.tree);
  const holder = leaves.find((cell) => tabsOf(layout.cells, cell).keys.includes(key));
  if (holder) {
    const cells = activateTab(layout.cells, holder, key);
    return { layout: cells === layout.cells ? layout : { ...layout, cells }, cell: holder };
  }
  const cell = [focus.focused, focus.lastFocused].find(
    (c): c is string => !!c && leaves.includes(c),
  );
  const into = cell ?? leaves[0];
  if (into === undefined)
    return { layout: { tree: { kind: "leaf", id: key }, cells: layout.cells }, cell: key };
  return { layout: { ...layout, cells: openTab(layout.cells, into, key) }, cell: into };
}
