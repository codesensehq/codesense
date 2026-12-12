// SPDX-License-Identifier: MIT
/**
 * The tab and tile menus' moves over the real store: Split Right, Split Down and Move to ▸ put a
 * file, an agent or a shell tab where they say with its key unchanged, a tile's Move to ▸ moves
 * the whole tile, and the Pinned edge row closes a pinned tile out of the tree. Each commits
 * once and records once for layout undo; a move that changes nothing records nothing. Only the
 * group-file write and the flag read are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
} from "@/test/terminal-layout-harness";
import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import { resetStatusLineForTests } from "@/shared/stores/status-line-store";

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
  closedOf: () => [],
}));
const undo = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/shared/tiling/layout-undo", async (actual) => {
  const real = await actual<typeof import("@/shared/tiling/layout-undo")>();
  undo.record.mockImplementation(real.recordLayoutChange);
  return { ...real, recordLayoutChange: undo.record };
});
const status = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/shared/stores/status-line-store", async (actual) => {
  const real = await actual<typeof import("@/shared/stores/status-line-store")>();
  status.post.mockImplementation(real.postStatusLine);
  return { ...real, postStatusLine: status.post };
});

import {
  selectForegroundTileRoot,
  selectWorkspaceKey,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";

import { registerPinEdge, resetPinEdgeForTests } from "./pin-edge-slot";
import { useTileGroupNames } from "./tile-group-names";
import { handleTileGroupRequest } from "./tile-group-requests";
import {
  findTileGroup,
  groupNameOfTile,
  openKeyInTiles,
  renameTileGroup,
  tileGroupsOf,
  readTileKeysFlag,
  resetTileKeysForTests,
  tileNameOf,
  undoTileLayout,
} from "./tile-key-actions";
import { resetMoveHintForTests } from "./tile-move-hint";
import {
  moveRowsOf,
  moveTileTab,
  moveWholeTile,
  openToTheSide,
  pinKeyOf,
  pinTileToEdge,
  splitTileTab,
} from "./tile-menu-moves";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const PLAN = "doc:acme:default/plan.md";
const AGENT = "agent:acme:default/dev";
const SHELL = "term-1";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
/** A workspace, the board tile holding a file, an agent and a shell too, and the plan tile. */
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [40, 30, 30],
  children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
};

const tree = () => selectForegroundTileRoot(s(), TEAM);
const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
const focused = () => focusOfTeam(useTileFocus.getState().byTeam, TEAM).focused;
const leaves = () => leafWorkspaceIds(tree());
/** The kit op the last save carried. */
const lastGesture = () => client.saveLayout.mock.calls.at(-1)?.[3];
const lastCause = () => client.saveLayout.mock.calls.at(-1)?.[2];
const hints = () =>
  status.post.mock.calls.map(([post]) => post as { key?: string; kind: string; text: string });

function seed(root: MosaicNode = TREE) {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  // The shell is a tile's tab, so its session is tiled: its host has tagged it and taken it off
  // the workspace's strip.
  seedTerminalTabs(TEAM, "w1", [SHELL]);
  terminalHost().setTags(SHELL, { [TILE_TAG]: "w1" });
  terminalHost().placeTab(SHELL, selectWorkspaceKey(s(), TEAM, "w1"), "background");
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, NOTES, AGENT, SHELL], active: NOTES }]]));
  useTileFocus.setState({ byTeam: {} });
  useTileFocus.getState().focusTile(TEAM, BOARD);
  client.saveLayout.mockReset();
  status.post.mockClear();
  undo.record.mockClear();
}

beforeEach(async () => {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  useTileGroupNames.setState({ byScope: {} });
  resetLayoutUndoForTests();
  resetStatusLineForTests();
  resetMoveHintForTests();
  resetPinEdgeForTests();
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("a tab's Move to ▸ an existing tile", () => {
  it.each([
    ["a file", NOTES],
    ["an agent", AGENT],
    ["a shell", SHELL],
  ])("puts %s tab in that tile, shown, its key unchanged, and records once", (_, key) => {
    seed();
    const before = tree();
    expect(moveTileTab(TEAM, BOARD, key, { tileId: PLAN, side: "center" })).toBe(true);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, key], active: key });
    expect(tabsOf(cells(), BOARD).keys).not.toContain(key);
    // Joining a tile changes only the tabs, never the tree.
    expect(tree()).toBe(before);
    expect(focused()).toBe(PLAN);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(lastCause()).toBeUndefined();
    expect(hints()).toEqual([
      {
        key: "hint",
        kind: "info",
        text: `Moved ${tileNameOf(TEAM, key)} to ${tileNameOf(TEAM, PLAN)}`,
      },
    ]);
  });

  it("puts a tab in a workspace's tile as in any group, after its terminals", () => {
    seed();
    expect(moveTileTab(TEAM, BOARD, NOTES, { tileId: "w1", side: "center" })).toBe(true);
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1", NOTES]);
    expect(tabsOf(cells(), BOARD).keys).not.toContain(NOTES);
    expect(undo.record).toHaveBeenCalledTimes(1);
  });
});

describe("a tab's Move to ▸ a new tile, and Split Right and Split Down", () => {
  it.each([
    ["a file", NOTES],
    ["an agent", AGENT],
    ["a shell", SHELL],
  ])("Split Right puts %s tab in a new tile right of its own, and records once", (_, key) => {
    seed();
    expect(splitTileTab(TEAM, BOARD, key, "right")).toBe(true);
    expect(leaves()).toEqual(["w1", BOARD, key, PLAN]);
    expect(tabsOf(cells(), BOARD).keys).not.toContain(key);
    expect(focused()).toBe(key);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(lastCause()).toEqual({ gesture: "tile.splitRight" });
  });

  it("Split Right of a tile's namesake tab names the tile it left by its new name", () => {
    seed();
    expect(splitTileTab(TEAM, BOARD, BOARD, "right")).toBe(true);
    expect(hints()).toEqual([
      { key: "hint", kind: "info", text: "Moved board.html to notes.md, right" },
    ]);
  });

  it("Split Down puts the tab in a new tile below its own", () => {
    seed();
    expect(splitTileTab(TEAM, BOARD, AGENT, "down")).toBe(true);
    const root = tree();
    expect(root?.kind === "split" && root.children[1]).toEqual({
      kind: "split",
      axis: "column",
      sizes: [50, 50],
      children: [leaf(BOARD), leaf(AGENT)],
    });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(lastCause()).toEqual({ gesture: "tile.splitDown" });
    expect(hints()).toEqual([
      // The drag's words: the tile it went beside, and the side.
      { key: "hint", kind: "info", text: "Moved dev to board.html, below" },
    ]);
  });

  it("New tile, left puts the tab in a new tile left of its own", () => {
    seed();
    expect(moveTileTab(TEAM, BOARD, SHELL, { tileId: BOARD, side: "left" })).toBe(true);
    expect(leaves()).toEqual(["w1", SHELL, BOARD, PLAN]);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(lastCause()).toEqual({ gesture: "tile.moveTo" });
  });

  it("changes nothing and records nothing for a one-tab tile's own tab", () => {
    seed();
    expect(splitTileTab(TEAM, PLAN, PLAN, "right")).toBe(false);
    expect(moveTileTab(TEAM, BOARD, NOTES, { tileId: BOARD, side: "center" })).toBe(false);
    expect(client.saveLayout).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();
    expect(status.post).not.toHaveBeenCalled();
  });

  it("does nothing with the flag off", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seed();
    expect(splitTileTab(TEAM, BOARD, NOTES, "right")).toBe(false);
    expect(moveWholeTile(TEAM, PLAN, { tileId: BOARD, side: "left" })).toBe(false);
    expect(leaves()).toEqual(["w1", BOARD, PLAN]);
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("a tile's Move to ▸", () => {
  it("moves the whole tile beside another with one move kit op, and records once", () => {
    seed();
    expect(moveWholeTile(TEAM, PLAN, { tileId: BOARD, side: "left" })).toBe(true);
    expect(leaves()).toEqual(["w1", PLAN, BOARD]);
    expect(tabsOf(cells(), BOARD).keys).toEqual([BOARD, NOTES, AGENT, SHELL]);
    expect(lastGesture()).toEqual({
      op: "move",
      leafId: PLAN,
      target: { targetWorkspaceId: BOARD, axis: "row", side: "before" },
    });
    expect(lastCause()).toEqual({ gesture: "tile.moveTo" });
    expect(focused()).toBe(PLAN);
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("puts every tab of a tile into another, its shown tab shown, and records once", () => {
    seed();
    expect(moveWholeTile(TEAM, BOARD, { tileId: PLAN, side: "center" })).toBe(true);
    expect(leaves()).toEqual(["w1", PLAN]);
    expect(tabsOf(cells(), PLAN)).toEqual({
      keys: [PLAN, BOARD, NOTES, AGENT, SHELL],
      active: NOTES,
    });
    expect(undo.record).toHaveBeenCalledTimes(1);
  });

  it("records nothing for a move onto itself, and a workspace's tile joins no other group", () => {
    seed();
    expect(moveWholeTile(TEAM, PLAN, { tileId: PLAN, side: "left" })).toBe(false);
    // Its terminals stay its own: a workspace's whole tile moves beside, never into, another.
    expect(moveWholeTile(TEAM, "w1", { tileId: PLAN, side: "center" })).toBe(false);
    expect(undo.record).not.toHaveBeenCalled();
    expect(status.post).not.toHaveBeenCalled();
  });

  it("joins a group's tabs into a workspace's tile, as into any group", () => {
    seed();
    expect(moveWholeTile(TEAM, PLAN, { tileId: "w1", side: "center" })).toBe(true);
    expect(tabsOf(cells(), "w1").keys).toEqual(["w1", PLAN]);
  });
});

describe("the Move to ▸ rows", () => {
  it("lists every other tile by name, then a new tile on each side, with their keys", () => {
    seed();
    const rows = moveRowsOf(TEAM, BOARD, { kind: "tab", key: NOTES });
    expect(rows.map((r) => [r.label, r.key, r.disabled])).toEqual([
      [groupNameOfTile(TEAM, PLAN), "right", false],
      ["New tile, left", null, false],
      ["New tile, above", "up", false],
      ["New tile, right", null, false],
      ["New tile, below", "down", false],
    ]);
  });

  it("shows a tile's keys only when it has one tab", () => {
    seed();
    const one = moveRowsOf(TEAM, PLAN, { kind: "tile" });
    expect(one[0]).toMatchObject({ label: groupNameOfTile(TEAM, BOARD), key: "left" });
    expect(one.find((r) => r.label === "New tile, left")).toMatchObject({ disabled: false });
    // Nothing is right of the plan tile, so a new tile there is no move.
    expect(one.find((r) => r.label === "New tile, right")).toMatchObject({ disabled: true });
    const many = moveRowsOf(TEAM, BOARD, { kind: "tile" });
    expect(many.every((r) => r.key === null)).toBe(true);
  });
});

describe("the Pinned edge row", () => {
  it("on pinned, closes the tile out of the tree once and says where it went", async () => {
    seed();
    const pin = vi.fn(async () => "pinned" as const);
    registerPinEdge({ row: () => ({ explanation: "", hint: null, full: false }), pin });
    await pinTileToEdge(TEAM, PLAN);
    expect(pin).toHaveBeenCalledWith(PLAN);
    expect(leaves()).toEqual(["w1", BOARD]);
    expect(lastGesture()).toEqual({ op: "close", leafId: PLAN });
    expect(lastCause()).toEqual({ gesture: "tile.pinnedEdge" });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(hints()).toEqual([
      { key: "hint", kind: "info", text: `Pinned ${tileNameOf(TEAM, PLAN)} to the right edge` },
    ]);
  });

  it("says the edge's own pinned text when its row gives one", async () => {
    seed();
    registerPinEdge({
      row: () => ({
        explanation: "",
        hint: null,
        full: false,
        pinned: "Pinned plan to the right edge",
      }),
      pin: async () => "pinned",
    });
    await pinTileToEdge(TEAM, PLAN);
    expect(hints()).toEqual([{ key: "hint", kind: "info", text: "Pinned plan to the right edge" }]);
  });

  it("is offered for a one-tab tile only: a tile of more tabs pins nothing", async () => {
    seed();
    const pin = vi.fn(async () => "pinned" as const);
    const row = vi.fn(() => ({ explanation: "", hint: null, full: false }));
    registerPinEdge({ row, pin });
    expect(pinKeyOf(TEAM, BOARD)).toBeNull();
    await expect(pinTileToEdge(TEAM, BOARD)).resolves.toBe(false);
    expect(row).not.toHaveBeenCalled();
    expect(pin).not.toHaveBeenCalled();
    expect(leaves()).toEqual(["w1", BOARD, PLAN]);
    expect(client.saveLayout).not.toHaveBeenCalled();
  });

  it("names and pins a one-tab tile's tab, not its cell id, once the first tab has gone", async () => {
    seed();
    // The board tile's first tab closed and the rest moved off: its cell keeps the board's id.
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[BOARD, { keys: [NOTES], active: NOTES }]]));
    const pin = vi.fn(async () => "pinned" as const);
    const row = vi.fn(() => ({ explanation: "", hint: null, full: false }));
    registerPinEdge({ row, pin });
    expect(pinKeyOf(TEAM, BOARD)).toBe(NOTES);
    await expect(pinTileToEdge(TEAM, BOARD)).resolves.toBe(true);
    expect(row).toHaveBeenCalledWith(NOTES);
    expect(pin).toHaveBeenCalledWith(NOTES);
    expect(leaves()).toEqual(["w1", PLAN]);
    expect(lastGesture()).toEqual({ op: "close", leafId: BOARD });
    expect(hints()).toEqual([
      { key: "hint", kind: "info", text: `Pinned ${tileNameOf(TEAM, NOTES)} to the right edge` },
    ]);
  });

  it("on cancelled, changes and records nothing", async () => {
    seed();
    registerPinEdge({
      row: () => ({ explanation: "", hint: "", full: true }),
      pin: async () => "cancelled",
    });
    await pinTileToEdge(TEAM, PLAN);
    expect(leaves()).toEqual(["w1", BOARD, PLAN]);
    expect(client.saveLayout).not.toHaveBeenCalled();
    expect(undo.record).not.toHaveBeenCalled();
    expect(status.post).not.toHaveBeenCalled();
  });
});

describe("Open to the side", () => {
  const FRESH = "doc:acme:default/team-handbook.md";

  it("puts a file not yet open in a new tile right of the focused one, focused", () => {
    seed();
    expect(openToTheSide(TEAM, FRESH)).toBe(true);
    expect(leaves()).toEqual(["w1", BOARD, FRESH, PLAN]);
    expect(tabsOf(cells(), BOARD).keys).not.toContain(FRESH);
    expect(focused()).toBe(FRESH);
    expect(lastCause()).toEqual({ gesture: "docTile.openSide" });
  });

  it("is one layout undo step: one undo takes the new tile and its file away", () => {
    seed();
    const before = tree();
    const tabsBefore = tabsOf(cells(), BOARD);
    expect(openToTheSide(TEAM, FRESH)).toBe(true);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(tree()).toEqual(before);
    expect(tabsOf(cells(), BOARD)).toEqual(tabsBefore);
  });

  it("focuses a file already open where it is, adding no tile and recording nothing", () => {
    seed();
    const before = tree();
    expect(openToTheSide(TEAM, NOTES)).toBe(true);
    expect(tree()).toBe(before);
    expect(tabsOf(cells(), BOARD)).toEqual({ keys: [BOARD, NOTES, AGENT, SHELL], active: NOTES });
    expect(focused()).toBe(BOARD);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("is refused with the flag off", async () => {
    seed();
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    expect(openToTheSide(TEAM, FRESH)).toBe(false);
  });
});

describe("opening a file already open", () => {
  it("focuses its tab in the tile that holds it and opens no second copy", () => {
    seed();
    useTileFocus.getState().focusTile(TEAM, PLAN);
    const before = tree();
    expect(openKeyInTiles(TEAM, AGENT)).toBe(true);
    expect(tree()).toBe(before);
    expect(tabsOf(cells(), BOARD).active).toBe(AGENT);
    expect(tabsOf(cells(), PLAN).keys).toEqual([PLAN]);
    expect(focused()).toBe(BOARD);
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("naming a tile group", () => {
  it("a name shows in the Move to ▸ rows, and an empty name puts the default back", () => {
    seed();
    const dflt = groupNameOfTile(TEAM, PLAN);
    expect(renameTileGroup(TEAM, PLAN, "  Plans ")).toMatchObject({ ok: true, name: "Plans" });
    expect(moveRowsOf(TEAM, BOARD, { kind: "tile" })[0]?.label).toBe("Plans");
    expect(renameTileGroup(TEAM, PLAN, "")).toMatchObject({ ok: true, nameIsDefault: true });
    expect(groupNameOfTile(TEAM, PLAN)).toBe(dflt);
  });

  it("refuses a name another group has, an over-long one, and a tile that is no group", () => {
    seed();
    renameTileGroup(TEAM, PLAN, "Plans");
    expect(renameTileGroup(TEAM, BOARD, "Plans")).toMatchObject({ ok: false });
    expect(renameTileGroup(TEAM, BOARD, "x".repeat(201))).toMatchObject({ ok: false });
    expect(renameTileGroup(TEAM, "no-such-tile", "W")).toMatchObject({ ok: false });
    expect(groupNameOfTile(TEAM, BOARD)).not.toBe("Plans");
  });

  it("names a workspace's tile for its workspace, and renames it as any group", () => {
    seed();
    const dflt = groupNameOfTile(TEAM, "w1");
    expect(dflt).toBeTruthy();
    expect(renameTileGroup(TEAM, "w1", "Home")).toMatchObject({ ok: true });
    expect(groupNameOfTile(TEAM, "w1")).toBe("Home");
    expect(renameTileGroup(TEAM, "w1", "")).toMatchObject({ ok: true });
    expect(groupNameOfTile(TEAM, "w1")).toBe(dflt);
  });

  it("is one undo step, and an undo gives the previous name back", () => {
    seed();
    const dflt = groupNameOfTile(TEAM, PLAN);
    renameTileGroup(TEAM, PLAN, "Plans");
    renameTileGroup(TEAM, PLAN, "Roadmap");
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(groupNameOfTile(TEAM, PLAN)).toBe("Plans");
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(groupNameOfTile(TEAM, PLAN)).toBe(dflt);
  });

  it("is listed with nameIsDefault, found by id or exact name", () => {
    seed();
    renameTileGroup(TEAM, PLAN, "Plans");
    const row = tileGroupsOf(TEAM)?.find((g) => g.tileId === PLAN);
    expect(row).toEqual({ tileId: PLAN, name: "Plans", nameIsDefault: false });
    expect(tileGroupsOf(TEAM)?.find((g) => g.tileId === BOARD)?.nameIsDefault).toBe(true);
    expect(findTileGroup(TEAM, { name: "Plans" })).toMatchObject({ ok: true });
    expect(findTileGroup(TEAM, { name: "nope" })).toMatchObject({ ok: false });
    expect(findTileGroup(TEAM, { tileId: "nope" })).toMatchObject({ ok: false });
  });
});

describe("the MCP tile group requests", () => {
  it("tile.list names each group with its default state, and tile.rename sets and resets one", () => {
    seed();
    const listed = () =>
      (handleTileGroupRequest("tile.list", {}) as { groups: { tileId: string; name: string }[] })
        .groups;
    expect(listed().map((g) => g.tileId)).toContain(PLAN);
    expect(
      handleTileGroupRequest("tile.rename", { tileId: PLAN, name: "Plans", session: "s1" }),
    ).toEqual({ tileId: PLAN, name: "Plans", nameIsDefault: false });
    expect(listed().find((g) => g.tileId === PLAN)?.name).toBe("Plans");
    expect(handleTileGroupRequest("tile.rename", { tileId: PLAN, name: "" })).toMatchObject({
      nameIsDefault: true,
    });
  });

  it("an unknown id, an unknown name or a duplicate name is a clear error", () => {
    seed();
    expect(() => handleTileGroupRequest("tile.rename", { tileId: "nope", name: "x" })).toThrow(
      /no group with tileId nope/,
    );
    handleTileGroupRequest("tile.rename", { tileId: PLAN, name: "Plans" });
    expect(() => handleTileGroupRequest("tile.rename", { tileId: BOARD, name: "Plans" })).toThrow(
      /already named/,
    );
  });
});
