// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  askTileEditDone,
  isTileFileEditing,
  resetTileFileEditForTests,
  setTileFileEditing,
  useTileEditDoneAsk,
  useTileFileEditing,
} from "./tile-file-edit";

const NOTES = "doc:acme:core/notes.md";
const PLAN = "doc:acme:core/plan.md";

beforeEach(() => resetTileFileEditForTests());

describe("a file tile's edit mode", () => {
  it("is off until Edit, per tile, and off again after Done", () => {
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

  it("counts each ask to leave editing, by tile", () => {
    const notes = renderHook(() => useTileEditDoneAsk(NOTES));
    const plan = renderHook(() => useTileEditDoneAsk(PLAN));
    expect(notes.result.current).toBe(0);
    act(() => askTileEditDone(NOTES));
    act(() => askTileEditDone(NOTES));
    expect(notes.result.current).toBe(2);
    expect(plan.result.current).toBe(0);
  });
});
