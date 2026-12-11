// SPDX-License-Identifier: MIT
/**
 * ⌘D with the tiles flag on: a new shell opens in a new tile right of the focused tile, with focus
 * in it, as one recorded layout change; and the same open into a tile as its front tab, for + New
 * tab's Terminal row. With the flag off, or focus on a workspace's own terminals, it is not a tile
 * key and today's split runs (the CLI workspace grid's split). Real store over the test terminal
 * host; only the group-file write and the flag read are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import {
  connectTestRemoteHost,
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
} from "@/test/terminal-layout-harness";

const backend = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  getTilesEnabled: vi.fn(async () => backend.tiles),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
const launch = vi.hoisted(() => ({ agent: vi.fn() }));
vi.mock("@/features/story-launch/story-agent-launch", () => ({
  launchAgentInWorkspace: launch.agent,
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
const client = vi.hoisted(() => ({ saveLayout: vi.fn() }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: client.saveLayout,
  closedOf: () => [],
}));
const undo = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/shared/tiling/layout-undo", async (actual) => {
  const real = await actual<typeof import("@/shared/tiling/layout-undo")>();
  undo.record.mockImplementation(real.recordLayoutChange);
  return { ...real, recordLayoutChange: undo.record };
});

import {
  createTerminalTab,
  selectForegroundTileRoot,
  selectWorkspaceTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { SessionListRow } from "@/tauri/commands";

import { readTileKeysFlag, resetTileKeysForTests } from "./tile-key-actions";
import {
  newShellInFocusedAgentTile,
  openNewAgentInTile,
  openNewShellInTile,
  placeOpenedTerminalInTile,
  splitFocusedTileWithShell,
} from "./tile-new-shell";
import { openSessionHere } from "./open-session-here";
import { handleTileGroupRequest } from "./tile-group-requests";
import { moveStripSession } from "./tile-strip-session";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
/** A workspace and the board tile beside it. */
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [50, 50],
  children: [leaf("w1"), leaf(BOARD)],
};

const tree = () => selectForegroundTileRoot(s(), TEAM);
const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
const focused = () => focusOfTeam(useTileFocus.getState().byTeam, TEAM).focused;
const leaves = () => leafWorkspaceIds(tree());
const opened = () => terminalHost().opened.map((o) => o.session);
const settle = () => new Promise((r) => setTimeout(r, 0));

function seed(focus: string = BOARD) {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root: TREE } } as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  seedTerminalTabs(TEAM, "w1", ["t1"], { active: "t1" });
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, NOTES], active: BOARD }]]));
  useTileFocus.setState({ byTeam: {} });
  useTileFocus.getState().focusTile(TEAM, focus);
  client.saveLayout.mockReset();
  undo.record.mockClear();
  resetStatusLineForTests();
}

const statusText = () => getStatusLineState().line?.text ?? null;

beforeEach(async () => {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetLayoutUndoForTests();
  useInboxSessionsStore.setState({ sessions: [] });
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
});
afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("⌘D with tiles on", () => {
  it("opens a new shell in a new tile right of the focused tile, focused, recorded once", async () => {
    seed();
    expect(splitFocusedTileWithShell(TEAM)).toBe(true);
    await vi.waitFor(() => expect(undo.record).toHaveBeenCalledTimes(1));
    expect(opened()).toHaveLength(1);
    const shell = opened()[0];
    // Its own tile, right after the focused one, and no longer on the workspace's strip.
    expect(leaves()).toEqual(["w1", BOARD, shell]);
    expect(selectWorkspaceTabs(s(), TEAM, "w1").map((t) => t.id)).toEqual(["t1"]);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(focused()).toBe(shell);
    await settle();
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("says so on the status line when the shell fails to start", async () => {
    seed();
    const add = s().addTerminalTab;
    useViewerStore.setState({ addTerminalTab: vi.fn().mockRejectedValue(new Error("no pty")) });
    try {
      expect(splitFocusedTileWithShell(TEAM)).toBe(true);
      await vi.waitFor(() => expect(statusText()).toBe("Couldn't open a shell in this tile"));
    } finally {
      useViewerStore.setState({ addTerminalTab: add });
    }
    expect(leaves()).toEqual(["w1", BOARD]);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("is not a tile key with focus on a workspace: today's split runs instead", async () => {
    seed("w1");
    expect(splitFocusedTileWithShell(TEAM)).toBe(false);
    await settle();
    expect(opened()).toEqual([]);
    expect(tree()).toEqual(TREE);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("is not a tile key with the flag off", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seed();
    expect(splitFocusedTileWithShell(TEAM)).toBe(false);
    await settle();
    expect(opened()).toEqual([]);
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("⌘T over an agent tile with tiles on", () => {
  const DEV = "agent:acme:default/dev";
  /** The board tile holding an agent, `active` in front. */
  function seedAgent(active = DEV) {
    seed();
    useTileCellTabs
      .getState()
      .update(TEAM, (c) => new Map(c).set(BOARD, { keys: [DEV, BOARD], active }));
  }
  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  it("opens a shell as the agent tile's front tab, recorded once, and a second ⌘T over that shell another", async () => {
    seedAgent();
    expect(newShellInFocusedAgentTile(TEAM)).toBe(true);
    await vi.waitFor(() => expect(undo.record).toHaveBeenCalledTimes(1));
    const first = opened()[0];
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [DEV, first, BOARD], active: first });
    // Not also a tab of the CLI workspace.
    expect(selectWorkspaceTabs(s(), TEAM, "w1").map((t) => t.id)).toEqual(["t1"]);
    expect(leaves()).toEqual(["w1", BOARD]);
    expect(newShellInFocusedAgentTile(TEAM)).toBe(true);
    await vi.waitFor(() => expect(undo.record).toHaveBeenCalledTimes(2));
    const second = opened()[1];
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [DEV, first, second, BOARD], active: second });
  });

  it("opens it on this Mac when the agent runs on another machine that is offline", async () => {
    const remote = connectTestRemoteHost("box");
    useInboxSessionsStore.setState({
      sessions: [
        {
          handle: "_worker/acme/default/dev",
          sessionId: "sid-dev",
          state: "running",
          machineId: "box",
        } as SessionListRow,
      ],
    });
    remote.online = false;
    refetchTestLayout();
    seedAgent();
    expect(newShellInFocusedAgentTile(TEAM)).toBe(true);
    await vi.waitFor(() => expect(undo.record).toHaveBeenCalledTimes(1));
    expect(opened()).toHaveLength(1);
    expect(remote.opened).toEqual([]);
    expect(tabsOf(cells(), BOARD).active).toBe(opened()[0]);
  });

  it("from a window without focus (a satellite's ⌘T forwarded here) opens nothing", async () => {
    vi.mocked(document.hasFocus).mockReturnValue(false);
    seedAgent();
    expect(newShellInFocusedAgentTile(TEAM)).toBe(false);
    await settle();
    expect(opened()).toEqual([]);
    expect(focused()).toBe(BOARD);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("over a tile holding no agent, or a workspace, is today's ⌘T", async () => {
    seed();
    expect(newShellInFocusedAgentTile(TEAM)).toBe(false);
    seedAgent();
    useTileFocus.getState().focusTile(TEAM, "w1");
    expect(newShellInFocusedAgentTile(TEAM)).toBe(false);
    await settle();
    expect(opened()).toEqual([]);
  });

  it("is today's ⌘T with the flag off", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seedAgent();
    expect(newShellInFocusedAgentTile(TEAM)).toBe(false);
    await settle();
    expect(opened()).toEqual([]);
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("a new shell into a tile", () => {
  it("lands as the tile's front, focused tab, recorded once, the tree unchanged", async () => {
    seed();
    const before = tree();
    const open = openNewShellInTile(TEAM, { cell: BOARD });
    await expect(open).resolves.toBe(true);
    const shell = opened()[0];
    // After the tab it was shown beside, as any tab a tile opens.
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, shell, NOTES], active: shell });
    expect(tree()).toBe(before);
    expect(focused()).toBe(BOARD);
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("beside a tile, below it: a new tile under it", async () => {
    seed();
    await expect(
      openNewShellInTile(TEAM, { beside: BOARD, axis: "column", side: "after" }),
    ).resolves.toBe(true);
    const shell = opened()[0];
    const root = tree();
    expect(root?.kind === "split" && root.children[1]).toMatchObject({
      kind: "split",
      axis: "column",
      children: [leaf(BOARD), leaf(shell)],
    });
    expect(focused()).toBe(shell);
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("starts in the first open workspace when none is the team's active one", async () => {
    seed();
    // A group outside any workspace: the team has none active (or its active one is not open).
    useViewerStore.setState({ activeWorkspace: {} });
    await expect(openNewShellInTile(TEAM, { cell: BOARD })).resolves.toBe(true);
    const shell = opened()[0];
    expect(tabsOf(cells(), BOARD).active).toBe(shell);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: "gone" } });
    await expect(openNewShellInTile(TEAM, { cell: BOARD })).resolves.toBe(true);
    expect(opened()).toHaveLength(2);
  });

  it("restarts a shell with its name and folder, in the workspace it ran in", async () => {
    seed();
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
      activeWorkspace: { [TEAM]: "w1" },
    });
    await expect(
      openNewShellInTile(
        TEAM,
        { cell: BOARD },
        { name: "Trevor's terminal", cwd: "/w2/sub", workspaceId: "w2" },
      ),
    ).resolves.toBe(true);
    expect(terminalHost().opened[0]).toMatchObject({
      workspace: `${TEAM}|w2`,
      name: "Trevor's terminal",
      spawn: { targetCwd: "/w2/sub" },
    });
  });

  it("says why on the status line when the team has no open workspace", async () => {
    seed();
    useViewerStore.setState({ workspaces: { [TEAM]: [] }, activeWorkspace: {} });
    await expect(openNewShellInTile(TEAM, { cell: BOARD })).resolves.toBe(false);
    expect(opened()).toEqual([]);
    expect(statusText()).toContain("no open workspace");
  });

  it("opens nothing with the flag off", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seed();
    await expect(openNewShellInTile(TEAM, { cell: BOARD })).resolves.toBe(false);
    expect(opened()).toEqual([]);
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("a new agent into a tile", () => {
  beforeEach(() => {
    launch.agent.mockReset();
  });

  /** The launch starts the agent's terminal as a tab of the workspace it is given. */
  function launches() {
    launch.agent.mockImplementation(
      async ({ teamKey, workspaceKey }: { teamKey: string; workspaceKey: string }) => {
        const tab = createTerminalTab();
        await s().addTerminalTab(teamKey, tab, workspaceKey);
        return { sessionId: tab.sessionId };
      },
    );
  }

  it("launches the agent picked and lands it as the tile's front, focused tab, recorded once", async () => {
    seed();
    launches();
    const before = tree();
    await expect(openNewAgentInTile(TEAM, { cell: BOARD }, "acme/default/reviewer")).resolves.toBe(
      true,
    );
    expect(launch.agent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        teamKey: TEAM,
        workspaceKey: "w1",
        agent: "acme/default/reviewer",
      }),
    );
    const agent = opened()[0];
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, agent, NOTES], active: agent });
    expect(tree()).toBe(before);
    expect(focused()).toBe(BOARD);
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("opens nothing when the launch fails, and says so", async () => {
    seed();
    launch.agent.mockRejectedValue(new Error("no CLI"));
    await expect(openNewAgentInTile(TEAM, { cell: BOARD }, "acme/default/reviewer")).resolves.toBe(
      false,
    );
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
    expect(statusText()).toBe("Couldn't open the agent in this tile");
  });

  it("launches nothing with the flag off", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seed();
    await expect(openNewAgentInTile(TEAM, { cell: BOARD }, "acme/default/reviewer")).resolves.toBe(
      false,
    );
    expect(launch.agent).not.toHaveBeenCalled();
  });
});

describe("an agent's open_terminal_tab", () => {
  /** The shell the agent opened, `t2`, a tab of workspace w1 beside `t1`. */
  function seedOpened(focus: string = BOARD) {
    seed(focus);
    seedTerminalTabs(TEAM, "w1", ["t2"], { active: "t2" });
  }

  it("with tiles on goes on as a tab of the focused tile, says where, recorded once", async () => {
    seedOpened();
    await expect(placeOpenedTerminalInTile(TEAM, "t2")).resolves.toEqual({
      placed: true,
      tile: BOARD,
      tileName: expect.any(String),
    });
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, "t2", NOTES], active: "t2" });
    expect(selectWorkspaceTabs(s(), TEAM, "w1").map((t) => t.id)).toEqual(["t1"]);
    expect(leaves()).toEqual(["w1", BOARD]);
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("a background launch is added behind: its tile keeps its front tab, and focus stays", async () => {
    seedOpened();
    const front = tabsOf(cells(), BOARD).active;
    const before = focused();
    await expect(placeOpenedTerminalInTile(TEAM, "t2", { focus: false })).resolves.toMatchObject({
      placed: true,
      tile: BOARD,
    });
    expect(tabsOf(cells(), BOARD).keys).toContain("t2");
    expect(tabsOf(cells(), BOARD).active).toBe(front);
    expect(focused()).toBe(before);
    expect(selectWorkspaceTabs(s(), TEAM, "w1").map((t) => t.id)).toEqual(["t1"]);
  });

  it("with focus on a workspace goes to the tile focused last", async () => {
    seedOpened();
    useTileFocus.getState().focusTile(TEAM, "w1");
    await expect(placeOpenedTerminalInTile(TEAM, "t2")).resolves.toMatchObject({
      placed: true,
      tile: BOARD,
    });
    expect(tabsOf(cells(), BOARD).active).toBe("t2");
  });

  it("with tiles off stays in its workspace", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seedOpened();
    await expect(placeOpenedTerminalInTile(TEAM, "t2")).resolves.toMatchObject({ placed: false });
    expect(selectWorkspaceTabs(s(), TEAM, "w1").map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("tile_move's sessionId: a strip session into the tiles", () => {
  const AGENT = { kind: "agent", id: "dev" } as const;
  function seedStrip(focus: string = BOARD) {
    seed(focus);
    seedTerminalTabs(TEAM, "w1", ["t2"], { active: "t2" });
  }

  it("moves the same session from its strip into the tile a new tab opens in, focus kept", () => {
    seedStrip();
    const before = focused();
    expect(moveStripSession("t2", { group: null, side: null }, AGENT)).toMatchObject({
      moved: true,
      session: "t2",
      tab: "t2",
      tileId: BOARD,
    });
    expect(tabsOf(cells(), BOARD).keys).toContain("t2");
    // The strip no longer shows it, and nothing opened anew.
    expect(selectWorkspaceTabs(s(), TEAM, "w1").map((t) => t.id)).toEqual(["t1"]);
    expect(opened()).not.toContain("t2");
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(focused()).toBe(before);
  });

  it("splits it out beside a named group", () => {
    seedStrip();
    const result = moveStripSession("t2", { group: BOARD, side: "right" }, AGENT);
    expect(result.tileId).toBe("t2");
    expect(leaves()).toEqual(["w1", BOARD, "t2"]);
  });

  it("refuses a session that is not running in a strip, or is a tile tab already", () => {
    seedStrip();
    expect(() => moveStripSession("nope", { group: null, side: null }, AGENT)).toThrow(
      /no running session nope/,
    );
    moveStripSession("t2", { group: null, side: null }, AGENT);
    expect(() => moveStripSession("t2", { group: null, side: null }, AGENT)).toThrow(
      /tile tab already/,
    );
  });
});

describe("Open chat here: a running session as a tab of the tile the person works in", () => {
  const row = (fields: Partial<SessionListRow>): SessionListRow =>
    ({
      handle: "term-tab-2",
      displayName: "dev",
      state: "idle",
      sessionId: "t2",
      launchedBy: null,
      unread: 0,
      oldestUnreadAt: null,
      ...fields,
    }) as SessionListRow;
  function seedLive(focus: string = BOARD) {
    seed(focus);
    seedTerminalTabs(TEAM, "w1", ["t2"], { active: "t2" });
    useInboxSessionsStore.setState({ sessions: [row({})] });
  }

  it("moves the same session from its strip into the focused tile, by its handle", () => {
    seedLive();
    expect(openSessionHere("term-tab-2")).toEqual({
      status: "opened",
      tab: "t2",
      tileId: BOARD,
      group: expect.any(String),
    });
    expect([...tabsOf(cells(), BOARD).keys].sort()).toEqual([BOARD, NOTES, "t2"].sort());
    expect(selectWorkspaceTabs(s(), TEAM, "w1").map((t) => t.id)).toEqual(["t1"]);
    expect(opened()).not.toContain("t2");
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("moves it from the tile that shows it, so it is never in two", () => {
    seedLive();
    useTileCellTabs
      .getState()
      .update(TEAM, (c) => new Map([...c, ["w1", { keys: ["w1", "t2"], active: "t2" }]]));
    expect(openSessionHere("t2")).toMatchObject({ status: "opened", tileId: BOARD });
    expect(tabsOf(cells(), BOARD).keys).toContain("t2");
    expect(tabsOf(cells(), "w1").keys).not.toContain("t2");
  });

  it("refuses a session that is not running, and changes nothing", () => {
    seedLive();
    useInboxSessionsStore.setState({ sessions: [row({ state: "exited" })] });
    expect(openSessionHere("term-tab-2")).toMatchObject({ status: "refused" });
    expect(openSessionHere("nobody")).toMatchObject({ status: "refused" });
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("is what tile_open's session: ref runs, by the agent that asked", () => {
    seedLive();
    expect(
      handleTileGroupRequest("tile.openSession", { handle: "term-tab-2", session: "dev" }),
    ).toMatchObject({ tileKey: "t2", tileId: BOARD });
    expect(() => handleTileGroupRequest("tile.openSession", { handle: "nobody" })).toThrow(
      /isn't running/,
    );
  });
});
