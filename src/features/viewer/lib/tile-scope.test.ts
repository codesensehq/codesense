// SPDX-License-Identifier: MIT
/**
 * `resolveScope` is the one place a tile scope id is read: a team key is the team's foreground,
 * on its active rail; a workspace key is that workspace's own tree, which it has while a slot area
 * shows it, and which folds back into its own leaf as tabs when it leaves (`flattenedCells`).
 */
import "@/test/prefs-state-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

import { workspaceKey } from "@/shared/lib/workspace-key";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { selectScopeTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { TABS_MAX, tabsOf, withCell } from "@/shared/tiling/tile-tabs";

import { tilesLandmarkLabel } from "./tiles-landmark-label";
import {
  isKeyInTiles,
  readTileKeysFlag,
  resetTileKeysForTests,
  tryOpenKeyInTiles,
} from "./tile-key-actions";
import { flattenedCells, resolveScope, targetOfScope, teamOfScope, undoKeyOf } from "./tile-scope";

const TEAM = "acme:default";
const ws = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "generic" as const,
  cwd: `/${id}`,
  status: "ready" as const,
  ...extra,
});
const story = ws("story-file", { kind: "story", storyId: "DEMO-1" });

beforeEach(() => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), story] },
    trayMode: {},
    selectedEpicDirName: {},
  } as never);
});

const state = () => useViewerStore.getState();

describe("resolveScope", () => {
  it("a team key is the team's foreground, flat with no rail", () => {
    expect(resolveScope(state(), TEAM)).toEqual({
      id: TEAM,
      kind: "team",
      teamKey: TEAM,
      railKey: null,
      workspaceId: null,
    });
  });

  it("a team key in grouped mode is on its active rail", () => {
    useViewerStore.setState({
      trayMode: { [TEAM]: "grouped" },
      selectedEpicDirName: { [TEAM]: "epic-a" },
    } as never);
    expect(resolveScope(state(), TEAM)?.railKey).toBe("epic-a");
  });

  it("a workspace key is that workspace, found by the key it mints (a story's by its story id)", () => {
    const id = workspaceKey(TEAM, story);
    expect(id).toBe(`${TEAM}|DEMO-1`);
    expect(resolveScope(state(), id)).toEqual({
      id,
      kind: "workspace",
      teamKey: TEAM,
      railKey: null,
      workspaceId: "story-file",
    });
    expect(resolveScope(state(), workspaceKey(TEAM, ws("w1")))?.workspaceId).toBe("w1");
  });

  it("an id that names no scope is null: empty, malformed, or a workspace the team doesn't have", () => {
    expect(resolveScope(state(), "")).toBeNull();
    expect(resolveScope(state(), "|w1")).toBeNull();
    expect(resolveScope(state(), `${TEAM}|`)).toBeNull();
    expect(resolveScope(state(), `${TEAM}|gone`)).toBeNull();
  });

  it("a workspace scope's host is named for its own workspace", () => {
    const named = ws("w2", { cwd: "/src/review" });
    useViewerStore.setState({ workspaces: { [TEAM]: [ws("w1"), named] } } as never);
    expect(tilesLandmarkLabel(state(), workspaceKey(TEAM, named))).toBe("Workspace: review");
    expect(tilesLandmarkLabel(state(), `${TEAM}|gone`)).toBe("Workspace");
  });

  it("teamOfScope is the team either way", () => {
    expect(teamOfScope(TEAM)).toBe(TEAM);
    expect(teamOfScope(workspaceKey(TEAM, ws("w1")))).toBe(TEAM);
  });
});

describe("targetOfScope and undoKeyOf", () => {
  it("a team's group file is its foreground's, on its rail", () => {
    expect(targetOfScope(state(), TEAM)).toEqual({
      kind: "foreground",
      teamKey: TEAM,
      railKey: null,
    });
    useViewerStore.setState({
      trayMode: { [TEAM]: "grouped" },
      selectedEpicDirName: { [TEAM]: "epic-a" },
    } as never);
    expect(targetOfScope(state(), TEAM)).toEqual({
      kind: "foreground",
      teamKey: TEAM,
      railKey: "epic-a",
    });
  });

  it("undo keeps a team's steps by its foreground and rail, a workspace's by its own key", () => {
    expect(undoKeyOf(state(), TEAM)).toBe(`foreground:${TEAM}`);
    useViewerStore.setState({
      trayMode: { [TEAM]: "grouped" },
      selectedEpicDirName: { [TEAM]: "epic-a" },
    } as never);
    expect(undoKeyOf(state(), TEAM)).toBe(`foreground:${TEAM}:epic-a`);
    const id = workspaceKey(TEAM, ws("w1"));
    expect(undoKeyOf(state(), id)).toBe(`workspace:${id}`);
  });
});

describe("a workspace scope", () => {
  const id = () => workspaceKey(TEAM, ws("w1"));
  const DOC = "doc:acme/default/a.md";

  beforeEach(() => {
    useViewerStore.setState({
      foregroundLayout: {},
      activeWorkspace: { [TEAM]: "w1" },
      workspaceTileLayout: {},
      boundWorkspaceKeys: [],
    } as never);
    useTileCellTabs.setState({ byTeam: {} });
  });

  it("has no tree until a slot area shows its workspace, then its own leaf", () => {
    expect(selectScopeTileRoot(state(), id())).toBeNull();
    expect(state().openWorkspaceScope(id())).toBe(true);
    expect(selectScopeTileRoot(state(), id())).toEqual({ kind: "leaf", id: "w1" });
  });

  it("saves to the workspace's own group file", () => {
    expect(targetOfScope(state(), id())).toEqual({ kind: "workspace", workspaceKey: id() });
  });

  it("takes an open into its own tree, and the team's scope finds it there rather than open it twice", async () => {
    resetTileKeysForTests();
    expect(await readTileKeysFlag()).toBe(true);
    state().openWorkspaceScope(id());
    expect(tryOpenKeyInTiles(id(), DOC, { focus: false })).toBe("opened");
    const cells = useTileCellTabs.getState().byTeam[TEAM]!;
    expect(tabsOf(cells, "w1").keys).toEqual(["w1", DOC]);
    expect(isKeyInTiles(TEAM, DOC)).toBe(true);
    const before = useTileCellTabs.getState().byTeam;
    expect(tryOpenKeyInTiles(TEAM, DOC, { focus: false })).toBe("opened");
    // Shown where it is: no second tab, and the foreground took nothing.
    expect(tabsOf(useTileCellTabs.getState().byTeam[TEAM]!, "w1").keys).toEqual(["w1", DOC]);
    expect(useTileCellTabs.getState().byTeam).toBe(before);
    expect(leafWorkspaceIds(selectScopeTileRoot(state(), TEAM))).not.toContain(DOC);
  });
});

describe("flattenedCells", () => {
  const leaf = (id: string) => ({ kind: "leaf" as const, id });
  const tree = {
    kind: "split" as const,
    axis: "row" as const,
    children: [
      leaf("doc:a"),
      leaf("w1"),
      {
        kind: "split" as const,
        axis: "column" as const,
        children: [leaf("doc:c"), leaf("doc:d")],
        sizes: [50, 50],
      },
    ],
    sizes: [30, 40, 30],
  };

  it("folds every other tile's tabs into the workspace's cell, in tree order, after its own, not shown", () => {
    let cells = withCell(new Map(), "w1", { keys: ["w1", "doc:own"], active: "w1" });
    cells = withCell(cells, "doc:a", { keys: ["doc:a", "doc:b"], active: "doc:b" });
    const next = flattenedCells(cells, tree, "w1", new Set());
    expect(tabsOf(next, "w1")).toEqual({
      keys: ["w1", "doc:own", "doc:a", "doc:b", "doc:c", "doc:d"],
      active: "w1",
    });
    expect(next.has("doc:a")).toBe(false);
  });

  it("adds no key twice: one another tree shows, one another cell holds, or one it holds already", () => {
    let cells = withCell(new Map(), "w1", { keys: ["w1", "doc:d"], active: "w1" });
    cells = withCell(cells, "elsewhere", { keys: ["elsewhere", "doc:a"], active: "elsewhere" });
    const next = flattenedCells(cells, tree, "w1", new Set(["doc:c"]));
    expect(tabsOf(next, "w1").keys).toEqual(["w1", "doc:d"]);
    expect(tabsOf(next, "elsewhere").keys).toEqual(["elsewhere", "doc:a"]);
  });

  it("says which tabs a full workspace cell had no room for", () => {
    // The workspace's cell is full: the folded tiles' tabs can't join it.
    const full = Array.from({ length: TABS_MAX }, (_, i) => (i === 0 ? "w1" : `doc:full-${i}`));
    const cells = withCell(new Map(), "w1", { keys: full, active: "w1" });
    const dropped = vi.fn();
    flattenedCells(cells, tree, "w1", new Set(), undefined, dropped);
    expect(dropped).toHaveBeenCalledExactlyOnceWith(["doc:a", "doc:c", "doc:d"]);
  });

  it("leaves out what `keep` refuses, and with no tree changes nothing", () => {
    const cells = new Map();
    const next = flattenedCells(cells, tree, "w1", new Set(), (key) => key !== "doc:c");
    expect(tabsOf(next, "w1").keys).toEqual(["w1", "doc:a", "doc:d"]);
    expect(flattenedCells(cells, null, "w1", new Set())).toBe(cells);
  });
});
