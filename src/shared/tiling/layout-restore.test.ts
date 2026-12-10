// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { restoreLayout } from "./layout-restore";
import type { LayoutSnapshot } from "./layout-undo";
import { leafWorkspaceIds, type MosaicNode } from "./mosaic-tree";
import { dropAt } from "./tile-drops";
import type { TileLayout } from "./tile-keys";
import { tabsOf } from "./tile-tabs";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  children: [
    leaf("a"),
    { kind: "split", axis: "column", children: [leaf("b"), leaf("c")], sizes: [50, 50] },
  ],
  sizes: [60, 40],
};
const LAYOUT: TileLayout = {
  tree: TREE,
  cells: new Map([["a", { keys: ["a", "doc"], active: "doc" }]]),
};

/** A snapshot of `layout`, as the tile ops record one. */
function snap(layout: TileLayout): LayoutSnapshot {
  const tabs: Record<string, readonly string[]> = {};
  for (const id of leafWorkspaceIds(layout.tree)) tabs[id] = tabsOf(layout.cells, id).keys;
  // A copy of the tree, as the undo stack hands one back.
  return { key: "k", tree: JSON.parse(JSON.stringify(layout.tree)), tabs };
}

describe("restoreLayout", () => {
  it("undoes a join: the tab goes back and shows, and the tree is kept", () => {
    const joined = dropAt(
      LAYOUT,
      { kind: "tab", cell: "a", key: "doc" },
      { tileId: "b", side: "center" },
    )!;
    const back = restoreLayout(snap(LAYOUT), joined.layout);
    expect(back.tree).toBe(joined.layout.tree);
    expect(tabsOf(back.cells, "a")).toEqual({ keys: ["a", "doc"], active: "doc" });
    expect(tabsOf(back.cells, "b")).toEqual({ keys: ["b"], active: "b" });
    // A one-tab tile keeps no entry.
    expect(back.cells.has("b")).toBe(false);
  });

  it("undoes a pull-off: the new tile goes and its tab is back in its tile", () => {
    const pulled = dropAt(
      LAYOUT,
      { kind: "tab", cell: "a", key: "doc" },
      { tileId: "a", side: "left" },
    )!;
    const back = restoreLayout(snap(LAYOUT), pulled.layout);
    expect(leafWorkspaceIds(back.tree)).toEqual(["a", "b", "c"]);
    expect(back.tree).toEqual(TREE);
    expect(tabsOf(back.cells, "a")).toEqual({ keys: ["a", "doc"], active: "doc" });
    expect(back.cells.has("doc")).toBe(false);
  });

  it("undoes a tile joined to another's centre: the tile and its tabs are back", () => {
    const joined = dropAt(LAYOUT, { kind: "tile", cell: "a" }, { tileId: "c", side: "center" })!;
    expect(tabsOf(joined.layout.cells, "c").keys).toEqual(["c", "a", "doc"]);
    const back = restoreLayout(snap(LAYOUT), joined.layout);
    expect(back.tree).toEqual(TREE);
    expect(tabsOf(back.cells, "a")).toEqual({ keys: ["a", "doc"], active: "doc" });
    expect(back.cells.has("c")).toBe(false);
  });

  it("keeps the tab a tile shows when its tabs only change order", () => {
    const now: TileLayout = {
      tree: TREE,
      cells: new Map([["a", { keys: ["doc", "a"], active: "a" }]]),
    };
    const back = restoreLayout(snap(LAYOUT), now);
    expect(tabsOf(back.cells, "a")).toEqual({ keys: ["a", "doc"], active: "a" });
  });
});
