// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { replaceKeyInTiles } from "./tile-key-replace";

const TEAM = "acme:delivery";
const cells = (team = TEAM) => cellsOfTeam(useTileCellTabs.getState().byTeam, team);

beforeEach(() => useTileCellTabs.setState({ byTeam: {} }));

describe("replaceKeyInTiles", () => {
  it("puts the new key in the old one's place in the cell that holds it, shown as it was", () => {
    useTileCellTabs
      .getState()
      .update(
        TEAM,
        () => new Map([["leaf-1", { keys: ["notes", "diff:source:a"], active: "diff:source:a" }]]),
      );
    expect(replaceKeyInTiles(TEAM, "diff:source:a", "diff:source:b")).toBe(true);
    expect(tabsOf(cells(), "leaf-1")).toEqual({
      keys: ["notes", "diff:source:b"],
      active: "diff:source:b",
    });
  });

  it("replaces a one-tab cell's own key, the leaf the tab is", () => {
    expect(replaceKeyInTiles(TEAM, "diff:source:a", "diff:source:b")).toBe(true);
    expect(tabsOf(cells(), "diff:source:a")).toEqual({
      keys: ["diff:source:b"],
      active: "diff:source:b",
    });
  });

  it("touches no other team's cells", () => {
    useTileCellTabs
      .getState()
      .update(
        "acme:other",
        () => new Map([["leaf-1", { keys: ["diff:source:a"], active: "diff:source:a" }]]),
      );
    replaceKeyInTiles(TEAM, "diff:source:a", "diff:source:b");
    expect(tabsOf(cells("acme:other"), "leaf-1").keys).toEqual(["diff:source:a"]);
  });

  it("changes nothing for the same key", () => {
    expect(replaceKeyInTiles(TEAM, "diff:source:a", "diff:source:a")).toBe(false);
    expect(cells().size).toBe(0);
  });
});
