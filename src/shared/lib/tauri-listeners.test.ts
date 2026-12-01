// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  safeUnlisten,
  createListenerGroup,
  subscribeRendererMemoryPressure,
} from "./tauri-listeners";

/** The pressure event's handler, its unlisten, and the state the command answers. */
const tauri = vi.hoisted(() => ({
  handler: null as ((event: { payload: { over: boolean } }) => void) | null,
  event: "",
  unlisten: vi.fn(),
  state: Promise.resolve(false),
  main: true,
  reads: 0,
}));
vi.mock("@/shared/lib/current-window", () => ({
  isMainWindow: () => tauri.main,
  currentWindowLabel: () => (tauri.main ? "main" : "satellite-1"),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (e: { payload: { over: boolean } }) => void) => {
    tauri.event = event;
    tauri.handler = handler;
    return tauri.unlisten;
  }),
}));
vi.mock("@/tauri/commands", () => ({
  rendererMemoryPressureState: () => {
    tauri.reads += 1;
    return tauri.state;
  },
}));

describe("safeUnlisten", () => {
  it("swallows a rejecting unlisten (no unhandled rejection)", () => {
    const rejecting = () => Promise.reject(new Error("unlisten boom"));
    // The rejection is handled internally → must not throw synchronously.
    expect(() => safeUnlisten(rejecting as unknown as () => void)).not.toThrow();
  });

  it("swallows a synchronous throw from the unlisten", () => {
    const throwing = () => {
      throw new Error("sync boom");
    };
    expect(() => safeUnlisten(throwing)).not.toThrow();
  });

  it("invokes the unlisten function exactly once", () => {
    const fn = vi.fn();
    safeUnlisten(fn);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("createListenerGroup", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tears down tracked listeners on dispose", async () => {
    const unlistenA = vi.fn();
    const unlistenB = vi.fn();
    const group = createListenerGroup();
    group.track(Promise.resolve(unlistenA));
    group.track(Promise.resolve(unlistenB));

    await vi.advanceTimersByTimeAsync(0); // let the track promises resolve
    group.dispose();

    expect(unlistenA).toHaveBeenCalledTimes(1);
    expect(unlistenB).toHaveBeenCalledTimes(1);
  });

  it("unlistens immediately for a registration that resolves AFTER dispose", async () => {
    const unlisten = vi.fn();
    const group = createListenerGroup();
    group.track(Promise.resolve(unlisten));

    group.dispose(); // dispose before the track promise resolves
    await vi.advanceTimersByTimeAsync(0);

    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("does not throw when a tracked registration rejects", async () => {
    const group = createListenerGroup();
    group.track(Promise.reject(new Error("listen failed")));
    await vi.advanceTimersByTimeAsync(0);
    expect(() => group.dispose()).not.toThrow();
  });
});

describe("subscribeRendererMemoryPressure", () => {
  beforeEach(() => {
    tauri.handler = null;
    tauri.event = "";
    tauri.unlisten = vi.fn();
    tauri.state = Promise.resolve(false);
    tauri.main = true;
    tauri.reads = 0;
  });

  const flush = async () => {
    for (let n = 0; n < 5; n++) await Promise.resolve();
  };

  it("reads the current state once subscribed, then follows each edge", async () => {
    tauri.state = Promise.resolve(true);
    const seen: boolean[] = [];
    subscribeRendererMemoryPressure((over) => seen.push(over));
    await flush();
    expect(tauri.event).toBe("renderer-memory-pressure");
    expect(seen).toEqual([true]);
    tauri.handler!({ payload: { over: false } });
    tauri.handler!({ payload: { over: true } });
    expect(seen).toEqual([true, false, true]);
  });

  it("an edge heard before the read answers wins over the read", async () => {
    let answer!: (over: boolean) => void;
    tauri.state = new Promise((resolve) => (answer = resolve));
    const seen: boolean[] = [];
    subscribeRendererMemoryPressure((over) => seen.push(over));
    await flush();
    tauri.handler!({ payload: { over: true } });
    answer(false);
    await flush();
    expect(seen).toEqual([true]);
  });

  it("a failed read leaves the edges to tell", async () => {
    tauri.state = Promise.reject(new Error("not available"));
    const seen: boolean[] = [];
    subscribeRendererMemoryPressure((over) => seen.push(over));
    await flush();
    expect(seen).toEqual([]);
    tauri.handler!({ payload: { over: true } });
    expect(seen).toEqual([true]);
  });

  it("unsubscribing unlistens and drops a late read or edge", async () => {
    let answer!: (over: boolean) => void;
    tauri.state = new Promise((resolve) => (answer = resolve));
    const seen: boolean[] = [];
    const off = subscribeRendererMemoryPressure((over) => seen.push(over));
    await flush();
    off();
    expect(tauri.unlisten).toHaveBeenCalledTimes(1);
    answer(true);
    tauri.handler!({ payload: { over: true } });
    await flush();
    expect(seen).toEqual([]);
  });

  it("subscribes in a satellite too: the watchdog's sample covers every window's renderer", async () => {
    tauri.main = false;
    tauri.state = Promise.resolve(true);
    const seen: boolean[] = [];
    const off = subscribeRendererMemoryPressure((over) => seen.push(over));
    await flush();
    expect(tauri.event).toBe("renderer-memory-pressure");
    expect(tauri.reads).toBe(1);
    expect(seen).toEqual([true]);
    tauri.handler!({ payload: { over: false } });
    expect(seen).toEqual([true, false]);
    off();
    expect(tauri.unlisten).toHaveBeenCalledTimes(1);
  });
});
