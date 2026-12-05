// SPDX-License-Identifier: MIT
/**
 * A tab or a tile dropped on another tile's tab bar joins that tile's cell at the bar's gap,
 * through the tile cell tabs store the host reads: the dropped key keeps its name, so its body
 * keeps its key and moves rather than remounts.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

import { leafWorkspaceIds, type MosaicNode } from "./mosaic-tree";
import { dropOnBar } from "./tile-drops";
import type { TileLayout } from "./tile-keys";
import { tabsOf } from "./tile-tabs";

const TEAM = "org/a:team";
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
// ws | (b over c): ws a workspace tile, b holding two tabs, c one.
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  children: [
    leaf("ws"),
    { kind: "split", axis: "column", children: [leaf("b"), leaf("c")], sizes: [50, 50] },
  ],
  sizes: [60, 40],
};

/** Drops through the store: the op on the team's cells, written back as a commit writes them. */
function dropThroughStore(
  tree: MosaicNode,
  source: Parameters<typeof dropOnBar>[1],
  cell: string,
  index: number,
) {
  const layout: TileLayout = { tree, cells: cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM) };
  const drop = dropOnBar(layout, source, cell, index);
  if (drop) useTileCellTabs.getState().update(TEAM, () => drop.layout.cells);
  return drop;
}

describe("dropOnBar: a drop on another tile's tab bar", () => {
  beforeEach(() => {
    useTileCellTabs.setState({ byTeam: {} });
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([["b", { keys: ["b", "doc"], active: "doc" }]]));
  });

  it("joins a one-tab tile at the gap, shown, its tile closed and its key kept", () => {
    const drop = dropThroughStore(TREE, { kind: "tile", cell: "c" }, "ws", 1)!;
    expect(drop.closed).toBe("c");
    expect(drop.cell).toBe("ws");
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["ws", "b"]);
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cells, "ws")).toEqual({ keys: ["ws", "c"], active: "c" });
  });

  it("puts a tab at the gap among the tabs already joined", () => {
    dropThroughStore(TREE, { kind: "tile", cell: "c" }, "ws", 1);
    const drop = dropThroughStore(TREE, { kind: "tab", cell: "b", key: "doc" }, "ws", 1)!;
    expect(drop.closed).toBeNull();
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cells, "ws")).toEqual({ keys: ["ws", "doc", "c"], active: "doc" });
    expect(tabsOf(cells, "b")).toEqual({ keys: ["b"], active: "b" });
  });

  it("brings every tab of a tile, in order, showing the one it showed", () => {
    const drop = dropThroughStore(TREE, { kind: "tile", cell: "b" }, "ws", 9)!;
    expect(drop.closed).toBe("b");
    expect(drop.renamed).toBeNull();
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cells, "ws")).toEqual({ keys: ["ws", "b", "doc"], active: "doc" });
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["ws", "c"]);
  });

  it("refuses its own bar, a terminal, and a cell not in the tree", () => {
    expect(dropThroughStore(TREE, { kind: "tab", cell: "b", key: "doc" }, "b", 0)).toBeNull();
    expect(dropThroughStore(TREE, { kind: "terminal", cell: "ws", key: "t" }, "b", 0)).toBeNull();
    expect(dropThroughStore(TREE, { kind: "tile", cell: "c" }, "gone", 0)).toBeNull();
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cells, "ws")).toEqual({ keys: ["ws"], active: "ws" });
  });

  it("joins a tab from outside every tree at the gap, shown, and splits no tile", () => {
    const drop = dropThroughStore(TREE, { kind: "outside", cell: "area", key: "doc2" }, "ws", 0)!;
    expect(drop.cell).toBe("ws");
    expect(drop.closed).toBeNull();
    expect(leafWorkspaceIds(drop.layout.tree)).toEqual(["ws", "b", "c"]);
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cells, "ws")).toEqual({ keys: ["doc2", "ws"], active: "doc2" });
  });

  it("refuses a tab from outside that a tile holds already, or a bar not in the tree", () => {
    expect(
      dropThroughStore(TREE, { kind: "outside", cell: "area", key: "doc" }, "ws", 0),
    ).toBeNull();
    expect(
      dropThroughStore(TREE, { kind: "outside", cell: "area", key: "doc2" }, "nowhere", 0),
    ).toBeNull();
  });

  it("moves a file tab of a workspace's panes to another tile's bar, shown there", () => {
    const drop = dropThroughStore(TREE, { kind: "tab", cell: "b", key: "doc" }, "ws", 1)!;
    expect(drop.closed).toBeNull();
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cells, "ws")).toEqual({ keys: ["ws", "doc"], active: "doc" });
    expect(tabsOf(cells, "b").keys).toEqual(["b"]);
  });

  it.each([
    ["a chat", "party:room-1"],
    ["an agent", "agent:org/a:team/scout"],
  ])("moves %s tab of a workspace's panes to another tile's bar, shown there", (_kind, key) => {
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([["b", { keys: ["b", key], active: key }]]));
    const drop = dropThroughStore(TREE, { kind: "tab", cell: "b", key }, "ws", 1)!;
    expect(drop.closed).toBeNull();
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cells, "ws")).toEqual({ keys: ["ws", key], active: key });
    expect(tabsOf(cells, "b").keys).toEqual(["b"]);
  });
});
