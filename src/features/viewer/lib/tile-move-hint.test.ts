// SPDX-License-Identifier: MIT
/**
 * A menu move's hint on the status line: posted once as the `hint` line, the line held while it
 * shows and released after, and announced once in the polite region.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getStatusLineState,
  holdStatusLine,
  postStatusLine,
  releaseStatusLine,
  resetStatusLineForTests,
  STATUS_LINE_MS,
} from "@/shared/stores/status-line-store";

import { postMoveHint, resetMoveHintForTests } from "./tile-move-hint";

beforeEach(() => {
  vi.useFakeTimers();
  resetStatusLineForTests();
  resetMoveHintForTests();
});
afterEach(() => {
  vi.useRealTimers();
});

const announced = () => getStatusLineState().announcements.map((a) => a.text);

describe("postMoveHint", () => {
  it("shows the hint under a hold, announces it once, then clears it and releases the line", () => {
    postStatusLine({ kind: "info", text: "Saved" });
    postMoveHint("Moved notes.md to a new tile, right");
    const { line, held } = getStatusLineState();
    expect(held).toBe(true);
    expect(line).toMatchObject({
      key: "hint",
      kind: "info",
      text: "Moved notes.md to a new tile, right",
    });
    expect(announced().filter((t) => t.startsWith("Moved"))).toEqual([
      "Moved notes.md to a new tile, right",
    ]);
    vi.advanceTimersByTime(STATUS_LINE_MS);
    expect(getStatusLineState().held).toBe(false);
    // The line it held comes back.
    expect(getStatusLineState().line?.text).toBe("Saved");
    expect(announced().filter((t) => t.startsWith("Moved"))).toHaveLength(1);
  });

  it("a second move replaces the first hint and keeps one hold", () => {
    postMoveHint("Moved a to b's tile");
    vi.advanceTimersByTime(STATUS_LINE_MS / 2);
    postMoveHint("Moved c to d's tile");
    vi.advanceTimersByTime(STATUS_LINE_MS / 2);
    expect(getStatusLineState().line?.text).toBe("Moved c to d's tile");
    vi.advanceTimersByTime(STATUS_LINE_MS / 2);
    expect(getStatusLineState()).toMatchObject({ held: false, line: null });
  });

  it("leaves a hold it did not take to its holder", () => {
    holdStatusLine();
    postMoveHint("Moved a to b's tile");
    vi.advanceTimersByTime(STATUS_LINE_MS);
    expect(getStatusLineState().held).toBe(true);
    releaseStatusLine();
  });

  it("leaves a newer hint, and its hold, to whoever posted it", () => {
    postMoveHint("Moved a to b's tile");
    postStatusLine({ key: "hint", kind: "info", text: "Moving a: Esc cancels" });
    vi.advanceTimersByTime(STATUS_LINE_MS);
    expect(getStatusLineState()).toMatchObject({
      held: true,
      line: { text: "Moving a: Esc cancels" },
    });
  });
});
