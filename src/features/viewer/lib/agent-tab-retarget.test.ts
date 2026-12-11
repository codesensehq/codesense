// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { tabsOf, withCell } from "@/shared/tiling/tile-tabs";

import { retargetAgentTab } from "./agent-tab-retarget";

const TEAM = "acme/core";
const POINTER = "agent:acme:core/lead";
const OWN = "agent:acme:core/lead-20261209-0522";

function put(cell: string, keys: string[], active = keys[0]) {
  useTileCellTabs.getState().update(TEAM, (cells) => withCell(cells, cell, { keys, active }));
}

const tabs = (cell: string) => tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM), cell);

describe("retargetAgentTab", () => {
  beforeEach(() => useTileCellTabs.setState({ byTeam: {} } as never));

  it("puts the session's own key in the pointer's place, shown as it was", () => {
    put("c1", ["a.md", POINTER, "b.md"], POINTER);
    expect(retargetAgentTab(TEAM, POINTER, OWN)).toBe(true);
    expect(tabs("c1")).toEqual({ keys: ["a.md", OWN, "b.md"], active: OWN });
  });

  it("changes nothing while another tile holds the session's key", () => {
    put("c1", [POINTER]);
    put("c2", [OWN]);
    expect(retargetAgentTab(TEAM, POINTER, OWN)).toBe(false);
    expect(tabs("c1").keys).toEqual([POINTER]);
  });

  it("changes nothing for a tab no cell holds", () => {
    expect(retargetAgentTab(TEAM, POINTER, OWN)).toBe(false);
  });
});
