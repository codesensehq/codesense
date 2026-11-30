// SPDX-License-Identifier: MIT
import { useOrgStore } from "./org-store";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

// With the tiles flag on, every layout change the store makes reaches the layout client's
// saveLayout, so a relaunch reads it back from the group file: a preset change, a focused-leaf
// replace, a terminal re-key that moves a tab grid to a new key and a team rename that moves
// the team's foreground to its new key.

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  listNotes: vi.fn().mockResolvedValue([]),
  readNote: vi
    .fn()
    .mockResolvedValue({ id: "n1", title: "Scratch", pinned: false, lastOpenedAt: 0, content: "" }),
  createNote: vi.fn().mockResolvedValue({
    id: "n2",
    title: "Untitled",
    pinned: false,
    lastOpenedAt: 0,
    content: "",
  }),
  writeNote: vi.fn().mockResolvedValue(undefined),
  updateNoteMeta: vi
    .fn()
    .mockResolvedValue({ id: "n1", title: "Scratch", pinned: false, lastOpenedAt: 0 }),
  deleteNote: vi.fn().mockResolvedValue([]),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));

const client = vi.hoisted(() => ({ saveLayout: vi.fn() }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("./layout-store-client")>()),
  saveLayout: client.saveLayout,
}));

import {
  useViewerStore,
  effectiveMosaicRoot,
  selectWorkspaceKey,
  teamTileOrder,
  type SoftClosedWorkspace,
  type Workspace,
} from "./viewer-store";
import { seedTerminalTabs, installTerminalLayoutHarness } from "@/test/terminal-layout-harness";
import { foregroundTilesFor } from "@/features/viewer/lib/foreground-tiles";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling";
import { isLayoutCause } from "@/shared/tiling/gestures";

const TEAM = "acme:default";
const A = "e-1-a";
const B = "e-1-b";
const M = "e-1-minimized";

installTerminalLayoutHarness();

const ws = (id: string): Workspace => ({ id, kind: "story", cwd: `/${id}`, status: "ready" });
const shadow = (id: string): SoftClosedWorkspace => ({ workspace: ws(id) });

/** The foreground tree the team shows now. */
const shownRoot = () => {
  const s = useViewerStore.getState();
  const ids = foregroundTilesFor(s.workspaces[TEAM] ?? [], teamTileOrder(s, TEAM)).map((w) => w.id);
  return effectiveMosaicRoot(s.foregroundLayout[TEAM], ids);
};

/** The last saveLayout call: its target, tree, cause and gesture. */
const lastSave = () =>
  client.saveLayout.mock.calls.at(-1) as [unknown, MosaicNode | null, unknown, unknown];

beforeEach(() => {
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useViewerStore.setState({
    foregroundLayout: {},
    foregroundLayoutByRail: {},
    activeWorkspace: { [TEAM]: A },
    workspaces: { [TEAM]: [ws(A), ws(B)] },
    softClosedWorkspaces: { [TEAM]: { [M]: shadow(M) } },
    tabGridLayout: {},
  });
  for (const id of [A, B, M]) seedTerminalTabs(TEAM, id, [`sess-${id}`]);
  vi.clearAllMocks();
});

// Every save a case makes names a registered cause.
afterEach(() => {
  for (const [, , cause] of client.saveLayout.mock.calls) expect(isLayoutCause(cause)).toBe(true);
});

describe("a layout change the store makes is saved to its group file", () => {
  it("a preset change saves the tree the preset lays out", () => {
    useViewerStore.getState().setForegroundPreset(TEAM, "rows");
    expect(client.saveLayout).toHaveBeenCalledTimes(1);
    const [target, root, cause, gesture] = lastSave();
    expect(target).toEqual({ kind: "foreground", teamKey: TEAM, railKey: null });
    expect(root).toEqual(shownRoot());
    expect(leafWorkspaceIds(root)).toEqual([A, B]);
    expect(cause).toEqual({ gesture: "layout.preset" });
    expect(gesture).toBeUndefined();
  });

  it("a focused-leaf replace saves the swapped tree as one replace op", () => {
    useViewerStore.getState().replaceFocusedLeafWorkspace(TEAM, M);
    expect(client.saveLayout).toHaveBeenCalledTimes(1);
    const [target, root, cause, gesture] = lastSave();
    expect(target).toEqual({ kind: "foreground", teamKey: TEAM, railKey: null });
    expect(root).toEqual(shownRoot());
    expect(leafWorkspaceIds(root)).toContain(M);
    expect(cause).toEqual({ gesture: "tile.replaceFocused" });
    expect(gesture).toEqual({ op: "replace", from: A, to: M });
  });

  it("a team rename saves each tab grid under the workspace's new key", () => {
    const grid: MosaicNode = {
      kind: "split",
      axis: "row",
      sizes: [50, 50],
      children: [
        { kind: "leaf", id: "tab-1" },
        { kind: "leaf", id: "tab-2" },
      ],
    };
    const before = selectWorkspaceKey(useViewerStore.getState(), TEAM, A);
    useViewerStore.setState({ tabGridLayout: { [before]: { preset: "grid", root: grid } } });
    useViewerStore.getState().rekeyTeam("acme", "default", "renamed");
    const [after] = Object.keys(useViewerStore.getState().tabGridLayout);
    expect(after).not.toBe(before);
    expect(client.saveLayout).toHaveBeenCalledWith({ kind: "tabGrid", workspaceKey: after }, grid, {
      system: "rekey.workspace",
    });
  });

  it("a team rename saves the team's foreground under its new key", () => {
    useViewerStore.getState().setForegroundPreset(TEAM, "rows");
    const root = shownRoot();
    client.saveLayout.mockClear();
    useViewerStore.getState().rekeyTeam("acme", "default", "renamed");
    expect(client.saveLayout).toHaveBeenCalledWith(
      { kind: "foreground", teamKey: "acme:renamed", railKey: null },
      root,
      { system: "rekey.team" },
    );
  });

  it("a divider drag between tiles saves as a tile resize", () => {
    useViewerStore.getState().setForegroundPreset(TEAM, "columns");
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [], [30, 70]);
    const [, , cause, gesture] = lastSave();
    expect(cause).toEqual({ gesture: "tile.resize" });
    expect(gesture).toEqual({ op: "resize", path: [], sizes: [30, 70] });
  });

  it("a workspace dropped beside a tile saves as a tile drop", () => {
    useViewerStore
      .getState()
      .placeWorkspaceTile(TEAM, M, { targetWorkspaceId: A, axis: "column", side: "after" });
    expect(lastSave()[2]).toEqual({ gesture: "tile.drop" });
  });

  it("a divider drag in a tab grid saves as a tab grid resize", () => {
    const grid = row("tab-1", "tab-2");
    useViewerStore.getState().setTabGridSizes(TEAM, A, "grid", grid, [], [30, 70]);
    expect(lastSave()[2]).toEqual({ gesture: "tabGrid.resize" });
  });

  it("closing a tab in a tab grid saves as a tab close", async () => {
    seedTerminalTabs(TEAM, A, ["sess-1", "sess-2"]);
    const key = selectWorkspaceKey(useViewerStore.getState(), TEAM, A);
    useViewerStore.setState({
      tabGridLayout: { [key]: { preset: "grid", root: row("sess-1", "sess-2") } },
    });
    await useViewerStore.getState().removeTerminalTab(TEAM, "sess-1", A);
    expect(client.saveLayout).toHaveBeenCalledWith(
      { kind: "tabGrid", workspaceKey: key },
      { kind: "leaf", id: "sess-2" },
      { gesture: "tab.close" },
      { op: "close", leafId: "sess-1" },
    );
  });
});

/** Two leaves side by side, evenly. */
const row = (a: string, b: string): MosaicNode => ({
  kind: "split",
  axis: "row",
  sizes: [50, 50],
  children: [
    { kind: "leaf", id: a },
    { kind: "leaf", id: b },
  ],
});

describe("a divider drag beside a rail saves one resize and keeps the rail's stored share", () => {
  // The kit hands the store the stored shares with only the dragged pair changed (`TileGroup`),
  // so the third tile, drawn as a rail, keeps its 40.
  const dragged = [(60 * 55) / 90, (60 * 35) / 90, 40];
  const three = (ids: string[]): MosaicNode => ({
    kind: "split",
    axis: "row",
    sizes: [30, 30, 40],
    children: ids.map((id) => ({ kind: "leaf", id })),
  });

  it("for the foreground", () => {
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws(A), ws(B), ws(M)] },
      softClosedWorkspaces: { [TEAM]: {} },
      foregroundLayout: {
        [TEAM]: { preset: "columns", direction: "row", sizes: [], root: three([A, B, M]) },
      },
    });
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [], dragged);
    expect(client.saveLayout).toHaveBeenCalledTimes(1);
    const [, root, cause, gesture] = lastSave();
    expect(cause).toEqual({ gesture: "tile.resize" });
    expect(gesture).toEqual({ op: "resize", path: [], sizes: dragged });
    expect(root?.kind === "split" && root.sizes[2]).toBe(40);
    const stored = useViewerStore.getState().foregroundLayout[TEAM]?.root;
    expect(stored?.kind === "split" && stored.sizes[2]).toBe(40);
  });

  it("for the tab grid", () => {
    const grid = three(["tab-1", "tab-2", "tab-3"]);
    useViewerStore.getState().setTabGridSizes(TEAM, A, "columns", grid, [], dragged);
    expect(client.saveLayout).toHaveBeenCalledTimes(1);
    const [, root, cause, gesture] = lastSave();
    expect(cause).toEqual({ gesture: "tabGrid.resize" });
    expect(gesture).toEqual({ op: "resize", path: [], sizes: dragged });
    expect(root?.kind === "split" && root.sizes[2]).toBe(40);
    expect(useViewerStore.getState().navCollapsed[TEAM]).toBeUndefined();
  });
});
