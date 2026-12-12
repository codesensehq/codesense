// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

const { listDirectory, setTeamNavPin } = vi.hoisted(() => ({
  listDirectory: vi.fn(),
  setTeamNavPin: vi.fn(async () => {}),
}));
vi.mock("@/tauri/commands", async () => ({
  ...(await vi.importActual<typeof import("@/tauri/commands")>("@/tauri/commands")),
  listDirectory,
  getTeamNavPins: vi.fn(async () => []),
  setTeamNavPin,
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

function useItems(cold: boolean, extra: Partial<Parameters<typeof useNavItems>[0]> = {}) {
  return useNavItems({
    tree: buildTree("", {
      stories: [buildStoryRef("a.md")],
      docs: [
        { fileName: "CLAUDE.md", filePath: "/ctx/pipe/CLAUDE.md" },
        { fileName: "notes.md", filePath: "/ctx/pipe/notes.md" },
      ],
    }),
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
    ...extra,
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

describe("useNavItems with the agent context hidden", () => {
  const hideContext = {
    relOf: (abs: string) => abs.replace("/ctx/pipe/", ""),
    membership: (rel: string) => ({
      state: rel === "CLAUDE.md" ? ("in" as const) : ("out" as const),
    }),
  };
  const docNames = (items: ReturnType<typeof useItems>["flatItems"]) =>
    items.flatMap((i) => (i.type === "doc" ? [i.filePath.split("/").pop()] : []));

  it("leaves a file in an agent's set out of the Files list, and keeps the rest", async () => {
    const { result } = renderHook(() => useItems(false, { hideContext }));
    await act(async () => {});
    expect(docNames(result.current.flatItems)).toEqual(["notes.md"]);
  });

  it("hides nothing while the sets are not resolved (no hideContext)", async () => {
    const { result } = renderHook(() => useItems(false));
    await act(async () => {});
    expect(docNames(result.current.flatItems)).toEqual(["CLAUDE.md", "notes.md"]);
  });

  it("does not hide in the Changes view", async () => {
    const { result } = renderHook(() =>
      useItems(false, { hideContext, view: { ...DEFAULT_NAV_LENS, view: "changes" } }),
    );
    await act(async () => {});
    expect(result.current.flatItems.some((i) => i.type === "doc")).toBe(false);
  });

  it("keeps only agent context under the filter's path filter", async () => {
    const { result } = renderHook(() =>
      useItems(false, {
        pathFilter: (abs) => hideContext.membership(hideContext.relOf(abs)).state !== "out",
        view: { ...DEFAULT_NAV_LENS, agentContext: true },
      }),
    );
    await act(async () => {});
    expect(docNames(result.current.flatItems)).toEqual(["CLAUDE.md"]);
  });
});

describe("useNavItems at the top of a workspace's own folder", () => {
  it("lists that folder's own loose files, not the team root's", async () => {
    renderHook(() =>
      useItems(false, {
        tree: buildTree("ws", { absoluteDirPath: "/ctx/pipe/ws" }),
        rootPath: "/ctx/pipe/ws",
      }),
    );
    await act(async () => {});
    expect(listDirectory).toHaveBeenCalledWith("/ctx/pipe/ws");
    expect(listDirectory).not.toHaveBeenCalledWith("/ctx/pipe");
  });
});

describe("useNavItems rooted at a workspace's own folder", () => {
  const useAtWorkspace = () =>
    useItems(false, {
      tree: buildTree("ws", { absoluteDirPath: "/ctx/pipe/ws" }),
      rootPath: "/ctx/pipe/ws",
      surface: { sourceRepoPath: "", orgRoot: "/org", team: "planning" },
    });

  it("keys a team pin to the team's root, so every workspace and teammate reads it the same", () => {
    const { result } = renderHook(useAtWorkspace);
    act(() => result.current.toggleTeamPin("/ctx/pipe/ws/plan.md", true));
    expect(setTeamNavPin).toHaveBeenCalledWith("/org", "planning", "ws/plan.md", true);
  });
});
