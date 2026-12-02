// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { useEffect } from "react";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import { OwningScopeProvider, warmScopes } from "@/shared/lib/warm-scopes";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import type { Workspace } from "@/shared/stores/viewer-store";
import { formatClock } from "../model";

// The real viewer calls `onContentCommitted` from an effect keyed on the callback, so the
// mock does too, and counts its renders. It renders each doc's paragraphs from `docs`.
const viewerRenders = { n: 0 };
const docs = new Map<string, string[]>();
vi.mock("@/features/dashboard/components/markdown-viewer", () => ({
  MarkdownViewer: (p: {
    filePath: string;
    refreshKey?: number;
    onContentCommitted?: () => void;
  }) => {
    viewerRenders.n += 1;
    const { onContentCommitted } = p;
    useEffect(() => {
      onContentCommitted?.();
    }, [p.refreshKey, onContentCommitted]);
    return (
      <div data-testid="story-markdown" data-refresh={p.refreshKey ?? 0}>
        {(docs.get(p.filePath) ?? [p.filePath]).map((t) => (
          <p key={t}>{t}</p>
        ))}
      </div>
    );
  },
}));
vi.mock("@/shared/lib/pipeline-graph/use-story-details", () => ({
  useStoryDetails: () => ({ data: { title: "Login times out", storyText: null }, loading: false }),
}));
vi.mock("@/features/git-sync/lib/use-org-root", () => ({ useOrgRoot: () => "/r" }));
const history = vi.hoisted(() => ({ committedAt: new Map<string, number>() }));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  contextRepoHistory: vi.fn((_root: string, _b: unknown, paths: string[]) => {
    const at = history.committedAt.get(paths[0]!);
    return Promise.resolve({
      commits: at === undefined ? [] : [{ committedAt: at }],
      nextCursor: null,
      openPrs: [],
      branches: ["main"],
    });
  }),
}));

import { StoryPin, StorySheet, type ChatStory } from "./story-pin";

const REPO = "workspace:o:team-a:acme/app";
const ws = (file: string, over: Partial<Workspace> = {}): Workspace => ({
  id: "ws-story",
  kind: "story",
  cwd: "/w",
  status: "ready",
  storyId: "BUG-142",
  storyTitle: "Login times out",
  storyStatus: "in-progress",
  storyFilePath: `/r/stories/${file}`,
  ...over,
});
const story = (file: string, teamKey = "o:team-a", over: Partial<Workspace> = {}): ChatStory => ({
  workspace: ws(file, over),
  teamKey,
  repoPath: REPO,
});
let key = 0;
const change = (...paths: string[]) =>
  act(() => useFileRefreshStore.getState().bumpFileRefresh(REPO, new Set(paths)));
const pin = () => screen.getByTestId("chat-overlay-story-pin");
const sheetIn = (teamKey: string, s: ChatStory) => (
  <OwningScopeProvider scope={teamKey}>
    <StorySheet story={s} onClose={() => {}} />
  </OwningScopeProvider>
);

beforeEach(() => {
  useFileRefreshStore.setState({
    contentRefreshKeys: {},
    lastChangedContextFile: {},
    fileChangedAt: {},
  });
  viewerRenders.n = 0;
  key += 1;
});
afterEach(() => {
  act(() => {
    warmScopes.forget("o:team-a");
    warmScopes.forget("o:team-b");
  });
});

describe("StoryPin", () => {
  it("is a button that names the story, its stage and the key, and says whether it is open", () => {
    const onOpen = vi.fn();
    render(<StoryPin story={story(`a${key}.md`)} shape="tiles" open={false} onOpen={onOpen} />);
    expect(pin().tagName).toBe("BUTTON");
    expect(pin()).toHaveAttribute("aria-expanded", "false");
    expect(pin()).toHaveAccessibleName(expect.stringMatching(/^Story BUG-142, Login times out/));
    expect(pin()).toHaveAccessibleName(expect.stringContaining("Open the story"));
    fireEvent.click(pin());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("open, it says Close the story", () => {
    render(<StoryPin story={story(`b${key}.md`)} shape="rows" open onOpen={() => {}} />);
    expect(pin()).toHaveAttribute("aria-expanded", "true");
    expect(pin()).toHaveAccessibleName(expect.stringContaining("Close the story"));
  });

  it("says when its own file last changed: its last commit from the first render, then each change to it, never another file's", async () => {
    // Midday, so an hour back is still today whatever the wall clock says (an hour after midnight it read "yesterday").
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 0, 2, 12, 0) });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const file = `updated-${key}.md`;
    const committed = Date.now() - 3_600_000;
    history.committedAt.set(`stories/${file}`, Math.floor(committed / 1000));
    act(() => warmScopes.activate("o:team-a"));
    render(
      <OwningScopeProvider scope="o:team-a">
        <StoryPin story={story(file)} shape="tiles" open={false} onOpen={() => {}} />
      </OwningScopeProvider>,
    );
    const at = (ms: number) => `updated ${formatClock(Math.floor(ms / 1000) * 1000)}`;
    await waitFor(() => expect(pin()).toHaveTextContent(at(committed)));
    change("/r/stories/other.md");
    expect(pin()).toHaveTextContent(at(committed));
    const before = Date.now();
    change(`/r/stories/${file}`);
    expect(pin()).toHaveTextContent(`updated ${formatClock(before)}`);
  });

  it("a hidden warm team's pin holds its updated time until its team shows again", () => {
    const file = `held-${key}.md`;
    vi.useFakeTimers({ now: new Date(2026, 0, 2, 9, 0) });
    try {
      act(() => {
        warmScopes.activate("o:team-a");
        warmScopes.activate("o:team-b");
      });
      render(
        <OwningScopeProvider scope="o:team-a">
          <StoryPin story={story(file)} shape="tiles" open={false} onOpen={() => {}} />
        </OwningScopeProvider>,
      );
      expect(pin()).not.toHaveTextContent("updated");
      vi.setSystemTime(new Date(2026, 0, 2, 9, 30));
      change(`/r/stories/${file}`);
      expect(pin()).not.toHaveTextContent("updated");
      act(() => warmScopes.activate("o:team-a"));
      expect(pin()).toHaveTextContent("updated 09:30");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("StorySheet in a warm team", () => {
  it("a hidden warm team's open sheet does not refetch on a file change until its team shows", () => {
    act(() => {
      warmScopes.activate("o:team-a");
      warmScopes.activate("o:team-b");
    });
    render(sheetIn("o:team-a", story(`warm-${key}.md`)));
    const viewer = screen.getByTestId("story-markdown");
    expect(viewer).toHaveAttribute("data-refresh", "0");
    change(`/r/stories/warm-${key}.md`);
    expect(viewer).toHaveAttribute("data-refresh", "0");
    act(() => warmScopes.activate("o:team-a"));
    expect(viewer).toHaveAttribute("data-refresh", "1");
  });

  it("the shown team's sheet refreshes on a file change", () => {
    act(() => warmScopes.activate("o:team-a"));
    render(sheetIn("o:team-a", story(`shown-${key}.md`)));
    change(`/r/stories/shown-${key}.md`);
    change(`/r/stories/shown-${key}.md`);
    expect(screen.getByTestId("story-markdown")).toHaveAttribute("data-refresh", "2");
  });
});

describe("StorySheet marks what changed since the story was last open", () => {
  const head = () => screen.getByTestId("chat-overlay-story-sheet-head");
  const marked = () =>
    [...document.querySelectorAll("[data-story-changed]")].map((el) => el.textContent);

  it("marks nothing on a first open, then each block that changed when it opens again", () => {
    const file = `marks-${key}.md`;
    const path = `/r/stories/${file}`;
    docs.set(path, ["Intro", "Step one", "Step two"]);
    act(() => warmScopes.activate("o:team-a"));
    const first = render(sheetIn("o:team-a", story(file)));
    expect(marked()).toEqual([]);
    expect(head()).not.toHaveTextContent("highlighted");
    first.unmount();

    docs.set(path, ["Intro", "Step one, now longer", "Step two", "Step three"]);
    const second = render(sheetIn("o:team-a", story(file)));
    expect(marked()).toEqual(["Step one, now longer", "Step three"]);
    expect(head()).toHaveTextContent("highlighted: changed since you last opened it");
    second.unmount();

    render(sheetIn("o:team-a", story(file)));
    expect(marked()).toEqual([]);
    expect(head()).not.toHaveTextContent("highlighted");
  });

  it("marks a change that lands while it is open, against what it opened on", () => {
    const file = `live-${key}.md`;
    const path = `/r/stories/${file}`;
    docs.set(path, ["Intro"]);
    act(() => warmScopes.activate("o:team-a"));
    render(sheetIn("o:team-a", story(file))).unmount();
    render(sheetIn("o:team-a", story(file)));
    expect(marked()).toEqual([]);
    docs.set(path, ["Intro", "Added"]);
    change(path);
    expect(marked()).toEqual(["Added"]);
    expect(head()).toHaveTextContent("highlighted");
  });

  it("a hidden warm team's sheet marks nothing seen", () => {
    const file = `unseen-${key}.md`;
    const path = `/r/stories/${file}`;
    docs.set(path, ["Intro"]);
    act(() => warmScopes.activate("o:team-a"));
    render(sheetIn("o:team-a", story(file))).unmount();
    docs.set(path, ["Intro", "New"]);
    act(() => {
      warmScopes.activate("o:team-a");
      warmScopes.activate("o:team-b");
    });
    render(sheetIn("o:team-a", story(file))).unmount();
    act(() => warmScopes.activate("o:team-a"));
    render(sheetIn("o:team-a", story(file)));
    expect(marked()).toEqual(["New"]);
  });
});

describe("StorySheet names", () => {
  it("an epic with no id is named by its title, and a story with no file says so", () => {
    act(() => warmScopes.activate("o:team-a"));
    const epic = story(`epic-${key}.md`, "o:team-a", {
      kind: "epic",
      storyId: undefined,
      storyTitle: "Pre-beta fixes",
      epicDocPath: `/r/epics/pre-beta-${key}/README.md`,
    });
    const { unmount } = render(sheetIn("o:team-a", epic));
    expect(screen.getByTestId("chat-overlay-story-sheet")).toHaveAccessibleName(
      "Epic Pre-beta fixes",
    );
    unmount();
    render(sheetIn("o:team-a", story(`none-${key}.md`, "o:team-a", { storyFilePath: undefined })));
    expect(screen.getByText("This story has no file.")).toBeInTheDocument();
  });
});

describe("StorySheet commits", () => {
  it("settles after the viewer commits: its commit callback is stable across renders", () => {
    // A render takes time: each read of the clock is a millisecond later (for a hundred
    // reads, so a loop ends and shows in the count instead of hanging the run).
    let t = Date.UTC(2026, 0, 1);
    let reads = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (reads++ < 100 ? ++t : t));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      act(() => warmScopes.activate("o:team-a"));
      render(sheetIn("o:team-a", story(`loop-${key}.md`)));
      expect(viewerRenders.n).toBeLessThanOrEqual(3);
      const settled = viewerRenders.n;
      change(`/r/stories/loop-${key}.md`);
      expect(viewerRenders.n - settled).toBeLessThanOrEqual(3);
    } finally {
      clock.mockRestore();
      errors.mockRestore();
    }
  });
});
