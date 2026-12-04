// SPDX-License-Identifier: MIT
/**
 * Right's one clamp, `clamp(ratio·R, 240, R − N − 320)`: wide, at the floor, below 560px beside
 * the nav, at the 480px window minimum, and with no store write in any case.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));

import { useViewerStore } from "@/shared/stores/viewer-store";

import { MAIN_KEEP_PX, RIGHT_MIN_PX, rightRange, rightShare, rightWidth } from "./right-width";

describe("rightWidth", () => {
  it("draws the kept share of a wide row", () => {
    expect(rightWidth(2000, 240, 0.3)).toBe(600);
  });

  it("never goes under 240px", () => {
    expect(rightWidth(1400, 240, 0.05)).toBe(RIGHT_MIN_PX);
  });

  it("leaves main 320px beside the nav", () => {
    // 1400 − 240 − 320 = 840: a 0.9 share would take main's room.
    expect(rightWidth(1400, 240, 0.9)).toBe(1400 - 240 - MAIN_KEEP_PX);
  });

  it("below 560px beside the nav, keeps its floor: main's tiles fold first", () => {
    // R − N = 500 < 560: main's 320 and right's 240 can't both fit.
    expect(rightWidth(740, 240, 0.5)).toBe(RIGHT_MIN_PX);
    expect(rightRange(740, 240)).toEqual({ min: 240, max: 240 });
  });

  it("at the 480px window minimum, still 240px", () => {
    expect(rightWidth(480, 0, 0.33)).toBe(RIGHT_MIN_PX);
    expect(rightWidth(480, 240, 0.33)).toBe(RIGHT_MIN_PX);
  });

  it("writes nothing: the kept ratio and the hidden flag stay as they were", () => {
    useViewerStore.setState({ rightPaneRatio: 0.42, rightPaneOpen: true });
    const before = useViewerStore.getState();
    for (const row of [480, 740, 1400, 2400]) rightWidth(row, 240, 0.42);
    expect(useViewerStore.getState()).toBe(before);
    expect(useViewerStore.getState().rightPaneRatio).toBe(0.42);
  });
});

describe("rightShare: what the column and its edge draw", () => {
  it("is rightWidth over the row, so the drawn width is the one clamp's", () => {
    for (const [row, nav, ratio] of [
      [2000, 240, 0.3],
      [1400, 240, 0.05],
      [1400, 240, 0.9],
      [740, 240, 0.5],
    ] as const) {
      expect(Math.round(rightShare(row, nav, ratio) * row)).toBe(rightWidth(row, nav, ratio));
    }
  });

  it("a narrow row then a wide one draws the kept width again", () => {
    expect(rightShare(1600, 240, 0.2) * 1600).toBe(320);
    expect(rightShare(900, 240, 0.2) * 900).toBe(RIGHT_MIN_PX);
    expect(rightShare(1600, 240, 0.2) * 1600).toBe(320);
  });

  it("before the row is measured, the kept ratio", () => {
    expect(rightShare(0, 240, 0.3)).toBe(0.3);
  });
});
