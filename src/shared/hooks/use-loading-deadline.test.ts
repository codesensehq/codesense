// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BOOTSTRAP_DEADLINE_MS, useLoadingDeadline } from "./use-loading-deadline";

afterEach(() => vi.useRealTimers());

describe("useLoadingDeadline", () => {
  it("expires a bootstrap wait at 10 s, not before", () => {
    expect(BOOTSTRAP_DEADLINE_MS).toBe(10_000);
    vi.useFakeTimers();
    const { result } = renderHook(() => useLoadingDeadline(true, "team"));
    act(() => vi.advanceTimersByTime(9_999));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });

  it("starts again for a new identity and never expires once loading ends", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ loading, identity }) => useLoadingDeadline(loading, identity),
      { initialProps: { loading: true, identity: "a" } },
    );
    act(() => vi.advanceTimersByTime(BOOTSTRAP_DEADLINE_MS));
    expect(result.current).toBe(true);
    rerender({ loading: true, identity: "b" });
    expect(result.current).toBe(false);
    rerender({ loading: false, identity: "b" });
    act(() => vi.advanceTimersByTime(BOOTSTRAP_DEADLINE_MS));
    expect(result.current).toBe(false);
  });
});
