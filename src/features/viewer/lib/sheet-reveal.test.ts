// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { resolveSheetReveal } from "./sheet-reveal";
import { parseReveal } from "./tile-file-reveal";

const SHEETS = [
  { name: "Budget", shownRows: 8, shownCols: 4 },
  { name: "Sheet2", shownRows: 5, shownCols: 3 },
];

describe("parseReveal, for an Excel file's cell", () => {
  it("reads Sheet!Cell, quoted when the sheet's name has spaces", () => {
    expect(parseReveal("Sheet2!C5")).toEqual({ cell: { sheet: "Sheet2", address: "C5" } });
    expect(parseReveal(" 'Q1 plan'!b4 ")).toEqual({ cell: { sheet: "Q1 plan", address: "B4" } });
  });

  it("leaves lines, pages and headings as they were", () => {
    expect(parseReveal("42")).toEqual({ line: 42 });
    expect(parseReveal("page=3")).toEqual({ page: 3 });
    expect(parseReveal("Sheet2!ZZZZ9")).toEqual({ heading: "Sheet2!ZZZZ9" });
    expect(parseReveal("Goals")).toEqual({ heading: "Goals" });
  });
});

describe("where an agent's open lands in a workbook", () => {
  it("opens the named sheet with the cell selected", () => {
    expect(resolveSheetReveal(SHEETS, { cell: { sheet: "Sheet2", address: "C5" } })).toEqual({
      sheet: 1,
      cell: { r: 4, c: 2 },
      note: null,
    });
  });

  it("matches a sheet's name in any case", () => {
    expect(resolveSheetReveal(SHEETS, { cell: { sheet: "sheet2", address: "A1" } })?.sheet).toBe(1);
  });

  it("falls back to the first sheet, with a plain note, for a sheet that isn't there", () => {
    const reveal = resolveSheetReveal(SHEETS, { cell: { sheet: "Nope", address: "A1" } });
    expect(reveal).toMatchObject({ sheet: 0, cell: null });
    expect(reveal?.note).toBe("There is no sheet “Nope” in this file. Showing Budget.");
  });

  it("opens the sheet without a cell, and says so, for one past what the grid draws", () => {
    const reveal = resolveSheetReveal(SHEETS, { cell: { sheet: "Sheet2", address: "C99" } });
    expect(reveal).toMatchObject({ sheet: 1, cell: null });
    expect(reveal?.note).toContain("C99");
  });

  it("reads a bare cell as one of the first sheet, and a heading that isn't one with a note", () => {
    expect(resolveSheetReveal(SHEETS, { heading: "B4" })).toEqual({
      sheet: 0,
      cell: { r: 3, c: 1 },
      note: null,
    });
    expect(resolveSheetReveal(SHEETS, { heading: "Goals" })).toMatchObject({
      sheet: 0,
      cell: null,
      note: "“Goals” is not a cell. Use Sheet!A1. Showing Budget.",
    });
  });

  it("leaves a line or a page alone", () => {
    expect(resolveSheetReveal(SHEETS, { line: 3 })).toBeNull();
    expect(resolveSheetReveal(SHEETS, { page: 3 })).toBeNull();
  });
});
