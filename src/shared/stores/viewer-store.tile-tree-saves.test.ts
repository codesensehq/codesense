// SPDX-License-Identifier: MIT
/**
 * A gesture on a team's foreground saves the tree it holds, tiles included: a resize, a preset,
 * a swap or a leaf's close never drops a doc or terminal tile from the group file, nor from the
 * stored tree. Real store over the test terminal host; only the group-file write is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
} from "@/test/terminal-layout-harness";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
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

import {
  createTerminalTab,
  selectForegroundTileRoot,
  useViewerStore,
  type Workspace,
} from "./viewer-store";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const DOC = "doc:acme:default/board.html";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
/** Two workspaces, a doc tile and a terminal moved into a tile. */
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [25, 25, 25, 25],
  children: [leaf("w1"), leaf("w2"), leaf(DOC), leaf("t")],
};

function seed(root: MosaicNode | null = TREE) {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
    activeWorkspace: { [TEAM]: "w1" },
    softClosedWorkspaces: { [TEAM]: { w3: { workspace: ws("w3") } } } as never,
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
  });
  seedTerminalTabs(TEAM, "w1", [
    "a",
    { session: "t", placement: "background", tags: { [TILE_TAG]: "w1" } },
  ]);
  seedTerminalTabs(TEAM, "w2", ["b"]);
  refetchTestLayout();
  client.saveLayout.mockClear();
}

/** The leaves of the tree the last save wrote. */
const savedLeaves = () => {
  const calls = client.saveLayout.mock.calls;
  return leafWorkspaceIds((calls[calls.length - 1]?.[1] as MosaicNode | null) ?? null);
};
const storedLeaves = () => leafWorkspaceIds(s().foregroundLayout[TEAM]?.root ?? null);

beforeEach(() => {
  s().applyLayout({ kind: "tiles", on: true });
});
afterEach(() => vi.restoreAllMocks());

describe("a foreground gesture saves the tiles its tree holds", () => {
  it("a resize", () => {
    seed();
    s().setForegroundNodeSizes(TEAM, [], [40, 20, 20, 20]);
    expect(savedLeaves()).toEqual(["w1", "w2", DOC, "t"]);
    expect(storedLeaves()).toEqual(["w1", "w2", DOC, "t"]);
  });

  it("a preset keeps the tiles after its arrangement of the workspaces", () => {
    seed();
    s().setForegroundPreset(TEAM, "rows");
    expect(savedLeaves()).toEqual(["w1", "w2", DOC, "t"]);
    expect(storedLeaves()).toEqual(["w1", "w2", DOC, "t"]);
  });

  it("a preset with no tiles keeps the workspaces the tree draws, in its arrangement", () => {
    seed({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf("w2")] });
    s().setForegroundPreset(TEAM, "rows");
    expect(storedLeaves()).toEqual(["w1", "w2"]);
    expect(savedLeaves()).toEqual(["w1", "w2"]);
  });

  it("a swap of the focused workspace for a minimized one", () => {
    seed();
    s().replaceFocusedLeafWorkspace(TEAM, "w3");
    expect(storedLeaves()).toEqual(["w3", "w2", DOC, "t"]);
    expect(savedLeaves()).toEqual(["w3", "w2", DOC, "t"]);
  });

  it("closing a tile's leaf prunes only that leaf", () => {
    seed();
    s().closeForegroundTile(TEAM, DOC, { gesture: "tab.close" });
    expect(storedLeaves()).toEqual(["w1", "w2", "t"]);
    expect(savedLeaves()).toEqual(["w1", "w2", "t"]);
    const call = client.saveLayout.mock.calls.at(-1);
    expect(call?.slice(2, 4)).toEqual([{ gesture: "tab.close" }, { op: "close", leafId: DOC }]);
    // It remembers nothing to reopen.
    expect(call?.[4]).toBeUndefined();
  });

  it("closing a workspace's leaf is not a tile close", () => {
    seed();
    s().closeForegroundTile(TEAM, "w1", { gesture: "tab.close" });
    expect(storedLeaves()).toEqual(["w1", "w2", DOC, "t"]);
    expect(client.saveLayout).not.toHaveBeenCalled();
  });
});

describe("the tree the tile host draws", () => {
  it("is the stored tree, tiles included", () => {
    seed();
    expect(leafWorkspaceIds(selectForegroundTileRoot(s(), TEAM))).toEqual(["w1", "w2", DOC, "t"]);
  });

  it("is the active workspace alone when no tree is stored, never one tile per open workspace", () => {
    seed(null);
    expect(leafWorkspaceIds(selectForegroundTileRoot(s(), TEAM))).toEqual(["w1"]);
  });

  it("keeps its identity while nothing it reads changes", () => {
    seed(null);
    const first = selectForegroundTileRoot(s(), TEAM);
    useViewerStore.setState({ cliExpanded: !s().cliExpanded });
    expect(selectForegroundTileRoot(s(), TEAM)).toBe(first);
  });
});

describe("making a tile's workspace active keeps every tile on screen", () => {
  const drawn = () => leafWorkspaceIds(selectForegroundTileRoot(s(), TEAM));
  /** The tree places w1; w2 is drawn beside it only because it is active. */
  function seedBeside() {
    seed(leaf("w1"));
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2"), ws("w4")] },
      activeWorkspace: { [TEAM]: "w2" },
    });
    seedTerminalTabs(TEAM, "w1", ["a", "a2"]);
    client.saveLayout.mockClear();
    expect(drawn()).toEqual(["w1", "w2"]);
  }

  it("a press in the other tile stores the tree it draws, so neither tile goes", () => {
    seedBeside();
    s().switchWorkspace(TEAM, "w1");
    expect(drawn()).toEqual(["w1", "w2"]);
    expect(storedLeaves()).toEqual(["w1", "w2"]);
    expect(savedLeaves()).toEqual(["w1", "w2"]);
  });

  it("a tab picked, opened or closed in the other tile leaves the tiles as they were", async () => {
    seedBeside();
    s().switchWorkspace(TEAM, "w1");
    s().setActiveTerminalTab(TEAM, "a2", "w1");
    expect(drawn()).toEqual(["w1", "w2"]);
    await s().addTerminalTab(TEAM, createTerminalTab(), "w1");
    expect(drawn()).toEqual(["w1", "w2"]);
    s().hideTerminalTab(TEAM, "a", "w1");
    expect(drawn()).toEqual(["w1", "w2"]);
  });

  it("saves nothing when the tree already places every tile it draws", () => {
    seed({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf("w2")] });
    s().switchWorkspace(TEAM, "w2");
    s().switchWorkspace(TEAM, "w1");
    expect(storedLeaves()).toEqual(["w1", "w2"]);
    expect(client.saveLayout).not.toHaveBeenCalled();
  });
});

describe("closing the active workspace with tiles on", () => {
  /** w4 is open and next in the strip after w1, but the tree does not draw it. */
  function seedOffScreenNeighbour() {
    seed();
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w4"), ws("w2")] },
      trayFullOrderByTeam: { [TEAM]: ["w1", "w4", "w2"] },
    });
  }

  it("goes to a neighbour the tiles draw, never to a workspace open off screen", () => {
    seedOffScreenNeighbour();
    s().closeWorkspace(TEAM, "w1");
    expect(s().activeWorkspace[TEAM]).toBe("w2");
    // Nothing pinned w4 into the tree: the stored tree still holds only what it drew.
    expect(storedLeaves()).not.toContain("w4");
  });

  it("reopened, the closed workspace's tree is the one it closed from", () => {
    seedOffScreenNeighbour();
    const before = s().foregroundLayout[TEAM]?.root;
    s().closeWorkspace(TEAM, "w1");
    s().openWorkspace({
      teamKey: TEAM,
      workspaceId: "w1",
      kind: "generic",
      cwd: "/w1",
      focus: true,
    });
    expect(s().activeWorkspace[TEAM]).toBe("w1");
    expect(s().foregroundLayout[TEAM]?.root).toEqual(before);
  });

  it("with no drawn survivor, goes to the team's first root", () => {
    // The tree draws only w1; w4 and w2 are open off screen, w4 first in the strip after it.
    seed(leaf("w1"));
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w2"), ws("w1"), ws("w4")] },
      trayFullOrderByTeam: { [TEAM]: ["w1", "w4", "w2"] },
    });
    s().closeWorkspace(TEAM, "w1");
    expect(s().activeWorkspace[TEAM]).toBe("w2");
  });

  it("with tiles off, keeps the strip rule", () => {
    seedOffScreenNeighbour();
    useViewerStore.setState({ terminalLayout: { ...s().terminalLayout, tiles: false } });
    s().closeWorkspace(TEAM, "w1");
    expect(s().activeWorkspace[TEAM]).toBe("w4");
  });
});
