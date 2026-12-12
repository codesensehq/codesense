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
const terminal = (cell: string, key: string): TileDragSource => ({ kind: "terminal", cell, key });
const outside = (key: string): TileDragSource => ({ kind: "outside", cell: "area", key });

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

  it("splits a two-tab tile's tab off beside another tile", () => {
    const drop = dropAt(LAYOUT, tab("a", "doc"), { tileId: "c", side: "right" })!;
    expect(drop.cell).toBe("doc");
    expect(drop.closed).toBeNull();
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["a", "b", "c", "doc"]);
    expect(tabsOf(drop.layout.cells, "a")).toEqual({ keys: ["a"], active: "a" });
  });

  it("moves a one-tab tile's tab as its tile: same layout, sizes and all, and no tile closes", () => {
    for (const zone of [
      { tileId: "a", side: "right" },
      { tileId: "a", side: "top" },
      { tileId: "c", side: "left" },
    ] as const) {
      const byTab = dropAt(LAYOUT, tab("b", "b"), zone)!;
      const byTile = dropAt(LAYOUT, tile("b"), zone)!;
      expect(byTab, `${zone.tileId} ${zone.side}`).toEqual(byTile);
      expect(byTab.closed).toBeNull();
      expect(byTab.cell).toBe("b");
    }
  });

  it("refuses a one-tab tile's tab on the edge its tile already holds, as its tile's drag does", () => {
    // c already sits below b.
    expect(dropAt(LAYOUT, tab("c", "c"), { tileId: "b", side: "bottom" })).toBeNull();
    const row: TileLayout = { tree: seedTreeFromFlat(["a", "b", "c"], "row"), cells: new Map() };
    expect(dropAt(row, tab("c", "c"), { tileId: "b", side: "right" })).toBeNull();
    expect(dropAt(row, tile("c"), { tileId: "b", side: "right" })).toBeNull();
  });
});

describe("dropAt: a tile by its tab bar", () => {
  it("joins on a centre with every tab it holds, its shown tab shown there, and closes", () => {
    const drop = dropAt(LAYOUT, tile("a"), { tileId: "c", side: "center" })!;
    expect(drop.cell).toBe("c");
    expect(drop.closed).toBe("a");
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["b", "c"]);
    expect(tabsOf(drop.layout.cells, "c")).toEqual({ keys: ["c", "a", "doc"], active: "doc" });
  });

  it("joins a one-tab tile as any tile", () => {
    const drop = dropAt(LAYOUT, tile("b"), { tileId: "a", side: "center" })!;
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["a", "c"]);
    expect(tabsOf(drop.layout.cells, "a").keys).toEqual(["a", "doc", "b"]);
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

describe("dropAt: a terminal from a workspace's panes", () => {
  it("joins a tile's centre as its shown tab, the tree untouched", () => {
    const drop = dropAt(LAYOUT, terminal("c", "sh-1"), { tileId: "b", side: "center" })!;
    expect(drop.cell).toBe("b");
    expect(tabsOf(drop.layout.cells, "b")).toEqual({ keys: ["b", "sh-1"], active: "sh-1" });
    expect(drop.layout.tree).toBe(TREE);
    expect(drop.closed).toBeNull();
  });

  it("splits off into a tile of its own on an edge, its workspace's own edge too", () => {
    const beside = dropAt(LAYOUT, terminal("c", "sh-1"), { tileId: "a", side: "left" })!;
    expect(beside.cell).toBe("sh-1");
    expect(leafWorkspaceIds(beside.layout.tree)).toEqual(["sh-1", "a", "b", "c"]);
    const own = dropAt(LAYOUT, terminal("c", "sh-1"), { tileId: "c", side: "bottom" })!;
    expect(leafWorkspaceIds(own.layout.tree)).toEqual(["a", "b", "c", "sh-1"]);
    // Its workspace keeps its tile: the terminal leaves only the workspace's panes.
    expect(own.closed).toBeNull();
  });

  it("refuses its workspace's centre, a full tile, a tile not in the tree, and a tiled terminal", () => {
    const full: TileLayout = {
      tree: TREE,
      cells: cells({ b: { keys: Array.from({ length: TABS_MAX }, (_, i) => `k${i}`) } }),
    };
    expect(dropAt(full, terminal("c", "sh-1"), { tileId: "b", side: "center" })).toBeNull();
    expect(dropAt(LAYOUT, terminal("c", "sh-1"), { tileId: "c", side: "center" })).toBeNull();
    expect(dropAt(LAYOUT, terminal("c", "sh-1"), { tileId: "gone", side: "left" })).toBeNull();
    expect(dropAt(LAYOUT, terminal("gone", "sh-1"), { tileId: "a", side: "left" })).toBeNull();
    expect(dropAt(LAYOUT, terminal("c", "doc"), { tileId: "b", side: "left" })).toBeNull();
    expect(dropAt(LAYOUT, terminal("c", "b"), { tileId: "a", side: "left" })).toBeNull();
  });
});

describe("dropAt: a tab from outside every tree", () => {
  it("joins a tile's centre as its shown tab, the tree untouched", () => {
    const drop = dropAt(LAYOUT, outside("doc-x"), { tileId: "b", side: "center" })!;
    expect(drop.cell).toBe("b");
    expect(tabsOf(drop.layout.cells, "b")).toEqual({ keys: ["b", "doc-x"], active: "doc-x" });
    expect(drop.layout.tree).toBe(TREE);
    expect(drop.closed).toBeNull();
  });

  it("splits off into a tile of its own on an edge of any tile", () => {
    const right = dropAt(LAYOUT, outside("doc-x"), { tileId: "a", side: "right" })!;
    expect(right.cell).toBe("doc-x");
    expect(leafWorkspaceIds(right.layout.tree)).toEqual(["a", "doc-x", "b", "c"]);
    const below = dropAt(LAYOUT, outside("doc-x"), { tileId: "c", side: "bottom" })!;
    expect(leafWorkspaceIds(below.layout.tree)).toEqual(["a", "b", "c", "doc-x"]);
  });

  it("refuses a key the layout holds, a full tile, and a tile not in the tree", () => {
    const full: TileLayout = {
      tree: TREE,
      cells: cells({ b: { keys: Array.from({ length: TABS_MAX }, (_, i) => `k${i}`) } }),
    };
    expect(dropAt(full, outside("doc-x"), { tileId: "b", side: "center" })).toBeNull();
    expect(dropAt(LAYOUT, outside("doc"), { tileId: "b", side: "center" })).toBeNull();
    expect(dropAt(LAYOUT, outside("b"), { tileId: "a", side: "left" })).toBeNull();
    expect(dropAt(LAYOUT, outside("doc-x"), { tileId: "gone", side: "left" })).toBeNull();
  });
});

describe("dragZoneTiles", () => {
  // 1500 px at the tree's 60/40: a is 900 px, b and c 600 px, so every split keeps the floor.
  const RECTS = new Map<string, ZoneRect>([
    ["a", { left: 0, top: 0, width: 900, height: 400 }],
    ["b", { left: 900, top: 0, width: 600, height: 200 }],
    ["c", { left: 900, top: 200, width: 600, height: 200 }],
  ]);
  const sidesOf = (source: TileDragSource, blocked?: (tileId: string) => TileDropSide[]) =>
    Object.fromEntries(
      dragZoneTiles(LAYOUT, source, RECTS, { blocked }).map((t) => [t.id, t.disabledSides ?? []]),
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

  it("offers a terminal its own workspace's edges, never that workspace's centre", () => {
    expect(sidesOf(terminal("c", "sh-1"))).toEqual({ a: [], b: [], c: ["center"] });
  });

  it("offers a one-tab tile's tab no edge its tile already holds", () => {
    expect(sidesOf(tab("c", "c")).b).toEqual(["bottom"]);
  });

  describe("the 250 px floor, on the layout the drop leaves", () => {
    // a | (b over c), half and half.
    const HALVES: TileLayout = {
      tree: {
        kind: "split",
        axis: "row",
        children: [leaf("a"), { ...COLUMN }],
        sizes: [50, 50],
      },
      cells: cells({ a: { keys: ["a", "doc"] } }),
    };
    const rectsAt = (width: number) =>
      new Map<string, ZoneRect>([
        ["a", { left: 0, top: 0, width: width / 2, height: 400 }],
        ["b", { left: width / 2, top: 0, width: width / 2, height: 200 }],
        ["c", { left: width / 2, top: 200, width: width / 2, height: 200 }],
      ]);
    const sides = (source: TileDragSource, width: number, id: string) =>
      dragZoneTiles(HALVES, source, rectsAt(width)).find((t) => t.id === id)?.disabledSides;

    it("offers a re-dock the target grows into, though the target is drawn narrow", () => {
      // Tile a leaves, the column fills 800 px, and b splits into two 400 px tiles; b is drawn
      // 400 px wide before the drop.
      expect(sides(tile("a"), 800, "b")).not.toContain("left");
      // At 450 px every tile is 225 px before and after: the drop narrows none of them.
      expect(sides(tile("a"), 450, "b")).not.toContain("left");
    });

    it("offers a narrow layout the drops that narrow nothing, and refuses the ones that do", () => {
      // a | b | c at 10/45/45 of 1500 px: a is 150 px, under the floor already.
      const NARROW: TileLayout = {
        tree: {
          kind: "split",
          axis: "row",
          children: [leaf("a"), leaf("b"), leaf("c")],
          sizes: [10, 45, 45],
        },
        cells: new Map(),
      };
      const rects = new Map<string, ZoneRect>([
        ["a", { left: 0, top: 0, width: 150, height: 400 }],
        ["b", { left: 150, top: 0, width: 675, height: 400 }],
        ["c", { left: 825, top: 0, width: 675, height: 400 }],
      ]);
      const sidesOf = (source: TileDragSource, id: string) =>
        dragZoneTiles(NARROW, source, rects).find((t) => t.id === id)?.disabledSides;
      // b joins c, or a, and gives its width to the tile beside it: a join narrows nothing.
      expect(sidesOf(tile("b"), "c")).not.toContain("center");
      expect(sidesOf(tile("b"), "a")).not.toContain("center");
      // Docking b left of a halves a's 150 px.
      expect(sidesOf(tile("b"), "a")).toContain("left");
      // Stacking b over c leaves a as it is and widens c.
      expect(sidesOf(tile("b"), "c")).not.toContain("top");
    });

    it("offers no split that leaves a tile under the floor, and keeps top and bottom", () => {
      // doc off b's left at 980 px: b's 490 px halve to 245.
      expect(sides(tab("a", "doc"), 980, "b")).toEqual(expect.arrayContaining(["left", "right"]));
      expect(sides(tab("a", "doc"), 980, "b")).not.toContain("top");
      expect(sides(tab("a", "doc"), 980, "b")).not.toContain("bottom");
      // At 1000 px both halves keep exactly the floor.
      expect(sides(tab("a", "doc"), 1000, "b")).not.toContain("left");
    });

    it("never refuses a join: it narrows no tile", () => {
      expect(sides(tab("a", "doc"), 300, "b")).not.toContain("center");
    });

    it("measures a tile its namesake tab leaves as the tile it was, not a new one", () => {
      // At 300 px every tile is 150 px. Tab a leaves tile a, which takes doc's name at 150 px.
      expect(sides(tab("a", "a"), 300, "b")).not.toContain("center");
      expect(sides(tab("a", "a"), 300, "c")).not.toContain("center");
    });

    it("measures the floor at the width it is given over the rects' span", () => {
      const disabled = dragZoneTiles(HALVES, tab("a", "doc"), rectsAt(1000), {
        width: 980,
      }).find((t) => t.id === "b")?.disabledSides;
      expect(disabled).toContain("left");
    });
  });
});
