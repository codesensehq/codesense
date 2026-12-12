// SPDX-License-Identifier: MIT
import { parseCellAddress } from "./sheet-address";
import type { RevealTarget } from "./tile-file-reveal";

export interface SheetReveal {
  /** The sheet to open. */
  sheet: number;
  /** The cell to select in it (zero-based), when it can be shown. */
  cell: { r: number; c: number } | null;
  /** Why the open fell back to the first sheet or no cell, in plain words. */
  note: string | null;
}

interface SheetSize {
  name: string;
  shownRows: number;
  shownCols: number;
}

const inShown = (sheet: SheetSize, cell: { r: number; c: number }) =>
  cell.r < sheet.shownRows && cell.c < sheet.shownCols;

/**
 * Where an agent's `at` (`Sheet2!C5`) lands in a workbook. A sheet the file doesn't have, or a
 * cell the grid doesn't draw, is not an error: the first sheet (or the named one, with no cell)
 * opens and a plain note says why. A line or page means nothing to a sheet and is left alone.
 */
export function resolveSheetReveal(
  sheets: readonly SheetSize[],
  target: RevealTarget,
): SheetReveal | null {
  if ("line" in target || "page" in target) return null;
  const first = sheets[0]!;
  if ("heading" in target) {
    const cell = parseCellAddress(target.heading);
    if (cell && inShown(first, cell)) return { sheet: 0, cell, note: null };
    return {
      sheet: 0,
      cell: null,
      note: `“${target.heading}” is not a cell. Use Sheet!A1. Showing ${first.name}.`,
    };
  }
  const { sheet: name, address } = target.cell;
  const wanted = name.toLowerCase();
  let index = sheets.findIndex((s) => s.name === name);
  if (index < 0) index = sheets.findIndex((s) => s.name.toLowerCase() === wanted);
  if (index < 0)
    return {
      sheet: 0,
      cell: null,
      note: `There is no sheet “${name}” in this file. Showing ${first.name}.`,
    };
  const cell = parseCellAddress(address)!;
  if (!inShown(sheets[index]!, cell))
    return {
      sheet: index,
      cell: null,
      note: `${address} is past the part of “${sheets[index]!.name}” that is shown.`,
    };
  return { sheet: index, cell, note: null };
}
