// SPDX-License-Identifier: MIT
/**
 * The tiles' drag between the file area and the workspaces, over the real stores: a file area
 * tab dragged out shows the existing zones over every tile of main's workspace and of a slot's
 * workspace, and a drop moves the file there as one layout step in that tree that its undo gives
 * back to the area; a tab no workspace can hold lights no zone, shows the not-allowed cursor and
 * snaps back saying why; a file tab or a one-tab tile dragged onto the area's strip becomes its
 * tab; a tab dragged along the strip reorders. Only the group-file write and the flag read are
 * faked, and the tiles are drawn as boxes the way the host lays them out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { installTerminalLayoutHarness, refetchTestLayout } from "@/test/terminal-layout-harness";
import { pageTileKey } from "@/shared/tiling/tile-kinds";
import { workspaceKey } from "@/shared/lib/workspace-key";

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

import { getTileDragView } from "@/features/viewer/lib/tile-drag-state";
import {
  readTileKeysFlag,
  resetTileKeysForTests,
  undoTileLayout,
} from "@/features/viewer/lib/tile-key-actions";
import {
  getStatusLineState,
  releaseStatusLine,
  resetStatusLineForTests,
} from "@/shared/stores/status-line-store";
import {
  selectForegroundTileRoot,
  selectScopeTileRoot,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { EMPTY_FILE_AREA } from "@/shared/stores/file-area-state";

import { FILE_AREA_CELL, resetFileAreaForTests } from "../file-area/file-area";
import { startTileDrag } from "./tile-drop-handler";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const PLAN = "doc:acme:default/plan.md";
const SPEC = "doc:acme:default/spec.md";
const OTHER = "doc:acme:default/other.md";
const SETTINGS_REFUSAL = "Settings apply to the whole app, so they open here only.";
const SPARE = "doc:acme:default/spare.md";
const SETTINGS = pageTileKey("virtual://settings")!;
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const SLOT = workspaceKey(TEAM, ws("w2"));
const SLOT_TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [50, 50],
  children: [leaf("w2"), leaf(OTHER)],
};
/** A workspace, the board tile holding the notes too, and the plan tile. */
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [40, 30, 30],
  children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
};
// Main: 3000 × 600, w1 0–1200, board 1200–2100, plan 2100–3000. The file area's strip is at
// 3000–3600, its tabs 100 px each; the slot's tiles are at 4000–5000, w2 then OTHER.
const BAR = 32;
const tree = () => selectForegroundTileRoot(s(), TEAM);
const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
const area = () => s().fileArea;

function box(el: HTMLElement, left: number, top: number, width: number, height: number) {
  el.getBoundingClientRect = () => new DOMRect(left, top, width, height);
}

/** Draws a tile as the host does: a body per tab, the shown one visible, with its tab bar. */
function drawTile(cell: string, left: number, width: number, plain = false) {
  if (plain) {
    const body = document.body.appendChild(document.createElement("div"));
    body.dataset.tileBody = cell;
    body.dataset.tileShown = "true";
    box(body, left, 0, width, 600);
    return;
  }
  const { keys, active } = tabsOf(cells(), cell);
  for (const key of keys) {
    const body = document.body.appendChild(document.createElement("div"));
    body.dataset.tileBody = key;
    body.dataset.tileShown = String(key === active);
    const frame = body.appendChild(document.createElement("div"));
    frame.dataset.tileFrame = cell;
    box(frame, left, 0, width, 600);
    const bar = frame.appendChild(document.createElement("div"));
    bar.setAttribute("data-testid", "tile-tab-bar");
    box(bar, left, 0, width, BAR);
    keys.forEach((tabKey, at) => {
      const wrap = bar.appendChild(document.createElement("div"));
      wrap.dataset.tileTab = tabKey;
      box(wrap, left + at * 100, 0, 100, BAR);
    });
  }
}

/** Draws main's tiles, the slot's and the file area's strip. */
function draw() {
  document.body.replaceChildren();
  const root = tree();
  if (root?.kind !== "split") throw new Error("a row of tiles");
  let left = 0;
  root.children.forEach((child, i) => {
    if (child.kind !== "leaf") throw new Error("a row of leaves");
    const width = (root.sizes[i] / 100) * 3000;
    drawTile(child.id, left, width, child.id === "w1");
    left += width;
  });
  const slot = selectScopeTileRoot(s(), SLOT);
  if (slot?.kind === "split") {
    slot.children.forEach((child, i) => {
      if (child.kind === "leaf") drawTile(child.id, 4000 + i * 500, 500, child.id === "w2");
    });
  }
  const region = document.body.appendChild(document.createElement("div"));
  region.setAttribute("data-file-area", "");
  box(region, 3000, 0, 600, 600);
  const body = region.appendChild(document.createElement("div"));
  body.dataset.tileBody = area().active ?? "";
  body.dataset.tileShown = "true";
  const bar = body.appendChild(document.createElement("div"));
  bar.setAttribute("data-testid", "tile-tab-bar");
  box(bar, 3000, 0, 600, BAR);
  area().tabs.forEach((tabKey, at) => {
    const wrap = bar.appendChild(document.createElement("div"));
    wrap.dataset.tileTab = tabKey;
    box(wrap, 3000 + at * 100, 0, 100, BAR);
  });
}

const areaBar = () =>
  queryShown(
    "[data-file-area] [data-tile-body][data-tile-shown='true'] [data-testid='tile-tab-bar']",
  );
const barOf = (cell: string) =>
  queryShown(`[data-tile-shown="true"] [data-tile-frame="${cell}"] [data-testid="tile-tab-bar"]`);

const pointer = (type: string, x: number, y: number, init: PointerEventInit = {}) =>
  window.dispatchEvent(
    new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, buttons: 1, ...init }),
  );
const drop = (x: number, y: number) => pointer("pointerup", x, y, { buttons: 0 });

/** Presses the area's pill `key` and moves to (tx, ty). */
async function dragOut(key: string, [tx, ty]: [number, number]) {
  const at = area().tabs.indexOf(key);
  const handle = await startTileDrag({
    teamKey: TEAM,
    source: { kind: "outside", cell: FILE_AREA_CELL, key },
    pointerId: 1,
    x: 3050 + at * 100,
    y: 16,
    bar: areaBar(),
  });
  pointer("pointermove", tx, ty);
  return handle;
}

/** Presses a tile's tab or the tile and moves to (tx, ty). */
async function dragIn(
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

function seed({ tabs = [SPEC, NOTES] as string[], slot = true } = {}) {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root: TREE } } as never,
    foregroundLayoutByRail: {},
    workspaceTileLayout: slot ? { [SLOT]: SLOT_TREE } : {},
    fileArea: { ...EMPTY_FILE_AREA, tabs, active: tabs[0] ?? null },
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, SPARE], active: BOARD }]]));
  useTileFocus.setState({ byTeam: {} });
  client.saveLayout.mockClear();
  draw();
}

const PLAN_CENTRE: [number, number] = [2550, 300];
const PLAN_RIGHT: [number, number] = [2950, 300];
const W1_CENTRE: [number, number] = [600, 300];
const SLOT_OTHER_CENTRE: [number, number] = [4750, 300];
const AREA_STRIP_FIRST: [number, number] = [3010, 16];
const AREA_STRIP_END: [number, number] = [3590, 16];

beforeEach(async () => {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetLayoutUndoForTests();
  resetStatusLineForTests();
  resetFileAreaForTests();
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
  seed();
});
afterEach(() => {
  window.dispatchEvent(new Event("blur"));
  releaseStatusLine();
  document.body.replaceChildren();
  document.body.style.cursor = "";
});

describe("a tab dragged out of the file area", () => {
  it("shows the zones over every tile of main's workspace and of a slot's", async () => {
    await dragOut(SPEC, PLAN_CENTRE);
    const view = getTileDragView();
    const ids = view?.tiles.map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining(["w1", BOARD, PLAN, "w2", OTHER]));
    expect(view?.zone).toEqual({ tileId: PLAN, side: "center", action: "join" });
    expect(getStatusLineState().held).toBe(true);
    // The source pill is the one lifted, and the area keeps the tab until the drop.
    expect(view?.source).toEqual({ kind: "outside", cell: FILE_AREA_CELL, key: SPEC });
    expect(area().tabs).toEqual([SPEC, NOTES]);
  });

  it("joins a main tile's centre: the file leaves the area, one step, and its undo gives it back", async () => {
    await dragOut(SPEC, PLAN_CENTRE);
    drop(...PLAN_CENTRE);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
    expect(area().tabs).toEqual([NOTES]);
    expect(getStatusLineState().line).toMatchObject({ kind: "undo", action: { label: "Undo" } });
    undoTileLayout(TEAM);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
    // It returns as the shown tab.
    expect(area().tabs).toEqual([NOTES, SPEC]);
    expect(area().active).toBe(SPEC);
  });

  it("splits off into its own tile on an edge", async () => {
    await dragOut(NOTES, PLAN_RIGHT);
    drop(...PLAN_RIGHT);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN, NOTES]);
    expect(area().tabs).toEqual([SPEC]);
    expect(client.saveLayout.mock.calls.map((c) => c[2])).toEqual([{ gesture: "tile.dragSplit" }]);
  });

  it("closes the area with its last tab, and the undo reopens it", async () => {
    seed({ tabs: [SPEC] });
    await dragOut(SPEC, PLAN_CENTRE);
    drop(...PLAN_CENTRE);
    expect(area().tabs).toEqual([]);
    undoTileLayout(TEAM);
    expect(area().tabs).toEqual([SPEC]);
    expect(area().active).toBe(SPEC);
  });

  it("drops into a slot workspace's own tree, which its own undo reverses", async () => {
    await dragOut(SPEC, SLOT_OTHER_CENTRE);
    drop(...SLOT_OTHER_CENTRE);
    const cellsNow = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cellsNow, OTHER)).toEqual({ keys: [OTHER, SPEC], active: SPEC });
    expect(area().tabs).toEqual([NOTES]);
    undoTileLayout(SLOT);
    expect(tabsOf(cells(), OTHER).keys).toEqual([OTHER]);
    expect(area().tabs).toEqual([NOTES, SPEC]);
  });

  it("offers no workspace's centre: a workspace's tabs are its own", async () => {
    await dragOut(SPEC, W1_CENTRE);
    expect(getTileDragView()?.zone).toBeNull();
    drop(...W1_CENTRE);
    expect(area().tabs).toEqual([SPEC, NOTES]);
  });

  it("reorders along its own strip", async () => {
    await dragOut(SPEC, AREA_STRIP_END);
    expect(getTileDragView()?.gap).toEqual({ cell: FILE_AREA_CELL, index: 2 });
    drop(...AREA_STRIP_END);
    expect(area().tabs).toEqual([NOTES, SPEC]);
    expect(area().active).toBe(SPEC);
    expect(client.saveLayout).not.toHaveBeenCalled();
  });

  it("a tab dropped where it sits changes nothing", async () => {
    await dragOut(SPEC, AREA_STRIP_FIRST);
    drop(...AREA_STRIP_FIRST);
    expect(area().tabs).toEqual([SPEC, NOTES]);
  });

  it("is cancelled by the area losing the tab under it", async () => {
    await dragOut(SPEC, PLAN_CENTRE);
    s().persistState();
    useViewerStore.setState({ fileArea: { ...area(), tabs: [NOTES], active: NOTES } });
    expect(getTileDragView()).toBeNull();
    drop(...PLAN_CENTRE);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
  });
});

describe("a tab only the area holds", () => {
  beforeEach(() => seed({ tabs: [SETTINGS, SPEC] }));

  it("lights no zone, shows the not-allowed cursor and says why", async () => {
    await dragOut(SETTINGS, PLAN_CENTRE);
    const view = getTileDragView();
    expect(view?.tiles).toEqual([]);
    expect(view?.zone).toBeNull();
    expect(document.body.style.cursor).toBe("not-allowed");
    expect(getStatusLineState().line?.text).toBe(SETTINGS_REFUSAL);
  });

  it("snaps back on release and announces the reason", async () => {
    await dragOut(SETTINGS, PLAN_CENTRE);
    drop(...PLAN_CENTRE);
    expect(area().tabs).toEqual([SETTINGS, SPEC]);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
    expect(document.body.style.cursor).toBe("");
    expect(getStatusLineState().line?.text).toBe(SETTINGS_REFUSAL);
  });

  it("still reorders within the strip", async () => {
    await dragOut(SETTINGS, AREA_STRIP_END);
    expect(document.body.style.cursor).toBe("");
    drop(...AREA_STRIP_END);
    expect(area().tabs).toEqual([SPEC, SETTINGS]);
  });
});

describe("a file dragged onto the file tabs", () => {
  it("a tab becomes a tab of the area at the gap, and the undo puts it back", async () => {
    await dragIn({ cell: BOARD, key: BOARD }, [1250, 16], AREA_STRIP_FIRST);
    expect(getTileDragView()?.gap).toEqual({ cell: FILE_AREA_CELL, index: 0 });
    drop(...AREA_STRIP_FIRST);
    expect(area().tabs).toEqual([BOARD, SPEC, NOTES]);
    expect(area().active).toBe(BOARD);
    // The tile named for it goes by its other tab.
    expect(leafWorkspaceIds(tree())).toEqual(["w1", SPARE, PLAN]);
    undoTileLayout(TEAM);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, SPARE]);
    expect(area().tabs).toEqual([SPEC, NOTES]);
  });

  it("a tile holding one file becomes a tab, and its tile closes", async () => {
    await dragIn({ cell: PLAN, key: null }, [2150, 16], AREA_STRIP_END);
    drop(...AREA_STRIP_END);
    expect(area().tabs).toEqual([SPEC, NOTES, PLAN]);
    expect(leafWorkspaceIds(tree())).not.toContain(PLAN);
  });

  it("a workspace is never offered to the strip", async () => {
    await dragIn({ cell: "w1", key: null }, [100, 100], AREA_STRIP_END);
    expect(getTileDragView()?.gap).toBeNull();
    drop(...AREA_STRIP_END);
    expect(area().tabs).toEqual([SPEC, NOTES]);
  });
});
