// SPDX-License-Identifier: MIT
import { useRef } from "react";
import { NavFilterField } from "@/features/dashboard/components/status-nav/nav-filter-field";
import { DEFAULT_NAV_LENS, countLenses } from "@/shared/lib/nav-lens";
import { act, render, screen, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SCRATCH_PANEL_ID,
  addPanelAsTopSection,
  defaultRightPaneLayout,
  findPanelLocation,
} from "@/features/shell/right-pane/right-pane-layout";
import {
  setMainOpenRedirect,
  useViewerStore,
  type TabState,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { NO_TILES_OFF, openInMain } from "@/features/viewer/lib/main-open-redirect";
import {
  isKeyInTiles,
  readTileKeysFlag,
  resetTileKeysForTests,
  setUntitledOpener,
} from "@/features/viewer/lib/tile-key-actions";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { FOREMAN_WORKSPACE_ID as FOREMAN } from "@/shared/lib/foreman-workspace";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { nextLayoutUndo, resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { RIGHT_AREA } from "@/features/shell/lib/right-area";
import { areaLandmark } from "@/features/shell/slots/slot-areas";
import { registerLandmark, type LandmarkStop } from "@/shared/tiling/landmarks";
import { AGENT_DOC_OPENER, useMcpActions } from "./use-mcp-actions";

// Capture each event's handler so a test can emit a payload the way the Rust
// backend would. `capturedHandler` is the "mcp:set-viewer-state" one.
type Handler = (event: { payload: Record<string, unknown> }) => void;
const host = vi.hoisted(() => ({ main: true }));
vi.mock("@/shared/lib/current-window", async (importActual) => ({
  ...(await importActual<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => host.main,
}));
const handlers = new Map<string, Handler>();
let capturedHandler: Handler | null = null;
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: Handler) => {
    handlers.set(event, handler);
    if (event === "mcp:set-viewer-state") capturedHandler = handler;
    return Promise.resolve(() => {});
  }),
}));
const backend = vi.hoisted(() => ({ tiles: false }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  getTilesEnabled: vi.fn(async () => backend.tiles),
  windowFocusOwner: vi.fn(async () => {}),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  saveScratchNote: vi.fn().mockResolvedValue(undefined),
  loadScratchNote: vi.fn().mockResolvedValue(""),
  checkPathExists: vi.fn().mockResolvedValue(true),
  detectTools: vi
    .fn()
    .mockResolvedValue({ terminals: [], editors: [], default_terminal: "", default_editor: "" }),
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  closedOf: () => [],
  whenPlaced: () => undefined,
}));

beforeEach(() => {
  host.main = true;
  capturedHandler = null;
  handlers.clear();
  useViewerStore.setState({ rightPaneLayout: defaultRightPaneLayout() });
});

describe("useMcpActions — a satellite window acts on nothing the main window owns", () => {
  /** What mounting the hook registers: Tauri events, document listeners and store subscriptions. */
  function mount() {
    const documentEvents: string[] = [];
    const add = vi.spyOn(document, "addEventListener").mockImplementation((type: string) => {
      documentEvents.push(type);
    });
    const viewer = vi.spyOn(useViewerStore, "subscribe");
    const org = vi.spyOn(useOrgStore, "subscribe");
    const { unmount } = renderHook(() => useMcpActions());
    const registered = {
      events: [...handlers.keys()],
      documentEvents: documentEvents.filter((type) => type === "pointerdown" || type === "keydown"),
      subscriptions: viewer.mock.calls.length + org.mock.calls.length,
    };
    unmount();
    add.mockRestore();
    viewer.mockRestore();
    org.mockRestore();
    return registered;
  }

  it("main registers the MCP events, the reveal's document listeners and store subscriptions (control)", () => {
    const registered = mount();
    expect(registered.events).toContain("mcp:set-viewer-state");
    expect(registered.events).toContain("mcp:reorder-workspace");
    expect(registered.documentEvents).toEqual(["pointerdown", "keydown"]);
    expect(registered.subscriptions).toBeGreaterThan(0);
  });

  it("a satellite registers no MCP event, document listener or store subscription", () => {
    host.main = false;
    expect(mount()).toEqual({ events: [], documentEvents: [], subscriptions: 0 });
  });
});

/** The right-pane History panel's id, retired when History moved into the left nav. */
const RETIRED_HISTORY_PANEL_ID = "git-sync-history";

describe("useMcpActions — the MCP layout write reconciles to the built-in panels", () => {
  it("prunes the retired History panel an MCP write puts into the rightPaneLayout", () => {
    renderHook(() => useMcpActions());
    expect(capturedHandler).toBeTypeOf("function");

    // An MCP client writes a well-formed layout (it passes coerce) that still names the
    // right-pane History panel, which no longer exists.
    const leaked = addPanelAsTopSection(
      defaultRightPaneLayout(),
      RETIRED_HISTORY_PANEL_ID,
      () => "sec-history",
    );
    capturedHandler!({ payload: { rightPaneLayout: leaked } });

    const layout = useViewerStore.getState().rightPaneLayout;
    expect(findPanelLocation(layout, RETIRED_HISTORY_PANEL_ID)).toBeNull();
    // A built-in panel (Notes) written the same way survives.
    expect(findPanelLocation(layout, SCRATCH_PANEL_ID)).not.toBeNull();
  });

  it("still accepts a valid viewer-only MCP layout unchanged", () => {
    renderHook(() => useMcpActions());
    const custom = addPanelAsTopSection(
      defaultRightPaneLayout(),
      SCRATCH_PANEL_ID,
      () => "sec-top",
    );
    capturedHandler!({ payload: { rightPaneLayout: custom } });
    expect(useViewerStore.getState().rightPaneLayout).toEqual(custom);
  });
});

describe("useMcpActions — an agent's cliChrome write is honoured as asked (the agent decides)", () => {
  it("may leave full screen or fold the CLI, merged field by field, and saves", () => {
    useViewerStore.setState({
      layoutMode: "console",
      terminalVisible: true,
      lastTerminalMode: "console",
      terminalSplitRatio: 0.4,
      cliExpanded: true,
    });
    const persist = vi.spyOn(useViewerStore.getState(), "persistState");
    renderHook(() => useMcpActions());

    capturedHandler!({ payload: { cliChrome: { layoutMode: "shared" } } });
    expect(useViewerStore.getState()).toMatchObject({
      layoutMode: "shared",
      terminalVisible: true,
      lastTerminalMode: "shared",
      // The fields the write left out stand.
      terminalSplitRatio: 0.4,
      cliExpanded: true,
    });
    expect(persist).toHaveBeenCalled();

    capturedHandler!({ payload: { cliChrome: { visible: false, expanded: false } } });
    expect(useViewerStore.getState()).toMatchObject({
      layoutMode: "viewer",
      terminalVisible: false,
      cliExpanded: false,
    });
    persist.mockRestore();
  });

  it("ignores the old per-team chrome keys and correctively persists even when every key was dropped", () => {
    const persist = vi.spyOn(useViewerStore.getState(), "persistState");
    useViewerStore.setState({ layoutMode: "shared", terminalVisible: true });
    renderHook(() => useMcpActions());
    capturedHandler!({
      payload: {
        layoutMode: { "acme:default": "viewer" },
        terminalVisible: { "acme:default": false },
      },
    });
    expect(useViewerStore.getState()).toMatchObject({
      layoutMode: "shared",
      terminalVisible: true,
    });
    expect(persist).toHaveBeenCalled();
    persist.mockRestore();
  });
});

describe("useMcpActions — a workspace close_workspace retired leaves the renderer too", () => {
  it("drops the closed story's row so the next save cannot write it back", () => {
    const team = "acme:default";
    const row = (id: string, storyId: string) =>
      ({ id, kind: "story", storyId, name: storyId }) as unknown as ReturnType<
        typeof useViewerStore.getState
      >["workspaces"][string][number];
    useViewerStore.setState({
      workspaces: { [team]: [row("sw-1-slug", "SW-1"), row("sw-2-slug", "SW-2")] },
    });
    renderHook(() => useMcpActions());
    const retired = handlers.get("mcp:workspace-retired");
    expect(retired).toBeTypeOf("function");

    retired!({ payload: { teamKey: team, form: "SW-1", workspaceId: "sw-1-slug" } });

    const ids = useViewerStore.getState().workspaces[team]?.map((w) => w.id);
    expect(ids).toEqual(["sw-2-slug"]);
  });
});

it("applies MCP nav source through the shared lens setter without replacing other teams or lens fields", () => {
  useViewerStore.setState({ navLens: {}, navCollapsed: { other: true } });
  useViewerStore.getState().setNavLens("acme/ctx:dev", { lens: "review" });
  renderHook(() => useMcpActions());
  capturedHandler!({
    payload: {
      navLens: { "acme/ctx:dev": { source: "private", view: "changes", lens: "done" } },
      navCollapsed: { "acme/ctx:dev": false },
    },
  });
  expect(useViewerStore.getState().navLens["acme/ctx:dev"]).toMatchObject({
    source: { kind: "private" },
    view: "changes",
    lens: "review",
  });
  expect(useViewerStore.getState().navCollapsed).toEqual({ other: true, "acme/ctx:dev": false });
  capturedHandler!({ payload: { navLens: { "acme/ctx:dev": { source: "clone" } } } });
  expect(useViewerStore.getState().navLens["acme/ctx:dev"].source).toEqual({ kind: "clone" });
});

it("an MCP nav source reveals Changes and its removable chip, ignoring other lens fields", () => {
  const team = "acme:backend";
  useViewerStore.setState({ navLens: {}, navCollapsed: { [team]: true } });
  function Nav() {
    useMcpActions();
    const view = useViewerStore((s) => s.navLens[team]) ?? DEFAULT_NAV_LENS;
    const inputRef = useRef<HTMLInputElement>(null);
    return (
      <NavFilterField
        query=""
        onQueryChange={() => {}}
        inputRef={inputRef}
        view={view}
        onViewChange={(patch) => useViewerStore.getState().setNavLens(team, patch)}
        counts={countLenses([])}
        changesCount={1}
        sources={[{ id: "cw_sprint", name: "Sprint 1", count: 1 }]}
      />
    );
  }
  render(<Nav />);
  act(() =>
    capturedHandler!({
      payload: {
        navLens: {
          [team]: { source: "cw_sprint", view: "changes", lens: "blocked", arrange: "stage" },
        },
        navCollapsed: { [team]: false },
      },
    }),
  );
  expect(useViewerStore.getState().navCollapsed[team]).toBe(false);
  expect(useViewerStore.getState().navLens[team]).toMatchObject({
    source: { kind: "worktree", id: "cw_sprint" },
    view: "changes",
    lens: "everything",
    arrange: "folders",
  });
  expect(screen.getByTestId("left-nav-source-chip")).toHaveTextContent("Sprint 1");
  act(() => screen.getByRole("button", { name: "Clear Sprint 1" }).click());
  expect(useViewerStore.getState().navLens[team].source).toEqual({ kind: "clone" });
  expect(screen.queryByTestId("left-nav-source-chip")).not.toBeInTheDocument();
});

describe("MCP group snapshots", () => {
  it("replaces the group list, rebuilds tiles immediately, and ignores older deliveries", () => {
    const teamKey = "groups:event";
    const workspace = { id: "a", kind: "story" as const, cwd: "/a", status: "ready" as const };
    useViewerStore.setState({
      workspaces: { [teamKey]: [workspace] },
      softClosedWorkspaces: {},
      customGroupsByTeam: {},
      railKeyByWorkspaceId: {},
      trayMode: { [teamKey]: "grouped" },
      activeWorkspace: { [teamKey]: "a" },
      selectedEpicDirName: { [teamKey]: "" },
    });
    renderHook(() => useMcpActions());
    const emit = handlers.get("mcp:workspace-groups-changed")!;
    act(() =>
      emit({
        payload: {
          teamKey,
          revision: 500,
          groups: [{ id: "g", name: "Release checks", workspaceIds: ["a"] }],
        },
      }),
    );
    expect(useViewerStore.getState().railKeyByWorkspaceId[teamKey].a).toBe(" group:g");
    expect(useViewerStore.getState().selectedEpicDirName[teamKey]).toBe(" group:g");
    act(() => emit({ payload: { teamKey, revision: 499, groups: [] } }));
    expect(useViewerStore.getState().customGroupsByTeam[teamKey][0].name).toBe("Release checks");
    act(() => emit({ payload: { teamKey, revision: 501, groups: [] } }));
    expect(useViewerStore.getState().railKeyByWorkspaceId[teamKey].a).toBe("");
  });
});

it("an MCP app-theme change preserves the person's terminal and other settings", () => {
  const before = useViewerStore.getState().settings;
  useViewerStore.setState({ settings: { ...before, terminalTheme: "nord", contentWidth: "wide" } });
  renderHook(() => useMcpActions());
  act(() => capturedHandler!({ payload: { settings: { appTheme: "catppuccin" } } }));
  expect(useViewerStore.getState().settings).toMatchObject({
    appTheme: "catppuccin",
    terminalTheme: "nord",
    contentWidth: "wide",
  });
  useViewerStore.setState({ settings: before });
});

describe("useMcpActions — an agent's activeTab and openTabs apply per team, as a click does", () => {
  const A = { path: "/c/a.md", name: "a" };
  const B = { path: "/c/b.md", name: "b" };
  const OTHER = { path: "/o/x.md", name: "x" };
  beforeEach(() => {
    useViewerStore.setState({
      openTabs: { "acme:dev": [A, B], "acme:ops": [OTHER] },
      activeTab: { "acme:dev": A.path, "acme:ops": OTHER.path },
    });
  });

  it("activeTab switches the team's tab, leaves another team's, and saves", () => {
    const persist = vi.spyOn(useViewerStore.getState(), "persistState");
    renderHook(() => useMcpActions());
    capturedHandler!({ payload: { activeTab: { "acme:dev": B.path } } });
    expect(useViewerStore.getState().activeTab).toEqual({
      "acme:dev": B.path,
      "acme:ops": OTHER.path,
    });
    expect(useViewerStore.getState().openTabs["acme:dev"]).toEqual([A, B]);
    expect(persist).toHaveBeenCalled();
    persist.mockRestore();
  });

  it("openTabs replaces only the teams it names, and activeTab may pick a tab it opens", () => {
    const C = { path: "/c/c.md", name: "c" };
    renderHook(() => useMcpActions());
    capturedHandler!({
      payload: { openTabs: { "acme:dev": [A, C] }, activeTab: { "acme:dev": C.path } },
    });
    const s = useViewerStore.getState();
    expect(s.openTabs).toEqual({ "acme:dev": [A, C], "acme:ops": [OTHER] });
    expect(s.activeTab).toEqual({ "acme:dev": C.path, "acme:ops": OTHER.path });
  });
});

describe("useMcpActions — rightPaneOpen goes through the one writer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
  });

  it("under the right slot shows the right area through setRightAreaOpen and keeps the rest of the write", () => {
    useViewerStore.setState({ rightPaneOpen: false, navCollapsed: {} });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
    const writer = vi.spyOn(useViewerStore.getState(), "setRightPaneOpen");
    renderHook(() => useMcpActions());
    act(() =>
      capturedHandler!({ payload: { rightPaneOpen: true, navCollapsed: { "acme:dev": true } } }),
    );
    expect(writer).toHaveBeenCalledWith(true);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
    expect(useViewerStore.getState().navCollapsed).toEqual({ "acme:dev": true });
  });

  it("under the right slot, hiding with focus in right moves it to main, as setRightAreaOpen does", async () => {
    useViewerStore.setState({ rightPaneOpen: true });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
    /** A stop in the page holding one button, which it returns. */
    const stop = (name: LandmarkStop) => {
      const el = document.body.appendChild(document.createElement("div"));
      const button = el.appendChild(document.createElement("button"));
      stops.push(registerLandmark(name, el));
      return button;
    };
    const stops: Array<() => void> = [];
    const right = stop(areaLandmark(RIGHT_AREA, false));
    const nav = stop("nav");
    right.focus();
    renderHook(() => useMcpActions());
    act(() => capturedHandler!({ payload: { rightPaneOpen: false } }));
    await act(() => new Promise((r) => requestAnimationFrame(r)));
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
    // Main's stop has it; the store's writer alone leaves it on right's hidden element.
    expect(nav.parentElement!.contains(document.activeElement)).toBe(true);
    for (const unregister of stops) unregister();
    document.body.replaceChildren();
  });

  it("opens the right pane with it off, through the same writer", () => {
    useViewerStore.setState({ rightPaneOpen: false });
    const writer = vi.spyOn(useViewerStore.getState(), "setRightPaneOpen");
    renderHook(() => useMcpActions());
    act(() => capturedHandler!({ payload: { rightPaneOpen: true } }));
    expect(writer).toHaveBeenCalledWith(true);
    expect(useViewerStore.getState().rightPaneOpen).toBe(true);
  });

  it("drops a value that is not a boolean", () => {
    useViewerStore.setState({ rightPaneOpen: false });
    renderHook(() => useMcpActions());
    act(() => capturedHandler!({ payload: { rightPaneOpen: "yes" } }));
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });
});

describe("useMcpActions — an agent's DrillDoc open (openDoc)", () => {
  const TEAM = "acme:default";
  const OTHER_TEAM = "acme:ops";
  const UNDO_KEY = `foreground:${TEAM}`;
  const ROOT = "/orgs/acme/default/content";
  const DOC = `${ROOT}/spec.md`;
  const A = "doc:acme:default/board.md";
  const B = "doc:acme:default/notes.md";
  const PLAN = "doc:acme:default/plan.md";
  const SPEC = "doc:acme:default/spec.md";
  const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
  const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
  /** A workspace, the tile holding tabs A and B, and the plan tile. */
  const TREE: MosaicNode = {
    kind: "split",
    axis: "row",
    sizes: [40, 30, 30],
    children: [leaf("w1"), leaf(A), leaf(PLAN)],
  };
  const OPEN_TABS = {
    [TEAM]: [{ name: "a.md", path: `${ROOT}/a.md` }],
    [OTHER_TEAM]: [{ name: "x.md", path: "/orgs/acme/ops/content/x.md" }],
  } as Record<string, TabState[]>;
  const s = () => useViewerStore.getState();
  const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
  const focused = () => focusOfTeam(useTileFocus.getState().byTeam, TEAM).focused;
  /** What an agent's open must leave alone: the nav, the right bar, the bottom and the CLI. */
  const panels = () => {
    const v = s();
    return {
      navCollapsed: v.navCollapsed,
      rightPaneOpen: v.rightPaneOpen,
      rightPaneRatio: v.rightPaneRatio,
      rightPaneSplitRatio: v.rightPaneSplitRatio,
      rightPaneLayout: v.rightPaneLayout,
      terminalSplitRatio: v.terminalSplitRatio,
      terminalVisible: v.terminalVisible,
      layoutMode: v.layoutMode,
      cliExpanded: v.cliExpanded,
      maximizedPanel: v.maximizedPanel,
      activeWorkspace: v.activeWorkspace,
      slotBindings: useSlotAreas.getState().bindings,
    };
  };

  async function tiles(on: boolean) {
    backend.tiles = on;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    resetLayoutUndoForTests();
    s().applyLayout({ kind: "tiles", on });
    await readTileKeysFlag();
  }

  /** Main's tiles (`root`), its tile with tabs A and B, `openTabs` for two teams, and the plan
   *  tile focused last, with keyboard focus in a terminal outside the tiles. */
  function seed(root: MosaicNode | null = TREE, workspaces: Workspace[] = [ws("w1")]) {
    useOrgStore.setState({
      activeOrgSlug: "acme",
      activeTeamName: "default",
      discoveryComplete: true,
      orgs: [
        { slug: "acme", org_root: "/orgs/acme", teams: [{ name: "default" }, { name: "ops" }] },
      ] as never,
    });
    useViewerStore.setState({
      workspaces: workspaces.length ? { [TEAM]: workspaces } : {},
      activeWorkspace: workspaces.length ? { [TEAM]: workspaces[0].id } : {},
      foregroundLayout: root ? ({ [TEAM]: { preset: "custom", root } } as never) : {},
      foregroundLayoutByRail: {},
      workspaceTileLayout: {},
      openTabs: structuredClone(OPEN_TABS),
      activeTab: { [TEAM]: `${ROOT}/a.md` },
    });
    useTileCellTabs.setState({ byTeam: {} });
    useTileCellTabs.getState().update(TEAM, () => new Map([[A, { keys: [A, B], active: B }]]));
    useTileFocus.setState({ byTeam: {} });
    useTileFocus.getState().focusTile(TEAM, PLAN);
    useTileFocus.getState().blurTiles(TEAM);
    document.body.replaceChildren();
    const terminal = document.body.appendChild(document.createElement("textarea"));
    terminal.focus();
    return terminal;
  }

  function post(patch: Record<string, unknown>) {
    renderHook(() => useMcpActions());
    capturedHandler!({ payload: patch });
  }

  /** Main's slot on (the bottom slot with it) or off. */
  function mainSlot(on: boolean) {
    useViewerStore.setState((v) => ({
      terminalLayout: { ...v.terminalLayout, bottomSlot: on, mainSlot: on },
    }));
  }

  beforeEach(() => {
    setMainOpenRedirect(openInMain);
    resetStatusLineForTests();
  });
  afterEach(async () => {
    setMainOpenRedirect(null);
    setUntitledOpener(null);
    mainSlot(false);
    document.body.replaceChildren();
    await tiles(false);
  });

  it("an agent's DrillDoc open goes through the tiles open rule and keeps the team's tabs", async () => {
    await tiles(true);
    seed();
    post({ openDoc: { [TEAM]: DOC } });
    expect(isKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN, SPEC]);
    expect(tabsOf(cells(), A).keys).toEqual([A, B]);
    expect(s().openTabs).toEqual(OPEN_TABS);
    expect(s().activeTab[TEAM]).toBe(`${ROOT}/a.md`);
  });

  it("with tiles off, the doc is one more viewer tab of its team, made active", async () => {
    await tiles(false);
    seed();
    post({ openDoc: { [TEAM]: DOC } });
    expect(s().openTabs[TEAM].map((t) => t.path)).toEqual([`${ROOT}/a.md`, DOC]);
    expect(s().activeTab[TEAM]).toBe(DOC);
    expect(s().openTabs[OTHER_TEAM]).toEqual(OPEN_TABS[OTHER_TEAM]);
  });

  it("takes no keyboard focus and moves no tile focus (4 a)", async () => {
    await tiles(true);
    const terminal = seed();
    post({ openDoc: { [TEAM]: DOC } });
    await frames();
    expect(isKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(focused()).toBeNull();
    expect(document.activeElement).toBe(terminal);
  });

  it("joins the workspace whose terminal has the keyboard behind its shown tab (4 a)", async () => {
    await tiles(true);
    const terminal = seed(leaf("w1"));
    useTileFocus.getState().focusTile(TEAM, "w1");
    post({ openDoc: { [TEAM]: DOC } });
    await frames();
    expect(tabsOf(cells(), "w1")).toEqual({ keys: ["w1", SPEC], active: "w1" });
    expect(focused()).toBe("w1");
    expect(document.activeElement).toBe(terminal);
  });

  it("a repeat post of a doc behind the workspace's shown tab leaves it there (4 a)", async () => {
    await tiles(true);
    const terminal = seed(leaf("w1"));
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([["w1", { keys: ["w1", SPEC], active: "w1" }]]));
    useTileFocus.getState().focusTile(TEAM, "w1");
    post({ openDoc: { [TEAM]: DOC } });
    await frames();
    expect(tabsOf(cells(), "w1")).toEqual({ keys: ["w1", SPEC], active: "w1" });
    expect(document.activeElement).toBe(terminal);
    post({ openDoc: { [TEAM]: DOC }, openDocFocus: true });
    expect(tabsOf(cells(), "w1").active).toBe(SPEC);
  });

  it("writes no panel state: the nav, the right bar and the bottom stay (4 b)", async () => {
    await tiles(true);
    seed();
    const before = panels();
    const writers = (
      [
        "setNavCollapsed",
        "setTerminalVisible",
        "setLayoutMode",
        "setRightPaneRatio",
        "setTerminalSplitRatio",
      ] as const
    ).map((name) => vi.spyOn(s(), name));
    post({ openDoc: { [TEAM]: DOC } });
    expect(isKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(panels()).toEqual(before);
    for (const writer of writers) expect(writer).not.toHaveBeenCalled();
  });

  it("with tiles off, leaves the person's nav, drill and scope as they are (4 b)", async () => {
    await tiles(false);
    seed();
    const EPIC = `${ROOT}/epic-a`;
    useViewerStore.setState({
      drillPaths: { [TEAM]: EPIC },
      pipelineScope: { [TEAM]: "epic-a" },
      statusNavExpandedPaths: { [TEAM]: [EPIC] },
    });
    const nav = () => ({
      drillPaths: s().drillPaths,
      pipelineScope: s().pipelineScope,
      statusNavExpandedPaths: s().statusNavExpandedPaths,
      revealCounter: s().revealCounter,
    });
    const before = nav();
    post({ openDoc: { [TEAM]: DOC } });
    expect(s().activeTab[TEAM]).toBe(DOC);
    expect(nav()).toEqual(before);
  });

  it("with tiles off and focus true, reveals the doc in the nav as a person's open does (AC 5)", async () => {
    await tiles(false);
    seed();
    const EPIC = `${ROOT}/epic-a`;
    useViewerStore.setState({
      drillPaths: { [TEAM]: EPIC },
      pipelineScope: { [TEAM]: "epic-a" },
      statusNavExpandedPaths: { [TEAM]: [EPIC] },
    });
    const nav = () => ({
      drillPaths: s().drillPaths,
      pipelineScope: s().pipelineScope,
      statusNavExpandedPaths: s().statusNavExpandedPaths,
      revealCounter: s().revealCounter,
    });
    const before = nav();
    post({ openDoc: { [TEAM]: DOC }, openDocFocus: true });
    expect(s().activeTab[TEAM]).toBe(DOC);
    expect(nav()).not.toEqual(before);
  });

  it("never lands in a Foreman workspace or the bottom slot's workspace (4 c)", async () => {
    await tiles(true);
    seed({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf(FOREMAN), leaf("w2")] }, [
      ws(FOREMAN),
      ws("w2"),
      ws("w3"),
    ]);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: FOREMAN } });
    useTileFocus.getState().focusTile(TEAM, FOREMAN);
    // The bottom slot shows w3 in its own tree.
    useViewerStore.setState({
      workspaceTileLayout: { [workspaceKey(TEAM, ws("w3"))]: leaf("w3") },
    });
    post({ openDoc: { [TEAM]: DOC } });
    expect(tabsOf(cells(), FOREMAN).keys).toEqual([FOREMAN]);
    expect(tabsOf(cells(), "w3").keys).toEqual(["w3"]);
    expect(tabsOf(cells(), "w2")).toEqual({ keys: ["w2", SPEC], active: "w2" });
    expect(s().activeWorkspace[TEAM]).toBe(FOREMAN);
  });

  it("with only a Foreman workspace on screen, its fallback through main's slot opens nowhere (4 c)", async () => {
    await tiles(true);
    seed(leaf(FOREMAN), [ws(FOREMAN), ws("w2")]);
    mainSlot(true);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: FOREMAN } });
    useTileFocus.getState().focusTile(TEAM, FOREMAN);
    const opener = vi.fn();
    setUntitledOpener(opener);
    post({ openDoc: { [TEAM]: DOC } });
    expect(tabsOf(cells(), FOREMAN).keys).toEqual([FOREMAN]);
    expect(s().activeWorkspace[TEAM]).toBe(FOREMAN);
    expect(opener).not.toHaveBeenCalled();
    expect(getStatusLineState().line?.text).toBe(NO_TILES_OFF);
  });

  it("with main's slot on and no workspace in main, starts none and opens nowhere (4 d)", async () => {
    await tiles(true);
    seed(null, []);
    mainSlot(true);
    const opener = vi.fn();
    setUntitledOpener(opener);
    post({ openDoc: { [TEAM]: DOC } });
    expect(opener).not.toHaveBeenCalled();
    expect(s().workspaces[TEAM] ?? []).toEqual([]);
    expect(s().openTabs).toEqual(OPEN_TABS);
    expect(getStatusLineState().line?.text).toBe(NO_TILES_OFF);
  });

  it("records the layout step as the agent's, not the person's (4 e)", async () => {
    await tiles(true);
    seed();
    post({ openDoc: { [TEAM]: DOC } });
    expect(isKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(nextLayoutUndo(UNDO_KEY)?.by).toEqual(AGENT_DOC_OPENER);
  });

  it("an agent's DrillDoc open with focus true focuses the doc", async () => {
    await tiles(true);
    seed();
    post({ openDoc: { [TEAM]: DOC }, openDocFocus: true });
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
    expect(focused()).toBe(PLAN);
  });

  it("with focus true, main's slot on and no workspace in main, starts one for the doc (AC 5)", async () => {
    await tiles(true);
    seed(null, []);
    mainSlot(true);
    const UNTITLED = "ws:untitled-1";
    const opener = vi.fn((teamKey: string) =>
      s().openWorkspace({
        teamKey,
        workspaceId: UNTITLED,
        kind: "named",
        cwd: "/acme",
        focus: true,
        spawn: false,
      }),
    );
    setUntitledOpener(opener);
    post({ openDoc: { [TEAM]: DOC }, openDocFocus: true });
    expect(opener).toHaveBeenCalledWith(TEAM);
    expect(tabsOf(cells(), UNTITLED)).toEqual({ keys: [UNTITLED, SPEC], active: SPEC });
    expect(s().activeWorkspace[TEAM]).toBe(UNTITLED);
    expect(getStatusLineState().line).toBeNull();
  });

  describe("beside the agent's own tile (openDocBeside)", () => {
    const AGENT = "agent:acme:default/dev";
    const SESSION = "tab-7";
    const row = (...ids: string[]): MosaicNode => ({
      kind: "split",
      axis: "row",
      sizes: ids.map(() => 100 / ids.length),
      children: ids.map(leaf),
    });
    const tree = () => s().foregroundLayout[TEAM]?.root ?? null;
    /** Main's tiles `root`, with the agent's terminal running as session `SESSION` and tile A
     *  focused last, where an open without beside goes. */
    function seedAgent(root: MosaicNode) {
      const terminal = seed(root);
      useTileFocus.getState().focusTile(TEAM, A);
      useTileFocus.getState().blurTiles(TEAM);
      useTileCellTabs
        .getState()
        .update(TEAM, (c) => new Map(c).set(AGENT, { keys: [AGENT], active: AGENT }));
      useInboxSessionsStore.setState({
        sessions: [
          { sessionId: SESSION, handle: "_worker/acme/default/dev", state: "running" },
        ] as never,
      });
      return terminal;
    }
    /** The tiles as they stand: every leaf and its tabs. */
    const layout = () => ({
      leaves: leafWorkspaceIds(tree()),
      tabs: Object.fromEntries(leafWorkspaceIds(tree()).map((c) => [c, tabsOf(cells(), c)])),
    });
    afterEach(() => {
      useInboxSessionsStore.setState({ sessions: null });
    });

    it("an agent's DrillDoc with beside joins the tile right of the agent", async () => {
      await tiles(true);
      const terminal = seedAgent(row("w1", A, AGENT, PLAN));
      post({ openDoc: { [TEAM]: DOC }, openDocBeside: SESSION });
      await frames();
      expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
      expect(tabsOf(cells(), AGENT)).toEqual({ keys: [AGENT], active: AGENT });
      expect(tabsOf(cells(), A)).toEqual({ keys: [A, B], active: B });
      expect(tabsOf(cells(), "w1").keys).toEqual(["w1"]);
      expect(leafWorkspaceIds(tree())).toEqual(["w1", A, AGENT, PLAN]);
      expect(focused()).toBeNull();
      expect(document.activeElement).toBe(terminal);
      expect(s()).not.toHaveProperty("openDocBeside");
    });

    it("an agent's DrillDoc with beside splits a new tile off right of the agent when none is there", async () => {
      await tiles(true);
      const terminal = seedAgent(row("w1", A, PLAN, AGENT));
      post({ openDoc: { [TEAM]: DOC }, openDocBeside: SESSION });
      await frames();
      expect(leafWorkspaceIds(tree())).toEqual(["w1", A, PLAN, AGENT, SPEC]);
      expect(tabsOf(cells(), A)).toEqual({ keys: [A, B], active: B });
      expect(tabsOf(cells(), SPEC)).toEqual({ keys: [SPEC], active: SPEC });
      expect(tabsOf(cells(), AGENT)).toEqual({ keys: [AGENT], active: AGENT });
      expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
      expect(focused()).toBeNull();
      expect(document.activeElement).toBe(terminal);
      expect(nextLayoutUndo(UNDO_KEY)?.by).toEqual(AGENT_DOC_OPENER);
      expect(s().openTabs).toEqual(OPEN_TABS);
    });

    it("finds the agent as a tile of its own", async () => {
      await tiles(true);
      seedAgent(row("w1", A, AGENT, PLAN));
      useTileFocus.getState().focusTile(TEAM, "w1");
      post({ openDoc: { [TEAM]: DOC }, openDocBeside: SESSION });
      expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
      expect(tabsOf(cells(), A).keys).toEqual([A, B]);
      expect(focused()).toBe("w1");
    });

    it("finds the agent as a tab of a workspace's tile, and opens beside that tile", async () => {
      await tiles(true);
      seed(row(A, "w1", PLAN));
      useTileFocus.getState().focusTile(TEAM, A);
      useTileFocus.getState().blurTiles(TEAM);
      useTileCellTabs
        .getState()
        .update(TEAM, (c) => new Map(c).set("w1", { keys: ["w1", AGENT], active: AGENT }));
      useInboxSessionsStore.setState({
        sessions: [
          { sessionId: SESSION, handle: "_worker/acme/default/dev", state: "running" },
        ] as never,
      });
      post({ openDoc: { [TEAM]: DOC }, openDocBeside: SESSION });
      expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
      expect(tabsOf(cells(), "w1")).toEqual({ keys: ["w1", AGENT], active: AGENT });
      expect(tabsOf(cells(), A).keys).toEqual([A, B]);
      expect(nextLayoutUndo(UNDO_KEY)?.by).toEqual(AGENT_DOC_OPENER);
    });

    it("an agent's DrillDoc beside with focus true focuses the doc", async () => {
      await tiles(true);
      seedAgent(row("w1", A, AGENT, PLAN));
      post({ openDoc: { [TEAM]: DOC }, openDocBeside: SESSION, openDocFocus: true });
      expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
      expect(focused()).toBe(PLAN);

      await tiles(true);
      seedAgent(row("w1", A, PLAN, AGENT));
      post({ openDoc: { [TEAM]: DOC }, openDocBeside: SESSION, openDocFocus: true });
      expect(focused()).toBe(SPEC);
    });

    /** What an open of the doc leaves in the tiles and the viewer tabs, with `patch` posted over
     *  `arrange`'s seed. */
    async function outcome(on: boolean, arrange: () => void, patch: Record<string, unknown>) {
      await tiles(on);
      arrange();
      post(patch);
      return {
        layout: layout(),
        openTabs: s().openTabs,
        activeTab: s().activeTab,
        by: nextLayoutUndo(UNDO_KEY)?.by,
      };
    }
    const plain = { openDoc: { [TEAM]: DOC } };
    const beside = { ...plain, openDocBeside: SESSION };

    it("with tiles off, opens the doc as it does without beside", async () => {
      const arrange = () => void seedAgent(row("w1", A, AGENT, PLAN));
      const without = await outcome(false, arrange, plain);
      expect(without.activeTab[TEAM]).toBe(DOC);
      expect(await outcome(false, arrange, beside)).toEqual(without);
    });

    it("for an unknown session, opens the doc as it does without beside", async () => {
      const arrange = () => {
        seedAgent(row("w1", A, AGENT, PLAN));
        useInboxSessionsStore.setState({ sessions: [] });
      };
      const without = await outcome(true, arrange, plain);
      expect(without.layout.tabs[A].keys).toContain(SPEC);
      expect(await outcome(true, arrange, beside)).toEqual(without);
    });

    it("with the agent on no tile on screen, opens the doc as it does without beside", async () => {
      const arrange = () => {
        seedAgent(row("w1", A, PLAN));
        useTileCellTabs.getState().update(TEAM, (c) => {
          const next = new Map(c);
          next.delete(AGENT);
          return next;
        });
      };
      const without = await outcome(true, arrange, plain);
      expect(without.layout.tabs[A].keys).toContain(SPEC);
      expect(await outcome(true, arrange, beside)).toEqual(without);
    });
  });

  it("drops a malformed openDoc entry and never writes openDoc into the store", async () => {
    await tiles(true);
    seed();
    post({ openDoc: { [TEAM]: 7 }, openDocFocus: "yes" });
    expect(isKeyInTiles(TEAM, SPEC)).toBe(false);
    expect(s()).not.toHaveProperty("openDoc");
    expect(s()).not.toHaveProperty("openDocFocus");
    expect(s().openTabs).toEqual(OPEN_TABS);
  });
});

/** Waits out the frames a focus move takes. */
async function frames() {
  for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
}
