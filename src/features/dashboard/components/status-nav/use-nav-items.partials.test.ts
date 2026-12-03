// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("@/tauri/commands", async () => ({
  ...(await vi.importActual<typeof import("@/tauri/commands")>("@/tauri/commands")),
  listDirectory: vi.fn(async () => []),
  getTeamNavPins: vi.fn(async () => []),
}));
vi.mock("@/features/dashboard/lib/flatten-nav-tree", async () => {
  const actual = await vi.importActual<typeof import("@/features/dashboard/lib/flatten-nav-tree")>(
    "@/features/dashboard/lib/flatten-nav-tree",
  );
  return { ...actual, flattenNavTree: vi.fn(actual.flattenNavTree) };
});
vi.mock("@/features/dashboard/lib/nav-ordering", async () => {
  const actual = await vi.importActual<typeof import("@/features/dashboard/lib/nav-ordering")>(
    "@/features/dashboard/lib/nav-ordering",
  );
  return { ...actual, computeCountsByAbsPath: vi.fn(actual.computeCountsByAbsPath) };
});

import { useNavItems } from "./use-nav-items";
import { flattenNavTree } from "@/features/dashboard/lib/flatten-nav-tree";
import { computeCountsByAbsPath } from "@/features/dashboard/lib/nav-ordering";
import {
  NAV_100K_OPEN,
  NAV_100K_PARTIALS,
  navTree100k,
  navTree100kPartial,
} from "@/app/mock/handlers/perf-worlds";
import { DEFAULT_NAV_LENS } from "@/shared/lib/nav-lens";
import type { DerivedPipelineTree } from "@/shared/lib/pipeline-graph/types";

const ROOT = "/ctx/acme";
const expandedPaths = new Set(NAV_100K_OPEN.map((dir) => `${ROOT}/${dir}`));
const noPaths = new Set<string>();
const surface = { sourceRepoPath: "", orgRoot: "", team: "acme" };
const onFileSelect = vi.fn();

function useItems(tree: DerivedPipelineTree) {
  return useNavItems({
    tree,
    graphProp: undefined,
    expandedPaths,
    genericExpandedPaths: noPaths,
    refreshKey: 0,
    viewerRootPath: ROOT,
    isDrilledIn: false,
    teamKey: "acme:planning",
    surface,
    rootPath: ROOT,
    onFileSelect,
    view: DEFAULT_NAV_LENS,
    changes: [],
    changesCollapsed: noPaths,
    reading: !!tree.progress,
  });
}

describe("the 100,000-file nav read in partials", () => {
  it("flattens and counts the tree at most once per partial", async () => {
    const trees = [
      ...Array.from({ length: NAV_100K_PARTIALS }, (_, i) => navTree100kPartial(ROOT, i)),
      navTree100k(ROOT),
    ];
    const { result, rerender } = renderHook(({ tree }) => useItems(tree), {
      initialProps: { tree: trees[0] },
    });
    await act(async () => {});
    for (const tree of trees.slice(1)) {
      const flattens = vi.mocked(flattenNavTree).mock.calls.length;
      const counts = vi.mocked(computeCountsByAbsPath).mock.calls.length;
      rerender({ tree });
      await act(async () => {});
      expect(vi.mocked(flattenNavTree).mock.calls.length - flattens).toBeLessThanOrEqual(1);
      expect(vi.mocked(computeCountsByAbsPath).mock.calls.length - counts).toBeLessThanOrEqual(1);
    }
    // The spies see the hook's calls: a partial that recomputes nothing can't pass for one that's cheap.
    expect(vi.mocked(flattenNavTree).mock.calls.length).toBeGreaterThanOrEqual(trees.length);
    expect(vi.mocked(computeCountsByAbsPath).mock.calls.length).toBeGreaterThanOrEqual(
      trees.length,
    );
    // The open 42,000-file folder's rows are all there once the read completes.
    expect(result.current.flatItems.length).toBeGreaterThan(42_000);
  });
});
