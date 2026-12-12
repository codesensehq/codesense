// SPDX-License-Identifier: MIT
/**
 * The empty workspace cell's opens, through the real tile open: the cell shows only while the
 * team has no tile tree, so Show agents and Open story page seed the first tile from none.
 */
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";
import { installTerminalLayoutHarness } from "@/test/terminal-layout-harness";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));
vi.mock("@/features/story-launch/use-story-agent-launch", () => ({
  useStoryAgentLaunch: () => ({ agents: [], launch: () => {} }),
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { agentKeyOfHandle } from "@/features/viewer/lib/session-of-agent-key";
import { storyPageKey } from "@/features/viewer/lib/story-workspace";
import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useOrgStore } from "@/shared/stores/org-store";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import type { SessionListRow } from "@/tauri/commands";

import { EmptyWorkspaceCell } from "./empty-workspace-cell";

installTerminalLayoutHarness();

const TEAM = "acme:delivery";
const STORY = "DEMO-7";
const LEAD = "_worker/acme/delivery/lead";
const HELPER = "_worker/acme/design/helper";
const row = (handle: string, story: string) =>
  ({
    handle,
    sessionId: handle,
    story,
    state: "running",
    launchedBy: null,
  }) as unknown as SessionListRow;

/** Every key open in the team's tiles, by cell, in tab order. */
const openKeys = () => {
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
  return leafWorkspaceIds(selectForegroundTileRoot(useViewerStore.getState(), TEAM)).flatMap(
    (cell) => tabsOf(cells, cell).keys,
  );
};

const commits: string[] = [];
function mount() {
  render(
    <Profiler id="cell" onRender={(id) => commits.push(id)}>
      <EmptyWorkspaceCell teamKey={TEAM} storyId={STORY} storyFilePath="/stories/DEMO-7.md" />
    </Profiler>,
  );
  commits.length = 0;
}

beforeEach(async () => {
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
  useViewerStore.setState({
    workspaces: { [TEAM]: [] },
    activeWorkspace: {},
    foregroundLayout: {},
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "delivery" });
  useTileCellTabs.setState({ byTeam: {} });
  resetTileKeysForTests();
  await readTileKeysFlag();
  act(() =>
    useInboxSessionsStore.setState({
      sessions: [row(LEAD, STORY), row(HELPER, STORY), row("_worker/acme/delivery/x", "DEMO-8")],
    }),
  );
});

describe("the empty workspace cell opens from no tile tree", () => {
  it("Show agents (N) opens this story's agent tiles, other teams' included, and nothing else", async () => {
    expect(selectForegroundTileRoot(useViewerStore.getState(), TEAM)).toBeNull();
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Show agents (2)" }));
    await waitFor(() => expect(openKeys()).toHaveLength(2));
    expect(openKeys()).toEqual([agentKeyOfHandle(LEAD), agentKeyOfHandle(HELPER)]);
    // The open re-renders the tiles, never the cell.
    expect(commits).toHaveLength(0);
  });

  it("Open story page opens the story page tile", async () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Open story page" }));
    await waitFor(() => expect(openKeys()).toEqual([storyPageKey(STORY)]));
    expect(commits).toHaveLength(0);
  });
});
