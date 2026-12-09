// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@/test-utils";

// The strip's world: every strip test file mocks these the same way, from `strip`'s state.
vi.mock("@/shared/lib/tiles-enabled", async () => {
  const { strip } = await import("./open-work-strip.test-state");
  return { tilesEnabled: async () => strip.tiles };
});
vi.mock("@/tauri/commands", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("@/tauri/commands")>()),
    readFile: async (path: string) => strip.stories[path] ?? "",
  };
});
vi.mock("../hooks/use-waiting-set", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../hooks/use-waiting-set")>()),
    useWaitingItems: () => strip.needs,
  };
});
vi.mock("../hooks/use-workspace-crews", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../hooks/use-workspace-crews")>()),
    useWorkspaceCrews: () => strip.crews,
  };
});
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (original) => ({
  ...(await original<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("../lib/terminal-close", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../lib/terminal-close")>()),
    hideWorkspace: strip.hide,
  };
});
vi.mock("../lib/story-workspace-app", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../lib/story-workspace-app")>()),
    closeAndKeepInApp: strip.closeAndKeep,
  };
});
vi.mock("../lib/focus-cascade", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../lib/focus-cascade")>()),
    revealOrToggleTerminal: strip.toggleTerminal,
  };
});

vi.mock("@/features/shell/components/tile-host-mount", async () => {
  const { strip } = await import("./open-work-strip.test-state");
  return { useTilesFlag: () => strip.tiles };
});
vi.mock("./workspace-tray", () => ({
  WorkspaceTray: () => <div data-testid="workspace-tray" />,
}));

import { act } from "@/test-utils";
import { findShortcutAction } from "@/shared/lib/shortcuts/registry";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { SharedWorkspaceTray } from "./shared-workspace-tray";
import { TEAM, resetStrip, seedStrip, storyWs, strip } from "./test-utils/open-work-strip";

beforeEach(resetStrip);

describe("the tiles flag", () => {
  it("off: today's tray shows, the kill switch's app, and no workspace bar", () => {
    strip.tiles = false;
    seedStrip([storyWs("1")]);
    render(<SharedWorkspaceTray teamKey={TEAM} />);
    expect(screen.getByTestId("workspace-tray")).toBeInTheDocument();
    expect(screen.queryByTestId("workspace-bar-chrome")).toBeNull();
  });

  it("on: no workspace pills, and ⌘1…9 still point at the open workspaces in order", async () => {
    seedStrip([storyWs("1"), storyWs("2")]);
    render(<SharedWorkspaceTray teamKey={TEAM} />);
    expect(screen.queryByTestId("workspace-tray")).toBeNull();
    const bar = await screen.findByTestId("workspace-bar-chrome");
    // The left nav's Workspaces list is the one list: the bar names no workspace.
    expect(bar.textContent).not.toMatch(/\b[12]\b/);
    expect(document.querySelector("[data-strip-chip], [data-strip-item]")).toBeNull();
    await waitFor(() =>
      expect(useViewerStore.getState().trayOrderByTeam[TEAM]).toEqual(["story:1", "story:2"]),
    );
  });
});

describe("the CLI's one home with tiles on", () => {
  const cliChip = () => document.querySelector('[data-strip-item="cli"]');

  it("on: the bar has no CLI chip, and ⌘\\ still shows or hides the CLI", async () => {
    seedStrip([storyWs("1")]);
    useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "delivery" });
    render(<SharedWorkspaceTray teamKey={TEAM} />);
    await waitFor(() => expect(screen.getByTestId("workspace-bar-chrome")).toBeInTheDocument());
    expect(cliChip()).toBeNull();
    expect(screen.queryByText(/\\ CLI$/)).toBeNull();
    act(() => findShortcutAction("viewer.toggle-terminal")!.run());
    expect(strip.toggleTerminal).toHaveBeenCalledWith(TEAM);
  });

  it("as the bottom slot: ⌘\\ shows or hides the slot", async () => {
    seedStrip([storyWs("1")]);
    useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "delivery" });
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
    try {
      render(<SharedWorkspaceTray teamKey={TEAM} />);
      await waitFor(() => expect(screen.getByTestId("workspace-bar-chrome")).toBeInTheDocument());
      const toggle = findShortcutAction("viewer.toggle-terminal")!;
      expect(toggle.available?.() ?? true).toBe(true);
      expect(toggle.unlisted?.()).toBeUndefined();
      act(() => toggle.run());
      expect(strip.toggleTerminal).toHaveBeenCalledWith(TEAM);
    } finally {
      act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false }));
    }
  });
});
