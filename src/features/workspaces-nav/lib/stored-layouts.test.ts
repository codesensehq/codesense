// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

const peek = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  peekWorkspaceLayout: peek.fn,
}));

import * as storedLayouts from "./stored-layouts";
import { loadStoredLayout, resetStoredLayoutsForTests, useStoredLayouts } from "./stored-layouts";

afterEach(() => {
  vi.useRealTimers();
  resetStoredLayoutsForTests();
});

const status = (key: string) => useStoredLayouts.getState().byKey[key]?.status;

describe("loadStoredLayout", () => {
  it("never reads forever: a read that doesn't answer in time is an error, which a retry reads again", async () => {
    vi.useFakeTimers();
    peek.fn.mockReturnValueOnce(new Promise(() => {}));
    loadStoredLayout("k", "ws-1");
    expect(status("k")).toBe("loading");
    const timeout = (storedLayouts as Record<string, unknown>).STORED_LAYOUT_READ_TIMEOUT_MS;
    expect(typeof timeout).toBe("number");
    await vi.advanceTimersByTimeAsync(timeout as number);
    expect(status("k")).toBe("error");

    peek.fn.mockResolvedValueOnce({ tree: null, tabs: new Map(), minimized: [] });
    loadStoredLayout("k", "ws-1");
    await vi.runAllTimersAsync();
    expect(status("k")).toBe("ready");
  });
});
