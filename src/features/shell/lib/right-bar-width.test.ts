// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { PANE_FLOOR_PX } from "@/shared/tiling/size-class";

import {
  BAR_DEFAULT_RATIO,
  BAR_MAX_RATIO,
  BAR_MIN_RATIO,
  barFloorRatio,
  barWidth,
  dragBarRatio,
} from "./right-bar-width";

describe("the right bar's width", () => {
  it("defaults to 0.33 of the bar row, between 0.15 and 0.5", () => {
    expect([BAR_DEFAULT_RATIO, BAR_MIN_RATIO, BAR_MAX_RATIO]).toEqual([0.33, 0.15, 0.5]);
    expect(barWidth(BAR_DEFAULT_RATIO, 1030).px).toBeCloseTo(339.9);
  });

  it("never draws under 220 px: a 1030 px row at 0.15 gives 220, not 155", () => {
    const at = barWidth(0.15, 1030);
    expect(at.px).toBeCloseTo(PANE_FLOOR_PX);
    expect(at.ratio).toBeCloseTo(220 / 1030);
    expect(at.atMin).toBe(true);
  });

  it("caps at half the row: 515 px at 1030", () => {
    const at = barWidth(0.9, 1030);
    expect(at.px).toBe(515);
    expect(at.ratio).toBe(BAR_MAX_RATIO);
    expect(at.atMax).toBe(true);
  });

  it("floors the ratio at max(0.15, 220/row)", () => {
    expect(barFloorRatio(1030)).toBeCloseTo(220 / 1030);
    expect(barFloorRatio(2000)).toBe(BAR_MIN_RATIO);
    expect(barFloorRatio(1500)).toBe(BAR_MIN_RATIO);
    // Under 440 px the floor wins over the half-row cap.
    expect(barWidth(0.5, 400).px).toBeCloseTo(PANE_FLOOR_PX);
  });

  it("keeps a stored ratio inside its range as it is", () => {
    const at = barWidth(0.4, 1030);
    expect(at.ratio).toBe(0.4);
    expect(at.px).toBeCloseTo(412);
    expect(at.atMin || at.atMax).toBe(false);
  });

  it("drags from the drawn ratio, so one px toward the tiles grows the bar at its floor", () => {
    const start = barWidth(0.15, 1030).ratio;
    // The bar sits on the right: moving left (a lower x) widens it.
    expect(dragBarRatio(start, 500, 490, 1030)).toBeCloseTo((220 + 10) / 1030);
    expect(dragBarRatio(start, 500, 600, 1030)).toBeCloseTo(220 / 1030);
    expect(dragBarRatio(start, 500, 0, 1030)).toBe(BAR_MAX_RATIO);
  });
});
