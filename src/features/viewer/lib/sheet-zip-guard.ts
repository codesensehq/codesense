// SPDX-License-Identifier: MIT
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
  entries: 5_000,
  total: 256 * MB,
  sheet: 48 * MB,
  sheets: 96 * MB,
  strings: 16 * MB,
  cells: 2_000_000,
};

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

/** Throws `SheetLimitError` when the zip in `bytes` declares more than `limits` allow, and a
 *  plain Error when it isn't a readable zip. */
export function checkWorkbookLimits(bytes: ArrayBuffer, limits: SheetLimits = SHEET_LIMITS): void {
  const view = new DataView(bytes);
  let end = -1;
  for (let i = bytes.byteLength - 22; i >= Math.max(0, bytes.byteLength - 22 - 0xffff); i -= 1) {
    if (view.getUint32(i, true) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("Not a zip file");
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  let offset = view.getUint32(end + 16, true);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff)
    throw new Error("A zip64 workbook is not supported");
  if (count > limits.entries) throw new SheetLimitError(`The workbook has ${count} parts`);
  if (offset + size > end) throw new Error("The zip directory is out of range");
  let total = 0;
  let sheets = 0;
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== CENTRAL)
      throw new Error("The zip directory is damaged");
    const unpacked = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const name = decoder.decode(new Uint8Array(bytes, offset + 46, nameLength)).toLowerCase();
    total += unpacked;
    if (total > limits.total) throw new SheetLimitError("The workbook unpacks too large");
    if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
      sheets += unpacked;
      if (unpacked > limits.sheet || sheets > limits.sheets)
        throw new SheetLimitError("A worksheet unpacks too large");
    } else if (name === "xl/sharedstrings.xml" && unpacked > limits.strings) {
      throw new SheetLimitError("The shared strings unpack too large");
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
}
