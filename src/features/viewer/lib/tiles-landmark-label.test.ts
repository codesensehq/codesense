// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { ViewerState, Workspace } from "@/shared/stores/viewer-store";

import { tilesLandmarkLabel } from "./tiles-landmark-label";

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
  } as unknown as ViewerState;
}

describe("the tiles landmark's name", () => {
  it("names the focused workspace as its tile does", () => {
    expect(tilesLandmarkLabel(state(), TEAM)).toBe("Workspace: AB-12");
  });

  it("names the epic rail whose tiles show", () => {
    expect(tilesLandmarkLabel(state("release-epic"), TEAM)).toBe("Group: Release Epic");
  });

  it("says Workspace with no team or no workspace focused", () => {
    expect(tilesLandmarkLabel(state(), null)).toBe("Workspace");
    expect(tilesLandmarkLabel({ ...state(), workspaces: {} } as ViewerState, TEAM)).toBe(
      "Workspace",
    );
  });
});
