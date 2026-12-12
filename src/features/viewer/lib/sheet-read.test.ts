// SPDX-License-Identifier: MIT
// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  bloatedXlsx,
  BUDGET,
  budgetXlsx,
  hostileXlsx,
  REMOTE_DATA,
  REMOTE_LINK,
  SITE_LINK,
} from "../../../../tests/fixtures/file-apps/xlsx";

import { SHEET_GATE } from "./file-gate";
import { readWorkbook } from "./sheet-read";
import { SheetLimitError, type SheetCell, type SheetData } from "./sheet-types";
import { SHEET_LIMITS } from "./sheet-zip-guard";

// A copy made here: the Buffer's own ArrayBuffer comes from another realm than the test DOM's.
const toArrayBuffer = (bytes: Buffer): ArrayBuffer => new Uint8Array(bytes).buffer;
const at = (sheet: SheetData, r: number, c: number): SheetCell | undefined =>
  sheet.cells.find((cell) => cell.r === r && cell.c === c);

describe("an Excel file on its way to the page", () => {
  it("reads three sheets, their cells as plain data", async () => {
    const { sheets } = await readWorkbook(toArrayBuffer(budgetXlsx()));
    expect(sheets.map((s) => s.name)).toEqual([...BUDGET.sheets]);
    const budget = sheets[0]!;
    expect(at(budget, 0, 0)?.text).toBe(BUDGET.header);
    // The data is cloneable: no live object reaches the page.
    expect(() => structuredClone(sheets)).not.toThrow();
  });

  it("shows a formula's cached result and keeps its source as text", async () => {
    const { sheets } = await readWorkbook(toArrayBuffer(budgetXlsx()));
    const total = at(sheets[0]!, 1, 3)!;
    expect(total.text).toBe(BUDGET.formula.shown);
    expect(total.formula).toBe(BUDGET.formula.text);
    expect(total.num).toBe(true);
    // Nothing is recalculated: the cell below says 17 though its inputs sum otherwise.
    expect(at(sheets[0]!, 3, 3)?.text).toBe("25");
  });

  it("formats numbers and dates by their cell's format", async () => {
    const budget = (await readWorkbook(toArrayBuffer(budgetXlsx()))).sheets[0]!;
    expect(at(budget, 1, 1)?.text).toBe("12.50");
    expect(at(budget, 3, 1)?.text).toBe("25%");
    expect(at(budget, 4, 1)?.text).toMatch(/^12\/9\/2025$|^2025-12-09$|^12-09-25$/);
    expect(at(budget, 4, 2)?.text).toBe("1,234,567.89");
  });

  it("reads merges, column widths and a frozen header row", async () => {
    const budget = (await readWorkbook(toArrayBuffer(budgetXlsx()))).sheets[0]!;
    expect(budget.merges).toContainEqual({ r1: 5, c1: 0, r2: 5, c2: 3 });
    expect(at(budget, 5, 0)?.text).toBe(BUDGET.total);
    expect(budget.frozenRows).toBe(1);
    expect(budget.frozenCols).toBe(0);
    expect(budget.colWidths[0]).toBeGreaterThan(budget.colWidths[1]!);
    expect(budget.rows).toBe(8);
    expect(budget.cols).toBe(4);
  });

  it("keeps a web link, and never loads the external link or data connection it carries", async () => {
    const original = globalThis.fetch;
    const requested: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL) => {
      requested.push(String(input));
      return Promise.reject(new Error("no network"));
    }) as typeof fetch;
    try {
      const budget = (await readWorkbook(toArrayBuffer(budgetXlsx()))).sheets[0]!;
      expect(at(budget, 7, 0)?.link).toBe(SITE_LINK);
      expect(JSON.stringify(budget)).not.toContain(REMOTE_LINK);
      expect(JSON.stringify(budget)).not.toContain(REMOTE_DATA);
      expect(requested).toEqual([]);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("reads a hostile file as inert text: no script link survives, and nothing is evaluated", async () => {
    const hostile = (await readWorkbook(toArrayBuffer(hostileXlsx()))).sheets[0]!;
    const formula = at(hostile, 0, 0)!;
    expect(formula.text).toBe("click me");
    expect(formula.link).toBeUndefined();
    expect(formula.formula).toContain("javascript:");
    expect(at(hostile, 1, 0)?.text).toBe("<script>window.__pwned = 2</script>");
    expect(at(hostile, 3, 0)?.link).toBeUndefined();
    expect(at(hostile, 4, 0)?.link).toBeUndefined();
    expect(at(hostile, 5, 0)?.link).toBe("https://example.com/ok");
    expect(at(hostile, 6, 0)?.link).toBe("mailto:someone@example.com");
    expect((globalThis as { __pwned?: unknown }).__pwned).toBeUndefined();
  });

  it("cuts a used range that claims the whole grid to the gate, with its real size", async () => {
    const hostile = (await readWorkbook(toArrayBuffer(hostileXlsx()))).sheets[0]!;
    expect(hostile.rows).toBe(1_048_576);
    expect(hostile.cols).toBe(16_384);
    expect(hostile.shownRows).toBe(SHEET_GATE.rows);
    expect(hostile.shownCols).toBe(SHEET_GATE.cols);
    expect(hostile.colWidths).toHaveLength(SHEET_GATE.cols);
    // The corner cell is past the gate: it is counted, not carried.
    expect(hostile.cells.every((c) => c.r < SHEET_GATE.rows && c.c < SHEET_GATE.cols)).toBe(true);
  });

  it("stops walking a sheet that holds more cells than its cap", async () => {
    const bytes = toArrayBuffer(budgetXlsx());
    await expect(readWorkbook(bytes, { ...SHEET_LIMITS, cells: 5 })).rejects.toBeInstanceOf(
      SheetLimitError,
    );
    await expect(readWorkbook(bytes, SHEET_LIMITS)).resolves.toBeDefined();
  });

  it("refuses shared strings past their cap before it reads any of them", async () => {
    await expect(
      readWorkbook(toArrayBuffer(bloatedXlsx(SHEET_LIMITS.strings + 1))),
    ).rejects.toBeInstanceOf(SheetLimitError);
  });

  it("fails on a file that is not a workbook", async () => {
    const junk = toArrayBuffer(Buffer.from("PK not really".repeat(8)));
    await expect(readWorkbook(junk)).rejects.toThrow();
  });
});
