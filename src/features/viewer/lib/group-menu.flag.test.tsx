// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";

// The strip's world, as its tests mock it: the group menu lives on the strip.
vi.mock("@/shared/lib/tiles-enabled", async () => {
  const { strip } = await import("../components/open-work-strip.test-state");
  return { tilesEnabled: async () => strip.tiles };
});
vi.mock("@/tauri/commands", async (original) => {
  const { strip } = await import("../components/open-work-strip.test-state");
  return {
    ...(await original<typeof import("@/tauri/commands")>()),
    readFile: async (path: string) => strip.stories[path] ?? "",
  };
});
vi.mock("../hooks/use-waiting-set", async (original) => {
  const { strip } = await import("../components/open-work-strip.test-state");
  return {
    ...(await original<typeof import("../hooks/use-waiting-set")>()),
    useWaitingItems: () => strip.needs,
  };
});
vi.mock("../hooks/use-workspace-crews", async (original) => {
  const { strip } = await import("../components/open-work-strip.test-state");
  return {
    ...(await original<typeof import("../hooks/use-workspace-crews")>()),
    useWorkspaceCrews: () => strip.crews,
  };
});
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (original) => ({
  ...(await original<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("./terminal-close", async (original) => {
  const { strip } = await import("../components/open-work-strip.test-state");
  return {
    ...(await original<typeof import("./terminal-close")>()),
    hideWorkspace: strip.hide,
  };
});
vi.mock("./story-workspace-app", async (original) => {
  const { strip } = await import("../components/open-work-strip.test-state");
  return {
    ...(await original<typeof import("./story-workspace-app")>()),
    closeAndKeepInApp: strip.closeAndKeep,
  };
});
vi.mock("./focus-cascade", async (original) => {
  const { strip } = await import("../components/open-work-strip.test-state");
  return {
    ...(await original<typeof import("./focus-cascade")>()),
    revealOrToggleTerminal: strip.toggleTerminal,
  };
});

vi.mock("@/features/shell/components/tile-host-mount", async () => {
  const { strip } = await import("../components/open-work-strip.test-state");
  return { useTilesFlag: () => strip.tiles };
});
vi.mock("../components/workspace-tray", () => ({
  WorkspaceTray: () => <div data-testid="workspace-tray" />,
}));

// The group keys are macOS only: the window is a Mac's.
vi.mock("@/shared/lib/shortcuts/keystroke", async (original) => ({
  ...(await original<typeof import("@/shared/lib/shortcuts/keystroke")>()),
  isMac: () => true,
  ctrlCmdChordsFire: () => true,
}));

vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));

import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { GROUP_HINT_MS } from "../components/group-menu-button";

import { SharedWorkspaceTray } from "../components/shared-workspace-tray";
import {
  TEAM,
  resetStrip,
  seedStrip,
  storyWs,
  strip,
} from "../components/test-utils/open-work-strip";
import { readTileKeysFlag, resetTileKeysForTests } from "./tile-key-actions";
import { warmScopes } from "@/shared/lib/warm-scopes/warm-scopes";
import { saveAsGroup, shownGroupId, switchToGroup } from "./group-menu";

const GROUPS = [
  { id: "triage", name: "Morning triage", workspaceIds: [] },
  { id: "build", name: "Build afternoon", workspaceIds: [] },
];
const edit = vi.fn();

beforeEach(() => {
  resetStrip();
  resetTileKeysForTests();
  edit.mockReset();
  resetStatusLineForTests();
  seedStrip([storyWs("1"), storyWs("2")], { groups: GROUPS });
  useViewerStore.setState({ trayMode: {}, editWorkspaceGroup: edit });
});

describe("the group menu and ⌃⌘ keys with the tiles flag", () => {
  it("off: no group menu, no ⌃⌘ key, and nothing switches or writes", async () => {
    strip.tiles = false;
    render(<SharedWorkspaceTray teamKey={TEAM} />);
    expect(screen.getByTestId("workspace-tray")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Group menu/ })).toBeNull();
    await readTileKeysFlag();
    const keys = SHORTCUT_ACTIONS.filter((a) => a.id.startsWith("viewer.switch-group-"));
    expect(keys).toHaveLength(9);
    for (const key of keys) expect(key.available?.(), key.id).toBe(false);
    expect(await switchToGroup(TEAM, "build")).toBe(false);
    expect(await saveAsGroup(TEAM, "Review")).toBeNull();
    expect(edit).not.toHaveBeenCalled();
    expect(shownGroupId(TEAM)).toBeNull();
    // Today's groups are untouched.
    expect(useViewerStore.getState().customGroupsByTeam[TEAM]).toEqual(GROUPS);
  });

  it("on: the menu shows on the strip, the keys are live and a switch shows the group", async () => {
    render(<SharedWorkspaceTray teamKey={TEAM} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Group menu/ })).toBeInTheDocument(),
    );
    await readTileKeysFlag();
    expect(SHORTCUT_ACTIONS.find((a) => a.id === "viewer.switch-group-1")?.available?.()).toBe(
      true,
    );
    // With no group showing, its name starts with what it shows: the workspace.
    expect(screen.getByRole("button", { name: /^Group menu/ })).toHaveAccessibleName(
      "Group menu, Workspace: 1",
    );
    expect(await switchToGroup(TEAM, "build")).toBe(true);
    expect(shownGroupId(TEAM)).toBe("build");
  });
});

describe("the group view on the strip", () => {
  async function renderOn() {
    render(<SharedWorkspaceTray teamKey={TEAM} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Group menu/ })).toBeInTheDocument(),
    );
  }

  it("holding ⌃⌘ for 600 ms shows the group keys, and letting go clears them", async () => {
    warmScopes.activate(TEAM);
    await renderOn();
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(window, { key: "Control", ctrlKey: true, metaKey: true });
      act(() => void vi.advanceTimersByTime(GROUP_HINT_MS - 1));
      expect(getStatusLineState().line).toBeNull();
      act(() => void vi.advanceTimersByTime(1));
      expect(getStatusLineState().line?.text).toMatch(/1 Morning triage · .*2 Build afternoon/);
      fireEvent.keyUp(window, { key: "Control", metaKey: true });
      expect(getStatusLineState().line).toBeNull();
    } finally {
      vi.useRealTimers();
      warmScopes.forget(TEAM);
    }
  });

  it("a team that isn't on screen shows no group keys while ⌃⌘ is held", async () => {
    warmScopes.activate("another-team");
    await renderOn();
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(window, { key: "Control", ctrlKey: true, metaKey: true });
      act(() => void vi.advanceTimersByTime(GROUP_HINT_MS));
      expect(getStatusLineState().line).toBeNull();
    } finally {
      vi.useRealTimers();
      warmScopes.forget("another-team");
    }
  });

  it("a workspace outside the group getting focus goes back to the view the switch left", async () => {
    await renderOn();
    expect(await switchToGroup(TEAM, "build")).toBe(true);
    act(() => useViewerStore.getState().switchWorkspace(TEAM, storyWs("2").id));
    expect(shownGroupId(TEAM)).toBeNull();
  });

  it("choosing a strip chip outside the group goes back to the view the switch left", async () => {
    await renderOn();
    expect(await switchToGroup(TEAM, "build")).toBe(true);
    fireEvent.click(document.querySelector(`[data-strip-chip="${storyWs("2").id}"]`)!);
    expect(shownGroupId(TEAM)).toBeNull();
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe(storyWs("2").id);
  });
});
