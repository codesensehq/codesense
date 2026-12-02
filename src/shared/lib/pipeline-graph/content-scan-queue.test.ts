// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { scanPipelineTree } = vi.hoisted(() => ({ scanPipelineTree: vi.fn() }));
vi.mock("@/tauri/commands", () => ({ scanPipelineTree, listContextFiles: vi.fn() }));

import {
  ContentScanDetached,
  ContentScanSuperseded,
  CONTENT_SCAN_TIMEOUT_MS,
  SCAN_STALL_MS,
  createContentScanQueue,
  requestContentScan,
} from "./content-scan-queue";
import { buildTree } from "./test-fixtures/derived-tree";
import type { DerivedPipelineTree } from "./types";

type Tree = DerivedPipelineTree;
const tree = buildTree("");
const partial = (filesSeen: number): Tree => ({
  ...buildTree(""),
  progress: { filesSeen, filesPending: 1, dirsPending: 0, stopped: false },
});
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

/** A native read the test drives: partials through `emit`, then `finish` or `fail`. */
function nativeRead() {
  let emit!: (tree: Tree) => void;
  let finish!: (tree: Tree) => void;
  let fail!: (error: Error) => void;
  const read = vi.fn(
    (onPartial: (tree: Tree) => void) =>
      new Promise<Tree>((resolve, reject) => {
        emit = onPartial;
        finish = resolve;
        fail = reject;
      }),
  );
  return {
    read,
    emit: (tree: Tree) => emit(tree),
    finish: (tree: Tree) => finish(tree),
    fail: (error: Error) => fail(error),
  };
}

let owner = 0;
const nextOwner = () => `team-${++owner}`;

beforeEach(() => {
  scanPipelineTree.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("bounded native content scan requests", () => {
  it("shares identical in-flight reads and retains only the latest follow-up", async () => {
    const queue = createContentScanQueue();
    const first = nativeRead();
    const a = queue.request("team-root", "initial", first.read);
    const a2 = queue.request("team-root", "initial", first.read);
    await flush();
    const b = queue.request("team-root", "refresh-1", async () => tree);
    const replaced = expect(b).rejects.toBeInstanceOf(ContentScanSuperseded);
    const latest = vi.fn(async () => tree);
    const c = queue.request("team-root", "refresh-2", latest);
    await replaced;
    expect(first.read).toHaveBeenCalledTimes(1);
    expect(latest).not.toHaveBeenCalled();
    first.finish(tree);
    await expect(a).resolves.toBe(tree);
    await expect(a2).resolves.toBe(tree);
    await c;
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it("allows different teams to read independently", async () => {
    const queue = createContentScanQueue();
    const blocked = nativeRead();
    const a = queue.request("A", "first", blocked.read);
    await expect(queue.request("B", "first", async () => tree)).resolves.toBe(tree);
    await flush();
    blocked.finish(tree);
    await a;
  });
});

describe("joining a running scan", () => {
  it("gives a waiter that joins after the third partial that partial at once, then the final tree", async () => {
    const queue = createContentScanQueue();
    const native = nativeRead();
    const seenA: Tree[] = [];
    const seenB: Tree[] = [];
    const a = queue.request("team", "k", native.read, { onPartial: (t) => seenA.push(t) });
    const b = queue.request("team", "k", native.read, { onPartial: (t) => seenB.push(t) });
    await flush();
    const [p1, p2, p3] = [partial(1), partial(2), partial(3)];
    native.emit(p1);
    native.emit(p2);
    native.emit(p3);
    expect(seenA).toEqual([p1, p2, p3]);
    expect(seenB).toEqual([p1, p2, p3]);
    const seenC: Tree[] = [];
    const c = queue.request("team", "k", native.read, { onPartial: (t) => seenC.push(t) });
    expect(seenC).toEqual([p3]);
    native.finish(tree);
    await expect(Promise.all([a, b, c])).resolves.toEqual([tree, tree, tree]);
    expect(native.read).toHaveBeenCalledTimes(1);
    expect(seenC).toEqual([p3]);
  });

  it("drops a partial that arrives after the read resolves", async () => {
    const queue = createContentScanQueue();
    const native = nativeRead();
    const onPartial = vi.fn();
    const a = queue.request("team", "k", native.read, { onPartial });
    await flush();
    native.finish(tree);
    await flush();
    native.emit(partial(9));
    await a;
    native.emit(partial(10));
    expect(onPartial).not.toHaveBeenCalled();
  });

  it("drops a partial that arrives after the read rejects", async () => {
    const queue = createContentScanQueue();
    const native = nativeRead();
    const onPartial = vi.fn();
    const a = queue.request("team", "k", native.read, { onPartial });
    const failed = expect(a).rejects.toThrow("walk failed");
    await flush();
    native.fail(new Error("walk failed"));
    await flush();
    native.emit(partial(9));
    await failed;
    native.emit(partial(10));
    expect(onPartial).not.toHaveBeenCalled();
  });

  it("joins 20 requests for one key onto the running read, even after a deadline waiter expired", async () => {
    vi.useFakeTimers();
    const queue = createContentScanQueue();
    const native = nativeRead();
    const first = queue.request("team", "k", native.read);
    const expired = expect(first).rejects.toThrow(
      "Reading team context timed out. Retry when the scan finishes.",
    );
    await flush();
    vi.advanceTimersByTime(CONTENT_SCAN_TIMEOUT_MS);
    await expired;
    const joins = Array.from({ length: 20 }, () =>
      queue.request("team", "k", native.read, { onPartial: () => {} }),
    );
    native.finish(tree);
    await expect(Promise.all(joins)).resolves.toEqual(Array(20).fill(tree));
    expect(native.read).toHaveBeenCalledTimes(1);
  });

  it("queues one follow-up for a new revision, superseding the previous one, while the earlier waiter keeps the running scan", async () => {
    const queue = createContentScanQueue();
    const native = nativeRead();
    const seen: Tree[] = [];
    const a = queue.request("team", "rev-1", native.read, { onPartial: (t) => seen.push(t) });
    await flush();
    const followUp = vi.fn(async () => tree);
    const b = queue.request("team", "rev-2", followUp, { onPartial: () => {} });
    const superseded = expect(b).rejects.toBeInstanceOf(ContentScanSuperseded);
    const c = queue.request("team", "rev-3", followUp, { onPartial: () => {} });
    await superseded;
    const p1 = partial(1);
    native.emit(p1);
    expect(seen).toEqual([p1]);
    native.finish(tree);
    await expect(a).resolves.toBe(tree);
    await expect(c).resolves.toBe(tree);
    expect(native.read).toHaveBeenCalledTimes(1);
    expect(followUp).toHaveBeenCalledTimes(1);
  });
});

describe("stalls and deadlines", () => {
  it("stalls a stream waiter 15 s after the scan's last activity, and clears on the next partial", async () => {
    vi.useFakeTimers();
    const queue = createContentScanQueue();
    const native = nativeRead();
    const onStall = vi.fn();
    const a = queue.request("team", "k", native.read, { onPartial: () => {}, onStall });
    await flush();
    vi.advanceTimersByTime(5_000);
    native.emit(partial(1));
    vi.advanceTimersByTime(SCAN_STALL_MS - 1);
    expect(onStall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onStall).toHaveBeenCalledExactlyOnceWith(true);
    native.emit(partial(2));
    expect(onStall).toHaveBeenLastCalledWith(false);
    expect(onStall).toHaveBeenCalledTimes(2);
    native.finish(tree);
    await a;
  });

  it("counts a joiner's stall from its join", async () => {
    vi.useFakeTimers();
    const queue = createContentScanQueue();
    const native = nativeRead();
    const first = vi.fn();
    const a = queue.request("team", "k", native.read, { onPartial: () => {}, onStall: first });
    await flush();
    vi.advanceTimersByTime(10_000);
    const joiner = vi.fn();
    const b = queue.request("team", "k", native.read, { onPartial: () => {}, onStall: joiner });
    vi.advanceTimersByTime(SCAN_STALL_MS - 10_000);
    expect(first).toHaveBeenCalledExactlyOnceWith(true);
    expect(joiner).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000 - 1);
    expect(joiner).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(joiner).toHaveBeenCalledExactlyOnceWith(true);
    native.finish(tree);
    await Promise.all([a, b]);
  });

  it("starts a queued stream waiter's stall clock, and calls its onStart, only when its job starts", async () => {
    vi.useFakeTimers();
    const queue = createContentScanQueue();
    const owner = nextOwner();
    const running = nativeRead();
    const runningStart = vi.fn();
    void queue.request(owner, "first", running.read, {
      onPartial: () => {},
      onStart: runningStart,
    });
    expect(runningStart).toHaveBeenCalledTimes(1);
    await flush();
    const followUp = nativeRead();
    const onStall = vi.fn();
    const onStart = vi.fn();
    const queued = queue.request(owner, "second", followUp.read, {
      onPartial: () => {},
      onStall,
      onStart,
    });
    vi.advanceTimersByTime(SCAN_STALL_MS * 2);
    expect(onStall).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    running.finish(tree);
    await flush();
    expect(onStart).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SCAN_STALL_MS - 1);
    expect(onStall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onStall).toHaveBeenCalledWith(true);
    followUp.finish(tree);
    await expect(queued).resolves.toBe(tree);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("calls a joiner's onStart at once when it joins the running job, before its latest partial", async () => {
    const queue = createContentScanQueue();
    const owner = nextOwner();
    const running = nativeRead();
    void queue.request(owner, "first", running.read, { onPartial: () => {} });
    await flush();
    running.emit(partial(1));
    const heard: string[] = [];
    const onStart = vi.fn(() => heard.push("start"));
    void queue.request(owner, "first", running.read, {
      onPartial: () => heard.push("partial"),
      onStart,
    });
    expect(heard).toEqual(["start", "partial"]);
    running.finish(tree);
    await flush();
    expect(onStart).toHaveBeenCalledTimes(1);
  });

  it("never rejects or frees the slot on a stall: the final tree still resolves the waiter", async () => {
    vi.useFakeTimers();
    const queue = createContentScanQueue();
    const native = nativeRead();
    const onStall = vi.fn();
    const a = queue.request("team", "k", native.read, { onPartial: () => {}, onStall });
    await flush();
    vi.advanceTimersByTime(SCAN_STALL_MS * 4);
    expect(onStall).toHaveBeenCalledExactlyOnceWith(true);
    const other = vi.fn(async () => tree);
    const b = queue.request("team", "other", other, { onPartial: () => {} });
    await flush();
    expect(other).not.toHaveBeenCalled();
    native.finish(tree);
    await expect(a).resolves.toBe(tree);
    await b;
    expect(native.read).toHaveBeenCalledTimes(1);
    expect(other).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("detaches an aborted waiter: its timer goes and the scan's other waiters still settle", async () => {
    vi.useFakeTimers();
    const queue = createContentScanQueue();
    const native = nativeRead();
    const controller = new AbortController();
    const detachedStall = vi.fn();
    const detachedPartial = vi.fn();
    const a = queue.request("team", "k", native.read, {
      onPartial: detachedPartial,
      onStall: detachedStall,
      signal: controller.signal,
    });
    const keptStall = vi.fn();
    const b = queue.request("team", "k", native.read, { onPartial: () => {}, onStall: keptStall });
    await flush();
    controller.abort();
    await expect(a).rejects.toBeInstanceOf(ContentScanDetached);
    native.emit(partial(1));
    vi.advanceTimersByTime(SCAN_STALL_MS);
    expect(detachedStall).not.toHaveBeenCalled();
    expect(detachedPartial).not.toHaveBeenCalled();
    expect(keptStall).toHaveBeenCalledExactlyOnceWith(true);
    native.finish(tree);
    await expect(b).resolves.toBe(tree);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects a deadline waiter at 10 s while the read runs on, and drops a follow-up nobody waits for", async () => {
    vi.useFakeTimers();
    const queue = createContentScanQueue();
    const native = nativeRead();
    const a = queue.request("team", "initial", native.read);
    const timeout = expect(a).rejects.toThrow(
      "Reading team context timed out. Retry when the scan finishes.",
    );
    await flush();
    const followUp = vi.fn(async () => tree);
    const b = queue.request("team", "refresh", followUp);
    const followUpTimeout = expect(b).rejects.toThrow("timed out");
    vi.advanceTimersByTime(CONTENT_SCAN_TIMEOUT_MS - 1);
    await flush();
    vi.advanceTimersByTime(1);
    await timeout;
    await followUpTimeout;
    expect(native.read).toHaveBeenCalledTimes(1);
    native.finish(tree);
    await flush();
    expect(followUp).not.toHaveBeenCalled();
    await expect(queue.request("team", "retry", async () => tree)).resolves.toBe(tree);
  });
});

describe("requestContentScan", () => {
  it("skips the order check on partials but not on the final tree", async () => {
    const owner = nextOwner();
    let finish!: (tree: Tree) => void;
    let emit!: (tree: Tree) => void;
    scanPipelineTree.mockImplementation(
      (...args: unknown[]) =>
        new Promise<Tree>((resolve) => {
          emit = args[7] as (tree: Tree) => void;
          finish = resolve;
        }),
    );
    const onPartial = vi.fn();
    const scan = requestContentScan([owner, "", "", ""], { revision: 0, onPartial });
    const failed = expect(scan).rejects.toThrow("Failed to read directory: denied");
    await flush();
    const broken = { ...partial(1), orderError: "Failed to read directory: denied" };
    emit(broken);
    expect(onPartial).toHaveBeenCalledWith(broken);
    finish({ ...tree, orderError: "Failed to read directory: denied" });
    await failed;
  });

  it("never joins a stream request onto a deadline read", async () => {
    const owner = nextOwner();
    scanPipelineTree.mockImplementation(async () => tree);
    const deadline = requestContentScan([owner, "", "", ""], { revision: 0 });
    const stream = requestContentScan([owner, "", "", ""], { revision: 0, onPartial: () => {} });
    await Promise.all([deadline, stream]);
    expect(scanPipelineTree).toHaveBeenCalledTimes(2);
    expect(scanPipelineTree.mock.calls[0][7]).toBeUndefined();
    expect(scanPipelineTree.mock.calls[1][7]).toBeTypeOf("function");
  });

  it("never joins a deadline request onto a stream read", async () => {
    const owner = nextOwner();
    scanPipelineTree.mockImplementation(async () => tree);
    const stream = requestContentScan([owner, "", "", ""], { revision: 0, onPartial: () => {} });
    const deadline = requestContentScan([owner, "", "", ""], { revision: 0 });
    await Promise.all([stream, deadline]);
    expect(scanPipelineTree).toHaveBeenCalledTimes(2);
    expect(scanPipelineTree.mock.calls[0][7]).toBeTypeOf("function");
    expect(scanPipelineTree.mock.calls[1][7]).toBeUndefined();
  });
});
