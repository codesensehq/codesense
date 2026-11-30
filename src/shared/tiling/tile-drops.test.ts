// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { leafWorkspaceIds, seedTreeFromFlat, type MosaicNode } from "./mosaic-tree";
import { dragZoneTiles, dropAt, type TileDragSource } from "./tile-drops";
import type { TileLayout } from "./tile-keys";
import { TABS_MAX, tabsOf, type CellTabsMap } from "./tile-tabs";
import type { TileDropSide, ZoneRect } from "./zones";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const cells = (entries: Record<string, { keys: string[]; active?: string }>): CellTabsMap =>
  new Map(
    Object.entries(entries).map(([cell, t]) => [
      cell,
      { keys: t.keys, active: t.active ?? t.keys[0] },
    ]),
  );

// a | (b over c): a holds two tabs, b one, c one.
const COLUMN: MosaicNode = {
  kind: "split",
  axis: "column",
  children: [leaf("b"), leaf("c")],
  sizes: [50, 50],
};
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  children: [leaf("a"), COLUMN],
  sizes: [60, 40],
};
const LAYOUT: TileLayout = {
  tree: TREE,
  cells: cells({ a: { keys: ["a", "doc"], active: "doc" } }),
};

const tab = (cell: string, key: string): TileDragSource => ({ kind: "tab", cell, key });
const tile = (cell: string): TileDragSource => ({ kind: "tile", cell });

describe("dropAt: a tab on a centre joins that tile", () => {
  it("becomes the target's shown tab, and its tile keeps the rest", () => {
    const drop = dropAt(LAYOUT, tab("a", "doc"), { tileId: "b", side: "center" })!;
    expect(drop.cell).toBe("b");
    expect(tabsOf(drop.layout.cells, "b")).toEqual({ keys: ["b", "doc"], active: "doc" });
    expect(tabsOf(drop.layout.cells, "a")).toEqual({ keys: ["a"], active: "a" });
    // The tree is untouched, so nothing in it redraws.
    expect(drop.layout.tree).toBe(TREE);
    expect(drop.closed).toBeNull();
  });

  it("closes a tile its only tab leaves, the tile beside taking its space", () => {
    const drop = dropAt(LAYOUT, tab("c", "c"), { tileId: "a", side: "center" })!;
    expect(drop.closed).toBe("c");
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["a", "b"]);
    expect(tabsOf(drop.layout.cells, "a")).toEqual({ keys: ["a", "doc", "c"], active: "c" });
  });

  it("joins a tile of any kind: the kit knows no kinds", () => {
    const layout: TileLayout = {
      tree: seedTreeFromFlat(["agent:o:t/lead", "doc:o:t/handbook.md"], "row"),
      cells: new Map(),
    };
    const drop = dropAt(layout, tab("doc:o:t/handbook.md", "doc:o:t/handbook.md"), {
      tileId: "agent:o:t/lead",
      side: "center",
    })!;
    expect(tabsOf(drop.layout.cells, "agent:o:t/lead").active).toBe("doc:o:t/handbook.md");
  });

  it("refuses its own tile's centre and a full tile", () => {
    expect(dropAt(LAYOUT, tab("a", "doc"), { tileId: "a", side: "center" })).toBeNull();
    const full = Array.from({ length: TABS_MAX }, (_, i) => (i === 0 ? "b" : `k${i}`));
    const layout = { tree: TREE, cells: cells({ b: { keys: full } }) };
    expect(dropAt(layout, tab("c", "c"), { tileId: "b", side: "center" })).toBeNull();
  });
});

describe("dropAt: a tab on an edge splits off into its own tile", () => {
  it("pulls a tab off its own two-tab tile, beside it, keeping the other subtree", () => {
    const drop = dropAt(LAYOUT, tab("a", "doc"), { tileId: "a", side: "left" })!;
    expect(drop.cell).toBe("doc");
    const root = drop.layout.tree as Extract<MosaicNode, { kind: "split" }>;
    expect(leafWorkspaceIds(root)).toEqual(["doc", "a", "b", "c"]);
    // The same-axis split takes half of a's 60: the column beside is the same object.
    expect(root.sizes).toEqual([30, 30, 40]);
    expect(root.children[2]).toBe(COLUMN);
    expect(tabsOf(drop.layout.cells, "a")).toEqual({ keys: ["a"], active: "a" });
    expect(tabsOf(drop.layout.cells, "doc")).toEqual({ keys: ["doc"], active: "doc" });
  });

  it("pulls off a tile's namesake tab: the tile takes the name of the tab it shows next", () => {
    const drop = dropAt(LAYOUT, tab("a", "a"), { tileId: "a", side: "bottom" })!;
    expect(drop.renamed).toEqual({ from: "a", to: "doc" });
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["doc", "a", "b", "c"]);
    const root = drop.layout.tree as Extract<MosaicNode, { kind: "split" }>;
    expect(root.children[0]).toMatchObject({ kind: "split", axis: "column" });
  });

  it("offers a one-tab tile no pull-off: its only tab is the tile", () => {
    for (const side of ["left", "right", "top", "bottom", "center"] as const)
      expect(dropAt(LAYOUT, tab("b", "b"), { tileId: "b", side })).toBeNull();
  });

  it("splits beside another tile, closing a tile its only tab left", () => {
    const drop = dropAt(LAYOUT, tab("b", "b"), { tileId: "a", side: "right" })!;
    expect(drop.closed).toBe("b");
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["a", "b", "c"]);
    const root = drop.layout.tree as Extract<MosaicNode, { kind: "split" }>;
    expect(root.axis).toBe("row");
    expect(root.children.map((c) => c.kind)).toEqual(["leaf", "leaf", "leaf"]);
  });
});

describe("dropAt: a tile by its tab bar", () => {
  it("swaps on a centre, keeping every size and every tab", () => {
    const drop = dropAt(LAYOUT, tile("a"), { tileId: "c", side: "center" })!;
    expect(drop.cell).toBe("a");
    expect(drop.layout.cells).toBe(LAYOUT.cells);
    const root = drop.layout.tree as Extract<MosaicNode, { kind: "split" }>;
    expect(root.sizes).toEqual([60, 40]);
    expect(leafWorkspaceIds(root)).toEqual(["c", "b", "a"]);
  });

  it("swaps a one-tab tile as any tile", () => {
    const drop = dropAt(LAYOUT, tile("b"), { tileId: "a", side: "center" })!;
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["b", "a", "c"]);
  });

  it("re-docks on an edge, and refuses the edge it already holds", () => {
    const drop = dropAt(LAYOUT, tile("c"), { tileId: "a", side: "left" })!;
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["c", "a", "b"]);
    expect(drop.layout.cells).toBe(LAYOUT.cells);
    // c already sits below b.
    expect(dropAt(LAYOUT, tile("c"), { tileId: "b", side: "bottom" })).toBeNull();
  });

  it("refuses its own tile and a tile not in the tree", () => {
    for (const side of ["left", "right", "top", "bottom", "center"] as const)
      expect(dropAt(LAYOUT, tile("a"), { tileId: "a", side })).toBeNull();
    expect(dropAt(LAYOUT, tile("a"), { tileId: "gone", side: "center" })).toBeNull();
    expect(dropAt(LAYOUT, tile("gone"), { tileId: "a", side: "center" })).toBeNull();
  });
});

describe("dragZoneTiles", () => {
  const RECTS = new Map<string, ZoneRect>([
    ["a", { left: 0, top: 0, width: 600, height: 400 }],
    ["b", { left: 600, top: 0, width: 600, height: 200 }],
    ["c", { left: 600, top: 200, width: 600, height: 200 }],
  ]);
  const sidesOf = (source: TileDragSource, blocked?: (tileId: string) => TileDropSide[]) =>
    Object.fromEntries(
      dragZoneTiles(LAYOUT, source, RECTS, blocked).map((t) => [t.id, t.disabledSides ?? []]),
    );

  it("disables every side of the dragged tile, and the edge a tile already holds", () => {
    expect(sidesOf(tile("c"))).toEqual({
      a: [],
      b: ["bottom"],
      c: ["left", "right", "top", "bottom", "center"],
    });
  });

  it("offers a two-tab tile's own edges to its tab, never its own centre", () => {
    expect(sidesOf(tab("a", "doc")).a).toEqual(["center"]);
  });

  it("offers a one-tab tile no zone of its own", () => {
    expect(sidesOf(tab("b", "b")).b).toEqual(["left", "right", "top", "bottom", "center"]);
  });

  it("offers no side the caller blocks, and leaves out a tile with no rect", () => {
    const blocked = (id: string): TileDropSide[] => (id === "b" ? ["center", "top"] : []);
    expect(sidesOf(tab("a", "doc"), blocked)).toEqual({
      a: ["center"],
      b: ["top", "center"],
      c: [],
    });
    const rects = new Map(RECTS);
    rects.delete("c");
    expect(dragZoneTiles(LAYOUT, tile("a"), rects).map((t) => t.id)).toEqual(["a", "b"]);
  });
});
