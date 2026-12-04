// SPDX-License-Identifier: MIT
/**
 * The width solver: from the tree the view draws, the space and the tiles the person unfolded,
 * the arrangement the kit draws. Nav first, then the smallest tile folds to a rail, from the one
 * 250 px floor; the stored tree is never touched and its paths stay valid.
 */
import { describe, expect, it } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { PANE_FLOOR_PX, PANE_FOLD_BELOW_PX, TILE_FLOOR_PX, TILE_RAIL_PX } from "./size-class";
import { fixtureRefs, leaf } from "./tile-host.test-util";
import { NO_ARRANGEMENT, arrangementPathKey, solvePane, solveWidths } from "./width-solver";

// Leaf ids from the leaf-key fixture, so the arrangement is keyed by real leaf ids.
const [A, B] = fixtureRefs("agent:");
const [C, D] = fixtureRefs("doc:");

const split = (axis: "row" | "column", sizes: number[], children: MosaicNode[]): MosaicNode => ({
  kind: "split",
  axis,
  sizes,
  children,
});
const NONE: ReadonlySet<string> = new Set();
const px = (share: number, width: number) => (share / 100) * width;

describe("solveWidths", () => {
  it("draws nothing new when every tile keeps the floor", () => {
    const tree = split("row", [50, 50], [leaf(A), leaf(B)]);
    expect(solveWidths(tree, { width: 600, navWidth: 240 }, NONE)).toBe(NO_ARRANGEMENT);
    expect(solveWidths(null, { width: 100, navWidth: 240 }, NONE)).toBe(NO_ARRANGEMENT);
  });

  it("collapses the nav first, before any tile folds", () => {
    const tree = split("row", [50, 50], [leaf(A), leaf(B)]);
    const got = solveWidths(tree, { width: 400, navWidth: 240 }, NONE);
    expect(got.collapseNav).toBe(true);
    expect(got.rails.size).toBe(0);
  });

  it("holds a tile under the floor at the floor, taking from its siblings", () => {
    const tree = split("row", [10, 90], [leaf(A), leaf(B)]);
    const got = solveWidths(tree, { width: 1000, navWidth: 0 }, NONE);
    expect(got.rails.size).toBe(0);
    const sizes = got.sizes.get(arrangementPathKey([]))!;
    expect(px(sizes[0], 1000)).toBeCloseTo(TILE_FLOOR_PX);
    expect(px(sizes[1], 1000)).toBeCloseTo(750);
  });

  it("folds the smallest tile to a 30 px rail when the floor can't hold", () => {
    const tree = split("row", [20, 40, 40], [leaf(A), leaf(B), leaf(C)]);
    const got = solveWidths(tree, { width: 600, navWidth: 0 }, NONE);
    expect(got.collapseNav).toBe(false);
    expect([...got.rails]).toEqual([A]);
    const sizes = got.sizes.get(arrangementPathKey([]))!;
    expect(px(sizes[0], 600)).toBeCloseTo(TILE_RAIL_PX);
    expect(px(sizes[1], 600)).toBeCloseTo(285);
    expect(px(sizes[2], 600)).toBeCloseTo(285);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeCloseTo(100);
  });

  it("collapses the nav, then folds when that is not enough", () => {
    const tree = split("row", [20, 40, 40], [leaf(A), leaf(B), leaf(C)]);
    const got = solveWidths(tree, { width: 600, navWidth: 100 }, NONE);
    expect(got.collapseNav).toBe(true);
    expect([...got.rails]).toEqual([A]);
  });

  it("keeps a tile the person unfolded at the floor and folds the next smallest instead", () => {
    const tree = split("row", [20, 40, 40], [leaf(A), leaf(B), leaf(C)]);
    const got = solveWidths(tree, { width: 600, navWidth: 0 }, new Set([A]));
    expect([...got.rails]).toEqual([B]);
    const sizes = got.sizes.get(arrangementPathKey([]))!;
    expect(px(sizes[0], 600)).toBeCloseTo(TILE_FLOOR_PX);
    expect(px(sizes[1], 600)).toBeCloseTo(TILE_RAIL_PX);
    expect(px(sizes[2], 600)).toBeCloseTo(320);
  });

  it("leaves the others as rails when nothing more can fold, and nothing scrolls", () => {
    const tree = split("row", [20, 40, 40], [leaf(A), leaf(B), leaf(C)]);
    const got = solveWidths(tree, { width: 300, navWidth: 0 }, new Set([A]));
    expect([...got.rails].sort()).toEqual([B, C].sort());
    const sizes = got.sizes.get(arrangementPathKey([]))!;
    expect(sizes.reduce((a, b) => a + b, 0)).toBeCloseTo(100);
  });

  it("reads a column's width as its widest child's, and draws no heights", () => {
    const tree = split("row", [10, 90], [leaf(A), split("column", [50, 50], [leaf(B), leaf(C)])]);
    const got = solveWidths(tree, { width: 1000, navWidth: 0 }, NONE);
    expect(got.sizes.has(arrangementPathKey([1]))).toBe(false);
    expect(px(got.sizes.get(arrangementPathKey([]))![0], 1000)).toBeCloseTo(TILE_FLOOR_PX);
  });

  it("never touches the stored tree, and every drawn split is one of its paths", () => {
    const tree = split(
      "row",
      [15, 85],
      [leaf(A), split("row", [30, 30, 40], [leaf(B), leaf(C), leaf(D)])],
    );
    const before = structuredClone(tree);
    const child = tree.kind === "split" ? tree.children[1] : null;
    const got = solveWidths(tree, { width: 700, navWidth: 0 }, NONE);
    expect(tree).toEqual(before);
    expect(tree.kind === "split" && tree.children[1]).toBe(child);
    expect(got.sizes.size).toBeGreaterThan(0);
    for (const [key, sizes] of got.sizes) {
      let at: MosaicNode = tree;
      for (const i of key === "" ? [] : key.split(".").map(Number)) {
        if (at.kind !== "split") throw new Error(`no split at ${key}`);
        at = at.children[i];
      }
      expect(at.kind).toBe("split");
      expect(at.kind === "split" && at.children.length).toBe(sizes.length);
    }
  });

  it("is a pure function: the same input gives an equal arrangement", () => {
    const tree = split("row", [20, 40, 40], [leaf(A), leaf(B), leaf(C)]);
    const space = { width: 600, navWidth: 0 };
    expect(solveWidths(tree, space, NONE)).toEqual(solveWidths(tree, space, NONE));
  });
});

/** A dedicated pane beside the tiles: its stored size and the 220 px floor. */
const pane = (size: number) => ({ size, floor: PANE_FLOOR_PX });
/** The space of a bar row `row` px wide with the bar at its stored `size`. */
const barRow = (row: number, size: number, navWidth = 0) => ({
  width: row - size,
  navWidth,
  pane: pane(size),
});
const two = () => split("row", [50, 50], [leaf(A), leaf(B)]);
const three = () => split("row", [34, 33, 33], [leaf(A), leaf(B), leaf(C)]);

describe("solveWidths with a dedicated pane", () => {
  it.each([
    // row, stored bar, nav, tree, nav collapses, rails, bar drawn
    { row: 1030, size: 340, nav: 0, tree: two, collapseNav: false, rails: 0, bar: 340 },
    { row: 1030, size: 340, nav: 200, tree: three, collapseNav: true, rails: 0, bar: 340 },
    { row: 1030, size: 340, nav: 0, tree: three, collapseNav: false, rails: 1, bar: 340 },
    { row: 620, size: 220, nav: 0, tree: two, collapseNav: false, rails: 1, bar: 220 },
    { row: 460, size: 220, nav: 0, tree: two, collapseNav: false, rails: 1, bar: 0 },
  ])(
    "yields nav, then tile rails, then the bar: a $row px row, nav $nav",
    ({ row, size, nav, tree, collapseNav, rails, bar }) => {
      const got = solveWidths(tree(), barRow(row, size, nav), NONE);
      expect(got.collapseNav).toBe(collapseNav);
      expect(got.rails.size).toBe(rails);
      expect(got.pane?.px ?? size).toBe(bar);
      expect(got.pane?.folded ?? false).toBe(bar === 0);
    },
  );

  it("folds the bar under a 500 px row and not at 500", () => {
    expect(PANE_FOLD_BELOW_PX).toBe(500);
    expect(solveWidths(two(), barRow(499, 220), NONE).pane).toEqual({ px: 0, folded: true });
    expect(solveWidths(two(), barRow(500, 220), NONE).pane).toBeNull();
  });

  it("folds the bar with no tree, and with one tile that fits", () => {
    expect(solveWidths(null, barRow(499, 220), NONE).pane).toEqual({ px: 0, folded: true });
    expect(solveWidths(null, barRow(500, 220), NONE)).toBe(NO_ARRANGEMENT);
    const one = solveWidths(leaf(A), barRow(499, 220), NONE);
    expect(one.pane).toEqual({ px: 0, folded: true });
    expect(one.rails.size).toBe(0);
  });

  it("collapses the nav before the bar folds", () => {
    const got = solveWidths(two(), barRow(400, 220, 200), NONE);
    expect(got.collapseNav).toBe(true);
    expect(got.pane?.folded ?? false).toBe(false);
  });

  it("gives a folded bar's width to the tiles", () => {
    const got = solveWidths(two(), barRow(499, 220), NONE);
    expect(got.rails.size).toBe(1);
    const sizes = got.sizes.get(arrangementPathKey([]))!;
    expect(px(sizes[0], 499) + px(sizes[1], 499)).toBeCloseTo(499);
  });

  it("keeps the bar at its stored width when a selected workspace's tiles are short of room", () => {
    // Three tiles in the 350 px the bar leaves: two fold to rails, and the bar stays at 350.
    const short = solveWidths(three(), barRow(700, 350), NONE);
    expect(short.rails.size).toBe(2);
    expect(short.pane).toBeNull();
    // Nothing left to fold (both unfolded): the bar still never narrows for them.
    const unfolded = solveWidths(two(), barRow(700, 350), new Set([A, B]));
    expect(unfolded.rails.size).toBe(0);
    expect(unfolded.pane).toBeNull();
    expect(solveWidths(two(), barRow(560, 280), new Set([A, B])).pane).toBeNull();
  });

  it("keeps a tile the person unfolded at the floor beside the bar", () => {
    const got = solveWidths(two(), barRow(620, 220), new Set([A]));
    expect([...got.rails]).toEqual([B]);
    expect(got.pane).toBeNull();
    const sizes = got.sizes.get(arrangementPathKey([]))!;
    expect(px(sizes[0], 400)).toBeGreaterThanOrEqual(TILE_FLOOR_PX);
  });

  it("yields in the same order on heights along a column", () => {
    const column = split("column", [50, 50], [leaf(A), leaf(B)]);
    const rowWise = solveWidths(two(), barRow(620, 220), NONE);
    const got = solveWidths(column, barRow(620, 220), NONE, "column");
    expect(got.rails.size).toBe(rowWise.rails.size);
    expect(got.pane).toEqual(rowWise.pane);
    expect(solveWidths(column, barRow(460, 220), NONE, "column").pane).toEqual({
      px: 0,
      folded: true,
    });
  });

  it("draws as today with no pane", () => {
    expect(solveWidths(two(), { width: 600, navWidth: 0 }, NONE).pane ?? null).toBeNull();
    expect(solveWidths(three(), { width: 600, navWidth: 0 }, NONE).pane).toBeNull();
  });
});

describe("solvePane", () => {
  it("folds under 500 px and otherwise keeps the stored size, never under the floor", () => {
    expect(solvePane(499, pane(220))).toEqual({ px: 0, folded: true });
    expect(solvePane(500, pane(220))).toEqual({ px: 220, folded: false });
    expect(solvePane(1030, pane(340))).toEqual({ px: 340, folded: false });
    expect(solvePane(1030, pane(100))).toEqual({ px: PANE_FLOOR_PX, folded: false });
  });
});
