// SPDX-License-Identifier: MIT
import { OFFICE_LIMITS, zipEntries } from "./office-zip";
import { SheetLimitError } from "./sheet-types";

/**
 * The hard limits a workbook is held to before any of it is unpacked. An xlsx is a zip, and a zip
 * says in its directory how large each part is once unpacked, so a file built to swell (a few KB
 * that unpack to gigabytes) is turned away by its own directory. The parser is old and the file
 * untrusted, so these sit in front of it; the worker's time limit is the backstop for a directory
 * that lies.
 */
const MB = 1024 * 1024;

export interface SheetLimits {
  /** Parts in the zip. */
  entries: number;
  /** All parts, unpacked. */
  total: number;
  /** One worksheet's XML, unpacked. */
  sheet: number;
  /** All worksheets' XML together. */
  sheets: number;
  /** The shared strings part, unpacked. */
  strings: number;
  /** Cells with content on one sheet, counted as they are read. */
  cells: number;
}

export const SHEET_LIMITS: SheetLimits = {
  // The package limits every Office file is held to; the rest are a workbook's own.
  entries: OFFICE_LIMITS.entries,
  total: OFFICE_LIMITS.total,
  sheet: 48 * MB,
  sheets: 96 * MB,
  strings: 16 * MB,
  cells: 2_000_000,
};

/** Throws `SheetLimitError` when the zip in `bytes` declares more than `limits` allow, and a
 *  plain Error when it isn't a readable zip. */
export function checkWorkbookLimits(bytes: ArrayBuffer, limits: SheetLimits = SHEET_LIMITS): void {
  const limit = (message: string) => new SheetLimitError(message.replace("file", "workbook"));
  let total = 0;
  let sheets = 0;
  for (const { name, unpacked } of zipEntries(bytes, limits.entries, limit)) {
    total += unpacked;
    if (total > limits.total) throw new SheetLimitError("The workbook unpacks too large");
    if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
      sheets += unpacked;
      if (unpacked > limits.sheet || sheets > limits.sheets)
        throw new SheetLimitError("A worksheet unpacks too large");
    } else if (name === "xl/sharedstrings.xml" && unpacked > limits.strings) {
      throw new SheetLimitError("The shared strings unpack too large");
    }
  }
}
