// SPDX-License-Identifier: MIT
/**
 * The width solver: what the kit draws when its tiles can't all keep the 250 px floor. A pure
 * function of the tree the view draws, the space and the tiles the person unfolded, so a resize
 * recomputes it and nothing else.
 *
 * When a tile would drop under the floor, the nav collapses first. Past that, a tile under the
 * floor is held at it, taking from its siblings, and when the floor can't hold for every tile the
 * smallest tile folds to a 30 px rail, then the next smallest, until the rest fit or nothing is
 * left to fold. A tile the person unfolded stays open at the floor while others can fold.
 *
 * A dedicated pane beside the tiles (the right bar) yields last: after the nav and the rails it
 * shrinks to its floor, and it folds to its rail when the row it shares with the tiles is under
 * `PANE_FOLD_BELOW_PX`, with or without a tree. The solver works along one axis (`along`), the
 * pane's edge's: widths for a side pane, heights for a bottom one.
 *
 * The arrangement is drawn only: it never becomes a tree or an op, and the stored tree is never
 * touched. Its drawn sizes are keyed by the split's path in the given tree, whose shape it keeps,
 * so every path stays valid for a commit.
 */
import { leafId, type Axis, type MosaicNode } from "./mosaic-tree";
import { PANE_FOLD_BELOW_PX, TILE_FLOOR_PX, TILE_RAIL_PX } from "./size-class";

/** A dedicated pane as drawn: its size in px, 0 while folded to its rail. */
export interface PaneDrawn {
  readonly px: number;
  readonly folded: boolean;
}

export interface TileArrangement {
  /** The nav must collapse for the tiles to keep the floor. */
  readonly collapseNav: boolean;
  /** Leaves drawn as a rail, by leaf id. */
  readonly rails: ReadonlySet<string>;
  /** Drawn percent sizes of each split the floor or a rail changes, by `arrangementPathKey`. */
  readonly sizes: ReadonlyMap<string, readonly number[]>;
  /** The dedicated pane as drawn, or null when it is drawn as stored (or there is none). */
  readonly pane: PaneDrawn | null;
}

export interface TileSpace {
  /** The tiles' width with the nav as it stands. */
  width: number;
  /** What collapsing the nav gives back: 0 when it is already collapsed or there is none. */
  navWidth: number;
  /** A dedicated pane sharing the row: its stored size (already out of `width`) and its floor. */
  pane?: { size: number; floor: number };
}

export const NO_ARRANGEMENT: TileArrangement = Object.freeze({
  collapseNav: false,
  rails: new Set<string>(),
  sizes: new Map<string, readonly number[]>(),
  pane: null,
});

/** A split's key in `TileArrangement.sizes`: its index trail, "" for the root. */
export function arrangementPathKey(path: readonly number[]): string {
  return path.join(".");
}

const SAME_PCT = 0.01;

/** A dedicated pane in a row `row` px wide: folded to its rail under `PANE_FOLD_BELOW_PX`,
 *  else at its stored size, never under its floor. Needs no tree, so a view with no tiles folds
 *  the bar too. */
export function solvePane(row: number, pane: { size: number; floor: number }): PaneDrawn {
  if (row < PANE_FOLD_BELOW_PX) return { px: 0, folded: true };
  return { px: Math.max(pane.floor, pane.size), folded: false };
}

export function solveWidths(
  node: MosaicNode | null,
  space: TileSpace,
  unfolded: ReadonlySet<string>,
  along: Axis = "row",
): TileArrangement {
  const { pane } = space;
  if (!pane) return solveTiles(node, space, unfolded, along);
  // The pane's fold comes before any early return, and the nav yields first to keep it open.
  const row = space.width + pane.size;
  const navForPane = space.navWidth > 0 && solvePane(row, pane).folded;
  const shared = row + (navForPane ? space.navWidth : 0);
  const nav = navForPane ? 0 : space.navWidth;
  const drawn = solvePane(shared, pane);
  let tiles = solveTiles(node, { width: shared - drawn.px, navWidth: nav }, unfolded, along);
  const collapseNav = navForPane || tiles.collapseNav;
  let px = drawn.px;
  if (node && !drawn.folded) {
    // Last, the pane gives up to its floor what the tiles still lack once nothing else folds.
    const tileRow = shared - drawn.px + (tiles.collapseNav ? nav : 0);
    const short = minWidth(node, tiles.rails, along) - tileRow;
    if (short > 0 && px > pane.floor) {
      px = Math.max(pane.floor, px - short);
      tiles = solveTiles(node, { width: tileRow + drawn.px - px, navWidth: 0 }, unfolded, along);
    }
  }
  const paneDrawn = drawn.folded ? drawn : px === pane.size ? null : { px, folded: false };
  if (!collapseNav && !paneDrawn && tiles === NO_ARRANGEMENT) return NO_ARRANGEMENT;
  return { ...tiles, collapseNav, pane: paneDrawn };
}

/** The tiles' arrangement in `space`, with no pane. */
function solveTiles(
  node: MosaicNode | null,
  space: TileSpace,
  unfolded: ReadonlySet<string>,
  along: Axis,
): TileArrangement {
  if (!node || !(space.width > 0)) return NO_ARRANGEMENT;
  const rails = new Set<string>();
  if (!underFloor(node, space.width, along)) return NO_ARRANGEMENT;

  const collapseNav = space.navWidth > 0;
  const width = space.width + (collapseNav ? space.navWidth : 0);
  while (minWidth(node, rails, along) > width) {
    const next = smallestOpen(node, width, rails, unfolded, along);
    if (!next) break;
    rails.add(next);
  }

  const sizes = new Map<string, readonly number[]>();
  draw(node, [], width, rails, sizes, along);
  if (!collapseNav && rails.size === 0 && sizes.size === 0) return NO_ARRANGEMENT;
  return { collapseNav, rails, sizes, pane: null };
}

/** Some leaf is under the floor at its stored share of `width`. */
function underFloor(node: MosaicNode, width: number, along: Axis): boolean {
  if (node.kind === "leaf") return width < TILE_FLOOR_PX;
  const shares = shareOf(node);
  return node.children.some((child, i) =>
    underFloor(child, node.axis === along ? (shares[i] / 100) * width : width, along),
  );
}

/** Each leaf's width at its stored share of `width`, by leaf id. */
function leafWidths(
  node: MosaicNode,
  width: number,
  along: Axis,
  into = new Map<string, number>(),
) {
  if (node.kind === "leaf") return into.set(leafId(node), width);
  const shares = shareOf(node);
  node.children.forEach((child, i) =>
    leafWidths(child, node.axis === along ? (shares[i] / 100) * width : width, along, into),
  );
  return into;
}

/**
 * Whether going from `before` to `after` at `width` narrows a tile under the floor: a tile that
 * ends under it and is narrower than it was, or is new. A tile already under the floor that the
 * change leaves as wide, or widens, doesn't count, so one narrow tile refuses no other change.
 * A tile the change `renamed` is measured against the tile it was.
 */
export function narrowsUnderFloor(
  before: MosaicNode | null,
  after: MosaicNode,
  width: number,
  renamed: { from: string; to: string } | null = null,
  along: Axis = "row",
): boolean {
  const was = before ? leafWidths(before, width, along) : new Map<string, number>();
  const wasOf = (id: string) => was.get(id === renamed?.to ? renamed.from : id) ?? Infinity;
  for (const [id, now] of leafWidths(after, width, along))
    if (now < TILE_FLOOR_PX && now < wasOf(id)) return true;
  return false;
}

/** The narrowest the node can be drawn: the floor per open tile, a rail per folded one. */
function minWidth(node: MosaicNode, rails: ReadonlySet<string>, along: Axis): number {
  if (node.kind === "leaf") return rails.has(leafId(node)) ? TILE_RAIL_PX : TILE_FLOOR_PX;
  const mins = node.children.map((child) => minWidth(child, rails, along));
  return node.axis === along ? mins.reduce((a, b) => a + b, 0) : Math.max(...mins);
}

/** The open leaf drawn narrowest at its stored share, the earlier one on a tie. A leaf the
 *  person unfolded folds only when nothing else can. */
function smallestOpen(
  node: MosaicNode,
  width: number,
  rails: ReadonlySet<string>,
  unfolded: ReadonlySet<string>,
  along: Axis,
): string | null {
  const open: Array<{ id: string; width: number }> = [];
  const walk = (at: MosaicNode, w: number) => {
    if (at.kind === "leaf") {
      const id = leafId(at);
      if (!rails.has(id) && !unfolded.has(id)) open.push({ id, width: w });
      return;
    }
    const shares = shareOf(at);
    at.children.forEach((child, i) => walk(child, at.axis === along ? (shares[i] / 100) * w : w));
  };
  walk(node, width);
  let best: { id: string; width: number } | null = null;
  for (const leaf of open) if (!best || leaf.width < best.width) best = leaf;
  return best?.id ?? null;
}

/** Each row split's drawn shares: rails at their width, open children held at their minimum,
 *  the rest in their stored ratio. Only a split that draws differently from its stored shares
 *  gets an entry. */
function draw(
  node: MosaicNode,
  path: number[],
  width: number,
  rails: ReadonlySet<string>,
  sizes: Map<string, readonly number[]>,
  along: Axis,
) {
  if (node.kind === "leaf") return;
  const stored = shareOf(node);
  if (node.axis !== along) {
    node.children.forEach((child, i) => draw(child, [...path, i], width, rails, sizes, along));
    return;
  }
  const n = node.children.length;
  const fixed: Array<number | null> = node.children.map((child) =>
    child.kind === "leaf" && rails.has(leafId(child)) ? TILE_RAIL_PX : null,
  );
  const mins = node.children.map((child) => minWidth(child, rails, along));
  // Water-fill: hold each child under its minimum at the minimum, share the rest by ratio.
  for (;;) {
    const taken = fixed.reduce<number>((sum, px) => sum + (px ?? 0), 0);
    const freeShare = stored.reduce((sum, s, i) => sum + (fixed[i] === null ? s : 0), 0);
    const left = Math.max(0, width - taken);
    let held = false;
    for (let i = 0; i < n; i++) {
      if (fixed[i] !== null) continue;
      const px = freeShare > 0 ? (stored[i] / freeShare) * left : left / n;
      if (px < mins[i]) {
        fixed[i] = mins[i];
        held = true;
      }
    }
    if (held && fixed.some((px) => px === null)) continue;
    const px = fixed.map((f, i) =>
      f !== null ? f : freeShare > 0 ? (stored[i] / freeShare) * left : left / n,
    );
    const total = px.reduce((a, b) => a + b, 0);
    const drawn = px.map((p) => (total > 0 ? (p / total) * 100 : 100 / n));
    if (drawn.some((d, i) => Math.abs(d - stored[i]) > SAME_PCT))
      sizes.set(arrangementPathKey(path), drawn);
    node.children.forEach((child, i) => draw(child, [...path, i], px[i], rails, sizes, along));
    return;
  }
}

/** A split's stored shares, summing to 100 (even when they don't match its children). */
function shareOf(node: Extract<MosaicNode, { kind: "split" }>): number[] {
  const n = node.children.length;
  const sum = node.sizes.reduce((a, b) => a + b, 0);
  if (node.sizes.length !== n || !(sum > 0)) return node.children.map(() => 100 / n);
  return node.sizes.map((s) => (s / sum) * 100);
}
