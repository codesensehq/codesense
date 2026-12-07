// SPDX-License-Identifier: MIT
/**
 * Excel file → plain cell data, in the sheet worker (and in tests). The file is untrusted:
 * `checkWorkbookLimits` turns away one built to swell before exceljs sees it, a formula is read
 * for its cached result and its source text and never evaluated, a link survives only when it is
 * a web or mail address, and nothing the file points at (a picture, an external workbook, a data
 * connection) is fetched: exceljs only reads what is inside the zip.
 */
import type { Cell, Worksheet } from "exceljs";
import ExcelJS from "exceljs/dist/exceljs.min.js";

import { SHEET_GATE } from "./file-gate";
import { safeLink } from "./sheet-link";
import { formatDate, formatNumber } from "./sheet-format";
import { SHEET_LIMITS, checkWorkbookLimits, type SheetLimits } from "./sheet-zip-guard";
import { SheetLimitError, type SheetCell, type SheetData, type WorkbookData } from "./sheet-types";

const MAX_TEXT = 2_000;
const MAX_FORMULA = 8_192;
const MAX_FROZEN_ROWS = 50;
const MAX_FROZEN_COLS = 20;
const DEFAULT_COLUMN_PX = 64;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

type Raw = unknown;

interface Shown {
  text: string;
  num?: boolean;
  error?: boolean;
}

/** The text of a plain value in the cell's format. */
function show(value: Raw, format: string | undefined): Shown {
  if (value === null || value === undefined) return { text: "" };
  if (typeof value === "number") return { text: formatNumber(value, format), num: true };
  if (typeof value === "boolean") return { text: value ? "TRUE" : "FALSE" };
  if (value instanceof Date) return { text: formatDate(value, format), num: true };
  if (typeof value === "string") return { text: value };
  if (typeof value === "object" && "error" in value)
    return { text: String(value.error), error: true };
  return { text: "" };
}

function richText(value: Raw): string | null {
  if (value && typeof value === "object" && "richText" in value && Array.isArray(value.richText))
    return value.richText.map((part: { text?: unknown }) => String(part.text ?? "")).join("");
  return null;
}

function toCell(cell: Cell, r: number, c: number): SheetCell | null {
  if (cell.type === ExcelJS.ValueType.Merge) return null;
  const raw = cell.value as Raw;
  if (raw === null || raw === undefined) return null;
  const format = typeof cell.numFmt === "string" ? cell.numFmt : undefined;
  const out: SheetCell = { r, c, text: "" };
  if (cell.type === ExcelJS.ValueType.Formula && typeof raw === "object") {
    const result = (raw as { result?: Raw }).result;
    const shown = show(result ?? "", format);
    Object.assign(out, shown);
    const source = (cell as { formula?: unknown }).formula;
    if (typeof source === "string" && source) out.formula = clip(source, MAX_FORMULA);
  } else if (cell.type === ExcelJS.ValueType.Hyperlink && typeof raw === "object") {
    const link = raw as { text?: Raw; hyperlink?: Raw };
    out.text = richText(link.text) ?? String(link.text ?? link.hyperlink ?? "");
    const safe = safeLink(link.hyperlink);
    if (safe) out.link = safe;
  } else {
    const rich = richText(raw);
    if (rich !== null) out.text = rich;
    else Object.assign(out, show(raw, format));
  }
  out.text = clip(out.text, MAX_TEXT);
  if (!out.text && !out.formula) return null;
  return out;
}

function readSheet(sheet: Worksheet, maxCells: number): SheetData {
  const cells: SheetCell[] = [];
  let rows = 0;
  let cols = 0;
  let visited = 0;
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const r = rowNumber - 1;
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      visited += 1;
      if (visited > maxCells) throw new SheetLimitError("A sheet has too many cells");
      const c = colNumber - 1;
      const read = r < SHEET_GATE.rows && c < SHEET_GATE.cols ? toCell(cell, r, c) : null;
      // The used range is what a person would see as content: a cell with something in it.
      if (
        cell.type !== ExcelJS.ValueType.Merge &&
        cell.value !== null &&
        cell.value !== undefined
      ) {
        rows = Math.max(rows, rowNumber);
        cols = Math.max(cols, colNumber);
      }
      if (read) cells.push(read);
    });
  });
  const shownRows = Math.min(rows, SHEET_GATE.rows);
  const shownCols = Math.min(cols, SHEET_GATE.cols);
  const colWidths: number[] = [];
  for (let c = 0; c < shownCols; c += 1) {
    const column = sheet.getColumn(c + 1);
    colWidths.push(
      column.hidden
        ? 0
        : typeof column.width === "number" && column.width > 0
          ? Math.min(400, Math.max(24, Math.round(column.width * 7 + 5)))
          : DEFAULT_COLUMN_PX,
    );
  }
  const merges = Object.values(
    ((sheet as unknown as { _merges?: Record<string, unknown> })._merges ?? {}) as Record<
      string,
      {
        top?: number;
        left?: number;
        bottom?: number;
        right?: number;
        model?: Record<string, number>;
      }
    >,
  ).flatMap((range) => {
    const m = range.model ?? range;
    const { top, left, bottom, right } = m as Record<string, number | undefined>;
    if (!top || !left || !bottom || !right) return [];
    if (top - 1 >= shownRows || left - 1 >= shownCols) return [];
    return [
      {
        r1: top - 1,
        c1: left - 1,
        r2: Math.min(bottom, shownRows) - 1,
        c2: Math.min(right, shownCols) - 1,
      },
    ];
  });
  const view = sheet.views?.[0] as { state?: string; xSplit?: number; ySplit?: number } | undefined;
  const frozen = view?.state === "frozen";
  return {
    name: sheet.name,
    rows,
    cols,
    shownRows,
    shownCols,
    cells,
    merges,
    colWidths,
    frozenRows: frozen ? Math.min(view?.ySplit ?? 0, MAX_FROZEN_ROWS, shownRows) : 0,
    frozenCols: frozen ? Math.min(view?.xSplit ?? 0, MAX_FROZEN_COLS, shownCols) : 0,
  };
}

/** The sheets of the Excel file in `bytes` as plain data. Hidden sheets are left out, as the
 *  application's own tabs leave them. */
export async function readWorkbook(
  bytes: ArrayBuffer,
  limits: SheetLimits = SHEET_LIMITS,
): Promise<WorkbookData> {
  checkWorkbookLimits(bytes, limits);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const sheets: SheetData[] = [];
  workbook.eachSheet((sheet) => {
    if (sheet.state === "visible") sheets.push(readSheet(sheet, limits.cells));
  });
  if (sheets.length === 0) throw new Error("The workbook has no visible sheet");
  return { sheets };
}
