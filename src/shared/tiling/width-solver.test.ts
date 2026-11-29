// SPDX-License-Identifier: MIT
/**
 * The width solver: from the tree the view draws, the space and the tiles the person unfolded,
 * the arrangement the kit draws. Nav first, then the smallest tile folds to a rail, from the one
 * 250 px floor; the stored tree is never touched and its paths stay valid.
 */
import { describe, expect, it } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { TILE_FLOOR_PX, TILE_RAIL_PX } from "./size-class";
import { fixtureRefs, leaf } from "./tile-host.test-util";
import { NO_ARRANGEMENT, arrangementPathKey, solveWidths } from "./width-solver";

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
