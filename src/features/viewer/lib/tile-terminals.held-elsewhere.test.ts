// SPDX-License-Identifier: MIT
/**
 * A terminal a satellite's tile holds is held in `main` too: the owner map's satellite tile keys
 * feed the orphan reconcile, which waits for the map's first read, and a terminal `main` is
 * moving out stays held from its let-go until the map names the new owner or the move aborts.
 * Real store over the test terminal host.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";
import {
  selectHiddenTerminalTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import { __setHostDrawsWorkspaceLeavesForTest } from "@/shared/tiling/terminal-tile-window";
import { canonicalItemKey, type ItemKey } from "@/shared/windows/item-key";
import { tileHandOffSide } from "@/shared/windows/hand-off-tile";
import { applyOwnerMap, pullMainSlice, resetOwnerMapForTests } from "@/shared/windows/owner-map";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
  type SeedTab,
} from "@/test/terminal-layout-harness";

import {
  feedTileKeysFromOwnerMap,
  movingTileKeys,
  reconcileTiledTerminals,
} from "./tile-terminals";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  terminalDetachView: vi.fn().mockResolvedValue(undefined),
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
const OTHER = "acme:other";
const CELL = "leaf-1";
const AGENT = "agent:acme:default/dev";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const settle = () => new Promise((r) => setTimeout(r));
const s = () => useViewerStore.getState();
const TREE = { kind: "leaf", id: CELL };

const tiled = (session: string, home: string): SeedTab => ({
  session,
  placement: "background",
  tags: { [TILE_TAG]: home },
});

function seed(team: string, tabs: Record<string, SeedTab[]>) {
  const workspaces = Object.keys(tabs).map(ws);
  useViewerStore.setState((st) => ({
    workspaces: { ...st.workspaces, [team]: workspaces },
    activeWorkspace: { ...st.activeWorkspace, [team]: workspaces[0]?.id ?? "" },
    softClosedWorkspaces: { ...st.softClosedWorkspaces, [team]: {} },
    aiStatusBySession: {},
    foregroundLayout: {
      ...st.foregroundLayout,
      [team]: { preset: "custom", root: TREE },
    } as never,
    foregroundLayoutByRail: {},
    stateLoaded: true,
  }));
  for (const [w, list] of Object.entries(tabs)) seedTerminalTabs(team, w, list);
  refetchTestLayout();
}

const tray = (team: string, w: string) => selectHiddenTerminalTabs(s(), team, w).map((t) => t.id);
const tileKey = (id: string, team = TEAM): ItemKey => ({ kind: "tile", team, id });
/** The owner map `main` reads: each tile id to the satellite holding it. */
const owners = (held: Record<string, string>, team = TEAM) =>
  applyOwnerMap(
    Object.fromEntries(
      Object.entries(held).map(([id, label]) => [canonicalItemKey(tileKey(id, team)), label]),
    ),
  );
const agentRow = (sessionId: string, handle = "_worker/acme/default/dev"): SessionListRow =>
  ({
    handle,
    displayName: "dev",
    state: "running",
    sessionId,
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
  }) as SessionListRow;
const holdInCell = (...keys: string[]) =>
  useTileCellTabs.setState({
    byTeam: { [TEAM]: new Map([[CELL, { keys: [CELL, ...keys], active: CELL }]]) },
  });

let stopFeed: (() => void) | null = null;
const feed = () => (stopFeed = feedTileKeysFromOwnerMap());

beforeEach(() => {
  win.main = true;
  __setHostDrawsWorkspaceLeavesForTest(true);
  useTileCellTabs.setState({ byTeam: {} });
  s().applyLayout({ kind: "tiles", on: true });
  // Read, and empty: main owns every key.
  applyOwnerMap({});
});

afterEach(() => {
  stopFeed?.();
  stopFeed = null;
  movingTileKeys.clear();
  resetOwnerMapForTests();
  __setHostDrawsWorkspaceLeavesForTest(false);
  vi.restoreAllMocks();
});

describe("the owner map feeds the keys satellites hold", () => {
  it("a satellite's shell key is held, then replaced and cleared with the map", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1"), tiled("u", "w1")] });
    feed();
    owners({ t: "sat-1", u: "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
    owners({ t: "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["u"]);
    owners({});
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["u", "t"]);
  });

  it("a satellite that closes forgets every key it held", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    owners({ t: "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
    // Its slice is gone: the map no longer names the label at all.
    applyOwnerMap({ [canonicalItemKey(tileKey("doc:acme:default/a.md"))]: "sat-2" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["t"]);
  });

  it("a satellite's agent key holds the session its handle runs", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    owners({ [AGENT]: "sat-1" });
    reconcileTiledTerminals(null);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
    reconcileTiledTerminals([agentRow("other")]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["t"]);
  });

  it("a doc key and a workspace id in a satellite's set hold nothing", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    owners({ "doc:acme:default/t": "sat-1", "generic:t": "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["t"]);
  });

  it("another team's satellite agent key leaves this team's terminal unheld", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    owners({ "agent:acme:other/dev": "sat-1" }, OTHER);
    // Unread, the other team's agent key waits on its own team only.
    reconcileTiledTerminals(null);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["t"]);
  });

  it("another team's satellite agent key holds that team's session only", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    seed(OTHER, { o1: ["b", tiled("x", "o1")] });
    feed();
    owners({ "agent:acme:other/dev": "sat-1" }, OTHER);
    reconcileTiledTerminals([agentRow("x", "_worker/acme/other/dev")]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["t"]);
    expect(tray(OTHER, "o1")).toEqual([]);
  });

  it("a key no window holds returns once", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    owners({ other: "sat-1" });
    const source = await import("@/test/terminal-layout-source-mock");
    const setTags = vi.spyOn(source.terminalLayoutSourceMock, "terminalSetTags");
    reconcileTiledTerminals([]);
    reconcileTiledTerminals([]);
    await settle();
    reconcileTiledTerminals([]);
    await settle();
    expect(setTags).toHaveBeenCalledTimes(1);
    expect(tray(TEAM, "w1")).toEqual(["t"]);
  });

  it("with the feed off, a key a satellite holds returns to its tray", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    owners({ t: "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["t"]);
  });

  it("stopping the feed forgets the keys and hears no later map", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    owners({ t: "sat-1" });
    stopFeed?.();
    stopFeed = null;
    owners({ t: "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["t"]);
  });
});

describe("the owner map's first read", () => {
  it("before it nothing returns; once its slice applies, a satellite's key is held", async () => {
    resetOwnerMapForTests();
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    reconcileTiledTerminals([]);
    await settle();
    expect(terminalHost().reply().mode).toBe("live");
    expect(tray(TEAM, "w1")).toEqual([]);
    owners({ t: "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
  });

  it("a tree change that lands before the map is read returns nothing", async () => {
    resetOwnerMapForTests();
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    holdInCell("t");
    reconcileTiledTerminals([]);
    useTileCellTabs.setState({ byTeam: {} });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
    owners({ t: "sat-1" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
  });

  it("a failed pull lets the reconcile run: with no registry main owns all", async () => {
    resetOwnerMapForTests();
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    await pullMainSlice(async () => {
      throw new Error("not in the app");
    });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual(["t"]);
  });
});

describe("a terminal main moves out: hold first, release last", () => {
  const side = () => tileHandOffSide();

  it("is held from the let-go until the map names its new owner", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    holdInCell("t");
    const tile = side();
    expect(tile.letGo(tileKey("t"), undefined, "push")).toBe(true);
    // Main shows another group meanwhile: only the move holds it.
    useTileCellTabs.setState({ byTeam: {} });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
    // The commit's slice names the satellite in the same update that ends main's hold.
    owners({ t: "sat-1" });
    expect(movingTileKeys.has("t")).toBe(false);
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
  });

  it("an aborted move is held by main's tile again, with no return", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    holdInCell("t");
    const tile = side();
    tile.letGo(tileKey("t"), undefined, "push");
    reconcileTiledTerminals([]);
    tile.takeBack(tileKey("t"), undefined);
    expect(movingTileKeys.has("t")).toBe(false);
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
  });

  it("an agent key moving out holds the session its handle runs", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    side().letGo(tileKey(AGENT), undefined, "push");
    reconcileTiledTerminals([agentRow("t")]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
  });

  it("a satellite's let-go and a non-terminal tile's add no hold", () => {
    side().letGo(tileKey("doc:acme:default/a.md"), undefined, "push");
    win.main = false;
    side().letGo(tileKey("t"), undefined, "push");
    expect(movingTileKeys.size).toBe(0);
  });

  it("a satellite-to-satellite move swaps the label in one update: never unheld", async () => {
    seed(TEAM, { w1: ["a", tiled("t", "w1")] });
    feed();
    owners({ t: "sat-1" });
    owners({ t: "sat-2" });
    reconcileTiledTerminals([]);
    await settle();
    expect(tray(TEAM, "w1")).toEqual([]);
  });
});
