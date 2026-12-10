// SPDX-License-Identifier: MIT
/**
 * A tab's workspace and its reveal in the nav: the workspace a tab lives in (a workspace's own
 * tile, a workspace's own tree, else the one the main area shows), and a reveal that opens the
 * nav on Workspaces and asks the list for that row.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ opened: [] as unknown[][] }));
vi.mock("./left-nav-view", () => ({
  openNavOn: (...args: unknown[]) => nav.opened.push(args),
}));
vi.mock("@/features/shell/slots/slot-areas", () => ({
  workspaceScopeOf: (_teamKey: string, id: string) => `scope:${id}`,
}));

import { useViewerStore } from "@/shared/stores/viewer-store";
import type { Workspace } from "@/shared/stores/viewer-store";

import {
  revealWorkspaceInNav,
  useWorkspaceRevealRequest,
  workspaceOfTab,
} from "./workspace-reveal-request";

const TEAM = "acme:core";
const ws = (id: string) => ({ id }) as Workspace;

afterEach(() => {
  nav.opened = [];
  useWorkspaceRevealRequest.setState({ request: null });
});

describe("workspaceOfTab", () => {
  it("names the workspace a tab lives in", () => {
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2"), ws("w3")] },
      activeWorkspace: { [TEAM]: "w3" },
    });
    // A tab of a workspace's own tile in the team's tree.
    expect(workspaceOfTab(TEAM, TEAM, "w1")).toBe("w1");
    // A tab in the own tree of a workspace a slot area shows.
    expect(workspaceOfTab(TEAM, "scope:w2", "c9")).toBe("w2");
    // Any other tab is the main area's workspace.
    expect(workspaceOfTab(TEAM, TEAM, "c9")).toBe("w3");
    expect(workspaceOfTab(TEAM, TEAM, null)).toBe("w3");
    useViewerStore.setState({ activeWorkspace: {} });
    expect(workspaceOfTab(TEAM, TEAM, "c9")).toBeNull();
  });
});

describe("revealWorkspaceInNav", () => {
  it("opens the nav on Workspaces and asks the list for the row, again on each ask", () => {
    revealWorkspaceInNav(TEAM, "w2");
    expect(nav.opened).toEqual([[TEAM, "workspaces"]]);
    const first = useWorkspaceRevealRequest.getState().request;
    expect(first).toMatchObject({ teamKey: TEAM, workspaceId: "w2" });
    revealWorkspaceInNav(TEAM, "w2");
    expect(useWorkspaceRevealRequest.getState().request!.n).toBe(first!.n + 1);
  });
});
