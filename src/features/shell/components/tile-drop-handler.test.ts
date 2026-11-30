// SPDX-License-Identifier: MIT
/**
 * The tiles' drag over the real stores: each drop commits once, records one layout undo step,
 * focuses what moved and posts one status line with Undo; the drag holds the status line with
 * its hint while live; Esc, blur, a lost pointer and a layout change under the drag cancel it and
 * nothing moves; with the flag off nothing starts. Only the group-file write and the flag read
 * are faked, and the tiles are drawn as boxes the way the host lays them out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { nextLayoutUndo, resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { installTerminalLayoutHarness, refetchTestLayout } from "@/test/terminal-layout-harness";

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
const undo = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/shared/tiling/layout-undo", async (actual) => {
  const real = await actual<typeof import("@/shared/tiling/layout-undo")>();
  undo.record.mockImplementation(real.recordLayoutChange);
  return { ...real, recordLayoutChange: undo.record };
});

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

import { startTileDrag } from "./tile-drop-handler";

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
 *  tile's shown frame with its tab bar, 100 px a tab. */
function draw() {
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
        keys.forEach((tabKey, at) => {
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

  it("offers a tab no join with a workspace: its tabs are the workspace's own", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, W1_CENTRE);
    expect(getTileDragView()?.zone).toBeNull();
    drop(...W1_CENTRE);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("a drop", () => {
  it("joins a tab to a tile's centre: shown there, focused, one step and one line", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
    drop(...PLAN_CENTRE);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, NOTES], active: NOTES });
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD], active: BOARD });
    expect(undo.record).toHaveBeenCalledTimes(1);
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
    expect(client.saveLayout).toHaveBeenCalledTimes(1);
    expect(client.saveLayout.mock.calls[0]?.[2]).toEqual({ gesture: "tile.dragSplit" });
    expect(lines().line?.text).toBe(`Moved ${name(NOTES)} to ${name(PLAN)}, right`);
  });

  it("swaps a tile dragged by its bar onto a centre, as the swap op", async () => {
    await dragTo({ cell: BOARD, key: null }, BOARD_BAR_EMPTY, PLAN_CENTRE);
    expect(lines().line?.text).toBe(`Swap: ${name(PLAN)}`);
    drop(...PLAN_CENTRE);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", PLAN, BOARD]);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(client.saveLayout.mock.calls[0]?.[2]).toEqual({ gesture: "tile.dragSwap" });
    expect(lines().line?.text).toBe(`Swapped ${name(NOTES)} with ${name(PLAN)}`);
  });

  it("reorders a tab dragged along its own bar, with the gap drawn on that bar only", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, [1210, 16]);
    expect(getTileDragView()?.gap).toEqual({ cell: BOARD, index: 0 });
    expect(getTileDragView()?.zone).toBeNull();
    drop(1210, 16);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [NOTES, BOARD], active: NOTES });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(lines().line?.text).toBe(`Moved ${name(NOTES)} before ${name(BOARD)}`);
  });

  it("dropped where it sits changes nothing and records nothing", async () => {
    await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, [1390, 16]);
    drop(1390, 16);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
    expect(lines().held).toBe(false);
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
    expect(lines().line?.text).toBe("Nothing to undo");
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
    async (_, cancel) => {
      await dragTo({ cell: BOARD, key: NOTES }, NOTES_TAB, PLAN_CENTRE);
      const saves = client.saveLayout.mock.calls.length;
      cancel();
      expect(getTileDragView()).toBeNull();
      expect(lines().held).toBe(false);
      expect(lines().line?.text ?? "").not.toMatch(/Join as tab/);
      drop(...PLAN_CENTRE);
      expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
      expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES]);
      expect(undo.record).not.toHaveBeenCalled();
      // Only the cancel's own trigger (a tile closed) saved anything.
      expect(client.saveLayout.mock.calls.length - saves).toBeLessThanOrEqual(1);
    },
  );
});
