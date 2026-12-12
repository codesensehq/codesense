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
import { createNamedWorkspace, namedWorkspaceById } from "@/shared/stores/named-workspaces";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { TABS_MAX } from "@/shared/tiling/tile-tabs";
import { resetTileFileChangeForTests } from "./tile-file-change";
import { useTileGroupNames } from "./tile-group-names";
import {
  readTileKeysFlag,
  resetTileKeysForTests,
  setGroupLocked,
  spanGroup,
} from "./tile-key-actions";
import { resetTilePreviewsForTests } from "./tile-preview";
import { handleTileGroupRequest } from "./tile-group-requests";
import { resetTileSpanStackForTests } from "./tile-span-stack";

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
  resetTileSpanStackForTests();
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

  it("gives each open group its rect in percent of the tiles' area", () => {
    const { groups } = call("tile.list", {}) as {
      groups: { tileId: string; rect?: { x: number; y: number; w: number; h: number } }[];
    };
    const rectOf = (id: string) => groups.find((g) => g.tileId === id)?.rect;
    expect(rectOf(BOARD)).toEqual({ x: 40, y: 0, w: 30, h: 100 });
    expect(rectOf(PLAN)).toEqual({ x: 70, y: 0, w: 30, h: 100 });
  });

  it("lists a workspace's own tile as a group, named for its workspace, its terminals apart", () => {
    useTileCellTabs
      .getState()
      .update(TEAM, (c) => new Map([...c, ["w1", { keys: ["w1", SPEC], active: "w1" }]]));
    const { groups } = call("tile.list", {}) as {
      groups: {
        tileId: string;
        name: string;
        kind?: string;
        terminals?: unknown[];
        tabs: { key: string }[];
      }[];
    };
    const home = groups.find((g) => g.tileId === "w1");
    expect(home).toMatchObject({ kind: "workspace", name: "w1" });
    expect(Array.isArray(home?.terminals)).toBe(true);
    // Its own key stands for its terminals: the tabs are what joined it.
    expect(home?.tabs.map((t) => t.key)).toEqual([SPEC]);
    expect(groups.find((g) => g.tileId === BOARD)?.kind).toBeUndefined();
  });

  it("opens a ref into a workspace's tile by its name, after its terminals", () => {
    const reply = call("tile.openIn", { key: SPEC, group: "w1" }) as { tileId: string };
    expect(reply.tileId).toBe("w1");
    expect(keysOf("w1")).toEqual(["w1", SPEC]);
  });

  it("moves a tab into a workspace's tile as into any group", () => {
    call("tile.move", { tab: NOTES, to: { group: "w1" } });
    expect(keysOf("w1")).toEqual(["w1", NOTES]);
    expect(keysOf(BOARD)).not.toContain(NOTES);
  });

  it("names no workspace in the focused tiles, and refuses one it does not know", async () => {
    expect(call("tile.list", {})).not.toHaveProperty("workspace");
    expect(await failure("tile.list", { workspace: "nope" })).toBe("No workspace nope");
  });
});

describe("tile.move by direction", () => {
  it("moves a whole group a step that way, as the agent's undo step, keeping the focus", () => {
    const reply = call("tile.move", { group: PLAN, to: { direction: "left" }, session: "dev" });
    expect(reply).toMatchObject({ moved: true, tileId: PLAN, direction: "left" });
    // The plan joins the board's column, below it.
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(tree()).toMatchObject({ sizes: [40, 60], children: [{}, { axis: "column" }] });
    expect(focused()).toBe(BOARD);
    expect(undo.record).toHaveBeenCalledOnce();
    expect(undo.record.mock.calls[0]?.[2]).toEqual({ kind: "agent", id: "dev" });
  });

  it("says edge where the group can't go, and refuses a tab or a bad way", async () => {
    expect(call("tile.move", { group: PLAN, to: { direction: "up" } })).toMatchObject({
      moved: false,
      reason: "edge",
    });
    expect(undo.record).not.toHaveBeenCalled();
    expect(await failure("tile.move", { tab: NOTES, to: { direction: "left" } })).toMatch(
      /whole group/,
    );
    expect(await failure("tile.move", { group: PLAN, to: { direction: "north" } })).toMatch(
      /left, right, up or down/,
    );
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

  it("closes a workspace's tile as any group: its workspace stays open in the strip", async () => {
    // Another workspace is the active one: the active workspace is always drawn.
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
      activeWorkspace: { [TEAM]: "w2" },
    });
    expect(await call("tile.close", { group: "w1" })).toMatchObject({
      closed: "group",
      tileId: "w1",
    });
    expect(leafWorkspaceIds(tree())).not.toContain("w1");
    expect(s().workspaces[TEAM].map((w) => w.id)).toContain("w1");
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

  it("with activate false, adds the tab behind the shown one, and says why when refused", () => {
    const reply = call("tile.openIn", { key: SPEC, group: PLAN, activate: false, refused: true });
    expect(reply).toMatchObject({ activated: false, reason: "not-talking-to" });
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, SPEC], active: PLAN });
    expect(focused()).toBe(BOARD);
  });

  it("an open the engine let show says so", () => {
    const reply = call("tile.openIn", { key: SPEC, group: PLAN, activate: true });
    expect(reply).toMatchObject({ activated: true });
    expect(reply).not.toHaveProperty("reason");
  });

  it("with focus, takes the person to the group it opened in", () => {
    call("tile.openIn", { key: SPEC, group: PLAN, focus: true });
    expect(focused()).toBe(PLAN);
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

describe("a covered group", () => {
  it("is listed with the group covering it and its tabs, with no rect, and can't be closed", async () => {
    call("tile.move", { tab: NOTES, to: { group: PLAN } });
    // The board spans over the plan, whole.
    expect(spanGroup(TEAM, BOARD, "right")).toBe(true);
    const { groups } = call("tile.list", {}) as {
      groups: { tileId: string; coveredBy?: string; rect?: unknown; tabs: { key: string }[] }[];
    };
    const covered = groups.find((g) => g.tileId === PLAN);
    expect(covered?.coveredBy).toBeTruthy();
    expect(covered?.rect).toBeUndefined();
    expect(covered?.tabs.map((t) => t.key)).toEqual([PLAN, NOTES]);
    expect(await failure("tile.close", { group: PLAN })).toMatch(
      /is covered by .*uncovers it first/,
    );
  });

  it("minimize and restore are gone", async () => {
    expect(await failure("tile.minimize", { tileId: PLAN })).toMatch(/Unknown tile request/);
    expect(await failure("tile.restore", { tileId: PLAN })).toMatch(/Unknown tile request/);
  });
});

describe("tile.move to another workspace", () => {
  const G1 = "doc:acme:default/g1.md";
  let second = "";
  let hidden = "";
  let secondKey = "";
  let secondName = "";
  let hiddenName = "";
  const secondKeys = () => keysOf(G1);

  beforeEach(() => {
    second = createNamedWorkspace({ name: "Second", createdBy: "person" });
    hidden = createNamedWorkspace({ name: "Hidden", createdBy: "person" });
    secondName = namedWorkspaceById(second)?.name ?? "";
    hiddenName = namedWorkspaceById(hidden)?.name ?? "";
    secondKey = workspaceKey(TEAM, ws(second));
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws(second), ws(hidden)] },
      workspaceTileLayout: { [secondKey]: leaf(G1) },
    });
    useTileCellTabs
      .getState()
      .update(TEAM, (cells) => new Map([...cells, [G1, { keys: [G1], active: G1 }]]));
  });

  it("an open into a group never copies a ref live in another workspace's tiles", async () => {
    useTileCellTabs
      .getState()
      .update(TEAM, (cells) => new Map([...cells, [G1, { keys: [G1, SPEC], active: SPEC }]]));
    expect(await failure("tile.openIn", { key: SPEC, group: PLAN })).toBe(
      `${SPEC} is already open in another workspace's tiles; move it with tile_move`,
    );
    expect(keysOf(G1)).toEqual([G1, SPEC]);
  });

  it("puts a tab in a named group of a workspace that shows its own tiles, and says it is not undoable", () => {
    const reply = call("tile.move", { tab: NOTES, to: { workspace: secondName, group: G1 } }) as {
      undoable: boolean;
      note: string;
      workspace: string;
    };
    expect(secondKeys()).toEqual([G1, NOTES]);
    expect(keysOf(BOARD)).toEqual([BOARD]);
    expect(reply).toMatchObject({ undoable: false, workspace: secondName });
    expect(reply.note).toMatch(
      new RegExp(`Not undoable.*Undo.*tile_move.*"${secondName}".*"foreground"`),
    );
    expect(undo.record).not.toHaveBeenCalled();
    expect(focused()).toBe(BOARD);
  });

  it("joins the tile of a workspace no tile area shows, keeping what it shows", () => {
    call("tile.move", { tab: NOTES, to: { workspace: hiddenName } });
    expect(tabsOf(cells(), hidden).keys).toEqual([hidden, NOTES]);
    expect(keysOf(BOARD)).toEqual([BOARD]);
  });

  it("splits a new group beside a group of the other workspace's own tiles", () => {
    call("tile.move", { tab: NOTES, to: { workspace: secondName, group: G1, side: "right" } });
    const tree2 = useViewerStore.getState().workspaceTileLayout[secondKey];
    expect(leafWorkspaceIds(tree2)).toEqual([G1, NOTES]);
  });

  it("moves it back with the call the reply names", () => {
    call("tile.move", { tab: NOTES, to: { workspace: secondName, group: G1 } });
    call("tile.move", {
      tab: NOTES,
      workspace: secondName,
      to: { workspace: "foreground", group: BOARD },
    });
    expect(keysOf(BOARD)).toEqual([BOARD, NOTES]);
    expect(secondKeys()).toEqual([G1]);
  });

  it("refuses a whole group, a group of a workspace with no tiles of its own, and an unknown workspace", async () => {
    expect(
      await failure("tile.move", { group: BOARD, to: { workspace: secondName, group: G1 } }),
    ).toMatch(/whole group does not move/);
    expect(
      await failure("tile.move", { tab: NOTES, to: { workspace: hiddenName, group: G1 } }),
    ).toMatch(/shows no tile groups of its own/);
    expect(
      await failure("tile.move", { tab: NOTES, to: { workspace: hiddenName, side: "left" } }),
    ).toMatch(/shows no tile groups/);
    expect(await failure("tile.move", { tab: NOTES, to: { workspace: "Ghost" } })).toBe(
      "No workspace Ghost",
    );
    expect(keysOf(BOARD)).toEqual([BOARD, NOTES]);
  });

  it("puts the tab back where it was when the target takes no more tabs", async () => {
    const keys = Array.from({ length: TABS_MAX - 1 }, (_, i) => `doc:acme:default/f${i}.md`);
    useTileCellTabs
      .getState()
      .update(TEAM, (all) => new Map([...all, [G1, { keys: [G1, ...keys], active: G1 }]]));
    expect(
      await failure("tile.move", { tab: NOTES, to: { workspace: secondName, group: G1 } }),
    ).toMatch(/stays where it was/);
    expect(keysOf(BOARD)).toEqual([BOARD, NOTES]);
    expect(secondKeys()).not.toContain(NOTES);
  });
});

describe("a locked group", () => {
  beforeEach(() => useTileGroupNames.setState({ locked: {} }));
  const lock = (cell: string, on = true) => expect(setGroupLocked(TEAM, cell, on)).toBe(true);

  it("is listed as locked", () => {
    lock(BOARD);
    const groups = call("tile.list", {}) as { groups: Array<{ tileId: string; locked?: true }> };
    expect(groups.groups.find((g) => g.tileId === BOARD)?.locked).toBe(true);
    expect(groups.groups.find((g) => g.tileId === PLAN)?.locked).toBeUndefined();
  });

  it("refuses a close, a whole move and a rename, saying why, and changes nothing", async () => {
    lock(BOARD);
    lock("w1");
    for (const group of [BOARD, "w1"]) {
      expect(await failure("tile.close", { group })).toMatch(/is locked: unlock it/);
    }
    expect(await failure("tile.move", { group: BOARD, to: { direction: "right" } })).toMatch(
      /is locked/,
    );
    expect(await failure("tile.move", { group: BOARD, to: { group: PLAN } })).toMatch(/is locked/);
    expect(await failure("tile.rename", { tileId: BOARD, name: "Board" })).toMatch(/is locked/);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("keeps the group, not its tabs: a tab moves out and closes as in any group", async () => {
    lock(BOARD);
    expect(call("tile.move", { tab: NOTES, to: { group: PLAN } })).toMatchObject({ tileId: PLAN });
    expect(keysOf(PLAN)).toContain(NOTES);
    expect(await call("tile.close", { tab: PLAN })).toMatchObject({ closed: "tab" });
  });

  it("closes again once unlocked", async () => {
    lock(BOARD);
    lock(BOARD, false);
    expect(await call("tile.close", { group: BOARD })).toMatchObject({ closed: "group" });
    expect(leafWorkspaceIds(tree())).not.toContain(BOARD);
  });
});
