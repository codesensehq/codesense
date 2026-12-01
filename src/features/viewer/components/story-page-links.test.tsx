// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StoryWorktreeRow } from "@/features/git-sync/lib/use-story-worktrees";

const worktrees = vi.hoisted(() => ({ rows: [] as unknown[] }));
const acts = vi.hoisted(() => ({ open: vi.fn(() => true), goTo: vi.fn(async () => true) }));

vi.mock("@/features/git-sync/lib/use-story-worktrees", async (orig) => ({
  ...(await orig<typeof import("@/features/git-sync/lib/use-story-worktrees")>()),
  useStoryWorktrees: () => ({ rows: worktrees.rows, stale: false, error: null }),
}));
vi.mock("@/features/inbox/actions", () => ({ goToSession: acts.goTo }));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (orig) => ({
  ...(await orig<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("../lib/tile-key-actions", () => ({ openKeyInTiles: acts.open }));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";

import { sampleDayRows } from "../lib/story-workspace.test-util";
import { StoryPageLinks } from "./story-page-links";

const TEAM = "acme:delivery";
const wt = (count: number): StoryWorktreeRow => ({
  key: "context:wt-431",
  kind: "context",
  branch: "ctx/431",
  path: "/ctx/431",
  machine: null,
  state: null,
  count,
  error: null,
});

const onView = vi.fn();
const links = (merged = false, storyId = "431") =>
  render(
    <StoryPageLinks
      teamKey={TEAM}
      storyId={storyId}
      merged={merged}
      view="overview"
      onView={onView}
      tasks={{ done: 6, total: 14 }}
    />,
  );

beforeEach(() => {
  vi.clearAllMocks();
  worktrees.rows = [];
  useInboxSessionsStore.setState({ sessions: sampleDayRows() });
});

describe("StoryPageLinks", () => {
  it("reads Overview · Tasks before its links, Overview selected and Tasks with its count", () => {
    links();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Overview", "Tasks 6/14"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[1].getAttribute("aria-selected")).toBe("false");
    fireEvent.click(tabs[1]);
    expect(onView).toHaveBeenCalledWith("tasks");
  });

  it("a Diff link with changes opens the Diff tile", () => {
    worktrees.rows = [wt(3)];
    links();
    const diff = screen.getByTestId("story-link-diff");
    expect(diff.textContent).toBe("Diff · 3");
    expect(diff.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(diff);
    expect(acts.open).toHaveBeenCalledWith(TEAM, "diff:context:wt-431");
  });

  it("dims the Diff link with no changes and with no worktree, as the header does", () => {
    worktrees.rows = [wt(0)];
    const { unmount } = links();
    expect(screen.getByTestId("story-link-diff").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("story-link-diff"));
    unmount();
    worktrees.rows = [];
    links();
    expect(screen.getByTestId("story-link-diff").textContent).toBe("No worktree yet");
    expect(screen.getByTestId("story-link-diff").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByTestId("story-link-diff"));
    expect(acts.open).not.toHaveBeenCalled();
  });

  it("the Diff link reads merged once the story merges", () => {
    worktrees.rows = [wt(0)];
    links(true);
    expect(screen.getByTestId("story-link-diff").textContent).toBe("Diff · merged");
  });

  it("Story lead shows the lead's tile", () => {
    links();
    fireEvent.click(screen.getByRole("button", { name: "Story lead" }));
    expect(acts.open).toHaveBeenCalledWith(TEAM, "agent:acme:delivery/story-431");
  });

  it("with no story lead the link is absent and the crumb reads no story lead", () => {
    links(false, "999");
    expect(screen.queryByRole("button", { name: "Story lead" })).toBeNull();
    expect(screen.getByTestId("story-link-no-lead").textContent).toBe("no story lead");
  });
});
