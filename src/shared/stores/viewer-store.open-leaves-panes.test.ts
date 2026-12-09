// SPDX-License-Identifier: MIT
/**
 * Opening or switching to a workspace never opens, closes or resizes the bottom or the right pane:
 * they move only when the person asks, a first run's hidden default included. The open tails used to call `expandTerminalOnOpen`, which
 * turned a hidden bottom pane back on at every open.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "./org-store";
import { useViewerStore } from "./viewer-store";
import { installTerminalLayoutHarness } from "@/test/terminal-layout-harness";

vi.mock("@/tauri/commands", () => ({
  LOCAL_MACHINE_ID: "local",
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  saveScratchNote: vi.fn().mockResolvedValue(undefined),
  loadScratchNote: vi.fn().mockResolvedValue(""),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  dashboardRegisterSession: vi.fn().mockResolvedValue(undefined),
}));

const TEAM = "test-org:default";
const viewer = () => useViewerStore.getState();
const panes = () => {
  const s = viewer();
  return {
    layoutMode: s.layoutMode,
    terminalVisible: s.terminalVisible,
    lastTerminalMode: s.lastTerminalMode,
    terminalSplitRatio: s.terminalSplitRatio,
    rightPaneOpen: s.rightPaneOpen,
    rightPaneRatio: s.rightPaneRatio,
    // The left nav too: collapsed state, width and view stay as they are.
    navCollapsed: s.navCollapsed,
    navLens: s.navLens,
    sidebarWidth: s.settings?.sidebarWidth,
  };
};
const open = (id: string, extra: Record<string, unknown> = {}) =>
  viewer().openWorkspace({
    teamKey: TEAM,
    workspaceId: id,
    kind: "generic",
    cwd: `/w/${id}`,
    ...extra,
  });

installTerminalLayoutHarness();

describe.each([
  ["classic", false],
  ["bottom slot", true],
])("opening a workspace leaves the panes alone (%s)", (_name, slot) => {
  beforeEach(() => {
    useOrgStore.setState({ activeOrgSlug: "test-org", activeTeamName: "default" });
    useViewerStore.setState({
      workspaces: {},
      activeWorkspace: {},
      softClosedWorkspaces: {},
      mruWorkspaceStack: {},
    });
    viewer().applyLayout({ kind: "bottomSlot", on: slot });
  });

  const states = [
    ["hidden", { layoutMode: "viewer", terminalVisible: false, rightPaneOpen: false }],
    ["shown", { layoutMode: "shared", terminalVisible: true, rightPaneOpen: true }],
    ["full screen", { layoutMode: "console", terminalVisible: true, rightPaneOpen: false }],
  ] as const;

  describe.each(states)("with the panes %s", (_label, seed) => {
    // The workspaces the case opens first, then the panes as the person left them.
    const arrange = (...ids: string[]) => {
      for (const id of ids) open(id);
      useViewerStore.setState({
        ...seed,
        lastTerminalMode: "shared",
        terminalSplitRatio: 0.37,
        rightPaneRatio: 0.29,
        navCollapsed: { [TEAM]: seed.rightPaneOpen },
      });
      return panes();
    };

    it("a new workspace", () => {
      const before = arrange();
      open("a");
      expect(panes()).toEqual(before);
    });

    it("an already open workspace", () => {
      const before = arrange("a", "b");
      open("a", { focus: true });
      expect(panes()).toEqual(before);
    });

    it("a minimized workspace coming back", () => {
      open("a");
      open("b", { minimized: true });
      const before = arrange();
      open("b", { restoreSoftClosed: true, focus: true });
      expect(viewer().workspaces[TEAM]?.some((w) => w.id === "b")).toBe(true);
      expect(panes()).toEqual(before);
    });

    it("switching between open workspaces", () => {
      const before = arrange("a", "b");
      viewer().switchWorkspace(TEAM, "a");
      viewer().switchWorkspace(TEAM, "b");
      expect(panes()).toEqual(before);
    });
  });
});

describe("the first run's hidden default", () => {
  beforeEach(() => {
    useOrgStore.setState({ activeOrgSlug: "test-org", activeTeamName: "default" });
    useViewerStore.setState({
      workspaces: {},
      activeWorkspace: {},
      softClosedWorkspaces: {},
      mruWorkspaceStack: {},
      layoutMode: null,
      terminalVisible: false,
    });
    viewer().applyLayout({ kind: "bottomSlot", on: false });
  });

  it("stays hidden through a first open and a switch, nobody having toggled it", () => {
    viewer().settleInitialLayout(TEAM);
    expect(viewer().layoutMode).toBe("viewer");
    open("a");
    open("b");
    viewer().switchWorkspace(TEAM, "a");
    expect(viewer().layoutMode).toBe("viewer");
    expect(viewer().terminalVisible).toBe(false);
  });

  it("stays hidden once a toggle has hidden it", () => {
    viewer().settleInitialLayout(TEAM);
    viewer().setLayoutMode("shared");
    viewer().setLayoutMode("viewer");
    open("a");
    expect(viewer().layoutMode).toBe("viewer");
    expect(viewer().terminalVisible).toBe(false);
  });
});
