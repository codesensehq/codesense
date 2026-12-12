// SPDX-License-Identifier: MIT
/**
 * The tile keys' ops over a layout: the tree and each cell's tabs. Focus moves to the tile beside
 * (no wrap-around), a tab joins the tile beside or splits off into a new one, a tab is picked,
 * stepped or moved in its bar, a closed tab or tile is remembered and reopened where it was, and
 * a key opened with no place lands in the focused tile.
 *
 * Every op is pure. The tab-bar ops return their input when they change nothing; the others
 * return null when they refuse, so a caller records a layout change only for a real one. A cell
 * holding only its own key keeps no entry in the cells, so one layout has one form.
 */
import {
  evenSizes,
  findLeafPath,
  leafId,
  leafPlace,
  leafWorkspaceIds,
  pruneLeaf,
  pruneLeafToNeighbour,
  pruneLeafToward,
  replaceLeafWorkspaceId,
  restoreLeaf,
  splitAt,
  swapLeaves,
  type Axis,
  type LeafPlace,
  type MosaicNode,
  type SplitSide,
} from "./mosaic-tree";
import type { CellTabs } from "./tile-host";
import {
  activateTab,
  closeTab,
  moveTab,
  openTab,
  tabsOf,
  withCell,
  type CellTabsMap,
} from "./tile-tabs";
import { EDGE_SPLIT, type TileEdgeSide } from "./zones";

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

/** The tile beside `from` that way: of the tiles sharing an edge with it, the nearest, and among
 *  the nearest the one sharing the most edge. Null at an edge: focus never wraps around. */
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

/** The axis a direction runs along: a split of that axis lays its children out that way. */
const axisOf = (direction: TileDirection): Axis =>
  direction === "left" || direction === "right" ? "row" : "column";

/** The side of a split a direction points to. */
const sideOf = (direction: TileDirection): SplitSide =>
  direction === "left" || direction === "up" ? "before" : "after";

/** A rect's centre along `axis`. */
const centreOf = (rect: UnitRect, axis: Axis) =>
  axis === "row" ? rect.x + rect.w / 2 : rect.y + rect.h / 2;

/**
 * Tile group `cell` moved that way (⌃⌥⌘+arrow). The root split's children are the layout's
 * lines: its columns when the root lays them side by side, its rows when it stacks them.
 *
 * - The tile beside it in the same line: the two trade places, sizes kept (up and down in a
 *   column).
 * - The tile beside it in the next line: it leaves its line and joins that one, before or after
 *   that tile by where its own centre is, and the line it joins evens out. Its share of the line
 *   it leaves goes to the tile it moves toward, so moving back undoes it.
 * - Nothing that way, across the lines: it splits off into a new line on that edge, taking half
 *   of its line's share; already a line of its own there, it stays.
 * - Nothing that way, along its line: it stays.
 *
 * Null when nothing moves.
 */
export function moveGroupToward(
  tree: MosaicNode | null,
  cell: string,
  direction: TileDirection,
): MosaicNode | null {
  if (tree?.kind !== "split") return null;
  const path = findLeafPath(tree, cell);
  if (!path) return null;
  const neighbour = tileNeighbour(tree, cell, direction);
  if (neighbour) {
    const next =
      findLeafPath(tree, neighbour)?.[0] === path[0]
        ? swapLeaves(tree, cell, neighbour)
        : joinLine(tree, cell, neighbour, direction);
    return next && next !== tree ? next : null;
  }
  if (axisOf(direction) !== tree.axis) return null;
  return splitOffLine(tree, cell, direction);
}

/** `cell` leaves its line and joins `neighbour`'s, before or after it by where its centre is. */
function joinLine(
  tree: MosaicNode,
  cell: string,
  neighbour: string,
  direction: TileDirection,
): MosaicNode | null {
  const along = axisOf(direction);
  const across: Axis = along === "row" ? "column" : "row";
  const rects = leafRects(tree);
  const mine = centreOf(rects.get(cell)!, across);
  const theirs = centreOf(rects.get(neighbour)!, across);
  const landing: SplitSide = mine < theirs - EPSILON ? "before" : "after";
  // Its share goes the way it moves, so the move back gives it back.
  const giveTo = leafPlace(tree, cell)?.axis === along ? sideOf(direction) : "before";
  const pruned = pruneLeafToward(tree, cell, giveTo);
  if (!pruned || !findLeafPath(pruned, neighbour)) return null;
  const joined = splitAt(pruned, neighbour, across, landing, cell);
  const at = findLeafPath(joined, cell);
  return at ? evenSizes(joined, at.slice(0, -1)) : joined;
}

/** `cell` split off from its line at the root's edge that way, into a new line there. */
function splitOffLine(
  root: Extract<MosaicNode, { kind: "split" }>,
  cell: string,
  direction: TileDirection,
): MosaicNode | null {
  const first = sideOf(direction) === "before";
  const index = first ? 0 : root.children.length - 1;
  const line = root.children[index];
  if (line.kind === "leaf" || !findLeafPath(line, cell)) return null;
  const rest = pruneLeaf(line, cell);
  if (!rest) return null;
  const half = (root.sizes[index] ?? 100 / root.children.length) / 2;
  const children = [...root.children];
  const sizes = root.children.map((_, i) => root.sizes[i] ?? 100 / root.children.length);
  children[index] = rest;
  sizes[index] = half;
  const at = first ? 0 : index + 1;
  children.splice(at, 0, { kind: "leaf", id: cell });
  sizes.splice(at, 0, half);
  return { kind: "split", axis: root.axis, children, sizes };
}

/** The edge a direction splits toward. */
const EDGE_OF: Record<TileDirection, TileEdgeSide> = {
  left: "left",
  right: "right",
  up: "top",
  down: "bottom",
};

/** `cells` with `cell` holding `tabs`. A cell holding only its own key keeps no entry. */
function setCell(cells: CellTabsMap, cell: string, tabs: CellTabs | null | undefined): CellTabsMap {
  const plain = !tabs || (tabs.keys.length === 1 && tabs.keys[0] === cell);
  return withCell(cells, cell, plain ? null : tabs);
}

/** `cell` renamed `to`, in the tree and in the cells, holding the tabs it held. */
function renameCell(layout: TileLayout, cell: string, to: string): TileLayout {
  const cells = setCell(withCell(layout.cells, cell, null), to, layout.cells.get(cell));
  return { tree: replaceLeafWorkspaceId(layout.tree, cell, to), cells };
}

/** A tile renamed: the one a tile's namesake tab left takes the name of the tab it shows next. */
export interface TileRename {
  from: string;
  to: string;
}

/** A tab moved toward a side, and what that did to the tile it left. */
export interface TabMove {
  layout: TileLayout;
  /** The tile the tab is in now. */
  cell: string;
  /** The tile the tab left, when that was its last tab and the tile closed. */
  closed: string | null;
  /** The tile the tab left, when that was its namesake tab and the tile took another name. */
  renamed: TileRename | null;
}

/**
 * Moves the tab `key` of `cell` that way: it joins the tile beside, shown there, or, with none
 * there, splits off into a new tile of its own beside `cell`. A tile its last tab leaves closes
 * and the tile beside it takes the space. A tile its namesake tab leaves (the tab whose key is
 * the tile's id) takes the name of the tab it shows next. Null when the move is refused: a tab
 * the cell does not hold, a tile's only tab with nothing that way, a full tile beside, a tab
 * whose key is another tile's id, or a namesake tab whose next tab is another tile's id.
 */
export function moveTabToward(
  layout: TileLayout,
  cell: string,
  key: string,
  direction: TileDirection,
): TabMove | null {
  const { tree } = layout;
  if (!tree || !findLeafPath(tree, cell)) return null;
  const neighbour = tileNeighbour(tree, cell, direction);
  const taken = takeTab(layout, cell, key);
  if (!taken || (!neighbour && taken.closed)) return null;
  if (neighbour) return joinTaken(taken, key, neighbour);
  const { axis, side } = EDGE_SPLIT[EDGE_OF[direction]];
  return splitTaken(taken, key, taken.source, axis, side);
}

/** A tab taken out of its tile: the layout without it, and what that did to the tile. */
interface TakenTab {
  rest: TileLayout;
  /** The tile the tab left, by its name after: renamed when the tab was its namesake. */
  source: string;
  closed: string | null;
  renamed: TileRename | null;
}

/**
 * Takes the tab `key` out of `cell`. A tile its last tab leaves closes and the tile beside it
 * takes the space; a tile its namesake tab leaves takes the name of the tab it shows next. Null
 * for a tab the cell does not hold, a tab whose key is another tile's id, or a namesake tab whose
 * next tab is another tile's id.
 */
export function takeTab(layout: TileLayout, cell: string, key: string): TakenTab | null {
  const { tree } = layout;
  if (!tree || !findLeafPath(tree, cell)) return null;
  if (!tabsOf(layout.cells, cell).keys.includes(key)) return null;
  const leaves = leafWorkspaceIds(tree);
  if (key !== cell && leaves.includes(key)) return null;
  const left = closeTab(layout.cells, cell, key);
  if (left.emptied) {
    const rest = {
      tree: pruneLeafToNeighbour(tree, cell),
      cells: withCell(left.cells, cell, null),
    };
    return { rest, source: cell, closed: cell, renamed: null };
  }
  if (key === cell) {
    const source = tabsOf(left.cells, cell).active;
    if (leaves.includes(source)) return null;
    const rest = renameCell({ tree, cells: left.cells }, cell, source);
    return { rest, source, closed: null, renamed: { from: cell, to: source } };
  }
  const rest = { tree, cells: setCell(left.cells, cell, left.cells.get(cell)) };
  return { rest, source: cell, closed: null, renamed: null };
}

/** A taken tab joins `into`, shown there. Null when that tile is full or gone. */
export function joinTaken(taken: TakenTab, key: string, into: string): TabMove | null {
  const { rest, closed, renamed } = taken;
  if (!findLeafPath(rest.tree, into)) return null;
  const opened = openTab(rest.cells, into, key);
  if (opened === rest.cells) return null;
  const cells = setCell(opened, into, opened.get(into));
  return { layout: { tree: rest.tree, cells }, cell: into, closed, renamed };
}

/** A taken tab splits off into a tile of its own on `side` of `beside`, along `axis`. Null when
 *  that tile is gone. */
export function splitTaken(
  taken: TakenTab,
  key: string,
  beside: string,
  axis: Axis,
  side: SplitSide,
): TabMove | null {
  const { rest, closed, renamed } = taken;
  if (!rest.tree || !findLeafPath(rest.tree, beside)) return null;
  const tree = splitAt(rest.tree, beside, axis, side, key);
  return { layout: { tree, cells: rest.cells }, cell: key, closed, renamed };
}

/** Shows tab `n` (from 1) of `cell`; 9 or more shows the last. A tab the bar has not got, or the
 *  one shown, changes nothing. */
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

/**
 * What closed, as reopen needs it: a tile, with its tabs and its place in the split that held
 * it (null when it was the only tile), or a tab of a tile that stayed open, with its index in
 * that tile's bar.
 */
export type ClosedEntry =
  | {
      kind: "tile";
      tileKey: string;
      tabs: string[];
      active: string;
      place: LeafPlace | null;
      /** A tile parked in the bottom bar: its tabs stay open, it waits under `name`. */
      minimized?: boolean;
      name?: string;
    }
  | { kind: "tab"; tileKey: string; index: number; tab: string };

/** A close: the layout after it, what to remember, and the tile focus goes to (null for none). */
export interface TileClose {
  layout: TileLayout;
  entry: ClosedEntry;
  focus: string | null;
  /** The tile renamed: its namesake tab closed, so it took its next tab's id. */
  renamed?: TileRename | null;
}

/** The first leaf of `node` (`edge` "first") or its last. */
function edgeLeaf(node: MosaicNode, edge: "first" | "last"): string {
  const ids = leafWorkspaceIds(node);
  return edge === "first" ? ids[0] : ids[ids.length - 1];
}

/** The split holding `place`, in `tree`. */
function splitOf(tree: MosaicNode, place: LeafPlace): Extract<MosaicNode, { kind: "split" }> {
  let node = tree;
  for (const i of place.parent) if (node.kind === "split") node = node.children[i];
  return node as Extract<MosaicNode, { kind: "split" }>;
}

/** Closes `cell`'s tile: the tile beside it takes its space and the focus. Null for a cell not
 *  in the tree. */
export function closeTile(layout: TileLayout, cell: string): TileClose | null {
  const { tree } = layout;
  if (!tree || !findLeafPath(tree, cell)) return null;
  const place = leafPlace(tree, cell);
  const tabs = tabsOf(layout.cells, cell);
  let focus: string | null = null;
  if (place) {
    const { children } = splitOf(tree, place);
    focus =
      place.index > 0
        ? edgeLeaf(children[place.index - 1], "last")
        : edgeLeaf(children[1], "first");
  }
  return {
    layout: { tree: pruneLeafToNeighbour(tree, cell), cells: withCell(layout.cells, cell, null) },
    entry: { kind: "tile", tileKey: cell, tabs: [...tabs.keys], active: tabs.active, place },
    focus,
  };
}

/** Whether `entry` is a minimized tile. Minimize is gone; a file saved before then may still hold
 *  one, which comes back to its place on load. */
export function isMinimizedEntry(
  entry: ClosedEntry,
): entry is Extract<ClosedEntry, { kind: "tile" }> & { minimized: true } {
  return entry.kind === "tile" && entry.minimized === true;
}

/** Closes the tab `key` of `cell`. Its last tab closes the tile (`closeTile`); its namesake tab
 *  renames the tile for the tab it shows next. Null for a tab the cell does not hold. */
export function closeKey(layout: TileLayout, cell: string, key: string): TileClose | null {
  const { tree } = layout;
  if (!tree || !findLeafPath(tree, cell)) return null;
  const index = tabsOf(layout.cells, cell).keys.indexOf(key);
  if (index < 0) return null;
  const left = closeTab(layout.cells, cell, key);
  if (left.emptied) return closeTile(layout, cell);
  let next: TileLayout = { tree, cells: setCell(left.cells, cell, left.cells.get(cell)) };
  let tileKey = cell;
  if (key === cell) {
    tileKey = tabsOf(left.cells, cell).active;
    if (leafWorkspaceIds(tree).includes(tileKey)) return null;
    next = renameCell({ tree, cells: left.cells }, cell, tileKey);
  }
  const renamed = tileKey === cell ? null : { from: cell, to: tileKey };
  return {
    layout: next,
    entry: { kind: "tab", tileKey, index, tab: key },
    focus: tileKey,
    renamed,
  };
}

/** Where a reopened tile sits from the tiles it is beside. */
export type TileSideWord = "left of" | "right of" | "above" | "below";

const SIDE_WORD: Record<Axis, Record<SplitSide, TileSideWord>> = {
  row: { before: "left of", after: "right of" },
  column: { before: "above", after: "below" },
};

/** What reopened, and where. */
export interface TileReopen {
  layout: TileLayout;
  /** The tile it reopened in (a tab), or reopened as (a tile). */
  cell: string;
  /** At its old place: in its own tile at its index, or a tile back in the split it left. */
  exact: boolean;
  /** For a tile, the tiles of the region it sits beside, and on which side; else empty. */
  beside: string[];
  side: TileSideWord | null;
}

/** Every key a tile holds in `layout`, leaf ids included. */
function heldKeys(layout: TileLayout): Set<string> {
  const leaves = leafWorkspaceIds(layout.tree);
  return new Set([...leaves, ...leaves.flatMap((cell) => tabsOf(layout.cells, cell).keys)]);
}

/**
 * Reopens what closed. A tab goes back into its tile at its index, or, with that tile gone, into
 * the focused tile (else the first not in `noOpens`, the groups that take no open with no target,
 * a workspace's own tile by default). A tile goes back into the split it left, at its index and
 * size, while that split still fits; else beside the first tile. A key open since the close is
 * not reopened again (it is open once), and a tile none of whose tabs is left is not reopened.
 * Null when nothing reopens: every key already open, a full tile, or no tile for a tab.
 */
export function reopenClosed(
  layout: TileLayout,
  entry: ClosedEntry,
  focused: string | null = null,
  noOpens: ReadonlySet<string> = new Set(),
): TileReopen | null {
  const held = heldKeys(layout);
  const leaves = leafWorkspaceIds(layout.tree);
  if (entry.kind === "tab") {
    if (held.has(entry.tab)) return null;
    if (!layout.tree) {
      const tree: MosaicNode = { kind: "leaf", id: entry.tab };
      return { layout: { ...layout, tree }, cell: entry.tab, exact: false, beside: [], side: null };
    }
    const exact = leaves.includes(entry.tileKey);
    const tiles = leaves.filter((cell) => !noOpens.has(cell));
    const into = exact ? entry.tileKey : focused && tiles.includes(focused) ? focused : tiles[0];
    if (!into) return null;
    const opened = openTab(layout.cells, into, entry.tab, exact ? { index: entry.index } : {});
    if (opened === layout.cells) return null;
    const cells = setCell(opened, into, opened.get(into));
    return { layout: { ...layout, cells }, cell: into, exact, beside: [], side: null };
  }
  const keys = entry.tabs.filter((key) => !held.has(key));
  if (keys.length === 0) return null;
  // Its own key open since: the tile comes back named for the first of its tabs left.
  const cell = keys.includes(entry.tileKey) ? entry.tileKey : keys[0];
  const active = keys.includes(entry.active) ? entry.active : keys[0];
  const cells = setCell(layout.cells, cell, { keys, active });
  if (!layout.tree) {
    const tree: MosaicNode = { kind: "leaf", id: cell };
    return { layout: { tree, cells }, cell, exact: !entry.place, beside: [], side: null };
  }
  const restored = entry.place ? restoreLeaf(layout.tree, entry.place, cell) : null;
  const tree = restored?.tree ?? splitAt(layout.tree, leaves[0], "row", "after", cell);
  const place = leafPlace(tree, cell)!;
  const { children } = splitOf(tree, place);
  const [region, side]: [MosaicNode, SplitSide] =
    place.index > 0 ? [children[place.index - 1], "after"] : [children[1], "before"];
  return {
    layout: { tree, cells },
    cell,
    exact: restored?.exact ?? false,
    beside: leafWorkspaceIds(region),
    side: SIDE_WORD[place.axis][side],
  };
}

/**
 * Places `key`: a key a tile already holds is shown where it is and never copied; any other opens
 * as a tab of the focused tile, else the last-focused one, else the first tile with room. With no
 * tree it is the one tile. Another view of a file (`?session=`) is another key, so another thing.
 * A cell in `noOpens` (a group whose `takesOpens` is false: a workspace's own tile by default)
 * takes no open with no target, except `join`: the workspace the key joins as a tab after its
 * terminals' tabs when no tile takes it. With `showJoin` false a group in `noOpens` keeps the tab
 * it shows: the key joins behind it, and one it already holds stays where it is.
 * With `activate` false no tile changes the tab it shows (an agent's open the person isn't
 * watching): the key joins behind, and one already held stays as it is. Null when every tile is
 * full.
 */
export function placeKey(
  layout: TileLayout,
  key: string,
  focus: { focused: string | null; lastFocused?: string | null },
  noOpens: ReadonlySet<string> = new Set(),
  join: string | null = null,
  { showJoin = true, activate = true }: { showJoin?: boolean; activate?: boolean } = {},
): { layout: TileLayout; cell: string } | null {
  const leaves = leafWorkspaceIds(layout.tree);
  const holder = leaves.find((cell) => tabsOf(layout.cells, cell).keys.includes(key));
  if (holder) {
    if (!activate || (!showJoin && noOpens.has(holder))) return { layout, cell: holder };
    const cells = activateTab(layout.cells, holder, key);
    return { layout: cells === layout.cells ? layout : { ...layout, cells }, cell: holder };
  }
  if (leaves.length === 0)
    return { layout: { tree: { kind: "leaf", id: key }, cells: layout.cells }, cell: key };
  const order = [focus.focused, focus.lastFocused, ...leaves].filter(
    (c, i, all): c is string =>
      !!c && leaves.includes(c) && !noOpens.has(c) && all.indexOf(c) === i,
  );
  if (join && leaves.includes(join)) order.push(join);
  for (const into of order) {
    const shown = activate && (into !== join || showJoin);
    const cells = openTab(layout.cells, into, key, { activate: shown });
    if (cells !== layout.cells) return { layout: { ...layout, cells }, cell: into };
  }
  return null;
}
