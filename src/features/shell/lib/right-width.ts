// SPDX-License-Identifier: MIT
/**
 * The right slot's width: one pure clamp, read by the slot and its edge. In a row `row` px wide
 * with the nav `nav` px wide, right draws `ratio` of the row, at least {@link RIGHT_MIN_PX} and at
 * most what leaves main {@link MAIN_KEEP_PX}; when the row can't give both, right keeps its floor
 * and main's tiles fold to rails. It reads the kept ratio and never writes it: only the person's
 * drag or keys on the edge do.
 */

/** The narrowest right draws. */
export const RIGHT_MIN_PX = 240;
/** What right leaves main beside the nav, while the row has room for both. */
export const MAIN_KEEP_PX = 320;

/** The px range right may take in a row `row` wide with the nav `nav` wide. */
export function rightRange(row: number, nav: number): { min: number; max: number } {
  return { min: RIGHT_MIN_PX, max: Math.max(RIGHT_MIN_PX, Math.floor(row - nav - MAIN_KEEP_PX)) };
}

/** Right's drawn width: `clamp(ratio·row, 240, row − nav − 320)`, the floor winning. */
export function rightWidth(row: number, nav: number, ratio: number): number {
  const { min, max } = rightRange(row, nav);
  return Math.max(min, Math.min(max, Math.round(ratio * row)));
}

/** The share of a row `row` px wide that right draws (`rightWidth` over the row): main's share is
 *  what is left, which right's edge reads and its drag writes until it lets go. With the row not
 *  yet measured, the kept ratio as it is. */
export function rightShare(row: number, nav: number, ratio: number): number {
  return row > 0 ? rightWidth(row, nav, ratio) / row : ratio;
}
