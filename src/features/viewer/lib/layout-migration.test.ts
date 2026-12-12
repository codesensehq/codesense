// SPDX-License-Identifier: MIT
/**
 * The saved tile layouts become named workspaces: same name (a clash keeps both, the migrated
 * one numbered), same tiles in the same order, once per team, and a failed run keeps the layout
 * for the next launch.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const files = vi.hoisted(() => ({
  trees: new Map<string, unknown>(),
  failing: new Set<string>(),
}));
/** Placing a member under its new workspace refuses while `fail` is set. */
const moves = vi.hoisted(() => ({ fail: false }));
vi.mock("@/features/workspaces-nav/lib/workspace-placement", async (original) => {
  const real = await original<typeof import("@/features/workspaces-nav/lib/workspace-placement")>();
  return {
    ...real,
    moveWorkspace: (...args: Parameters<typeof real.moveWorkspace>) => {
      if (moves.fail) throw new Error("the move is refused");
      return real.moveWorkspace(...args);
    },
  };
});
vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  readLayout: vi.fn(async (t: { railKey: string | null }) => {
    if (files.failing.has(t.railKey ?? "")) throw new Error("can't be read");
    return files.trees.get(t.railKey ?? "") ?? undefined;
  }),
}));

import { parentMapOf } from "@/features/workspaces-nav/lib/workspace-placement";
import {
  createNamedWorkspace,
  namedWorkspaceById,
  namedWorkspaceRows,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { migrateLayouts, planLayout } from "./layout-migration";
import { customRailKey, type WorkspaceGroup } from "./named-groups";
import { restoreJoinedTabs } from "./named-workspace-tabs";
import {
  loadSavedLayouts,
  resetSavedLayoutsForTests,
  savedLayoutsOf,
  savedLayoutsToKeep,
} from "./saved-layouts";

const TEAM = "acme/ctx:core";
const board = (n: string) => `dashboard:team:acme/ctx:core/board-${n}`;
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const split = (children: MosaicNode[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  children,
  sizes: children.map(() => 1 / children.length),
});
const story = (id: string): Workspace =>
  ({ id, kind: "story", cwd: `/wt/${id}`, status: "ready" }) as Workspace;

/** Layout `id` called `name`, with `tree` in its file and `members` as its workspaces. */
function layout(id: string, name: string, tree: MosaicNode | null, members: string[] = []) {
  if (tree) files.trees.set(customRailKey(id), tree);
  return { id, name, workspaceIds: members } satisfies WorkspaceGroup;
}

const rowsNamed = (name: string) => namedWorkspaceRows().filter((r) => r.name === name);

beforeEach(() => {
  files.trees.clear();
  files.failing.clear();
  moves.fail = false;
  resetNamedWorkspacesForTests();
  resetSavedLayoutsForTests();
  useTileCellTabs.setState({ byTeam: {} });
  useViewerStore.setState({
    workspaces: { [TEAM]: [story("story:A"), story("story:B")] },
    softClosedWorkspaces: {},
    workspaceParentsByRepo: {},
    layoutsMigrated: {},
    foregroundLayoutByRail: {},
  });
});

describe("a saved layout becomes a named workspace", () => {
  it("with its name, closed, and the layout leaves the saved state", async () => {
    loadSavedLayouts({ [TEAM]: [layout("g1", "Morning", split([leaf("story:A")]))] });
    await migrateLayouts();
    const [row] = rowsNamed("Morning");
    expect(row).toMatchObject({ name: "Morning", open: false });
    expect(savedLayoutsOf(TEAM)).toEqual([]);
    expect(savedLayoutsToKeep()).toEqual({});
    expect(useViewerStore.getState().layoutsMigrated).toEqual({ [TEAM]: true });
  });

  it("keeps a workspace of the same name, and numbers the migrated one", async () => {
    const kept = createNamedWorkspace({ name: "Morning", createdBy: "person" });
    loadSavedLayouts({ [TEAM]: [layout("g1", "Morning", leaf(board("a")))] });
    await migrateLayouts();
    expect(namedWorkspaceById(kept)?.name).toBe("Morning");
    expect(rowsNamed("Morning 2")).toHaveLength(1);
  });

  it("opens with the layout's tiles in the layout's order", async () => {
    const tree = split([
      leaf(board("a")),
      split([leaf("story:B"), leaf(board("b"))]),
      leaf("story:A"),
      leaf(board("c")),
    ]);
    loadSavedLayouts({ [TEAM]: [layout("g1", "Release", tree, ["story:A", "story:B"])] });
    await migrateLayouts();
    const [row] = rowsNamed("Release");
    // Files, dashboards and rooms are its tabs; the layout's workspaces nest under it.
    expect(row.tabs?.keys).toEqual([board("a"), board("b"), board("c")]);
    const parents = parentMapOf(TEAM);
    expect(Object.keys(parents).filter((id) => parents[id] === row.id)).toEqual([
      "story:B",
      "story:A",
    ]);
    // Opened, its tile shows those tabs in that order.
    restoreJoinedTabs(TEAM, row.id, row.tabs);
    const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
    expect(tabsOf(cells, row.id).keys).toEqual([row.id, board("a"), board("b"), board("c")]);
  });

  it("takes the window's kept arrangement when the layout's file has none", async () => {
    useViewerStore.setState({
      foregroundLayoutByRail: {
        [TEAM]: { [customRailKey("g1")]: { preset: "custom", root: leaf(board("k")) } },
      } as never,
    });
    loadSavedLayouts({ [TEAM]: [layout("g1", "Kept", null)] });
    await migrateLayouts();
    expect(rowsNamed("Kept")[0].tabs?.keys).toEqual([board("k")]);
    expect(useViewerStore.getState().foregroundLayoutByRail[TEAM]).toEqual({});
  });
});

describe("the migration runs once per team and is safe to run again", () => {
  it("a second run makes nothing", async () => {
    loadSavedLayouts({ [TEAM]: [layout("g1", "Morning", leaf(board("a")))] });
    await migrateLayouts();
    await migrateLayouts();
    // The next launch hands over what the saved state kept: nothing.
    loadSavedLayouts(savedLayoutsToKeep());
    await migrateLayouts();
    expect(namedWorkspaceRows()).toHaveLength(1);
  });

  it("a member that can't be placed under it makes the workspace once, never a second", async () => {
    moves.fail = true;
    loadSavedLayouts({ [TEAM]: [layout("g1", "Morning", leaf("story:A"), ["story:A"])] });
    await migrateLayouts();
    expect(rowsNamed("Morning")).toHaveLength(1);
    // The next launch hands over what the saved state kept: the layout is gone, nothing is made.
    moves.fail = false;
    loadSavedLayouts(savedLayoutsToKeep());
    await migrateLayouts();
    expect(namedWorkspaceRows()).toHaveLength(1);
  });

  it("a flagged team's layouts are never made again", async () => {
    useViewerStore.setState({ layoutsMigrated: { [TEAM]: true } });
    loadSavedLayouts({ [TEAM]: [layout("g1", "Morning", leaf(board("a")))] });
    await migrateLayouts();
    expect(namedWorkspaceRows()).toEqual([]);
    expect(savedLayoutsToKeep()).toEqual({});
  });

  it("a failed layout stays for the next launch, unflagged, and the others go", async () => {
    files.failing.add(customRailKey("g2"));
    loadSavedLayouts({
      [TEAM]: [layout("g1", "Morning", leaf(board("a"))), layout("g2", "Late", leaf(board("b")))],
    });
    await migrateLayouts();
    expect(rowsNamed("Morning")).toHaveLength(1);
    expect(rowsNamed("Late")).toHaveLength(0);
    expect(savedLayoutsToKeep()).toEqual({
      [TEAM]: [{ id: "g2", name: "Late", workspaceIds: [] }],
    });
    expect(useViewerStore.getState().layoutsMigrated).toEqual({});
    // The next launch: the file reads, and only the one left is made.
    files.failing.clear();
    loadSavedLayouts(savedLayoutsToKeep());
    await migrateLayouts();
    expect(rowsNamed("Morning")).toHaveLength(1);
    expect(rowsNamed("Late")).toHaveLength(1);
    expect(useViewerStore.getState().layoutsMigrated).toEqual({ [TEAM]: true });
  });
});

describe("planLayout", () => {
  it("keeps a member the tree no longer shows, after the ones it shows, and no terminal tab", () => {
    const cells = new Map([
      [board("a"), { keys: [board("a"), "shell:x", board("z")], active: board("a") }],
    ]);
    const plan = planLayout(
      { workspaceIds: ["story:gone", "story:A"] },
      split([leaf(board("a")), leaf("story:A")]),
      cells,
      (id) => id.startsWith("story:"),
    );
    expect(plan).toEqual({ children: ["story:A", "story:gone"], tabs: [board("a"), board("z")] });
  });
});
