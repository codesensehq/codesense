// SPDX-License-Identifier: MIT
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useViewerStore } from "@/shared/stores/viewer-store";

import { useTileNewTabRows } from "./tile-new-tab-rows";

const opened = vi.hoisted(() => vi.fn());
vi.mock("./tile-key-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tile-key-actions")>()),
  openKeyInTiles: opened,
}));

const TEAM = "acme:default";

function seed(cwd: string | undefined) {
  useViewerStore.setState({
    workspaces: { [TEAM]: [{ id: "w1", kind: "generic", cwd, status: "ready" }] } as never,
    activeWorkspace: { [TEAM]: "w1" } as never,
  });
}

describe("the + New tab Diff row", () => {
  beforeEach(() => opened.mockClear());

  it("opens the diff of the focused workspace's folder", () => {
    seed("/work/notes");
    const { result } = renderHook(() => useTileNewTabRows(TEAM, "c1"));
    const row = result.current.find((r) => r.label === "Diff");
    expect(row?.sub).toBe("This workspace's folder");
    (row?.pick as () => void)();
    expect(opened).toHaveBeenCalledWith(TEAM, "diff:source:notes");
  });

  it("has no Diff row for a folder the tiles can't name", () => {
    seed("/work/my notes");
    const { result } = renderHook(() => useTileNewTabRows(TEAM, "c1"));
    expect(result.current.map((r) => r.label)).not.toContain("Diff");
  });
});
