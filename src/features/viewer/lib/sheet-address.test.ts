// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { cellAddress, columnLabel, parseCellAddress, parseSheetCellRef } from "./sheet-address";

describe("cell addresses", () => {
  it("letters columns the way a sheet does", () => {
    expect([0, 25, 26, 27, 701, 702, 16383].map(columnLabel)).toEqual([
      "A",
      "Z",
      "AA",
      "AB",
      "ZZ",
      "AAA",
      "XFD",
    ]);
    expect(cellAddress(4, 2)).toBe("C5");
  });

  it("reads an address, with or without dollar signs, in any case", () => {
    expect(parseCellAddress("C5")).toEqual({ r: 4, c: 2 });
    expect(parseCellAddress("$c$5")).toEqual({ r: 4, c: 2 });
    expect(parseCellAddress("XFD1048576")).toEqual({ r: 1048575, c: 16383 });
  });

  it("refuses what is not a cell or lies off the grid", () => {
    for (const bad of ["", "5C", "C0", "XFE1", "A1048577", "AAAA1", "C5:D6", "Sheet!C5"])
      expect(parseCellAddress(bad)).toBeNull();
  });

  it("reads a sheet and a cell, quoted when the sheet's name has spaces", () => {
    expect(parseSheetCellRef("Sheet2!C5")).toEqual({ sheet: "Sheet2", address: "C5" });
    expect(parseSheetCellRef("'Q1 plan'!b4")).toEqual({ sheet: "Q1 plan", address: "B4" });
    expect(parseSheetCellRef("'Tom''s'!A1")).toEqual({ sheet: "Tom's", address: "A1" });
    expect(parseSheetCellRef("Sheet2!ZZZZ9")).toBeNull();
    expect(parseSheetCellRef("C5")).toBeNull();
  });
});
