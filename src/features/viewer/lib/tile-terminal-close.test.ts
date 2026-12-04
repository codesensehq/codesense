// SPDX-License-Identifier: MIT
/**
 * A tile tab's close: a shell's asks first when anything runs in it, then leaves its cell and
 * ends its PTY; an agent's asks nothing and goes back to its home's tray, still running. Real
 * store, close verbs and reconcile over the test terminal host; only the process probe is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import {
  selectHiddenTerminalTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { TILE_TAG, USER_HIDDEN_TAG } from "@/shared/lib/terminal-layout-projection";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { CLOSED, registerBeforeClose } from "@/shared/tiling/tile-before-close";
import { __setHostDrawsWorkspaceLeavesForTest } from "@/shared/tiling/terminal-tile-window";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
  type SeedTab,
} from "@/test/terminal-layout-harness";

const backend = vi.hoisted(() => ({
  running: new Map<string, string>(),
  background: new Map<string, string[]>(),
  probeFails: false,
  killFails: false,
  killed: [] as string[],
  /** Runs as a kill starts, before it ends. */
  duringKill: null as (() => void) | null,
  /** The tile keys a satellite let go. */
  letGo: [] as unknown[],
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  // `main`'s registry drops the key, and pushes the map without it.
  windowCloseItem: vi.fn(async (key: unknown) => {
    backend.letGo.push(key);
    const { applyOwnerMap } = await import("@/shared/windows/owner-map");
    applyOwnerMap({});
    return true;
  }),
  sessionsRunningProcesses: vi.fn(async (ids: string[]) => {
    if (backend.probeFails) throw new Error("ipc down");
    return ids.map((id) => ({
      foreground: backend.running.get(id) ?? null,
      background: backend.background.get(id) ?? [],
    }));
  }),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));
const win = vi.hoisted(() => ({ main: true }));
vi.mock("@/shared/lib/current-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => win.main,
}));

import { confirmEnd, settleEndConfirm, useEndConfirmStore } from "./terminal-close";
import { applyOwnerMap, resetOwnerMapForTests } from "@/shared/windows/owner-map";
import { canonicalItemKey } from "@/shared/windows/item-key";
import {
  endingTileKeys,
  feedTileKeysFromOwnerMap,
  reconcileTiledTerminals,
} from "./tile-terminals";
import { closeTileTab } from "./tile-terminal-close";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const CELL = "leaf-1";
const AGENT = "agent:acme:default/dev";
/** The app's close: it asks through the End dialog. */
const UI = { ask: confirmEnd };
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const settle = () => new Promise((r) => setTimeout(r));
const s = () => useViewerStore.getState();
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [50, 50],
  children: [
    { kind: "leaf", id: CELL },
    { kind: "leaf", id: "leaf-2" },
  ],
};
const tiled = (session: string, home: string): SeedTab => ({
  session,
  name: "build",
  placement: "background",
  tags: { [TILE_TAG]: home },
});

function seed(tabs: Record<string, SeedTab[]>, root: MosaicNode = TREE) {
  const workspaces = Object.keys(tabs).map(ws);
  useViewerStore.setState({
    workspaces: { [TEAM]: workspaces },
    activeWorkspace: { [TEAM]: workspaces[0]?.id ?? "" },
    softClosedWorkspaces: { [TEAM]: {} },
    aiStatusBySession: {},
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
    stateLoaded: true,
  });
  for (const [w, list] of Object.entries(tabs)) seedTerminalTabs(TEAM, w, list);
  refetchTestLayout();
  const host = terminalHost();
  const close = host.closeTab.bind(host);
  vi.spyOn(host, "closeTab").mockImplementation((session, mode) => {
    if (mode === "kill") backend.duringKill?.();
    if (backend.killFails && mode === "kill") throw new Error("kill failed");
    const outcome = close(session, mode);
    if (outcome === "killed") backend.killed.push(session);
    return outcome;
  });
}

const holdInCell = (...keys: string[]) =>
  useTileCellTabs.setState({
    byTeam: { [TEAM]: new Map([[CELL, { keys: [CELL, ...keys], active: keys[0] ?? CELL }]]) },
  });
const cellKeys = (cell = CELL) =>
  tabsOf(cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM), cell).keys;
const tray = (w: string) => selectHiddenTerminalTabs(s(), TEAM, w).map((t) => t.id);
const leaves = () => leafWorkspaceIds(s().foregroundLayout[TEAM]?.root ?? null);
const asked = () => useEndConfirmStore.getState().request;

function tagsOf(session: string) {
  const reply = terminalHost().reply();
  if (reply.mode !== "live") return undefined;
  for (const layout of Object.values(reply.snapshot.workspaces)) {
    const found = layout.tabs.find((t) => t.session === session);
    if (found) return found.tags;
  }
  return undefined;
}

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
  backend.running = new Map();
  backend.background = new Map();
  backend.probeFails = false;
  backend.killFails = false;
  backend.killed = [];
  backend.duringKill = null;
  backend.letGo = [];
  win.main = true;
  // Read, and empty: main owns every key.
  applyOwnerMap({});
  __setHostDrawsWorkspaceLeavesForTest(true);
  useTileCellTabs.setState({ byTeam: {} });
  useInboxSessionsStore.setState({ sessions: [] });
  useEndConfirmStore.setState({ request: null, resolve: null });
  s().applyLayout({ kind: "tiles", on: true });
});

afterEach(() => {
  resetOwnerMapForTests();
  __setHostDrawsWorkspaceLeavesForTest(false);
  vi.restoreAllMocks();
});

describe("a shell tile tab's close (it reads no layout flag: the same in the pane and the bottom slot)", () => {
  it("an idle shell closes with no ask: it leaves its cell and its PTY ends", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toEqual(CLOSED);
    expect(asked()).toBeNull();
    expect(cellKeys()).toEqual([CELL]);
    await settle();
    expect(backend.killed).toEqual(["t"]);
    expect(terminalHost().contains("t")).toBe(false);
    expect(tray("w1")).toEqual([]);
  });

  it("reaches a tiled tab whose home is minimized", async () => {
    seed({ w1: ["a"], w2: ["c"] });
    s().moveTerminalTabToTile(TEAM, "a", CELL);
    await settle();
    expect(s().softClosedWorkspaces[TEAM]?.w1).toBeDefined();
    await expect(closeTileTab(TEAM, CELL, "a", UI)).resolves.toEqual(CLOSED);
    await settle();
    expect(backend.killed).toEqual(["a"]);
    expect(terminalHost().contains("a")).toBe(false);
  });

  it("a foreground job asks first, naming it; End ends it", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    backend.running.set("t", "sleep 100");
    const closing = closeTileTab(TEAM, CELL, "t", UI);
    await vi.waitFor(() => expect(asked()).not.toBeNull());
    expect(asked()?.running).toEqual(["build — sleep 100"]);
    // Nothing changes while it asks.
    expect(cellKeys()).toEqual([CELL, "t"]);
    expect(backend.killed).toEqual([]);
    settleEndConfirm(true);
    await expect(closing).resolves.toEqual(CLOSED);
    await settle();
    expect(cellKeys()).toEqual([CELL]);
    expect(backend.killed).toEqual(["t"]);
  });

  it("a background job asks too, naming it", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    backend.background.set("t", ["npm run dev"]);
    const closing = closeTileTab(TEAM, CELL, "t", UI);
    await vi.waitFor(() => expect(asked()).not.toBeNull());
    expect(asked()?.running).toEqual(["build — npm run dev (background)"]);
    settleEndConfirm(false);
    await expect(closing).resolves.toMatchObject({ closed: false, reason: "cancelled" });
  });

  it("a failed probe reads as running and asks", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    backend.probeFails = true;
    const closing = closeTileTab(TEAM, CELL, "t", UI);
    await vi.waitFor(() => expect(asked()).not.toBeNull());
    expect(asked()?.running).toEqual(["build — an unknown process"]);
    settleEndConfirm(false);
    await expect(closing).resolves.toMatchObject({ closed: false, reason: "cancelled" });
  });

  it("a cancel keeps the tile, its tab and its PTY", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    backend.running.set("t", "sleep 100");
    const closing = closeTileTab(TEAM, CELL, "t", UI);
    await vi.waitFor(() => expect(asked()).not.toBeNull());
    settleEndConfirm(false);
    await expect(closing).resolves.toEqual({
      closed: false,
      reason: "cancelled",
      fix: expect.any(String),
      jobs: ["build — sleep 100"],
    });
    await settle();
    expect(cellKeys()).toEqual([CELL, "t"]);
    expect(leaves()).toEqual([CELL, "leaf-2"]);
    expect(backend.killed).toEqual([]);
    expect(tagsOf("t")).toEqual({ [TILE_TAG]: "w1" });
  });

  it("a rejecting check keeps everything, and the terminal's ask is not shown", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    const off = registerBeforeClose(async () => {
      throw new Error("check failed");
    });
    try {
      await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toMatchObject({
        closed: false,
        reason: "checkFailed",
      });
    } finally {
      off();
    }
    await settle();
    expect(cellKeys()).toEqual([CELL, "t"]);
    expect(backend.killed).toEqual([]);
  });

  it("the reconcile never returns an ending tab to the tray", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    // The reconcile runs as the cell lets the tab go, as the app's does: the kill is in flight,
    // so the tab is an orphan, but an ending one.
    const ending: boolean[] = [];
    const off = useTileCellTabs.subscribe(() => {
      if (cellKeys().includes("t")) return;
      ending.push(endingTileKeys.has("t"));
      reconcileTiledTerminals([]);
    });
    try {
      await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toEqual(CLOSED);
    } finally {
      off();
    }
    expect(ending).toEqual([true]);
    await settle();
    expect(tray("w1")).toEqual([]);
    expect(backend.killed).toEqual(["t"]);
  });

  it("an emptied leaf is pruned from the tree", async () => {
    const own: MosaicNode = {
      kind: "split",
      axis: "row",
      sizes: [50, 50],
      children: [
        { kind: "leaf", id: "w1" },
        { kind: "leaf", id: "t" },
      ],
    };
    seed({ w1: ["a", tiled("t", "w1")] }, own);
    await expect(closeTileTab(TEAM, "t", "t", UI)).resolves.toEqual(CLOSED);
    expect(leaves()).toEqual(["w1"]);
    await settle();
    expect(backend.killed).toEqual(["t"]);
  });

  it("a caller's own leave takes the tab out instead, after the ask, and the shell still ends", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    const leave = vi.fn(() => {
      useTileCellTabs.setState({ byTeam: { [TEAM]: new Map() } });
      return true;
    });
    await expect(closeTileTab(TEAM, CELL, "t", { ...UI, leave })).resolves.toEqual(CLOSED);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(leaves()).toEqual([CELL, "leaf-2"]);
    await settle();
    expect(backend.killed).toEqual(["t"]);
  });

  it("a leave that declines falls back to the close here", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    await expect(closeTileTab(TEAM, CELL, "t", { ...UI, leave: () => false })).resolves.toEqual(
      CLOSED,
    );
    expect(cellKeys()).toEqual([CELL]);
  });

  it("a key of another team's terminal ends nothing", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    await expect(closeTileTab("acme:other", CELL, "t", UI)).resolves.toMatchObject({
      closed: false,
      reason: "notHeld",
    });
    await settle();
    expect(backend.killed).toEqual([]);
  });

  it("resolves closed only once the shell has ended, with endingTileKeys empty", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toEqual(CLOSED);
    expect(backend.killed).toEqual(["t"]);
    expect(terminalHost().contains("t")).toBe(false);
    expect(endingTileKeys.has("t")).toBe(false);
  });

  it("a failed end refuses, and the shell is back in its tray when the close resolves", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    backend.killFails = true;
    await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toEqual({
      closed: false,
      reason: "endFailed",
      fix: expect.stringMatching(/tray/),
    });
    expect(endingTileKeys.has("t")).toBe(false);
    expect(tray("w1")).toEqual(["t"]);
    expect(cellKeys()).toEqual([CELL]);
    expect(terminalHost().contains("t")).toBe(true);
  });

  it("a throw after the tab joined endingTileKeys still empties it", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    vi.spyOn(useTileCellTabs.getState(), "update").mockImplementation(() => {
      throw new Error("cells failed");
    });
    await expect(closeTileTab(TEAM, CELL, "t", UI)).rejects.toThrow("cells failed");
    expect(endingTileKeys.has("t")).toBe(false);
    await settle();
    expect(backend.killed).toEqual([]);
  });
});

describe("a shell tile tab's close with no asker (a verb)", () => {
  it("an idle shell closes with no ask", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    await expect(closeTileTab(TEAM, CELL, "t")).resolves.toEqual(CLOSED);
    await settle();
    expect(backend.killed).toEqual(["t"]);
  });

  it("a running job refuses, naming the job and the fix, and opens no dialog", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    backend.running.set("t", "sleep 100");
    await expect(closeTileTab(TEAM, CELL, "t")).resolves.toEqual({
      closed: false,
      reason: "runningJob",
      jobs: ["build — sleep 100"],
      fix: "Pass {confirm:true} to end it.",
    });
    expect(asked()).toBeNull();
    await settle();
    expect(cellKeys()).toEqual([CELL, "t"]);
    expect(backend.killed).toEqual([]);
  });

  it("confirm skips the ask and ends the job", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    backend.running.set("t", "sleep 100");
    await expect(closeTileTab(TEAM, CELL, "t", { confirm: true })).resolves.toEqual(CLOSED);
    expect(asked()).toBeNull();
    await settle();
    expect(cellKeys()).toEqual([CELL]);
    expect(backend.killed).toEqual(["t"]);
  });

  it("a failed probe refuses even with confirm: nothing ends", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    backend.probeFails = true;
    for (const opts of [{}, { confirm: true }]) {
      await expect(closeTileTab(TEAM, CELL, "t", opts)).resolves.toMatchObject({
        closed: false,
        reason: "probeFailed",
        jobs: ["build — an unknown process"],
        fix: expect.any(String),
      });
    }
    expect(asked()).toBeNull();
    await settle();
    expect(cellKeys()).toEqual([CELL, "t"]);
    expect(backend.killed).toEqual([]);
  });
});

describe("an agent tile tab's close", () => {
  it("asks nothing, keeps the agent running and lists it in its home's Hidden tabs once closed", async () => {
    seed({ w1: ["a", tiled("dev-session", "w1")] });
    useInboxSessionsStore.setState({ sessions: [agentRow("dev-session")] });
    holdInCell(AGENT);
    backend.running.set("dev-session", "claude");
    await expect(closeTileTab(TEAM, CELL, AGENT, UI)).resolves.toEqual(CLOSED);
    // Hidden by the time the close resolves.
    expect(asked()).toBeNull();
    expect(cellKeys()).toEqual([CELL]);
    expect(backend.killed).toEqual([]);
    expect(terminalHost().contains("dev-session")).toBe(true);
    expect(tagsOf("dev-session")).toEqual({ [USER_HIDDEN_TAG]: "tab" });
    expect(tray("w1")).toEqual(["dev-session"]);
  });
});

describe("a terminal tile's close in a satellite", () => {
  const SAT = "sat-1";
  /** The satellite holds `id`'s tile in `main`'s owner map. */
  const heldBySatellite = (id: string) =>
    applyOwnerMap({ [canonicalItemKey({ kind: "tile", team: TEAM, id })]: SAT });
  /** `main`'s reconcile, run as `main` would. */
  const mainReconciles = (rows: SessionListRow[] = []) => {
    const was = win.main;
    win.main = true;
    reconcileTiledTerminals(rows);
    win.main = was;
  };
  let stopFeed: () => void = () => {};
  beforeEach(() => {
    stopFeed = feedTileKeysFromOwnerMap();
  });
  afterEach(() => stopFeed());

  async function setTagsSpy() {
    const source = await import("@/test/terminal-layout-source-mock");
    return vi.spyOn(source.terminalLayoutSourceMock, "terminalSetTags");
  }

  it("a shell keeps its key while the kill runs, then lets it go; main returns nothing", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    heldBySatellite("t");
    const setTags = await setTagsSpy();
    const letGoDuringKill: unknown[][] = [];
    backend.duringKill = () => {
      letGoDuringKill.push([...backend.letGo]);
      mainReconciles();
    };
    win.main = false;
    await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toEqual(CLOSED);
    expect(letGoDuringKill).toEqual([[]]);
    expect(endingTileKeys.size).toBe(0);
    expect(backend.letGo).toEqual([{ kind: "tile", team: TEAM, id: "t" }]);
    expect(backend.killed).toEqual(["t"]);
    mainReconciles();
    await settle();
    expect(setTags).not.toHaveBeenCalled();
    expect(tray("w1")).toEqual([]);
  });

  it("a shell whose end fails is let go and returned once, by main", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    heldBySatellite("t");
    backend.killFails = true;
    const setTags = await setTagsSpy();
    win.main = false;
    await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toMatchObject({
      closed: false,
      reason: "endFailed",
    });
    await settle();
    expect(backend.letGo).toEqual([{ kind: "tile", team: TEAM, id: "t" }]);
    expect(setTags).not.toHaveBeenCalled();
    mainReconciles();
    mainReconciles();
    await settle();
    mainReconciles();
    await settle();
    expect(setTags).toHaveBeenCalledTimes(1);
    expect(tray("w1")).toEqual(["t"]);
    expect(terminalHost().contains("t")).toBe(true);
  });

  it("an agent is let go at once and returned once, by main", async () => {
    seed({ w1: ["a", tiled("dev-session", "w1")] });
    const rows = [agentRow("dev-session")];
    useInboxSessionsStore.setState({ sessions: rows });
    holdInCell(AGENT);
    heldBySatellite(AGENT);
    const setTags = await setTagsSpy();
    win.main = false;
    await expect(closeTileTab(TEAM, CELL, AGENT, UI)).resolves.toEqual(CLOSED);
    await settle();
    expect(backend.letGo).toEqual([{ kind: "tile", team: TEAM, id: AGENT }]);
    expect(setTags).not.toHaveBeenCalled();
    mainReconciles(rows);
    mainReconciles(rows);
    await settle();
    expect(setTags).toHaveBeenCalledTimes(1);
    expect(tray("w1")).toEqual(["dev-session"]);
    expect(backend.killed).toEqual([]);
  });

  it("main's own close lets no key go", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toEqual(CLOSED);
    expect(backend.letGo).toEqual([]);
  });
});
