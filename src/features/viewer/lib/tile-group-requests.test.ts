// SPDX-License-Identifier: MIT
/**
 * The MCP tile tools' viewer side over the real tile store: each rearranging request commits
 * once, records one undo step and leaves keyboard focus where it was; a request that names no
 * group, or an ambiguous one, or changes nothing, throws the message the tool returns.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { installTerminalLayoutHarness, refetchTestLayout } from "@/test/terminal-layout-harness";
import { applyClosed, kitOpProblem } from "@/shared/tiling/apply-kit-op";
import type { KitOp } from "@/shared/tiling/kit-op";
import type { ClosedEntry } from "@/shared/tiling/tile-keys";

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
const client = vi.hoisted(() => ({ saveLayout: vi.fn(), closed: [] as readonly ClosedEntry[] }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: client.saveLayout,
  closedOf: () => client.closed,
  whenPlaced: () => undefined,
}));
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
vi.mock("@/shared/stores/status-line-store", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/status-line-store")>()),
  postStatusLine: vi.fn(),
}));

import {
  selectForegroundTileRoot,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { resetTileFileChangeForTests } from "./tile-file-change";
import { readTileKeysFlag, resetTileKeysForTests } from "./tile-key-actions";
import { resetTilePreviewsForTests } from "./tile-preview";
import { handleTileGroupRequest } from "./tile-group-requests";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const PLAN = "doc:acme:default/plan.md";
const SPEC = "doc:acme:default/spec.md";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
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
const keysOf = (cell: string) => tabsOf(cells(), cell).keys;
const call = (op: string, args: Record<string, unknown>) => handleTileGroupRequest(op, args);
const failure = async (op: string, args: Record<string, unknown>) => {
  try {
    await call(op, args);
  } catch (e) {
    return (e as Error).message;
  }
  return null;
};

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
  useTileFocus.getState().focusTile(TEAM, BOARD);
  client.saveLayout.mockReset();
  client.saveLayout.mockImplementation(keepClosed);
  client.closed = [];
  undo.record.mockClear();
}

beforeEach(async () => {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetLayoutUndoForTests();
  resetTilePreviewsForTests();
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
  seed();
});
afterEach(() => {
  document.body.replaceChildren();
  resetTileFileChangeForTests();
  vi.restoreAllMocks();
});

describe("tile.list", () => {
  it("lists each group's tabs in order with the shown one marked", () => {
    const { groups } = call("tile.list", {}) as {
      groups: { tileId: string; tabs: { key: string; title: string; active?: boolean }[] }[];
    };
    const board = groups.find((g) => g.tileId === BOARD);
    expect(board?.tabs.map((t) => t.key)).toEqual([BOARD, NOTES]);
    expect(board?.tabs.map((t) => t.active)).toEqual([false, true]);
    expect(board?.tabs[1].title).toBe("notes.md");
  });

  it("names no workspace in the focused tiles, and refuses one it does not know", async () => {
    expect(call("tile.list", {})).not.toHaveProperty("workspace");
    expect(await failure("tile.list", { workspace: "nope" })).toBe("No workspace nope");
  });
});

describe("tile.move", () => {
  it("joins a tab to another group by its tileId, as one undo step, leaving focus alone", () => {
    const reply = call("tile.move", { tab: NOTES, to: { group: PLAN } });
    expect(reply).toMatchObject({ tab: NOTES, tileId: PLAN, side: "center" });
    expect(keysOf(PLAN)).toContain(NOTES);
    expect(keysOf(BOARD)).toEqual([BOARD]);
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(focused()).toBe(BOARD);
  });

  it("finds a tab by its exact title and a group by its name", () => {
    const { groups } = call("tile.list", {}) as { groups: { tileId: string; name: string }[] };
    const plan = groups.find((g) => g.tileId === PLAN);
    call("tile.move", { tab: "notes.md", to: { group: plan?.name } });
    expect(keysOf(PLAN)).toContain(NOTES);
  });

  it("splits a tab out beside its own group when no target group is named", () => {
    const before = leafWorkspaceIds(tree()).length;
    call("tile.move", { tab: NOTES, to: { side: "right" } });
    expect(leafWorkspaceIds(tree()).length).toBe(before + 1);
    expect(keysOf(BOARD)).toEqual([BOARD]);
    const leaves = leafWorkspaceIds(tree());
    expect(leaves.indexOf(NOTES)).toBe(leaves.indexOf(BOARD) + 1);
  });

  it("puts a split-out group on the named side of another group", () => {
    call("tile.move", { tab: NOTES, to: { group: PLAN, side: "left" } });
    const leaves = leafWorkspaceIds(tree());
    expect(leaves.indexOf(NOTES)).toBe(leaves.indexOf(PLAN) - 1);
    expect(keysOf(PLAN)).toEqual([PLAN]);
  });

  it("moves a whole group beside another, with its tabs", () => {
    call("tile.move", { group: BOARD, to: { group: PLAN, side: "right" } });
    const leaves = leafWorkspaceIds(tree());
    expect(leaves.indexOf(BOARD)).toBe(leaves.indexOf(PLAN) + 1);
    expect(keysOf(BOARD)).toEqual([BOARD, NOTES]);
  });

  it("joins a whole group into another as tabs", () => {
    call("tile.move", { group: BOARD, to: { group: PLAN } });
    expect(keysOf(PLAN)).toEqual([PLAN, BOARD, NOTES]);
    expect(leafWorkspaceIds(tree())).not.toContain(BOARD);
  });

  it("reorders a tab before or after another, or to an index", () => {
    expect(call("tile.move", { tab: NOTES, to: { before: BOARD } })).toMatchObject({ index: 0 });
    expect(keysOf(BOARD)).toEqual([NOTES, BOARD]);
    call("tile.move", { tab: NOTES, to: { after: BOARD } });
    expect(keysOf(BOARD)).toEqual([BOARD, NOTES]);
    call("tile.move", { tab: NOTES, to: { index: 0 } });
    expect(keysOf(BOARD)).toEqual([NOTES, BOARD]);
  });

  it("says why it did nothing", async () => {
    expect(await failure("tile.move", { to: { group: PLAN } })).toMatch(/give a tab, or the group/);
    expect(await failure("tile.move", { tab: NOTES, to: { group: "ghost" } })).toBe(
      "no group ghost",
    );
    expect(await failure("tile.move", { tab: "ghost.md", to: { group: PLAN } })).toMatch(/no tab/);
    expect(await failure("tile.move", { tab: NOTES, to: { group: BOARD } })).toMatch(/already in/);
    expect(await failure("tile.move", { tab: NOTES, to: { side: "sideways" } })).toMatch(
      /side is one of/,
    );
    expect(await failure("tile.move", { tab: NOTES, to: { after: NOTES } })).toMatch(
      /beside itself/,
    );
    expect(await failure("tile.move", { group: BOARD, to: { before: NOTES } })).toMatch(
      /give the tab/,
    );
    expect(await failure("tile.move", { tab: NOTES, to: { index: 9 } })).toMatch(/index is 0 to 1/);
    expect(keysOf(BOARD)).toEqual([BOARD, NOTES]);
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("tile.close", () => {
  it("closes a tab, leaving its group", async () => {
    expect(await call("tile.close", { tab: NOTES })).toMatchObject({ closed: "tab", tab: NOTES });
    expect(keysOf(BOARD)).toEqual([BOARD]);
  });

  it("closes a whole group with its tabs", async () => {
    expect(await call("tile.close", { group: BOARD })).toMatchObject({
      closed: "group",
      tileId: BOARD,
    });
    expect(leafWorkspaceIds(tree())).not.toContain(BOARD);
  });

  it("is declined with the reason a close check gives", async () => {
    const { registerBeforeClose } = await import("@/shared/tiling/tile-before-close");
    const off = registerBeforeClose(() => ({
      closed: false,
      reason: "unsavedEdits",
      fix: "Save or discard the edits.",
    }));
    expect(await failure("tile.close", { tab: NOTES })).toMatch(/unsavedEdits\. Save or discard/);
    expect(await failure("tile.close", { group: BOARD })).toMatch(/was not closed/);
    off();
    expect(keysOf(BOARD)).toEqual([BOARD, NOTES]);
  });

  it("names a tab or a group, and knows which", async () => {
    expect(await failure("tile.close", {})).toMatch(/give a tab, or the group/);
    expect(await failure("tile.close", { group: "ghost" })).toBe("no group ghost");
  });
});

describe("tile.openIn", () => {
  it("opens a ref as the shown tab of a named group", () => {
    const reply = call("tile.openIn", { key: SPEC, group: PLAN });
    expect(reply).toMatchObject({ key: SPEC, tileId: PLAN, side: "center" });
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: SPEC });
    expect(undo.record).toHaveBeenCalledTimes(1);
    expect(focused()).toBe(BOARD);
  });

  it("opens it as a new group on a side of the named group", () => {
    call("tile.openIn", { key: SPEC, group: PLAN, side: "bottom" });
    expect(leafWorkspaceIds(tree())).toHaveLength(4);
    expect(keysOf(PLAN)).toEqual([PLAN]);
  });

  it("does not copy a ref that is already open: it says where it is", async () => {
    expect(await failure("tile.openIn", { key: NOTES, group: PLAN })).toMatch(
      /already open in .*tile_move/,
    );
    expect(await failure("tile.openIn", { group: PLAN })).toMatch(/tile ref/);
    expect(await failure("tile.openIn", { key: SPEC, group: "ghost" })).toBe("no group ghost");
    expect(undo.record).not.toHaveBeenCalled();
  });
});

describe("minimize and restore take a workspace", () => {
  it("act on the focused tiles without one, and refuse a workspace they do not know", async () => {
    expect(call("tile.minimize", { tileId: PLAN })).toMatchObject({
      minimized: true,
      changed: true,
    });
    expect(await failure("tile.restore", { tileId: PLAN, workspace: "ghost" })).toBe(
      "No workspace ghost",
    );
    expect(call("tile.restore", { tileId: PLAN })).toMatchObject({ minimized: false });
  });

  it("lists a minimized group with the tabs it keeps", () => {
    call("tile.move", { tab: NOTES, to: { group: PLAN } });
    call("tile.minimize", { tileId: PLAN });
    const { groups } = call("tile.list", {}) as {
      groups: { tileId: string; minimized: boolean; tabs: { key: string }[] }[];
    };
    const parked = groups.find((g) => g.tileId === PLAN);
    expect(parked?.minimized).toBe(true);
    expect(parked?.tabs.map((t) => t.key)).toEqual([PLAN, NOTES]);
  });
});
