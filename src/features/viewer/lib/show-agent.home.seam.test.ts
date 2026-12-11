// SPDX-License-Identifier: MIT
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Seam: the real viewer store over the test terminal host, the real named-workspace records and
// the real roster store, with tiles on. Only the focus helper, toasts, the run-output panel and
// the Tauri boundary are faked. A click on an agent goes to the workspace its session names,
// never to where its tab happens to be and never into the current workspace.

const h = vi.hoisted(() => ({ focus: vi.fn() }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/features/viewer/components/agent-result-panel", () => ({ openAgentResult: vi.fn() }));
vi.mock("@/features/viewer/lib/focus-cascade", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/focus-cascade")>()),
  focusActiveWorkspaceTerminal: h.focus,
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/shared/lib/private-terminal-authority", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/private-terminal-authority")>()),
  acceptsPrivateAuthority: () => true,
  currentPrivateAuthorityEpoch: () => "7",
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  dashboardForegroundSession: vi.fn(async () => {}),
  dashboardAdoptSessionWorkspace: vi.fn(async () => {}),
  dashboardListSessions: vi.fn(async () => []),
  saveAppState: vi.fn(async () => {}),
  pushViewerState: vi.fn(async () => {}),
}));

import { registerMachineLookup } from "@/features/machines/lib/machine-offline";
import { useSlotAreas, workspaceScopeOf } from "@/features/shell/slots/slot-areas";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import {
  closeNamedWorkspace,
  createNamedWorkspace,
  namedWorkspaceById,
  resetNamedWorkspacesForTests,
  setNamedWorkspaceAgents,
} from "@/shared/stores/named-workspaces";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  selectActiveTerminalTab,
  selectWorkspaceTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import {
  installTerminalLayoutHarness,
  seedTerminalTabs,
  terminalHost,
} from "@/test/terminal-layout-harness";
import { dashboardAdoptSessionWorkspace, type AgentSessionRow } from "@/tauri/commands";

import { readShowInputs, resolveAgentShow, sessionHome, showAgent } from "./show-agent";

installTerminalLayoutHarness();

const TEAM = "acme:core";

function row(over: Partial<AgentSessionRow> & { sessionId: string }): AgentSessionRow {
  return {
    handle: `h-${over.sessionId}`,
    kind: "dashboard-launched",
    alive: true,
    backgrounded: false,
    startedWith: null,
    startedAtMs: null,
    launcher: null,
    lastOutputMs: null,
    displayName: "Dev",
    ...over,
  };
}

const s = () => useViewerStore.getState();
const tabsIn = (ws: string) => selectWorkspaceTabs(s(), TEAM, ws).map((t) => t.id);
const settle = () => act(async () => {});
const named = (id: string): Workspace => ({ id, kind: "named", cwd: "/team", status: "ready" });

/** A named workspace, open in the window. */
function openNamed(name: string): string {
  const id = createNamedWorkspace({ name, cwd: "/team", createdBy: "person" });
  useViewerStore.setState({ workspaces: { [TEAM]: [...(s().workspaces[TEAM] ?? []), named(id)] } });
  return id;
}

/** Show `r` as a click does, with the roster listing it. */
async function click(r: AgentSessionRow) {
  useAgentListProjectionStore.setState({
    sessions: [
      ...(useAgentListProjectionStore.getState().sessions ?? []).filter(
        (x) => x.sessionId !== r.sessionId,
      ),
      r,
    ],
    error: null,
  });
  const outcome = await act(() => showAgent(r, { teamKey: TEAM }));
  await settle();
  return outcome;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetNamedWorkspacesForTests();
  registerMachineLookup(() => null);
  useViewerStore.setState({
    workspaces: { [TEAM]: [{ id: "w1", kind: "generic", cwd: "/w1", status: "ready" }] },
    softClosedWorkspaces: {},
    activeWorkspace: { [TEAM]: "w1" },
  });
  useAgentListProjectionStore.setState({ sessions: [], error: null });
  useOrgStore.setState({
    activeOrgSlug: "acme",
    activeTeamName: "core",
    orgs: [{ slug: "acme", teams: [{ name: "core" }] }] as ReturnType<
      typeof useOrgStore.getState
    >["orgs"],
    shownTeamsByOrgSlug: {},
    disabledOrgSlugs: [],
    setActiveTeamIn: vi.fn(),
  });
});

describe("sessionHome", () => {
  const has = (id: string) => id === "ws:b";
  it("reads the session's own record: its named workspace, its story, then its folder", () => {
    expect(
      sessionHome({ handle: "x", chatWorkspaceId: "ws:b", story: "S-1" }, undefined, has),
    ).toEqual({ kind: "named", id: "ws:b" });
    expect(
      sessionHome({ handle: "x", chatWorkspaceId: "ws:gone", story: "S-1" }, undefined, has),
    ).toEqual({ kind: "story", storyId: "S-1" });
    expect(sessionHome({ handle: "x", chatWorkspaceId: "story:S-2" }, undefined, has)).toEqual({
      kind: "story",
      storyId: "S-2",
    });
    expect(sessionHome({ handle: "x", workspace: "/repo" }, undefined, has)).toEqual({
      kind: "folder",
      dir: "/repo",
    });
    expect(sessionHome({ handle: "x", chatWorkspaceId: "generic:/r" }, undefined, has)).toEqual({
      kind: "folder",
      dir: "/r",
    });
    // A named workspace's record listing it (an adoption) names it before its story.
    expect(sessionHome({ handle: "x", story: "S-1" }, "ws:a", has)).toEqual({
      kind: "named",
      id: "ws:a",
    });
    // Started by hand outside any workspace: none, whatever its handle looks like.
    expect(sessionHome({ handle: "SW-9" }, undefined, has)).toBeNull();
  });
});

describe("clicking a running agent from another workspace", () => {
  it("with workspace A showing, shows B with the agent's tab selected", async () => {
    const a = openNamed("A");
    const b = openNamed("B");
    seedTerminalTabs(TEAM, a, ["a-shell"], { active: "a-shell" });
    seedTerminalTabs(TEAM, b, ["s-b", "b-other"], { active: "b-other" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    const outcome = await click(row({ sessionId: "s-b", chatWorkspaceId: b }));
    expect(outcome).toEqual({ shown: "tab" });
    expect(s().activeWorkspace[TEAM]).toBe(b);
    expect(selectActiveTerminalTab(s(), TEAM, b)).toBe("s-b");
    expect(tabsIn(a)).toEqual(["a-shell"]);
    expect(h.focus).toHaveBeenCalledWith(TEAM);
  });

  it("opens B when B is saved and closed, then selects the agent's tab there", async () => {
    const a = openNamed("A");
    const b = openNamed("B");
    seedTerminalTabs(TEAM, a, ["a-shell"], { active: "a-shell" });
    seedTerminalTabs(TEAM, b, ["s-b", "b-other"], { active: "b-other" });
    await settle();
    closeNamedWorkspace(b);
    act(() => s().requestCloseWorkspace(TEAM, b));
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    expect(namedWorkspaceById(b)?.open).toBe(false);
    const outcome = await click(row({ sessionId: "s-b", chatWorkspaceId: b }));
    expect(outcome).toEqual({ shown: "adopted" });
    expect(namedWorkspaceById(b)?.open).toBe(true);
    expect(s().activeWorkspace[TEAM]).toBe(b);
    expect(selectActiveTerminalTab(s(), TEAM, b)).toBe("s-b");
    expect(tabsIn(a)).toEqual(["a-shell"]);
  });

  it("re-adds the tab in B when the session runs with no tab on any tile", async () => {
    const a = openNamed("A");
    const b = openNamed("B");
    seedTerminalTabs(TEAM, a, ["a-shell"], { active: "a-shell" });
    seedTerminalTabs(TEAM, "launch-ws", ["s-b"]);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    expect(await click(row({ sessionId: "s-b", chatWorkspaceId: b }))).toEqual({
      shown: "adopted",
    });
    expect(s().activeWorkspace[TEAM]).toBe(b);
    expect(tabsIn(b)).toEqual(["s-b"]);
    expect(tabsIn(a)).toEqual(["a-shell"]);
  });

  it("moves a tab that sits in the current workspace to the one its session names", async () => {
    const a = openNamed("A");
    const b = openNamed("B");
    seedTerminalTabs(TEAM, a, ["a-shell", "s-b"], { active: "a-shell" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    const r = row({ sessionId: "s-b", chatWorkspaceId: b });
    expect(resolveAgentShow(r, readShowInputs(r, TEAM))).toMatchObject({
      kind: "adopt",
      home: { kind: "named", id: b },
    });
    await click(r);
    expect(s().activeWorkspace[TEAM]).toBe(b);
    expect(tabsIn(b)).toEqual(["s-b"]);
    expect(tabsIn(a)).toEqual(["a-shell"]);
  });

  it("shows a tabless story seat in its story's workspace, not the current one", async () => {
    const a = openNamed("A");
    useViewerStore.setState({
      workspaces: {
        [TEAM]: [
          ...s().workspaces[TEAM],
          {
            id: "SW-1-story",
            kind: "story",
            storyId: "SW-1",
            storyFilePath: "/stories/SW-1-story.md",
            cwd: "/st",
            status: "ready",
          },
        ],
      },
      activeWorkspace: { [TEAM]: a },
    });
    seedTerminalTabs(TEAM, a, ["a-shell"], { active: "a-shell" });
    seedTerminalTabs(TEAM, "launch-ws", ["s-story"]);
    await settle();
    await click(row({ sessionId: "s-story", handle: "SW-1#dev", story: "SW-1" }));
    expect(s().activeWorkspace[TEAM]).toBe("SW-1-story");
    expect(tabsIn("SW-1-story")).toEqual(["s-story"]);
    expect(tabsIn(a)).toEqual(["a-shell"]);
  });

  it("opens a folder session's own folder workspace, never a named workspace on that folder", async () => {
    const a = openNamed("A");
    openNamed("B");
    seedTerminalTabs(TEAM, a, ["a-shell"], { active: "a-shell" });
    seedTerminalTabs(TEAM, "launch-ws", ["s-dir"]);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    await click(row({ sessionId: "s-dir", workspace: "/team" }));
    expect(s().activeWorkspace[TEAM]).toBe("generic:/team");
    expect(tabsIn("generic:/team")).toEqual(["s-dir"]);
    expect(tabsIn(a)).toEqual(["a-shell"]);
  });
});

describe("clicking a CLI started by hand outside any workspace", () => {
  it("adopts it into the current named workspace, and a second click keeps it there", async () => {
    const a = openNamed("A");
    const c = openNamed("C");
    seedTerminalTabs(TEAM, a, ["a-shell"], { active: "a-shell" });
    seedTerminalTabs(TEAM, c, ["c-shell"], { active: "c-shell" });
    terminalHost().seed(
      `${TEAM}|outside`,
      { displayName: "outside", kind: "test" },
      {
        session: "s-hand",
      },
    );
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    const hand = row({ sessionId: "s-hand", handle: "s-hand", kind: "registered" });
    expect(await click(hand)).toEqual({ shown: "adopted" });
    expect(s().activeWorkspace[TEAM]).toBe(a);
    expect(tabsIn(a)).toEqual(["a-shell", "s-hand"]);
    expect(namedWorkspaceById(a)?.agents).toEqual([
      expect.objectContaining({ sessionId: "s-hand", launchedHere: false }),
    ]);
    // The session itself records the adoption, so its Party room moves to A.
    expect(dashboardAdoptSessionWorkspace).toHaveBeenCalledExactlyOnceWith("s-hand", a);

    // From another workspace, the next click goes back to A: the adoption placed it.
    useViewerStore.setState({ activeWorkspace: { [TEAM]: c } });
    await settle();
    expect(await click(hand)).toEqual({ shown: "tab" });
    expect(dashboardAdoptSessionWorkspace).toHaveBeenCalledOnce();
    expect(s().activeWorkspace[TEAM]).toBe(a);
    expect(selectActiveTerminalTab(s(), TEAM, a)).toBe("s-hand");
    expect(tabsIn(c)).toEqual(["c-shell"]);
  });

  it("adopts it into a new Untitled workspace when the current one is not a named one", async () => {
    seedTerminalTabs(TEAM, "w1", ["w-shell"], { active: "w-shell" });
    terminalHost().seed(
      `${TEAM}|outside`,
      { displayName: "outside", kind: "test" },
      {
        session: "s-hand",
      },
    );
    await settle();
    expect(await click(row({ sessionId: "s-hand", handle: "s-hand", kind: "registered" }))).toEqual(
      { shown: "adopted" },
    );
    expect(s().activeWorkspace[TEAM]).toBe("ws:untitled-1");
    expect(tabsIn("ws:untitled-1")).toEqual(["s-hand"]);
    expect(tabsIn("w1")).toEqual(["w-shell"]);
    expect(namedWorkspaceById("ws:untitled-1")?.agents[0]).toMatchObject({
      sessionId: "s-hand",
      launchedHere: false,
    });
    expect(dashboardAdoptSessionWorkspace).toHaveBeenCalledExactlyOnceWith(
      "s-hand",
      "ws:untitled-1",
    );
  });

  it("records an earlier adoption on the session when it is brought back to that workspace", async () => {
    const a = openNamed("A");
    const b = openNamed("B");
    seedTerminalTabs(TEAM, a, ["a-shell", "s-hand"], { active: "a-shell" });
    seedTerminalTabs(TEAM, b, ["b-shell"], { active: "b-shell" });
    setNamedWorkspaceAgents(b, [
      { agentKey: "terminal", cwd: "/team", sessionId: "s-hand", launchedHere: false },
    ]);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    expect(await click(row({ sessionId: "s-hand", handle: "s-hand", kind: "registered" }))).toEqual(
      { shown: "adopted" },
    );
    expect(s().activeWorkspace[TEAM]).toBe(b);
    expect(tabsIn(b)).toEqual(["b-shell", "s-hand"]);
    expect(dashboardAdoptSessionWorkspace).toHaveBeenCalledExactlyOnceWith("s-hand", b);
  });

  it("never records an adoption for an agent launched into its named workspace", async () => {
    const a = openNamed("A");
    const b = openNamed("B");
    seedTerminalTabs(TEAM, a, ["a-shell", "s-b"], { active: "a-shell" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    await click(row({ sessionId: "s-b", chatWorkspaceId: b }));
    expect(s().activeWorkspace[TEAM]).toBe(b);
    expect(dashboardAdoptSessionWorkspace).not.toHaveBeenCalled();
  });
});

describe("clicking an agent whose workspace is minimized", () => {
  const live = () => (s().workspaces[TEAM] ?? []).map((w) => w.id);
  const minimized = () => Object.keys(s().softClosedWorkspaces[TEAM] ?? {});

  it("shows its folder workspace beside the focused tile, never in its place", async () => {
    useViewerStore.setState({
      workspaces: {
        [TEAM]: [
          { id: "w1", kind: "generic", cwd: "/w1", status: "ready" },
          { id: "w2", kind: "generic", cwd: "/w2", status: "ready" },
        ],
      },
      activeWorkspace: { [TEAM]: "w1" },
    });
    seedTerminalTabs(TEAM, "w1", ["w1-shell"], { active: "w1-shell" });
    seedTerminalTabs(TEAM, "w2", ["s-dir", "w2-shell"], { active: "w2-shell" });
    await settle();
    act(() => s().requestCloseWorkspace(TEAM, "w2"));
    useViewerStore.setState({ activeWorkspace: { [TEAM]: "w1" } });
    await settle();
    expect(minimized()).toEqual(["w2"]);

    expect(await click(row({ sessionId: "s-dir", workspace: "/w2" }))).toEqual({
      shown: "restored",
    });
    expect(s().activeWorkspace[TEAM]).toBe("w2");
    expect(selectActiveTerminalTab(s(), TEAM, "w2")).toBe("s-dir");
    expect(live()).toEqual(expect.arrayContaining(["w1", "w2"]));
    expect(minimized()).toEqual([]);
  });

  it("shows its story's workspace beside the focused tile, never in its place", async () => {
    const story: Workspace = {
      id: "SW-1-story",
      kind: "story",
      storyId: "SW-1",
      storyFilePath: "/stories/SW-1-story.md",
      cwd: "/st",
      status: "ready",
    };
    useViewerStore.setState({
      workspaces: { [TEAM]: [...s().workspaces[TEAM], story] },
      activeWorkspace: { [TEAM]: "w1" },
    });
    seedTerminalTabs(TEAM, "w1", ["w1-shell"], { active: "w1-shell" });
    seedTerminalTabs(TEAM, story.id, ["s-story", "st-shell"], { active: "st-shell" });
    await settle();
    act(() => s().requestCloseWorkspace(TEAM, story.id));
    useViewerStore.setState({ activeWorkspace: { [TEAM]: "w1" } });
    await settle();
    expect(minimized()).toEqual([story.id]);

    await click(row({ sessionId: "s-story", handle: "SW-1#dev", story: "SW-1" }));
    expect(s().activeWorkspace[TEAM]).toBe(story.id);
    expect(selectActiveTerminalTab(s(), TEAM, story.id)).toBe("s-story");
    expect(live()).toEqual(expect.arrayContaining(["w1", story.id]));
    expect(minimized()).toEqual([]);
  });
});

describe("a click from the agent list never shows the bottom slot (D67)", () => {
  /** Workspace `ws` drawn in the bottom slot, which ⌘\ has hidden, with main a workspace slot. */
  function inHiddenBottom(ws: string) {
    useViewerStore.setState({
      workspaces: {
        [TEAM]: [...s().workspaces[TEAM], { id: ws, kind: "generic", cwd: "/b", status: "ready" }],
      },
      terminalLayout: { ...s().terminalLayout, bottomSlot: true, mainSlot: true },
      layoutMode: "viewer",
      terminalVisible: false,
    });
    useSlotAreas.setState({
      areas: [
        { id: "main", primary: true, landmark: "tiles" },
        { id: "bottom", primary: false, landmark: "area:bottom" },
      ],
      bindings: { bottom: workspaceScopeOf(TEAM, ws)! },
      focused: null,
    });
  }
  afterEach(() => {
    useSlotAreas.setState({ areas: [], bindings: {}, focused: null });
    useViewerStore.setState({
      terminalLayout: { ...s().terminalLayout, bottomSlot: false, mainSlot: false },
    });
  });
  const fromList = async (r: AgentSessionRow) => {
    useAgentListProjectionStore.setState({ sessions: [r], error: null });
    const outcome = await act(() => showAgent(r, { teamKey: TEAM, inWorkspace: true }));
    await settle();
    return outcome;
  };
  const bottomStaysHidden = () => {
    expect(s().layoutMode).toBe("viewer");
    expect(s().terminalVisible).toBe(false);
  };

  it("opens a tab in the bottom slot in the workspace its session names", async () => {
    const a = openNamed("A");
    const b = openNamed("B");
    inHiddenBottom("bot");
    seedTerminalTabs(TEAM, a, ["a-shell"], { active: "a-shell" });
    seedTerminalTabs(TEAM, "bot", ["s-b", "bot-shell"], { active: "bot-shell" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    expect(await fromList(row({ sessionId: "s-b", chatWorkspaceId: b }))).toEqual({
      shown: "adopted",
    });
    expect(s().activeWorkspace[TEAM]).toBe(b);
    expect(selectActiveTerminalTab(s(), TEAM, b)).toBe("s-b");
    expect(tabsIn("bot")).toEqual(["bot-shell"]);
    expect(tabsIn(a)).toEqual(["a-shell"]);
    bottomStaysHidden();
  });

  it("opens one whose session names no workspace in the current named workspace", async () => {
    const a = openNamed("A");
    inHiddenBottom("bot");
    seedTerminalTabs(TEAM, a, ["a-shell"], { active: "a-shell" });
    seedTerminalTabs(TEAM, "bot", ["s-x"], { active: "s-x" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    const r = row({ sessionId: "s-x" });
    expect(resolveAgentShow(r, { ...readShowInputs(r, TEAM), openInBottom: true })).toMatchObject({
      kind: "adopt",
      home: null,
    });
    await fromList(r);
    expect(s().activeWorkspace[TEAM]).toBe(a);
    expect(tabsIn(a)).toEqual(["a-shell", "s-x"]);
    expect(tabsIn("bot")).toEqual([]);
    bottomStaysHidden();
  });

  it("leaves a tab in main where it is, and still never shows the bottom slot", async () => {
    const a = openNamed("A");
    inHiddenBottom("bot");
    seedTerminalTabs(TEAM, a, ["a-shell", "s-a"], { active: "a-shell" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: a } });
    await settle();
    expect(await fromList(row({ sessionId: "s-a", chatWorkspaceId: a }))).toEqual({
      shown: "tab",
    });
    expect(selectActiveTerminalTab(s(), TEAM, a)).toBe("s-a");
    expect(tabsIn(a)).toEqual(["a-shell", "s-a"]);
    bottomStaysHidden();
  });

  it("changes nothing for a Show that is not the list's click", async () => {
    openNamed("A");
    inHiddenBottom("bot");
    seedTerminalTabs(TEAM, "bot", ["s-x"], { active: "s-x" });
    await settle();
    const r = row({ sessionId: "s-x" });
    expect(resolveAgentShow(r, readShowInputs(r, TEAM))).toMatchObject({ kind: "tab" });
  });
});
