// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { leafWorkspaceIds, type MosaicNode } from "./mosaic-tree";
import type { CellTabs } from "./tile-host";
import {
  closeKey,
  closeTile,
  isMinimizedEntry,
  leafRects,
  moveGroupToward,
  moveTabToward,
  pickTab,
  placeKey,
  reopenClosed,
  shiftTab,
  stepTab,
  tileNeighbour,
  type ClosedEntry,
  type TileDirection,
  type TileLayout,
} from "./tile-keys";
import { TABS_MAX, tabsOf, type CellTabsMap } from "./tile-tabs";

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

  it("prefers the neighbour sharing the most edge among the nearest", () => {
    // a spans the top; b and c sit under it, c wider.
    const t = column([leaf("a"), row([leaf("b"), leaf("c")], [30, 70])]);
    expect(tileNeighbour(t, "a", "down")).toBe("c");
  });

  it("takes the nearest before the one sharing more edge", () => {
    // b and d stack between a and c; c, further, shares all of a's edge.
    const t = row([leaf("a"), column([leaf("b"), leaf("d")], [40, 60]), leaf("c")]);
    expect(tileNeighbour(t, "a", "right")).toBe("d");
    expect(
      tileNeighbour(row([leaf("a"), column([leaf("b"), leaf("d")]), leaf("c")]), "a", "right"),
    ).not.toBe("c");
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
    expect(moved).toMatchObject({ cell: "b", closed: null, renamed: null });
    expect(moved?.layout.tree).toBe(tree);
    // a holds only its own tab again, so it keeps no entry.
    expect(moved?.layout.cells.has("a")).toBe(false);
    expect(moved?.layout.cells.get("b")).toEqual({ keys: ["b", "x"], active: "x" });
  });

  it("splits off into a new tile when no tile is that way", () => {
    const moved = moveTabToward(start, "a", "x", "left");
    expect(moved?.cell).toBe("x");
    expect(moved?.layout.tree).toEqual(
      row([leaf("x"), leaf("a"), column([leaf("b"), leaf("c")])], [20, 20, 60]),
    );
    expect(moved?.layout.cells.size).toBe(0);
  });

  it("closes the source tile when its last tab leaves, its neighbour taking the space", () => {
    const one: TileLayout = { tree, cells: cells() };
    const moved = moveTabToward(one, "a", "a", "right");
    expect(moved).toMatchObject({ cell: "b", closed: "a", renamed: null });
    expect(moved?.layout.tree).toEqual(column([leaf("b"), leaf("c")]));
    expect(moved?.layout.cells.get("b")).toEqual({ keys: ["b", "a"], active: "a" });
  });

  it("gives the closed tile's space to the tile beside it, not to every sibling", () => {
    const three: TileLayout = {
      tree: row([leaf("a"), leaf("b"), leaf("c")], [34, 33, 33]),
      cells: cells(),
    };
    const moved = moveTabToward(three, "a", "a", "right");
    expect(moved?.layout.tree).toEqual(row([leaf("b"), leaf("c")], [67, 33]));
  });

  it("refuses to split off a tile's only tab: it is already alone that way", () => {
    expect(moveTabToward({ tree, cells: cells() }, "a", "a", "left")).toBeNull();
  });

  it("renames the source when its namesake tab splits off", () => {
    const named: TileLayout = { tree, cells: cells({ a: { keys: ["a", "x"], active: "a" } }) };
    const moved = moveTabToward(named, "a", "a", "up");
    expect(moved).toMatchObject({ cell: "a", closed: null, renamed: { from: "a", to: "x" } });
    expect(moved?.layout.tree).toEqual(
      row([column([leaf("a"), leaf("x")]), column([leaf("b"), leaf("c")])], [40, 60]),
    );
    expect(moved?.layout.cells.size).toBe(0);
  });

  it("renames the source when its namesake tab joins a neighbour, so it can split off again", () => {
    const named: TileLayout = {
      tree: row([leaf("a"), leaf("b")]),
      cells: cells({ a: { keys: ["a", "x"], active: "a" } }),
    };
    const joined = moveTabToward(named, "a", "a", "right")!;
    expect(joined).toMatchObject({ cell: "b", renamed: { from: "a", to: "x" } });
    expect(joined.layout.tree).toEqual(row([leaf("x"), leaf("b")]));
    const off = moveTabToward(joined.layout, "b", "a", "down");
    expect(off?.cell).toBe("a");
    expect(off?.layout.tree).toEqual(row([leaf("x"), column([leaf("b"), leaf("a")])]));
  });

  it("refuses a tab named for another tile, and a namesake whose next tab is another tile", () => {
    const twice: TileLayout = { tree, cells: cells({ a: { keys: ["a", "b"], active: "b" } }) };
    expect(moveTabToward(twice, "a", "b", "left")).toBeNull();
    const next: TileLayout = { tree, cells: cells({ a: { keys: ["a", "b"], active: "a" } }) };
    expect(moveTabToward(next, "a", "a", "left")).toBeNull();
  });

  it("refuses a tab the cell does not hold, and a full neighbour", () => {
    expect(moveTabToward(start, "a", "nope", "right")).toBeNull();
    const full = Array.from({ length: TABS_MAX }, (_, i) => `t${i}`);
    const crowded: TileLayout = {
      tree,
      cells: cells({ a: { keys: ["a", "x"], active: "x" }, b: { keys: full, active: "t0" } }),
    };
    expect(moveTabToward(crowded, "a", "x", "right")).toBeNull();
  });
});

describe("tab keys in a bar", () => {
  const bar = cells({ a: { keys: ["p", "q", "r", "s"], active: "q" } });

  it("picks tab N, and 9 or more picks the last", () => {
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

describe("close a tile or a tab", () => {
  const layout: TileLayout = {
    tree,
    cells: cells({ c: { keys: ["c", "k"], active: "k" } }),
  };

  it("remembers a tile's tabs and its place in the split it left", () => {
    const closed = closeTile(layout, "c");
    expect(closed?.layout.tree).toEqual(row([leaf("a"), leaf("b")], [40, 60]));
    expect(closed?.layout.cells.has("c")).toBe(false);
    expect(closed?.entry).toEqual({
      kind: "tile",
      tileKey: "c",
      tabs: ["c", "k"],
      active: "k",
      place: { parent: [1], index: 1, axis: "column", sizes: [50, 50] },
    });
    expect(closed?.focus).toBe("b");
  });

  it("reads a minimized entry, which only an older file still holds", () => {
    const entry = { ...closeTile(layout, "c")!.entry, minimized: true, name: "calm-otter" };
    expect(isMinimizedEntry(entry as ClosedEntry)).toBe(true);
    expect(isMinimizedEntry(closeTile(layout, "c")!.entry)).toBe(false);
  });

  it("passes focus to the tile after a first tile, which takes its space", () => {
    const closed = closeTile({ tree, cells: cells() }, "a");
    expect(closed?.focus).toBe("b");
    expect(closed?.entry).toMatchObject({ place: { parent: [], index: 0, axis: "row" } });
    expect(closeTile({ tree: leaf("a"), cells: cells() }, "a")?.focus).toBeNull();
  });

  it("closes a tab that is not the last and remembers its index", () => {
    const closed = closeKey(layout, "c", "k");
    expect(closed?.layout.tree).toBe(tree);
    expect(closed?.layout.cells.has("c")).toBe(false);
    expect(closed?.entry).toEqual({ kind: "tab", tileKey: "c", index: 1, tab: "k" });
    expect(closed?.focus).toBe("c");
  });

  it("closes the tile with its last tab, and renames it when its namesake tab closes", () => {
    expect(closeKey({ tree, cells: cells() }, "a", "a")?.entry.kind).toBe("tile");
    const named = closeKey(layout, "c", "c");
    expect(named?.layout.tree).toEqual(row([leaf("a"), column([leaf("b"), leaf("k")])], [40, 60]));
    expect(named?.entry).toEqual({ kind: "tab", tileKey: "k", index: 0, tab: "c" });
  });

  it("refuses a cell not in the tree, a tab the cell does not hold, and a namesake whose next tab is another tile", () => {
    const next: TileLayout = { tree, cells: cells({ c: { keys: ["c", "b"], active: "c" } }) };
    expect(closeKey(next, "c", "c")).toBeNull();
    expect(closeTile(layout, "nope")).toBeNull();
    expect(closeKey(layout, "c", "nope")).toBeNull();
  });
});

describe("reopen where it was", () => {
  const layout: TileLayout = {
    tree,
    cells: cells({ c: { keys: ["c", "k"], active: "k" } }),
  };

  it("puts a tile back at the same place, side and size when nothing moved since", () => {
    const closed = closeTile(layout, "c")!;
    const reopened = reopenClosed(closed.layout, closed.entry);
    expect(reopened?.layout.tree).toEqual(tree);
    expect(reopened?.layout.cells.get("c")).toEqual({ keys: ["c", "k"], active: "k" });
    expect(reopened).toMatchObject({ cell: "c", exact: true, beside: ["b"], side: "below" });
  });

  it("gives a tile in a split of three its share back from the tile that took it", () => {
    const three = row([leaf("a"), leaf("b"), leaf("c")], [20, 30, 50]);
    const closed = closeTile({ tree: three, cells: cells() }, "b")!;
    expect(closed.layout.tree).toEqual(row([leaf("a"), leaf("c")], [50, 50]));
    const reopened = reopenClosed(closed.layout, closed.entry);
    expect(reopened?.exact).toBe(true);
    expect(reopened?.layout.tree).toEqual(three);
  });

  it("keeps a resize made since: the share comes back from the tile beside it only", () => {
    const three = row([leaf("a"), leaf("b"), leaf("c")], [20, 30, 50]);
    const closed = closeTile({ tree: three, cells: cells() }, "b")!;
    const resized = row([leaf("a"), leaf("c")], [60, 40]);
    const reopened = reopenClosed({ tree: resized, cells: cells() }, closed.entry);
    expect(reopened?.exact).toBe(false);
    const next = reopened?.layout.tree;
    expect(next?.kind === "split" && next.children).toEqual([leaf("a"), leaf("b"), leaf("c")]);
    if (next?.kind !== "split") return;
    [30, 30, 40].forEach((size, i) => expect(next.sizes[i]).toBeCloseTo(size));
  });

  it("puts a first tile back before the tile that took its space", () => {
    const closed = closeTile({ tree, cells: cells() }, "a")!;
    const reopened = reopenClosed(closed.layout, closed.entry);
    expect(reopened?.layout.tree).toEqual(tree);
    expect(reopened).toMatchObject({ beside: ["b", "c"], side: "left of" });
  });

  it("puts a tile beside a split back beside the whole region, at its share of the outer split", () => {
    const nested = row([column([leaf("b"), leaf("c")]), leaf("a")], [70, 30]);
    const closed = closeTile({ tree: nested, cells: cells() }, "a")!;
    const reopened = reopenClosed(closed.layout, closed.entry);
    expect(reopened?.layout.tree).toEqual(nested);
    expect(reopened).toMatchObject({ beside: ["b", "c"], side: "right of" });
  });

  it("falls back beside the first tile, at an even share, when its place no longer fits", () => {
    const closed = closeTile({ tree: leaf("c"), cells: cells() }, "c")!;
    expect(closed.layout.tree).toBeNull();
    const reopened = reopenClosed({ tree: leaf("z"), cells: cells() }, closed.entry);
    expect(reopened?.layout.tree).toEqual(row([leaf("z"), leaf("c")], [50, 50]));
    expect(reopened).toMatchObject({ exact: false, beside: ["z"], side: "right of" });
  });

  it("falls back beside the first tile when its split is now on the other axis", () => {
    const three = column([leaf("a"), leaf("b"), leaf("c")], [20, 30, 50]);
    const closed = closeTile({ tree: three, cells: cells() }, "b")!;
    const turned: TileLayout = { tree: row([leaf("a"), leaf("c")], [50, 50]), cells: cells() };
    const reopened = reopenClosed(turned, closed.entry);
    expect(reopened).toMatchObject({ cell: "b", exact: false, beside: ["a"], side: "right of" });
    expect(leafWorkspaceIds(reopened?.layout.tree ?? null)).toEqual(["a", "b", "c"]);
  });

  it("reopens as the only tile when the tree is empty", () => {
    const closed = closeTile({ tree: leaf("c"), cells: cells() }, "c")!;
    expect(reopenClosed(closed.layout, closed.entry)?.layout.tree).toEqual(leaf("c"));
  });

  it("never opens a key twice: tabs open since stay where they are", () => {
    const closed = closeTile(layout, "c")!;
    // k opened in a since the close.
    const since: TileLayout = {
      tree: closed.layout.tree,
      cells: cells({ a: { keys: ["a", "k"], active: "k" } }),
    };
    const reopened = reopenClosed(since, closed.entry);
    expect(reopened?.layout.cells.has("c")).toBe(false);
    expect(reopened?.layout.cells.get("a")).toEqual({ keys: ["a", "k"], active: "k" });
    // Its own key open since: it comes back named for the tab left.
    const own: TileLayout = {
      tree: closed.layout.tree,
      cells: cells({ a: { keys: ["a", "c"], active: "c" } }),
    };
    const rekeyed = reopenClosed(own, closed.entry);
    expect(rekeyed?.cell).toBe("k");
    expect(leafWorkspaceIds(rekeyed?.layout.tree ?? null)).toEqual(["a", "b", "k"]);
    // Every key open: nothing reopens.
    const all: TileLayout = {
      tree: closed.layout.tree,
      cells: cells({ a: { keys: ["a", "c", "k"], active: "c" } }),
    };
    expect(reopenClosed(all, closed.entry)).toBeNull();
    expect(reopenClosed(layout, closed.entry)).toBeNull();
  });

  it("puts a tab back in its tile at its index, else in the focused tile", () => {
    const bar: TileLayout = { tree, cells: cells({ b: { keys: ["b", "p", "q"], active: "q" } }) };
    const closed = closeKey(bar, "b", "p")!;
    const back = reopenClosed(closed.layout, closed.entry);
    expect(back).toMatchObject({ cell: "b", exact: true });
    expect(back?.layout.cells.get("b")).toEqual({ keys: ["b", "p", "q"], active: "p" });
    const gone: ClosedEntry = { kind: "tab", tileKey: "zz", index: 3, tab: "p" };
    const elsewhere = reopenClosed({ tree, cells: cells() }, gone, "c");
    expect(elsewhere).toMatchObject({ cell: "c", exact: false });
    expect(elsewhere?.layout.cells.get("c")).toEqual({ keys: ["c", "p"], active: "p" });
    expect(reopenClosed({ tree, cells: cells() }, gone)?.cell).toBe("a");
    // A workspace's tabs are not a tile's: the first tile past it, and with none, no reopen.
    expect(reopenClosed({ tree, cells: cells() }, gone, null, new Set(["a"]))?.cell).toBe("b");
    expect(reopenClosed({ tree, cells: cells() }, gone, "a", new Set(["a"]))?.cell).toBe("b");
    expect(
      reopenClosed({ tree: leaf("a"), cells: cells() }, gone, null, new Set(["a"])),
    ).toBeNull();
    expect(reopenClosed(back!.layout, closed.entry)).toBeNull();
  });
});

describe("place a key", () => {
  const layout: TileLayout = {
    tree,
    cells: cells({ b: { keys: ["b", "doc:o:t/x.md"], active: "b" } }),
  };

  it("focuses a thing already open where it is and never copies it", () => {
    const placed = placeKey(layout, "doc:o:t/x.md", { focused: "a" });
    expect(placed?.cell).toBe("b");
    expect(placed?.layout.cells.get("b")).toEqual({
      keys: ["b", "doc:o:t/x.md"],
      active: "doc:o:t/x.md",
    });
    expect(placed?.layout.cells.get("a")).toBeUndefined();
    expect(placeKey(layout, "c", { focused: "a" })).toMatchObject({ cell: "c", layout });
  });

  it("with activate false changes no tile's shown tab: a new key joins behind, a held one stays", () => {
    const held = placeKey(layout, "doc:o:t/x.md", { focused: "a" }, undefined, null, {
      activate: false,
    });
    expect(held).toMatchObject({ cell: "b", layout });
    const added = placeKey(layout, "doc:o:t/new.md", { focused: "b" }, undefined, null, {
      activate: false,
    });
    expect(added?.layout.cells.get("b")).toEqual({
      // Right behind the shown tab, which stays shown.
      keys: ["b", "doc:o:t/new.md", "doc:o:t/x.md"],
      active: "b",
    });
  });

  it("treats another view of the same file as a different thing", () => {
    const other = "doc:o:t/x.md?session=s1";
    const placed = placeKey(layout, other, { focused: "a" });
    expect(placed?.cell).toBe("a");
    expect(placed?.layout.cells.get("a")).toEqual({ keys: ["a", other], active: other });
  });

  it("lands as a tab of the focused tile, or the last-focused one", () => {
    expect(placeKey(layout, "n", { focused: "c" })?.cell).toBe("c");
    expect(placeKey(layout, "n", { focused: null, lastFocused: "a" })?.cell).toBe("a");
    expect(placeKey(layout, "n", { focused: "gone", lastFocused: "a" })?.cell).toBe("a");
  });

  it("never lands in a workspace, focused or first", () => {
    const workspaces = new Set(["a"]);
    expect(placeKey(layout, "n", { focused: "a" }, workspaces)?.cell).toBe("b");
    expect(placeKey(layout, "n", { focused: null, lastFocused: "a" }, workspaces)?.cell).toBe("b");
    const only = { tree: leaf("a"), cells: cells() };
    expect(placeKey(only, "n", { focused: "a" }, workspaces)).toBeNull();
  });

  it("joins a workspace as its shown tab, or behind it with showJoin false", () => {
    const workspaces = new Set(["a"]);
    const only = { tree: leaf("a"), cells: cells() };
    const shown = placeKey(only, "n", { focused: "a" }, workspaces, "a");
    expect(tabsOf(shown!.layout.cells, "a")).toEqual({ keys: ["a", "n"], active: "n" });
    const behind = placeKey(only, "n", { focused: "a" }, workspaces, "a", { showJoin: false });
    expect(behind?.cell).toBe("a");
    expect(tabsOf(behind!.layout.cells, "a")).toEqual({ keys: ["a", "n"], active: "a" });
    const again = placeKey(behind!.layout, "n", { focused: "a" }, workspaces, "a", {
      showJoin: false,
    });
    expect(again).toEqual({ layout: behind!.layout, cell: "a" });
    const shownAgain = placeKey(behind!.layout, "n", { focused: "a" }, workspaces, "a");
    expect(tabsOf(shownAgain!.layout.cells, "a").active).toBe("n");
  });

  it("falls back to the first tile, and to a new tree when there is none", () => {
    expect(placeKey(layout, "n", { focused: null })?.cell).toBe("a");
    const empty = placeKey({ tree: null, cells: cells() }, "n", { focused: null });
    expect(empty?.cell).toBe("n");
    expect(empty?.layout.tree).toEqual(leaf("n"));
  });

  it("passes over a full tile to the next with room, and places nowhere when all are full", () => {
    const full = (id: string) => ({
      keys: Array.from({ length: TABS_MAX }, (_, i) => `${id}${i}`),
      active: `${id}0`,
    });
    const crowded: TileLayout = { tree, cells: cells({ c: full("c") }) };
    expect(placeKey(crowded, "n", { focused: "c" })?.cell).toBe("a");
    const allFull: TileLayout = {
      tree,
      cells: cells({ a: full("a"), b: full("b"), c: full("c") }),
    };
    expect(placeKey(allFull, "n", { focused: "c" })).toBeNull();
  });
});

describe("moveGroupToward", () => {
  // col 1 holds a over b; cols 2 and 3 hold c and d.
  const start = () => row([column([leaf("a"), leaf("b")]), leaf("c"), leaf("d")]);
  /** The tree with its sizes rounded, so float noise never fails an equality. */
  const shape = (tree: MosaicNode | null): unknown =>
    tree?.kind === "split"
      ? {
          axis: tree.axis,
          children: tree.children.map(shape),
          sizes: tree.sizes.map((s) => Math.round(s * 1e6) / 1e6),
        }
      : tree?.id;
  const move = (tree: MosaicNode | null, cell: string, ...ways: TileDirection[]) =>
    ways.reduce<MosaicNode | null>((t, way) => moveGroupToward(t, cell, way) ?? t, tree);

  it("up and down in a column trade places, keeping the sizes", () => {
    const tree = row([column([leaf("a"), leaf("b")], [60, 40]), leaf("c"), leaf("d")]);
    expect(shape(moveGroupToward(tree, "b", "up"))).toEqual(
      shape(row([column([leaf("b"), leaf("a")], [60, 40]), leaf("c"), leaf("d")])),
    );
  });

  it("right joins the next column below its neighbour when its centre is lower", () => {
    expect(shape(moveGroupToward(start(), "b", "right"))).toEqual(
      shape(row([leaf("a"), column([leaf("c"), leaf("b")]), leaf("d")])),
    );
  });

  it("up, right, left, down ends where it started", () => {
    const after = [
      row([column([leaf("b"), leaf("a")]), leaf("c"), leaf("d")]),
      row([leaf("a"), column([leaf("b"), leaf("c")]), leaf("d")]),
      row([column([leaf("b"), leaf("a")]), leaf("c"), leaf("d")]),
      start(),
    ];
    let tree: MosaicNode | null = start();
    (["up", "right", "left", "down"] as const).forEach((way, i) => {
      tree = moveGroupToward(tree, "b", way);
      expect(shape(tree), way).toEqual(shape(after[i]));
    });
  });

  it("right then left from the start ends where it started", () => {
    expect(shape(move(start(), "b", "right", "left"))).toEqual(shape(start()));
  });

  it("a column of one joins the next, below its neighbour on a tie, and the column it left goes", () => {
    expect(shape(moveGroupToward(start(), "c", "right"))).toEqual(
      shape(
        row([column([leaf("a"), leaf("b")]), column([leaf("d"), leaf("c")])], [100 / 3, 200 / 3]),
      ),
    );
  });

  it("a column it joins evens out among its groups", () => {
    const tree = row([leaf("a"), column([leaf("c"), leaf("e")], [70, 30])]);
    expect(shape(moveGroupToward(tree, "a", "right"))).toEqual(
      shape(column([leaf("c"), leaf("a"), leaf("e")])),
    );
  });

  it("left at the window's edge splits off into a new column; right rejoins", () => {
    const split = moveGroupToward(start(), "b", "left");
    expect(shape(split)).toEqual(
      shape(
        row([leaf("b"), leaf("a"), leaf("c"), leaf("d")], [100 / 6, 100 / 6, 100 / 3, 100 / 3]),
      ),
    );
    expect(shape(moveGroupToward(split, "b", "right"))).toEqual(shape(start()));
  });

  it("right at the window's edge splits off on that side", () => {
    const tree = row([leaf("a"), column([leaf("c"), leaf("d")])]);
    expect(shape(moveGroupToward(tree, "d", "right"))).toEqual(
      shape(row([leaf("a"), leaf("c"), leaf("d")], [50, 25, 25])),
    );
  });

  it("stays put at a column's ends and as a column of its own at the edge", () => {
    expect(moveGroupToward(start(), "a", "up")).toBeNull();
    expect(moveGroupToward(start(), "b", "down")).toBeNull();
    expect(moveGroupToward(start(), "d", "right")).toBeNull();
    expect(moveGroupToward(start(), "c", "up")).toBeNull();
    expect(moveGroupToward(leaf("a"), "a", "left")).toBeNull();
    expect(moveGroupToward(start(), "x", "left")).toBeNull();
  });

  it("a layout of rows mirrors it: left and right trade, down joins the next row", () => {
    const rows = column([row([leaf("a"), leaf("b")]), leaf("c"), leaf("d")]);
    expect(shape(moveGroupToward(rows, "b", "left"))).toEqual(
      shape(column([row([leaf("b"), leaf("a")]), leaf("c"), leaf("d")])),
    );
    expect(shape(moveGroupToward(rows, "b", "down"))).toEqual(
      shape(column([leaf("a"), row([leaf("c"), leaf("b")]), leaf("d")])),
    );
    expect(shape(move(rows, "b", "up", "down"))).toEqual(shape(rows));
    expect(moveGroupToward(rows, "a", "left")).toBeNull();
  });
});
