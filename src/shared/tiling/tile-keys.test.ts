// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import type { CellTabs } from "./tile-host";
import {
  closeTile,
  leafRects,
  moveTabToward,
  pickTab,
  placeKey,
  reopenTile,
  shiftTab,
  stepTab,
  tileNeighbour,
  type TileLayout,
} from "./tile-keys";
import type { CellTabsMap } from "./tile-tabs";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (children: MosaicNode[], sizes?: number[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  children,
  sizes: sizes ?? children.map(() => 100 / children.length),
});
const column = (children: MosaicNode[], sizes?: number[]): MosaicNode => ({
  kind: "split",
  axis: "column",
  children,
  sizes: sizes ?? children.map(() => 100 / children.length),
});
const cells = (entries: Record<string, CellTabs> = {}): CellTabsMap =>
  new Map(Object.entries(entries));

// a | b
//   |---
//   | c
const tree = row([leaf("a"), column([leaf("b"), leaf("c")])], [40, 60]);

describe("leaf rects", () => {
  it("lays each leaf out in the unit square by its splits' sizes", () => {
    const rects = leafRects(tree);
    expect(rects.get("a")).toEqual({ x: 0, y: 0, w: 0.4, h: 1 });
    expect(rects.get("b")).toEqual({ x: 0.4, y: 0, w: 0.6, h: 0.5 });
    expect(rects.get("c")).toEqual({ x: 0.4, y: 0.5, w: 0.6, h: 0.5 });
  });

  it("has no rects for no tree", () => {
    expect(leafRects(null).size).toBe(0);
  });
});

describe("tile neighbour", () => {
  it("finds the geometric neighbour each way", () => {
    expect(tileNeighbour(tree, "a", "right")).toBe("b");
    expect(tileNeighbour(tree, "b", "left")).toBe("a");
    expect(tileNeighbour(tree, "c", "left")).toBe("a");
    expect(tileNeighbour(tree, "b", "down")).toBe("c");
    expect(tileNeighbour(tree, "c", "up")).toBe("b");
  });

  it("does nothing at an edge: no wrap-around", () => {
    expect(tileNeighbour(tree, "a", "left")).toBeNull();
    expect(tileNeighbour(tree, "a", "up")).toBeNull();
    expect(tileNeighbour(tree, "b", "right")).toBeNull();
    expect(tileNeighbour(tree, "c", "down")).toBeNull();
    expect(tileNeighbour(leaf("a"), "a", "right")).toBeNull();
  });

  it("prefers the neighbour sharing the most edge", () => {
    // a spans the top; b and c sit under it, c wider.
    const t = column([leaf("a"), row([leaf("b"), leaf("c")], [30, 70])]);
    expect(tileNeighbour(t, "a", "down")).toBe("c");
  });

  it("knows no neighbour of a tile not in the tree", () => {
    expect(tileNeighbour(tree, "zz", "right")).toBeNull();
  });
});

describe("move a tab toward a side", () => {
  const start: TileLayout = {
    tree,
    cells: cells({ a: { keys: ["a", "x"], active: "x" } }),
  };

  it("joins the nearest tile that way and shows it there", () => {
    const moved = moveTabToward(start, "a", "x", "right");
    expect(moved?.cell).toBe("b");
    expect(moved?.layout.tree).toBe(tree);
    expect(moved?.layout.cells.get("a")).toEqual({ keys: ["a"], active: "a" });
    expect(moved?.layout.cells.get("b")).toEqual({ keys: ["b", "x"], active: "x" });
  });

  it("splits off into a new tile when no tile is that way", () => {
    const moved = moveTabToward(start, "a", "x", "left");
    expect(moved?.cell).toBe("x");
    expect(moved?.layout.tree).toEqual(
      row([leaf("x"), leaf("a"), column([leaf("b"), leaf("c")])], [20, 20, 60]),
    );
    expect(moved?.layout.cells.get("a")).toEqual({ keys: ["a"], active: "a" });
    expect(moved?.layout.cells.has("x")).toBe(false);
  });

  it("closes the source tile when its last tab leaves, its neighbour taking the space", () => {
    const one: TileLayout = { tree, cells: cells() };
    const moved = moveTabToward(one, "a", "a", "right");
    expect(moved?.cell).toBe("b");
    expect(moved?.layout.tree).toEqual(column([leaf("b"), leaf("c")]));
    expect(moved?.layout.cells.get("b")).toEqual({ keys: ["b", "a"], active: "a" });
  });

  it("refuses to split off a tile's only tab: it is already alone that way", () => {
    expect(moveTabToward({ tree, cells: cells() }, "a", "a", "left")).toBeNull();
  });

  it("renames the source when its namesake tab splits off", () => {
    const named: TileLayout = { tree, cells: cells({ a: { keys: ["a", "x"], active: "a" } }) };
    const moved = moveTabToward(named, "a", "a", "up");
    expect(moved?.cell).toBe("a");
    expect(moved?.layout.tree).toEqual(
      row([column([leaf("a"), leaf("x")]), column([leaf("b"), leaf("c")])], [40, 60]),
    );
    expect(moved?.layout.cells.get("x")).toBeUndefined();
    expect(moved?.layout.cells.get("a")).toBeUndefined();
  });

  it("refuses a tab the cell does not hold, and a full neighbour", () => {
    expect(moveTabToward(start, "a", "nope", "right")).toBeNull();
    const full = Array.from({ length: 64 }, (_, i) => `t${i}`);
    const crowded: TileLayout = {
      tree,
      cells: cells({ a: { keys: ["a", "x"], active: "x" }, b: { keys: full, active: "t0" } }),
    };
    expect(moveTabToward(crowded, "a", "x", "right")).toBeNull();
  });
});

describe("tab keys in a bar", () => {
  const bar = cells({ a: { keys: ["p", "q", "r", "s"], active: "q" } });

  it("picks tab N, and 9 picks the last", () => {
    expect(pickTab(bar, "a", 1).get("a")?.active).toBe("p");
    expect(pickTab(bar, "a", 3).get("a")?.active).toBe("r");
    expect(pickTab(bar, "a", 9).get("a")?.active).toBe("s");
  });

  it("changes nothing for a tab N the bar has not got, or the one shown", () => {
    expect(pickTab(bar, "a", 6)).toBe(bar);
    expect(pickTab(bar, "a", 2)).toBe(bar);
  });

  it("steps and wraps at the ends", () => {
    expect(stepTab(bar, "a", "next").get("a")?.active).toBe("r");
    expect(stepTab(bar, "a", "prev").get("a")?.active).toBe("p");
    const atEnd = cells({ a: { keys: ["p", "q"], active: "q" } });
    expect(stepTab(atEnd, "a", "next").get("a")?.active).toBe("p");
    expect(stepTab(pickTab(bar, "a", 1), "a", "prev").get("a")?.active).toBe("s");
  });

  it("steps nowhere in a one-tab bar", () => {
    const one = cells();
    expect(stepTab(one, "a", "next")).toBe(one);
  });

  it("moves the shown tab left or right in its bar, stopping at the ends", () => {
    expect(shiftTab(bar, "a", "q", -1).get("a")).toEqual({
      keys: ["q", "p", "r", "s"],
      active: "q",
    });
    expect(shiftTab(bar, "a", "q", 1).get("a")?.keys).toEqual(["p", "r", "q", "s"]);
    expect(shiftTab(bar, "a", "p", -1)).toBe(bar);
    expect(shiftTab(bar, "a", "s", 1)).toBe(bar);
  });
});

describe("close and reopen a tile at its place", () => {
  const layout: TileLayout = {
    tree,
    cells: cells({ c: { keys: ["c", "k"], active: "k" } }),
  };

  it("remembers what closed: its tabs, and the layout before and after", () => {
    const closed = closeTile(layout, "c");
    expect(closed?.layout.tree).toEqual(row([leaf("a"), leaf("b")], [40, 60]));
    expect(closed?.layout.cells.has("c")).toBe(false);
    expect(closed?.memory).toMatchObject({
      cell: "c",
      tabs: { keys: ["c", "k"], active: "k" },
      beside: { targetWorkspaceId: "b", axis: "column", side: "after" },
    });
  });

  it("reopens at the same place, side and size when nothing moved since", () => {
    const closed = closeTile(layout, "c")!;
    const reopened = reopenTile(closed.layout, closed.memory);
    expect(reopened?.layout.tree).toEqual(tree);
    expect(reopened?.layout.cells.get("c")).toEqual({ keys: ["c", "k"], active: "k" });
    expect(reopened?.beside).toBe("b");
    expect(reopened?.side).toBe("below");
  });

  it("reopens beside its old neighbour at its old size when the layout changed", () => {
    const sized = row(
      [leaf("a"), column([leaf("b"), leaf("c"), leaf("d")], [25, 25, 50])],
      [40, 60],
    );
    const closed = closeTile({ tree: sized, cells: cells() }, "c")!;
    // a closes too, so the layout is no longer the one c left.
    const changed = closeTile(closed.layout, "a")!.layout;
    const reopened = reopenTile(changed, closed.memory);
    const next = reopened?.layout.tree;
    expect(next?.kind === "split" && next.axis).toBe("column");
    if (next?.kind !== "split") return;
    expect(next.children).toEqual([leaf("b"), leaf("c"), leaf("d")]);
    [25, 25, 50].forEach((size, i) => expect(next.sizes[i]).toBeCloseTo(size));
    expect(reopened?.beside).toBe("b");
  });

  it("reopens as the only tile when the tree is empty, and refuses one already open", () => {
    const closed = closeTile({ tree: leaf("c"), cells: cells() }, "c")!;
    expect(closed.layout.tree).toBeNull();
    expect(reopenTile(closed.layout, closed.memory)?.layout.tree).toEqual(leaf("c"));
    expect(reopenTile({ tree, cells: cells() }, closed.memory)).toBeNull();
  });

  it("reopens next to any tile when its neighbour is gone", () => {
    const closed = closeTile(layout, "c")!;
    const reopened = reopenTile({ tree: leaf("z"), cells: cells() }, closed.memory);
    expect(reopened?.layout.tree).toEqual(row([leaf("z"), leaf("c")], [50, 50]));
    expect(reopened?.beside).toBe("z");
  });

  it("refuses a cell not in the tree", () => {
    expect(closeTile(layout, "nope")).toBeNull();
  });
});

describe("place a key", () => {
  const layout: TileLayout = {
    tree,
    cells: cells({ b: { keys: ["b", "doc:o:t/x.md"], active: "b" } }),
  };

  it("focuses a thing already open where it is and never copies it", () => {
    const placed = placeKey(layout, "doc:o:t/x.md", { focused: "a" });
    expect(placed.cell).toBe("b");
    expect(placed.layout.cells.get("b")).toEqual({
      keys: ["b", "doc:o:t/x.md"],
      active: "doc:o:t/x.md",
    });
    expect(placed.layout.cells.get("a")).toBeUndefined();
    expect(placeKey(layout, "c", { focused: "a" })).toMatchObject({ cell: "c", layout });
  });

  it("treats another view of the same file as a different thing", () => {
    const other = "doc:o:t/x.md?session=s1";
    const placed = placeKey(layout, other, { focused: "a" });
    expect(placed.cell).toBe("a");
    expect(placed.layout.cells.get("a")).toEqual({ keys: ["a", other], active: other });
  });

  it("lands as a tab of the focused tile, or the last-focused one", () => {
    expect(placeKey(layout, "n", { focused: "c" }).cell).toBe("c");
    expect(placeKey(layout, "n", { focused: null, lastFocused: "a" }).cell).toBe("a");
    expect(placeKey(layout, "n", { focused: "gone", lastFocused: "a" }).cell).toBe("a");
  });

  it("falls back to the first tile, and to a new tree when there is none", () => {
    expect(placeKey(layout, "n", { focused: null }).cell).toBe("a");
    const empty = placeKey({ tree: null, cells: cells() }, "n", { focused: null });
    expect(empty.cell).toBe("n");
    expect(empty.layout.tree).toEqual(leaf("n"));
  });
});
