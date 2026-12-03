// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileFocus } from "@/shared/stores/tile-focus";
import {
  selectForegroundTileRoot,
  selectWorkspaceTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
} from "@/test/terminal-layout-harness";

import { readTileKeysFlag, resetTileKeysForTests, undoTileLayout } from "../lib/tile-key-actions";
import { useEmptyWorkspaceTileClose } from "./use-empty-workspace-tile-close";

/**
 * A workspace tile whose last live tab ended closes, the only tile on screen excepted; a tab's ×,
 * an agent's close and an ended tab's Close all reach it through the host dropping the tab, and a
 * clean exit counts too. A tab that moved is no end. Real store over the test terminal host; only
 * the group-file write is faked.
 */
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
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));

installTerminalLayoutHarness();

const TEAM = "acme:default";
const DOC = "doc:acme:default/board.html";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (...children: MosaicNode[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  sizes: children.map(() => 100 / children.length),
  children,
});
const s = () => useViewerStore.getState();
const settle = () => act(() => new Promise<void>((r) => setTimeout(r)));
const openIds = () => (s().workspaces[TEAM] ?? []).map((w) => w.id);
const leaves = () => leafWorkspaceIds(selectForegroundTileRoot(s(), TEAM));
const tabsOf = (id: string) => selectWorkspaceTabs(s(), TEAM, id).map((t) => t.sessionId);
const keyOf = (id: string) => `${TEAM}|${id}`;

type Seed =
  | string
  | { session: string; placement?: "tab" | "background"; tags?: Record<string, string> };

/** Workspaces `ids` open, the first active, arranged as `root`, each with its `tabs`. */
function seed(ids: string[], root: MosaicNode, tabs: Record<string, Seed[]>) {
  useViewerStore.setState({
    workspaces: { [TEAM]: ids.map(ws) },
    activeWorkspace: { [TEAM]: ids[0] },
    softClosedWorkspaces: {},
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
  });
  for (const [id, sessions] of Object.entries(tabs)) seedTerminalTabs(TEAM, id, sessions);
  refetchTestLayout();
}

/** The host drops `session`'s tab, as it does after a kill (the ×, an agent's close) or an ended
 *  tab's Close. */
const hostDrops = (session: string) => act(() => void terminalHost().closeTab(session, "kill"));
/** `session`'s process exits with `code`; its tab stays, exited. */
const hostExits = (session: string, code: number) =>
  act(() => void terminalHost().exit(session, code));

beforeEach(async () => {
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useTileFocus.setState({ byTeam: {} });
  resetLayoutUndoForTests();
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
});
afterEach(() => {
  resetTileKeysForTests();
  vi.restoreAllMocks();
});

describe("a workspace tile whose last tab ended", () => {
  it("closes, the tile beside it taking the space; the workspace stays open in the strip", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w2"]);
    expect(openIds()).toEqual(["w1", "w2"]);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
  });

  it("is one undo step: one undo brings the tile back", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w2"]);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(undoTileLayout(TEAM)).toBe(false);
  });

  it("hands focus to the tile beside it when the person was in it", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w1");
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual([DOC, "w2"]);
    expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe(DOC);
  });

  it("reads keyboard focus in its body as the person being in it", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    const body = document.createElement("div");
    body.dataset.tileBody = "w1";
    const button = document.createElement("button");
    body.append(button);
    document.body.append(body);
    button.focus();
    try {
      renderHook(() => useEmptyWorkspaceTileClose(TEAM));
      await hostDrops("a");
      expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe(DOC);
    } finally {
      body.remove();
    }
  });

  it("moves no focus while the person types outside the tiles, in the active workspace's tile or not", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w1");
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    try {
      renderHook(() => useEmptyWorkspaceTileClose(TEAM));
      await hostDrops("a");
      expect(leaves()).toEqual([DOC, "w2"]);
      expect(document.activeElement).toBe(input);
      expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe("w1");
    } finally {
      input.remove();
    }
  });

  it("stays when every other tile is a doc or a tile of tabs: nothing else can be the active workspace", async () => {
    seed(["w1"], row(leaf("w1"), leaf(DOC)), { w1: ["a"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w1", DOC]);
    expect(tabsOf("w1")).toEqual([]);
  });

  it("leaves focus where it is when the person was elsewhere", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w2");
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual([DOC, "w2"]);
    expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe("w2");
  });

  it("draws no other workspace in its place when it was the active one", async () => {
    // w3 is open but not on screen; the close of the active w1 must not draw it.
    seed(["w1", "w2", "w3"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"], w3: ["c"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w2"]);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
  });

  it("stays when it is the only tile on screen", async () => {
    seed(["w1"], leaf("w1"), { w1: ["a"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w1"]);
    expect(tabsOf("w1")).toEqual([]);
  });

  it("is not a workspace that never had a tab: that one stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("stays with tiles off", async () => {
    s().applyLayout({ kind: "tiles", on: false });
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w1", "w2"]);
  });
});

describe("a tab that left its tile without ending", () => {
  it("adopted into another workspace: the tile stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().adoptTerminalSession(TEAM, "a", "w2"));
    await settle();
    expect(tabsOf("w1")).toEqual([]);
    expect(tabsOf("w2")).toEqual(["b", "a"]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("moved to another workspace by its host: the tile stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => void terminalHost().placeTab("a", keyOf("w2"), "tab"));
    expect(tabsOf("w1")).toEqual([]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("torn off into a tile of another window: the tile stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => {
      terminalHost().placeTab("a", keyOf("w1"), "background");
      terminalHost().setTags("a", { [TILE_TAG]: "w1" });
    });
    expect(tabsOf("w1")).toEqual([]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("a workspace with an agent in a tile of its own keeps its tile when its last tab ends", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), {
      w1: ["a", { session: "t", placement: "background", tags: { [TILE_TAG]: "w1" } }],
      w2: ["b"],
    });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(tabsOf("w1")).toEqual([]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });
});

describe("a tab whose process exited", () => {
  it("cleanly, code 0: the tile closes, and undo brings it back with its tab", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostExits("a", 0);
    expect(leaves()).toEqual(["w2"]);
    expect(tabsOf("w1")).toEqual(["a"]);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toEqual(["a"]);
  });

  it("with a failure: the tile stays with its ended bar until the tab is closed", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostExits("a", 1);
    expect(leaves()).toEqual(["w1", "w2"]);
    await hostDrops("a");
    expect(leaves()).toEqual(["w2"]);
  });
});

describe("the last tab's close through the store", () => {
  it("with tiles on opens no fresh shell: the tile closes", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().removeTerminalTab(TEAM, "a", "w1"));
    await settle();
    expect(leaves()).toEqual(["w2"]);
    expect(tabsOf("w1")).toEqual([]);
  });

  it("with tiles off opens a fresh shell in its place, as before", async () => {
    s().applyLayout({ kind: "tiles", on: false });
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().removeTerminalTab(TEAM, "a", "w1"));
    await settle();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toHaveLength(1);
    expect(tabsOf("w1")).not.toEqual(["a"]);
  });
});
