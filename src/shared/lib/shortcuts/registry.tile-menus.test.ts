// SPDX-License-Identifier: MIT
/**
 * The keys the tab and tile menus re-point. ⌘D, with tiles on and a tile focused, opens a new
 * shell in a new tile right of it; with the flag off or focus on a workspace's own terminals it is
 * today's split, the CLI workspace grid's, unchanged. F2 on a shell's or an agent's tile tab edits
 * its name in place, and today's rename otherwise. ⌥⇧⌘N opens the focused tile's + New tab menu.
 * ⌘T over a focused agent tile opens a new shell tab in it, and today's new terminal tab otherwise.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const tile = vi.hoisted(() => ({ on: false, splits: false, renames: false, agent: false }));
const shell = vi.hoisted(() => ({
  splitFocusedTileWithShell: vi.fn(() => tile.on && tile.splits),
}));
vi.mock("@/features/viewer/lib/tile-new-shell", () => shell);
const rename = vi.hoisted(() => ({ renameFocusedTileTab: vi.fn(() => tile.on && tile.renames) }));
vi.mock("@/features/viewer/lib/tile-tab-rename", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-tab-rename")>()),
  ...rename,
}));
const newTab = vi.hoisted(() => ({ openFocusedTileNewTab: vi.fn(() => tile.on && tile.splits) }));
vi.mock("@/features/viewer/lib/tile-new-tab-request", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-new-tab-request")>()),
  ...newTab,
}));

const agentShell = vi.hoisted(() => ({
  newShellInFocusedAgentTile: vi.fn(() => tile.on && tile.agent),
}));
vi.mock("@/features/viewer/lib/agent-tile-shell", () => agentShell);

const today = vi.hoisted(() => ({
  newTerminalTab: vi.fn(),
  splitTerminal: vi.fn(() => true),
  isFocusInOtherEditor: vi.fn(() => false),
  renameFocusedTab: vi.fn(),
}));
vi.mock("@/features/viewer/lib/terminal-tab-keys", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/terminal-tab-keys")>()),
  newTerminalTab: today.newTerminalTab,
  splitTerminal: today.splitTerminal,
  isFocusInOtherEditor: today.isFocusInOtherEditor,
  renameFocusedTab: today.renameFocusedTab,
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
const side = vi.hoisted(() => ({ openNavFileToTheSide: vi.fn(() => true) }));
vi.mock("@/features/viewer/lib/nav-open-to-the-side", () => side);
const cue = vi.hoisted(() => ({ flashBlockedNavForWorkspace: vi.fn() }));
vi.mock("@/features/viewer/lib/blocked-nav-cue", () => cue);

import { findConflict, SHORTCUT_ACTIONS } from "./registry";
import { isReservedKeystroke } from "./keystroke";

const action = (id: string) => {
  const found = SHORTCUT_ACTIONS.find((a) => a.id === id);
  if (!found) throw new Error(`${id} not registered`);
  return found;
};

beforeEach(() => {
  vi.clearAllMocks();
  tile.on = false;
  tile.splits = false;
  tile.renames = false;
  tile.agent = false;
});

describe("⌘T", () => {
  it("with tiles on and an agent tile focused, opens a shell tab in that tile and not a workspace tab", () => {
    tile.on = true;
    tile.agent = true;
    action("viewer.new-terminal-tab").run();
    expect(agentShell.newShellInFocusedAgentTile).toHaveBeenCalledWith("acme:default");
    expect(today.newTerminalTab).not.toHaveBeenCalled();
  });

  it("with tiles on and no agent tile focused, or the flag off, opens today's new terminal tab", () => {
    tile.on = true;
    action("viewer.new-terminal-tab").run();
    tile.on = false;
    tile.agent = true;
    action("viewer.new-terminal-tab").run();
    expect(today.newTerminalTab).toHaveBeenCalledTimes(2);
    expect(today.newTerminalTab).toHaveBeenLastCalledWith("acme:default", "w1");
  });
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

describe("F2", () => {
  it("with tiles on, on a shell's or an agent's tile tab, edits it in place and not today's rename", () => {
    tile.on = true;
    tile.renames = true;
    action("viewer.rename-terminal-tab").run();
    expect(rename.renameFocusedTileTab).toHaveBeenCalledOnce();
    expect(today.renameFocusedTab).not.toHaveBeenCalled();
  });

  it("with the flag off, or on no such tab, renames as today", () => {
    action("viewer.rename-terminal-tab").run();
    tile.on = true;
    action("viewer.rename-terminal-tab").run();
    expect(today.renameFocusedTab).toHaveBeenCalledTimes(2);
  });
});

describe("⌥⇧⌘N", () => {
  const ID = "viewer.new-tile-tab";
  const CHORD = "CmdOrCtrl+Alt+Shift+N";

  it("is New Tab in Tile on ⌥⇧⌘N, tiles on only, conflict-free and apart from ⇧⌘N", () => {
    const newTile = action(ID);
    expect(newTile.label).toBe("New Tab in Tile");
    expect(newTile.menuPath).toEqual(["File", "New Tab in Tile"]);
    expect(newTile.defaultKeystroke).toBe(CHORD);
    expect(newTile.macCmdOnly).toBe(true);
    expect(newTile.scope).toBe("workspace");
    expect(newTile.available).toBeDefined();
    expect(isReservedKeystroke(CHORD)).toBeNull();
    expect(findConflict(CHORD, {}, ID)).toBeNull();
    expect(action("viewer.new-terminal-on-machine").defaultKeystroke).toBe("CmdOrCtrl+Shift+N");
    expect(findConflict("CmdOrCtrl+Shift+N", {}, "viewer.new-terminal-on-machine")).toBeNull();
  });

  it("opens the focused tile's + New tab menu", () => {
    tile.on = true;
    tile.splits = true;
    action(ID).run();
    expect(newTab.openFocusedTileNewTab).toHaveBeenCalledWith("acme:default");
  });

  it("a text field or code editor keeps its own key", () => {
    tile.on = true;
    today.isFocusInOtherEditor.mockReturnValueOnce(true);
    action(ID).run();
    expect(newTab.openFocusedTileNewTab).not.toHaveBeenCalled();
  });
});

describe("⌥⌘\\", () => {
  const ID = "viewer.open-to-the-side";
  const CHORD = "CmdOrCtrl+Alt+\\";

  it("is Open to the Side on ⌥⌘\\, tiles on only, conflict-free and apart from ⌘\\", () => {
    const open = action(ID);
    expect(open.label).toBe("Open to the Side");
    expect(open.menuPath).toEqual(["File", "Open to the Side"]);
    expect(open.defaultKeystroke).toBe(CHORD);
    expect(open.macCmdOnly).toBe(true);
    expect(open.available).toBeDefined();
    // Main window only: no satellite runner, so a satellite hands it to main.
    expect(open.satellite).toBeUndefined();
    expect(isReservedKeystroke(CHORD)).toBeNull();
    expect(findConflict(CHORD, {}, ID)).toBeNull();
  });

  it("opens the nav's selected file to the side, in the active team", () => {
    action(ID).run();
    expect(side.openNavFileToTheSide).toHaveBeenCalledWith("acme:default");
  });
});

describe("the window a menu click acts in", () => {
  it("⌘D, F2 and ⌥⇧⌘N act in the focused window", () => {
    for (const id of [
      "viewer.split-terminal",
      "viewer.rename-terminal-tab",
      "viewer.new-tile-tab",
    ]) {
      expect(action(id).windowScope, id).toBe("focused");
    }
  });
});
