// SPDX-License-Identifier: MIT
/** Cell addresses ("C5", "Sheet2!C5"): the grid's last column is XFD and its last row 1,048,576. */
export const MAX_SHEET_ROWS = 1_048_576;
export const MAX_SHEET_COLS = 16_384;

/** The letters of a zero-based column: 0 → A, 26 → AA. */
export function columnLabel(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export const cellAddress = (r: number, c: number): string => `${columnLabel(c)}${r + 1}`;

/** The zero-based cell an address names ("$C$5" too), or null for anything that isn't one. */
export function parseCellAddress(text: string): { r: number; c: number } | null {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(text.trim());
  if (!match) return null;
  let col = 0;
  for (const ch of match[1]!.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  const row = Number(match[2]);
  if (col < 1 || col > MAX_SHEET_COLS || row < 1 || row > MAX_SHEET_ROWS) return null;
  return { r: row - 1, c: col - 1 };
}

/** "Sheet2!C5" or "'My sheet'!C5": a sheet and a cell in it. */
export function parseSheetCellRef(text: string): { sheet: string; address: string } | null {
  const match = /^(?:'((?:[^']|'')+)'|([^!']+))!(.+)$/.exec(text.trim());
  if (!match) return null;
  const cell = parseCellAddress(match[3]!);
  if (!cell) return null;
  return {
    sheet: (match[1] !== undefined ? match[1].replace(/''/g, "'") : match[2])!,
    address: cellAddress(cell.r, cell.c),
  };
}
