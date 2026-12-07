// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  isTilePanelOpenNow,
  resetTileFilePanelsForTests,
  setTileFilePanel,
  useTileFilePanel,
} from "./tile-file-panels";

const NOTES = "doc:acme:core/notes.md";
const PLAN = "doc:acme:core/plan.md";

beforeEach(() => resetTileFilePanelsForTests());

describe("a file tile's panels", () => {
  it("open and close per tile and per panel", () => {
    const notesMeta = renderHook(() => useTileFilePanel(NOTES, "metadata"));
    const notesRelate = renderHook(() => useTileFilePanel(NOTES, "relate"));
    const planMeta = renderHook(() => useTileFilePanel(PLAN, "metadata"));
    expect(notesMeta.result.current).toBe(false);
    act(() => setTileFilePanel(NOTES, "metadata", true));
    expect(notesMeta.result.current).toBe(true);
    expect(notesRelate.result.current).toBe(false);
    expect(planMeta.result.current).toBe(false);
    act(() => setTileFilePanel(NOTES, "metadata", false));
    expect(notesMeta.result.current).toBe(false);
  });

  it("reads whether a panel is open outside a render", () => {
    expect(isTilePanelOpenNow(NOTES, "metadata")).toBe(false);
    setTileFilePanel(NOTES, "metadata", true);
    expect(isTilePanelOpenNow(NOTES, "metadata")).toBe(true);
    expect(isTilePanelOpenNow(PLAN, "metadata")).toBe(false);
  });
});
