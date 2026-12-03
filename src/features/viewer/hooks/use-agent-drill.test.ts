// SPDX-License-Identifier: MIT
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useViewerStore } from "@/shared/stores/viewer-store";

const tiles = vi.hoisted(() => ({ openFileInTiles: vi.fn((..._: unknown[]) => false) }));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  openFileInTiles: tiles.openFileInTiles,
}));

import { useAgentDrill } from "./use-agent-drill";

const story = {
  storyId: "W-5",
  status: "in-progress" as const,
  storyFilePath: "/orgs/acme/core/content/stories/W-5.md",
  teamKey: "acme:core",
  workspaceId: "W-5",
};

let openStoryDocForTeam: ReturnType<typeof vi.fn>;

beforeEach(() => {
  tiles.openFileInTiles.mockReset().mockReturnValue(false);
  openStoryDocForTeam = vi.fn();
  useViewerStore.setState({ openStoryDocForTeam } as never);
});

describe("an agent row's story", () => {
  it("opens its doc in the viewer with tiles off", () => {
    const { result } = renderHook(() => useAgentDrill(null));
    result.current.onOpenStory(story);
    expect(tiles.openFileInTiles).toHaveBeenCalledWith("acme:core", story.storyFilePath);
    expect(openStoryDocForTeam).toHaveBeenCalledWith("acme:core", story.storyFilePath);
  });

  it("opens its doc in the tiles with tiles on", () => {
    tiles.openFileInTiles.mockReturnValue(true);
    const { result } = renderHook(() => useAgentDrill(null));
    result.current.onOpenStory(story);
    expect(tiles.openFileInTiles).toHaveBeenCalledWith("acme:core", story.storyFilePath);
    expect(openStoryDocForTeam).not.toHaveBeenCalled();
  });
});
