// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { ViewerState, Workspace } from "@/shared/stores/viewer-store";

import { tilesLandmarkLabel } from "./tiles-landmark-label";
import { customRailKey } from "./workspace-groups";

const TEAM = "acme:default";
const story = { id: "ws-1", kind: "story", storyId: "AB-12" } as Workspace;

/** The store with `story` focused, its tray `grouped` on `rail` when given. */
function state(rail?: string): ViewerState {
  return {
    workspaces: { [TEAM]: [story] },
    activeWorkspace: { [TEAM]: story.id },
    trayMode: rail === undefined ? {} : { [TEAM]: "grouped" },
    selectedEpicDirName: rail === undefined ? {} : { [TEAM]: rail },
    terminalLayout: { tiles: true },
    // With tiles on the named groups are the window's own, not today's.
    customGroupsByTeam: { [TEAM]: [{ id: "g1", name: "Today's name" }] },
    namedGroupsByTeam: { [TEAM]: [{ id: "g1", name: "Release" }] },
  } as unknown as ViewerState;
}

describe("the tiles landmark's name", () => {
  it("names the focused workspace as its tile does", () => {
    expect(tilesLandmarkLabel(state(), TEAM)).toBe("Workspace: AB-12");
  });

  it("names the group whose tiles show", () => {
    expect(tilesLandmarkLabel(state(customRailKey("g1")), TEAM)).toBe("Group: Release");
    expect(tilesLandmarkLabel(state("release-epic"), TEAM)).toBe("Group: Release Epic");
  });

  it("says Workspace with no team or no workspace focused", () => {
    expect(tilesLandmarkLabel(state(), null)).toBe("Workspace");
    expect(tilesLandmarkLabel({ ...state(), workspaces: {} } as ViewerState, TEAM)).toBe(
      "Workspace",
    );
  });
});
