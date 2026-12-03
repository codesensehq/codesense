// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@/test-utils";

import { PipelineStatusNav } from "./pipeline-status-nav";
import { buildTree } from "@/shared/lib/pipeline-graph/test-fixtures/derived-tree";
import { installTerminalLayoutHarness } from "@/test/terminal-layout-harness";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useWorktreeRosterStore } from "@/features/viewer/stores/worktree-roster-store";
import {
  resetContextGitStoreForTests,
  useContextGitStore,
} from "@/features/git-sync/store/use-context-git-store";
import type { ContextWorktreeInfo, ManagedWorktreeListing } from "@/tauri/commands";

// The nav's source menu, driven through the nav with the real roster store: opening it asks the
// roster for one reload, so a branch switched in a context worktree since the last listing shows.

const TEAM = "acme:platform";

const cmd = vi.hoisted(() => ({
  listManagedWorktrees: vi.fn(),
  getPublishSet: vi.fn(),
  listScratchSpace: vi.fn(),
}));
vi.mock("@/shared/lib/send-to-terminal", () => ({ sendTextToTerminal: vi.fn() }));
vi.mock("@/shared/lib/team-key", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/lib/team-key")>();
  return { ...actual, useActiveTeamKey: () => TEAM, getActiveTeamKey: () => TEAM };
});
vi.mock("@/tauri/commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/tauri/commands")>();
  return {
    ...actual,
    ...cmd,
    listDirectory: () => Promise.resolve([]),
    getTeamNavPins: () => Promise.resolve([]),
  };
});
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

installTerminalLayoutHarness();

const contextRow = (branch: string): ContextWorktreeInfo =>
  ({
    kind: "context",
    id: "cw_sprint",
    name: "Sprint",
    orgSlug: "acme",
    team: "platform",
    path: "/worktrees/sprint",
    branch,
    liveCliSession: false,
  }) as ContextWorktreeInfo;

beforeEach(() => {
  resetContextGitStoreForTests();
  useViewerStore.setState({ workspaces: {}, navLens: {}, openTabs: {}, activeTab: {} });
  useContextGitStore.getState().put(TEAM, {
    orgRoot: "/org",
    cloneRoot: "/org",
    changes: [],
    byPath: new Map(),
    status: null,
    loading: false,
    historyMoves: 0,
  });
  useWorktreeRosterStore.setState({ rows: [contextRow("ctx/old")], error: null });
  cmd.getPublishSet
    .mockReset()
    .mockResolvedValue({ general: { files: [], count: 0 }, buckets: [] });
  cmd.listScratchSpace.mockReset().mockResolvedValue({ management: null });
});
afterEach(() => useWorktreeRosterStore.setState({ rows: null, error: null }));

it("opening the source menu reloads the roster once and shows the branch now checked out", async () => {
  let answer!: (listing: ManagedWorktreeListing) => void;
  cmd.listManagedWorktrees
    .mockReset()
    .mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  render(
    <PipelineStatusNav
      tree={buildTree("root", { absoluteDirPath: "/ctx" })}
      repoPath="/ctx"
      rootPath="/ctx"
      selectedPath={null}
      onFileSelect={() => {}}
    />,
  );
  expect(cmd.listManagedWorktrees).not.toHaveBeenCalled();

  fireEvent.pointerDown(screen.getByTestId("left-nav-lens-button"), {
    button: 0,
    pointerType: "mouse",
  });
  const menu = screen.getByTestId("left-nav-lens-menu");
  expect(within(menu).getByText("ctx/old")).toBeInTheDocument();
  expect(cmd.listManagedWorktrees).toHaveBeenCalledTimes(1);

  await act(async () => answer({ rows: [contextRow("ctx/new")], reaped: 0 }));
  expect(within(menu).getByText("ctx/new")).toBeInTheDocument();
  expect(within(menu).queryByText("ctx/old")).toBeNull();
  expect(cmd.listManagedWorktrees).toHaveBeenCalledTimes(1);
});
