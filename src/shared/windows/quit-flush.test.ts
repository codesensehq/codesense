// SPDX-License-Identifier: MIT
/** Every window flushes for the quit and then acks it: `main` its whole state, a satellite its
 *  frames. The listener registers in every window, and a failed flush still acks. */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  main: true,
  failFlush: false,
  listenScoped: vi.fn(),
}));

vi.mock("@/shared/lib/current-window", () => ({
  isMainWindow: () => mocks.main,
}));

vi.mock("@/features/dashboard/lib/quit-flush", () => ({
  flushBeforeQuit: async () => {
    mocks.order.push("flushBeforeQuit");
    if (mocks.failFlush) throw new Error("flush failed");
  },
}));

vi.mock("@/features/dashboard/lib/frame-lifecycle", () => ({
  flushAll: async (ms: number) => {
    mocks.order.push(`flushAll ${ms}`);
    if (mocks.failFlush) throw new Error("flush failed");
  },
}));

vi.mock("@/tauri/commands", () => ({
  windowQuitFlushAck: async () => {
    mocks.order.push("ack");
    return true;
  },
}));

vi.mock("./listen-scoped", () => ({
  listenScoped: (...args: unknown[]) => {
    mocks.listenScoped(...args);
    return Promise.resolve(() => {});
  },
}));

import { onQuitFlush, QUIT_FLUSH_EVENT, useQuitFlushListener } from "./quit-flush";

beforeEach(() => {
  mocks.order = [];
  mocks.main = true;
  mocks.failFlush = false;
  mocks.listenScoped.mockClear();
});

describe("the quit flush", () => {
  it("main flushes its state, then acks", async () => {
    await onQuitFlush();
    expect(mocks.order).toEqual(["flushBeforeQuit", "ack"]);
  });

  it("a satellite flushes its frames within the cap, then acks", async () => {
    mocks.main = false;
    await onQuitFlush();
    expect(mocks.order).toEqual(["flushAll 500", "ack"]);
  });

  it("a failed flush still acks, so the quit is not held to the cap", async () => {
    for (const main of [true, false]) {
      mocks.order = [];
      mocks.main = main;
      mocks.failFlush = true;
      await onQuitFlush();
      expect(mocks.order.at(-1)).toBe("ack");
    }
  });

  it("listens in every window", () => {
    mocks.main = false;
    renderHook(() => useQuitFlushListener());
    expect(mocks.listenScoped).toHaveBeenCalledWith(
      QUIT_FLUSH_EVENT,
      "every-window",
      expect.any(Function),
    );
    expect(QUIT_FLUSH_EVENT).toBe("app:quit-flush");
  });
});
