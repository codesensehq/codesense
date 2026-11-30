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

import { movedText, postMoveHint, resetMoveHintForTests } from "./tile-move-hint";

beforeEach(() => {
  vi.useFakeTimers();
  resetStatusLineForTests();
  resetMoveHintForTests();
});
afterEach(() => {
  vi.useRealTimers();
});

const announced = () => getStatusLineState().announcements.map((a) => a.text);

describe("movedText", () => {
  it("says the drag's and the menu's one wording: the tile, and the side for a new tile", () => {
    expect(movedText("notes.md", "board.html", "center")).toBe("Moved notes.md to board.html");
    expect(movedText("notes.md", "board.html", "right")).toBe(
      "Moved notes.md to board.html, right",
    );
    expect(movedText("notes.md", "board.html", "top")).toBe("Moved notes.md to board.html, above");
    expect(movedText("notes.md", "board.html", "bottom")).toBe(
      "Moved notes.md to board.html, below",
    );
    expect(movedText("notes.md", "board.html", "left")).toBe("Moved notes.md to board.html, left");
  });
});

describe("postMoveHint", () => {
  it("shows the hint under a hold, announces it once, then clears it and releases the line", () => {
    postStatusLine({ kind: "info", text: "Saved" });
    postMoveHint("Moved notes.md to board.html, right");
    const { line, held } = getStatusLineState();
    expect(held).toBe(true);
    expect(line).toMatchObject({
      key: "hint",
      kind: "info",
      text: "Moved notes.md to board.html, right",
    });
    expect(announced().filter((t) => t.startsWith("Moved"))).toEqual([
      "Moved notes.md to board.html, right",
    ]);
    vi.advanceTimersByTime(STATUS_LINE_MS);
    expect(getStatusLineState().held).toBe(false);
    // The line it held comes back.
    expect(getStatusLineState().line?.text).toBe("Saved");
    expect(announced().filter((t) => t.startsWith("Moved"))).toHaveLength(1);
  });

  it("a second move replaces the first hint and keeps one hold", () => {
    postMoveHint("Moved a to b");
    vi.advanceTimersByTime(STATUS_LINE_MS / 2);
    postMoveHint("Moved c to d");
    vi.advanceTimersByTime(STATUS_LINE_MS / 2);
    expect(getStatusLineState().line?.text).toBe("Moved c to d");
    vi.advanceTimersByTime(STATUS_LINE_MS / 2);
    expect(getStatusLineState()).toMatchObject({ held: false, line: null });
  });

  it("leaves a hold it did not take to its holder", () => {
    holdStatusLine();
    postMoveHint("Moved a to b");
    vi.advanceTimersByTime(STATUS_LINE_MS);
    expect(getStatusLineState().held).toBe(true);
    releaseStatusLine();
  });

  it("leaves a newer hint, and its hold, to whoever posted it", () => {
    postMoveHint("Moved a to b");
    postStatusLine({ key: "hint", kind: "info", text: "Moving a: Esc cancels" });
    vi.advanceTimersByTime(STATUS_LINE_MS);
    expect(getStatusLineState()).toMatchObject({
      held: true,
      line: { text: "Moving a: Esc cancels" },
    });
  });
});
