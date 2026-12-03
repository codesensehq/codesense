// SPDX-License-Identifier: MIT
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { scan } = vi.hoisted(() => ({ scan: vi.fn() }));
vi.mock("@/tauri/commands", async () => ({
  ...(await vi.importActual<typeof import("@/tauri/commands")>("@/tauri/commands")),
  scanPipelineTree: scan,
}));
// Pass-through spy: shows which waiters the hook still holds.
vi.mock("./content-scan-queue", async () => {
  const actual =
    await vi.importActual<typeof import("./content-scan-queue")>("./content-scan-queue");
  return { ...actual, requestContentScan: vi.fn(actual.requestContentScan) };
});
import { requestContentScan, SCAN_STALL_MS } from "./content-scan-queue";
import { usePipelineTree } from "./use-pipeline-tree";
import type { DerivedPipelineTree } from "./types";
import { useConfigStore } from "@/shared/stores/config-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { seedFileRefresh } from "@/shared/stores/__test-utils__/seed-file-refresh";
import { buildTree } from "./test-fixtures/derived-tree";
const flush = async () => {
  for (let i = 0; i < 25; i++) await Promise.resolve();
};
const pending: Array<(tree: ReturnType<typeof buildTree>) => void> = [];
/** Partial senders of the streaming reads in flight, oldest first. */
const partials: Array<(tree: DerivedPipelineTree) => void> = [];
const streamingRead = (...args: unknown[]) =>
  new Promise((finish) => {
    pending.push(finish);
    partials.push(args[7] as (tree: DerivedPipelineTree) => void);
  });
const partialTree = (filesSeen: number): DerivedPipelineTree => ({
  ...buildTree(""),
  progress: { filesSeen, filesPending: 1, dirsPending: 0, stopped: false },
});
const STALLED = "Reading team context timed out. Retry when the scan finishes.";
const liveWaiters = () =>
  vi.mocked(requestContentScan).mock.calls.filter(([, options]) => !options?.signal?.aborted)
    .length;
const actualQueue =
  await vi.importActual<typeof import("./content-scan-queue")>("./content-scan-queue");
beforeEach(() => {
  partials.splice(0);
  vi.mocked(requestContentScan).mockReset();
  vi.mocked(requestContentScan).mockImplementation(actualQueue.requestContentScan);
  vi.useFakeTimers();
  scan.mockReset();
  seedFileRefresh();
  useConfigStore.setState({ initialized: true, repos: [] });
  useViewerStore.setState({ stateLoaded: true, scopeRecoveryComplete: true });
  useOrgStore.setState({
    stateLoaded: true,
    workspaceRepos: {},
    orgs: [
      {
        slug: "acme",
        display_name: "Acme",
        org_root: "/ctx",
        created_at: "",
        remote_url: null,
        config_flags: {},
        people: [],
        teams: [
          { name: "A", source_repos: [] },
          { name: "B", source_repos: [] },
        ],
      },
    ],
  });
});
afterEach(async () => {
  cleanup();
  pending.splice(0).forEach((finish) => finish(buildTree("")));
  await flush();
  await act(async () => {
    await vi.runAllTimersAsync();
  });
  vi.useRealTimers();
});
describe("content scan lifecycle", () => {
  it("joins Retries to the running scan and adds at most one follow-up for watcher bumps", async () => {
    scan.mockImplementation(streamingRead);
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        result.current.refetch();
        vi.advanceTimersByTime(150);
        await flush();
      });
    }
    expect(scan).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 30; i++) {
      await act(async () => {
        useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
        vi.advanceTimersByTime(33);
        await flush();
      });
    }
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        result.current.refetch();
        vi.advanceTimersByTime(150);
        await flush();
      });
    }
    expect(scan).toHaveBeenCalledTimes(1);
    // One waiter on the running scan and one on the queued follow-up.
    expect(liveWaiters()).toBe(2);
    await act(async () => {
      pending.shift()!(buildTree("first"));
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(2);
    await act(async () => {
      pending.shift()!(buildTree("latest"));
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(2);
    expect(result.current.tree?.dirName).toBe("latest");
    expect(result.current.error).toBeNull();
  });
  it("stalls 15 s after the last partial without an error, and still commits the final tree", async () => {
    scan.mockImplementation(streamingRead);
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    const shown = partialTree(5);
    await act(async () => {
      vi.advanceTimersByTime(4_000);
      partials[0](shown);
      await flush();
    });
    expect(result.current.partialTree).toBe(shown);
    expect(result.current.loading).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(SCAN_STALL_MS - 1);
      await flush();
    });
    expect(result.current.stalled).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(1);
      await flush();
    });
    expect(result.current.stalled).toBe(true);
    // A partial is showing: nothing new renders.
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(async () => {
      pending.shift()!(buildTree("final"));
      await flush();
    });
    expect(result.current.tree?.dirName).toBe("final");
    expect(result.current).toMatchObject({ loading: false, stalled: false, partialTree: null });
    expect(scan).toHaveBeenCalledTimes(1);
  });
  it("loads at once when a Retry continues a stopped tree, before the new scan's first partial", async () => {
    scan.mockImplementation(streamingRead);
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    const stopped = {
      ...partialTree(3),
      progress: { filesSeen: 3, filesPending: 1, dirsPending: 0, stopped: true },
    };
    await act(async () => {
      pending.shift()!(stopped);
      await flush();
    });
    expect(result.current).toMatchObject({ loading: false, stopped: true, partialTree: stopped });
    await act(async () => {
      result.current.refetch();
      await flush();
    });
    expect(result.current.loading).toBe(true);
    expect(result.current.partialTree).toBe(stopped);
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      pending.shift()!(buildTree("final"));
      await flush();
    });
    expect(result.current).toMatchObject({ loading: false, stopped: false, partialTree: null });
  });
  it("keeps a watcher bump's running scan streaming until the follow-up starts", async () => {
    scan.mockImplementation(streamingRead);
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      partials[0](partialTree(1));
      useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(1);
    for (const filesSeen of [2, 3]) {
      const shown = partialTree(filesSeen);
      await act(async () => {
        partials[0](shown);
        await flush();
      });
      expect(result.current.partialTree).toBe(shown);
    }
    // The running scan hit its limit; the follow-up's partials take over once it starts.
    const stopped = {
      ...partialTree(3),
      progress: { filesSeen: 3, filesPending: 1, dirsPending: 0, stopped: true },
    };
    await act(async () => {
      pending.shift()!(stopped);
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(2);
    expect(result.current.partialTree).toBe(stopped);
    const next = partialTree(4);
    await act(async () => {
      partials[1](next);
      await flush();
    });
    expect(result.current.partialTree).toBe(next);
    expect(liveWaiters()).toBe(1);
  });
  it("commits the running scan's complete tree behind a watcher bump, then the follow-up's", async () => {
    scan.mockImplementation(streamingRead);
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      pending.shift()!(buildTree("first"));
      await flush();
    });
    expect(result.current.tree?.dirName).toBe("first");
    // Behind a complete tree the follow-up's partials are ignored.
    await act(async () => {
      partials[1](partialTree(1));
      await flush();
    });
    expect(result.current.partialTree).toBeNull();
    await act(async () => {
      pending.shift()!(buildTree("second"));
      await flush();
    });
    expect(result.current.tree?.dirName).toBe("second");
  });
  it("fires one stall across a watcher bump's move, and leaves no timer once settled", async () => {
    const stalls: boolean[] = [];
    vi.mocked(requestContentScan).mockImplementation((args, options) =>
      actualQueue.requestContentScan(args, {
        ...options,
        onStall: (stalled) => {
          stalls.push(stalled);
          options?.onStall?.(stalled);
        },
      }),
    );
    scan.mockImplementation(streamingRead);
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      partials[0](partialTree(1));
      vi.advanceTimersByTime(5_000);
      useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    // 15 s after the running scan's last partial, counted once.
    await act(async () => {
      vi.advanceTimersByTime(SCAN_STALL_MS - 5_150 - 1);
      await flush();
    });
    expect(result.current.stalled).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(1);
      await flush();
    });
    expect(result.current.stalled).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(SCAN_STALL_MS);
      await flush();
    });
    expect(stalls).toEqual([true]);
    await act(async () => {
      pending.shift()!(buildTree("first"));
      await flush();
    });
    expect(result.current.stalled).toBe(false);
    await act(async () => {
      pending.shift()!(buildTree("second"));
      await flush();
    });
    expect(result.current.tree?.dirName).toBe("second");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("rejoins the running scan on a Retry while a follow-up is queued, so its stall counts from the Retry", async () => {
    scan.mockImplementation(streamingRead);
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      partials[0](partialTree(1));
      useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(SCAN_STALL_MS);
      await flush();
    });
    expect(result.current.stalled).toBe(true);
    await act(async () => {
      result.current.refetch();
      await flush();
    });
    expect(result.current.stalled).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(SCAN_STALL_MS - 1);
      await flush();
    });
    expect(result.current.stalled).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(1);
      await flush();
    });
    expect(result.current.stalled).toBe(true);
    expect(scan).toHaveBeenCalledTimes(1);
    // The queued follow-up still runs once the running scan ends.
    await act(async () => {
      pending.shift()!(buildTree("first"));
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ stalled: false, tree: { dirName: "first" } });
  });
  it("shows today's timeout frame on a stall with nothing to show, and a Retry clears it until 15 s after its join", async () => {
    scan.mockImplementation(streamingRead);
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(SCAN_STALL_MS);
      await flush();
    });
    expect(result.current).toMatchObject({ tree: null, loading: false, error: STALLED });
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        result.current.refetch();
        await flush();
      });
      expect(result.current.stalled).toBe(false);
      expect(result.current.error).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(150);
        await flush();
      });
    }
    expect(liveWaiters()).toBe(1);
    await act(async () => {
      vi.advanceTimersByTime(SCAN_STALL_MS - 1);
      await flush();
    });
    expect(result.current.error).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(1);
      await flush();
    });
    expect(result.current.error).toBe(STALLED);
    expect(scan).toHaveBeenCalledTimes(1);
  });
  it("shows the running scan's latest partial at once when a remount joins it", async () => {
    scan.mockImplementation(streamingRead);
    const first = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    const shown = partialTree(7);
    await act(async () => {
      partials[0](shown);
      await flush();
    });
    first.unmount();
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(result.current.partialTree).toBe(shown);
  });
  it("drops a late partial and a late final tree after unmount", async () => {
    scan.mockImplementation(streamingRead);
    const { result, unmount } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    const before = result.current;
    unmount();
    await act(async () => {
      partials[0](partialTree(1));
      pending.shift()!(buildTree("late"));
      await flush();
    });
    expect(result.current).toBe(before);
    expect(liveWaiters()).toBe(0);
  });
  it("bounds hydration, ignores late completion and restarts waiting only on retry", async () => {
    useConfigStore.setState({ initialized: false });
    scan.mockResolvedValue(buildTree(""));
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(10000);
      await flush();
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toContain("timed out");
    await act(async () => {
      useConfigStore.setState({ initialized: true });
      await flush();
    });
    expect(result.current.error).toContain("timed out");
    expect(scan).not.toHaveBeenCalled();
    await act(async () => {
      result.current.refetch();
      await flush();
    });
    expect(result.current.loading).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(result.current.tree).not.toBeNull();
  });
  it("publishes a healthy delayed read while watcher events continue", async () => {
    scan.mockImplementation(
      () => new Promise((finish) => setTimeout(() => finish(buildTree("healthy")), 500)),
    );
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    for (let i = 0; i < 100; i++)
      await act(async () => {
        useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
        vi.advanceTimersByTime(33);
        await flush();
      });
    expect(result.current.tree?.dirName).toBe("healthy");
    expect(result.current.error).toBeNull();
  });
  it("pauses hidden consumers and coalesces their refreshes when visible again", async () => {
    scan.mockResolvedValue(buildTree("fresh"));
    const { result, rerender } = renderHook(
      ({ enabled }) => usePipelineTree("team:acme:A", "", undefined, enabled),
      { initialProps: { enabled: false } },
    );
    for (let i = 0; i < 30; i++)
      await act(async () => {
        useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
        vi.advanceTimersByTime(100);
        await flush();
      });
    expect(scan).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(1);
    expect(result.current.tree?.dirName).toBe("fresh");
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await flush();
    });
    await act(async () => {
      useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
      vi.advanceTimersByTime(500);
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(2);
  });
  it("recovers superseded consumers after three scopes contend for one root", async () => {
    scan.mockImplementationOnce(() => new Promise((finish) => pending.push(finish)));
    scan.mockImplementation(async (_root, _pipeline, scope) => buildTree(scope || "root"));
    const first = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    const second = renderHook(() => usePipelineTree("team:acme:A", "docs"));
    const third = renderHook(() => usePipelineTree("team:acme:A", "plans"));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.splice(0).forEach((finish) => finish(buildTree("root")));
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(first.result.current.tree?.dirName).toBe("root");
    expect(second.result.current.tree?.dirName).toBe("docs");
    expect(third.result.current.tree?.dirName).toBe("plans");
    expect(second.result.current.error).toBeNull();
    expect(scan).toHaveBeenCalledTimes(3);
  });
  it("keeps watcher refreshes live after a failed running read and successful queued recovery", async () => {
    let fail!: (error: Error) => void;
    scan.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    scan.mockResolvedValue(buildTree("recovered"));
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    await act(async () => {
      fail(new Error("temporary read failure"));
      await flush();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.tree?.dirName).toBe("recovered");
    expect(scan).toHaveBeenCalledTimes(2);
    await act(async () => {
      useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
      await flush();
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(scan).toHaveBeenCalledTimes(3);
  });
  it("rejects partial directory-read failures", async () => {
    scan.mockResolvedValue(
      buildTree("", {
        subEpics: [
          buildTree("unreadable", { orderError: "Failed to read directory: permission denied" }),
        ],
      }),
    );
    const { result } = renderHook(() => usePipelineTree("team:acme:A", ""));
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(result.current.error).toContain("permission denied");
    expect(result.current.tree).toBeNull();
  });
  it("keeps continuous events from starving an idle reader", async () => {
    scan.mockResolvedValue(buildTree(""));
    renderHook(() => usePipelineTree("team:acme:A", ""));
    for (let i = 0; i < 62; i++)
      await act(async () => {
        useFileRefreshStore.getState().bumpFileRefresh("team:acme:A", undefined, true);
        vi.advanceTimersByTime(33);
        await flush();
      });
    expect(scan).toHaveBeenCalledTimes(1);
  });
  it("never publishes a previous team's delayed tree in the newly selected team", async () => {
    scan.mockImplementationOnce(() => new Promise((finish) => pending.push(finish)));
    scan.mockResolvedValue(buildTree("B"));
    const { result, rerender } = renderHook(({ identity }) => usePipelineTree(identity, ""), {
      initialProps: { identity: "team:acme:A" },
    });
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    rerender({ identity: "team:acme:B" });
    expect(result.current.tree).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(150);
      await flush();
    });
    expect(result.current.tree?.dirName).toBe("B");
    await act(async () => {
      pending.splice(0).forEach((finish) => finish(buildTree("A")));
      await flush();
    });
    expect(result.current.tree?.dirName).toBe("B");
  });
});
