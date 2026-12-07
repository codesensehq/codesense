// SPDX-License-Identifier: MIT
import { zip } from "./zip";

/**
 * Excel files for the viewer's tests, built when a test runs (no binary is committed).
 *
 * `budgetXlsx` is a plain three-sheet workbook: formulas with cached values, a merge, a frozen
 * header row, number formats, a web link, and an external link and a data connection that the
 * viewer must never load. `hostileXlsx` carries everything an untrusted file might: a formula
 * that builds a script link, script-looking text, links that are not web addresses, and a used
 * range that claims the whole grid.
 */

export const REMOTE_LINK = "https://remote-sheet.invalid/other.xlsx";
export const REMOTE_DATA = "https://remote-data.invalid/feed";
export const SITE_LINK = "https://example.com/budget";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

export const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A cell: a string, a number, or a formula with its cached result. `style` indexes `STYLES`. */
export type TestCell =
  | string
  | number
  | { formula: string; result: string | number; style?: number }
  | { value: string | number; style: number };

export interface TestSheet {
  name: string;
  /** Rows of cells from A1; `null` leaves a gap. */
  rows: (TestCell | null)[][];
  /** Cells at a given address instead of a row of the grid, such as a far corner. */
  at?: Record<string, TestCell>;
  merges?: string[];
  frozenRows?: number;
  frozenCols?: number;
  /** Column widths in characters, from column A. */
  widths?: number[];
  /** Hyperlinks by address; each becomes an external relationship. */
  links?: Record<string, string>;
  dimension?: string;
}

/** Style indexes of `STYLES`: General, 0.00, 0%, a date, #,##0.00. */
export const STYLE = { general: 0, fixed2: 1, percent: 2, date: 3, thousands: 4 } as const;

const STYLES =
  `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="${MAIN}">` +
  `<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>` +
  `<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="5">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
  `</cellXfs></styleSheet>`;

const columnLetters = (index: number): string => {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

class Strings {
  readonly list: string[] = [];
  private readonly index = new Map<string, number>();
  of(text: string): number {
    let i = this.index.get(text);
    if (i === undefined) {
      i = this.list.length;
      this.list.push(text);
      this.index.set(text, i);
    }
    return i;
  }
}

function cellXml(address: string, cell: TestCell, strings: Strings): string {
  if (typeof cell === "string") return `<c r="${address}" t="s"><v>${strings.of(cell)}</v></c>`;
  if (typeof cell === "number") return `<c r="${address}"><v>${cell}</v></c>`;
  if ("formula" in cell) {
    const style = cell.style ? ` s="${cell.style}"` : "";
    return typeof cell.result === "string"
      ? `<c r="${address}"${style} t="str"><f>${escapeXml(cell.formula)}</f><v>${escapeXml(cell.result)}</v></c>`
      : `<c r="${address}"${style}><f>${escapeXml(cell.formula)}</f><v>${cell.result}</v></c>`;
  }
  return typeof cell.value === "string"
    ? `<c r="${address}" s="${cell.style}" t="s"><v>${strings.of(cell.value)}</v></c>`
    : `<c r="${address}" s="${cell.style}"><v>${cell.value}</v></c>`;
}

function sheetXml(sheet: TestSheet, strings: Strings, linkIds: Record<string, string>): string {
  const rows = new Map<number, string[]>();
  const put = (row: number, xml: string) => rows.set(row, [...(rows.get(row) ?? []), xml]);
  sheet.rows.forEach((cells, r) =>
    cells.forEach((cell, c) => {
      if (cell !== null) put(r + 1, cellXml(`${columnLetters(c)}${r + 1}`, cell, strings));
    }),
  );
  for (const [address, cell] of Object.entries(sheet.at ?? {})) {
    put(Number(/\d+/.exec(address)![0]), cellXml(address, cell, strings));
  }
  const body = [...rows.entries()]
    .sort(([a], [b]) => a - b)
    .map(([row, cells]) => `<row r="${row}">${cells.join("")}</row>`)
    .join("");
  const frozen = (sheet.frozenRows ?? 0) > 0 || (sheet.frozenCols ?? 0) > 0;
  const top = `${columnLetters(sheet.frozenCols ?? 0)}${(sheet.frozenRows ?? 0) + 1}`;
  const pane = frozen
    ? `<pane${sheet.frozenCols ? ` xSplit="${sheet.frozenCols}"` : ""}${
        sheet.frozenRows ? ` ySplit="${sheet.frozenRows}"` : ""
      } topLeftCell="${top}" activePane="bottomRight" state="frozen"/>`
    : "";
  const cols = sheet.widths
    ? `<cols>${sheet.widths
        .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
        .join("")}</cols>`
    : "";
  const merges = sheet.merges?.length
    ? `<mergeCells count="${sheet.merges.length}">${sheet.merges
        .map((m) => `<mergeCell ref="${m}"/>`)
        .join("")}</mergeCells>`
    : "";
  const links = Object.keys(linkIds).length
    ? `<hyperlinks>${Object.entries(linkIds)
        .map(([address, id]) => `<hyperlink ref="${address}" r:id="${id}"/>`)
        .join("")}</hyperlinks>`
    : "";
  return (
    `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="${MAIN}" xmlns:r="${REL}">` +
    (sheet.dimension ? `<dimension ref="${sheet.dimension}"/>` : "") +
    `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>` +
    cols +
    `<sheetData>${body}</sheetData>${merges}${links}</worksheet>`
  );
}

export interface WorkbookOptions {
  /** An external workbook link and a data connection, which a viewer must not open. */
  remote?: boolean;
  /** Extra bytes of text in the shared strings, to pass a size cap. */
  paddingStrings?: number;
}

export function workbook(sheets: TestSheet[], options: WorkbookOptions = {}): Buffer {
  const strings = new Strings();
  const entries: Record<string, string | Uint8Array> = {};
  sheets.forEach((sheet, i) => {
    const linkIds: Record<string, string> = {};
    const rels = Object.entries(sheet.links ?? {}).map(([address, target], n) => {
      linkIds[address] = `rIdLink${n}`;
      return `<Relationship Id="rIdLink${n}" Type="${REL}/hyperlink" Target="${escapeXml(target)}" TargetMode="External"/>`;
    });
    entries[`xl/worksheets/sheet${i + 1}.xml`] = sheetXml(sheet, strings, linkIds);
    if (rels.length)
      entries[`xl/worksheets/_rels/sheet${i + 1}.xml.rels`] =
        `<?xml version="1.0"?><Relationships xmlns="${PKG_REL}">${rels.join("")}</Relationships>`;
  });
  if (options.paddingStrings) strings.of("a".repeat(options.paddingStrings));
  const override = (part: string, type: string) =>
    `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`;
  entries["[Content_Types].xml"] =
    `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    override("/xl/workbook.xml", "sheet.main") +
    override("/xl/styles.xml", "styles") +
    override("/xl/sharedStrings.xml", "sharedStrings") +
    sheets.map((_, i) => override(`/xl/worksheets/sheet${i + 1}.xml`, "worksheet")).join("") +
    (options.remote
      ? override("/xl/connections.xml", "connections") +
        override("/xl/externalLinks/externalLink1.xml", "externalLink")
      : "") +
    `</Types>`;
  entries["_rels/.rels"] =
    `<?xml version="1.0"?><Relationships xmlns="${PKG_REL}">` +
    `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  entries["xl/workbook.xml"] =
    `<?xml version="1.0"?><workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets>` +
    sheets
      .map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rIdSheet${i + 1}"/>`)
      .join("") +
    `</sheets>` +
    (options.remote ? `<externalReferences><externalReference r:id="rIdExt1"/></externalReferences>` : "") +
    `</workbook>`;
  entries["xl/_rels/workbook.xml.rels"] =
    `<?xml version="1.0"?><Relationships xmlns="${PKG_REL}">` +
    sheets
      .map(
        (_, i) =>
          `<Relationship Id="rIdSheet${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join("") +
    `<Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rIdStrings" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>` +
    (options.remote
      ? `<Relationship Id="rIdExt1" Type="${REL}/externalLink" Target="externalLinks/externalLink1.xml"/>` +
        `<Relationship Id="rIdConn" Type="${REL}/connections" Target="connections.xml"/>`
      : "") +
    `</Relationships>`;
  entries["xl/styles.xml"] = STYLES;
  entries["xl/sharedStrings.xml"] =
    `<?xml version="1.0"?><sst xmlns="${MAIN}" count="${strings.list.length}" uniqueCount="${strings.list.length}">` +
    strings.list.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join("") +
    `</sst>`;
  if (options.remote) {
    entries["xl/externalLinks/externalLink1.xml"] =
      `<?xml version="1.0"?><externalLink xmlns="${MAIN}"><externalBook xmlns:r="${REL}" r:id="rId1">` +
      `<sheetNames><sheetName val="Other"/></sheetNames></externalBook></externalLink>`;
    entries["xl/externalLinks/_rels/externalLink1.xml.rels"] =
      `<?xml version="1.0"?><Relationships xmlns="${PKG_REL}">` +
      `<Relationship Id="rId1" Type="${REL}/externalLinkPath" Target="${REMOTE_LINK}" TargetMode="External"/></Relationships>`;
    entries["xl/connections.xml"] =
      `<?xml version="1.0"?><connections xmlns="${MAIN}"><connection id="1" name="Feed" type="4" refreshedVersion="6">` +
      `<webPr url="${REMOTE_DATA}"/></connection></connections>`;
  }
  return zip(entries);
}

/** Cell texts the budget workbook's tests look for. */
export const BUDGET = {
  sheets: ["Budget", "Sheet2", "Notes"],
  header: "Item",
  total: "Totals",
  note: "Reviewed by finance",
  /** The cell `at:"Sheet2!C5"` lands on, and its text. */
  target: { sheet: "Sheet2", address: "C5", text: "Target hit" },
  /** The formula of Budget!D2, whose cached value is 30. */
  formula: { address: "D2", text: "B2+C2", shown: "30" },
} as const;

/** Three sheets: a budget with formulas, a merge, a frozen header row, number formats and a web
 *  link; a forecast whose C5 an agent can ask for; and notes. Carries an external link and a data
 *  connection that must not load. */
export function budgetXlsx(): Buffer {
  return workbook(
    [
      {
        name: "Budget",
        frozenRows: 1,
        widths: [22, 10, 10, 12],
        rows: [
          ["Item", "Q1", "Q2", "Total"],
          ["Licences", { value: 12.5, style: STYLE.fixed2 }, 17.5, { formula: "B2+C2", result: 30 }],
          ["Support", 8, 9, { formula: "SUM(B3:C3)", result: 17 }],
          ["Share", { value: 0.25, style: STYLE.percent }, 0, { formula: "B4*100", result: 25 }],
          ["Start", { value: 46000, style: STYLE.date }, { value: 1234567.891, style: STYLE.thousands }],
          ["Totals"],
          [],
          ["Open the budget"],
        ],
        merges: ["A6:D6"],
        links: { A8: SITE_LINK },
      },
      {
        name: "Sheet2",
        rows: [
          ["Region", "Units", "Forecast"],
          ["North", 10, { formula: "B2*2", result: 20 }],
          ["South", 12, { formula: "B3*2", result: 24 }],
          [],
          [null, null, "Target hit"],
        ],
      },
      { name: "Notes", widths: [30], rows: [["Reviewed by finance"], ["Second line"]] },
    ],
    { remote: true },
  );
}

/** A workbook that is hostile in the ways a spreadsheet can be: a formula that builds a script
 *  link, text that looks like markup, links that open nothing safe, and a used range that claims
 *  the whole grid (a cell in its far corner). */
export function hostileXlsx(): Buffer {
  return workbook(
    [
      {
        name: "Hostile",
        dimension: "A1:XFD1048576",
        rows: [
          [{ formula: 'HYPERLINK("javascript:window.__pwned=1","click me")', result: "click me" }],
          ["<script>window.__pwned = 2</script>"],
          ['<img src="https://remote-image.invalid/p.png" onerror="window.__pwned=3">'],
          ["script link"],
          ["file link"],
          ["web link"],
          ["mail link"],
        ],
        at: { XFD1048576: "far corner" },
        links: {
          A4: "javascript:window.__pwned=4",
          A5: "file:///etc/passwd",
          A6: "https://example.com/ok",
          A7: "mailto:someone@example.com",
        },
      },
    ],
    { remote: true },
  );
}

/** One long sheet with a frozen header row: `rows` rows of a label and a number. */
export function tallXlsx(rows = 400): Buffer {
  return workbook([
    {
      name: "Long",
      frozenRows: 1,
      rows: [["Header", "Value"], ...Array.from({ length: rows }, (_, i) => [`Row ${i + 2}`, i])],
    },
  ]);
}

/** A workbook whose shared strings are `bytes` long once unpacked (a few KB packed): a file the
 *  viewer must refuse by its declared sizes, before it reads any of it. */
export const bloatedXlsx = (bytes: number) =>
  workbook([{ name: "Big", rows: [["x"]] }], { paddingStrings: bytes });

export { overGateBytes } from "./docx";
