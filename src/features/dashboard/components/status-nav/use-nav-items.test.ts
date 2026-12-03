// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

const { listDirectory } = vi.hoisted(() => ({ listDirectory: vi.fn() }));
vi.mock("@/tauri/commands", async () => ({
  ...(await vi.importActual<typeof import("@/tauri/commands")>("@/tauri/commands")),
  listDirectory,
  getTeamNavPins: vi.fn(async () => []),
}));

import { useNavItems } from "./use-nav-items";
import { buildStoryRef, buildTree } from "@/shared/lib/pipeline-graph/test-fixtures/derived-tree";
import { DEFAULT_NAV_LENS } from "@/shared/lib/nav-lens";
import type { FileEntry } from "@/tauri/commands";

const assets: FileEntry = {
  name: "assets",
  path: "/ctx/pipe/assets",
  is_dir: true,
  extension: null,
  size: null,
};

function useItems(cold: boolean) {
  return useNavItems({
    tree: buildTree("", { stories: [buildStoryRef("a.md")] }),
    graphProp: undefined,
    expandedPaths: new Set(),
    genericExpandedPaths: new Set(),
    refreshKey: 0,
    viewerRootPath: "/ctx/pipe",
    isDrilledIn: false,
    teamKey: "acme:planning",
    surface: { sourceRepoPath: "", orgRoot: "", team: "planning" },
    rootPath: "/ctx/pipe",
    onFileSelect: vi.fn(),
    view: DEFAULT_NAV_LENS,
    changes: [],
    changesCollapsed: new Set(),
    cold,
  });
}

beforeEach(() => {
  listDirectory.mockReset().mockResolvedValue([assets]);
});

describe("useNavItems while nothing is read", () => {
  it("lists no disk folders while cold, so they don't flash in and remount as folders", async () => {
    const { result, rerender } = renderHook(({ cold }) => useItems(cold), {
      initialProps: { cold: true },
    });
    await act(async () => {});
    expect(result.current.flatItems.some((i) => i.type === "generic-dir")).toBe(false);
    rerender({ cold: false });
    await act(async () => {});
    expect(result.current.flatItems.some((i) => i.type === "generic-dir")).toBe(true);
  });
});
