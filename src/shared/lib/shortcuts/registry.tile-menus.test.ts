// SPDX-License-Identifier: MIT
/**
 * The keys the tab and tile menus re-point. ⌘D, with tiles on and a tile focused, opens a new
 * shell in a new tile right of it; with the flag off or focus on a workspace's own terminals it is
 * today's split, the CLI workspace grid's, unchanged.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const tile = vi.hoisted(() => ({ on: false, splits: false }));
const shell = vi.hoisted(() => ({
  splitFocusedTileWithShell: vi.fn(() => tile.on && tile.splits),
}));
vi.mock("@/features/viewer/lib/tile-new-shell", () => shell);

const today = vi.hoisted(() => ({
  splitTerminal: vi.fn(() => true),
  isFocusInOtherEditor: vi.fn(() => false),
}));
vi.mock("@/features/viewer/lib/terminal-tab-keys", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/terminal-tab-keys")>()),
  splitTerminal: today.splitTerminal,
  isFocusInOtherEditor: today.isFocusInOtherEditor,
}));
vi.mock("@/shared/hooks/use-active-workspace-context", async (actual) => ({
  ...(await actual<typeof import("@/shared/hooks/use-active-workspace-context")>()),
  getActiveWorkspaceContext: () => ({
    teamKey: "acme:default",
    workspace: { id: "w1", kind: "generic", cwd: "/w1", status: "ready" },
    sourceRepoSlug: null,
    repoPath: null,
  }),
}));
const cue = vi.hoisted(() => ({ flashBlockedNavForWorkspace: vi.fn() }));
vi.mock("@/features/viewer/lib/blocked-nav-cue", () => cue);

import { SHORTCUT_ACTIONS } from "./registry";

const action = (id: string) => {
  const found = SHORTCUT_ACTIONS.find((a) => a.id === id);
  if (!found) throw new Error(`${id} not registered`);
  return found;
};

beforeEach(() => {
  vi.clearAllMocks();
  tile.on = false;
  tile.splits = false;
});

describe("⌘D", () => {
  it("with tiles on and a tile focused, opens a shell in a new tile and not today's split", () => {
    tile.on = true;
    tile.splits = true;
    action("viewer.split-terminal").run();
    expect(shell.splitFocusedTileWithShell).toHaveBeenCalledWith("acme:default");
    expect(today.splitTerminal).not.toHaveBeenCalled();
  });

  it("with tiles on and a workspace focused, splits the CLI workspace grid as today", () => {
    tile.on = true;
    action("viewer.split-terminal").run();
    expect(today.splitTerminal).toHaveBeenCalledWith("acme:default");
  });

  it("with the flag off, splits as today, and a refused split still pulses", () => {
    today.splitTerminal.mockReturnValueOnce(false);
    action("viewer.split-terminal").run();
    expect(today.splitTerminal).toHaveBeenCalledWith("acme:default");
    expect(cue.flashBlockedNavForWorkspace).toHaveBeenCalledWith("w1", "pulse");
  });

  it("a text field or code editor keeps its own ⌘D, tiles on or off", () => {
    tile.on = true;
    tile.splits = true;
    today.isFocusInOtherEditor.mockReturnValueOnce(true);
    action("viewer.split-terminal").run();
    expect(shell.splitFocusedTileWithShell).not.toHaveBeenCalled();
    expect(today.splitTerminal).not.toHaveBeenCalled();
  });
});
