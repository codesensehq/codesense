// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  selectHiddenTerminalTabs,
  selectMinimizedTerminalTabIndex,
  selectRunningTerminalTabIndex,
  selectSessionHome,
  selectTabBySessionId,
  selectTerminalPlace,
  selectWorkspaceTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { tabbedSessionIds } from "@/features/viewer/hooks/use-terminal-display-gc";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { TILE_TAG, USER_HIDDEN_TAG } from "@/shared/lib/terminal-layout-projection";
import { tabsOf, TABS_MAX } from "@/shared/tiling/tile-tabs";
import { __setHostDrawsWorkspaceLeavesForTest } from "@/shared/tiling/terminal-tile-window";
import {
  installTerminalLayoutHarness,
  seedTerminalTabs,
  terminalHost,
  type SeedTab,
} from "@/test/terminal-layout-harness";
import { terminalLayoutSourceMock as host } from "@/test/terminal-layout-source-mock";
import {
  feedTileKeysFromOwnerMap,
  reconcileTiledTerminals,
} from "@/features/viewer/lib/tile-terminals";
import { canonicalItemKey } from "@/shared/windows/item-key";
import { applyOwnerMap, resetOwnerMapForTests } from "@/shared/windows/owner-map";

/**
 * A CLI-workspace terminal moved into a tile: the same PTY, out of the strip and tray, still
 * every running-index scan's, and never killed by its home's close. Real store over the test
 * terminal host.
 */
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
const win = vi.hoisted(() => ({ main: true }));
vi.mock("@/shared/lib/current-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => win.main,
}));

installTerminalLayoutHarness();

const TEAM = "acme:default";
const CELL = "leaf-1";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const settle = () => new Promise((r) => setTimeout(r));
const s = () => useViewerStore.getState();

function seed(tabs: Record<string, SeedTab[]>) {
  const workspaces = Object.keys(tabs).map(ws);
  useViewerStore.setState({
    workspaces: { [TEAM]: workspaces },
    activeWorkspace: { [TEAM]: workspaces[0]?.id ?? "" },
    softClosedWorkspaces: { [TEAM]: {} },
    aiStatusBySession: {},
    // The team's tree on screen, whose tiles a tab moves into.
    foregroundLayout: {
      [TEAM]: {
        preset: "custom",
        root: {
          kind: "split",
          axis: "row",
          sizes: [50, 50],
          children: [
            { kind: "leaf", id: CELL },
            { kind: "leaf", id: "leaf-2" },
          ],
        },
      },
    } as never,
  });
  for (const [w, list] of Object.entries(tabs)) seedTerminalTabs(TEAM, w, list);
}

/** `cell`'s tabs in `team`'s cells. */
const cellOf = (cell: string, team = TEAM) =>
  tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, team), cell);

const strip = (w: string) => selectWorkspaceTabs(s(), TEAM, w).map((t) => t.id);
const tray = (w: string) => selectHiddenTerminalTabs(s(), TEAM, w).map((t) => t.id);
/** The tags the host holds on `session`'s entry. */
function tagsOf(session: string) {
  const reply = terminalHost().reply();
  if (reply.mode !== "live") return undefined;
  for (const layout of Object.values(reply.snapshot.workspaces)) {
    const found = layout.tabs.find((t) => t.session === session);
    if (found) return found.tags;
  }
  return undefined;
}
const running = (w: string) => selectRunningTerminalTabIndex(s())[TEAM]?.[w]?.map((t) => t.id);

afterEach(() => {
  __setHostDrawsWorkspaceLeavesForTest(false);
  vi.restoreAllMocks();
});

beforeEach(() => {
  win.main = true;
  __setHostDrawsWorkspaceLeavesForTest(true);
  useTileCellTabs.setState({ byTeam: {} });
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
});

describe("moveTerminalTabToTile", () => {
  it("stamps TILE_TAG and clears the Hidden mark in one call, then places it background", async () => {
    seed({ w1: ["a", "b"] });
    const setTags = vi.spyOn(host, "terminalSetTags");
    const place = vi.spyOn(host, "terminalPlaceTab");
    expect(s().moveTerminalTabToTile(TEAM, "a", CELL)).toBe(true);
    await settle();
    expect(setTags).toHaveBeenCalledTimes(1);
    expect(setTags).toHaveBeenCalledWith("a", { [TILE_TAG]: "w1", [USER_HIDDEN_TAG]: null });
    expect(place.mock.calls[0].slice(0, 3)).toEqual(["a", `${TEAM}|w1`, "background"]);
    expect(setTags.mock.invocationCallOrder[0]).toBeLessThan(place.mock.invocationCallOrder[0]);
  });

  it("keeps the session id, leaves the strip and tray, and opens the key in the cell", async () => {
    seed({ w1: ["a", "b"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    expect(terminalHost().contains("a")).toBe(true);
    expect(strip("w1")).toEqual(["b"]);
    expect(tray("w1")).toEqual([]);
    expect(tagsOf("a")).toEqual({ [TILE_TAG]: "w1" });
    expect(cellOf(CELL)).toEqual({
      keys: [CELL, "a"],
      active: "a",
    });
  });

  it("moves a Hidden tab out of the tray and drops its Hidden mark", async () => {
    seed({
      w1: ["a", { session: "h", placement: "background", tags: { [USER_HIDDEN_TAG]: "tab" } }],
    });
    expect(tray("w1")).toEqual(["h"]);
    expect(s().moveTerminalTabToTile(TEAM, "h", CELL)).toBe(true);
    await settle();
    expect(tray("w1")).toEqual([]);
    expect(strip("w1")).toEqual(["a"]);
    expect(tagsOf("h")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("an agent tab takes the tile key it is given", async () => {
    seed({ w1: ["a", "b"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL, "agent:acme:default/dev");
    await settle();
    expect(cellOf(CELL).keys).toContain("agent:acme:default/dev");
  });

  it("moving a workspace's only tab minimizes it, and it stays the tab's home", async () => {
    seed({ w1: ["a"], w2: ["c"] });
    expect(s().moveTerminalTabToTile(TEAM, "a", CELL)).toBe(true);
    await settle();
    expect(s().workspaces[TEAM].map((w) => w.id)).toEqual(["w2"]);
    expect(s().softClosedWorkspaces[TEAM]?.w1).toBeDefined();
    expect(terminalHost().contains("a")).toBe(true);
    expect(selectMinimizedTerminalTabIndex(s())[TEAM]?.w1?.map((t) => t.id)).toEqual(["a"]);
    const home = selectSessionHome(s(), "a");
    expect(home).toMatchObject({ workspaceId: "w1", minimized: true });
    expect(home?.workspace?.id).toBe("w1");
  });

  it("refuses a tab already moving", () => {
    seed({ w1: ["a", "b"] });
    expect(s().moveTerminalTabToTile(TEAM, "a", CELL)).toBe(true);
    expect(s().moveTerminalTabToTile(TEAM, "a", "leaf-2")).toBe(false);
  });

  it("refuses a tab already in a tile", async () => {
    seed({ w1: ["a", "b"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    expect(s().moveTerminalTabToTile(TEAM, "a", "leaf-2")).toBe(false);
    expect(cellOf("leaf-2").keys).toEqual(["leaf-2"]);
  });

  it("refuses a tab another team's workspace holds, and an unknown one", () => {
    seed({ w1: ["a", "b"] });
    expect(s().moveTerminalTabToTile("acme:other", "a", CELL)).toBe(false);
    expect(s().moveTerminalTabToTile(TEAM, "nope", CELL)).toBe(false);
  });

  it("refuses a remote tab, which keeps its tags and its strip place", () => {
    seed({ w1: ["a", "r"] });
    // The projection marks a tab of another Machine with its origin.
    const layout = s().terminalLayout;
    const key = `${TEAM}|w1`;
    const tabs = layout.byKey[key].tabs.map((t) =>
      t.id === "r"
        ? { ...t, origin: { machineId: "box", member: "box/remote", handle: "h-1" } }
        : t,
    );
    useViewerStore.setState({
      terminalLayout: {
        ...layout,
        byKey: { ...layout.byKey, [key]: { ...layout.byKey[key], tabs } },
      },
    });
    const setTags = vi.spyOn(host, "terminalSetTags");
    expect(s().moveTerminalTabToTile(TEAM, "r", CELL)).toBe(false);
    expect(setTags).not.toHaveBeenCalled();
    expect(strip("w1")).toEqual(["a", "r"]);
    expect(cellOf(CELL).keys).toEqual([CELL]);
  });

  it("refuses a full cell and changes nothing", () => {
    seed({ w1: ["a", "b"] });
    const keys = Array.from({ length: TABS_MAX }, (_, i) => `k${i}`);
    useTileCellTabs.setState({ byTeam: { [TEAM]: new Map([[CELL, { keys, active: "k0" }]]) } });
    expect(s().moveTerminalTabToTile(TEAM, "a", CELL)).toBe(false);
    expect(strip("w1")).toEqual(["a", "b"]);
  });

  it("moves the only tab of a home with no record without ending it", async () => {
    // A session no open workspace names: its bucket has no record, and no strip to empty.
    seed({ w2: ["c"] });
    seedTerminalTabs(TEAM, "gone", ["x"]);
    expect(selectSessionHome(s(), "x")).toMatchObject({
      workspaceId: "gone",
      workspace: undefined,
    });
    const close = vi.spyOn(s(), "closeWorkspace");
    expect(s().moveTerminalTabToTile(TEAM, "x", CELL)).toBe(true);
    await settle();
    expect(close).not.toHaveBeenCalled();
    expect(terminalHost().contains("x")).toBe(true);
    expect(selectTerminalPlace(s(), "x")).toBe("tile");
    expect(cellOf(CELL).keys).toEqual([CELL, "x"]);
    expect(s().workspaces[TEAM].map((w) => w.id)).toEqual(["w2"]);
  });

  it("a tag call that fails gives the tab back to its strip and takes it off the tile", async () => {
    seed({ w1: ["a", "b"] });
    vi.spyOn(host, "terminalSetTags").mockRejectedValueOnce(new Error("host gone"));
    expect(s().moveTerminalTabToTile(TEAM, "a", CELL)).toBe(true);
    await settle();
    expect(strip("w1")).toEqual(["a", "b"]);
    expect(selectTerminalPlace(s(), "a")).toBe("cli-workspace");
    expect(cellOf(CELL).keys).toEqual([CELL]);
    // Not busy any more: a second try moves it.
    expect(s().moveTerminalTabToTile(TEAM, "a", CELL)).toBe(true);
  });

  it("a failed move of a workspace's only tab reopens the workspace it minimized", async () => {
    seed({ w1: ["a"], w2: ["c"] });
    vi.spyOn(host, "terminalSetTags").mockRejectedValueOnce(new Error("host gone"));
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    expect(s().workspaces[TEAM].map((w) => w.id)).toContain("w1");
    expect(s().softClosedWorkspaces[TEAM]?.w1).toBeUndefined();
    expect(strip("w1")).toEqual(["a"]);
    expect(cellOf(CELL).keys).toEqual([CELL]);
  });

  it("moves only into a tile of the team's tree on screen, or a new tile of its own key", () => {
    seed({ w1: ["a", "b", "c"] });
    expect(s().moveTerminalTabToTile(TEAM, "a", "elsewhere")).toBe(false);
    expect(cellOf("elsewhere").keys).toEqual(["elsewhere"]);
    expect(s().moveTerminalTabToTile(TEAM, "b", "b")).toBe(true);
    expect(cellOf("b").keys).toEqual(["b"]);
  });

  it("a tab placed in one team's cell is no tab of another team's cell of that id", () => {
    seed({ w1: ["a", "b"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    expect(cellOf(CELL).keys).toEqual([CELL, "a"]);
    expect(cellOf(CELL, "acme:other").keys).toEqual([CELL]);
  });

  it("refuses while the team view covers the tiles and changes nothing", () => {
    seed({ w1: ["a", "b"] });
    __setHostDrawsWorkspaceLeavesForTest(false);
    const setTags = vi.spyOn(host, "terminalSetTags");
    expect(s().moveTerminalTabToTile(TEAM, "a", CELL)).toBe(false);
    expect(setTags).not.toHaveBeenCalled();
    expect(strip("w1")).toEqual(["a", "b"]);
    expect(cellOf(CELL).keys).toEqual([CELL]);
  });

  it("is refused outside the main window until terminals move across windows", () => {
    seed({ w1: ["a", "b"] });
    win.main = false;
    expect(s().moveTerminalTabToTile(TEAM, "a", CELL)).toBe(false);
    expect(cellOf(CELL).keys).toEqual([CELL]);
    expect(strip("w1")).toEqual(["a", "b"]);
  });

  it("a hide waits on a move: the moving tab is not hidden, nor counted on its strip", () => {
    seed({ w1: ["a", "b"] });
    const setTags = vi.spyOn(host, "terminalSetTags");
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    expect(s().hideTerminalTab(TEAM, "a", "w1")).toBe(false);
    // With `a` on its way into a tile, `b` is its strip's only tab.
    expect(s().hideTerminalTab(TEAM, "b", "w1")).toBe(false);
    expect(setTags).toHaveBeenCalledTimes(1);
  });
});

describe("a tiled tab stays a running tab", () => {
  it("is in the running index, and selectTabBySessionId finds it", async () => {
    seed({ w1: ["a", "b"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    expect(running("w1")).toEqual(["b", "a"]);
    expect(selectTabBySessionId(s(), "a")?.id).toBe("a");
    expect(selectSessionHome(s(), "a")).toMatchObject({ workspaceId: "w1", minimized: false });
  });

  it("keeps its display: the display GC still counts it, home open or minimized", async () => {
    seed({ w1: ["a", "b"], w2: ["c"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    expect(tabbedSessionIds(s())).toContain("a");
    s().closeWorkspace(TEAM, "w1");
    await settle();
    expect(tabbedSessionIds(s())).toContain("a");
  });

  it("with tiles off it is a Hidden tab of its home, its tag kept", async () => {
    seed({ w1: ["a", "b"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    s().applyLayout({ kind: "tiles", on: false });
    expect(tray("w1")).toEqual(["a"]);
    expect(tagsOf("a")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("with tiles off, restored from the tray, it is no tile's: tiles on again keep it on the strip", async () => {
    seed({ w1: ["a", "b"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    s().applyLayout({ kind: "tiles", on: false });
    s().restoreHiddenTerminalTab(TEAM, "w1", "a");
    await settle();
    expect(tagsOf("a")).toEqual({});
    expect(strip("w1")).toContain("a");
    s().applyLayout({ kind: "tiles", on: true });
    expect(strip("w1")).toContain("a");
    expect(selectTerminalPlace(s(), "a")).toBe("cli-workspace");
  });
});

describe("a home's close never kills a tile's PTY", () => {
  it("closeWorkspace with End kills the strip and tray, not the tiled tab", async () => {
    seed({
      w1: ["a", "b", { session: "h", placement: "background", tags: { [USER_HIDDEN_TAG]: "tab" } }],
      w2: ["c"],
    });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    s().closeWorkspace(TEAM, "w1", { killTerminals: true });
    await settle();
    expect(terminalHost().contains("b")).toBe(false);
    expect(terminalHost().contains("h")).toBe(false);
    expect(terminalHost().contains("a")).toBe(true);
  });

  it("killTerminalsForSoftClosedWorkspace kills its tabs, not the tiled one", async () => {
    seed({ w1: ["a", "b"], w2: ["c"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    s().closeWorkspace(TEAM, "w1");
    await settle();
    expect(s().softClosedWorkspaces[TEAM]?.w1).toBeDefined();
    s().killTerminalsForSoftClosedWorkspace(TEAM, "w1");
    await settle();
    expect(terminalHost().contains("b")).toBe(false);
    expect(terminalHost().contains("a")).toBe(true);
  });

  it("a minimized home whose only tab is tiled ends without killing it", async () => {
    seed({ w1: ["a"], w2: ["c"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    s().killTerminalsForSoftClosedWorkspace(TEAM, "w1");
    await settle();
    expect(terminalHost().contains("a")).toBe(true);
    // Still a tile's, with its home's id and no record: its body shows it without one.
    expect(selectTerminalPlace(s(), "a")).toBe("tile");
    expect(selectSessionHome(s(), "a")).toMatchObject({ workspaceId: "w1", workspace: undefined });
  });
});

describe("a tiled tab whose tile a satellite holds keeps its home rules", () => {
  let stopFeed: () => void = () => {};
  /** The tab moves into a tile of `main`, then its tile into a satellite's window: `main`'s
   *  cells let it go, and the owner map names the satellite. */
  async function intoSatellite(session: string) {
    s().moveTerminalTabToTile(TEAM, session, CELL);
    await settle();
    useTileCellTabs.setState({ byTeam: {} });
    applyOwnerMap({ [canonicalItemKey({ kind: "tile", team: TEAM, id: session })]: "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
  }
  beforeEach(() => {
    useViewerStore.setState({ stateLoaded: true });
    applyOwnerMap({});
    stopFeed = feedTileKeysFromOwnerMap();
  });
  afterEach(() => {
    stopFeed();
    resetOwnerMapForTests();
  });

  it("moving a workspace's only tab minimizes its home, which stays its home", async () => {
    seed({ w1: ["a"], w2: ["c"] });
    await intoSatellite("a");
    expect(s().softClosedWorkspaces[TEAM]?.w1).toBeDefined();
    expect(selectTerminalPlace(s(), "a")).toBe("tile");
    expect(selectSessionHome(s(), "a")).toMatchObject({ workspaceId: "w1", minimized: true });
    expect(tray("w1")).toEqual([]);
  });

  it("closeWorkspace with End kills the strip and tray, not the satellite's tab", async () => {
    seed({ w1: ["a", "b"], w2: ["c"] });
    await intoSatellite("a");
    s().closeWorkspace(TEAM, "w1", { killTerminals: true });
    await settle();
    expect(terminalHost().contains("b")).toBe(false);
    expect(terminalHost().contains("a")).toBe(true);
    expect(tagsOf("a")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("killTerminalsForSoftClosedWorkspace leaves the satellite's tab running", async () => {
    seed({ w1: ["a", "b"], w2: ["c"] });
    await intoSatellite("a");
    s().closeWorkspace(TEAM, "w1");
    await settle();
    s().killTerminalsForSoftClosedWorkspace(TEAM, "w1");
    await settle();
    expect(terminalHost().contains("b")).toBe(false);
    expect(terminalHost().contains("a")).toBe(true);
    expect(selectTerminalPlace(s(), "a")).toBe("tile");
  });
});

describe("selectTerminalPlace", () => {
  const agentKey = "agent:acme:default/dev";
  const sessionOf = (key: string) => (key === agentKey ? "a" : null);

  it("a shell key: cli-workspace on a strip or in a tray, tile once moved, null when gone", async () => {
    seed({
      w1: ["a", "b", { session: "h", placement: "background", tags: { [USER_HIDDEN_TAG]: "tab" } }],
    });
    expect(selectTerminalPlace(s(), "a")).toBe("cli-workspace");
    expect(selectTerminalPlace(s(), "h")).toBe("cli-workspace");
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    expect(selectTerminalPlace(s(), "a")).toBe("tile");
    expect(selectTerminalPlace(s(), "nope")).toBeNull();
  });

  it("an agent key resolves through its session, and is null without one", async () => {
    seed({ w1: ["a", "b"] });
    expect(selectTerminalPlace(s(), agentKey, sessionOf)).toBe("cli-workspace");
    expect(selectTerminalPlace(s(), agentKey)).toBeNull();
    expect(selectTerminalPlace(s(), "agent:acme:default/other", sessionOf)).toBeNull();
    s().moveTerminalTabToTile(TEAM, "a", CELL, agentKey);
    await settle();
    expect(selectTerminalPlace(s(), agentKey, sessionOf)).toBe("tile");
  });

  it("a key of no terminal kind is null", () => {
    seed({ w1: ["a"] });
    expect(selectTerminalPlace(s(), "notes:scratch")).toBeNull();
    expect(selectTerminalPlace(s(), "generic:w1")).toBeNull();
  });
});
