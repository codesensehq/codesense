// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import {
  activateInFileArea,
  closeInFileArea,
  EMPTY_FILE_AREA,
  hideInFileArea,
  isFileAreaOpen,
  isFileAreaShown,
  moveInFileArea,
  openInFileArea,
  FILE_AREA_DEFAULT_SPLIT,
  restoreInFileArea,
  sanitizeFileArea,
  sideOfFileArea,
  type FileAreaState,
} from "./file-area-state";

const area = (
  tabs: string[],
  active: string | null,
  split: number | null = null,
  hidden = false,
): FileAreaState => ({
  tabs,
  active,
  split,
  side: "left",
  hidden,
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

describe("hiding the area", () => {
  it("keeps the tabs and shows nothing, except where the area fills main", () => {
    const hidden = hideInFileArea(area(["a", "b"], "b", 0.4), true);
    expect(hidden).toEqual(area(["a", "b"], "b", 0.4, true));
    expect(isFileAreaOpen(hidden)).toBe(true);
    expect(isFileAreaShown(hidden, false)).toBe(false);
    // With no workspace open there is nothing to give the room to.
    expect(isFileAreaShown(hidden, true)).toBe(true);
    expect(hideInFileArea(hidden, false)).toEqual(area(["a", "b"], "b", 0.4));
  });

  it("has nothing to hide with no tab", () => {
    expect(hideInFileArea(EMPTY_FILE_AREA, true)).toBe(EMPTY_FILE_AREA);
    expect(isFileAreaShown(EMPTY_FILE_AREA, false)).toBe(false);
  });

  it("shows again on a nav open, a reopen, and a file already a tab", () => {
    const hidden = area(["a", "b"], "a", null, true);
    expect(openInFileArea(hidden, "c")).toEqual(area(["a", "c", "b"], "c"));
    expect(openInFileArea(hidden, "a")).toEqual(area(["a", "b"], "a"));
    expect(restoreInFileArea(hidden, "z", 0)).toEqual(area(["z", "a", "b"], "z"));
  });

  it("closes with its last tab", () => {
    expect(closeInFileArea(area(["a"], "a", 0.3, true), "a")).toEqual(area([], null, 0.3));
    expect(closeInFileArea(area(["a", "b"], "a", null, true), "b").hidden).toBe(true);
  });

  it("is saved with the tabs, and only while there are some", () => {
    expect(sanitizeFileArea({ tabs: ["a"], active: "a", hidden: true })).toEqual(
      area(["a"], "a", null, true),
    );
    expect(sanitizeFileArea({ tabs: [], hidden: true })).toEqual(EMPTY_FILE_AREA);
    expect(sanitizeFileArea({ tabs: ["a"], hidden: "yes" }).hidden).toBe(false);
  });
});

describe("the file area's side and width", () => {
  it("opens on the left, at 40% of the row", () => {
    expect(EMPTY_FILE_AREA.side).toBe("left");
    expect(openInFileArea(EMPTY_FILE_AREA, "a").side).toBe("left");
    expect(FILE_AREA_DEFAULT_SPLIT).toBe(0.6);
  });

  it("a saved window with no side opens on the left and keeps its split", () => {
    const saved = { tabs: ["a", "b"], active: "b", split: 0.7, hidden: false };
    expect(sanitizeFileArea(saved)).toEqual({ ...area(["a", "b"], "b", 0.7), side: "left" });
  });

  it("keeps a saved right side, and reads any other side as the left", () => {
    expect(sanitizeFileArea({ tabs: ["a"], active: "a", side: "right" }).side).toBe("right");
    expect(sanitizeFileArea({ tabs: ["a"], active: "a", side: "top" }).side).toBe("left");
  });

  it("moves to a side with its tabs and width kept", () => {
    const before = area(["a"], "a", 0.7);
    const moved = sideOfFileArea(before, "right");
    expect(moved).toEqual({ ...before, side: "right" });
    expect(sideOfFileArea(moved, "right")).toBe(moved);
  });
});
