// SPDX-License-Identifier: MIT
import type { SheetCell, SheetData, SheetMerge } from "./sheet-types";

/** The grid's fixed sizes, in pixels: a row is one height, a column its own width. */
export const ROW_HEIGHT = 20;
export const HEADER_HEIGHT = 20;

export interface SheetLayout {
  sheet: SheetData;
  /** `lefts[c]` is column c's left edge within the cells; the last entry is the total width. */
  lefts: number[];
  /** The width of the row-number column, wide enough for the last row's digits. */
  rowHeaderWidth: number;
  cells: Map<number, SheetCell>;
  /** A merged range by its top-left cell. */
  mergeAt: Map<number, SheetMerge>;
  /** Cells a merge covers (its top-left cell not among them). */
  covered: Set<number>;
}

/** One number for a cell, for the maps above. */
export const cellKey = (r: number, c: number): number => r * 1024 + c;

export function layoutSheet(sheet: SheetData): SheetLayout {
  const lefts = [0];
  for (let c = 0; c < sheet.shownCols; c += 1) lefts.push(lefts[c]! + (sheet.colWidths[c] ?? 64));
  const cells = new Map<number, SheetCell>();
  for (const cell of sheet.cells) cells.set(cellKey(cell.r, cell.c), cell);
  const mergeAt = new Map<number, SheetMerge>();
  const covered = new Set<number>();
  for (const merge of sheet.merges) {
    mergeAt.set(cellKey(merge.r1, merge.c1), merge);
    for (let r = merge.r1; r <= merge.r2; r += 1)
      for (let c = merge.c1; c <= merge.c2; c += 1)
        if (r !== merge.r1 || c !== merge.c1) covered.add(cellKey(r, c));
  }
  const digits = String(Math.max(sheet.shownRows, 1)).length;
  return {
    sheet,
    lefts,
    rowHeaderWidth: Math.max(34, digits * 8 + 16),
    cells,
    mergeAt,
    covered,
  };
}

/** The top-left cell of the merge `r, c` falls in, or the cell itself. */
export function mergeHead(layout: SheetLayout, r: number, c: number): { r: number; c: number } {
  if (!layout.covered.has(cellKey(r, c))) return { r, c };
  for (const merge of layout.sheet.merges)
    if (r >= merge.r1 && r <= merge.r2 && c >= merge.c1 && c <= merge.c2)
      return { r: merge.r1, c: merge.c1 };
  return { r, c };
}

/** The first column whose right edge is past `x` (binary search over `lefts`). */
export function columnAt(lefts: readonly number[], x: number): number {
  let lo = 0;
  let hi = lefts.length - 2;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lefts[mid + 1]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo);
}
