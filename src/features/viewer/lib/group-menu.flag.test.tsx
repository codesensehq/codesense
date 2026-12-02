// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@/test-utils";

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

vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));

import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { SharedWorkspaceTray } from "../components/shared-workspace-tray";
import {
  TEAM,
  resetStrip,
  seedStrip,
  storyWs,
  strip,
} from "../components/open-work-strip.test-util";
import { readTileKeysFlag, resetTileKeysForTests } from "./tile-key-actions";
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
  seedStrip([storyWs("1")], { groups: GROUPS });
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
    expect(await switchToGroup(TEAM, "build")).toBe(true);
    expect(shownGroupId(TEAM)).toBe("build");
  });
});
