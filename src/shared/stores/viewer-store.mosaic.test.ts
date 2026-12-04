// SPDX-License-Identifier: MIT
import { useOrgStore } from "./org-store";
import { describe, it, expect, beforeEach, vi } from "vitest";

// SW-EW-17 — store behavior for the 2D mosaic: directional placement,
// per-node size commits, and the effective-root derivation.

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

import { useViewerStore, effectiveMosaicRoot, type ForegroundLayout } from "./viewer-store";
import { buildPresetTree, evenSizes, leafWorkspaceIds, type MosaicNode } from "@/shared/tiling";

const TEAM = "acme:default";
const A = "e-1-a";
const B = "e-1-b";
const C = "e-1-c";

beforeEach(() => {
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useViewerStore.setState({
    foregroundLayout: {},
    activeWorkspace: {},
    workspaces: {
      [TEAM]: [
        { id: A, kind: "story", cwd: "/a", status: "ready" },
        { id: B, kind: "story", cwd: "/b", status: "ready" },
        { id: C, kind: "story", cwd: "/c", status: "ready" },
      ],
    },
  });
  vi.clearAllMocks();
});

const layout = (): ForegroundLayout | undefined => useViewerStore.getState().foregroundLayout[TEAM];

describe("placeWorkspaceTile — directional", () => {
  it("moves an on-screen tile to a target edge and marks the mosaic custom", () => {
    useViewerStore.getState().placeWorkspaceTile(TEAM, C, {
      targetWorkspaceId: A,
      axis: "row",
      side: "before",
    });
    const fl = layout()!;
    expect(fl.preset).toBe("custom");
    expect(fl.root).not.toBeNull();
    expect(leafWorkspaceIds(fl.root)).toEqual([C, A, B]);
  });

  it("a top-edge drop creates a column (horizontal) split nesting the target", () => {
    useViewerStore.getState().placeWorkspaceTile(TEAM, C, {
      targetWorkspaceId: A,
      axis: "column",
      side: "before",
    });
    const root = layout()!.root as Extract<MosaicNode, { kind: "split" }>;
    // outer row [ (column[c,a]) , b ]
    expect(root.axis).toBe("row");
    expect(root.children[0]).toMatchObject({ kind: "split", axis: "column" });
    expect(leafWorkspaceIds(root)).toEqual([C, A, B]);
  });

  it("a tile dropped on its OWN edge is a no-op (preset not flipped to custom)", () => {
    useViewerStore.getState().setForegroundPreset(TEAM, "grid");
    useViewerStore.getState().placeWorkspaceTile(TEAM, A, {
      targetWorkspaceId: A,
      axis: "row",
      side: "after",
    });
    expect(layout()!.preset).toBe("grid"); // unchanged
    expect(layout()!.root).toBeNull(); // still derived, not frozen to custom
  });

  it("leaves expanded on a directional split", () => {
    useViewerStore.getState().expandWorkspace(TEAM, A);
    expect(useViewerStore.getState().cliExpanded).toBe(true);
    // Below B: a drop right of B, where C already sits, would be a no-op.
    useViewerStore.getState().placeWorkspaceTile(TEAM, C, {
      targetWorkspaceId: B,
      axis: "column",
      side: "after",
    });
    expect(useViewerStore.getState().cliExpanded).toBe(false);
  });
});

describe("placeWorkspaceTile — center", () => {
  it("focuses the workspace without changing the arrangement", () => {
    useViewerStore.getState().placeWorkspaceTile(TEAM, B, { center: true });
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe(B);
    // no custom mosaic created
    expect(layout()?.root ?? null).toBeNull();
  });
});

describe("setForegroundNodeSizes", () => {
  it("writes nested node sizes without touching the root", () => {
    const root: MosaicNode = {
      kind: "split",
      axis: "column",
      children: [
        {
          kind: "split",
          axis: "row",
          children: [
            { kind: "leaf", id: A },
            { kind: "leaf", id: B },
          ],
          sizes: [50, 50],
        },
        { kind: "leaf", id: C },
      ],
      sizes: [60, 40],
    };
    useViewerStore.setState({
      foregroundLayout: {
        [TEAM]: { sizes: [], direction: "row", preset: "custom", root },
      },
    });
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [0], [70, 30]);
    const out = layout()!.root as Extract<MosaicNode, { kind: "split" }>;
    expect((out.children[0] as Extract<MosaicNode, { kind: "split" }>).sizes).toEqual([70, 30]);
    expect(out.sizes).toEqual([60, 40]);
  });

  it("depth-1 (no custom root) still writes the flat sizes, and the layout reads Custom", () => {
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [], [50, 30, 20]);
    expect(layout()!.sizes).toEqual([50, 30, 20]);
    expect(layout()!.root).toBeNull();
    // A dragged divider is the person's own arrangement, not the preset's.
    expect(layout()!.preset).toBe("custom");
  });

  it("depth-1 dragged back to even reads the preset again", () => {
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [], [50, 30, 20]);
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [], [1, 1, 1]);
    expect(layout()!.preset).toBe("columns");
  });

  it("picking a preset after a drag lays it out evenly again", () => {
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [], [50, 30, 20]);
    expect(layout()!.preset).toBe("custom");
    useViewerStore.getState().setForegroundPreset(TEAM, "columns");
    expect(layout()!.preset).toBe("columns");
  });

  it("a grid resize materializes a concrete root so the commit sticks (was silently dropped)", () => {
    useViewerStore.getState().setForegroundPreset(TEAM, "grid");
    expect(layout()!.root).toBeNull(); // grid is derived until resized
    // Resize an inner (nested) grid divider — a non-root path.
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [0], [70, 30]);
    const root = layout()!.root as Extract<MosaicNode, { kind: "split" }>;
    expect(root).not.toBeNull(); // materialized
    expect((root.children[0] as Extract<MosaicNode, { kind: "split" }>).sizes).toEqual([70, 30]);
    // Dragged, it is no longer the grid: the layout reads Custom (re-clicking Grid re-balances).
    expect(layout()!.preset).toBe("custom");
  });
});

describe("the stored preset follows the tree a tile key commits", () => {
  const commit = (tree: MosaicNode | null) =>
    useViewerStore.getState().commitForegroundTileTree(TEAM, tree, { gesture: "tile.resize" });
  const root = () => layout()!.root as MosaicNode;

  it("an Arrange pick stores its preset", () => {
    commit(buildPresetTree("grid", [A, B, C]));
    expect(layout()!.preset).toBe("grid");
    commit(buildPresetTree("rows", [A, B, C]));
    expect(layout()!.preset).toBe("rows");
  });

  it("a drag of the picked grid reads Custom, and evening it out reads Grid again", () => {
    commit(buildPresetTree("grid", [A, B, C]));
    const outer = (root() as Extract<MosaicNode, { kind: "split" }>).sizes;
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [], [outer[0] + 10, outer[1] - 10]);
    expect(layout()!.preset).toBe("custom");
    commit(evenSizes(root()));
    expect(layout()!.preset).toBe("grid");
  });

  it("undoing a drag puts the tree back, and so the preset", () => {
    commit(buildPresetTree("grid", [A, B, C]));
    const gridded = root();
    const outer = (gridded as Extract<MosaicNode, { kind: "split" }>).sizes;
    useViewerStore.getState().setForegroundNodeSizes(TEAM, [], [outer[0] + 10, outer[1] - 10]);
    const dragged = root();
    expect(layout()!.preset).toBe("custom");
    commit(gridded);
    expect(layout()!.preset).toBe("grid");
    commit(dragged);
    expect(layout()!.preset).toBe("custom");
  });

  it("two tiles side by side read Side by side, even from a Grid pick", () => {
    commit(buildPresetTree("grid", [A, B]));
    expect(layout()!.preset).toBe("columns");
  });
});

describe("effectiveMosaicRoot", () => {
  it("derives a flat depth-1 tree from columns/rows when root is null", () => {
    const root = effectiveMosaicRoot(undefined, [A, B, C]);
    expect(root).toMatchObject({ kind: "split", axis: "row" });
    expect(leafWorkspaceIds(root)).toEqual([A, B, C]);
  });

  it("derives a balanced grid when preset is grid", () => {
    const fl: ForegroundLayout = {
      sizes: [],
      direction: "row",
      preset: "grid",
      root: null,
    };
    const root = effectiveMosaicRoot(fl, [A, B, C, "e-1-d"]) as Extract<
      MosaicNode,
      { kind: "split" }
    >;
    expect(root.axis).toBe("column"); // a column of rows
    expect(root.children).toHaveLength(2);
  });

  it("honors a stored custom root and reconciles to the live set", () => {
    const fl: ForegroundLayout = {
      sizes: [],
      direction: "row",
      preset: "custom",
      root: {
        kind: "split",
        axis: "row",
        children: [
          { kind: "leaf", id: A },
          { kind: "leaf", id: B },
        ],
        sizes: [50, 50],
      },
    };
    // C is live but absent from the stored root → appended by reconcile.
    expect(leafWorkspaceIds(effectiveMosaicRoot(fl, [A, B, C]))).toEqual([A, B, C]);
  });
});
