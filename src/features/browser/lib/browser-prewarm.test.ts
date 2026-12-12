// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const prewarm = vi.fn(() => Promise.resolve());
vi.mock("./browser-commands", () => ({ browserPrewarm: () => prewarm() }));

import { PREWARM_DELAY_MS, prewarmBrowserSoon } from "./browser-prewarm";

describe("prewarmBrowserSoon", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    prewarm.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it("asks once, a moment after the window is up, never at once", () => {
    prewarmBrowserSoon();
    expect(prewarm).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PREWARM_DELAY_MS - 1);
    expect(prewarm).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(prewarm).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PREWARM_DELAY_MS * 10);
    expect(prewarm).toHaveBeenCalledTimes(1);
  });

  it("a refused start ahead is quiet", async () => {
    prewarm.mockImplementationOnce(() => Promise.reject(new Error("no engine")));
    prewarmBrowserSoon();
    vi.advanceTimersByTime(PREWARM_DELAY_MS);
    await Promise.resolve();
    expect(prewarm).toHaveBeenCalledTimes(1);
  });
});
