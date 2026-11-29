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
  killed: [] as string[],
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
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
vi.mock("@/shared/lib/current-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => true,
}));

import { confirmEnd, settleEndConfirm, useEndConfirmStore } from "./terminal-close";
import { endingTileKeys, reconcileTiledTerminals } from "./tile-terminals";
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
  backend.killed = [];
  __setHostDrawsWorkspaceLeavesForTest(true);
  useTileCellTabs.setState({ byTeam: {} });
  useInboxSessionsStore.setState({ sessions: [] });
  useEndConfirmStore.setState({ request: null, resolve: null });
  s().applyLayout({ kind: "tiles", on: true });
});

afterEach(() => {
  __setHostDrawsWorkspaceLeavesForTest(false);
  vi.restoreAllMocks();
});

describe("a shell tile tab's close", () => {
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
    await closeTileTab(TEAM, CELL, "t", UI);
    // The cell no longer holds it and the kill is in flight: an orphan, but an ending one.
    reconcileTiledTerminals([]);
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

  it("empties endingTileKeys once the end has settled", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    await closeTileTab(TEAM, CELL, "t", UI);
    expect(endingTileKeys.has("t")).toBe(true);
    await settle();
    expect(backend.killed).toEqual(["t"]);
    expect(endingTileKeys.has("t")).toBe(false);
  });

  it("a failed end empties endingTileKeys, and the reconcile returns the shell to the tray", async () => {
    seed({ w1: ["a", tiled("t", "w1")] });
    holdInCell("t");
    const removeTerminalTab = s().removeTerminalTab;
    useViewerStore.setState({
      removeTerminalTab: vi.fn().mockRejectedValue(new Error("kill failed")),
    });
    try {
      await expect(closeTileTab(TEAM, CELL, "t", UI)).resolves.toEqual(CLOSED);
      await settle();
    } finally {
      useViewerStore.setState({ removeTerminalTab });
    }
    expect(endingTileKeys.has("t")).toBe(false);
    reconcileTiledTerminals([]);
    await settle();
    expect(tray("w1")).toEqual(["t"]);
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
  it("asks nothing, keeps the agent running and lists it in its home's Hidden tabs", async () => {
    seed({ w1: ["a", tiled("dev-session", "w1")] });
    useInboxSessionsStore.setState({ sessions: [agentRow("dev-session")] });
    holdInCell(AGENT);
    backend.running.set("dev-session", "claude");
    await expect(closeTileTab(TEAM, CELL, AGENT, UI)).resolves.toEqual(CLOSED);
    expect(asked()).toBeNull();
    expect(cellKeys()).toEqual([CELL]);
    await settle();
    expect(backend.killed).toEqual([]);
    expect(terminalHost().contains("dev-session")).toBe(true);
    expect(tagsOf("dev-session")).toEqual({ [USER_HIDDEN_TAG]: "tab" });
    expect(tray("w1")).toEqual(["dev-session"]);
  });
});
