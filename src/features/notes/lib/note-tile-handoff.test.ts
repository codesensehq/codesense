// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HANDOFF_WAIT_MS,
  beginNoteHandoff,
  isNoteTileShown,
  resetNoteTiles,
  showNoteTile,
  takeNoteHandoff,
} from "./note-tile-handoff";

const type = (key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  document.body.dispatchEvent(event);
  return event;
};

afterEach(() => {
  resetNoteTiles();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("note tile hand-off", () => {
  it("keeps the keys typed after the click for that note's editor, in order", () => {
    beginNoteHandoff("a");
    const first = type("h");
    type("i");
    expect(first.defaultPrevented).toBe(true);
    expect(takeNoteHandoff("b")).toBeNull();
    expect(takeNoteHandoff("a")).toBe("hi");
    // Taken once: later keys go where focus is.
    expect(takeNoteHandoff("a")).toBeNull();
    expect(type("x").defaultPrevented).toBe(false);
  });

  it("is a focus-only hand-off when nothing was typed", () => {
    beginNoteHandoff("a");
    expect(takeNoteHandoff("a")).toBe("");
  });

  it("leaves shortcuts and keys typed into another field alone", () => {
    beginNoteHandoff("a");
    expect(type("k", { metaKey: true }).defaultPrevented).toBe(false);
    expect(type("Enter").defaultPrevented).toBe(false);
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const into = new KeyboardEvent("keydown", { key: "z", bubbles: true, cancelable: true });
    input.dispatchEvent(into);
    expect(into.defaultPrevented).toBe(false);
    expect(takeNoteHandoff("a")).toBe("");
  });

  it("a click on another note starts over for that note", () => {
    beginNoteHandoff("a");
    type("x");
    beginNoteHandoff("b");
    type("y");
    expect(takeNoteHandoff("a")).toBeNull();
    expect(takeNoteHandoff("b")).toBe("y");
  });

  it("lets the keys go when no editor takes them in time", () => {
    vi.useFakeTimers();
    beginNoteHandoff("a");
    vi.advanceTimersByTime(HANDOFF_WAIT_MS);
    expect(type("x").defaultPrevented).toBe(false);
    expect(takeNoteHandoff("a")).toBeNull();
  });

  it("counts the tiles showing each note", () => {
    const one = showNoteTile("a");
    const two = showNoteTile("a");
    one();
    expect(isNoteTileShown("a")).toBe(true);
    two();
    expect(isNoteTileShown("a")).toBe(false);
  });
});
