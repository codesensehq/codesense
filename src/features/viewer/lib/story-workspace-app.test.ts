// SPDX-License-Identifier: MIT
/** `close_workspace {keepSessions:true}` in the app: nothing ends, and a story keeps its tiles. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => ({ on: true }));
const keep = vi.hoisted(() => vi.fn(async () => ({ closed: true, ended: [] })));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.on }));
vi.mock("./close-and-keep", async (orig) => ({
  ...(await orig<typeof import("./close-and-keep")>()),
  closeAndKeep: keep,
}));

import { useViewerStore } from "@/shared/stores/viewer-store";

import { keepWorkspaceClosedInApp } from "./story-workspace-app";

const TEAM = "acme:web";
const closeWorkspace = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  useViewerStore.setState({
    workspaces: {
      [TEAM]: [
        { id: "sw-1", kind: "story", storyId: "AB-1" },
        { id: "ws-9", kind: "integration" },
      ],
    },
    softClosedWorkspaces: {},
    closeWorkspace,
    persistState: vi.fn(),
  } as never);
});

describe("keepWorkspaceClosedInApp", () => {
  it("closes a story workspace and keeps its arrangement with tiles on", async () => {
    await keepWorkspaceClosedInApp({ teamKey: TEAM, form: "AB-1", workspaceId: "sw-1" });
    expect(keep).toHaveBeenCalledWith(TEAM, "sw-1", "AB-1", expect.anything(), {});
    expect(closeWorkspace).not.toHaveBeenCalled();
  });

  it("closes as today's minimized shadow with tiles off, ending nothing", async () => {
    flag.on = false;
    await keepWorkspaceClosedInApp({ teamKey: TEAM, form: "AB-1", workspaceId: "sw-1" });
    expect(keep).not.toHaveBeenCalled();
    expect(closeWorkspace).toHaveBeenCalledWith(TEAM, "sw-1", { killTerminals: false });
    flag.on = true;
  });

  it("keeps the terminals of a workspace that is not a story's", async () => {
    await keepWorkspaceClosedInApp({ teamKey: TEAM, form: "ws-9", workspaceId: "ws-9" });
    expect(closeWorkspace).toHaveBeenCalledWith(TEAM, "ws-9", { killTerminals: false });
  });
});
