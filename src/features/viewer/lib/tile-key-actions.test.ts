// SPDX-License-Identifier: MIT
/**
 * The tile keys over the real store: each moves focus or tabs in the tree the tile host shows,
 * commits once and records once for undo; with the flag off, or no tile on screen, none of them
 * handles its key and today's action runs. Only the group-file write and the flag read are faked;
 * the fake write keeps the closed list as the store would, so a reopen reads what the close sent.
 *
 * The keys read no layout flag: they act the same on tiles in the classic pane and in the bottom
 * slot, so this one file covers both.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { setFocusedAreaScopeReader } from "./tile-scope";

import { leafWorkspaceIds, presetOfTree, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { isKeptByPredicate } from "@/shared/tiling/tile-keep-alive";
import { defaultGroupName, groupSeedOf } from "./tile-group-names";
import { coveredBy, coveredTileKeys, resetTileSpanStackForTests } from "./tile-span-stack";
import { nextLayoutUndo, resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { TABS_MAX, tabsOf } from "@/shared/tiling/tile-tabs";
import { dropAt } from "@/shared/tiling/tile-drops";
import { registerBeforeClose } from "@/shared/tiling/tile-before-close";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { asAgent } from "@/shared/lib/unasked-focus";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { installTerminalLayoutHarness, refetchTestLayout } from "@/test/terminal-layout-harness";
import { applyClosed, CLOSED_KEPT, kitOpProblem } from "@/shared/tiling/apply-kit-op";
import type { Placed } from "@/shared/stores/layout-store-client";
import type { KitOp } from "@/shared/tiling/kit-op";
import { closeTile, isMinimizedEntry, type ClosedEntry } from "@/shared/tiling/tile-keys";
import { windowFocusOwner } from "@/tauri/commands";
import { canonicalItemKey } from "@/shared/windows/item-key";
import { applyOwnerMap } from "@/shared/windows/owner-map";

const backend = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  getTilesEnabled: vi.fn(async () => backend.tiles),
  windowFocusOwner: vi.fn(async () => {}),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
const client = vi.hoisted(() => ({
  saveLayout: vi.fn(),
  closed: [] as readonly ClosedEntry[],
  /** What became of each save, by its closed-list op; none known by default. */
  placed: new Map<KitOp, Promise<Placed>>(),
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: client.saveLayout,
  closedOf: () => client.closed,
  whenPlaced: (op: KitOp) => client.placed.get(op),
}));
/** The store's fold of a write's closed-list ops, the gesture first. An op the store would
 *  refuse as it reads it throws. */
function keepClosed(...args: unknown[]): void {
  const [, , , gesture, closes = []] = args as [unknown, unknown, unknown, KitOp?, KitOp[]?];
  for (const op of gesture ? [gesture, ...closes] : closes) {
    const problem = kitOpProblem(op);
    if (problem !== null) throw new Error(`the store refuses ${JSON.stringify(op)}: ${problem}`);
    client.closed = applyClosed(client.closed, op);
  }
}
const undo = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/shared/tiling/layout-undo", async (actual) => {
  const real = await actual<typeof import("@/shared/tiling/layout-undo")>();
  undo.record.mockImplementation(real.recordLayoutChange);
  return { ...real, recordLayoutChange: undo.record };
});
const asker = vi.hoisted(() => ({ confirmEnd: vi.fn() }));
vi.mock("./terminal-close", async (actual) => {
  const real = await actual<typeof import("./terminal-close")>();
  asker.confirmEnd.mockImplementation(real.confirmEnd);
  return { ...real, confirmEnd: asker.confirmEnd };
});
const status = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/shared/stores/status-line-store", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/status-line-store")>()),
  postStatusLine: status.post,
}));

import {
  selectForegroundTileRoot,
  selectScopeTileRoot,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileExpand } from "@/shared/stores/tile-expand";
import { activateAndFocus } from "./focus-cascade";
import { feedTileFocus } from "./tile-focus-feed";
import { resetTileFileChangeForTests, useTileFileChange } from "./tile-file-change";

import { act, renderHook } from "@testing-library/react";

import {
  actingTabTileOf,
  closeFocusedTab,
  closeFocusedTile,
  closeTabIn,
  closeTabInTiles,
  closeKeyInTiles,
  closeTileIn,
  arrangeTiles,
  cycleTileArrangement,
  commitTileLayout,
  evenOutTiles,
  fileTileKeyOf,
  focusedTabTileOf,
  focusedTileOf,
  focusTileToward,
  holdsTileTab,
  layoutUndoKeyOf,
  letTileTabGo,
  moveFocusedGroupToward,
  moveFocusedTabToward,
  moveGroup,
  NOTHING_TO_SPAN,
  restoreMinimizedGroups,
  spanFocusedGroupToward,
  coveredGroupsOf,
  tileGroupsOf,
  tileNameOf,
  uncoverGroup,
  openChangeInTiles,
  forgetFileTileState,
  openFileInTiles,
  hiddenWorkspaceHolding,
  openKeyBesideKey,
  openKeyInTiles,
  pickFocusedTab,
  readTileKeysFlag,
  recordTileLayoutChange,
  redoTileLayout,
  renameTileGroup,
  reopenLastClosed,
  restoreTileView,
  resetTileKeysForTests,
  resizeTileSplit,
  setUntitledOpener,
  shiftFocusedTab,
  stepFocusedTab,
  takeTileTabBack,
  tileLayoutOf,
  toggleFocusedGroupExpand,
  toggleTileExpand,
  placeKeysInTiles,
  tryOpenKeyInTiles,
  undoTileLayout,
  workspaceLeavesOf,
  setGroupLocked,
} from "./tile-key-actions";
import { isGroupLocked, useTileGroupNames } from "./tile-group-names";
import { isTileFileDirty, resetTileDirtyForTests, setTileFileDirty } from "./tile-dirty-guard";
import { isTileFileEditing, setTileFileEditing, resetTileFileEditForTests } from "./tile-file-edit";
import {
  resetTileFilePanelsForTests,
  setTileFilePanel,
  useTileFilePanel,
} from "./tile-file-panels";
import { openToTheSide } from "./tile-menu-moves";
import { openAppliedCanvas } from "./open-applied-canvas";
import { pageHistoryState, pushPageHistory } from "./tile-page-history";
import { isPreviewIn, resetTilePreviewsForTests, tilePreviews } from "./tile-preview";
import {
  resetTilePrivateOverridesForTests,
  setTilePrivateOverride,
  tilePrivateOverrideOf,
} from "./tile-private-override";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const KEY = `foreground:${TEAM}`;
const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const PLAN = "doc:acme:default/plan.md";
const SPEC = "doc:acme:default/spec.md";
const AGENT = "agent:acme:default/dev";
const SHELL = "term-1";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const settle = () => new Promise((r) => setTimeout(r));
/** A workspace, the board tile holding the notes too, and the plan tile. */
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [40, 30, 30],
  children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
};

const tree = () => selectForegroundTileRoot(s(), TEAM);
const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
const focused = () => focusOfTeam(useTileFocus.getState().byTeam, TEAM).focused;

/** Puts keyboard focus in `cell`'s tile frame, as a click on its tab bar does. */
function focusIn(cell: string) {
  document.body.replaceChildren();
  resetTileFileChangeForTests();
  const frame = document.createElement("div");
  frame.dataset.tileFrame = cell;
  const tab = frame.appendChild(document.createElement("button"));
  document.body.append(frame);
  tab.focus();
}

/** Draws the tiles as the host does: a body per tab, only the shown one visible, each with its
 *  cell's own frame and tab bar, and a workspace's own body its terminal unless `terminals` is
 *  off. `focus` puts keyboard focus on that cell's shown tab. */
function draw(focus?: string, { terminals = true } = {}) {
  document.body.replaceChildren();
  resetTileFileChangeForTests();
  for (const cell of leafWorkspaceIds(tree())) {
    const { keys, active } = tabsOf(cells(), cell);
    for (const key of keys) {
      const body = document.body.appendChild(document.createElement("div"));
      body.dataset.tileBody = key;
      body.dataset.tileShown = String(key === active);
      const frame = body.appendChild(document.createElement("div"));
      frame.dataset.tileFrame = cell;
      for (const tabKey of keys) {
        const tab = frame.appendChild(document.createElement("button"));
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(tabKey === active));
      }
      if (terminals && key === cell && workspaceLeavesOf(TEAM).has(cell)) {
        frame.appendChild(document.createElement("div")).className = "xterm";
        frame.lastElementChild?.appendChild(document.createElement("textarea"));
      }
    }
  }
  if (focus) shownTab(focus)?.focus();
}

const terminalOf = (workspace: string) =>
  queryShown(`[data-tile-body="${workspace}"][data-tile-shown="true"] .xterm textarea`);
const shownTab = (cell: string) =>
  queryShown(`[data-tile-shown="true"] [data-tile-frame="${cell}"] [aria-selected="true"]`);
/** Waits out the frames a focus move takes to find a tile that has just rendered. */
async function frames() {
  for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
}
/** The cell and the tab body that hold keyboard focus. */
function domFocus(): [string | undefined, string | undefined] {
  const active = document.activeElement;
  return [
    active?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame,
    active?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody,
  ];
}

function seed(root: MosaicNode = TREE, focus: string | null = BOARD, workspaces = [ws("w1")]) {
  useViewerStore.setState({
    workspaces: { [TEAM]: workspaces },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, NOTES], active: NOTES }]]));
  useTileFocus.setState({ byTeam: {} });
  if (focus) useTileFocus.getState().focusTile(TEAM, focus);
  // A group's kept default (a tile its namesake tab left) is the layout's, as its names are.
  useTileGroupNames.setState({ seeds: {} });
  client.saveLayout.mockReset();
  client.saveLayout.mockImplementation(keepClosed);
  client.closed = [];
  client.placed.clear();
  status.post.mockClear();
  undo.record.mockClear();
}

beforeEach(async () => {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetLayoutUndoForTests();
  resetTileSpanStackForTests();
  resetTilePreviewsForTests();
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
});
/** The tiles' focus feed, as each host runs it: keyboard focus and presses in a tile reach the
 *  tile-focus store, the one source of truth the keys read. The body stands for the host. */
let stopFeeds: Array<() => void> = [];
function feedFocus(...scopes: string[]) {
  document.body.setAttribute("data-tile-host-mount", "");
  stopFeeds.push(...scopes.map((scope) => feedTileFocus(scope)));
}
beforeEach(() => feedFocus(TEAM));

afterEach(() => {
  for (const stop of stopFeeds) stop();
  stopFeeds = [];
  document.body.removeAttribute("data-tile-host-mount");
  document.body.replaceChildren();
  resetTileFileChangeForTests();
  vi.restoreAllMocks();
});

describe("with the tiles flag off, or no tile on screen (no layout flag is read)", () => {
  it("no tile key handles its key, so today's action runs", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seed();
    expect(focusTileToward("left")).toBe(false);
    expect(stepFocusedTab("next")).toBe(false);
    expect(closeFocusedTab()).toBe(false);
    expect(reopenLastClosed()).toBe(false);
    expect(openKeyInTiles(TEAM, SPEC)).toBe(false);
    useOrgStore.setState({ orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never });
    expect(openFileInTiles(TEAM, "/orgs/acme/default/content/spec.md")).toBe(false);
    expect(openChangeInTiles(TEAM, "/orgs/acme/default", "/orgs/acme/default/content/a.json")).toBe(
      false,
    );
    expect(cells().get(BOARD)?.active).toBe(NOTES);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("an open in a tree of workspaces alone joins the current workspace", () => {
    seed({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf("w2")] });
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(tabsOf(cells(), "w1")).toEqual({ keys: ["w1", SPEC], active: SPEC });
  });

  it("with no workspace open, a person's open joins a new Untitled and an agent's opens none", () => {
    useViewerStore.setState({
      workspaces: {},
      activeWorkspace: {},
      foregroundLayout: {},
      foregroundLayoutByRail: {},
    });
    useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
    useTileCellTabs.setState({ byTeam: {} });
    useTileFocus.setState({ byTeam: {} });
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
    try {
      expect(tryOpenKeyInTiles(TEAM, SPEC, { focus: false })).toBe("off");
      expect(opener).not.toHaveBeenCalled();
      expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
      expect(opener).toHaveBeenCalledWith(TEAM);
      expect(tabsOf(cells(), UNTITLED)).toEqual({ keys: [UNTITLED, SPEC], active: SPEC });
      expect(openKeyInTiles(TEAM, NOTES)).toBe(true);
      expect(opener).toHaveBeenCalledTimes(1);
      expect(tabsOf(cells(), UNTITLED).keys).toEqual([UNTITLED, SPEC, NOTES]);
    } finally {
      setUntitledOpener(null);
    }
  });

  it("an agent's file open records its step as the agent's, and keeps the keyboard", () => {
    seed(TREE, PLAN);
    useOrgStore.setState({ orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never });
    focusIn(BOARD);
    const by = { kind: "agent", id: "dev" } as const;
    expect(
      openFileInTiles(TEAM, "/orgs/acme/default/content/spec.md", undefined, { focus: false, by }),
    ).toBe(true);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES, SPEC]);
    expect(nextLayoutUndo(KEY)?.by).toEqual(by);
    expect(domFocus()[0]).toBe(BOARD);
  });

  it("an open the user did not ask for never joins the workspace a slot area shows", () => {
    seed({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf("w2")] }, "w1");
    const w2 = ws("w2");
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), w2] },
      activeWorkspace: { [TEAM]: "w2" },
      workspaceTileLayout: { [workspaceKey(TEAM, w2)]: leaf("w2") },
    });
    useTileCellTabs.setState({ byTeam: {} });
    expect(tryOpenKeyInTiles(TEAM, SPEC, { focus: false })).toBe("opened");
    expect(tabsOf(cells(), "w2").keys).toEqual(["w2"]);
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1", SPEC]);
    useViewerStore.setState({ workspaceTileLayout: {} });
  });

  describe("an open that would join the Foreman's workspace", () => {
    const UNTITLED = "ws:untitled-1";
    const FOREMAN = FOREMAN_WORKSPACE_ID;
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
    /** The Foreman's workspace `FOREMAN` alone on screen and current; `w2` is open, out of sight. */
    function foremanCurrent(mru: string[]) {
      seed(leaf(FOREMAN), FOREMAN);
      useViewerStore.setState({
        workspaces: { [TEAM]: [ws(FOREMAN), ws("w2")] },
        mruWorkspaceStack: { [TEAM]: mru },
      });
      useTileCellTabs.setState({ byTeam: {} });
      opener.mockClear();
      setUntitledOpener(opener);
    }
    afterEach(() => {
      setUntitledOpener(null);
    });

    it("joins the other workspace used most recently instead", () => {
      foremanCurrent([FOREMAN, "w2"]);
      expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
      expect(s().activeWorkspace[TEAM]).toBe("w2");
      expect(tabsOf(cells(), "w2")).toEqual({ keys: ["w2", SPEC], active: SPEC });
      expect(cells().has(FOREMAN)).toBe(false);
      expect(opener).not.toHaveBeenCalled();
    });

    it("joins a new Untitled when no other workspace was used", () => {
      foremanCurrent([FOREMAN]);
      expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
      expect(opener).toHaveBeenCalledWith(TEAM);
      expect(tabsOf(cells(), UNTITLED)).toEqual({ keys: [UNTITLED, SPEC], active: SPEC });
      expect(cells().has(FOREMAN)).toBe(false);
    });

    it("an agent's open still joins it", () => {
      foremanCurrent([FOREMAN, "w2"]);
      expect(tryOpenKeyInTiles(TEAM, SPEC, { focus: false })).toBe("opened");
      expect(tabsOf(cells(), FOREMAN).keys).toEqual([FOREMAN, SPEC]);
      expect(opener).not.toHaveBeenCalled();
    });

    it("an agent's tile_open with no cell still joins it, as it asks for no on-screen-only", () => {
      foremanCurrent([FOREMAN, "w2"]);
      // The options `use-agent-open-events.ts` passes for a joined open with no cell.
      const by = { kind: "agent", id: "dev" } as const;
      expect(tryOpenKeyInTiles(TEAM, SPEC, { focus: false, by })).toBe("opened");
      expect(tabsOf(cells(), FOREMAN)).toEqual({ keys: [FOREMAN, SPEC], active: SPEC });
      expect(nextLayoutUndo(KEY)?.by).toEqual(by);
    });

    it("an on-screen-only open joins no workspace off screen, and is off", () => {
      foremanCurrent([FOREMAN, "w2"]);
      expect(tryOpenKeyInTiles(TEAM, SPEC, { focus: false, onScreenOnly: true })).toBe("off");
      expect(tabsOf(cells(), FOREMAN).keys).toEqual([FOREMAN]);
      expect(s().activeWorkspace[TEAM]).not.toBe("w2");
      expect(opener).not.toHaveBeenCalled();
      expect(status.post).not.toHaveBeenCalled();
    });

    it("an on-screen-only open joins another workspace already on screen, behind its shown tab", () => {
      foremanCurrent([FOREMAN, "w2"]);
      seed({ ...TREE, children: [leaf(FOREMAN), leaf("w2")], sizes: [50, 50] }, FOREMAN);
      useViewerStore.setState({
        workspaces: { [TEAM]: [ws(FOREMAN), ws("w2")] },
        activeWorkspace: { [TEAM]: FOREMAN },
      });
      useTileCellTabs.setState({ byTeam: {} });
      const by = { kind: "agent", id: "dev" } as const;
      expect(tryOpenKeyInTiles(TEAM, SPEC, { focus: false, by, onScreenOnly: true })).toBe(
        "opened",
      );
      expect(tabsOf(cells(), FOREMAN).keys).toEqual([FOREMAN]);
      expect(tabsOf(cells(), "w2")).toEqual({ keys: ["w2", SPEC], active: "w2" });
      expect(s().activeWorkspace[TEAM]).toBe(FOREMAN);
      expect(focused()).toBe(FOREMAN);
      expect(opener).not.toHaveBeenCalled();
      expect(nextLayoutUndo(KEY)?.by).toEqual(by);
    });

    it("a tile with tabs of its own still takes it", () => {
      foremanCurrent([FOREMAN, "w2"]);
      seed({ ...TREE, children: [leaf(FOREMAN), leaf(BOARD), leaf(PLAN)] }, BOARD);
      useViewerStore.setState({
        workspaces: { [TEAM]: [ws(FOREMAN), ws("w2")] },
        activeWorkspace: { [TEAM]: FOREMAN },
        mruWorkspaceStack: { [TEAM]: [FOREMAN, "w2"] },
      });
      expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
      expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES, SPEC]);
      expect(s().activeWorkspace[TEAM]).toBe(FOREMAN);
      expect(opener).not.toHaveBeenCalled();
    });
  });

  it("a workspace's own tabs are not tile tabs", () => {
    seed(TREE, "w1");
    expect(stepFocusedTab("next")).toBe(false);
    expect(focusTileToward("right")).toBe(true);
    expect(focused()).toBe(BOARD);
  });
});

describe("focus moves", () => {
  it("to the tile beside, and nowhere at an edge", () => {
    seed();
    expect(focusTileToward("right")).toBe(true);
    expect(focused()).toBe(PLAN);
    expect(focusTileToward("right")).toBe(true);
    expect(focused()).toBe(PLAN);
    expect(nextLayoutUndo(KEY)).toBeNull();
  });

  it("between workspace tiles alone, and falls through at an edge", async () => {
    const pair: MosaicNode = {
      kind: "split",
      axis: "row",
      sizes: [50, 50],
      children: [leaf("w1"), leaf("w2")],
    };
    seed(pair, null, [ws("w1"), ws("w2")]);
    useViewerStore.setState({ terminalVisible: false });
    draw();
    expect(focusTileToward("right")).toBe(true);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
    await frames();
    expect(document.activeElement).toBe(terminalOf("w2"));
    // Nothing that way: today's fallback runs (cell nav in a grid, the blocked-nav nudge).
    expect(focusTileToward("right")).toBe(false);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
    seed(leaf("w1"), null, [ws("w1"), ws("w2")]);
    draw();
    expect(focusTileToward("left")).toBe(false);
  });
});

describe("tabs move", () => {
  it("into the tile beside, focus following, and records once", () => {
    seed();
    expect(moveFocusedTabToward("right")).toBe(true);
    expect(cells().get(BOARD)?.keys ?? [BOARD]).toEqual([BOARD]);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, NOTES], active: NOTES });
    expect(focused()).toBe(PLAN);
    expect(nextLayoutUndo(KEY)?.after.tabs[PLAN]).toEqual([PLAN, NOTES]);
  });

  it("off into a tile of their own when no tile is that way", () => {
    seed(TREE, PLAN);
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[PLAN, { keys: [PLAN, NOTES], active: NOTES }]]));
    expect(moveFocusedTabToward("right")).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN, NOTES]);
    expect(focused()).toBe(NOTES);
    expect(client.saveLayout.mock.calls.at(-1)?.[2]).toEqual({ gesture: "tile.joinSplit" });
  });

  it("into a workspace's tile as into any group, after its terminals", () => {
    seed();
    expect(moveFocusedTabToward("left")).toBe(true);
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1", NOTES]);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD]);
    expect(nextLayoutUndo(KEY)).not.toBeNull();
  });
});

describe("a group an older file holds minimized", () => {
  it("comes back to its place when the file loads, unrecorded, and the file forgets it", () => {
    const { entry, layout } = closeTile({ tree: TREE, cells: new Map() }, PLAN)!;
    seed(layout.tree!, BOARD);
    client.closed = [{ ...entry, minimized: true, name: "Plans" } as ClosedEntry];
    expect(restoreMinimizedGroups(TEAM)).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(client.closed.filter(isMinimizedEntry)).toEqual([]);
    expect(undo.record).not.toHaveBeenCalled();
    expect(restoreMinimizedGroups(TEAM)).toBe(false);
  });
});

describe("a tile group's name", () => {
  const nameOf = (cell: string) => tileGroupsOf(TEAM)?.find((g) => g.tileId === cell);

  it("holds as tabs open in front of the others: a new shell or Browser tab never renames it", () => {
    seed();
    const before = nameOf(BOARD)?.name;
    expect(before).toBeDefined();
    // A new shell, then a new Browser tab, open in front of the group's tabs.
    for (const front of [SHELL, "browser:ur0wct"]) {
      useTileCellTabs.getState().update(TEAM, (all) => {
        const { keys } = tabsOf(all, BOARD);
        return new Map(all).set(BOARD, { keys: [front, ...keys], active: front });
      });
      expect(nameOf(BOARD)).toMatchObject({ name: before, nameIsDefault: true });
    }
  });

  it("refuses a rename to another group's shown name, its default too, renaming neither", () => {
    seed();
    useTileGroupNames.setState({ byScope: {} });
    const plan = nameOf(PLAN)?.name;
    expect(plan).toBeDefined();
    expect(renameTileGroup(TEAM, BOARD, plan!)).toEqual({
      ok: false,
      reason: `another group is already named ${plan}`,
    });
    expect(nameOf(PLAN)).toMatchObject({ name: plan, nameIsDefault: true });
    expect(nameOf(BOARD)?.nameIsDefault).toBe(true);
  });

  it("is a person's rename above all, whatever its tabs", () => {
    seed();
    useTileGroupNames.setState({ byScope: {} });
    expect(renameTileGroup(TEAM, BOARD, "Plans")).toMatchObject({ ok: true, name: "Plans" });
    useTileCellTabs
      .getState()
      .update(TEAM, (all) => new Map(all).set(BOARD, { keys: [SHELL, BOARD], active: SHELL }));
    expect(nameOf(BOARD)).toMatchObject({ name: "Plans", nameIsDefault: false });
  });
});

describe("a group whose namesake tab leaves", () => {
  // The board group shows its own tab, the board, with the notes behind it.
  function seedBoardShown() {
    seed(TREE, BOARD);
    useTileGroupNames.setState({ byScope: {}, locked: {}, seeds: {} });
    useTileCellTabs
      .getState()
      .update(TEAM, (all) => new Map(all).set(BOARD, { keys: [BOARD, NOTES], active: BOARD }));
    focusIn(BOARD);
  }
  const groupName = (cell: string) => tileGroupsOf(TEAM)?.find((g) => g.tileId === cell)?.name;

  it("keeps its name and lock; the tile the tab makes has neither", () => {
    seedBoardShown();
    expect(renameTileGroup(TEAM, BOARD, "Build")).toMatchObject({ ok: true });
    useTileGroupNames.getState().lock(TEAM, BOARD, true);
    expect(moveFocusedTabToward("down")).toBe(true);
    // The group the board left is the notes' tile now; the board is a tile of its own.
    expect(tabsOf(cells(), NOTES).keys).toEqual([NOTES]);
    expect(groupName(NOTES)).toBe("Build");
    expect(isGroupLocked(TEAM, NOTES)).toBe(true);
    expect(groupName(BOARD)).not.toBe("Build");
    expect(isGroupLocked(TEAM, BOARD)).toBe(false);
  });

  it("undo gives the name and lock back to the tile it renames back, and redo moves them again", () => {
    seedBoardShown();
    expect(renameTileGroup(TEAM, BOARD, "Build")).toMatchObject({ ok: true });
    useTileGroupNames.getState().lock(TEAM, BOARD, true);
    expect(moveFocusedTabToward("down")).toBe(true);
    expect(undoTileLayout()).toBe(true);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(groupName(BOARD)).toBe("Build");
    expect(isGroupLocked(TEAM, BOARD)).toBe(true);
    expect(isGroupLocked(TEAM, NOTES)).toBe(false);
    expect(redoTileLayout()).toBe(true);
    expect(groupName(NOTES)).toBe("Build");
    expect(isGroupLocked(TEAM, NOTES)).toBe(true);
  });

  it("keeps its default name, and the tile the tab makes gets another", () => {
    seedBoardShown();
    const before = groupName(BOARD);
    expect(moveFocusedTabToward("down")).toBe(true);
    expect(groupName(NOTES)).toBe(before);
    expect(groupName(BOARD)).not.toBe(before);
  });
});

describe("tile groups span", () => {
  // The board over the plan in col 1; the spec alone in col 2; the workspace in col 3.
  const COLS: MosaicNode = {
    kind: "split",
    axis: "row",
    sizes: [40, 30, 30],
    children: [
      { kind: "split", axis: "column", sizes: [50, 50], children: [leaf(BOARD), leaf(PLAN)] },
      leaf(SPEC),
      leaf("w1"),
    ],
  };
  const said = () => status.post.mock.calls.map(([line]) => line.text);

  it("spans the next column in its band, and the opposite arrow gives it back exactly", () => {
    seed(COLS, PLAN);
    expect(spanFocusedGroupToward("right")).toBe(true);
    // The plan spans cols 1 and 2 at the bottom; the spec keeps the top of col 2.
    expect(tree()).toMatchObject({
      axis: "row",
      children: [
        {
          axis: "column",
          sizes: [50, 50],
          children: [{ axis: "row", children: [leaf(BOARD), leaf(SPEC)] }, leaf(PLAN)],
        },
        leaf("w1"),
      ],
    });
    expect((tree() as { sizes: number[] }).sizes[0]).toBeCloseTo(70);
    expect(client.saveLayout.mock.calls.at(-1)?.[2]).toEqual({ gesture: "tile.spanKey" });
    expect(spanFocusedGroupToward("left")).toBe(true);
    expect(tree()).toEqual(COLS);
    expect(undo.record).toHaveBeenCalledTimes(2);
    expect(focused()).toBe(PLAN);
  });

  it("never covers a workspace's own tile: the tree would take it back", () => {
    seed(COLS, SPEC);
    expect(spanFocusedGroupToward("right")).toBe(true);
    expect(tree()).toEqual(COLS);
    expect(said()).toEqual([NOTHING_TO_SPAN]);
    expect(undo.record).not.toHaveBeenCalled();
  });

  describe("covering", () => {
    // The workspace, col 1 of the board over the plan, the spec, then the notes alone.
    const WIDE: MosaicNode = {
      kind: "split",
      axis: "row",
      sizes: [25, 25, 25, 25],
      children: [
        leaf("w1"),
        { kind: "split", axis: "column", sizes: [50, 50], children: [leaf(BOARD), leaf(PLAN)] },
        leaf(SPEC),
        leaf(NOTES),
      ],
    };
    const covering = () => {
      seed(WIDE, SPEC);
      useTileCellTabs
        .getState()
        .update(TEAM, (all) => new Map(all).set(NOTES, { keys: [NOTES, SHELL], active: SHELL }));
      expect(spanFocusedGroupToward("right")).toBe(true);
    };

    it("covers a group the band holds whole: it leaves the tree with its tabs kept and held", () => {
      covering();
      expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN, SPEC]);
      expect(coveredBy(TEAM, tree(), SPEC).map((c) => c.group)).toEqual([
        { cell: NOTES, tabs: { keys: [NOTES, SHELL], active: SHELL } },
      ]);
      expect([...coveredTileKeys()].sort()).toEqual([NOTES, SHELL].sort());
      expect(isKeptByPredicate(SHELL)).toBe(true);
    });

    it("names a covered group as a group, never by its shown tab, in its chip and tile_list", () => {
      covering();
      const [group] = coveredGroupsOf(TEAM, SPEC);
      expect(group?.cell).toBe(NOTES);
      // Its shell tab is shown, but the name is the group's memorable default, as on screen.
      expect(group?.name).not.toBe(tileNameOf(TEAM, SHELL));
      expect(group?.name).toBe(defaultGroupName(groupSeedOf(NOTES), new Set()));
      expect(tileGroupsOf(TEAM)?.find((g) => g.tileId === NOTES)).toMatchObject({
        name: group?.name,
        nameIsDefault: true,
      });
    });

    it("the opposite arrow, or the chip, uncovers it where it was, tabs and all", () => {
      covering();
      expect(spanFocusedGroupToward("left")).toBe(true);
      expect(tree()).toEqual(WIDE);
      expect(tabsOf(cells(), NOTES)).toEqual({ keys: [NOTES, SHELL], active: SHELL });
      expect(coveredTileKeys().size).toBe(0);
      covering();
      expect(uncoverGroup(TEAM, SPEC, NOTES)).toBe(true);
      expect(tree()).toEqual(WIDE);
      expect(uncoverGroup(TEAM, SPEC, NOTES)).toBe(false);
    });

    it("a change around it gives the covered group back to the tree, never losing it", () => {
      covering();
      // The board moves into the spec's column: the tree is no longer the span's.
      expect(moveGroup(TEAM, BOARD, "right")).toBe(true);
      expect(leafWorkspaceIds(tree())).toContain(NOTES);
      expect(tabsOf(cells(), NOTES)).toEqual({ keys: [NOTES, SHELL], active: SHELL });
      expect(coveredTileKeys().size).toBe(0);
    });
  });

  it("still gives back after a divider moves, but not after the tree changes", () => {
    seed(COLS, PLAN);
    expect(spanFocusedGroupToward("right")).toBe(true);
    s().setForegroundNodeSizes(TEAM, [], [60, 40]);
    expect(spanFocusedGroupToward("left")).toBe(true);
    expect(tree()).toEqual(COLS);
    expect(spanFocusedGroupToward("right")).toBe(true);
    // An agent moves the board, so the span's tree is gone and the plan keeps the focus: left
    // has nowhere to go.
    expect(moveGroup(TEAM, BOARD, "right", { kind: "agent", id: "dev" })).toBe(true);
    status.post.mockClear();
    expect(spanFocusedGroupToward("left")).toBe(true);
    expect(said()).toEqual([NOTHING_TO_SPAN]);
  });
});

describe("tile groups move", () => {
  // BOARD joins PLAN's column, below it, and PLAN takes BOARD's width.
  const JOINED: MosaicNode = {
    kind: "split",
    axis: "row",
    sizes: [40, 60],
    children: [
      leaf("w1"),
      { kind: "split", axis: "column", sizes: [50, 50], children: [leaf(PLAN), leaf(BOARD)] },
    ],
  };

  it("into the next column, tabs kept, focus following, and records once", () => {
    seed();
    expect(moveFocusedGroupToward("right")).toBe(true);
    expect(tree()).toEqual(JOINED);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
    expect(focused()).toBe(BOARD);
    expect(client.saveLayout.mock.calls.at(-1)?.[2]).toEqual({ gesture: "tile.moveKey" });
    expect(undo.record).toHaveBeenCalledOnce();
  });

  it("off into a column of its own at the window's edge, and nowhere at a column's end", () => {
    seed();
    expect(moveFocusedGroupToward("right")).toBe(true);
    expect(moveFocusedGroupToward("right")).toBe(true);
    expect(tree()).toEqual({ ...TREE, children: [leaf("w1"), leaf(PLAN), leaf(BOARD)] });
    seed(TREE, PLAN);
    expect(moveFocusedGroupToward("right")).toBe(true);
    expect(moveFocusedGroupToward("up")).toBe(true);
    expect(tree()).toEqual(TREE);
    expect(client.saveLayout).not.toHaveBeenCalled();
  });

  it("from the menu, any group; an agent's move is its own step and never takes the focus", () => {
    seed();
    expect(moveGroup(TEAM, PLAN, "left")).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(tree()).toMatchObject({ sizes: [40, 60], children: [{}, { axis: "column" }] });
    expect(focused()).toBe(PLAN);
    expect(moveGroup(TEAM, "gone", "right")).toBe(false);
    const agent = { kind: "agent", id: "dev" } as const;
    // BOARD, at the top of its column, joins w1's above it.
    expect(moveGroup(TEAM, BOARD, "left", agent)).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual([BOARD, "w1", PLAN]);
    expect(focused()).toBe(PLAN);
    expect(undo.record).toHaveBeenCalledTimes(2);
    expect(undo.record.mock.calls.at(-1)?.[2]).toEqual(agent);
  });
});

describe("sizes even out", () => {
  it("every split at once, as one recorded step", () => {
    seed({
      kind: "split",
      axis: "row",
      sizes: [70, 30],
      children: [
        leaf("w1"),
        { kind: "split", axis: "column", sizes: [20, 80], children: [leaf(BOARD), leaf(PLAN)] },
      ],
    });
    expect(evenOutTiles(TEAM)).toBe(true);
    expect(tree()).toMatchObject({ sizes: [50, 50], children: [{}, { sizes: [50, 50] }] });
    expect(client.saveLayout.mock.calls.at(-1)?.slice(2, 4)).toEqual([
      { gesture: "sizes.evenOut" },
      { op: "evenOut" },
    ]);
    expect(undo.record).toHaveBeenCalledOnce();
  });

  it("changes nothing on even sizes", () => {
    const even = { ...TREE, sizes: [100 / 3, 100 / 3, 100 / 3] };
    seed(even);
    expect(evenOutTiles(TEAM)).toBe(true);
    expect(tree()).toEqual(even);
    expect(client.saveLayout).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("Arrange", () => {
  const third = 100 / 3;
  const notesKept = () =>
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
  const saved = () => client.saveLayout.mock.calls.at(-1)?.[2];

  it("lays the tiles out side by side, evenly, in order, each keeping its tabs", () => {
    seed();
    expect(arrangeTiles("columns", TEAM)).toBe(true);
    expect(tree()).toEqual({
      kind: "split",
      axis: "row",
      sizes: [third, third, third],
      children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
    });
    notesKept();
    expect(saved()).toEqual({ gesture: "layout.preset" });
    expect(undo.record).toHaveBeenCalledOnce();
  });

  it("stacks the tiles, evenly, in order, each keeping its tabs", () => {
    seed();
    expect(arrangeTiles("rows", TEAM)).toBe(true);
    expect(tree()).toEqual({
      kind: "split",
      axis: "column",
      sizes: [third, third, third],
      children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
    });
    notesKept();
    expect(undo.record).toHaveBeenCalledOnce();
  });

  it("lays the tiles out as a grid, row by row, each keeping its tabs", () => {
    seed();
    expect(arrangeTiles("grid", TEAM)).toBe(true);
    expect(tree()).toEqual({
      kind: "split",
      axis: "column",
      sizes: [50, 50],
      children: [
        { kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf(BOARD)] },
        leaf(PLAN),
      ],
    });
    notesKept();
    expect(undo.record).toHaveBeenCalledOnce();
  });

  it("is one undo step, and an undo puts the layout before it back", () => {
    seed();
    arrangeTiles("grid", TEAM);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tree()).toEqual(TREE);
    notesKept();
    expect(undoTileLayout(TEAM)).toBe(false);
  });

  it("changes nothing when the tiles are already so", () => {
    const even: MosaicNode = { ...TREE, sizes: [third, third, third] } as MosaicNode;
    seed(even);
    expect(arrangeTiles("columns", TEAM)).toBe(true);
    expect(tree()).toEqual(even);
    expect(client.saveLayout).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("⌘⇧L steps Side by side → Stacked → Grid → Side by side, one undo step a press", () => {
    seed();
    const steps = [1, 2, 3, 4].map(() => {
      expect(cycleTileArrangement(TEAM)).toBe(true);
      return presetOfTree(tree()!);
    });
    expect(steps).toEqual(["columns", "rows", "grid", "columns"]);
    notesKept();
    expect(undo.record).toHaveBeenCalledTimes(4);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(presetOfTree(tree()!)).toBe("grid");
  });

  it("⌘⇧L toggles two tiles between Side by side and Stacked, Grid not offered", () => {
    seed({ kind: "split", axis: "row", sizes: [70, 30], children: [leaf("w1"), leaf(BOARD)] });
    const steps = [1, 2, 3].map(() => {
      expect(cycleTileArrangement(TEAM)).toBe(true);
      return { preset: presetOfTree(tree()!), axis: (tree() as { axis?: string }).axis };
    });
    expect(steps).toEqual([
      { preset: "columns", axis: "row" },
      { preset: "rows", axis: "column" },
      { preset: "columns", axis: "row" },
    ]);
    expect(undo.record).toHaveBeenCalledTimes(3);
  });
});

describe("a tile's view", () => {
  afterEach(() => useTileExpand.setState({ byTeam: {} }));

  const view = () => useTileExpand.getState().byTeam[TEAM];

  it("goes full width and back, nothing saved; full height with no column claims the key only", () => {
    seed(TREE, PLAN);
    expect(toggleTileExpand(TEAM, undefined, "width")).toBe(true);
    expect(view()).toEqual({ cell: PLAN, mode: "width" });
    expect(toggleTileExpand(TEAM, undefined, "width")).toBe(true);
    expect(useTileExpand.getState().byTeam).toEqual({});
    expect(toggleTileExpand(TEAM, undefined, "height")).toBe(true);
    expect(useTileExpand.getState().byTeam).toEqual({});
    expect(client.saveLayout).not.toHaveBeenCalled();
    // The expand and its restore, each a step; full height with nothing to hide none.
    expect(undo.record).toHaveBeenCalledTimes(2);
  });

  it("is undone and redone as a layout step, with no line offered", async () => {
    seed(TREE, PLAN);
    expect(toggleTileExpand(TEAM, undefined, "width")).toBe(true);
    expect(nextLayoutUndo(KEY)?.after.view).toEqual({ cell: PLAN, mode: "width" });
    await settle();
    expect(status.post).not.toHaveBeenCalled();
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(view()).toBeUndefined();
    expect(redoTileLayout(TEAM)).toBe(true);
    expect(view()).toEqual({ cell: PLAN, mode: "width" });
    expect(client.saveLayout).not.toHaveBeenCalled();
  });

  it("⇧⌘M with focus in a workspace's group expands that group, as its header's box does, and again restores", () => {
    seed(TREE, PLAN);
    focusIn("w1");
    // Unnamed, the store's own call still refuses a workspace leaf: the key names the group.
    expect(toggleTileExpand(TEAM, undefined, "fill")).toBe(false);
    expect(toggleFocusedGroupExpand()).toBe(true);
    expect(view()).toEqual({ cell: "w1", mode: "fill" });
    expect(toggleFocusedGroupExpand()).toBe(true);
    expect(view()).toBeUndefined();
    // A tile beside it expands the same way.
    focusIn(PLAN);
    expect(toggleFocusedGroupExpand()).toBe(true);
    expect(view()).toEqual({ cell: PLAN, mode: "fill" });
  });

  it("expands a workspace's leaf named by its group's □, its terminals' group, and restores it", () => {
    seed(TREE, PLAN);
    expect(toggleTileExpand(TEAM, "w1")).toBe(true);
    expect(view()).toEqual({ cell: "w1", mode: "fill" });
    expect(toggleTileExpand(TEAM, "w1")).toBe(true);
    expect(view()).toBeUndefined();
  });

  it("restored from the chip or Esc is a step too", () => {
    seed(TREE, PLAN);
    expect(toggleTileExpand(TEAM)).toBe(true);
    restoreTileView(TEAM);
    expect(view()).toBeUndefined();
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(view()).toEqual({ cell: PLAN, mode: "fill" });
  });

  describe("⇧⌘M with no scope named, in a workspace's own tree", () => {
    const W2 = workspaceKey(TEAM, ws("w2"));
    const own: MosaicNode = {
      kind: "split",
      axis: "row",
      sizes: [50, 50],
      children: [leaf("w2"), leaf(SPEC)],
    };
    beforeEach(() => {
      seed(TREE, PLAN, [ws("w1"), ws("w2")]);
      useViewerStore.setState({
        workspaceTileLayout: { [W2]: own },
        boundWorkspaceKeys: [W2],
      } as never);
      // No slot area holds focus (a press in a tile body leaves none), so the scope reads as the team's.
      setFocusedAreaScopeReader(() => null);
      feedFocus(W2);
    });
    afterEach(() => {
      setFocusedAreaScopeReader(() => null);
      useViewerStore.setState({ workspaceTileLayout: {}, boundWorkspaceKeys: [] } as never);
    });

    it("expands the group holding keyboard focus in the area's own tree, and again restores it", () => {
      focusIn(SPEC);
      expect(toggleFocusedGroupExpand()).toBe(true);
      expect(useTileExpand.getState().byTeam).toEqual({ [W2]: { cell: SPEC, mode: "fill" } });
      expect(toggleFocusedGroupExpand()).toBe(true);
      expect(useTileExpand.getState().byTeam).toEqual({});
    });

    it("finds the group the tile-focus store holds when no element does", () => {
      // One tile in the window holds focus: the team's tile lets go as this one takes it.
      useTileFocus.getState().blurTiles(TEAM);
      useTileFocus.getState().focusTile(W2, SPEC);
      expect(toggleFocusedGroupExpand()).toBe(true);
      expect(useTileExpand.getState().byTeam).toEqual({ [W2]: { cell: SPEC, mode: "fill" } });
    });
  });

  it("comes back with the tile a closed tile's undo brings back", async () => {
    seed(TREE, PLAN);
    expect(toggleTileExpand(TEAM)).toBe(true);
    expect(await closeTileIn(TEAM, PLAN)).toBe(true);
    // The host ends an expand whose cell left; the step already holds none.
    useTileExpand.getState().restore(TEAM);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tree()).toEqual(TREE);
    expect(view()).toEqual({ cell: PLAN, mode: "fill" });
  });
});

describe("a tile closes", () => {
  it("comes back with one ⇧⌘T, every tab it held, the one it showed shown", async () => {
    seed();
    expect(await closeTileIn(TEAM, BOARD)).toBe(true);
    expect(leafWorkspaceIds(tree())).not.toContain(BOARD);
    // The close is one step; the reopen is a step of its own.
    expect(undo.record).toHaveBeenCalledOnce();
    expect(reopenLastClosed()).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
  });

  it("every tab after one ask; the tile beside takes its space and focus, one step", async () => {
    seed();
    setTileFileDirty(NOTES, true);
    asker.confirmEnd.mockResolvedValueOnce(true);
    expect(await closeTileIn(TEAM, BOARD)).toBe(true);
    expect(asker.confirmEnd).toHaveBeenCalledOnce();
    // The workspace beside takes the board's space and the focus, as with its last tab's close.
    expect(tree()).toEqual({ ...TREE, sizes: [70, 30], children: [leaf("w1"), leaf(PLAN)] });
    expect(isTileFileDirty(NOTES)).toBe(false);
    expect(focused()).toBeNull();
    expect(s().activeWorkspace[TEAM]).toBe("w1");
    expect(client.saveLayout.mock.calls.at(-1)?.[2]).toEqual({ gesture: "sizes.closeTile" });
    expect(undo.record).toHaveBeenCalledOnce();
    expect(nextLayoutUndo(KEY)).not.toBeNull();
  });

  it("keeps the whole tile when the ask is cancelled", async () => {
    seed();
    setTileFileDirty(NOTES, true);
    asker.confirmEnd.mockResolvedValueOnce(false);
    expect(await closeTileIn(TEAM, BOARD)).toBe(false);
    expect(tree()).toEqual(TREE);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
    expect(isTileFileDirty(NOTES)).toBe(true);
    expect(client.saveLayout).not.toHaveBeenCalled();
    setTileFileDirty(NOTES, false);
  });

  it("closes the focused tile by key, and a workspace's by its group close", async () => {
    seed(TREE, PLAN);
    expect(closeFocusedTile()).toBe(true);
    await settle();
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD]);
    // The last workspace tile closes too: the workspace stays listed, and none is active.
    expect(await closeTileIn(TEAM, "w1")).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual([BOARD]);
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBeUndefined();
    seed(TREE, "w1");
    expect(closeFocusedTile()).toBe(false);
  });
});

describe("an agent's tile change keeps the person's keyboard focus", () => {
  /** The right pane's chat, outside every tile, where the person is typing. Focus moves an earlier
   *  test queued land first, so only this test's change can move it. */
  async function typingInChat() {
    await frames();
    const chat = document.body.appendChild(document.createElement("textarea"));
    chat.setAttribute("aria-label", "chat");
    chat.focus();
    return chat;
  }

  it("closing a whole tile leaves focus in the chat", async () => {
    seed(TREE, BOARD);
    draw(BOARD);
    const chat = await typingInChat();
    expect(await closeTileIn(TEAM, BOARD, { keepFocus: true })).toBe(true);
    await frames();
    expect(leafWorkspaceIds(tree())).toEqual(["w1", PLAN]);
    expect(document.activeElement).toBe(chat);
  });

  it("closing a tab leaves focus in the chat, though the store still holds the tile focused", async () => {
    seed(TREE, BOARD);
    draw(BOARD);
    const chat = await typingInChat();
    // Focus left the tiles, so the feed blurred them; the store holds the tile focused again, as
    // it does when the close comes from a key the tile itself took.
    useTileFocus.getState().focusTile(TEAM, BOARD);
    expect(focused()).toBe(BOARD);
    const result = await closeTabInTiles(TEAM, BOARD, NOTES, { keepFocus: true });
    expect(result?.closed).toBe(true);
    await frames();
    expect(document.activeElement).toBe(chat);
  });

  it("still moves focus beside when the person was in the tile it closes", async () => {
    seed(TREE, BOARD);
    draw(BOARD);
    expect(domFocus()[0]).toBe(BOARD);
    expect(await closeTileIn(TEAM, BOARD, { keepFocus: true })).toBe(true);
    expect(s().activeWorkspace[TEAM]).toBe("w1");
  });
});

describe("layout undo and redo", () => {
  const ROW = (...ids: string[]) => leafWorkspaceIds(tree()).join() === ids.join();
  const said = () => status.post.mock.calls.map(([line]) => line.text);

  it("undoes and redoes a move, an even out and a resize, each as one step", () => {
    seed();
    expect(moveFocusedGroupToward("right")).toBe(true);
    const moved = tree();
    expect(evenOutTiles(TEAM)).toBe(true);
    expect(resizeTileSplit(TEAM, [], [60, 40])).toBe(true);
    expect(tree()).toMatchObject({ sizes: [60, 40] });
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tree()).toMatchObject({ sizes: [50, 50] });
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tree()).toEqual(moved);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tree()).toEqual(TREE);
    expect(client.saveLayout.mock.calls.at(-1)?.[2]).toEqual({ gesture: "layout.undo" });
    expect(redoTileLayout(TEAM)).toBe(true);
    expect(tree()).toEqual(moved);
    expect(client.saveLayout.mock.calls.at(-1)?.[2]).toEqual({ gesture: "layout.redo" });
    expect(redoTileLayout(TEAM)).toBe(true);
    expect(tree()).toMatchObject({ sizes: [50, 50] });
  });

  it("undoes a tab move and a closed tile, tabs and all", async () => {
    seed();
    expect(moveFocusedTabToward("right")).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toContain(NOTES);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
    expect(await closeTileIn(TEAM, PLAN)).toBe(true);
    expect(ROW("w1", BOARD)).toBe(true);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tree()).toEqual(TREE);
  });

  it("undoes an agent's change as its own step", () => {
    seed();
    const before = tileLayoutOf(TEAM);
    useTileCellTabs
      .getState()
      .update(TEAM, (now) => new Map(now).set(PLAN, { keys: [PLAN, SPEC], active: PLAN }));
    const agent = { kind: "agent", id: "dev" } as const;
    expect(recordTileLayoutChange(TEAM, before, agent)).toBe(true);
    expect(undo.record.mock.calls.at(-1)?.[2]).toEqual(agent);
    expect(nextLayoutUndo(KEY)?.by).toEqual(agent);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
  });

  it("applies nothing on a layout that changed since, and says so", () => {
    seed();
    expect(moveFocusedGroupToward("right")).toBe(true);
    // A change nothing recorded: the step no longer matches what is on screen.
    s().setForegroundNodeSizes(TEAM, [], [50, 50]);
    status.post.mockClear();
    client.saveLayout.mockClear();
    expect(undoTileLayout(TEAM)).toBe(false);
    expect(ROW("w1", PLAN, BOARD)).toBe(true);
    expect(client.saveLayout).not.toHaveBeenCalled();
    expect(said()).toEqual(["Nothing to undo: the layout changed since"]);
    expect(undoTileLayout(TEAM)).toBe(false);
    expect(said().at(-1)).toBe("Nothing to undo");
  });

  it("says Nothing to undo or redo when there is none", () => {
    seed();
    expect(undoTileLayout(TEAM)).toBe(false);
    expect(redoTileLayout(TEAM)).toBe(false);
    expect(said()).toEqual(["Nothing to undo", "Nothing to redo"]);
    expect(tree()).toEqual(TREE);
  });

  it("posts no Layout changed line after a layout change: ⌥⌘Z and the ⋯ menu undo it (SV-TW-331)", async () => {
    seed();
    expect(moveFocusedGroupToward("right")).toBe(true);
    await settle();
    expect(status.post).not.toHaveBeenCalled();
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tree()).toEqual(TREE);
    await settle();
    expect(status.post).not.toHaveBeenCalled();
  });

  describe("through the real status line", () => {
    let real: typeof import("@/shared/stores/status-line-store");
    const shown = () => real.getStatusLineState().line?.text ?? null;

    beforeEach(async () => {
      real = await vi.importActual("@/shared/stores/status-line-store");
      status.post.mockImplementation(real.postStatusLine);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    });

    afterEach(() => {
      vi.useRealTimers();
      real.resetStatusLineForTests();
      status.post.mockReset();
    });

    it("shows nothing after a layout change, and a Nothing to undo reply still goes blank", async () => {
      seed();
      expect(undoTileLayout(TEAM)).toBe(false);
      expect(shown()).toBe("Nothing to undo");
      await vi.advanceTimersByTimeAsync(real.STATUS_LINE_MS);
      expect(shown()).toBeNull();
      expect(moveFocusedGroupToward("right")).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toBeNull();
      expect(real.getStatusLineState().waiting).toEqual([]);
    });

    it("answers a later attempt, and goes blank after it", async () => {
      seed();
      expect(moveFocusedGroupToward("right")).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toBeNull();
      s().setForegroundNodeSizes(TEAM, [], [50, 50]);
      expect(undoTileLayout(TEAM)).toBe(false);
      expect(shown()).toBe("Nothing to undo: the layout changed since");
      expect(undoTileLayout(TEAM)).toBe(false);
      expect(shown()).toBe("Nothing to undo");
      await vi.advanceTimersByTimeAsync(real.STATUS_LINE_UNDO_MS);
      expect(shown()).toBeNull();
    });
  });
});

describe("a focus move nobody asked for", () => {
  const agent = { kind: "agent", id: "dev" } as const;

  it("an agent's open leaves the person typing in another tile, and the store with them", async () => {
    seed(TREE, PLAN);
    draw(PLAN);
    const typing = document.activeElement;
    // The notes are a tab of the board: the open shows them there.
    expect(asAgent(() => tryOpenKeyInTiles(TEAM, NOTES, { by: agent }))).toBe("opened");
    await frames();
    expect(tabsOf(cells(), BOARD).active).toBe(NOTES);
    expect(document.activeElement).toBe(typing);
    expect(domFocus()[0]).toBe(PLAN);
    expect(focused()).toBe(PLAN);
  });

  it("an open inside an agent's change leaves the person in a workspace's terminal", async () => {
    seed(TREE, "w1");
    draw();
    terminalOf("w1")?.focus();
    const typing = document.activeElement;
    expect(asAgent(() => tryOpenKeyInTiles(TEAM, SPEC))).toBe("opened");
    await frames();
    expect(document.activeElement).toBe(typing);
    expect(focused()).toBe("w1");
  });

  it("an agent's open lands when nothing holds the keyboard", async () => {
    seed(TREE, PLAN);
    draw();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(asAgent(() => tryOpenKeyInTiles(TEAM, NOTES, { by: agent }))).toBe("opened");
    await frames();
    expect(domFocus()[0]).toBe(BOARD);
    expect(focused()).toBe(BOARD);
  });

  it("an agent's open takes the keyboard from the agent's own tile, where the person talks to it", async () => {
    seed(TREE, PLAN);
    draw(PLAN);
    // The person types in PLAN, standing in for the asking agent's own tile.
    expect(asAgent(() => tryOpenKeyInTiles(TEAM, NOTES, { by: agent }), PLAN)).toBe("opened");
    await frames();
    expect(domFocus()[0]).toBe(BOARD);
    expect(focused()).toBe(BOARD);
  });

  it("another agent's open still leaves the person in that tile", async () => {
    seed(TREE, PLAN);
    draw(PLAN);
    const typing = document.activeElement;
    expect(asAgent(() => tryOpenKeyInTiles(TEAM, NOTES, { by: agent }), AGENT)).toBe("opened");
    await frames();
    expect(document.activeElement).toBe(typing);
    expect(focused()).toBe(PLAN);
  });

  it("an agent's close leaves the person typing in another tile, after the close's wait", async () => {
    seed(TREE, PLAN);
    draw(PLAN);
    const typing = document.activeElement;
    // The board shows the notes; the close asks first (it waits), then moves focus.
    expect(asAgent(() => closeKeyInTiles(TEAM, NOTES))).toBe(true);
    await settle();
    await frames();
    expect(tabsOf(cells(), BOARD).keys).not.toContain(NOTES);
    expect(document.activeElement).toBe(typing);
    expect(focused()).toBe(PLAN);
  });

  it("the person's own open still takes the keyboard from another tile", async () => {
    seed(TREE, PLAN);
    draw(PLAN);
    expect(tryOpenKeyInTiles(TEAM, NOTES)).toBe("opened");
    await frames();
    expect(domFocus()[0]).toBe(BOARD);
    expect(focused()).toBe(BOARD);
  });
});

describe("a tab key with no other tab to show", () => {
  it("shows the blocked cue on the focused tile, and changes nothing", () => {
    seed(TREE, PLAN);
    draw(PLAN);
    const before = cells();
    expect(stepFocusedTab("next")).toBe(true);
    expect(pickFocusedTab(3)).toBe(true);
    expect(cells()).toBe(before);
    const frame = queryShown(`[data-tile-shown="true"] [data-tile-frame="${PLAN}"]`);
    expect(frame?.classList.contains("blocked-nav-pulse")).toBe(true);
  });
});

describe("layout undo over a change nobody records", () => {
  it("still undoes the step before a page changed in place", () => {
    seed(TREE, BOARD);
    expect(moveGroup(TEAM, BOARD, "right")).toBe(true);
    const moved = leafWorkspaceIds(tree());
    // The notes page goes to the spec in place: the open records nothing.
    expect(tryOpenKeyInTiles(TEAM, SPEC, { replace: NOTES })).toBe("opened");
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, SPEC]);
    expect(undoTileLayout()).toBe(true);
    expect(leafWorkspaceIds(tree())).not.toEqual(moved);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, SPEC]);
  });
});

describe("keyboard focus", () => {
  it("lands on the shown tab's frame, not the tile's first one", async () => {
    seed(TREE, PLAN);
    // The board shows its second tab, so its first frame is a hidden body's.
    draw(PLAN);
    expect(focusTileToward("left")).toBe(true);
    await frames();
    expect(domFocus()).toEqual([BOARD, NOTES]);
  });

  it("lands in a workspace tile's terminal with the terminal pane hidden", async () => {
    seed(TREE, BOARD);
    useViewerStore.setState({ terminalVisible: false });
    draw(BOARD);
    expect(focusTileToward("left")).toBe(true);
    await frames();
    expect(document.activeElement).toBe(terminalOf("w1"));
    expect(domFocus()).toEqual(["w1", "w1"]);
  });

  it("lands on a workspace tile's shown tab when it has no terminal", async () => {
    seed(TREE, BOARD);
    useViewerStore.setState({ terminalVisible: false });
    // Its terminal isn't mounted yet.
    draw(BOARD, { terminals: false });
    expect(focusTileToward("left")).toBe(true);
    await frames();
    expect(domFocus()).toEqual(["w1", "w1"]);
    // A joined tab is shown, so its terminal's body is hidden.
    seed(TREE, BOARD);
    useViewerStore.setState({ terminalVisible: false });
    useTileCellTabs.getState().update(TEAM, (byCell) => {
      const next = new Map(byCell);
      next.set("w1", { keys: ["w1", SPEC], active: SPEC });
      return next;
    });
    draw(BOARD);
    expect(focusTileToward("left")).toBe(true);
    await frames();
    expect(domFocus()).toEqual(["w1", SPEC]);
  });

  it("stays put when a newer switch makes another workspace current first", async () => {
    seed(TREE, BOARD, [ws("w1"), ws("w2")]);
    useViewerStore.setState({ terminalVisible: false });
    draw(BOARD);
    const before = document.activeElement;
    expect(focusTileToward("left")).toBe(true);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: "w2" } });
    await frames();
    expect(document.activeElement).toBe(before);
  });

  it("stays put when a newer activation of the same workspace lands first", async () => {
    seed(TREE, BOARD);
    useViewerStore.setState({ terminalVisible: false });
    draw(BOARD);
    const before = document.activeElement;
    expect(focusTileToward("left")).toBe(true);
    // w1 stays current, but a newer activation asks to leave focus where it is.
    activateAndFocus({ teamKey: TEAM, workspaceId: "w1", focus: "preserve-focus" });
    await frames();
    expect(document.activeElement).toBe(before);
  });

  it("never lands in a warm team hidden behind this one", async () => {
    seed(TREE, PLAN);
    draw(PLAN);
    // A hidden team's tiles first in the document, the same keys as this team's.
    const hidden = document.createElement("div");
    hidden.style.display = "none";
    hidden.append(...[...document.body.children].map((child) => child.cloneNode(true)));
    document.body.prepend(hidden);
    shownTab(PLAN)?.focus();
    expect(focusTileToward("left")).toBe(true);
    await frames();
    expect(domFocus()).toEqual([BOARD, NOTES]);
    expect(hidden.contains(document.activeElement)).toBe(false);
  });

  it("follows the tab that pick and step show", async () => {
    seed();
    draw(BOARD);
    expect(pickFocusedTab(1)).toBe(true);
    draw();
    await frames();
    expect(domFocus()).toEqual([BOARD, BOARD]);
    expect(stepFocusedTab("next")).toBe(true);
    draw();
    await frames();
    expect(domFocus()).toEqual([BOARD, NOTES]);
  });

  it("reaches a tile split off once it renders, so the next key acts on it", async () => {
    seed(TREE, PLAN);
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[PLAN, { keys: [PLAN, NOTES], active: NOTES }]]));
    draw(PLAN);
    expect(moveFocusedTabToward("right")).toBe(true);
    draw();
    await frames();
    expect(domFocus()[0]).toBe(NOTES);
    expect(closeFocusedTab()).toBe(true);
    await settle();
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
  });
});

describe("the surface other tile ops build on", () => {
  it("names the tile the keys act on: keyboard focus first, then the focus store", () => {
    seed();
    expect(focusedTileOf(TEAM)).toBe(BOARD);
    focusIn(PLAN);
    expect(focusedTileOf(TEAM)).toBe(PLAN);
    useViewerStore.setState({ foregroundLayout: {} as never });
    refetchTestLayout();
    expect(focusedTileOf(TEAM)).toBeNull();
  });

  it("names the tile a palette action acts on: the focused one, else the last focused tile", () => {
    seed(TREE, PLAN);
    useTileFocus.getState().focusTile(TEAM, BOARD);
    expect(actingTabTileOf(TEAM)).toBe(BOARD);
    // Focus goes to the palette: the tile focused last, past a workspace focused since.
    useTileFocus.getState().focusTile(TEAM, "w1");
    useTileFocus.getState().blurTiles(TEAM);
    expect(actingTabTileOf(TEAM)).toBe(BOARD);
    // A tile that has left the tree is not it.
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: { kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf(PLAN)] },
        },
      } as never,
    });
    refetchTestLayout();
    expect(actingTabTileOf(TEAM)).toBe(PLAN);
    useTileFocus.setState({ byTeam: {} });
    expect(actingTabTileOf(TEAM)).toBeNull();
  });

  it("a divider's release saves the split's sizes and records one layout step", () => {
    seed();
    expect(resizeTileSplit(TEAM, [], [50, 25, 25])).toBe(true);
    expect(tree()).toMatchObject({ kind: "split", sizes: [50, 25, 25] });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(nextLayoutUndo(KEY)?.before.tree).toMatchObject({ sizes: [40, 30, 30] });
    expect(nextLayoutUndo(KEY)?.after.tree).toMatchObject({ sizes: [50, 25, 25] });
    // The same sizes again are no change: no step is recorded.
    expect(resizeTileSplit(TEAM, [], [50, 25, 25])).toBe(false);
    expect(undo.record).toHaveLastReturnedWith(false);
  });

  it("a double-click's even-out or a key step saves the split's sizes and records nothing", () => {
    seed();
    expect(resizeTileSplit(TEAM, [], [50, 25, 25], { record: false })).toBe(false);
    expect(tree()).toMatchObject({ kind: "split", sizes: [50, 25, 25] });
    expect(undo.record).not.toHaveBeenCalled();
    expect(nextLayoutUndo(KEY)).toBeNull();
  });

  it("commits a layout once and records it under the layout undo key", () => {
    seed();
    expect(layoutUndoKeyOf(TEAM)).toBe(KEY);
    const next = {
      tree: tree(),
      cells: new Map([[BOARD, { keys: [NOTES, BOARD], active: NOTES }]]),
    };
    expect(commitTileLayout(TEAM, next, { gesture: "tab.reorder" })).toBe(true);
    expect(cells().get(BOARD)?.keys).toEqual([NOTES, BOARD]);
    expect(nextLayoutUndo(layoutUndoKeyOf(TEAM))?.after.tabs[BOARD]).toEqual([NOTES, BOARD]);
    expect(
      commitTileLayout(TEAM, { tree: tree(), cells: cells() }, { gesture: "tab.reorder" }),
    ).toBe(false);
  });

  it("commits a tab dragged out of a workspace's tile on a tree of that workspace alone", () => {
    seed(leaf("w1"), null);
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(tabsOf(cells(), "w1")).toEqual({ keys: ["w1", SPEC], active: SPEC });
    const dropped = dropAt(
      tileLayoutOf(TEAM),
      { kind: "tab", cell: "w1", key: SPEC },
      { tileId: "w1", side: "right" },
    );
    expect(commitTileLayout(TEAM, dropped!.layout, { gesture: "tile.dragSplit" })).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", SPEC]);
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1"]);
    expect(nextLayoutUndo(layoutUndoKeyOf(TEAM))).not.toBeNull();
  });
});

describe("tab keys in the focused tile", () => {
  it("pick and step show a tab and record nothing", () => {
    seed();
    expect(pickFocusedTab(1)).toBe(true);
    expect(cells().get(BOARD)?.active).toBe(BOARD);
    expect(stepFocusedTab("prev")).toBe(true);
    expect(cells().get(BOARD)?.active).toBe(NOTES);
    expect(nextLayoutUndo(KEY)).toBeNull();
  });

  it("shift reorders the shown tab and records it", () => {
    seed();
    expect(shiftFocusedTab(-1)).toBe(true);
    expect(cells().get(BOARD)?.keys).toEqual([NOTES, BOARD]);
    expect(nextLayoutUndo(KEY)?.before.tabs[BOARD]).toEqual([BOARD, NOTES]);
  });
});

describe("a tab moving to another window", () => {
  it("lets a tab go with no undo step and nothing for ⇧⌘T, and takes it back in its cell", () => {
    seed();
    expect(holdsTileTab(TEAM, NOTES)).toBe(true);
    const entry = letTileTabGo(TEAM, NOTES);
    expect(entry).toMatchObject({
      scopeId: TEAM,
      entry: { kind: "tab", tab: NOTES, tileKey: BOARD },
    });
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD]);
    expect(holdsTileTab(TEAM, NOTES)).toBe(false);
    expect(undo.record).not.toHaveBeenCalled();
    expect(client.closed).toEqual([]);
    expect(takeTileTabBack(entry!)).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
    expect(undo.record).not.toHaveBeenCalled();
    expect(client.closed).toEqual([]);
  });

  it("lets a tile's last tab go with its tile, and puts the tile back where it was", () => {
    seed(TREE, PLAN);
    const entry = letTileTabGo(TEAM, PLAN);
    expect(entry).toMatchObject({
      scopeId: TEAM,
      entry: { kind: "tile", tileKey: PLAN, tabs: [PLAN] },
    });
    expect(tree()).toEqual({ ...TREE, sizes: [40, 60], children: [leaf("w1"), leaf(BOARD)] });
    expect(client.saveLayout.mock.calls.at(-1)?.slice(2, 4)).toEqual([
      { gesture: "tab.close" },
      { op: "closeToNeighbour", leafId: PLAN },
    ]);
    expect(takeTileTabBack(entry!)).toBe(true);
    expect(tree()).toEqual(TREE);
    expect(undo.record).not.toHaveBeenCalled();
    expect(client.closed).toEqual([]);
  });

  it("lets a tab of a workspace's own tree go from there, and takes it back there", () => {
    seed();
    const W2 = workspaceKey(TEAM, ws("w2"));
    const own: MosaicNode = {
      kind: "split",
      axis: "row",
      sizes: [50, 50],
      children: [leaf("w2"), leaf(SPEC)],
    };
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: {
            ...TREE,
            sizes: [25, 25, 25, 25],
            children: [leaf("w1"), leaf("w2"), leaf(BOARD), leaf(PLAN)],
          },
        },
      } as never,
      workspaceTileLayout: { [W2]: own },
      boundWorkspaceKeys: [W2],
    } as never);
    expect(holdsTileTab(TEAM, SPEC)).toBe(true);
    const entry = letTileTabGo(TEAM, SPEC);
    expect(entry).toMatchObject({ scopeId: W2, entry: { kind: "tile", tileKey: SPEC } });
    expect(selectScopeTileRoot(s(), W2)).toEqual(leaf("w2"));
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(takeTileTabBack(entry!)).toBe(true);
    expect(selectScopeTileRoot(s(), W2)).toEqual(own);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    useViewerStore.setState({ workspaceTileLayout: {}, boundWorkspaceKeys: [] } as never);
  });

  it("lets go nothing no tile holds, and nothing with the flag off", async () => {
    seed();
    expect(letTileTabGo(TEAM, SPEC)).toBeNull();
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    expect(holdsTileTab(TEAM, NOTES)).toBe(false);
    expect(letTileTabGo(TEAM, NOTES)).toBeNull();
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
  });
});

describe("close and reopen", () => {
  it("closes the shown tab, and reopens it at its place", async () => {
    seed();
    focusIn(BOARD);
    expect(closeFocusedTab()).toBe(true);
    await settle();
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD]);
    expect(reopenLastClosed()).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
    expect(status.post).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringMatching(/^Reopened .* where it was/) }),
    );
  });

  it.each([
    ["placed", /^Reopened .* where it was/],
    ["replayed", /^Reopened [^,]*$/],
    ["dropped", /^Couldn't reopen /],
  ] as const)("says what the store made of the reopen once it is %s", async (outcome, said) => {
    seed();
    focusIn(BOARD);
    expect(closeFocusedTab()).toBe(true);
    // The close, then its Undo offer.
    await settle();
    await settle();
    // Each save the reopen sends resolves as the store replies.
    let reply: (placed: Placed) => void = () => {};
    client.saveLayout.mockImplementation((...args: unknown[]) => {
      keepClosed(...args);
      const [, , , gesture, closes = []] = args as [unknown, unknown, unknown, KitOp?, KitOp[]?];
      const placed = new Promise<Placed>((resolve) => (reply = resolve));
      for (const op of gesture ? [gesture, ...closes] : closes) client.placed.set(op, placed);
    });
    status.post.mockClear();
    expect(reopenLastClosed()).toBe(true);
    // Nothing is said before the reply: a write replayed on a newer head may land elsewhere.
    expect(status.post).not.toHaveBeenCalled();
    reply(outcome);
    await settle();
    expect(status.post).toHaveBeenCalledTimes(1);
    expect(status.post.mock.calls[0][0].text).toMatch(said);
  });

  it("closes a named tab under its own cause, remembered for ⇧⌘T", async () => {
    seed(TREE, PLAN);
    focusIn(BOARD);
    expect(await closeTabIn(TEAM, PLAN, PLAN, { gesture: "notFound.remove" })).toBe(true);
    const entry = client.closed.at(-1);
    expect(entry).toMatchObject({ kind: "tile", tileKey: PLAN, tabs: [PLAN] });
    expect(client.saveLayout.mock.calls.at(-1)?.slice(2)).toEqual([
      { gesture: "notFound.remove" },
      { op: "closeToNeighbour", leafId: PLAN },
      [{ op: "remember", entry }],
    ]);
    expect(await closeTabIn(TEAM, PLAN, PLAN, { gesture: "notFound.remove" })).toBe(false);
  });

  it("closes the tile with its last tab, and reopens it where it was", async () => {
    seed(TREE, PLAN);
    focusIn(PLAN);
    expect(closeFocusedTab()).toBe(true);
    await settle();
    // The board beside takes the plan's space and focus; the workspace keeps its size.
    expect(tree()).toEqual({ ...TREE, sizes: [40, 60], children: [leaf("w1"), leaf(BOARD)] });
    expect(focused()).toBe(BOARD);
    const entry = client.closed.at(-1);
    expect(entry).toMatchObject({ kind: "tile", tileKey: PLAN, tabs: [PLAN] });
    // The close and what it remembers go in one write.
    expect(client.saveLayout.mock.calls.at(-1)?.slice(2)).toEqual([
      { gesture: "tile.closeKey" },
      { op: "closeToNeighbour", leafId: PLAN },
      [{ op: "remember", entry }],
    ]);
    undo.record.mockClear();
    expect(reopenLastClosed()).toBe(true);
    expect(tree()).toEqual(TREE);
    expect(focused()).toBe(PLAN);
    expect(undo.record).toHaveBeenCalledTimes(1);
    // And so do the reopen and the entry it takes.
    expect(client.saveLayout.mock.calls.at(-1)?.slice(2)).toEqual([
      { gesture: "tile.reopen" },
      { op: "reopen", entry, leafId: PLAN },
      [],
    ]);
    expect(client.closed).toEqual([]);
    expect(status.post.mock.calls.at(-1)?.[0].text).toMatch(/where it was, right of /);
  });

  it("leaves ⌘W to today's close when keyboard focus is not in the tile", () => {
    seed();
    expect(closeFocusedTab()).toBe(false);
    // A press into BOARD that takes no keyboard focus leaves the keyboard in PLAN: the keys act
    // on BOARD, the tile with the focus edge, and ⌘W closes no tile the keyboard isn't in.
    focusIn(PLAN);
    useTileFocus.getState().focusTile(TEAM, BOARD);
    expect(closeFocusedTab()).toBe(false);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(leafWorkspaceIds(tree())).toContain(PLAN);
    focusIn(BOARD);
    expect(closeFocusedTab()).toBe(true);
  });

  it("changes nothing when a close check refuses", async () => {
    seed();
    focusIn(BOARD);
    const off = registerBeforeClose(() => ({ closed: false, reason: "cancelled", fix: "" }));
    try {
      expect(closeFocusedTab()).toBe(true);
      await settle();
    } finally {
      off();
    }
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(nextLayoutUndo(KEY)).toBeNull();
    expect(reopenLastClosed()).toBe(false);
  });

  it("closes an agent's last tab as any tile closes: the neighbour takes the space and focus", async () => {
    const four: MosaicNode = {
      kind: "split",
      axis: "row",
      sizes: [10, 30, 20, 40],
      children: [leaf("w1"), leaf(BOARD), leaf(AGENT), leaf(PLAN)],
    };
    seed(four, AGENT);
    draw(AGENT);
    expect(closeFocusedTab()).toBe(true);
    await settle();
    expect(tree()).toEqual({
      ...four,
      sizes: [10, 50, 40],
      children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
    });
    expect(focused()).toBe(BOARD);
    expect(client.saveLayout.mock.calls.at(-1)?.slice(2, 4)).toEqual([
      { gesture: "tile.closeKey" },
      { op: "closeToNeighbour", leafId: AGENT },
    ]);
    expect(nextLayoutUndo(KEY)?.before.tree).toEqual(four);
    expect(reopenLastClosed()).toBe(true);
    expect(tree()).toEqual(four);
    expect(focused()).toBe(AGENT);
    expect(status.post.mock.calls.at(-1)?.[0].text).toMatch(/ where it was/);
  });

  it("reopens an agent tab its tile was named for, under the tile's new name", async () => {
    seed({ ...TREE, children: [leaf("w1"), leaf(BOARD), leaf(AGENT)] }, AGENT);
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[AGENT, { keys: [AGENT, PLAN], active: AGENT }]]));
    draw(AGENT);
    expect(closeFocusedTab()).toBe(true);
    await settle();
    // The tile is named for the tab it shows next.
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(reopenLastClosed()).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toContain(AGENT);
  });

  it("keeps a shell's tab when its close check refuses", async () => {
    seed();
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, SHELL], active: SHELL }]]));
    draw(BOARD);
    const off = registerBeforeClose(() => ({ closed: false, reason: "cancelled", fix: "" }));
    try {
      expect(closeFocusedTab()).toBe(true);
      await settle();
    } finally {
      off();
    }
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, SHELL]);
    expect(tree()).toEqual(TREE);
    expect(nextLayoutUndo(KEY)).toBeNull();
  });

  it("remembers the last closes only, oldest dropped first", async () => {
    seed();
    focusIn(BOARD);
    for (let i = 0; i <= CLOSED_KEPT; i++) {
      useTileCellTabs
        .getState()
        .update(
          TEAM,
          () =>
            new Map([
              [
                BOARD,
                { keys: [BOARD, `doc:acme:default/${i}.md`], active: `doc:acme:default/${i}.md` },
              ],
            ]),
        );
      closeFocusedTab();
      await settle();
    }
    let reopened = 0;
    while (reopenLastClosed()) {
      reopened++;
      useTileCellTabs.getState().update(TEAM, () => new Map());
    }
    expect(reopened).toBe(CLOSED_KEPT);
  });

  it("reopens a tab with no tree change, its reopen saved with the closed list alone", async () => {
    seed();
    focusIn(BOARD);
    expect(closeFocusedTab()).toBe(true);
    await settle();
    const entry = client.closed.at(-1);
    expect(entry).toMatchObject({ kind: "tab", tileKey: BOARD, tab: NOTES });
    undo.record.mockClear();
    expect(reopenLastClosed()).toBe(true);
    expect(client.saveLayout.mock.calls.at(-1)?.slice(1)).toEqual([
      TREE,
      { gesture: "tile.reopen" },
      undefined,
      [{ op: "reopen", entry, leafId: NOTES }],
    ]);
    expect(client.closed).toEqual([]);
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("reopens what another window closed, and forgets what is already open", () => {
    seed();
    const there: ClosedEntry = {
      kind: "tile",
      tileKey: PLAN,
      tabs: [PLAN],
      active: PLAN,
      place: null,
    };
    const gone: ClosedEntry = {
      kind: "tile",
      tileKey: "doc:acme:default/old.md",
      tabs: ["doc:acme:default/old.md"],
      active: "doc:acme:default/old.md",
      place: null,
    };
    client.closed = [gone, there];
    focusIn(BOARD);
    // The plan is on screen still, so its entry is skipped and the older one reopens.
    expect(reopenLastClosed()).toBe(true);
    expect(leafWorkspaceIds(tree())).toContain("doc:acme:default/old.md");
    expect(client.saveLayout.mock.calls.at(-1)?.slice(3)).toEqual([
      { op: "reopen", entry: gone, leafId: "doc:acme:default/old.md" },
      [{ op: "forget", entry: there }],
    ]);
    expect(client.closed).toEqual([]);
  });

  it("forgets what can't reopen even when nothing does", () => {
    seed();
    const there: ClosedEntry = {
      kind: "tile",
      tileKey: PLAN,
      tabs: [PLAN],
      active: PLAN,
      place: null,
    };
    client.closed = [there];
    focusIn(BOARD);
    expect(reopenLastClosed()).toBe(false);
    expect(tree()).toEqual(TREE);
    expect(client.saveLayout.mock.calls.at(-1)?.slice(3)).toEqual([
      undefined,
      [{ op: "forget", entry: there }],
    ]);
    expect(client.closed).toEqual([]);
    expect(nextLayoutUndo(KEY)).toBeNull();
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("brings back the last tile closed when no tile is left", async () => {
    const one: MosaicNode = { ...TREE, sizes: [40, 60], children: [leaf("w1"), leaf(PLAN)] };
    seed(one, PLAN);
    useTileCellTabs.setState({ byTeam: {} });
    focusIn(PLAN);
    expect(closeFocusedTab()).toBe(true);
    await settle();
    expect(tree()).toEqual(leaf("w1"));
    // A lone workspace tile has no tile to move to, so the key falls through to today's.
    expect(focusTileToward("left")).toBe(false);
    expect(reopenLastClosed()).toBe(true);
    expect(tree()).toEqual(one);
    expect(focused()).toBe(PLAN);
    expect(client.closed).toEqual([]);
  });

  it("remembers no shell it ends, so ⇧⌘T doesn't bring one back", async () => {
    seed();
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, SHELL], active: SHELL }]]));
    draw(BOARD);
    expect(closeFocusedTab()).toBe(true);
    await settle();
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD]);
    expect(client.saveLayout.mock.calls.flatMap((call) => call[4] ?? [])).toEqual([]);
    expect(client.closed).toEqual([]);
    expect(reopenLastClosed()).toBe(false);
  });
});

describe("content opened with the tiles on", () => {
  it("opens as a tab of the focused tile, focus following, and records once", async () => {
    seed();
    draw(BOARD);
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES, SPEC], active: SPEC });
    expect(focused()).toBe(BOARD);
    expect(nextLayoutUndo(KEY)?.after.tabs[BOARD]).toEqual([BOARD, NOTES, SPEC]);
    expect(undo.record).toHaveBeenCalledTimes(1);
    draw();
    await frames();
    expect(domFocus()).toEqual([BOARD, SPEC]);
  });

  it("lands in the last-focused tile while focus is outside the tiles", () => {
    seed(TREE, PLAN);
    useTileFocus.getState().blurTiles(TEAM);
    document.body.replaceChildren(document.createElement("nav"));
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
    expect(focused()).toBe(PLAN);
  });

  it("never lands in a workspace, even the focused one", () => {
    seed(TREE, "w1");
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1"]);
    expect(tabsOf(cells(), BOARD).active).toBe(SPEC);
  });

  it("focuses a thing already open where it is, never copies it and records no undo step", () => {
    seed(TREE, PLAN);
    expect(openKeyInTiles(TEAM, BOARD)).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: BOARD });
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
    expect(focused()).toBe(BOARD);
    // Showing it is a focus, as a tab pick is: nothing to undo.
    expect(undo.record).not.toHaveBeenCalled();
    expect(nextLayoutUndo(KEY)).toBeNull();
    expect(openKeyInTiles(TEAM, BOARD)).toBe(true);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("lands in the tile focused last, past a workspace focused since", () => {
    // A row of a tile, a workspace and a tile: focus in the right tile, then in the workspace's
    // terminal, then in the nav.
    seed(
      {
        kind: "split",
        axis: "row",
        sizes: [30, 40, 30],
        children: [leaf(BOARD), leaf("w1"), leaf(PLAN)],
      },
      PLAN,
    );
    useTileFocus.getState().focusTile(TEAM, "w1");
    useTileFocus.getState().blurTiles(TEAM);
    document.body.replaceChildren(document.createElement("nav"));
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
  });

  it("opens another view of the same file as another tab", () => {
    seed(TREE, PLAN);
    const view = `${NOTES}?session=s1`;
    expect(openKeyInTiles(TEAM, view)).toBe(true);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, view], active: view });
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
  });

  it("joins the current workspace as a tab when every tile is full", () => {
    seed(TREE, PLAN);
    const full = (cell: string) => ({
      keys: [cell, ...Array.from({ length: TABS_MAX - 1 }, (_, i) => `${cell}-${i}`)],
      active: cell,
    });
    useTileCellTabs.getState().update(
      TEAM,
      () =>
        new Map([
          [BOARD, full(BOARD)],
          [PLAN, full(PLAN)],
        ]),
    );
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(tabsOf(cells(), "w1")).toEqual({ keys: ["w1", SPEC], active: SPEC });
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("hands the keyboard to the tab it joins into the current workspace, not the terminal", async () => {
    seed(TREE, PLAN);
    const full = (cell: string) => ({
      keys: [cell, ...Array.from({ length: TABS_MAX - 1 }, (_, i) => `${cell}-${i}`)],
      active: cell,
    });
    useTileCellTabs.getState().update(
      TEAM,
      () =>
        new Map([
          [BOARD, full(BOARD)],
          [PLAN, full(PLAN)],
        ]),
    );
    const body = document.createElement("div");
    body.setAttribute("data-tile-body", "w1");
    body.setAttribute("data-tile-shown", "true");
    body.innerHTML =
      '<div data-tile-frame="w1"><button role="tab" aria-selected="true">spec</button>' +
      '<div class="xterm"><textarea></textarea></div></div>';
    document.body.appendChild(body);
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    expect(document.activeElement).toBe(body.querySelector('[role="tab"]'));
    body.remove();
  });

  it("says so, and changes nothing, when every tile is full", () => {
    seed();
    const full = (cell: string) => ({
      keys: [cell, ...Array.from({ length: TABS_MAX - 1 }, (_, i) => `${cell}-${i}`)],
      active: cell,
    });
    useTileCellTabs.getState().update(
      TEAM,
      () =>
        new Map([
          ["w1", full("w1")],
          [BOARD, full(BOARD)],
          [PLAN, full(PLAN)],
        ]),
    );
    const before = cells();
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(cells()).toBe(before);
    expect(undo.record).not.toHaveBeenCalled();
    expect(status.post).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Every tile is full. Close a tab to open spec.md." }),
    );
    // A caller with somewhere else to open it hears "full", and the status line says nothing.
    status.post.mockClear();
    expect(tryOpenKeyInTiles(TEAM, SPEC)).toBe("full");
    expect(cells()).toBe(before);
    expect(status.post).not.toHaveBeenCalled();
  });
});

describe("a key a workspace off screen holds", () => {
  /** w1 drawn as the active workspace; w2 open but off screen, its own tabs holding SPEC. */
  function seedOffScreen() {
    seed(TREE, BOARD, [ws("w1"), ws("w2")]);
    useTileCellTabs.getState().update(TEAM, (all) => {
      const next = new Map(all);
      next.set("w1", { keys: ["w1", PLAN], active: "w1" });
      next.set("w2", { keys: ["w2", SPEC], active: "w2" });
      return next;
    });
  }

  it("names the workspace off screen whose own tabs hold it", () => {
    seedOffScreen();
    expect(leafWorkspaceIds(tree())).not.toContain("w2");
    expect(hiddenWorkspaceHolding(TEAM, SPEC)).toMatchObject({ id: "w2" });
  });

  it("is null for a key a tile on screen holds, one no workspace holds, and with the keys off", () => {
    seedOffScreen();
    expect(hiddenWorkspaceHolding(TEAM, NOTES)).toBeNull();
    expect(hiddenWorkspaceHolding(TEAM, BOARD)).toBeNull();
    expect(hiddenWorkspaceHolding(TEAM, "doc:acme:default/elsewhere.md")).toBeNull();
    resetTileKeysForTests();
    expect(hiddenWorkspaceHolding(TEAM, SPEC)).toBeNull();
  });

  it("is null once the workspace holding it is on screen", () => {
    seedOffScreen();
    s().switchWorkspace(TEAM, "w2");
    expect(leafWorkspaceIds(tree())).toContain("w2");
    expect(hiddenWorkspaceHolding(TEAM, SPEC)).toBeNull();
  });
});

describe("a preview opened with the tiles on", () => {
  const preview = (key: string) => isPreviewIn(cells(), tilePreviews(), key);

  it("opens as the focused tile's preview, and the next preview replaces it there", () => {
    seed();
    expect(openKeyInTiles(TEAM, SPEC, { preview: true })).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES, SPEC], active: SPEC });
    expect(preview(SPEC)).toBe(true);
    const next = "doc:acme:default/other.md";
    expect(openKeyInTiles(TEAM, next, { preview: true })).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES, next], active: next });
    expect(preview(next)).toBe(true);
    expect(tilePreviews().has(SPEC)).toBe(false);
  });

  it("replaces only the focused tile's preview", () => {
    seed();
    openKeyInTiles(TEAM, SPEC, { preview: true });
    useTileFocus.getState().focusTile(TEAM, PLAN);
    const next = "doc:acme:default/other.md";
    openKeyInTiles(TEAM, next, { preview: true });
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES, SPEC]);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, next], active: next });
    expect([preview(SPEC), preview(next)]).toEqual([true, true]);
  });

  it("focuses a file already open as it is: a pinned tab stays pinned", () => {
    seed(TREE, PLAN);
    expect(openKeyInTiles(TEAM, NOTES, { preview: true })).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
    expect(focused()).toBe(BOARD);
    expect(preview(NOTES)).toBe(false);
  });

  it("is pinned by an open to keep, a move to another tile and an edit", () => {
    seed();
    openKeyInTiles(TEAM, SPEC, { preview: true });
    expect(openKeyInTiles(TEAM, SPEC)).toBe(true);
    expect(preview(SPEC)).toBe(false);

    seed();
    openKeyInTiles(TEAM, SPEC, { preview: true });
    expect(moveFocusedTabToward("right")).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toContain(SPEC);
    expect(preview(SPEC)).toBe(false);

    resetTilePreviewsForTests();
    seed();
    openKeyInTiles(TEAM, SPEC, { preview: true });
    setTileFileEditing(SPEC, true);
    expect(preview(SPEC)).toBe(false);
    setTileFileEditing(SPEC, false);
  });
});

const readChange = (key: string) => renderHook(() => useTileFileChange(key)).result.current;

describe("a file opened with the tiles on", () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never });
  });
  const content = "/orgs/acme/default/content";

  it("opens an HTML or Markdown file of its team's content as its tile key", () => {
    seed(TREE, PLAN);
    expect(openFileInTiles(TEAM, `${content}/docs/spec.md`)).toBe(true);
    expect(tabsOf(cells(), PLAN).active).toBe("doc:acme:default/docs/spec.md");
    expect(openFileInTiles(TEAM, `${content}/board.html`)).toBe(true);
    expect(focused()).toBe(BOARD);
  });

  it("opens an image or an Excalidraw drawing of its team's content as its tile key", () => {
    for (const path of [
      "art/logo.png",
      "art/photo.JPG",
      "art/photo.jpeg",
      "art/loop.gif",
      "art/shot.webp",
      "art/icon.svg",
      "flows/login.excalidraw",
    ]) {
      seed(TREE, PLAN);
      expect(fileTileKeyOf(TEAM, `${content}/${path}`)).toBe(`doc:acme:default/${path}`);
      expect(openFileInTiles(TEAM, `${content}/${path}`)).toBe(true);
      expect(tabsOf(cells(), PLAN).active).toBe(`doc:acme:default/${path}`);
    }
    // Any other type has a key too: `OtherDocBody` renders it.
    expect(fileTileKeyOf(TEAM, `${content}/art/logo.bmp`)).toBe("doc:acme:default/art/logo.bmp");
  });

  it("opens a canvas an agent applied as a preview tab, leaving focus where it is", () => {
    seed(TREE, PLAN);
    useTileFocus.getState().blurTiles(TEAM);
    const before = focused();
    const canvas = "doc:acme:default/flows/login.excalidraw";
    expect(openAppliedCanvas(`${content}/flows/login.excalidraw`)).toBe(true);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, canvas], active: canvas });
    expect(isPreviewIn(cells(), tilePreviews(), canvas)).toBe(true);
    expect(focused()).toBe(before);
    // Applied again, it is shown where it is.
    expect(openAppliedCanvas(`${content}/flows/login.excalidraw`)).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN, canvas]);
  });

  it("leaves a canvas outside every team's content, and any other file, on disk", () => {
    seed(TREE, PLAN);
    expect(openAppliedCanvas("/repos/app/docs/flow.excalidraw")).toBe(false);
    expect(openAppliedCanvas("/orgs/acme/default/repos/app/flow.excalidraw")).toBe(false);
    expect(openAppliedCanvas(`${content}/docs/spec.md`)).toBe(false);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
  });

  it("opens a file of any type in the team's content as a tab", () => {
    seed(TREE, PLAN);
    expect(openFileInTiles(TEAM, `${content}/data.json`)).toBe(true);
    expect(tabsOf(cells(), PLAN).active).toBe("doc:acme:default/data.json");
    expect(openFileInTiles(TEAM, `${content}/src/main.ts`)).toBe(true);
    expect(openFileInTiles(TEAM, `${content}/specs/brief.pdf`)).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toContain("doc:acme:default/specs/brief.pdf");
  });

  it("keys another team's file by that team's content with keyTeam, in this scope's tiles", () => {
    seed(TREE, PLAN);
    const runbook = "/orgs/acme/ops/content/runbook.md";
    expect(openFileInTiles(TEAM, runbook, undefined, { keyTeam: "acme:ops" })).toBe(true);
    expect(tabsOf(cells(), PLAN).active).toBe("doc:acme:ops/runbook.md");
    // Without it, the scope's team keys it by its absolute path.
    expect(openFileInTiles(TEAM, runbook)).toBe(true);
    expect(tabsOf(cells(), PLAN).active).toBe(`docpath:acme:default/${runbook}`);
  });

  it("swaps a tab for the file it replaces, in the same cell and place, with no new tab", () => {
    seed(TREE, BOARD);
    const was = tabsOf(cells(), BOARD);
    expect(openFileInTiles(TEAM, `${content}/docs/next.html`, undefined, { replace: NOTES })).toBe(
      true,
    );
    expect(tabsOf(cells(), BOARD)).toEqual({
      keys: was.keys.map((k) => (k === NOTES ? "doc:acme:default/docs/next.html" : k)),
      active: "doc:acme:default/docs/next.html",
    });
    expect(focused()).toBe(BOARD);
  });

  it("hands the replaced tab's page history to the new key, and forgets it when that tab closes", () => {
    seed(TREE, BOARD);
    const next = "doc:acme:default/docs/next.html";
    pushPageHistory(NOTES, "/was.html", "/now.html");
    openFileInTiles(TEAM, `${content}/docs/next.html`, undefined, { replace: NOTES });
    expect(pageHistoryState(NOTES).canBack).toBe(false);
    expect(pageHistoryState(next).canBack).toBe(true);
    forgetFileTileState(next);
    expect(pageHistoryState(next).canBack).toBe(false);
  });

  it("opens as any file when the tab it replaces is not on screen", () => {
    seed(TREE, PLAN);
    expect(openFileInTiles(TEAM, `${content}/docs/next.html`, undefined, { replace: SPEC })).toBe(
      true,
    );
    expect(tabsOf(cells(), PLAN).keys).toContain("doc:acme:default/docs/next.html");
  });

  it("focuses a file a workspace's own tree holds there, the bottom's say, and adds no tab in main", () => {
    seed(TREE, PLAN);
    const W2 = workspaceKey(TEAM, ws("w2"));
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
      workspaceTileLayout: {
        [W2]: { kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w2"), leaf(SPEC)] },
      },
      boundWorkspaceKeys: [W2],
    } as never);
    try {
      // The nav opens into main's scope, the team's foreground.
      expect(openFileInTiles(TEAM, `${content}/spec.md`)).toBe(true);
      expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
      expect([...cells().values()].flatMap((c) => c.keys)).not.toContain(SPEC);
      expect(focusOfTeam(useTileFocus.getState().byTeam, W2).focused).toBe(SPEC);
      expect(leafWorkspaceIds(selectScopeTileRoot(s(), W2))).toEqual(["w2", SPEC]);
    } finally {
      useViewerStore.setState({ workspaceTileLayout: {}, boundWorkspaceKeys: [] } as never);
    }
  });

  it("an on-screen-only open of a file behind a workspace's shown tab in its own tree leaves it there", () => {
    seed(TREE, PLAN);
    const W2 = workspaceKey(TEAM, ws("w2"));
    const SPEC_KEY = "doc:acme:default/docs/spec.md";
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
      workspaceTileLayout: { [W2]: leaf("w2") },
      boundWorkspaceKeys: [W2],
    } as never);
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([["w2", { keys: ["w2", SPEC_KEY], active: "w2" }]]));
    const w2Tabs = () => tabsOf(cells(), "w2");
    try {
      expect(tryOpenKeyInTiles(TEAM, SPEC_KEY, { focus: false, onScreenOnly: true })).toBe(
        "opened",
      );
      expect(w2Tabs()).toEqual({ keys: ["w2", SPEC_KEY], active: "w2" });
      expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
      expect(tryOpenKeyInTiles(TEAM, SPEC_KEY)).toBe("opened");
      expect(w2Tabs().active).toBe(SPEC_KEY);
    } finally {
      useViewerStore.setState({ workspaceTileLayout: {}, boundWorkspaceKeys: [] } as never);
    }
  });

  it("opens a file outside the team's content as a tab keyed by its absolute path", () => {
    seed(TREE, PLAN);
    expect(fileTileKeyOf(TEAM, "/repos/app/src/main.ts")).toBe(
      "docpath:acme:default//repos/app/src/main.ts",
    );
    expect(openFileInTiles(TEAM, "/elsewhere/notes.md")).toBe(true);
    expect(tabsOf(cells(), PLAN).active).toBe("docpath:acme:default//elsewhere/notes.md");
    expect(openFileInTiles(TEAM, "/repos/app/src/main.ts")).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toContain("docpath:acme:default//repos/app/src/main.ts");
  });

  it("leaves a relative path or one with a .. segment to today's open", () => {
    seed(TREE, PLAN);
    expect(openFileInTiles(TEAM, `${content}/../secret.md`)).toBe(false);
    expect(openFileInTiles(TEAM, "/repos/app/../secret.md")).toBe(false);
    expect(openFileInTiles(TEAM, "repos/app/main.ts")).toBe(false);
    expect(fileTileKeyOf(TEAM, `${content}/./a.md`)).toBeNull();
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
  });

  it("opens a changed file of any type as a tab showing its Changes", () => {
    seed(TREE, PLAN);
    expect(openChangeInTiles(TEAM, "/orgs/acme/default", `${content}/data.json`)).toBe(true);
    expect(tabsOf(cells(), PLAN).active).toBe("doc:acme:default/data.json");
    expect(readChange("doc:acme:default/data.json")).toBe("/orgs/acme/default");
    // A file already open turns to its Changes.
    expect(openChangeInTiles(TEAM, "/orgs/acme/default", `${content}/docs/spec.md`)).toBe(true);
    expect(readChange("doc:acme:default/docs/spec.md")).toBe("/orgs/acme/default");
  });

  it("opens a changed file outside the team's content as a tab showing its Changes", () => {
    seed(TREE, PLAN);
    expect(openChangeInTiles(TEAM, "/repo", "/repo/src/a.ts")).toBe(true);
    expect(tabsOf(cells(), PLAN).active).toBe("docpath:acme:default//repo/src/a.ts");
    expect(readChange("docpath:acme:default//repo/src/a.ts")).toBe("/repo");
    expect(openChangeInTiles(TEAM, "/repo", "/repo/../a.ts")).toBe(false);
  });
  it("leaves a file another window holds out of the pins placed in one go, as held", () => {
    seed(TREE, PLAN);
    const item = { kind: "tab", team: TEAM, id: `${content}/docs/spec.md` };
    applyOwnerMap({ [canonicalItemKey(item)]: "w2" });
    vi.mocked(windowFocusOwner).mockClear();
    try {
      expect(placeKeysInTiles(TEAM, ["doc:acme:default/docs/spec.md"])).toEqual({
        placed: [],
        held: ["doc:acme:default/docs/spec.md"],
        full: [],
      });
      expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
      expect(windowFocusOwner).not.toHaveBeenCalled();
    } finally {
      applyOwnerMap({});
    }
  });
  it("starts each pin placed in one go clean of the state it was left with", () => {
    seed(TREE, PLAN);
    const key = "doc:acme:default/docs/spec.md";
    setTileFileEditing(key, true);
    try {
      expect(placeKeysInTiles(TEAM, [key])?.placed).toEqual([key]);
      expect(isTileFileEditing(key)).toBe(false);
    } finally {
      setTileFileEditing(key, false);
    }
  });
  it("focuses the window that holds a file instead of opening it here", () => {
    seed(TREE, PLAN);
    const item = { kind: "tab", team: TEAM, id: `${content}/docs/spec.md` };
    applyOwnerMap({ [canonicalItemKey(item)]: "w2" });
    try {
      expect(openFileInTiles(TEAM, item.id)).toBe(true);
      expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
      expect(windowFocusOwner).toHaveBeenCalledWith(item);
      expect(tryOpenKeyInTiles(TEAM, "doc:acme:default/docs/spec.md")).toBe("held");
      // The guard keeps a copy with an unsaved edit in main, so the tiles open it.
      useViewerStore.setState({ editingDirtyPaths: { [TEAM]: [item.id] } });
      expect(openFileInTiles(TEAM, item.id)).toBe(true);
      expect(tabsOf(cells(), PLAN).active).toBe("doc:acme:default/docs/spec.md");
    } finally {
      applyOwnerMap({});
      useViewerStore.setState({ editingDirtyPaths: {} });
    }
  });
});

describe("a private file opened with the tiles on", () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never });
    resetTilePrivateOverridesForTests();
    resetTileFileEditForTests();
  });
  const content = "/orgs/acme/default/content";
  const mineRoot = "/h/users/42/scratch/orgs/acme/default/content";
  const mine = `${mineRoot}/docs/spec.md`;
  const SPEC_DOC = "doc:acme:default/docs/spec.md";

  it("opens as the team file's tile showing the private file, when it replaces one", () => {
    seed(TREE, PLAN);
    expect(openFileInTiles(TEAM, mine, { replacesTeam: true })).toBe(true);
    expect(tabsOf(cells(), PLAN).active).toBe(SPEC_DOC);
    expect(tilePrivateOverrideOf(SPEC_DOC)).toEqual({
      path: mine,
      contentRoot: mineRoot,
      shown: true,
    });
  });

  it("leaves a private replacement to today's open while another window holds the team file", () => {
    seed(TREE, PLAN);
    const item = { kind: "tab", team: TEAM, id: `${content}/docs/spec.md` };
    applyOwnerMap({ [canonicalItemKey(item)]: "w2" });
    vi.mocked(windowFocusOwner).mockClear();
    try {
      expect(openFileInTiles(TEAM, mine, { replacesTeam: true })).toBe(false);
      expect(windowFocusOwner).not.toHaveBeenCalled();
      expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
      expect(tilePrivateOverrideOf(SPEC_DOC)).toBeNull();
    } finally {
      applyOwnerMap({});
    }
  });

  it("leaves a private file with no team counterpart to today's open", () => {
    seed(TREE, PLAN);
    expect(openFileInTiles(TEAM, mine, { replacesTeam: false })).toBe(false);
    expect(openFileInTiles(TEAM, mine)).toBe(false);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
    expect(tilePrivateOverrideOf(SPEC_DOC)).toBeNull();
  });

  it("shows the team's file again when the team file is opened", () => {
    seed(TREE, PLAN);
    openFileInTiles(TEAM, mine, { replacesTeam: true });
    expect(openFileInTiles(TEAM, `${content}/docs/spec.md`)).toBe(true);
    expect(tilePrivateOverrideOf(SPEC_DOC)?.shown).toBe(false);
    expect(openFileInTiles(TEAM, mine, { replacesTeam: true })).toBe(true);
    expect(tilePrivateOverrideOf(SPEC_DOC)?.shown).toBe(true);
    expect(tabsOf(cells(), PLAN).keys.filter((k) => k === SPEC_DOC)).toHaveLength(1);
  });

  it("keeps an editing tile on the file it edits, and only focuses it", () => {
    seed(TREE, PLAN);
    openFileInTiles(TEAM, mine, { replacesTeam: true });
    setTileFileEditing(SPEC_DOC, true);
    expect(openFileInTiles(TEAM, `${content}/docs/spec.md`)).toBe(true);
    expect(tilePrivateOverrideOf(SPEC_DOC)?.shown).toBe(true);
  });

  it("notes nothing with the flag off", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seed(TREE, PLAN);
    expect(openFileInTiles(TEAM, mine, { replacesTeam: true })).toBe(false);
    expect(tilePrivateOverrideOf(SPEC_DOC)).toBeNull();
  });
});

describe("a file tab closed with the tiles on", () => {
  beforeEach(() => {
    useOrgStore.setState({ orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never });
    resetTilePrivateOverridesForTests();
    resetTileFileEditForTests();
    resetTileFilePanelsForTests();
    resetTileDirtyForTests();
  });
  const mineRoot = "/h/users/42/scratch/orgs/acme/default/content";
  const mine = `${mineRoot}/docs/spec.md`;
  const SPEC_DOC = "doc:acme:default/docs/spec.md";
  const MINE = { path: mine, contentRoot: mineRoot, shown: true };
  const panelOpen = (key: string) =>
    renderHook(() => useTileFilePanel(key, "metadata")).result.current;

  it("closes by its ✕ as ⌘W does, so ⇧⌘T reopens it where it was", async () => {
    seed();
    expect(await closeTabInTiles(TEAM, BOARD, NOTES)).toEqual({ closed: true });
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD]);
    expect(client.closed.at(-1)).toMatchObject({ kind: "tab", tab: NOTES, tileKey: BOARD });
    expect(reopenLastClosed()).toBe(true);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
  });

  it("moves focus to the tile beside even when its last tab went away during the close", async () => {
    seed(TREE, BOARD);
    draw(BOARD);
    // While the board's own tab asks, its notes tab goes (an agent closed it).
    let once = true;
    const off = registerBeforeClose((keys) => {
      if (once && keys.length === 1 && keys[0] === BOARD) {
        once = false;
        useTileCellTabs
          .getState()
          .update(TEAM, (all) => new Map(all).set(BOARD, { keys: [BOARD], active: BOARD }));
      }
      return { closed: true };
    });
    try {
      expect(await closeTileIn(TEAM, BOARD)).toBe(true);
      await frames();
      expect(leafWorkspaceIds(tree())).toEqual(["w1", PLAN]);
      expect(domFocus()[0]).not.toBe(BOARD);
    } finally {
      off();
    }
  });

  it("resolves why its close didn't happen: a check that throws, or a declined discard", async () => {
    seed();
    const off = registerBeforeClose(() => {
      throw new Error("check broke");
    });
    try {
      expect(await closeTabInTiles(TEAM, BOARD, NOTES)).toMatchObject({
        closed: false,
        reason: "checkFailed",
      });
    } finally {
      off();
    }
    setTileFileDirty(NOTES, true);
    asker.confirmEnd.mockResolvedValueOnce(false);
    expect(await closeTabInTiles(TEAM, BOARD, NOTES)).toMatchObject({
      closed: false,
      reason: "unsavedEdits",
    });
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
  });

  it("takes no close for a tile not on screen", () => {
    seed();
    expect(closeTabInTiles(TEAM, "elsewhere", NOTES)).toBeNull();
  });

  it("keeps a dirty file's mark until its close lands, then drops it", async () => {
    seed();
    setTileFileDirty(NOTES, true);
    asker.confirmEnd.mockResolvedValueOnce(true);
    const off = registerBeforeClose(() => ({ closed: false, reason: "cancelled", fix: "" }));
    try {
      closeTabInTiles(TEAM, BOARD, NOTES);
      await settle();
    } finally {
      off();
    }
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(isTileFileDirty(NOTES)).toBe(true);
    asker.confirmEnd.mockResolvedValueOnce(true);
    closeTabInTiles(TEAM, BOARD, NOTES);
    await settle();
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD]);
    expect(isTileFileDirty(NOTES)).toBe(false);
  });

  it("forgets its private version, preview, panels and edit mode as it closes", async () => {
    seed(TREE, PLAN);
    expect(openFileInTiles(TEAM, mine, { replacesTeam: true })).toBe(true);
    act(() => setTileFilePanel(SPEC_DOC, "metadata", true));
    setTileFileEditing(SPEC_DOC, true);
    closeTabInTiles(TEAM, PLAN, SPEC_DOC);
    await settle();
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
    expect(tilePrivateOverrideOf(SPEC_DOC)).toBeNull();
    expect(panelOpen(SPEC_DOC)).toBe(false);
    expect(isTileFileEditing(SPEC_DOC)).toBe(false);

    seed();
    openKeyInTiles(TEAM, SPEC, { preview: true });
    closeTabInTiles(TEAM, BOARD, SPEC);
    await settle();
    expect(tilePreviews().has(SPEC)).toBe(false);
  });

  it("reopens on the team's file by ⇧⌘T after closing while the private version showed", async () => {
    seed(TREE, PLAN);
    openFileInTiles(TEAM, mine, { replacesTeam: true });
    expect(tilePrivateOverrideOf(SPEC_DOC)?.shown).toBe(true);
    closeTabInTiles(TEAM, PLAN, SPEC_DOC);
    await settle();
    expect(reopenLastClosed()).toBe(true);
    expect(tabsOf(cells(), PLAN).keys).toContain(SPEC_DOC);
    expect(tilePrivateOverrideOf(SPEC_DOC)).toBeNull();
  });

  it("leaves a closed tile's tab that is open again elsewhere as it is on ⇧⌘T", () => {
    seed();
    const OLD = "doc:acme:default/old.md";
    client.closed = [{ kind: "tile", tileKey: OLD, tabs: [OLD, NOTES], active: OLD, place: null }];
    setTilePrivateOverride(OLD, MINE);
    setTilePrivateOverride(NOTES, MINE);
    focusIn(BOARD);
    expect(reopenLastClosed()).toBe(true);
    expect(tabsOf(cells(), OLD).keys).toEqual([OLD]);
    expect(tilePrivateOverrideOf(OLD)).toBeNull();
    expect(tilePrivateOverrideOf(NOTES)).toEqual(MINE);
  });

  it("starts every open of a file not yet open from a clean override", () => {
    // Left behind by a close that forgot nothing, as a close outside the tile keys may.
    seed(TREE, PLAN);
    setTilePrivateOverride(SPEC_DOC, MINE);
    expect(openKeyInTiles(TEAM, SPEC_DOC)).toBe(true);
    expect(tilePrivateOverrideOf(SPEC_DOC)).toBeNull();

    seed(TREE, PLAN);
    setTilePrivateOverride(SPEC_DOC, MINE);
    focusIn(PLAN);
    expect(openToTheSide(TEAM, SPEC_DOC)).toBe(true);
    expect(leafWorkspaceIds(tree())).toContain(SPEC_DOC);
    expect(tilePrivateOverrideOf(SPEC_DOC)).toBeNull();
  });

  it("keeps a file's state when it comes back with unsaved edits its body still holds", () => {
    seed(TREE, PLAN);
    setTilePrivateOverride(SPEC_DOC, MINE);
    setTileFileDirty(SPEC_DOC, true);
    expect(openKeyInTiles(TEAM, SPEC_DOC)).toBe(true);
    expect(tilePrivateOverrideOf(SPEC_DOC)).toEqual(MINE);
  });

  it("notes no private version when every tile is full", () => {
    seed(TREE, PLAN);
    const full = (cell: string) => ({
      keys: [cell, ...Array.from({ length: TABS_MAX - 1 }, (_, i) => `${cell}-${i}`)],
      active: cell,
    });
    useTileCellTabs.getState().update(
      TEAM,
      () =>
        new Map([
          ["w1", full("w1")],
          [BOARD, full(BOARD)],
          [PLAN, full(PLAN)],
        ]),
    );
    expect(openFileInTiles(TEAM, mine, { replacesTeam: true })).toBe(true);
    expect(status.post).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringMatching(/^Every tile is full/) }),
    );
    expect(tilePrivateOverrideOf(SPEC_DOC)).toBeNull();
  });
});

describe("an open beside another tile's key", () => {
  const by = { kind: "agent", id: "post_agent_message" } as const;
  /** `root` on screen with the agent's own tile focused, or the cell `focus` names. */
  function beside(root: MosaicNode, focus: string = AGENT) {
    seed(root, focus);
    useTileCellTabs.setState({ byTeam: {} });
  }
  const row = (...ids: string[]): MosaicNode => ({
    kind: "split",
    axis: "row",
    sizes: ids.map(() => 100 / ids.length),
    children: ids.map(leaf),
  });

  it("joins the tile right of it, shown there, and moves no focus", () => {
    beside(row(AGENT, PLAN, "w1"));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { by })).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual([AGENT, PLAN, "w1"]);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
    expect(tabsOf(cells(), AGENT)).toEqual({ keys: [AGENT], active: AGENT });
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1"]);
    expect(focused()).toBe(AGENT);
    expect(nextLayoutUndo(KEY)?.by).toEqual(by);
  });

  it("splits a new tile off to its right when none is there", () => {
    beside(row("w1", PLAN, AGENT));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { by })).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", PLAN, AGENT, SPEC]);
    expect(tabsOf(cells(), SPEC)).toEqual({ keys: [SPEC], active: SPEC });
    expect(tabsOf(cells(), AGENT)).toEqual({ keys: [AGENT], active: AGENT });
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
    expect(focused()).toBe(AGENT);
    expect(nextLayoutUndo(KEY)?.by).toEqual(by);
  });

  it("joins a workspace's tile to its right as any group, after its terminals", () => {
    beside(row(AGENT, "w1"));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { by })).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual([AGENT, "w1"]);
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1", SPEC]);
  });

  it("finds the key as a tab of a workspace's tile, and opens beside that tile", () => {
    beside(row("w1", PLAN), "w1");
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([["w1", { keys: ["w1", AGENT], active: AGENT }]]));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { by })).toBe(true);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
    expect(tabsOf(cells(), "w1")).toEqual({ keys: ["w1", AGENT], active: AGENT });
    expect(focused()).toBe("w1");

    beside(row(PLAN, "w1"), "w1");
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([["w1", { keys: ["w1", AGENT], active: AGENT }]]));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { by })).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual([PLAN, "w1", SPEC]);
    expect(tabsOf(cells(), "w1")).toEqual({ keys: ["w1", AGENT], active: AGENT });
    expect(nextLayoutUndo(KEY)?.by).toEqual(by);
  });

  it("with focus, focuses the tile the key opened in", () => {
    beside(row(AGENT, PLAN));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { focus: true, by })).toBe(true);
    expect(focused()).toBe(PLAN);

    beside(row("w1", PLAN, AGENT));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { focus: true, by })).toBe(true);
    expect(focused()).toBe(SPEC);
  });

  it("is false, changing nothing, when no tile holds the key or the key is already open", () => {
    beside(row(PLAN, BOARD), PLAN);
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { by })).toBe(false);
    beside(row(AGENT, PLAN, SPEC));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { by })).toBe(false);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
    expect(client.saveLayout).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();

    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    beside(row(AGENT, PLAN));
    expect(openKeyBesideKey(TEAM, SPEC, AGENT, { by })).toBe(false);
  });
});

describe("the keys act on the focused slot area's tree", () => {
  const W2 = workspaceKey(TEAM, ws("w2"));
  // The slot area's own host feeds its tree's focus, as the foreground's does.
  beforeEach(() => feedFocus(W2));
  /** w2's own tree, shown in a slot area: its workspace, then the spec and agent tiles. */
  function seedShown() {
    seed(TREE, PLAN);
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
      workspaceTileLayout: {
        [W2]: {
          kind: "split",
          axis: "row",
          sizes: [40, 30, 30],
          children: [leaf("w2"), leaf(SPEC), leaf(AGENT)],
        },
      },
      boundWorkspaceKeys: [W2],
    } as never);
    useTileFocus.getState().focusTile(W2, SPEC);
  }
  afterEach(() => {
    setFocusedAreaScopeReader(() => null);
    useViewerStore.setState({ workspaceTileLayout: {}, boundWorkspaceKeys: [] } as never);
  });

  it("with no area focused, the team's foreground, as before", () => {
    seedShown();
    expect(focusedTileOf()).toBe(PLAN);
  });

  it("with the area focused, its tree: focus moves there, main's focus and tree unchanged", () => {
    seedShown();
    setFocusedAreaScopeReader(() => W2);
    expect(focusedTileOf()).toBe(SPEC);
    expect(focusTileToward("right")).toBe(true);
    expect(focusOfTeam(useTileFocus.getState().byTeam, W2).focused).toBe(AGENT);
    expect(focused()).toBe(PLAN);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
  });

  // AC 8: each tile key, with no scope given, acts in the focused area's tree.
  const shownLeaves = () => leafWorkspaceIds(selectScopeTileRoot(s(), W2));
  it.each<[string, () => unknown, () => void]>([
    ["focusedTabTileOf", () => expect(focusedTabTileOf()).toBe(SPEC), () => {}],
    ["actingTabTileOf", () => expect(actingTabTileOf()).toBe(SPEC), () => {}],
    [
      "toggleFocusedGroupExpand (⇧⌘M)",
      () => {
        expect(toggleFocusedGroupExpand()).toBe(true);
        expect(useTileExpand.getState().byTeam[W2]).toMatchObject({ cell: SPEC });
      },
      () => {
        expect(useTileExpand.getState().byTeam[TEAM]).toBeUndefined();
        useTileExpand.setState({ byTeam: {} });
      },
    ],
    [
      "moveFocusedGroupToward (⌃⌥⌘+arrow)",
      () => expect(moveFocusedGroupToward("right")).toBe(true),
      () => expect(shownLeaves()).toEqual(["w2", AGENT, SPEC]),
    ],
    [
      "moveFocusedTabToward (⌥⇧⌘+arrow)",
      () => expect(moveFocusedTabToward("right")).toBe(true),
      () => expect(shownLeaves()).toEqual(["w2", AGENT]),
    ],
    [
      "undoTileLayout (⌥⌘Z) and redoTileLayout (⌥⇧⌘Z)",
      () => {
        expect(moveFocusedGroupToward("right")).toBe(true);
        expect(undoTileLayout()).toBe(true);
        expect(shownLeaves()).toEqual(["w2", SPEC, AGENT]);
        expect(redoTileLayout()).toBe(true);
      },
      () => expect(shownLeaves()).toEqual(["w2", AGENT, SPEC]),
    ],
    [
      "evenOutTiles (⌥⌘=)",
      () => expect(evenOutTiles()).toBe(true),
      () => {
        const sizes = (selectScopeTileRoot(s(), W2) as { sizes: number[] }).sizes;
        expect(new Set(sizes.map((n) => Math.round(n))).size).toBe(1);
        expect((tree() as { sizes: number[] }).sizes).toEqual([40, 30, 30]);
      },
    ],
    [
      "closeFocusedTab (⌘W), then reopenLastClosed (⇧⌘T)",
      async () => {
        focusIn(SPEC);
        expect(closeFocusedTab()).toBe(true);
        await settle();
        expect(shownLeaves()).toEqual(["w2", AGENT]);
        expect(reopenLastClosed()).toBe(true);
      },
      () => expect(shownLeaves()).toEqual(["w2", SPEC, AGENT]),
    ],
  ])("%s acts in the focused area's tree, main's unchanged", async (_key, run, after) => {
    seedShown();
    setFocusedAreaScopeReader(() => W2);
    await run();
    after();
    // Main keeps PLAN: as its focused tile, or as its last once the keyboard went into the area's
    // tree (the feed keeps one tile focused across the trees).
    const main = focusOfTeam(useTileFocus.getState().byTeam, TEAM);
    expect(main.focused ?? main.last).toBe(PLAN);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
  });
});

describe("with no workspace active (the last workspace tile closed)", () => {
  it("an agent's open lands in the tiles on screen by the default rule, and activates none", () => {
    seed(leaf(BOARD), null);
    useViewerStore.setState({ activeWorkspace: {} });
    const by = { kind: "agent", id: "dev" } as const;
    expect(tryOpenKeyInTiles(TEAM, SPEC, { focus: false, by })).toBe("opened");
    expect([...cells().values()].flatMap((c) => c.keys)).toContain(SPEC);
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBeUndefined();
  });
});

describe("a locked group and the person's keys", () => {
  afterEach(() => useTileGroupNames.setState({ locked: {} }));

  it("⌥⇧⌘W and the move keys say it is locked, and change nothing", async () => {
    seed(TREE, BOARD);
    expect(setGroupLocked(TEAM, BOARD, true)).toBe(true);
    expect(closeFocusedTile()).toBe(true);
    expect(moveFocusedGroupToward("left")).toBe(true);
    await settle();
    expect(leafWorkspaceIds(tree())).toEqual(leafWorkspaceIds(TREE));
    const said = status.post.mock.calls.map(([line]) => line.text);
    expect(said).toEqual([
      expect.stringMatching(/is locked: unlock it/),
      expect.stringMatching(/is locked/),
    ]);
  });
});
