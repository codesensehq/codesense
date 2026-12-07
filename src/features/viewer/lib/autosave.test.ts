// SPDX-License-Identifier: MIT
/** Autosave: a save one second after the last touch, at once on flush, held while paused. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTOSAVE_DELAY_MS, createAutosave } from "./autosave";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("createAutosave", () => {
  it("saves once, a second after the last edit", async () => {
    const save = vi.fn(async () => {});
    const auto = createAutosave(save);
    auto.touch();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    auto.touch();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("flush saves at once, and nothing is left to save after", async () => {
    const save = vi.fn(async () => {});
    const auto = createAutosave(save);
    auto.touch();
    await auto.flush();
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    await auto.flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("holds while paused and saves a second after it resumes", async () => {
    const save = vi.fn(async () => {});
    const auto = createAutosave(save);
    auto.pause(true);
    auto.touch();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 3);
    expect(save).not.toHaveBeenCalled();
    auto.pause(false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("cancel drops a queued save", async () => {
    const save = vi.fn(async () => {});
    const auto = createAutosave(save);
    auto.touch();
    auto.cancel();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(save).not.toHaveBeenCalled();
  });
});
