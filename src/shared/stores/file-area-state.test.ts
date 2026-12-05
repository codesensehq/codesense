// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import {
  activateInFileArea,
  closeInFileArea,
  EMPTY_FILE_AREA,
  isFileAreaOpen,
  moveInFileArea,
  openInFileArea,
  restoreInFileArea,
  sanitizeFileArea,
  type FileAreaState,
} from "./file-area-state";

const area = (
  tabs: string[],
  active: string | null,
  split: number | null = null,
): FileAreaState => ({
  tabs,
  active,
  split,
});

describe("the file area's tabs", () => {
  it("the first open opens the area on its one tab", () => {
    expect(isFileAreaOpen(EMPTY_FILE_AREA)).toBe(false);
    const opened = openInFileArea(EMPTY_FILE_AREA, "a");
    expect(opened).toEqual(area(["a"], "a"));
    expect(isFileAreaOpen(opened)).toBe(true);
  });

  it("a further open adds a tab after the shown one and shows it", () => {
    expect(openInFileArea(area(["a", "b", "c"], "a"), "d")).toEqual(
      area(["a", "d", "b", "c"], "d"),
    );
    expect(openInFileArea(area(["a", "b"], "b"), "c")).toEqual(area(["a", "b", "c"], "c"));
  });

  it("a file already a tab is shown, never opened twice", () => {
    const before = area(["a", "b"], "b");
    expect(openInFileArea(before, "a")).toEqual(area(["a", "b"], "a"));
    expect(openInFileArea(before, "b")).toBe(before);
  });

  it("closing a shown tab shows its left neighbour, else its right", () => {
    expect(closeInFileArea(area(["a", "b", "c"], "b"), "b")).toEqual(area(["a", "c"], "a"));
    expect(closeInFileArea(area(["a", "b", "c"], "a"), "a")).toEqual(area(["b", "c"], "b"));
  });

  it("closing a tab not shown keeps the shown one", () => {
    expect(closeInFileArea(area(["a", "b", "c"], "c"), "a")).toEqual(area(["b", "c"], "c"));
  });

  it("closing the last tab closes the area and keeps its width", () => {
    const closed = closeInFileArea(area(["a"], "a", 0.4), "a");
    expect(closed).toEqual(area([], null, 0.4));
    expect(isFileAreaOpen(closed)).toBe(false);
    // Opened again, at the width it had.
    expect(openInFileArea(closed, "b")).toEqual(area(["b"], "b", 0.4));
  });

  it("a closed tab comes back at its place, opening the area", () => {
    expect(restoreInFileArea(area(["a", "c"], "a"), "b", 1)).toEqual(area(["a", "b", "c"], "b"));
    expect(restoreInFileArea(EMPTY_FILE_AREA, "b", 3)).toEqual(area(["b"], "b"));
  });

  it("activates only one of its tabs", () => {
    const before = area(["a", "b"], "a");
    expect(activateInFileArea(before, "b")).toEqual(area(["a", "b"], "b"));
    expect(activateInFileArea(before, "z")).toBe(before);
  });
});

describe("a saved file area", () => {
  it("reads back as it was saved", () => {
    expect(sanitizeFileArea({ tabs: ["a", "b"], active: "b", split: 0.42 })).toEqual(
      area(["a", "b"], "b", 0.42),
    );
  });

  it("reads anything malformed as empty, or as the nearest valid area", () => {
    expect(sanitizeFileArea(undefined)).toEqual(EMPTY_FILE_AREA);
    expect(sanitizeFileArea([])).toEqual(EMPTY_FILE_AREA);
    expect(sanitizeFileArea({ tabs: ["a", 3, "a", ""], active: "zz", split: 1.5 })).toEqual(
      area(["a"], "a"),
    );
    // A field patch that drops a null split reads it as never dragged.
    expect(sanitizeFileArea({ tabs: ["a"], active: "a" })).toEqual(area(["a"], "a"));
  });
});

describe("moving a tab along the strip", () => {
  it("takes the place, clamped, and keeps the shown tab", () => {
    const three = area(["a", "b", "c"], "b");
    expect(moveInFileArea(three, "a", 2)).toEqual(area(["b", "c", "a"], "b"));
    expect(moveInFileArea(three, "c", 0)).toEqual(area(["c", "a", "b"], "b"));
    expect(moveInFileArea(three, "a", 99)).toEqual(area(["b", "c", "a"], "b"));
  });

  it("changes nothing for a tab where it sits or one the area doesn't hold", () => {
    const three = area(["a", "b", "c"], "b");
    expect(moveInFileArea(three, "b", 1)).toBe(three);
    expect(moveInFileArea(three, "z", 0)).toBe(three);
  });
});
