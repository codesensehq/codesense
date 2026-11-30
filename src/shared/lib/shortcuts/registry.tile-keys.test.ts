// SPDX-License-Identifier: MIT
/**
 * The re-pointed keys: with tiles on and a tile focused, ⇧⌘T, ⇧⌘[ ], ⌥⌘1…9 and ⌥⌘+arrows run the
 * tile keys; when a tile key does not handle its key (the flag off, no tile on screen), today's
 * action runs, unchanged.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const tile = vi.hoisted(() => ({
  handles: false,
  focusTileToward: vi.fn(),
  moveFocusedTabToward: vi.fn(),
  pickFocusedTab: vi.fn(),
  reopenLastClosed: vi.fn(),
  shiftFocusedTab: vi.fn(),
  stepFocusedTab: vi.fn(),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => {
  const handled =
    (fn: (...args: unknown[]) => void) =>
    (...args: unknown[]) => {
      fn(...args);
      return tile.handles;
    };
  return {
    focusTileToward: handled(tile.focusTileToward),
    moveFocusedTabToward: handled(tile.moveFocusedTabToward),
    pickFocusedTab: handled(tile.pickFocusedTab),
    reopenLastClosed: handled(tile.reopenLastClosed),
    shiftFocusedTab: handled(tile.shiftFocusedTab),
    stepFocusedTab: handled(tile.stepFocusedTab),
    tileKeysOn: () => tile.handles,
  };
});

const today = vi.hoisted(() => ({
  reopenClosedTab: vi.fn(() => true),
  jumpToTerminalTab: vi.fn(() => true),
  focusAdjacentPane: vi.fn(() => true),
  cycleTerminalTab: vi.fn(() => true),
}));
vi.mock("@/features/viewer/lib/terminal-tab-keys", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/terminal-tab-keys")>()),
  reopenClosedTab: today.reopenClosedTab,
  jumpToTerminalTab: today.jumpToTerminalTab,
}));
vi.mock("@/features/viewer/lib/directional-focus", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/directional-focus")>()),
  focusAdjacentPane: today.focusAdjacentPane,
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
vi.mock("@/features/viewer/lib/focus-cascade", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/focus-cascade")>()),
  focusActiveWorkspaceTerminal: vi.fn(),
}));

import { useViewerStore } from "@/shared/stores/viewer-store";

import { SHORTCUT_ACTIONS } from "./registry";

const run = (id: string) => {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === id);
  if (!action) throw new Error(`${id} not registered`);
  action.run();
};

/** Each re-pointed key, the tile key it runs first, and today's action behind it. */
const KEYS: ReadonlyArray<[string, () => unknown, () => unknown]> = [
  ["viewer.reopen-closed-tab", () => tile.reopenLastClosed, () => today.reopenClosedTab],
  ["viewer.jump-terminal-tab-3", () => tile.pickFocusedTab, () => today.jumpToTerminalTab],
  ["viewer.focus-pane-left", () => tile.focusTileToward, () => today.focusAdjacentPane],
  ["viewer.cycle-terminal-tab-next", () => tile.stepFocusedTab, () => today.cycleTerminalTab],
  ["viewer.cycle-terminal-tab-prev", () => tile.stepFocusedTab, () => today.cycleTerminalTab],
];

beforeEach(() => {
  vi.clearAllMocks();
  useViewerStore.setState({ cycleTerminalTab: today.cycleTerminalTab } as never);
});

describe("the re-pointed keys", () => {
  it.each(KEYS)("%s runs the tile key with tiles on", (id, tileKey, todays) => {
    tile.handles = true;
    run(id);
    expect(tileKey()).toHaveBeenCalledTimes(1);
    expect(todays()).not.toHaveBeenCalled();
  });

  it.each(KEYS)("%s keeps today's action when no tile key handles it", (id, tileKey, todays) => {
    tile.handles = false;
    run(id);
    expect(tileKey()).toHaveBeenCalledTimes(1);
    expect(todays()).toHaveBeenCalledTimes(1);
  });

  it("passes the tab number, the side and the way", () => {
    tile.handles = true;
    run("viewer.jump-terminal-tab-9");
    run("viewer.focus-pane-down");
    run("viewer.cycle-terminal-tab-prev");
    expect(tile.pickFocusedTab).toHaveBeenCalledWith(9);
    expect(tile.focusTileToward).toHaveBeenCalledWith("down");
    expect(tile.stepFocusedTab).toHaveBeenCalledWith("prev");
  });
});

describe("the new tile keys", () => {
  it("move the tab toward a side, or along its bar", () => {
    tile.handles = true;
    run("viewer.move-tab-up");
    run("viewer.move-tab-earlier");
    run("viewer.move-tab-later");
    expect(tile.moveFocusedTabToward).toHaveBeenCalledWith("up");
    expect(tile.shiftFocusedTab.mock.calls).toEqual([[-1], [1]]);
  });

  it("are not available with the flag off", () => {
    tile.handles = false;
    for (const id of ["viewer.move-tab-left", "viewer.move-tab-earlier"]) {
      expect(SHORTCUT_ACTIONS.find((a) => a.id === id)?.available?.(), id).toBe(false);
    }
  });
});
