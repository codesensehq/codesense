// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { hiddenLeavesOf, tileViewZoomOf } from "./tile-view-zoom";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const split = (axis: "row" | "column", ...children: MosaicNode[]): MosaicNode => ({
  kind: "split",
  axis,
  children,
  sizes: children.map(() => 100 / children.length),
});

// Two rows: a | b above, c below.
const TREE = split("column", split("row", leaf("a"), leaf("b")), leaf("c"));

describe("tileViewZoomOf", () => {
  it("Expand zooms at every split, hiding every other tile", () => {
    const zoom = tileViewZoomOf(TREE, "a", "fill");
    expect(zoom).toEqual({ path: [0, 0], from: 0 });
    expect(hiddenLeavesOf(TREE, zoom)).toEqual(["c", "b"]);
  });

  it("full width zooms at the tile's row only: the tile beside it hides, the row below stays", () => {
    const zoom = tileViewZoomOf(TREE, "a", "width");
    expect(zoom).toEqual({ path: [0, 0], from: 1 });
    expect(hiddenLeavesOf(TREE, zoom)).toEqual(["b"]);
  });

  it("full height zooms at the tile's nearest column", () => {
    const zoom = tileViewZoomOf(TREE, "b", "height");
    expect(zoom).toEqual({ path: [0], from: 0 });
    expect(hiddenLeavesOf(TREE, zoom)).toEqual(["c"]);
  });

  it("is null with nothing to hide that way, or no such tile", () => {
    expect(tileViewZoomOf(TREE, "c", "width")).toBeNull();
    expect(tileViewZoomOf(split("row", leaf("a"), leaf("b")), "a", "height")).toBeNull();
    expect(tileViewZoomOf(leaf("a"), "a", "fill")).toBeNull();
    expect(tileViewZoomOf(TREE, "gone", "fill")).toBeNull();
    expect(hiddenLeavesOf(TREE, null)).toEqual([]);
  });
});
