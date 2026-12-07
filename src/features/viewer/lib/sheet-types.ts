// SPDX-License-Identifier: MIT
/**
 * What the Excel worker hands the page: plain data, never a live object. Every number is
 * zero-based. A cell carries the text to draw (a number already in its format, a formula's cached
 * result) and, apart from it, the formula's own text, which is only ever shown as text.
 */
export interface SheetCell {
  r: number;
  c: number;
  /** The text the cell shows. */
  text: string;
  /** A number or a date: drawn against the right edge. */
  num?: boolean;
  /** A formula's source, without the leading "=". */
  formula?: string;
  /** A web or mail address the cell links to (never any other kind). */
  link?: string;
  /** An error value such as #DIV/0!. */
  error?: boolean;
}

/** A merged range, as its top-left and bottom-right cells. */
export interface SheetMerge {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface SheetData {
  name: string;
  /** The used range: how many rows and columns the file's cells reach. */
  rows: number;
  cols: number;
  /** How many of them the grid draws (the viewer's gate); the cells are cut to this. */
  shownRows: number;
  shownCols: number;
  cells: SheetCell[];
  merges: SheetMerge[];
  /** Pixel widths of the shown columns; 0 for a hidden one. */
  colWidths: number[];
  frozenRows: number;
  frozenCols: number;
}

export interface WorkbookData {
  sheets: SheetData[];
}

/** Why a workbook could not be shown: past a hard limit (too large) or unreadable (failed). */
export class SheetLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SheetLimitError";
  }
}

export type SheetWorkerRequest = { id: number; bytes: ArrayBuffer };
export type SheetWorkerResponse =
  | { id: number; ok: true; workbook: WorkbookData }
  | { id: number; ok: false; error: string; tooLarge: boolean };
