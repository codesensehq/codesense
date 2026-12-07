// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { bloatedXlsx, budgetXlsx } from "../../../../tests/fixtures/file-apps/xlsx";

import { SheetLimitError } from "./sheet-types";
import { checkWorkbookLimits, SHEET_LIMITS } from "./sheet-zip-guard";

const buffer = (bytes: Buffer): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

describe("the limits a workbook is held to before it is read", () => {
  it("lets an ordinary workbook through", () => {
    expect(() => checkWorkbookLimits(buffer(budgetXlsx()))).not.toThrow();
  });

  it("turns away shared strings that unpack past their cap, by the zip's own directory", () => {
    const bloated = bloatedXlsx(SHEET_LIMITS.strings + 1);
    // A few KB of file for 16 MB of text.
    expect(bloated.length).toBeLessThan(100_000);
    expect(() => checkWorkbookLimits(buffer(bloated))).toThrow(SheetLimitError);
  });

  it("turns away a worksheet, the total, and too many parts at their caps", () => {
    const file = buffer(budgetXlsx());
    expect(() => checkWorkbookLimits(file, { ...SHEET_LIMITS, sheet: 10 })).toThrow(
      SheetLimitError,
    );
    expect(() => checkWorkbookLimits(file, { ...SHEET_LIMITS, total: 10 })).toThrow(
      SheetLimitError,
    );
    expect(() => checkWorkbookLimits(file, { ...SHEET_LIMITS, entries: 2 })).toThrow(
      SheetLimitError,
    );
  });

  it("calls a file that is not a zip unreadable, not too large", () => {
    const text = new TextEncoder().encode("not a workbook, only text ".repeat(10));
    expect(() => checkWorkbookLimits(buffer(Buffer.from(text)))).toThrow(/zip/i);
    expect(() => checkWorkbookLimits(buffer(Buffer.from(text)))).not.toThrow(SheetLimitError);
  });
});
