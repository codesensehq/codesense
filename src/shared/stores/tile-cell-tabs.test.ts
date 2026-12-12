// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { TABS_MAX, type CellTabsMap } from "@/shared/tiling/tile-tabs";

import { keepsTab, restoreCellTabs, restoredTerminalKeys } from "./tile-cell-tabs";

const STORY = "story-page:DEMO-63";
const NOTES = "notes:scratch";
const DOC = "doc:acme:app/plan.md";
const AGENT = "agent:acme:app/builder";

const none: CellTabsMap = new Map();
const shown = (...ids: string[]) => new Set(ids);

describe("keepsTab", () => {
  it("keeps a tab a tile kind names, never a terminal's or a workspace's", () => {
    expect([STORY, NOTES, DOC].every(keepsTab)).toBe(true);
    expect(keepsTab(AGENT)).toBe(false);
    expect(keepsTab("tab-7")).toBe(false);
    expect(keepsTab("generic:ws-1")).toBe(false);
  });
});

describe("restoreCellTabs", () => {
  it("puts an empty cell's tabs back in their saved order, its own ref where it was", () => {
    const { cells, shared } = restoreCellTabs(
      none,
      "ws-a",
      { keys: [STORY, "ws-a", NOTES], active: NOTES },
      shown("ws-a"),
    );
    expect(cells.get("ws-a")).toEqual({ keys: [STORY, "ws-a", NOTES], active: NOTES });
    expect(shared).toEqual([]);
  });

  it("puts the cell's own ref first when the saved tabs leave it out", () => {
    const { cells } = restoreCellTabs(none, "ws-a", { keys: [STORY] }, shown("ws-a"));
    expect(cells.get("ws-a")).toEqual({ keys: ["ws-a", STORY], active: "ws-a" });
  });

  it("adds after the tabs a cell holds, an agent's included, leaving out one held elsewhere", () => {
    const held: CellTabsMap = new Map([
      ["ws-a", { keys: ["ws-a", DOC], active: DOC }],
      ["ws-b", { keys: ["ws-b", NOTES], active: "ws-b" }],
    ]);
    const { cells, shared } = restoreCellTabs(
      held,
      "ws-a",
      { keys: [AGENT, NOTES, STORY, DOC, "ws-c"], active: STORY },
      shown("ws-a", "ws-b", "ws-c"),
    );
    expect(cells.get("ws-a")).toEqual({ keys: ["ws-a", DOC, AGENT, STORY], active: STORY });
    expect(shared).toEqual([NOTES, "ws-c"]);
    expect(restoredTerminalKeys.has(AGENT)).toBe(true);
    restoredTerminalKeys.clear();
    expect(cells.get("ws-b")).toBe(held.get("ws-b"));
  });

  it("notes a terminal tile's own key when it makes the tile's entry, so its session settles in", () => {
    restoreCellTabs(new Map(), AGENT, { keys: [AGENT, DOC] }, shown(AGENT));
    expect(restoredTerminalKeys.has(AGENT)).toBe(true);
    restoredTerminalKeys.clear();
    // A tile whose entry is already there was settled before: nothing is noted again.
    const held: CellTabsMap = new Map([[AGENT, { keys: [AGENT], active: AGENT }]]);
    restoreCellTabs(held, AGENT, { keys: [AGENT, DOC] }, shown(AGENT));
    expect(restoredTerminalKeys.has(AGENT)).toBe(false);
  });

  it("changes nothing when the cell already holds what was saved", () => {
    const held: CellTabsMap = new Map([["ws-a", { keys: ["ws-a", STORY], active: STORY }]]);
    expect(restoreCellTabs(held, "ws-a", { keys: [STORY] }, shown("ws-a")).cells).toBe(held);
    expect(restoreCellTabs(none, "ws-a", { keys: [] }, shown("ws-a")).cells).toBe(none);
  });

  it("holds no more than a cell's most tabs", () => {
    const keys = Array.from({ length: TABS_MAX + 5 }, (_, n) => `notes:n${n}`);
    const { cells } = restoreCellTabs(none, "ws-a", { keys }, shown("ws-a"));
    expect(cells.get("ws-a")?.keys).toHaveLength(TABS_MAX);
    expect(cells.get("ws-a")?.keys[0]).toBe("ws-a");
  });
});
