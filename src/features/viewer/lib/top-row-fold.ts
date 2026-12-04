// SPDX-License-Identifier: MIT
/**
 * Which of a top-row cell's pills show and which fold into its "+N", from what fits: the pills'
 * measured widths against the room the cell leaves them. The active pill never folds; the others
 * fold last first, before any pill would clip. Only when no other pill fits beside it does the
 * active one give way, truncating down to its floor (the caller's CSS does that part).
 */

export interface TopRowFoldInput {
  /** Each pill's natural width in CSS px, in strip order; null for one not measured yet. */
  widths: readonly (number | null)[];
  /** The active pill's index, or -1 when none of them is active. */
  active: number;
  /** The room the pills and their "+N" have, in CSS px. */
  room: number;
  /** The gap between two pills, and between the last pill and "+N". */
  gap: number;
  /** The "+N" pill's width. */
  foldWidth: number;
}

/** The indexes of the pills that show, in strip order. A pill not measured yet shows, so it can
 *  be measured: until every width is known, every pill shows. */
export function foldToFit({ widths, active, room, gap, foldWidth }: TopRowFoldInput): number[] {
  const all = widths.map((_, i) => i);
  if (widths.some((w) => w === null)) return all;
  const known = widths as readonly number[];
  if (span(known, gap) <= room) return all;
  // With a fold: the active pill and "+N" take their room first, then the others in order.
  let used = foldWidth + (active >= 0 ? known[active] + gap : 0);
  const shown = new Set(active >= 0 ? [active] : []);
  for (const i of all) {
    if (i === active) continue;
    if (used + known[i] + gap > room) break;
    used += known[i] + gap;
    shown.add(i);
  }
  return all.filter((i) => shown.has(i));
}

/** The width of `widths` laid out in a row with `gap` between each two. */
function span(widths: readonly number[], gap: number): number {
  if (widths.length === 0) return 0;
  return widths.reduce((sum, w) => sum + w, 0) + gap * (widths.length - 1);
}
