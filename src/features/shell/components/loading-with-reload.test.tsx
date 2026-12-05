// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOADING_RELOAD_AFTER_MS, LoadingWithReload } from "./loading-with-reload";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("LoadingWithReload", () => {
  it("says Loading… at first, then offers a Reload that asks again and starts the wait over", () => {
    const onReload = vi.fn();
    render(<LoadingWithReload onReload={onReload} />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();

    act(() => void vi.advanceTimersByTime(LOADING_RELOAD_AFTER_MS));
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
  });

  it("quiet says nothing until the wait is long", () => {
    render(<LoadingWithReload quiet onReload={() => {}} />);
    expect(screen.queryByRole("status")).toBeNull();
    act(() => void vi.advanceTimersByTime(LOADING_RELOAD_AFTER_MS));
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
  });
});
