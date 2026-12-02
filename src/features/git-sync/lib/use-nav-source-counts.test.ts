// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { CONTEXT_GIT_MOVED_EVENT, type ContextGitMovedPayload } from "@/tauri/events";
import { useNavSourceCounts } from "./use-nav-source-counts";

// The source menu's clone and Private counts, kept live through the real file-refresh key and
// the real `context-git-moved` listener while the menu is open.

const cmd = vi.hoisted(() => ({ getPublishSet: vi.fn(), listScratchSpace: vi.fn() }));
const invoke = vi.hoisted(() => vi.fn());
const handlers = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, handler: (event: { payload: unknown }) => void) => {
    handlers.set(event, handler);
    return Promise.resolve(() => handlers.delete(event));
  }),
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...cmd,
}));
vi.mock("./use-org-root", () => ({ useOrgRoot: () => "/clone" }));
vi.mock("./scope-publish-set", async (original) => ({
  ...(await original<typeof import("./scope-publish-set")>()),
  useTeamContentPrefix: () => "team/content",
}));

const TEAM = "acme:team";
const NAV = "/clone/team/content";
let clone: number;
let uncommitted: number;
const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const settle = () => act(() => vi.advanceTimersByTimeAsync(2_000));
const moved = (repoPath: string) =>
  act(() =>
    handlers.get(CONTEXT_GIT_MOVED_EVENT)?.({
      payload: { repoPath, kinds: ["index"] } satisfies ContextGitMovedPayload,
    }),
  );

beforeEach(() => {
  vi.useFakeTimers();
  handlers.clear();
  invoke.mockReset();
  clone = 1;
  uncommitted = 1;
  cmd.getPublishSet
    .mockReset()
    .mockImplementation(async () => ({ general: { files: [], count: clone }, buckets: [] }));
  cmd.listScratchSpace.mockReset().mockImplementation(async () => ({
    management: { orgs: [{ org: "acme", tracked: true, uncommitted }] },
  }));
});
afterEach(() => vi.useRealTimers());

it("an edit with the menu open re-reads the clone and Private counts once", async () => {
  const { result } = renderHook(() => useNavSourceCounts(true, NAV, TEAM));
  await flush();
  expect(result.current).toMatchObject({ clone: 1, private: 1 });
  expect(cmd.getPublishSet).toHaveBeenCalledTimes(1);

  clone = 2;
  uncommitted = 3;
  act(() => {
    useFileRefreshStore.getState().bumpFileRefresh(NAV);
    useFileRefreshStore.getState().bumpFileRefresh(NAV);
  });
  await settle();
  expect(result.current).toMatchObject({ clone: 2, private: 3 });
  expect(cmd.getPublishSet).toHaveBeenCalledTimes(2);
  expect(cmd.listScratchSpace).toHaveBeenCalledTimes(2);
});

it("a stage or reverse-sync in the clone re-reads once; another repo's does not", async () => {
  const { result } = renderHook(() => useNavSourceCounts(true, NAV, TEAM));
  await flush();
  clone = 5;
  await moved("/elsewhere");
  await settle();
  expect(cmd.getPublishSet).toHaveBeenCalledTimes(1);
  await moved("/clone/");
  await flush();
  expect(result.current?.clone).toBe(5);
  expect(cmd.getPublishSet).toHaveBeenCalledTimes(2);
});

it("a closed menu reads nothing and Private is only listed, never written", async () => {
  renderHook(() => useNavSourceCounts(false, NAV, TEAM));
  await flush();
  act(() => useFileRefreshStore.getState().bumpFileRefresh(NAV));
  await moved("/clone");
  await settle();
  expect(cmd.getPublishSet).not.toHaveBeenCalled();
  expect(cmd.listScratchSpace).not.toHaveBeenCalled();

  renderHook(() => useNavSourceCounts(true, NAV, TEAM));
  await flush();
  await moved("/clone");
  await flush();
  // Every read went through the two listing commands; no other command ran.
  expect(cmd.listScratchSpace).toHaveBeenCalledWith("acme");
  expect(invoke).not.toHaveBeenCalled();
});
