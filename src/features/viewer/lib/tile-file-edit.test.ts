// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { registerTileFlush, resetTileFlushesForTests } from "./tile-save-flush";

import {
  carryTileFileEditing,
  clearTileFileEditing,
  isTileFileEditingInAnyCopy,
  isTileFileEditing,
  resetTileFileEditForTests,
  setTileFileEditing,
  leaveTileFileEditing,
  setTileFileMode,
  tileFileModeOf,
  toggleTileFileMode,
  useTileFileMode,
  useTileFileEditing,
} from "./tile-file-edit";

const NOTES = "doc:acme:core/notes.md";
const PLAN = "doc:acme:core/plan.md";

beforeEach(() => {
  resetTileFileEditForTests();
  resetTileFlushesForTests();
});

describe("a file tile's edit mode", () => {
  it("is off until turned on, per tile, and off again once turned off", () => {
    expect(isTileFileEditing(NOTES)).toBe(false);
    setTileFileEditing(NOTES, true);
    expect(isTileFileEditing(NOTES)).toBe(true);
    expect(isTileFileEditing(PLAN)).toBe(false);
    setTileFileEditing(NOTES, false);
    expect(isTileFileEditing(NOTES)).toBe(false);
  });

  it("redraws a reader of that tile only", () => {
    const notes = renderHook(() => useTileFileEditing(NOTES));
    const plan = renderHook(() => useTileFileEditing(PLAN));
    act(() => setTileFileEditing(NOTES, true));
    expect(notes.result.current).toBe(true);
    expect(plan.result.current).toBe(false);
  });

  it("leaves editing only after the tile's text is saved", async () => {
    setTileFileEditing(NOTES, true);
    registerTileFlush(NOTES, "tiles", () => Promise.resolve(null));
    expect(await leaveTileFileEditing(NOTES)).toBeNull();
    expect(isTileFileEditing(NOTES)).toBe(false);
  });

  it("keeps editing, and says why, when the save fails", async () => {
    setTileFileEditing(NOTES, true);
    registerTileFlush(NOTES, "tiles", () => Promise.resolve("Disk is full."));
    expect(await leaveTileFileEditing(NOTES)).toBe("Disk is full.");
    expect(isTileFileEditing(NOTES)).toBe(true);
  });

  it("toggles on at once and off through the save", async () => {
    toggleTileFileMode(NOTES);
    expect(isTileFileEditing(NOTES)).toBe(true);
    toggleTileFileMode(NOTES);
    await Promise.resolve();
    await Promise.resolve();
    expect(isTileFileEditing(NOTES)).toBe(false);
  });
});

describe("a file tile's Rendered · Source mode", () => {
  it("is Rendered until Source is chosen, and is the edit flag of that tile", async () => {
    expect(tileFileModeOf(NOTES)).toBe("rendered");
    await setTileFileMode(NOTES, "source");
    expect(tileFileModeOf(NOTES)).toBe("source");
    expect(isTileFileEditing(NOTES)).toBe(true);
    expect(tileFileModeOf(PLAN)).toBe("rendered");
  });

  it("goes back to Rendered only after the text is saved", async () => {
    await setTileFileMode(NOTES, "source");
    registerTileFlush(NOTES, "tiles", () => Promise.resolve("Disk is full."));
    expect(await setTileFileMode(NOTES, "rendered")).toBe("Disk is full.");
    expect(tileFileModeOf(NOTES)).toBe("source");
    registerTileFlush(NOTES, "tiles", () => Promise.resolve(null));
    expect(await setTileFileMode(NOTES, "rendered")).toBeNull();
    expect(tileFileModeOf(NOTES)).toBe("rendered");
  });

  it("redraws a reader of that tile's mode", async () => {
    const notes = renderHook(() => useTileFileMode(NOTES));
    expect(notes.result.current).toBe("rendered");
    await act(async () => void (await toggleTileFileMode(NOTES)));
    expect(notes.result.current).toBe("source");
    await act(async () => void (await toggleTileFileMode(NOTES)));
    expect(notes.result.current).toBe("rendered");
  });

  it("keeps each copy's mode of one file apart", async () => {
    await setTileFileMode(NOTES, "source", "area");
    expect(tileFileModeOf(NOTES, "area")).toBe("source");
    expect(tileFileModeOf(NOTES, "tiles")).toBe("rendered");
  });
});

describe("a file shown in the file area and in the tiles", () => {
  it("edits one copy at a time", () => {
    setTileFileEditing(NOTES, true, "area");
    expect(isTileFileEditing(NOTES, "area")).toBe(true);
    expect(isTileFileEditing(NOTES, "tiles")).toBe(false);
    expect(isTileFileEditingInAnyCopy(NOTES)).toBe(true);
    setTileFileEditing(NOTES, false, "tiles");
    expect(isTileFileEditing(NOTES, "area")).toBe(true);
    clearTileFileEditing(NOTES);
    expect(isTileFileEditingInAnyCopy(NOTES)).toBe(false);
  });

  it("carries edit mode to the copy a tab moves to", () => {
    setTileFileEditing(NOTES, true, "tiles");
    carryTileFileEditing(NOTES, "tiles", "area");
    expect(isTileFileEditing(NOTES, "tiles")).toBe(false);
    expect(isTileFileEditing(NOTES, "area")).toBe(true);
  });
});
