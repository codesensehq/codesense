// SPDX-License-Identifier: MIT
/**
 * The tiles' drag over the real stores: each drop commits once, records one layout undo step,
 * focuses what moved and posts one status line with Undo; the drag holds the status line with
 * its hint while live; Esc, blur, a lost pointer and a layout change under the drag cancel it and
 * nothing moves; with the flag off nothing starts. Only the group-file write and the flag read
 * are faked, and the tiles are drawn as boxes the way the host lays them out. A terminal pressed
 * in a workspace's panes moves through the one open of a terminal into a tile, faked here as the
 * layout change it makes. The last cases press the real tab bar, through the window's tab
 * actions, rather than start the drag directly.
 */
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";

import { leafWorkspaceIds, splitAt, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { nextLayoutUndo, resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { openTab, TABS_MAX, tabsOf } from "@/shared/tiling/tile-tabs";
import { TILE_DRAGGING_ATTR } from "@/shared/tiling/tile-group";
import type { TileTarget } from "@/features/viewer/lib/tile-terminals";
import { __setHostDrawsWorkspaceLeavesForTest } from "@/shared/tiling/terminal-tile-window";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import {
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
const client = vi.hoisted(() => ({ saveLayout: vi.fn() }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: client.saveLayout,
}));
const status = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/shared/stores/status-line-store", async (actual) => {
  const real = await actual<typeof import("@/shared/stores/status-line-store")>();
  status.post.mockImplementation(real.postStatusLine);
  return { ...real, postStatusLine: status.post };
});
const undo = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/shared/tiling/layout-undo", async (actual) => {
  const real = await actual<typeof import("@/shared/tiling/layout-undo")>();
  undo.record.mockImplementation(real.recordLayoutChange);
  return { ...real, recordLayoutChange: undo.record };
});

const terminals = vi.hoisted(() => ({ open: vi.fn(), toTray: vi.fn() }));
vi.mock("@/features/viewer/lib/tile-terminals", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-terminals")>()),
  openTerminalInTile: terminals.open,
  returnToTray: terminals.toTray,
}));

import { getTileDragView } from "@/features/viewer/lib/tile-drag-state";
import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import {
  getStatusLineState,
  releaseStatusLine,
  resetStatusLineForTests,
  runStatusLineAction,
} from "@/shared/stores/status-line-store";
import {
  selectForegroundTileRoot,
  selectHiddenTerminalTabs,
  selectWorkspaceTabs,
  selectWorkspaceKey,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { resolveTilePlacement, tileZoneId } from "@/features/viewer/lib/terminal-drag";
import {
  resolveRightPaneDrag,
  sectionDragId,
  tabDragId,
} from "@/features/shell/right-pane/right-pane-dnd";
import { defaultRightPaneLayout } from "@/features/shell/right-pane/right-pane-layout";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { MachineSummary, SessionListRow } from "@/tauri/commands";
import { registerMachineLookup } from "@/features/machines/lib/machine-offline";
import { registerPinEdge, resetPinEdgeForTests } from "@/features/viewer/lib/pin-edge-slot";

import { TileTabFrame, TileTabsContext } from "@/features/viewer/components/tile-tab-frame";

import { startTileDrag } from "./tile-drop-handler";
import { useCellTabs } from "./use-cell-tabs";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const KEY = `foreground:${TEAM}`;
const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const PLAN = "doc:acme:default/plan.md";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const name = (key: string) => tabFaceOfKey(key).name;
/** A workspace, the board tile holding the notes too, and the plan tile. */
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [40, 30, 30],
  children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
};
// 3000 × 600: w1 0–1200, board 1200–2100, plan 2100–3000.
const WIDTH = 3000;
const HEIGHT = 600;
const BAR = 32;

const tree = () => selectForegroundTileRoot(s(), TEAM);
const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);

function box(el: HTMLElement, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

/** Draws the tiles as the host lays them out: a body per tab, only the shown one visible, each
 *  tile's shown frame with its tab bar, 100 px a tab. A `folded` tab is not drawn in its bar, as
 *  a narrow bar folds it into +N. */
function draw(folded: ReadonlySet<string> = new Set()) {
  document.body.replaceChildren();
  const root = tree();
  if (root?.kind !== "split") throw new Error("a row of tiles");
  let left = 0;
  root.children.forEach((child, i) => {
    const width = (root.sizes[i] / 100) * WIDTH;
    if (child.kind !== "leaf") throw new Error("a row of leaves");
    const cell = child.id;
    if (cell === "w1") {
      const body = document.body.appendChild(document.createElement("div"));
      body.dataset.tileBody = cell;
      body.dataset.tileShown = "true";
      box(body, left, 0, width, HEIGHT);
    } else {
      const { keys, active } = tabsOf(cells(), cell);
      for (const key of keys) {
        const body = document.body.appendChild(document.createElement("div"));
        body.dataset.tileBody = key;
        body.dataset.tileShown = String(key === active);
        const frame = body.appendChild(document.createElement("div"));
        frame.dataset.tileFrame = cell;
        box(frame, left, 0, width, HEIGHT);
        const bar = frame.appendChild(document.createElement("div"));
        bar.setAttribute("data-testid", "tile-tab-bar");
        box(bar, left, 0, width, BAR);
        keys
          .filter((k) => !folded.has(k))
          .forEach((tabKey, at) => {
            const wrap = bar.appendChild(document.createElement("div"));
            wrap.dataset.tileTab = tabKey;
            box(wrap, left + at * 100, 0, 100, BAR);
            const tab = wrap.appendChild(document.createElement("button"));
            tab.setAttribute("role", "tab");
            tab.setAttribute("aria-selected", String(tabKey === active));
          });
      }
    }
    left += width;
  });
}

/** The shown bar of `cell`. */
const barOf = (cell: string) =>
  queryShown(`[data-tile-shown="true"] [data-tile-frame="${cell}"] [data-testid="tile-tab-bar"]`);

const pointer = (type: string, x: number, y: number, init: PointerEventInit = {}) =>
  window.dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, buttons: 1, ...init }),
  );

/** Presses at (x, y) on `cell`'s bar and moves to (tx, ty), past the threshold. */
async function dragTo(
  source: { cell: string; key: string | null },
  [x, y]: [number, number],
  [tx, ty]: [number, number],
) {
  const handle = await startTileDrag({
    teamKey: TEAM,
    source:
      source.key === null
        ? { kind: "tile", cell: source.cell }
        : { kind: "tab", cell: source.cell, key: source.key },
    pointerId: 1,
    x,
    y,
    bar: barOf(source.cell),
  });
  pointer("pointermove", tx, ty);
  return handle;
}

const drop = (x: number, y: number) => pointer("pointerup", x, y, { buttons: 0 });

/** The status line's posts this test: the undo lines and the hints. */
function lines() {
  return getStatusLineState();
}

/** The undo lines posted: one a drop. */
const undoPosts = () =>
  status.post.mock.calls.filter(([post]) => (post as { kind: string }).kind === "undo");
/** The cause and kit op each group-file save carried. */
const saves = () => client.saveLayout.mock.calls.map((call) => [call[2], call[3]]);

async function frames() {
  for (let i = 0; i < 4; i++) await new Promise((r) => requestAnimationFrame(r));
}

function seed() {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root: TREE } } as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, NOTES], active: NOTES }]]));
  useTileFocus.setState({ byTeam: {} });
  client.saveLayout.mockClear();
  undo.record.mockClear();
  status.post.mockClear();
  draw();
}

// Points on the tiles.
const PLAN_CENTRE: [number, number] = [2550, 300];
const PLAN_RIGHT: [number, number] = [2950, 300];
const W1_CENTRE: [number, number] = [600, 300];
const NOTES_TAB: [number, number] = [1350, 16];
const BOARD_BAR_EMPTY: [number, number] = [1800, 16];

beforeEach(async () => {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetLayoutUndoForTests();
  resetStatusLineForTests();
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
  seed();
});
afterEach(() => {
  window.dispatchEvent(new Event("blur"));
  releaseStatusLine();
  document.body.replaceChildren();
});

describe("with the flag off", () => {
  it("no drag starts, nothing shows and nothing moves", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    const handle = await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
    expect(handle).toBeNull();
    expect(getTileDragView()).toBeNull();
    expect(lines().held).toBe(false);
    drop(...PLAN_CENTRE);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
  });
  it("today's tile and right-pane drags still resolve as they do", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    expect(
      await startTileDrag({
        teamKey: TEAM,
        source: { kind: "tile", cell: BOARD },
        pointerId: 1,
        x: 0,
        y: 0,
        bar: null,
      }),
    ).toBeNull();
    expect(resolveTilePlacement("w1", tileZoneId("w2", "center"))).toEqual({
      workspaceId: "w1",
      target: { center: true },
    });
    expect(resolveTilePlacement("w1", tileZoneId("w2", "right"))).toEqual({
      workspaceId: "w1",
      target: { targetWorkspaceId: "w2", axis: "row", side: "after" },
    });
    const pane = defaultRightPaneLayout();
    const [main, other] = pane.sections;
    expect(resolveRightPaneDrag(pane, sectionDragId(main.id), sectionDragId(other.id))).toEqual({
      kind: "reorder",
      sectionId: main.id,
      toIndex: 1,
    });
    const panel = other.group.panelIds[0];
    expect(resolveRightPaneDrag(pane, tabDragId(panel), sectionDragId(main.id))).toEqual({
      kind: "group",
      panelId: panel,
      targetSectionId: main.id,
    });
  });
});

describe("while the drag is live", () => {
  it("holds the status line and names the zone under the pointer as the hint", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
    expect(lines().held).toBe(true);
    expect(lines().line?.text).toBe(`Join as tab: ${name(PLAN)}`);
    pointer("pointermove", ...PLAN_RIGHT);
    expect(lines().line?.text).toBe(`Split right: ${name(PLAN)}`);
    expect(getTileDragView()?.zone).toEqual({ tileId: PLAN, side: "right", action: "split" });
    // Nothing is written until the drop.
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(client.saveLayout).not.toHaveBeenCalled();
  });

  it("marks the document while live, so a divider's hit area takes no pointer", async () => {
    expect(document.documentElement.hasAttribute(TILE_DRAGGING_ATTR)).toBe(false);
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
    expect(document.documentElement.hasAttribute(TILE_DRAGGING_ATTR)).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(document.documentElement.hasAttribute(TILE_DRAGGING_ATTR)).toBe(false);
  });

  it("offers no join on a full workspace tile's bar, and joins nothing there", async () => {
    const full = [
      "w1",
      ...Array.from({ length: TABS_MAX - 1 }, (_, i) => `doc:acme:default/f${i}.md`),
    ];
    useTileCellTabs
      .getState()
      .update(TEAM, (c) => new Map(c).set("w1", { keys: full, active: "w1" }));
    // The workspace tile's own bar, as the host draws it over its terminals.
    const body = document.querySelector<HTMLElement>('[data-tile-body="w1"]')!;
    const frame = body.appendChild(document.createElement("div"));
    frame.dataset.tileFrame = "w1";
    box(frame, 0, 0, 600, HEIGHT);
    const bar = frame.appendChild(document.createElement("div"));
    bar.setAttribute("data-testid", "tile-tab-bar");
    box(bar, 0, 0, 600, BAR);
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, [10, 16]);
    expect(lines().line?.text ?? "").not.toBe(`Join as tab: ${name("w1")}`);
    drop(10, 16);
    expect(tabsOf(cells(), "w1").keys).toEqual(full);
  });

  it("joins a tab to a workspace's tile at its centre, as any group, after its terminals", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, W1_CENTRE);
    expect(getTileDragView()?.zone).toMatchObject({ side: "center" });
    drop(...W1_CENTRE);
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1", NOTES]);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD]);
    expect(undo.record).toHaveBeenCalledTimes(1);
  });
});

describe("a drop", () => {
  it("joins a tab to a tile's centre: shown there, focused, one step and one line", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
    drop(...PLAN_CENTRE);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, NOTES], active: NOTES });
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD], active: BOARD });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(undoPosts()).toHaveLength(1);
    expect(nextLayoutUndo(KEY)).not.toBeNull();
    // The hint is gone and the line is back, showing the drop's one line.
    expect(lines().held).toBe(false);
    expect(lines().line).toMatchObject({
      kind: "undo",
      text: `Moved ${name(NOTES)} to ${name(PLAN)}`,
      action: { label: "Undo" },
    });
    // The joined tab, not the old active one, takes focus.
    draw();
    await frames();
    const active = document.activeElement as HTMLElement;
    expect(active.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame).toBe(PLAN);
    expect(active.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody).toBe(NOTES);
  });

  it("pulls a tab off into its own tile on an edge, and says where it went", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_RIGHT);
    drop(...PLAN_RIGHT);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN, NOTES]);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(saves()).toEqual([[{ gesture: "tile.dragSplit" }, undefined]]);
    expect(undoPosts()).toHaveLength(1);
    expect(lines().line?.text).toBe(`Moved ${name(NOTES)} to ${name(PLAN)}, right`);
  });

  it("moves a tile dragged by its bar onto an edge, as the move op, every tab with it", async () => {
    await dragTo({ cell: BOARD, key: null }, BOARD_BAR_EMPTY, PLAN_RIGHT);
    drop(...PLAN_RIGHT);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", PLAN, BOARD]);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(saves()).toEqual([
      [
        { gesture: "tile.dragReorder" },
        {
          op: "move",
          leafId: BOARD,
          target: { targetWorkspaceId: PLAN, axis: "row", side: "after" },
        },
      ],
    ]);
    expect(undoPosts()).toHaveLength(1);
    expect(lines().line?.text).toBe(`Moved ${name(NOTES)} to ${name(PLAN)}, right`);
  });

  it("joins a tile dragged by its bar onto a centre, every tab it holds, as one step", async () => {
    await dragTo({ cell: BOARD, key: null }, BOARD_BAR_EMPTY, PLAN_CENTRE);
    expect(lines().line?.text).toBe(`Join as tab: ${name(PLAN)}`);
    drop(...PLAN_CENTRE);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", PLAN]);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, BOARD, NOTES], active: NOTES });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(saves()).toEqual([[{ gesture: "tile.dragJoin" }, undefined]]);
    expect(undoPosts()).toHaveLength(1);
  });

  it("reorders a tab dragged along its own bar, with the gap drawn on that bar only", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, [1210, 16]);
    expect(getTileDragView()?.gap).toEqual({ cell: BOARD, index: 0 });
    expect(getTileDragView()?.zone).toBeNull();
    drop(1210, 16);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [NOTES, BOARD], active: NOTES });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(undoPosts()).toHaveLength(1);
    expect(lines().line?.text).toBe(`Moved ${name(NOTES)} before ${name(BOARD)}`);
  });

  it("drops a tab after the last tab a folded bar draws, before the folded ones", async () => {
    const MORE = "doc:acme:default/more.md";
    useTileCellTabs
      .getState()
      .update(TEAM, (c) => new Map(c).set(BOARD, { keys: [BOARD, NOTES, MORE], active: BOARD }));
    draw(new Set([MORE]));
    await dragTo({ cell: BOARD, key: BOARD }, [1250, 16], [1395, 16]);
    expect(getTileDragView()?.gap).toEqual({ cell: BOARD, index: 2 });
    drop(1395, 16);
    expect(tabsOf(cells(), BOARD).keys).toEqual([NOTES, BOARD, MORE]);
    expect(lines().line?.text).toBe(`Moved ${name(BOARD)} before ${name(MORE)}`);
  });

  it("dropped where it sits changes nothing and records nothing", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, [1390, 16]);
    drop(1390, 16);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
    expect(undoPosts()).toHaveLength(0);
    expect(lines().held).toBe(false);
  });

  it("keeps going over a save that rebuilds the same tree", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: { preset: "custom", root: structuredClone(TREE) } } as never,
    });
    refetchTestLayout();
    expect(tree()).not.toBe(TREE);
    expect(getTileDragView()).not.toBeNull();
    drop(...PLAN_CENTRE);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN, NOTES]);
  });

  it("measures the tiles once, when the drag starts", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
    // A frame measured again mid-drag would put plan elsewhere.
    for (const el of document.querySelectorAll<HTMLElement>(`[data-tile-frame="${PLAN}"]`))
      box(el, 0, 0, 10, 10);
    pointer("pointermove", PLAN_RIGHT[0], PLAN_RIGHT[1]);
    expect(getTileDragView()?.zone).toEqual({ tileId: PLAN, side: "right", action: "split" });
  });

  it("is undone by its line's Undo, and a second Undo has nothing to undo", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_RIGHT);
    drop(...PLAN_RIGHT);
    runStatusLineAction(lines().line!.id);
    expect(tree()).toEqual(TREE);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES], active: NOTES });
    expect(cells().has(NOTES)).toBe(false);
    // The undo itself records no step.
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(nextLayoutUndo(KEY)).toBeNull();
  });

  it("is not undone over a layout that changed since: nothing moves", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
    drop(...PLAN_CENTRE);
    const line = lines().line!;
    // A tab opened in a tile, which no step records.
    useTileCellTabs
      .getState()
      .update(TEAM, (c) =>
        new Map(c).set(BOARD, { keys: [BOARD, "doc:acme:default/x.md"], active: BOARD }),
      );
    const before = cells();
    runStatusLineAction(line.id);
    expect(cells()).toBe(before);
    expect(lines().line?.text).toBe("Nothing to undo: the layout changed since");
  });
});

describe("a terminal pressed in a workspace's panes", () => {
  // An agent's terminal: a shell's tile shows only once its session is tiled, which the fake
  // open doesn't do.
  const AGENT = "agent:acme:default/dev";
  const SESSION = "session-dev";
  const CAPTION: [number, number] = [600, 10];

  /** Tags `session` tiled and moves it off its strip, as its host does once the open's tag
   *  call lands. */
  function tagTiled(session: string) {
    terminalHost().setTags(session, { [TILE_TAG]: "w1" });
    terminalHost().placeTab(session, selectWorkspaceKey(s(), TEAM, "w1"), "background");
    refetchTestLayout();
  }

  /** The one open of a terminal into a tile, as the layout change it makes, its host's tag
   *  landing at once unless `tag` says when. */
  function opens(tag: (land: () => void) => void = (land) => land()) {
    terminals.open.mockImplementation((teamKey: string, _ref: unknown, to: TileTarget) => {
      const key = AGENT;
      if ("cell" in to) useTileCellTabs.getState().update(teamKey, (c) => openTab(c, to.cell, key));
      else
        s().commitForegroundTileTree(teamKey, splitAt(tree()!, to.beside, to.axis, to.side, key), {
          gesture: "tile.dragSplit",
        });
      tag(() => tagTiled(SESSION));
      return { status: "opened", key };
    });
  }

  async function dragShell(to: [number, number]) {
    await startTileDrag({
      teamKey: TEAM,
      source: { kind: "terminal", cell: "w1", key: AGENT },
      pointerId: 1,
      x: CAPTION[0],
      y: CAPTION[1],
      bar: null,
      name: "dev",
    });
    pointer("pointermove", ...to);
  }

  beforeEach(() => {
    terminals.open.mockReset();
    terminals.toTray.mockReset().mockResolvedValue(undefined);
    useInboxSessionsStore.setState({
      sessions: [
        { handle: "_worker/acme/default/dev", sessionId: SESSION, state: "running" },
      ] as SessionListRow[],
    });
    seedTerminalTabs(TEAM, "w1", [SESSION]);
    refetchTestLayout();
    opens();
  });

  it("moves to a tile's edge through the one open: one step, and a line saying where", async () => {
    await dragShell(PLAN_RIGHT);
    expect(lines().line?.text).toBe(`Split right: ${name(PLAN)}`);
    drop(...PLAN_RIGHT);
    expect(terminals.open).toHaveBeenCalledTimes(1);
    expect(terminals.open.mock.calls[0].slice(0, 3)).toEqual([
      TEAM,
      { kind: "agent", org: "acme", team: "default", name: "dev" },
      { beside: PLAN, axis: "row", side: "after" },
    ]);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN, AGENT]);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(undoPosts()).toHaveLength(1);
    expect(lines().line).toMatchObject({
      kind: "undo",
      text: `Moved dev to ${name(PLAN)}, right`,
      action: { label: "Undo" },
    });
  });

  it("joins a tile's centre as its shown tab", async () => {
    await dragShell(PLAN_CENTRE);
    expect(lines().line?.text).toBe(`Join as tab: ${name(PLAN)}`);
    drop(...PLAN_CENTRE);
    expect(terminals.open.mock.calls[0][2]).toEqual({ cell: PLAN });
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, AGENT], active: AGENT });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(lines().line?.text).toBe(`Moved dev to ${name(PLAN)}`);
  });

  it("is undone by its line's Undo: the layout goes back and the terminal to its tray", async () => {
    await dragShell(PLAN_RIGHT);
    drop(...PLAN_RIGHT);
    runStatusLineAction(lines().line!.id);
    expect(tree()).toEqual(TREE);
    expect(terminals.toTray).toHaveBeenCalledWith({ teamKey: TEAM, tabId: SESSION });
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("is not undone over a layout changed since: the terminal stays in its tile", async () => {
    await dragShell(PLAN_RIGHT);
    drop(...PLAN_RIGHT);
    const line = lines().line!;
    // A tab opened in a tile, which no step records.
    useTileCellTabs
      .getState()
      .update(TEAM, (c) =>
        new Map(c).set(PLAN, { keys: [PLAN, "doc:acme:default/x.md"], active: PLAN }),
      );
    runStatusLineAction(line.id);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN, AGENT]);
    expect(terminals.toTray).not.toHaveBeenCalled();
    expect(lines().line?.text).toBe("Nothing to undo: the layout changed since");
  });

  it("a shell's edge drop is recorded once its host has tagged it tiled, not before", async () => {
    const SHELL = "sh-1";
    seedTerminalTabs(TEAM, "w1", [SHELL, "sh-2"]);
    refetchTestLayout();
    // The open as the store makes it: the leaf is stored at once, and the shell's tile shows
    // only once the host's tag lands, later.
    terminals.open.mockImplementation((teamKey: string, _ref: unknown, to: TileTarget) => {
      if (!("beside" in to)) throw new Error("an edge");
      const stored = s().foregroundLayout[teamKey]!.root!;
      s().commitForegroundTileTree(teamKey, splitAt(stored, to.beside, to.axis, to.side, SHELL), {
        gesture: "tile.dragSplit",
      });
      setTimeout(() => tagTiled(SHELL));
      return { status: "opened", key: SHELL };
    });
    await startTileDrag({
      teamKey: TEAM,
      source: { kind: "terminal", cell: "w1", key: SHELL },
      pointerId: 1,
      x: CAPTION[0],
      y: CAPTION[1],
      bar: null,
      name: "zsh",
    });
    pointer("pointermove", ...PLAN_RIGHT);
    drop(...PLAN_RIGHT);
    // Not shown yet: nothing is recorded or posted.
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(undo.record).not.toHaveBeenCalled();
    expect(undoPosts()).toHaveLength(0);
    await vi.waitFor(() => expect(undoPosts()).toHaveLength(1));
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN, SHELL]);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(lines().line?.text).toBe(`Moved zsh to ${name(PLAN)}, right`);
    // Its Undo applies: the layout goes back, the shell to its tray.
    runStatusLineAction(lines().line!.id);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(terminals.toTray).toHaveBeenCalledWith({ teamKey: TEAM, tabId: SHELL });
  });

  it("a centre drop is recorded once its host's tag lands, not before", async () => {
    opens((land) => setTimeout(land));
    await dragShell(PLAN_CENTRE);
    drop(...PLAN_CENTRE);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN, AGENT]);
    expect(undo.record).not.toHaveBeenCalled();
    expect(undoPosts()).toHaveLength(0);
    await vi.waitFor(() => expect(undoPosts()).toHaveLength(1));
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(lines().line?.text).toBe(`Moved dev to ${name(PLAN)}`);
  });

  it("a centre drop its host rejects records nothing and posts no Undo", async () => {
    // The tag call fails: the open takes the tab back out of the tile, as its rollback does.
    opens((_land) =>
      setTimeout(() =>
        useTileCellTabs
          .getState()
          .update(TEAM, (c) => new Map(c).set(PLAN, { keys: [PLAN], active: PLAN })),
      ),
    );
    await dragShell(PLAN_CENTRE);
    drop(...PLAN_CENTRE);
    await vi.waitFor(() => expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]));
    // A tag landing after the rollback records nothing either: the wait was given up.
    tagTiled(SESSION);
    await new Promise((r) => setTimeout(r));
    expect(undo.record).not.toHaveBeenCalled();
    expect(undoPosts()).toHaveLength(0);
  });

  it.each([
    ["exits in place", () => terminalHost().exit(SESSION, 0)],
    ["is hidden", () => s().hideTerminalTab(TEAM, SESSION, "w1")],
  ] as const)("is cancelled when the dragged terminal %s", async (_name, change) => {
    seedTerminalTabs(TEAM, "w1", ["sh-2"]);
    refetchTestLayout();
    await dragShell(PLAN_RIGHT);
    expect(getTileDragView()?.zone).toMatchObject({ tileId: PLAN, side: "right" });
    change();
    refetchTestLayout();
    await vi.waitFor(() => expect(getTileDragView()).toBeNull());
    expect(lines().held).toBe(false);
    drop(...PLAN_RIGHT);
    expect(terminals.open).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("is cancelled by the dragged terminal ending: nothing opens or is recorded", async () => {
    const SHELL = "sh-1";
    seedTerminalTabs(TEAM, "w1", [SHELL, "sh-2"]);
    refetchTestLayout();
    await startTileDrag({
      teamKey: TEAM,
      source: { kind: "terminal", cell: "w1", key: SHELL },
      pointerId: 1,
      x: CAPTION[0],
      y: CAPTION[1],
      bar: null,
      name: "zsh",
    });
    pointer("pointermove", ...PLAN_RIGHT);
    expect(getTileDragView()?.zone).toMatchObject({ tileId: PLAN, side: "right" });
    terminalHost().closeTab(SHELL, "kill");
    refetchTestLayout();
    expect(getTileDragView()).toBeNull();
    expect(lines().held).toBe(false);
    drop(...PLAN_RIGHT);
    expect(terminals.open).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();
    expect(undoPosts()).toHaveLength(0);
  });

  it("a workspace's only terminal, on that workspace's edge: Undo reopens it, the terminal Hidden", async () => {
    const SHELL = "sh-1";
    const W1_RIGHT: [number, number] = [1190, 300];
    // The shell is the workspace's only tab.
    terminalHost().closeTab(SESSION, "kill");
    seedTerminalTabs(TEAM, "w1", [SHELL]);
    refetchTestLayout();
    // The real open and return, over the test terminal host.
    const real = await vi.importActual<typeof import("@/features/viewer/lib/tile-terminals")>(
      "@/features/viewer/lib/tile-terminals",
    );
    terminals.open.mockImplementation(real.openTerminalInTile);
    terminals.toTray.mockImplementation(real.returnToTray);
    __setHostDrawsWorkspaceLeavesForTest(true);
    try {
      await startTileDrag({
        teamKey: TEAM,
        source: { kind: "terminal", cell: "w1", key: SHELL },
        pointerId: 1,
        x: CAPTION[0],
        y: CAPTION[1],
        bar: null,
        name: "zsh",
      });
      pointer("pointermove", ...W1_RIGHT);
      expect(getTileDragView()?.zone).toMatchObject({ tileId: "w1", side: "right" });
      drop(...W1_RIGHT);
      // Its workspace is minimized, and its tile is where it was dropped.
      await vi.waitFor(() => expect(undoPosts()).toHaveLength(1));
      expect(s().softClosedWorkspaces[TEAM]?.w1).toBeTruthy();
      expect(leafWorkspaceIds(tree())).toEqual([SHELL, BOARD, PLAN]);
      expect(lines().line?.text).toBe("Moved zsh to w1, right");
      // Undo: the layout goes back, the workspace opens again, the shell is in its Hidden tabs.
      runStatusLineAction(lines().line!.id);
      await vi.waitFor(() =>
        expect(selectHiddenTerminalTabs(s(), TEAM, "w1").map((t) => t.id)).toEqual([SHELL]),
      );
      expect(s().softClosedWorkspaces[TEAM]?.w1).toBeFalsy();
      expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
      expect(selectWorkspaceTabs(s(), TEAM, "w1")).toEqual([]);
      expect(terminalHost().contains(SHELL)).toBe(true);
    } finally {
      __setHostDrawsWorkspaceLeavesForTest(false);
    }
  });

  it("offers no workspace's centre: a workspace's terminals are its own", async () => {
    await dragShell(W1_CENTRE);
    expect(getTileDragView()?.zone).toBeNull();
    drop(...W1_CENTRE);
    expect(terminals.open).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();
  });

  describe("from a workspace on another machine", () => {
    const REFUSAL = (machine: string) =>
      `dev runs on ${machine}, so its tab joins only ${machine} tiles. Move to New Window opens it in its own window.`;
    const refusals = (machine: string) =>
      status.post.mock.calls.filter(
        ([post]) => (post as { text: string }).text === REFUSAL(machine),
      );

    beforeEach(() => {
      const w1: Workspace = {
        ...ws("w1"),
        cwd: "",
        location: { kind: "machine", machineId: "m-build", requestId: "r1" },
      };
      useViewerStore.setState({ workspaces: { [TEAM]: [w1] } });
      registerMachineLookup((id) =>
        id === "m-build"
          ? ({ machineId: id, label: "Build box" } as unknown as MachineSummary)
          : null,
      );
    });
    afterEach(() => registerMachineLookup(() => null));

    it.each([
      ["a tile's edge", PLAN_RIGHT],
      ["a tile's centre", PLAN_CENTRE],
    ])("is offered no zone on %s: the hint says why, once, and nothing moves", async (_, to) => {
      await dragShell(to);
      expect(getTileDragView()?.zone).toBeNull();
      expect(lines().line?.text).toBe(REFUSAL("Build box"));
      pointer("pointermove", to[0] + 5, to[1]);
      drop(to[0] + 5, to[1]);
      expect(terminals.open).not.toHaveBeenCalled();
      expect(tree()).toEqual(TREE);
      expect(undo.record).not.toHaveBeenCalled();
      expect(undoPosts()).toHaveLength(0);
      expect(refusals("Build box")).toHaveLength(1);
    });

    it("names a machine no loaded list knows without its id", async () => {
      registerMachineLookup(() => null);
      await dragShell(PLAN_RIGHT);
      expect(lines().line?.text).toBe(
        "dev runs on a remote machine, so its tab joins only that machine's tiles. Move to New Window opens it in its own window.",
      );
      drop(...PLAN_RIGHT);
      expect(terminals.open).not.toHaveBeenCalled();
    });
  });

  it("refused by the open, says why and records nothing", async () => {
    terminals.open.mockReturnValue({ status: "refused", reason: "This terminal is not running." });
    await dragShell(PLAN_RIGHT);
    drop(...PLAN_RIGHT);
    expect(tree()).toEqual(TREE);
    expect(undo.record).not.toHaveBeenCalled();
    expect(undoPosts()).toHaveLength(0);
    expect(lines().line).toMatchObject({ kind: "info", text: "This terminal is not running." });
  });
});

describe("the pinned edge", () => {
  // The window is wider than the tiles: its right edge is the pinned bar, past the plan tile.
  const EDGE: [number, number] = [3030, 300];
  const PLAN_BAR_EMPTY: [number, number] = [2500, 16];
  const pin = vi.fn<(key: string) => Promise<"pinned" | "cancelled">>();
  let width = 0;

  beforeEach(() => {
    width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 3040 });
    pin.mockReset().mockResolvedValue("pinned");
    registerPinEdge({
      row: () => ({ explanation: "", hint: null, full: false }),
      pin,
    });
  });
  afterEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    resetPinEdgeForTests();
  });

  it("lights for a one-tab tile at the edge and pins it on drop: the tile leaves, one step", async () => {
    await dragTo({ cell: PLAN, key: null }, PLAN_BAR_EMPTY, EDGE);
    expect(getTileDragView()?.pinEdge).toMatchObject({ live: true });
    expect(getTileDragView()?.zone).toBeNull();
    expect(lines().line?.text).toBe(`Pin ${name(PLAN)} to the right edge`);
    drop(...EDGE);
    await frames();
    expect(pin).toHaveBeenCalledTimes(1);
    expect(pin).toHaveBeenCalledWith(PLAN);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD]);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(saves().at(-1)?.[0]).toEqual({ gesture: "tile.pinnedEdge" });
  });

  it("is offered, unlit, until the pointer reaches the edge", async () => {
    // Over the workspace's left edge band, a split zone, not the bar.
    await dragTo({ cell: PLAN, key: null }, PLAN_BAR_EMPTY, [40, 300]);
    expect(getTileDragView()?.pinEdge).toMatchObject({ live: false });
    expect(getTileDragView()?.zone).not.toBeNull();
  });

  it("offers a tile of several tabs no pin", async () => {
    await dragTo({ cell: BOARD, key: null }, BOARD_BAR_EMPTY, EDGE);
    expect(getTileDragView()?.pinEdge ?? null).toBeNull();
    drop(...EDGE);
    await frames();
    expect(pin).not.toHaveBeenCalled();
    expect(tree()).toEqual(TREE);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("refuses a tab dropped at the edge: only a tile is pinned", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, EDGE);
    expect(getTileDragView()?.pinEdge ?? null).toBeNull();
    expect(lines().line?.text).toBe("Only a tile can be pinned.");
    drop(...EDGE);
    await frames();
    expect(pin).not.toHaveBeenCalled();
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("pins nothing and records nothing when the bar keeps nothing (a full bar)", async () => {
    pin.mockResolvedValue("cancelled");
    await dragTo({ cell: PLAN, key: null }, PLAN_BAR_EMPTY, EDGE);
    drop(...EDGE);
    await frames();
    expect(pin).toHaveBeenCalledTimes(1);
    expect(tree()).toEqual(TREE);
    expect(undo.record).not.toHaveBeenCalled();
    expect(undoPosts()).toHaveLength(0);
  });

  it("pins nothing after Esc", async () => {
    await dragTo({ cell: PLAN, key: null }, PLAN_BAR_EMPTY, EDGE);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    drop(...EDGE);
    await frames();
    expect(pin).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("refuses no tab at the edge with no pinned edge in the window: nothing is said", async () => {
    resetPinEdgeForTests();
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, EDGE);
    expect(lines().line?.text).not.toBe("Only a tile can be pinned.");
    expect(
      status.post.mock.calls.filter(
        ([post]) => (post as { text: string }).text === "Only a tile can be pinned.",
      ),
    ).toHaveLength(0);
    drop(...EDGE);
    await frames();
    expect(pin).not.toHaveBeenCalled();
  });

  it("offers no pin with no pinned edge in the window", async () => {
    resetPinEdgeForTests();
    await dragTo({ cell: PLAN, key: null }, PLAN_BAR_EMPTY, EDGE);
    expect(getTileDragView()?.pinEdge ?? null).toBeNull();
    drop(...EDGE);
    await frames();
    expect(tree()).toEqual(TREE);
  });
});

describe("a cancel", () => {
  const cancels: [string, () => void][] = [
    ["Esc", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))],
    ["window blur", () => window.dispatchEvent(new Event("blur"))],
    ["a lost pointer", () => pointer("pointercancel", 2500, 300)],
    ["the target tile closed", () => s().closeForegroundTile(TEAM, PLAN, { gesture: "tab.close" })],
    [
      "the source tile's tabs changed",
      () =>
        useTileCellTabs
          .getState()
          .update(TEAM, (c) => new Map(c).set(BOARD, { keys: [BOARD, NOTES], active: BOARD })),
    ],
  ];

  it.each(cancels)(
    "by %s moves nothing, writes nothing and gives the line back",
    async (name, cancel) => {
      await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
      cancel();
      const byCancel = saves();
      expect(getTileDragView()).toBeNull();
      expect(lines().held).toBe(false);
      expect(lines().line?.text ?? "").not.toMatch(/Join as tab/);
      drop(...PLAN_CENTRE);
      expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
      expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
      expect(undo.record).not.toHaveBeenCalled();
      expect(undoPosts()).toHaveLength(0);
      // The drag saved nothing: only a cancel's own trigger (a tile closed) saves.
      expect(saves()).toEqual(byCancel);
      expect(byCancel).toEqual(
        name === "the target tile closed" ? [[{ gesture: "tab.close" }, expect.anything()]] : [],
      );
    },
  );
});

/** The tiles as the host mounts them: a body per tab in its frame, the bars the real tab bar,
 *  their tab actions the window's own (`useCellTabs`). */
function Tiles() {
  const { view } = useCellTabs(TEAM);
  const root = tree();
  if (root?.kind !== "split") return null;
  return (
    <TooltipProvider>
      <TileTabsContext.Provider value={view}>
        {root.children.map((child) => {
          if (child.kind !== "leaf") return null;
          if (child.id === "w1") return <div key="w1" data-tile-body="w1" data-tile-shown="true" />;
          const { keys, active } = tabsOf(view.cells, child.id);
          return keys.map((key) => (
            <div key={key} data-tile-body={key} data-tile-shown={String(key === active)}>
              <TileTabFrame tileKey={key}>
                <div />
              </TileTabFrame>
            </div>
          ));
        })}
      </TileTabsContext.Provider>
    </TooltipProvider>
  );
}

/** Lays the mounted tiles out as `draw` does: 3000 × 600, a bar 32 high, 100 px a tab. */
function measure() {
  const lefts: Record<string, [number, number]> = {
    w1: [0, 1200],
    [BOARD]: [1200, 900],
    [PLAN]: [2100, 900],
  };
  for (const body of document.querySelectorAll<HTMLElement>('[data-tile-body="w1"]'))
    box(body, 0, 0, 1200, HEIGHT);
  for (const frame of document.querySelectorAll<HTMLElement>("[data-tile-frame]")) {
    const [left, width] = lefts[frame.dataset.tileFrame ?? ""] ?? [0, 0];
    box(frame, left, 0, width, HEIGHT);
    const bar = frame.querySelector<HTMLElement>('[data-testid="tile-tab-bar"]');
    if (!bar) continue;
    box(bar, left, 0, width, BAR);
    bar
      .querySelectorAll<HTMLElement>("[data-tile-tab]")
      .forEach((tab, at) => box(tab, left + at * 100, 0, 100, BAR));
  }
}

/** Presses the shown `key` tab of the board's bar, as a mouse does, and waits for the drag. */
async function pressTab(key: string, x: number, y: number) {
  const tab = queryShown(
    `[data-tile-shown="true"] [data-tile-frame="${BOARD}"] [data-tile-tab="${key}"] [role="tab"]`,
  );
  if (!tab) throw new Error(`no ${key} tab`);
  fireEvent.pointerDown(tab, { button: 0, buttons: 1, pointerId: 1, clientX: x, clientY: y });
  // The press is the drag's once the flag is read: frames come off the pointer from then.
  await vi.waitFor(() =>
    expect(document.documentElement.classList.contains("dragging")).toBe(true),
  );
}

describe("pressed on the real tab bar", () => {
  beforeEach(() => {
    document.body.replaceChildren();
    render(<Tiles />);
    measure();
  });

  it("reorders a tab moved along its bar: the tab lifts, the drop moves it", async () => {
    await pressTab(NOTES, ...NOTES_TAB);
    act(() => pointer("pointermove", 1210, 16));
    expect(getTileDragView()?.gap).toEqual({ cell: BOARD, index: 0 });
    const lifted = barOf(BOARD)?.querySelector("[data-tile-tab-lifted]");
    expect(lifted?.getAttribute("data-tile-tab")).toBe(NOTES);
    act(() => drop(1210, 16));
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [NOTES, BOARD], active: NOTES });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(undoPosts()).toHaveLength(1);
    expect(document.documentElement.classList.contains("dragging")).toBe(false);
  });

  it("joins a tab dropped on another tile's centre", async () => {
    await pressTab(NOTES, ...NOTES_TAB);
    act(() => pointer("pointermove", ...PLAN_CENTRE));
    expect(getTileDragView()?.zone).toEqual({ tileId: PLAN, side: "center", action: "join" });
    act(() => drop(...PLAN_CENTRE));
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, NOTES], active: NOTES });
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD], active: BOARD });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(undoPosts()).toHaveLength(1);
  });
});
