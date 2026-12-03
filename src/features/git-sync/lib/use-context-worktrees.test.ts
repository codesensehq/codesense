// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWorktreeRosterStore } from "@/features/viewer/stores/worktree-roster-store";
import type { ContextWorktreeInfo } from "@/tauri/commands";
import type { PublishSet } from "./types";
import { useContextSourceOptions } from "./use-context-worktrees";

// The source menu's per-worktree counts, read through the real roster store with a
// `getPublishSet` that answers only when the test says so.

const cmd = vi.hoisted(() => ({ getPublishSet: vi.fn(), listManagedWorktrees: vi.fn() }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  ...cmd,
}));

const TEAM = "acme:team";
const row = (id: string, path = `/wt/${id}`): ContextWorktreeInfo =>
  ({
    kind: "context",
    id,
    name: id,
    orgSlug: "acme",
    team: "team",
    path,
    branch: `ctx/${id}`,
    liveCliSession: false,
  }) as ContextWorktreeInfo;

type Read = { id: string; done: boolean; answer: (count: number) => Promise<void> };
/** Every `getPublishSet` call, in order, and the most that were unanswered at once. */
let reads: Read[];
let peak: number;
const pending = () => reads.filter((r) => !r.done);
const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const answerAll = async (count: number) => {
  while (pending().length > 0) for (const read of pending()) await read.answer(count);
};
const setVisible = (visible: boolean) =>
  act(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (visible ? "visible" : "hidden"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });

beforeEach(() => {
  vi.useFakeTimers();
  reads = [];
  peak = 0;
  useWorktreeRosterStore.setState({ rows: ["a", "b", "c", "d", "e"].map((id) => row(id)) });
  // The roster's own reload answers with the same worktrees in a new array.
  cmd.listManagedWorktrees.mockReset().mockImplementation(async () => ({
    rows: [...(useWorktreeRosterStore.getState().rows ?? [])],
    reaped: 0,
  }));
  cmd.getPublishSet.mockReset().mockImplementation(
    (_root, _paths, _pr, _commit, _prefix, id: string) =>
      new Promise<PublishSet>((resolve) => {
        const read: Read = {
          id,
          done: false,
          answer: (count) =>
            act(async () => {
              read.done = true;
              resolve({ general: { files: [], count }, buckets: [] } as PublishSet);
            }),
        };
        reads.push(read);
        peak = Math.max(peak, pending().length);
      }),
  );
});
afterEach(async () => {
  await setVisible(true);
  vi.useRealTimers();
  useWorktreeRosterStore.setState({ rows: null, error: null });
});

const mount = (open = true) =>
  renderHook(({ open }) => useContextSourceOptions(TEAM, "/org", "team/content", open), {
    initialProps: { open },
  });

it("reads at most two worktrees at once and shows every count", async () => {
  const { result } = mount();
  await flush();
  expect(reads.map((r) => r.id)).toEqual(["a", "b"]);
  await reads[0].answer(1);
  expect(reads.map((r) => r.id)).toEqual(["a", "b", "c"]);
  await answerAll(4);
  expect(reads.map((r) => r.id)).toEqual(["a", "b", "c", "d", "e"]);
  expect(peak).toBe(2);
  expect(result.current.sources.map((s) => s.count)).toEqual([1, 4, 4, 4, 4]);
});

it("a roster reload that keeps every id and path starts no read", async () => {
  mount();
  await flush();
  await answerAll(1);
  const settled = reads.length;
  act(() =>
    useWorktreeRosterStore.setState({
      rows: ["a", "b", "c", "d", "e"].map((id) => ({ ...row(id), branch: `ctx/${id}-switched` })),
    }),
  );
  await flush();
  expect(reads).toHaveLength(settled);

  // A worktree that moved is read again.
  act(() =>
    useWorktreeRosterStore.setState({
      rows: ["a", "b", "c", "d"].map((id) => row(id)).concat(row("e", "/elsewhere/e")),
    }),
  );
  await flush();
  expect(reads.length).toBeGreaterThan(settled);
});

it("a closed menu or a hidden window starts no read", async () => {
  const { rerender } = mount(false);
  await flush();
  act(() => useWorktreeRosterStore.setState({ rows: [row("a"), row("z")] }));
  await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
  expect(reads).toHaveLength(0);
  expect(cmd.listManagedWorktrees).not.toHaveBeenCalled();

  await setVisible(false);
  rerender({ open: true });
  await flush();
  expect(reads).toHaveLength(0);
  await setVisible(true);
  await flush();
  expect(reads.map((r) => r.id)).toEqual(["a", "z"]);
});

it("a superseded read that answers late never overwrites a newer count", async () => {
  useWorktreeRosterStore.setState({ rows: [row("a")] });
  const { result } = mount();
  await flush();
  const stale = reads[0];
  // The worktree moved: a newer read of it starts and answers first.
  act(() => useWorktreeRosterStore.setState({ rows: [row("a", "/moved/a")] }));
  await flush();
  const fresh = reads.find((r) => r !== stale)!;
  await fresh.answer(7);
  await stale.answer(3);
  expect(result.current.sources[0]?.count).toBe(7);
});

it("re-reads the worktree counts every 60 s while the menu is open and the window visible", async () => {
  useWorktreeRosterStore.setState({ rows: [row("a")] });
  const { result, rerender } = mount();
  await flush();
  await answerAll(1);
  await act(() => vi.advanceTimersByTimeAsync(59_000));
  expect(reads).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(reads).toHaveLength(2);
  await answerAll(4);
  expect(result.current.sources[0]?.count).toBe(4);

  await setVisible(false);
  await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
  expect(reads).toHaveLength(2);
  await setVisible(true);
  await flush();
  await answerAll(4);
  const shown = reads.length;
  rerender({ open: false });
  await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
  expect(reads).toHaveLength(shown);
});
