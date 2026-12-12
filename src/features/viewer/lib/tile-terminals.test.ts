// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";
import {
  selectForegroundTileRoot,
  selectHiddenTerminalTabs,
  selectWorkspaceTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import {
  cellsOfTeam,
  restoredShellKeys,
  restoredTerminalKeys,
  useTileCellTabs,
} from "@/shared/stores/tile-cell-tabs";
import { useOrgStore } from "@/shared/stores/org-store";
import { TILE_TAG, USER_HIDDEN_TAG } from "@/shared/lib/terminal-layout-projection";
import { LIVE_ELSEWHERE_REASON } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import {
  __setHostDrawsWorkspaceLeavesForTest,
  TERMINAL_TILE_COVERED_REASON,
  TERMINAL_TILE_SATELLITE_REASON,
} from "@/shared/tiling/terminal-tile-window";
import { applyOwnerMap, resetOwnerMapForTests } from "@/shared/windows/owner-map";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
  type SeedTab,
} from "@/test/terminal-layout-harness";

import {
  openTerminalInTile,
  orphanedTiledTerminals,
  heldTileKeys,
  reconcileTiledTerminals,
  setTileKeysHeldElsewhere,
} from "./tile-terminals";

/**
 * No terminal is ever live with nothing on screen to show and end it: a tiled terminal no tile
 * holds goes back to its home's tray. Real store over the test terminal host.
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
const client = vi.hoisted(() => ({ saveLayout: vi.fn(), hydrating: false }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: client.saveLayout,
  layoutsHydrating: () => client.hydrating,
}));
const win = vi.hoisted(() => ({ main: true }));
vi.mock("@/shared/lib/current-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => win.main,
}));

installTerminalLayoutHarness();

const TEAM = "acme:default";
const CELL = "leaf-1";
const AGENT = "agent:acme:default/dev";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const settle = () => new Promise((r) => setTimeout(r));
const s = () => useViewerStore.getState();
/** The team's tree on screen: the tiles a terminal moves into. */
const TREE = {
  kind: "split",
  axis: "row",
  sizes: [50, 50],
  children: [
    { kind: "leaf", id: CELL },
    { kind: "leaf", id: "leaf-2" },
  ],
};
/** `cell`'s tabs in the team's cells. */
const cellOf = (cell: string) => tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM), cell);
const tiled = (home: string): SeedTab => ({
  session: "t",
  placement: "background",
  tags: { [TILE_TAG]: home },
});

function seed(tabs: Record<string, SeedTab[]>) {
  const workspaces = Object.keys(tabs).map(ws);
  useViewerStore.setState({
    workspaces: { [TEAM]: workspaces },
    activeWorkspace: { [TEAM]: workspaces[0]?.id ?? "" },
    softClosedWorkspaces: { [TEAM]: {} },
    aiStatusBySession: {},
    foregroundLayout: { [TEAM]: { preset: "custom", root: TREE } } as never,
    foregroundLayoutByRail: {},
    stateLoaded: true,
  });
  for (const [w, list] of Object.entries(tabs)) seedTerminalTabs(TEAM, w, list);
  refetchTestLayout();
}

function tagsOf(session: string) {
  const reply = terminalHost().reply();
  if (reply.mode !== "live") return undefined;
  for (const layout of Object.values(reply.snapshot.workspaces)) {
    const found = layout.tabs.find((t) => t.session === session);
    if (found) return found.tags;
  }
  return undefined;
}

const strip = (w: string) => selectWorkspaceTabs(s(), TEAM, w).map((t) => t.id);
const tray = (w: string) => selectHiddenTerminalTabs(s(), TEAM, w).map((t) => t.id);
const holdInCell = (...keys: string[]) =>
  useTileCellTabs.setState({
    byTeam: { [TEAM]: new Map([[CELL, { keys: [CELL, ...keys], active: CELL }]]) },
  });
const agentRow = (sessionId: string): SessionListRow =>
  ({
    handle: "_worker/acme/default/dev",
    displayName: "dev",
    state: "running",
    sessionId,
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
  }) as SessionListRow;

beforeEach(() => {
  win.main = true;
  __setHostDrawsWorkspaceLeavesForTest(true);
  useTileCellTabs.setState({ byTeam: {} });
  s().applyLayout({ kind: "tiles", on: true });
  // Read, and empty: main owns every key.
  applyOwnerMap({});
});

afterEach(() => {
  resetOwnerMapForTests();
  __setHostDrawsWorkspaceLeavesForTest(false);
  setTileKeysHeldElsewhere("satellite-1", new Set());
  vi.restoreAllMocks();
});

describe("the orphan reconcile", () => {
  it("after a crash (a tagged entry hydrates with no tile) returns it to its home's tray", async () => {
    seed({ w1: ["a", tiled("w1")] });
    expect(strip("w1")).toEqual(["a"]);
    expect(tray("w1")).toEqual([]);
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
    expect(tagsOf("t")).toEqual({ [USER_HIDDEN_TAG]: "tab" });
    expect(terminalHost().contains("t")).toBe(true);
  });

  it("waits for the group files: while a launch reads them nothing is an orphan", async () => {
    seed({ w1: ["a", tiled("w1")] });
    client.hydrating = true;
    try {
      reconcileTiledTerminals([]);
      await settle();
      expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
    } finally {
      client.hydrating = false;
    }
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
  });

  it("waits for the saved trees: before they load nothing is an orphan", async () => {
    seed({ w1: ["a", tiled("w1")] });
    useViewerStore.setState({ stateLoaded: false });
    reconcileTiledTerminals([]);
    await settle();
    expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("leaves a terminal a cell's tabs hold", async () => {
    seed({ w1: ["a", tiled("w1")] });
    holdInCell("t");
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual([]);
    expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("a cell's tab counts only while its cell is a tile of its team's trees", async () => {
    seed({ w1: ["a", tiled("w1")] });
    // Another team's cell of the same id, and a cell no tree of the team has, hold nothing.
    useTileCellTabs.setState({
      byTeam: {
        "acme:other": new Map([[CELL, { keys: [CELL, "t"], active: "t" }]]),
        [TEAM]: new Map([["gone-leaf", { keys: ["gone-leaf", "t"], active: "t" }]]),
      },
    });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
  });

  it("leaves a terminal that is a tree's own leaf", async () => {
    seed({ w1: ["a", tiled("w1")] });
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: { preset: "custom", root: { kind: "leaf", id: "t" } },
      } as never,
    });
    reconcileTiledTerminals([]);
    await settle();
    expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("a tree replaced without a close: the tile is gone, so the terminal returns", async () => {
    seed({ w1: ["a", tiled("w1")] });
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: { preset: "custom", root: { kind: "leaf", id: "t" } } } as never,
    });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual([]);
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: { preset: "custom", root: { kind: "leaf", id: "w1" } } } as never,
    });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
  });

  it("leaves a terminal another window's tile holds", async () => {
    seed({ w1: ["a", tiled("w1")] });
    setTileKeysHeldElsewhere("satellite-1", new Set(["t"]));
    reconcileTiledTerminals([]);
    await settle();
    expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("with tiles off does nothing: the entry reads as a Hidden tab, its tag kept", async () => {
    seed({ w1: ["a", tiled("w1")] });
    s().applyLayout({ kind: "tiles", on: false });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
    expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("reopens a minimized home first, then lists the terminal in its tray", async () => {
    seed({ w1: ["a"], w2: ["c"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    expect(s().softClosedWorkspaces[TEAM]?.w1).toBeDefined();
    useTileCellTabs.setState({ byTeam: {} });
    reconcileTiledTerminals([]);
    await settle();
    expect(s().softClosedWorkspaces[TEAM]?.w1).toBeUndefined();
    expect(s().workspaces[TEAM].map((w) => w.id)).toContain("w1");
    expect(tray("w1")).toEqual(["a"]);
  });

  it("a home that is gone hands the terminal to the team's active workspace", async () => {
    seed({ w1: ["a", tiled("w1")], w2: ["c"] });
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w2")] },
      activeWorkspace: { [TEAM]: "w2" },
    });
    reconcileTiledTerminals([]);
    await settle();
    expect(strip("w2")).toContain("t");
    expect(tagsOf("t")).toEqual({ [USER_HIDDEN_TAG]: "tab" });
  });

  it("waits while an agent key of its team is held and the session list is not read", async () => {
    seed({ w1: ["a", tiled("w1")] });
    holdInCell(AGENT);
    expect(
      orphanedTiledTerminals(s(), heldTileKeys(s(), useTileCellTabs.getState().byTeam), null),
    ).toEqual([]);
    reconcileTiledTerminals(null);
    await settle();
    expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("an unread session list holds back only the terminals an agent key could name", async () => {
    seed({ w1: ["a", tiled("w1")] });
    // Another team's agent, here and in that team's own tree, can't name this team's session.
    holdInCell("agent:acme:other/dev");
    useViewerStore.setState({
      foregroundLayout: {
        ...s().foregroundLayout,
        "acme:other": { preset: "custom", root: { kind: "leaf", id: "agent:acme:other/dev" } },
      } as never,
    });
    reconcileTiledTerminals(null);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
  });

  it("a key held only by another team's tile does not hold this team's terminal", async () => {
    seed({ w1: ["a", tiled("w1")] });
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: { preset: "custom", root: TREE },
        "acme:other": { preset: "custom", root: { kind: "leaf", id: "t" } },
      } as never,
    });
    useTileCellTabs.setState({
      byTeam: { "acme:other": new Map([["t", { keys: ["t"], active: "t" }]]) },
    });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
  });

  it("an agent key holds the session its handle runs, and only that one", async () => {
    seed({ w1: ["a", tiled("w1")] });
    holdInCell(AGENT);
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
    reconcileTiledTerminals([agentRow("other")]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
  });

  it("returns each orphan once while its return is in flight", async () => {
    seed({ w1: ["a", tiled("w1")] });
    const source = await import("@/test/terminal-layout-source-mock");
    const setTags = vi.spyOn(source.terminalLayoutSourceMock, "terminalSetTags");
    reconcileTiledTerminals([]);
    reconcileTiledTerminals([]);
    await settle();
    expect(setTags).toHaveBeenCalledTimes(1);
  });
});

describe("openTerminalInTile", () => {
  it("moves a CLI-workspace shell into the cell, the same PTY", async () => {
    seed({ w1: ["a", "b"] });
    const result = openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: CELL }, []);
    expect(result).toEqual({ status: "opened", key: "a" });
    await settle();
    expect(strip("w1")).toEqual(["b"]);
    expect(cellOf(CELL).keys).toEqual([CELL, "a"]);
    expect(terminalHost().contains("a")).toBe(true);
  });

  it("a second open while it is live in a tile is refused; in the tile's own cells it focuses", async () => {
    seed({ w1: ["a", "b"] });
    openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: CELL }, []);
    await settle();
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: "leaf-2" }, [])).toEqual(
      { status: "focused", key: "a", cell: CELL },
    );
    useTileCellTabs.setState({ byTeam: {} });
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: "leaf-2" }, [])).toEqual(
      { status: "refused", reason: LIVE_ELSEWHERE_REASON },
    );
  });

  it("a second open from another team, or for a tile not on screen, is refused", async () => {
    seed({ w1: ["a", "b"] });
    openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: CELL }, []);
    await settle();
    const refused = { status: "refused", reason: LIVE_ELSEWHERE_REASON };
    useViewerStore.setState({
      foregroundLayout: {
        ...s().foregroundLayout,
        "acme:other": { preset: "custom", root: TREE },
      } as never,
    });
    expect(
      openTerminalInTile("acme:other", { kind: "shell", tabId: "a" }, { cell: CELL }, []),
    ).toEqual(refused);
    // The team's tree on screen no longer has the cell holding it (another rail's, say).
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: { preset: "custom", root: { kind: "leaf", id: "leaf-2" } },
      } as never,
    });
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: "leaf-2" }, [])).toEqual(
      refused,
    );
  });

  it("refuses while the team view covers the tiles, with its reason, and moves nothing", () => {
    seed({ w1: ["a", "b"] });
    __setHostDrawsWorkspaceLeavesForTest(false);
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: CELL }, [])).toEqual({
      status: "refused",
      reason: TERMINAL_TILE_COVERED_REASON,
    });
    expect(strip("w1")).toEqual(["a", "b"]);
    expect(cellOf(CELL).keys).toEqual([CELL]);
  });

  it("is refused outside the main window, with its reason, and moves nothing", () => {
    seed({ w1: ["a", "b"] });
    win.main = false;
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: CELL }, [])).toEqual({
      status: "refused",
      reason: TERMINAL_TILE_SATELLITE_REASON,
    });
    expect(strip("w1")).toEqual(["a", "b"]);
    expect(cellOf(CELL).keys).toEqual([CELL]);
  });

  it("an agent ref moves its running session under its agent key", async () => {
    seed({ w1: ["a", "b"] });
    const ref = { kind: "agent", org: "acme", team: "default", name: "dev" };
    expect(openTerminalInTile(TEAM, ref, { cell: CELL }, [agentRow("a")])).toEqual({
      status: "opened",
      key: AGENT,
    });
    await settle();
    expect(cellOf(CELL).keys).toContain(AGENT);
    expect(strip("w1")).toEqual(["b"]);
  });

  it("refuses a terminal that is not running, and a ref that is not a terminal", () => {
    seed({ w1: ["a"] });
    expect(
      openTerminalInTile(TEAM, { kind: "shell", tabId: "gone" }, { cell: CELL }, []).status,
    ).toBe("refused");
    expect(openTerminalInTile(TEAM, { kind: "notes" }, { cell: CELL }, []).status).toBe("refused");
    expect(
      openTerminalInTile(TEAM, { kind: "workspace", id: "w1" }, { cell: CELL }, []).status,
    ).toBe("refused");
  });

  it("a new tile beside a leaf places the key as its own leaf", async () => {
    seed({ w1: ["a", "b"], w2: ["c"] });
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: {
            kind: "split",
            axis: "row",
            children: [
              { kind: "leaf", id: "w1" },
              { kind: "leaf", id: "w2" },
            ],
            sizes: [50, 50],
          },
        },
      } as never,
    });
    const result = openTerminalInTile(
      TEAM,
      { kind: "shell", tabId: "a" },
      { beside: "w2", axis: "row", side: "after" },
      [],
    );
    expect(result).toEqual({ status: "opened", key: "a" });
    await settle();
    expect(strip("w1")).toEqual(["b"]);
    reconcileTiledTerminals([]);
    await settle();
    expect(tagsOf("a")).toEqual({ [TILE_TAG]: "w1" }); // A second open finds the tile the key is: its own leaf, which holds it as its one tab.
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, { cell: "w2" }, [])).toEqual({
      status: "focused",
      key: "a",
      cell: "a",
    });
  });

  it("a second terminal tile keeps the first, and the saved tree keeps both", async () => {
    seed({ w1: ["a", "b", "c"], w2: ["d"] });
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: {
            kind: "split",
            axis: "row",
            children: [
              { kind: "leaf", id: "w1" },
              { kind: "leaf", id: "w2" },
            ],
            sizes: [50, 50],
          },
        },
      } as never,
    });
    const beside = { beside: "w2", axis: "row", side: "after" } as const;
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, beside, []).status).toBe(
      "opened",
    );
    await settle();
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "b" }, beside, []).status).toBe(
      "opened",
    );
    await settle();
    const stored = s().foregroundLayout[TEAM]?.root ?? null;
    expect(leafWorkspaceIds(stored)).toEqual(["w1", "w2", "b", "a"]);
    const saved = client.saveLayout.mock.calls.at(-1)?.[1] as MosaicNode | null;
    expect(leafWorkspaceIds(saved)).toEqual(["w1", "w2", "b", "a"]);
    // Both stay held: neither returns to its tray.
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual([]);
    expect(strip("w1")).toEqual(["c"]);
  });

  it("a workspace's only terminal, on its own workspace's edge, gets its tile there", async () => {
    seed({ w1: ["a"], w2: ["c"] });
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: {
            kind: "split",
            axis: "row",
            children: [
              { kind: "leaf", id: "w1" },
              { kind: "leaf", id: "w2" },
            ],
            sizes: [50, 50],
          },
        },
      } as never,
    });
    const result = openTerminalInTile(
      TEAM,
      { kind: "shell", tabId: "a" },
      { beside: "w1", axis: "row", side: "after" },
      [],
    );
    expect(result).toEqual({ status: "opened", key: "a" });
    await settle();
    // Its workspace is minimized, still its home, and its tile is where it was dropped.
    expect(s().softClosedWorkspaces[TEAM]?.w1).toBeTruthy();
    expect(leafWorkspaceIds(s().foregroundLayout[TEAM]?.root ?? null)).toEqual(["w1", "a", "w2"]);
    expect(leafWorkspaceIds(selectForegroundTileRoot(s(), TEAM))).toEqual(["a", "w2"]);
    expect(tagsOf("a")).toEqual({ [TILE_TAG]: "w1" });
    expect(terminalHost().contains("a")).toBe(true);
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual([]);
  });

  it("a move refused after its tile is placed puts the layout back, preset and all", () => {
    seed({ w1: ["a", "b"], w2: ["c"] });
    // A preset's arrangement, expanded: placing a tile makes it custom and leaves expanded.
    // Both workspaces drawn, so the tile can go beside the second.
    const root = {
      kind: "split",
      axis: "column",
      sizes: [50, 50],
      children: [
        { kind: "leaf", id: "w1" },
        { kind: "leaf", id: "w2" },
      ],
    };
    const layout = { preset: "rows", direction: "column", sizes: [], root };
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: layout } as never,
      cliExpanded: true,
    });
    useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
    vi.spyOn(s(), "moveTerminalTabToTile").mockReturnValueOnce(false);
    const beside = { beside: "w2", axis: "row", side: "after" } as const;
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, beside, [])).toEqual({
      status: "refused",
      reason: "This terminal can't move into a tile.",
    });
    expect(s().foregroundLayout[TEAM]).toEqual(layout);
    expect(s().cliExpanded).toBe(true);
    expect(client.saveLayout.mock.calls.at(-1)?.slice(2, 4)).toEqual([
      { system: "rollback.tileMove" },
      { op: "close", leafId: "a" },
    ]);
    expect(strip("w1")).toEqual(["a", "b"]);
  });

  it("a failed tag call on a new tile removes its leaf, and a retry moves the terminal there", async () => {
    seed({ w1: ["a", "b"], w2: ["c"] });
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: {
            kind: "split",
            axis: "row",
            children: [
              { kind: "leaf", id: "w1" },
              { kind: "leaf", id: "w2" },
            ],
            sizes: [50, 50],
          },
        },
      } as never,
    });
    const source = await import("@/test/terminal-layout-source-mock");
    vi.spyOn(source.terminalLayoutSourceMock, "terminalSetTags").mockRejectedValueOnce(
      new Error("host gone"),
    );
    const beside = { beside: "w2", axis: "row", side: "after" } as const;
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, beside, [])).toEqual({
      status: "opened",
      key: "a",
    });
    await settle();
    // The move did not happen: no blank tile is left, and the tab is still its strip's.
    expect(leafWorkspaceIds(s().foregroundLayout[TEAM]?.root ?? null)).toEqual(["w1", "w2"]);
    // The app takes its own tile back out, as a rollback, not a person's gesture.
    const call = client.saveLayout.mock.calls.at(-1);
    expect(call?.slice(2, 4)).toEqual([
      { system: "rollback.tileMove" },
      { op: "close", leafId: "a" },
    ]);
    // It remembers nothing to reopen.
    expect(call?.[4]).toBeUndefined();
    expect(strip("w1")).toEqual(["a", "b"]);
    // A retry moves it, rather than focusing a blank leaf.
    expect(openTerminalInTile(TEAM, { kind: "shell", tabId: "a" }, beside, [])).toEqual({
      status: "opened",
      key: "a",
    });
    await settle();
    expect(leafWorkspaceIds(s().foregroundLayout[TEAM]?.root ?? null)).toEqual(["w1", "w2", "a"]);
    expect(strip("w1")).toEqual(["b"]);
    expect(tagsOf("a")).toEqual({ [TILE_TAG]: "w1" });
  });
});

describe("a save of what the foreground draws", () => {
  const row = (...ids: string[]): MosaicNode =>
    ({
      kind: "split",
      axis: "row",
      sizes: ids.map(() => 100 / ids.length),
      children: ids.map((id) => ({ kind: "leaf", id })),
    }) as MosaicNode;
  const stored = () => leafWorkspaceIds(s().foregroundLayout[TEAM]?.root ?? null);

  it("keeps the tiles it couldn't draw: a named workspace not open yet, a shell whose session is gone", () => {
    // After a reload a named workspace loads closed and the dead sessions aren't read back: the
    // foreground draws without them, and the first gesture saved that over the layout.
    seed({ w1: ["a"] });
    restoredShellKeys.add("gone");
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: { preset: "custom", root: row("w1", "ws:foreman--home", "gone") },
      },
    } as never);
    expect(leafWorkspaceIds(selectForegroundTileRoot(s(), TEAM))).toEqual(["w1"]);
    s().commitForegroundTileTree(TEAM, row("w1", AGENT), { gesture: "tile.splitRight" });
    expect(stored()).toEqual(expect.arrayContaining(["w1", AGENT, "ws:foreman--home", "gone"]));
    expect(stored()).toHaveLength(4);
    restoredShellKeys.clear();
  });

  it("removes a shell tile it never put back, as a move that rolls back does", () => {
    // A key placed for a move into a new tile, then refused: not a tile a reload hid.
    seed({ w1: ["a"] });
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: { preset: "custom", root: row("w1", "placed") } },
    } as never);
    s().commitForegroundTileTree(TEAM, { kind: "leaf", id: "w1" }, { system: "rollback.tileMove" });
    expect(stored()).toEqual(["w1"]);
  });

  it("removes a tile the person removes, which it drew", () => {
    seed({ w1: ["a"] });
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: { preset: "custom", root: row("w1", AGENT) } },
    } as never);
    s().commitForegroundTileTree(TEAM, { kind: "leaf", id: "w1" }, { gesture: "tile.closeKey" });
    expect(stored()).toEqual(["w1"]);
  });
});

describe("a terminal or agent tab put back at launch", () => {
  afterEach(() => restoredTerminalKeys.clear());

  it("keeps one tab per session: its session-id tab gives way to the agent tab another tile holds", async () => {
    // One agent session saved in two tile groups: under its session id (tiled before its row was
    // listed) in one, under its agent key in the other.
    seed({ w1: ["a", "t"] });
    useTileCellTabs.setState({
      byTeam: {
        [TEAM]: new Map([
          [CELL, { keys: [CELL, "t"], active: "t" }],
          ["leaf-2", { keys: ["leaf-2", AGENT], active: AGENT }],
        ]),
      },
    });
    restoredTerminalKeys.add("t");
    restoredTerminalKeys.add(AGENT);
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    // One tab, the agent's, showing the live session in its tile; nothing ends the session.
    expect(cellOf(CELL).keys).toEqual([CELL]);
    expect(cellOf("leaf-2").keys).toEqual(["leaf-2", AGENT]);
    expect(strip("w1")).toEqual(["a"]);
    expect(tagsOf("t")).toHaveProperty(TILE_TAG);
  });

  it("a session-id tab of an agent no other tile holds takes the agent's key in its place", async () => {
    seed({ w1: ["a", "t"] });
    holdInCell("t");
    restoredTerminalKeys.add("t");
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    expect(cellOf(CELL).keys).toEqual([CELL, AGENT]);
  });

  it("brings its session back into that tile, even after an early reconcile sent it to the tray", async () => {
    seed({ w1: ["a", tiled("w1")] });
    // The reconcile ran before the tabs came back: the session went to the tray.
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
    holdInCell("t");
    restoredTerminalKeys.add("t");
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual([]);
    expect(tagsOf("t")).toMatchObject({ [TILE_TAG]: "w1" });
    expect(cellOf(CELL).keys).toEqual([CELL, "t"]);
    expect(restoredTerminalKeys.has("t")).toBe(false);
  });

  it("waits for the session list before it settles anything", async () => {
    seed({ w1: ["a"] });
    holdInCell("gone");
    restoredTerminalKeys.add("gone");
    reconcileTiledTerminals(null);
    await settle();
    expect(cellOf(CELL).keys).toEqual([CELL, "gone"]);
    expect(restoredTerminalKeys.has("gone")).toBe(true);
  });

  it("closes a shell whose session ended, once the session list is read", async () => {
    seed({ w1: ["a"] });
    holdInCell("gone");
    restoredTerminalKeys.add("gone");
    reconcileTiledTerminals([]);
    await settle();
    expect(cellOf(CELL).keys).toEqual([CELL]);
    expect(restoredTerminalKeys.size).toBe(0);
  });

  it("keeps an agent's tab whose session is not running, to say so with Resume or Launch", async () => {
    seed({ w1: ["a"] });
    holdInCell(AGENT);
    restoredTerminalKeys.add(AGENT);
    reconcileTiledTerminals([]);
    await settle();
    expect(cellOf(CELL).keys).toEqual([CELL, AGENT]);
    expect(restoredTerminalKeys.size).toBe(0);
  });

  it("claims a later session of an agent whose tab was opened on an earlier one, while it is Hidden", async () => {
    // The agent relaunched under a new session, with a Hidden tab: the tile held its key, not it.
    seed({
      w1: ["a", { session: "t", placement: "background", tags: { [USER_HIDDEN_TAG]: "tab" } }],
    });
    holdInCell(AGENT);
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    expect(tray("w1")).toEqual([]);
    expect(tagsOf("t")).toMatchObject({ [TILE_TAG]: "w1" });
    expect(cellOf(CELL).keys).toEqual([CELL, AGENT]);
  });

  it("claims a shell's Hidden tab for the tile holding its key, so the tile never stays blank", async () => {
    seed({
      w1: ["a", { session: "t", placement: "background", tags: { [USER_HIDDEN_TAG]: "tab" } }],
    });
    holdInCell("t");
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual([]);
    expect(tagsOf("t")).toMatchObject({ [TILE_TAG]: "w1" });
    expect(cellOf(CELL).keys).toEqual([CELL, "t"]);
  });

  it("leaves a later session of an agent on its strip: the tile says where it shows", async () => {
    seed({ w1: ["a", "t"] });
    holdInCell(AGENT);
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    expect(strip("w1")).toEqual(["a", "t"]);
    expect(tagsOf("t")).not.toHaveProperty(TILE_TAG);
    expect(cellOf(CELL).keys).toEqual([CELL, AGENT]);
  });

  it("brings an agent's running session back into its tile", async () => {
    seed({ w1: ["a", "t"] });
    holdInCell(AGENT);
    restoredTerminalKeys.add(AGENT);
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    expect(strip("w1")).toEqual(["a"]);
    expect(tagsOf("t")).toMatchObject({ [TILE_TAG]: "w1" });
    expect(restoredTerminalKeys.size).toBe(0);
  });
});
