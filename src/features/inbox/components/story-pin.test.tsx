// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen } from "@/test-utils";
import { OwningScopeProvider, warmScopes } from "@/shared/lib/warm-scopes";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import type { Workspace } from "@/shared/stores/viewer-store";

vi.mock("@/features/dashboard/components/markdown-viewer", () => ({
  MarkdownViewer: (p: { filePath: string; refreshKey?: number }) => (
    <div data-testid="story-markdown" data-refresh={p.refreshKey ?? 0}>
      {p.filePath}
    </div>
  ),
}));
vi.mock("@/shared/lib/pipeline-graph/use-story-details", () => ({
  useStoryDetails: () => ({ data: { title: "Login times out", storyText: null }, loading: false }),
}));

import { StoryPin, StorySheet, type ChatStory } from "./story-pin";

const REPO = "workspace:o:hud-a:acme/app";
const WS: Workspace = {
  id: "ws-story",
  kind: "story",
  cwd: "/w",
  status: "ready",
  storyId: "BUG-142",
  storyTitle: "Login times out",
  storyStatus: "in-progress",
  storyFilePath: "/r/stories/BUG-142.md",
};
const story = (teamKey: string): ChatStory => ({ workspace: WS, teamKey, repoPath: REPO });
const bump = (n: number) =>
  act(() =>
    useFileRefreshStore.setState({
      contentRefreshKeys: { [REPO]: n },
      lastChangedContextFile: { [REPO]: new Set([WS.storyFilePath!]) },
    }),
  );

beforeEach(() => {
  useFileRefreshStore.setState({ contentRefreshKeys: {}, lastChangedContextFile: {} });
});
afterEach(() => {
  act(() => {
    warmScopes.forget("o:hud-a");
    warmScopes.forget("o:hud-b");
  });
});

describe("StoryPin", () => {
  it("is a button that names the story, its stage and the key, and says whether it is open", () => {
    const onOpen = vi.fn();
    render(<StoryPin story={story("o:hud-a")} shape="tiles" open={false} onOpen={onOpen} />);
    const pin = screen.getByTestId("chat-overlay-story-pin");
    expect(pin.tagName).toBe("BUTTON");
    expect(pin).toHaveAttribute("aria-expanded", "false");
    expect(pin).toHaveAccessibleName(expect.stringMatching(/^Story BUG-142, Login times out/));
    expect(pin).toHaveAccessibleName(expect.stringContaining("Open the story"));
    fireEvent.click(pin);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("open, it says Close the story", () => {
    render(<StoryPin story={story("o:hud-a")} shape="rows" open onOpen={() => {}} />);
    const pin = screen.getByTestId("chat-overlay-story-pin");
    expect(pin).toHaveAttribute("aria-expanded", "true");
    expect(pin).toHaveAccessibleName(expect.stringContaining("Close the story"));
  });
});

describe("StorySheet in a warm team", () => {
  it("a hidden warm team's open sheet neither refetches on a file change nor owns Esc", () => {
    const onClose = vi.fn();
    act(() => {
      warmScopes.activate("o:hud-a");
      warmScopes.activate("o:hud-b");
    });
    render(
      <OwningScopeProvider scope="o:hud-a">
        <StorySheet story={story("o:hud-a")} onClose={onClose} />
      </OwningScopeProvider>,
    );
    const viewer = screen.getByTestId("story-markdown");
    expect(viewer).toHaveAttribute("data-refresh", "0");
    bump(1);
    expect(viewer).toHaveAttribute("data-refresh", "0");
    fireEvent.keyDown(screen.getByTestId("chat-overlay-story-sheet"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    // Its team shown again, it catches up and takes Esc.
    act(() => warmScopes.activate("o:hud-a"));
    expect(viewer).toHaveAttribute("data-refresh", "1");
    fireEvent.keyDown(screen.getByTestId("chat-overlay-story-sheet"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the shown team's sheet refreshes on a file change", () => {
    act(() => warmScopes.activate("o:hud-a"));
    render(
      <OwningScopeProvider scope="o:hud-a">
        <StorySheet story={story("o:hud-a")} onClose={() => {}} />
      </OwningScopeProvider>,
    );
    bump(2);
    expect(screen.getByTestId("story-markdown")).toHaveAttribute("data-refresh", "2");
  });
});
