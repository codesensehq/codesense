// SPDX-License-Identifier: MIT
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Workspace } from "@/shared/stores/viewer-store";

import { useTileNewTabRows, type NewTabRow } from "./tile-new-tab-rows";

const shell = vi.hoisted(() => ({ open: vi.fn(async () => true) }));
vi.mock("./tile-new-shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tile-new-shell")>()),
  openNewShellInTile: shell.open,
}));

const TEAM = "acme:default";
const WS: Workspace = { id: "w1", kind: "generic", cwd: "/w1", status: "ready" };
const pickTerminal = (rows: NewTabRow[]) => {
  const row = rows.find((r) => r.label === "Terminal");
  if (!row || typeof row.pick !== "function") throw new Error("no Terminal row");
  row.pick();
};

describe("a tile's Terminal row", () => {
  beforeEach(() => shell.open.mockClear());

  it("opens a workspace tile's shell as a tab of that tile, not in the workspace's strip", () => {
    const own = { workspace: WS, onNewShell: vi.fn() };
    const { result } = renderHook(() => useTileNewTabRows(TEAM, "w1", TEAM, own));
    pickTerminal(result.current);
    expect(shell.open).toHaveBeenCalledWith(TEAM, { cell: "w1" });
    expect(own.onNewShell).not.toHaveBeenCalled();
  });

  it("still starts it in the workspace for a workspace tile in an area's own tree", () => {
    const own = { workspace: WS, onNewShell: vi.fn() };
    const { result } = renderHook(() => useTileNewTabRows(TEAM, "w1", "area:right", own));
    pickTerminal(result.current);
    expect(own.onNewShell).toHaveBeenCalledTimes(1);
    expect(shell.open).not.toHaveBeenCalled();
  });
});
