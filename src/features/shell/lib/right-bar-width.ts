// SPDX-License-Identifier: MIT
/**
 * The right bar's width: the one clamp for the bar, so its handle, its keys and the solver's
 * input agree. The stored ratio (`rightPaneRatio`, shared with the flag-off right pane) is a share
 * of the bar row, the width the tiles and the bar share. It is drawn between max(0.15, 220 px)
 * and half the row; the 220 px floor is applied when drawn, never stored.
 */
import { computeClampedRatio } from "@/features/viewer/views/drag-resize-utils";
import { PANE_FLOOR_PX } from "@/shared/tiling/size-class";

export const BAR_DEFAULT_RATIO = 0.33;
export const BAR_MIN_RATIO = 0.15;
export const BAR_MAX_RATIO = 0.5;

/** The bar's drawn width in a row `row` px wide, and where it sits in its range. */
export interface BarWidth {
  ratio: number;
  px: number;
  /** The smallest and largest ratio the handle may choose at this row. */
  min: number;
  max: number;
  atMin: boolean;
  atMax: boolean;
}

/** The smallest ratio drawn at `row`: 0.15, or 220 px when that is more. */
export function barFloorRatio(row: number): number {
  return row > 0 ? Math.max(BAR_MIN_RATIO, PANE_FLOOR_PX / row) : BAR_MIN_RATIO;
}

/** The stored `ratio` as drawn in a row `row` px wide. Under 440 px the floor wins. */
export function barWidth(ratio: number, row: number): BarWidth {
  const min = barFloorRatio(row);
  const max = Math.max(min, BAR_MAX_RATIO);
  const drawn = Math.min(max, Math.max(min, ratio));
  return {
    ratio: drawn,
    px: drawn * row,
    min,
    max,
    atMin: drawn <= min,
    atMax: drawn >= max,
  };
}

/** A drag of the bar's handle from `startPos` to `currentPos`, starting at the drawn ratio. */
export function dragBarRatio(
  startRatio: number,
  startPos: number,
  currentPos: number,
  row: number,
): number {
  const min = barFloorRatio(row);
  return computeClampedRatio(
    startRatio,
    startPos,
    currentPos,
    row,
    min * row,
    true,
    Math.max(min, BAR_MAX_RATIO),
  );
}
