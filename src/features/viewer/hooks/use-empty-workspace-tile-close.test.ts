// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";
import { useTileFocus } from "@/shared/stores/tile-focus";
import {
  selectForegroundTileRoot,
  selectWorkspaceTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
} from "@/test/terminal-layout-harness";

import { readTileKeysFlag, resetTileKeysForTests } from "../lib/tile-key-actions";
import { useEmptyWorkspaceTileClose } from "./use-empty-workspace-tile-close";

/**
 * A workspace tile its last tab left closes, the only tile on screen excepted; a tab's ×, an
 * agent's close and an ended tab's Close all reach it through the host dropping the tab. Real
 * store over the test terminal host; only the group-file write is faked.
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

/** Workspaces `ids` open, the first active, arranged as `root`, each with its `tabs`. */
function seed(ids: string[], root: MosaicNode, tabs: Record<string, string[]>) {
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

beforeEach(async () => {
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useTileFocus.setState({ byTeam: {} });
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
});
afterEach(() => {
  resetTileKeysForTests();
  vi.restoreAllMocks();
});

describe("a workspace tile its last tab left", () => {
  it("closes, the tile beside it taking the space", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(openIds()).toEqual(["w2"]);
    expect(leaves()).toEqual(["w2"]);
  });

  it("hands focus to the tile beside it when the person was in it", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w1");
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(openIds()).toEqual(["w2"]);
    expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe(DOC);
  });

  it("leaves focus where it is when the person was elsewhere", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w2");
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(openIds()).toEqual(["w2"]);
    expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe("w2");
  });

  it("draws no other workspace in its place when it was the active one", async () => {
    // w3 is open but not on screen; the close of the active w1 must not draw it.
    seed(["w1", "w2", "w3"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"], w3: ["c"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(openIds()).toEqual(["w2", "w3"]);
    expect(leaves()).toEqual(["w2"]);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
  });

  it("stays when it is the only tile on screen", async () => {
    seed(["w1"], leaf("w1"), { w1: ["a"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(openIds()).toEqual(["w1"]);
    expect(tabsOf("w1")).toEqual([]);
  });

  it("is not a workspace that never had a tab: that one stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(openIds()).toEqual(["w1", "w2"]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("stays with tiles off", async () => {
    s().applyLayout({ kind: "tiles", on: false });
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(openIds()).toEqual(["w1", "w2"]);
  });
});

describe("the last tab's close through the store", () => {
  it("with tiles on opens no fresh shell: the tile closes", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().removeTerminalTab(TEAM, "a", "w1"));
    await settle();
    expect(openIds()).toEqual(["w2"]);
    expect(tabsOf("w2")).toEqual(["b"]);
  });

  it("with tiles off opens a fresh shell in its place, as before", async () => {
    s().applyLayout({ kind: "tiles", on: false });
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().removeTerminalTab(TEAM, "a", "w1"));
    await settle();
    expect(openIds()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toHaveLength(1);
    expect(tabsOf("w1")).not.toEqual(["a"]);
  });
});
