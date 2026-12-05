// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

import { switcherTileOf } from "./switcher-tile";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const split = (axis: "row" | "column", ...children: MosaicNode[]): MosaicNode => ({
  kind: "split",
  axis,
  children,
  sizes: children.map(() => 100 / children.length),
});

describe("switcherTileOf", () => {
  it("is null with no tree", () => {
    expect(switcherTileOf(null)).toBeNull();
  });

  it("is the one tile", () => {
    expect(switcherTileOf(leaf("a"))).toBe("a");
  });

  it("is the top tile of a column", () => {
    expect(switcherTileOf(split("column", leaf("top"), leaf("under")))).toBe("top");
  });

  it("is the leftmost tile of a row", () => {
    expect(switcherTileOf(split("row", leaf("left"), leaf("right")))).toBe("left");
  });

  it("is the top-left leaf of a nested tree", () => {
    const tree = split(
      "column",
      split("row", split("column", leaf("tl"), leaf("tl-under")), leaf("tr")),
      leaf("bottom"),
    );
    expect(switcherTileOf(tree)).toBe("tl");
  });

  it("follows a split of the top-left tile, and a tile moved into its place", () => {
    expect(switcherTileOf(split("row", leaf("new"), leaf("old")))).toBe("new");
    expect(switcherTileOf(split("column", leaf("moved"), leaf("old")))).toBe("moved");
  });
});
