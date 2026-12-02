// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";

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

import { publishTeamTree } from "../lib/team-surface-store";
import { OpenWorkStrip } from "./open-work-strip";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  TEAM,
  chipNames,
  resetStrip,
  seedStrip,
  shellWs,
  storyAt,
  storyWs,
  strip,
  stripSequence,
} from "./test-utils/open-work-strip";

beforeEach(resetStrip);

describe("done and closed", () => {
  it("a merged story's chip says done, from its stage; another stage doesn't", async () => {
    strip.needs = [];
    strip.stories = { "/stories/1.md": storyAt("done"), "/stories/2.md": storyAt("review") };
    seedStrip([storyWs("1"), storyWs("2")]);
    render(<OpenWorkStrip teamKey={TEAM} />);
    await waitFor(() => expect(chipNames()).toEqual(["1, ⌘1, done", "2, ⌘2"]));
    expect(screen.getByText("done")).toBeInTheDocument();
  });

  it("a story that merges while its chip shows is marked done when the team's tree changes", async () => {
    strip.needs = [];
    strip.stories = { "/stories/1.md": storyAt("review") };
    seedStrip([storyWs("1")]);
    render(<OpenWorkStrip teamKey={TEAM} />);
    await waitFor(() => expect(chipNames()).toEqual(["1, ⌘1"]));
    strip.stories = { "/stories/1.md": storyAt("done") };
    act(() => publishTeamTree(TEAM, { stories: [] } as never));
    await waitFor(() => expect(chipNames()).toEqual(["1, ⌘1, done"]));
  });

  it("a story the team's tree lists takes its stage from the tree's row, not its file", async () => {
    strip.needs = [];
    strip.stories = { "/stories/1.md": storyAt("done") };
    const tree = (status: string, other: string) =>
      ({
        stories: [{ filePath: "/stories/other.md", status: other }],
        subEpics: [{ stories: [{ filePath: "/stories/1.md", status }], subEpics: [] }],
      }) as never;
    act(() => publishTeamTree(TEAM, tree("review", "draft")));
    seedStrip([storyWs("1")]);
    render(<OpenWorkStrip teamKey={TEAM} />);
    await act(async () => {});
    expect(chipNames()).toEqual(["1, ⌘1"]);
    // Another story's change leaves the chip as it was.
    act(() => publishTeamTree(TEAM, tree("review", "review")));
    await act(async () => {});
    expect(chipNames()).toEqual(["1, ⌘1"]);
    act(() => publishTeamTree(TEAM, tree("done", "review")));
    await waitFor(() => expect(chipNames()).toEqual(["1, ⌘1, done"]));
  });

  it("closing a story's chip closes and keeps its workspace, ending no agent", async () => {
    seedStrip([storyWs("1"), shellWs("s")]);
    render(<OpenWorkStrip teamKey={TEAM} />);
    fireEvent.click(screen.getByRole("button", { name: "Close 1" }));
    await waitFor(() => expect(strip.closeAndKeep).toHaveBeenCalledWith(TEAM, "story:1", "1"));
    expect(strip.closeAndKeep.mock.calls[0]).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Close s" }));
    await waitFor(() => expect(strip.hide).toHaveBeenCalledWith(TEAM, "generic:/scratch/s"));
  });

  it("Delete on a focused chip closes it too", async () => {
    seedStrip([shellWs("s")]);
    render(<OpenWorkStrip teamKey={TEAM} />);
    fireEvent.keyDown(screen.getByRole("button", { name: /^s, ⌘1/ }), { key: "Delete" });
    await waitFor(() => expect(strip.hide).toHaveBeenCalledWith(TEAM, "generic:/scratch/s"));
  });

  it("once closed the chip leaves and its slot empties", () => {
    seedStrip([storyWs("1"), storyWs("2")]);
    const view = render(<OpenWorkStrip teamKey={TEAM} />);
    useViewerStore.setState((s) => ({ workspaces: { ...s.workspaces, [TEAM]: [storyWs("2")] } }));
    view.rerender(<OpenWorkStrip teamKey={TEAM} />);
    expect(stripSequence()).toEqual(["empty:1", "chip:2", "cli:CLI"]);
  });
});
