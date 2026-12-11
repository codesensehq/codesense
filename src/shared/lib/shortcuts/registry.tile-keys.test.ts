// SPDX-License-Identifier: MIT
/**
 * The re-pointed keys: with tiles on and a tile focused, ⇧⌘T, ⇧⌘[ ], ⌥⌘1…9 and ⌥⌘+arrows run the
 * tile keys; when a tile key does not handle its key (the flag off, no tile on screen), today's
 * action runs, unchanged. The new keys (the tab moves, F6 and ⇧F6) are tiles on only; ⌘\ keeps
 * today's action whatever the flag. ⌘⇧L steps the tiles' arrangement with tiles on, and the old
 * layout's preset only with them off.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const tile = vi.hoisted(() => ({
  handles: false,
  cycleTileArrangement: vi.fn(),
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
    cycleTileArrangement: handled(tile.cycleTileArrangement),
    focusTileToward: handled(tile.focusTileToward),
    moveFocusedTabToward: handled(tile.moveFocusedTabToward),
    pickFocusedTab: handled(tile.pickFocusedTab),
    reopenLastClosed: handled(tile.reopenLastClosed),
    shiftFocusedTab: handled(tile.shiftFocusedTab),
    stepFocusedTab: handled(tile.stepFocusedTab),
    tileKeysOn: () => tile.handles,
    // The panes' undo step, which the registry's pane code imports; no pane changes here.
    recordPaneChange: vi.fn(),
    setPaneBindings: vi.fn(),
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
const cascade = vi.hoisted(() => ({ revealOrToggleTerminal: vi.fn() }));
vi.mock("@/features/viewer/lib/focus-cascade", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/focus-cascade")>()),
  focusActiveWorkspaceTerminal: vi.fn(),
  revealOrToggleTerminal: cascade.revealOrToggleTerminal,
}));
const landmarks = vi.hoisted(() => ({ focusLandmark: vi.fn() }));
vi.mock("@/shared/tiling/landmarks", async (actual) => ({
  ...(await actual<typeof import("@/shared/tiling/landmarks")>()),
  ...landmarks,
}));

import { useViewerStore } from "@/shared/stores/viewer-store";
import { BOTTOM_SLOT_LANDMARK_ORDER, LANDMARK_ORDER } from "@/shared/tiling/landmarks";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";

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

  it("F6 and ⇧F6 move focus to the next and the previous region", () => {
    tile.handles = true;
    run("viewer.focus-landmark-next");
    run("viewer.focus-landmark-prev");
    expect(landmarks.focusLandmark.mock.calls).toEqual([
      [1, LANDMARK_ORDER],
      [-1, LANDMARK_ORDER],
    ]);
  });

  it("F6 visits the bottom slot's strip before its tiles, and the dock after them", () => {
    tile.handles = true;
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    try {
      run("viewer.focus-landmark-next");
      expect(landmarks.focusLandmark).toHaveBeenCalledWith(1, BOTTOM_SLOT_LANDMARK_ORDER);
      const order = BOTTOM_SLOT_LANDMARK_ORDER;
      expect(order.indexOf("strip")).toBeLessThan(order.indexOf("tiles"));
      expect(order.indexOf("tiles")).toBeLessThan(order.indexOf("dock"));
      expect(order).not.toContain("dividers");
      expect(order).not.toContain("cli");
    } finally {
      useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    }
  });

  it("are not available with the flag off", () => {
    tile.handles = false;
    for (const id of [
      "viewer.move-tab-left",
      "viewer.move-tab-earlier",
      "viewer.focus-landmark-next",
      "viewer.focus-landmark-prev",
    ]) {
      expect(SHORTCUT_ACTIONS.find((a) => a.id === id)?.available?.(), id).toBe(false);
    }
  });
});

describe("⌘\\", () => {
  it.each([true, false])("shows or hides the CLI workspace as today (tiles %s)", (on) => {
    tile.handles = on;
    const action = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-terminal");
    // Not re-bound, and not behind the flag.
    expect(action?.defaultKeystroke).toBe("CmdOrCtrl+\\");
    expect(action?.available?.() ?? true).toBe(true);
    expect(action?.unlisted?.()).toBeUndefined();
    run("viewer.toggle-terminal");
    expect(cascade.revealOrToggleTerminal).toHaveBeenCalledWith("acme:default");
  });

  it("toggles the bottom slot as it did the pane, listed in Settings and the palette", () => {
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    try {
      const action = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-terminal");
      expect(action?.available?.() ?? true).toBe(true);
      expect(action?.unlisted?.()).toBeUndefined();
      expect(action?.palette).toBe("View");
      run("viewer.toggle-terminal");
      expect(cascade.revealOrToggleTerminal).toHaveBeenCalledWith("acme:default");
    } finally {
      useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    }
  });

  it("the full-screen toggle fills the window with the bottom slot, and is listed", () => {
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    try {
      const action = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-console");
      expect(action?.available?.() ?? true).toBe(true);
      expect(action?.unlisted?.()).toBeUndefined();
    } finally {
      useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    }
  });
});

describe("⌘⇧L", () => {
  installTerminalLayoutHarness();
  const TEAM = "acme:default";
  const cycleForegroundPreset = vi.fn();
  const cycleTabGridPreset = vi.fn();
  const leaf = (id: string) => ({ kind: "leaf" as const, id });

  /** Two tiles on screen, side by side and dragged, with tiles `on` or off. */
  function seed(on: boolean) {
    useViewerStore.getState().applyLayout({ kind: "tiles", on });
    useViewerStore.setState({
      workspaces: {
        [TEAM]: [
          { id: "w1", kind: "generic", cwd: "/w1", status: "ready" },
          { id: "w2", kind: "generic", cwd: "/w2", status: "ready" },
        ],
      },
      activeWorkspace: { [TEAM]: "w1" },
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: { kind: "split", axis: "row", sizes: [70, 30], children: [leaf("w1"), leaf("w2")] },
        },
      } as never,
      foregroundLayoutByRail: {},
      cycleForegroundPreset,
      cycleTabGridPreset,
    } as never);
  }

  it("is named for what it cycles", () => {
    const action = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.cycle-foreground-layout");
    tile.handles = true;
    expect([action?.label, action?.menuPath]).toEqual([
      "Cycle Tile Arrangement",
      ["View", "Cycle Tile Arrangement"],
    ]);
    tile.handles = false;
    expect([action?.label, action?.menuPath]).toEqual([
      "Cycle Terminal Layout",
      ["View", "Cycle Terminal Layout"],
    ]);
  });

  it("steps the tiles through Arrange's layouts with tiles on, not the old layout", () => {
    seed(true);
    seedTerminalTabs(TEAM, "w1", ["t1", "t2"]);
    run("viewer.cycle-foreground-layout");
    expect(tile.cycleTileArrangement).toHaveBeenCalledWith(TEAM);
    expect(cycleForegroundPreset).not.toHaveBeenCalled();
    expect(cycleTabGridPreset).not.toHaveBeenCalled();
  });

  it("cycles the tab grid while the active workspace's terminals show as one", () => {
    seed(true);
    seedTerminalTabs(TEAM, "w1", ["t1", "t2"], { paned: ["t1", "t2"] });
    run("viewer.cycle-foreground-layout");
    expect(cycleTabGridPreset).toHaveBeenCalledWith(TEAM, "w1");
    expect(tile.cycleTileArrangement).not.toHaveBeenCalled();
  });

  it("cycles the old layout with tiles off", () => {
    seed(false);
    run("viewer.cycle-foreground-layout");
    expect(cycleForegroundPreset).toHaveBeenCalledWith(TEAM);
    expect(tile.cycleTileArrangement).not.toHaveBeenCalled();
  });
});
