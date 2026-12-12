// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { cellKey, columnAt, layoutSheet, mergeHead } from "./sheet-layout";
import type { SheetData } from "./sheet-types";

const sheet = (over: Partial<SheetData> = {}): SheetData => ({
  name: "S",
  rows: 10,
  cols: 4,
  shownRows: 10,
  shownCols: 4,
  cells: [{ r: 0, c: 0, text: "a" }],
  merges: [{ r1: 2, c1: 0, r2: 2, c2: 2 }],
  colWidths: [50, 60, 0, 70],
  frozenRows: 0,
  frozenCols: 0,
  ...over,
});

describe("a sheet's grid layout", () => {
  const layout = layoutSheet(sheet());

  it("places columns by their widths, a hidden one taking none", () => {
    expect(layout.lefts).toEqual([0, 50, 110, 110, 180]);
  });

  it("finds the column at an offset", () => {
    expect([0, 49, 50, 109, 110, 179].map((x) => columnAt(layout.lefts, x))).toEqual([
      0, 0, 1, 1, 3, 3,
    ]);
  });

  it("knows a merge by its top-left cell, and what it covers", () => {
    expect(layout.mergeAt.get(cellKey(2, 0))).toEqual({ r1: 2, c1: 0, r2: 2, c2: 2 });
    expect(layout.covered.has(cellKey(2, 1))).toBe(true);
    expect(layout.covered.has(cellKey(2, 0))).toBe(false);
    expect(mergeHead(layout, 2, 2)).toEqual({ r: 2, c: 0 });
    expect(mergeHead(layout, 3, 2)).toEqual({ r: 3, c: 2 });
  });

  it("widens the row numbers for the last row's digits", () => {
    expect(layoutSheet(sheet({ shownRows: 5000 })).rowHeaderWidth).toBeGreaterThan(
      layout.rowHeaderWidth,
    );
  });
});
