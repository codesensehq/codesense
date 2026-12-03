// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWorktreeRosterStore } from "@/features/viewer/stores/worktree-roster-store";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { ContextRepoStatus, ContextWorktreeInfo } from "@/tauri/commands";
import { CONTEXT_GIT_MOVED_EVENT, CONTEXT_REPO_STATUS_CHANGED_EVENT } from "@/tauri/events";
import { resetContextGitStoreForTests } from "../store/use-context-git-store";
import { useContextGitSource } from "./use-context-git-source";

// When the context repo's status is read: on its events, and on a timer only where no event
// covers the source (a selected context worktree) or while a sync is under way.

const cmd = vi.hoisted(() => ({
  getPublishSet: vi.fn(),
  contextRepoStatus: vi.fn(),
  listManagedWorktrees: vi.fn(),
}));
const handlers = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
const screen = vi.hoisted(() => ({ visible: true }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...cmd,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (event: { payload: unknown }) => void) => {
    handlers.set(event, handler);
    return Promise.resolve(() => handlers.delete(event));
  }),
}));
vi.mock("./use-org-root", () => ({ useOrgRoot: () => "/clone" }));
vi.mock("./scope-publish-set", async (original) => ({
  ...(await original<typeof import("./scope-publish-set")>()),
  useTeamContentPrefix: () => "team/content",
}));
vi.mock("@/shared/hooks/use-window-focused", () => ({ useWindowVisible: () => screen.visible }));

const TEAM = "acme/context:team";
const NAV = "/clone/team/content";
const row = (id: string): ContextWorktreeInfo =>
  ({
    kind: "context",
    id,
    name: id,
    orgSlug: "acme/context",
    team: "team",
    path: `/${id}`,
  }) as ContextWorktreeInfo;
let syncState: ContextRepoStatus["sync"]["state"];
const status = (id?: string): ContextRepoStatus => ({
  branch: id ?? "main",
  headSha: "1234567",
  ahead: 0,
  behind: 0,
  hasUpstream: true,
  upstream: "main",
  remoteProvider: null,
  conflicts: [],
  sync: { state: syncState, lastSyncedAt: null },
  ...(id
    ? { worktree: { id, name: id, path: `/${id}`, mergeBase: "1234567", uncommittedPaths: [] } }
    : {}),
});
/** Status reads of the selected source: the worktree's when one is chosen, else the clone's. */
const reads = (worktree?: string) =>
  cmd.contextRepoStatus.mock.calls.filter(([, id]) => id === worktree).length;
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const emit = (event: string, payload: unknown = null) =>
  act(() => handlers.get(event)?.({ payload }));

beforeEach(() => {
  vi.useFakeTimers();
  handlers.clear();
  screen.visible = true;
  syncState = "ok";
  resetContextGitStoreForTests();
  useViewerStore.setState({ navLens: {}, navCollapsed: {} });
  useWorktreeRosterStore.setState({ rows: [row("cw_a")], error: null });
  cmd.contextRepoStatus.mockReset().mockImplementation((_root, id) => Promise.resolve(status(id)));
  cmd.listManagedWorktrees.mockReset().mockResolvedValue({ rows: [row("cw_a")], reaped: 0 });
  cmd.getPublishSet
    .mockReset()
    .mockResolvedValue({ general: { files: [], count: 0 }, buckets: [] });
});
afterEach(() => vi.useRealTimers());

it("with the clone selected and idle, only its events read the status", async () => {
  renderHook(() => useContextGitSource(TEAM, NAV, true));
  await wait(0);
  expect(reads()).toBe(1);
  await wait(10 * 60_000);
  expect(reads()).toBe(1);

  act(() => useFileRefreshStore.getState().bumpFileRefresh(NAV));
  await wait(2_000);
  expect(reads()).toBe(2);
  await emit(CONTEXT_GIT_MOVED_EVENT, { repoPath: "/clone", kinds: ["head"] });
  await wait(0);
  expect(reads()).toBe(3);
  act(() => void window.dispatchEvent(new Event("online")));
  await wait(2_000);
  expect(reads()).toBe(4);
  act(() => void window.dispatchEvent(new Event("offline")));
  await wait(2_000);
  expect(reads()).toBe(5);
  await emit(CONTEXT_REPO_STATUS_CHANGED_EVENT);
  await wait(2_000);
  expect(reads()).toBe(6);
  await wait(10 * 60_000);
  expect(reads()).toBe(6);
});

it("with a context worktree selected, reads once a minute while visible and never while hidden", async () => {
  useViewerStore.getState().setNavLens(TEAM, { source: { kind: "worktree", id: "cw_a" } });
  const { rerender } = renderHook(() => useContextGitSource(TEAM, NAV, true));
  await wait(0);
  const first = reads("cw_a");
  expect(first).toBe(1);
  await wait(3 * 60_000 + 2_000);
  expect(reads("cw_a")).toBe(first + 3);

  screen.visible = false;
  rerender();
  await wait(10 * 60_000);
  expect(reads("cw_a")).toBe(first + 3);
});

it("while a sync is under way, the 30 s poll runs as before", async () => {
  syncState = "syncing";
  renderHook(() => useContextGitSource(TEAM, NAV, true));
  await wait(0);
  expect(reads()).toBe(1);
  await wait(2 * 30_000 + 2_000);
  expect(reads()).toBe(3);
});

it("a selected worktree whose branch changes stays selected and keeps its status", async () => {
  useViewerStore.getState().setNavLens(TEAM, { source: { kind: "worktree", id: "cw_a" } });
  renderHook(() => useContextGitSource(TEAM, NAV, true));
  await wait(0);
  expect(reads("cw_a")).toBe(1);

  act(() =>
    useWorktreeRosterStore.setState({ rows: [{ ...row("cw_a"), branch: "ctx/switched" }] }),
  );
  await wait(2_000);
  expect(useViewerStore.getState().navLens[TEAM]?.source).toEqual({ kind: "worktree", id: "cw_a" });
  expect(reads("cw_a")).toBe(1);
  expect(cmd.listManagedWorktrees).not.toHaveBeenCalled();
});
