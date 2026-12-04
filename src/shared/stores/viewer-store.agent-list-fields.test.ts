// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const pushViewerState = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState,
}));

const { applyGlobalViewerPrefs, useViewerStore, viewerMirrorFields } =
  await import("./viewer-store");
const { useAgentListFacts } = await import("@/features/viewer/lib/agent-list-facts");

describe("full viewer-state pushes keep the agent-list fields", () => {
  beforeEach(() => {
    pushViewerState.mockClear();
    useViewerStore.setState({ stateLoaded: true });
    useAgentListFacts.setState({
      sessions: { s1: { face: "avatar:ada", faceTag: "ada", pinned: true } },
      pane: { showFaces: true },
    });
  });

  it("a global-prefs apply (the debounced-save path) still carries agentSessionFacts", () => {
    applyGlobalViewerPrefs({});
    const pushed = pushViewerState.mock.lastCall?.[0];
    expect(pushed.agentSessionFacts).toEqual({
      s1: { face: "avatar:ada", faceTag: "ada", pinned: true },
    });
    expect(pushed).toHaveProperty("agentSessionModels");
    expect(pushed).toHaveProperty("agentPendingAsks");
    expect(pushed).toHaveProperty("agentStageStates");
    expect(pushed.agentPane).toMatchObject({ showFaces: true });
  });
});

describe("the viewer's mirror fields", () => {
  it("carry the one-time tips, the workspaces and the pinned status paths", () => {
    useViewerStore.setState({
      stateLoaded: true,
      workspaceTraySeenCoachmark: true,
      statusNavPinnedPaths: { "org:team": ["stories"] },
    });
    const fields = viewerMirrorFields(useViewerStore.getState());
    expect(fields.workspaceTraySeenCoachmark).toBe(true);
    expect(fields.statusNavPinnedPaths).toEqual({ "org:team": ["stories"] });
    expect(fields).toHaveProperty("workspaces");
    expect(fields).toHaveProperty("softClosedWorkspaces");
    expect(fields).toHaveProperty("activeTab");
  });

  it("carry each running terminal tab's id, team and Machine, stable while they are", () => {
    const tab = (id: string, machineId?: string) => ({
      id,
      name: id,
      sessionId: id,
      ...(machineId ? { origin: { machineId, member: `${machineId}/m`, handle: "h" } } : {}),
    });
    const layout = (tabs: ReturnType<typeof tab>[], hiddenTabs: ReturnType<typeof tab>[] = []) =>
      ({ tabs, hiddenTabs }) as never;
    const seed = (active: string) =>
      useViewerStore.setState({
        stateLoaded: true,
        terminalLayout: {
          ...useViewerStore.getState().terminalLayout,
          byKey: {
            "org:team|w1": {
              ...(layout([tab("shell-1"), tab("shell-2", "box")], [tab("shell-3")]) as object),
              active,
            } as never,
          },
        },
      });
    seed("shell-1");
    const rows = viewerMirrorFields(useViewerStore.getState()).terminalTabs;
    expect(rows).toEqual([
      { id: "shell-1", team: "org:team" },
      { id: "shell-2", team: "org:team", machineId: "box" },
      { id: "shell-3", team: "org:team" },
    ]);
    // A tab switch changes the layout, not the rows: nothing new to push.
    seed("shell-2");
    expect(viewerMirrorFields(useViewerStore.getState()).terminalTabs).toBe(rows);
  });

  it("are what a full push carries beside the agent-list fields", () => {
    pushViewerState.mockClear();
    useViewerStore.setState({ stateLoaded: true, workspaceTraySeenCoachmark: true });
    applyGlobalViewerPrefs({});
    const pushed = pushViewerState.mock.lastCall?.[0];
    expect(pushed).toMatchObject({ workspaceTraySeenCoachmark: true });
    for (const key of Object.keys(viewerMirrorFields(useViewerStore.getState()))) {
      expect(pushed).toHaveProperty(key);
    }
  });
});

describe("the mirror under the right slot", () => {
  beforeEach(() => {
    pushViewerState.mockClear();
    useViewerStore.setState({ stateLoaded: true });
  });

  it("says the right slot is on, pushed when it turns on and off, so MCP can refuse rightPaneOpen", async () => {
    expect(viewerMirrorFields(useViewerStore.getState())).not.toHaveProperty("rightSlot");
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
    expect(viewerMirrorFields(useViewerStore.getState()).rightSlot).toBe(true);
    await vi.waitFor(() => expect(pushViewerState.mock.lastCall?.[0]?.rightSlot).toBe(true));
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    await vi.waitFor(() =>
      expect(pushViewerState.mock.lastCall?.[0]).not.toHaveProperty("rightSlot"),
    );
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  });
});
