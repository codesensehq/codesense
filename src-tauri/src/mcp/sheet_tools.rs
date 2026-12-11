// SPDX-License-Identifier: MIT
//! `sheet_read` and `sheet_write`: an agent reads a range of a spreadsheet and writes cells, in
//! `.xlsx` workbooks (through `codesense_office`, which rewrites only the worksheet it changes) and
//! `.csv` / `.tsv` tables. The tools' gate, path checks and the window's part (the writer's name,
//! the open tile's reload and reveal) are the handler's; this is the reading and writing.

use std::collections::BTreeMap;
use std::path::Path;

use codesense_office::xlsx::{self, CellEdit, CellRef, Range, Value};
use codesense_office::{calc, delimited, Guard, Package};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Value as Json};

/// The most cells one read returns or one write changes.
pub const MAX_CELLS: u64 = 10_000;

/// `sheet_read` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetReadParams {
    /// The spreadsheet's absolute path (`.xlsx`, `.csv` or `.tsv`).
    pub path: String,
    /// The cells to read: `A1:D20`, `Sheet2!B2:C9`, `'My sheet'!A1:F50` or one cell like `C5`.
    /// Without a sheet name, the first sheet.
    pub range: String,
}

/// `sheet_write` inputs.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SheetWriteParams {
    /// The spreadsheet's absolute path (`.xlsx`, `.csv` or `.tsv`).
    pub path: String,
    /// The sheet to write, by name; the first sheet when omitted. Not used for `.csv` / `.tsv`.
    #[serde(default)]
    pub sheet: Option<String>,
    /// The cells to set, by address: a number, text, true/false, null to clear, or text that
    /// starts with `=` for a formula (`"=SUM(B2:B9)"`). Example: `{"B2": 1200, "C2": "paid"}`.
    pub cells: BTreeMap<String, Json>,
}

/// What kind of spreadsheet `path` is, by its extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SheetKind {
    Workbook,
    Delimited(char),
}

pub fn kind_of(path: &str) -> Result<SheetKind, String> {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".xlsx") {
        Ok(SheetKind::Workbook)
    } else if lower.ends_with(".csv") || lower.ends_with(".tsv") {
        Ok(SheetKind::Delimited(delimited::delimiter_for(path)))
    } else {
        Err("sheet tools read and write .xlsx, .csv and .tsv files".into())
    }
}

fn size(range: &Range) -> u64 {
    u64::from(range.end.row - range.start.row + 1) * u64::from(range.end.col - range.start.col + 1)
}

fn json_of(value: &Value) -> Json {
    match value {
        Value::Empty => Json::Null,
        Value::Number(n) => json!(n),
        Value::Text(t) => json!(t),
        Value::Bool(b) => json!(b),
        Value::Error(e) => json!(e),
    }
}

/// Reads `range` of the spreadsheet at `path` (already checked): `{sheet, range, rows, formulas,
/// computed}`, `rows` the range's values row by row (null for an empty cell; a formula's computed
/// value, or `{"unsupported": "FUNC"}` when it uses a function the engine does not have),
/// `formulas` each formula cell's formula by address, `computed` false for a workbook too large to
/// compute (its formulas then show their cached values).
pub fn read(path: &Path, range: &str) -> Result<Json, String> {
    let range = Range::parse(range)?;
    if size(&range) > MAX_CELLS {
        return Err(format!(
            "a read is at most {MAX_CELLS} cells; read a smaller range"
        ));
    }
    let width = (range.end.col - range.start.col + 1) as usize;
    let height = (range.end.row - range.start.row + 1) as usize;
    let mut rows = vec![vec![Json::Null; width]; height];
    let mut formulas = serde_json::Map::new();
    let mut computed = true;
    let sheet = match kind_of(&path.to_string_lossy())? {
        SheetKind::Workbook => {
            let pkg = Package::open(path, &Guard::DEFAULT).map_err(|e| e.to_string())?;
            let read = calc::read(&pkg, &range).map_err(|e| e.to_string())?;
            computed = read.computed;
            for cell in read.cells {
                let (r, c) = (cell.at.row - range.start.row, cell.at.col - range.start.col);
                rows[r as usize][c as usize] = match read.unsupported.get(&cell.at) {
                    Some(name) => json!({ "unsupported": name }),
                    None => json_of(&cell.value),
                };
                if let Some(f) = cell.formula {
                    formulas.insert(cell.at.name(), json!(format!("={f}")));
                }
            }
            Some(read.sheet)
        }
        SheetKind::Delimited(delimiter) => {
            let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
            let table = delimited::parse(&text, delimiter);
            for (r, out) in rows.iter_mut().enumerate() {
                let Some(row) = table.get(range.start.row as usize - 1 + r) else {
                    break;
                };
                for (c, slot) in out.iter_mut().enumerate() {
                    match row.get(range.start.col as usize - 1 + c) {
                        Some(text) if !str::is_empty(text) => *slot = json!(text),
                        _ => {}
                    }
                }
            }
            None
        }
    };
    let name = |at: CellRef| at.name();
    Ok(json!({
        "sheet": sheet,
        "range": format!("{}:{}", name(range.start), name(range.end)),
        "rows": rows,
        "formulas": formulas,
        "computed": computed,
    }))
}

/// The edits `cells` asks for, checked: each address a cell, each value one a cell can hold.
pub fn edits_of(cells: &BTreeMap<String, Json>) -> Result<Vec<CellEdit>, String> {
    if cells.is_empty() {
        return Err("cells is empty: pass at least one address and value".into());
    }
    if cells.len() as u64 > MAX_CELLS {
        return Err(format!("a write is at most {MAX_CELLS} cells"));
    }
    cells
        .iter()
        .map(|(address, value)| {
            let at = CellRef::parse(address)
                .ok_or_else(|| format!("{address:?} is not a cell address like B2"))?;
            let (value, formula) = match value {
                Json::Null => (Value::Empty, None),
                Json::Bool(b) => (Value::Bool(*b), None),
                Json::Number(n) => (
                    Value::Number(n.as_f64().ok_or("number out of range")?),
                    None,
                ),
                Json::String(s) if s.starts_with('=') && s.len() > 1 => {
                    (Value::Empty, Some(s[1..].to_string()))
                }
                Json::String(s) => (Value::Text(s.clone()), None),
                _ => {
                    return Err(format!(
                        "{address}: a cell holds a number, text, true/false or null"
                    ))
                }
            };
            Ok(CellEdit { at, value, formula })
        })
        .collect()
}

/// A cell's text in a delimited table: numbers as written, booleans as TRUE/FALSE, a formula as
/// its `=` text (a table does not compute).
fn delimited_text(edit: &CellEdit) -> String {
    if let Some(f) = &edit.formula {
        return format!("={f}");
    }
    match &edit.value {
        Value::Empty => String::new(),
        Value::Number(n) => n.to_string(),
        Value::Text(t) | Value::Error(t) => t.clone(),
        Value::Bool(b) => (if *b { "TRUE" } else { "FALSE" }).to_string(),
    }
}

/// The block `edits` span, as `B1:C2`.
fn span(edits: &[CellEdit]) -> String {
    let corner = |pick: fn(u32, u32) -> u32| CellRef {
        row: edits.iter().map(|e| e.at.row).reduce(pick).unwrap_or(1),
        col: edits.iter().map(|e| e.at.col).reduce(pick).unwrap_or(1),
    };
    format!("{}:{}", corner(u32::min).name(), corner(u32::max).name())
}

/// Writes `edits` to the spreadsheet at `path` (already checked), refusing when the file changed
/// since it was read. `write_text` writes a delimited table's new text (the app's content writer).
/// Returns `{sheet, range, recomputed}`: the sheet written (null for a table), the block the edits
/// span, and how many formula cells got a new value (`recomputed: null` for a workbook too large
/// to compute, whose formulas Excel recomputes on open).
pub fn write(
    path: &Path,
    sheet: Option<&str>,
    edits: &[CellEdit],
    write_text: impl FnOnce(&str, &str) -> Result<(), String>,
) -> Result<Json, String> {
    let (written, recomputed) = match kind_of(&path.to_string_lossy())? {
        SheetKind::Workbook => {
            let pkg = Package::open(path, &Guard::DEFAULT).map_err(|e| e.to_string())?;
            let w = xlsx::write_cells(&pkg, sheet, edits).map_err(|e| e.to_string())?;
            (Some(w.sheet), w.computed.then_some(w.recomputed))
        }
        SheetKind::Delimited(delimiter) => {
            let before = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
            let mut table = delimited::parse(&before, delimiter);
            let at = edits
                .iter()
                .map(|e| (e.at.row as usize - 1, e.at.col as usize - 1));
            let now: usize = table.iter().map(Vec::len).sum();
            let grown = delimited::grown_cells(&table, at);
            if grown > now && grown > calc::MAX_CELLS {
                return Err(format!(
                    "this write would grow the table to {grown} cells, past {}; write nearer the data",
                    calc::MAX_CELLS
                ));
            }
            for edit in edits {
                let (r, c) = (edit.at.row as usize - 1, edit.at.col as usize - 1);
                delimited::set(&mut table, r, c, delimited_text(edit));
            }
            let after = delimited::write(&table, delimiter, delimited::line_ending(&before));
            write_text(&before, &after)?;
            // A table holds no formulas to compute.
            (None, Some(0))
        }
    };
    Ok(json!({ "sheet": written, "range": span(edits), "recomputed": recomputed }))
}

/// The window's `file.changed` request after a write: `path` and the block written, on its sheet
/// (`'Q1 ''24'!B2:C3`) or, for a table, alone (`B2:C3`).
pub fn changed_request(path: &str, written: &Json) -> Json {
    let range = written["range"].as_str().unwrap_or("A1");
    let at = match written["sheet"].as_str() {
        Some(sheet) => format!("'{}'!{range}", str::replace(sheet, '\'', "''")),
        None => range.to_string(),
    };
    json!({ "path": path, "at": at })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cells(pairs: &[(&str, Json)]) -> BTreeMap<String, Json> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect()
    }

    #[test]
    fn edits_take_numbers_text_booleans_formulas_and_clears() {
        let edits = edits_of(&cells(&[
            ("B2", json!(12.5)),
            ("C2", json!("paid")),
            ("D2", json!(true)),
            ("E2", json!(null)),
            ("F2", json!("=SUM(B2:B9)")),
        ]))
        .unwrap();
        assert_eq!(edits[0].value, Value::Number(12.5));
        assert_eq!(edits[1].value, Value::Text("paid".into()));
        assert_eq!(edits[3].value, Value::Empty);
        assert_eq!(edits[4].formula.as_deref(), Some("SUM(B2:B9)"));
        assert!(edits_of(&cells(&[("B", json!(1))])).is_err());
        assert!(edits_of(&cells(&[("B2", json!([1]))])).is_err());
        assert!(edits_of(&BTreeMap::new()).is_err());
    }

    #[test]
    fn a_table_reads_and_writes_by_address() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("budget.csv");
        std::fs::write(&path, "item,cost\r\nrent,1200\r\n").unwrap();
        let read_back = read(&path, "A1:C3").unwrap();
        assert_eq!(
            read_back["rows"],
            json!([
                ["item", "cost", null],
                ["rent", "1200", null],
                [null, null, null]
            ])
        );
        let edits = edits_of(&cells(&[
            ("B2", json!(1250)),
            ("C1", json!("paid, in full")),
        ]))
        .unwrap();
        let mut seen = None;
        let out = write(&path, None, &edits, |before, after| {
            seen = Some((before.to_string(), after.to_string()));
            Ok(())
        })
        .unwrap();
        assert_eq!(
            out,
            json!({"sheet": null, "range": "B1:C2", "recomputed": 0})
        );
        let (before, after) = seen.unwrap();
        assert_eq!(before, "item,cost\r\nrent,1200\r\n");
        assert_eq!(after, "item,cost,\"paid, in full\"\r\nrent,1250\r\n");
    }

    #[test]
    fn the_changed_request_is_the_one_the_window_takes() {
        let wire: Json =
            serde_json::from_str(include_str!("../../../tests/fixtures/file-requests.json"))
                .unwrap();
        let written = json!({ "sheet": "Q1 '24", "range": "B2:C3" });
        assert_eq!(
            changed_request("/w/budget.xlsx", &written),
            wire["changed"]["args"]
        );
        assert_eq!(
            changed_request("/w/t.csv", &json!({ "sheet": null, "range": "A1:A1" }))["at"],
            "A1:A1"
        );
    }

    #[test]
    fn a_workbook_reads_computed_values_and_a_write_recomputes() {
        let wb = br#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Q1" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
        let rels = br#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>"#;
        let sheet = br#"<worksheet><sheetData><row r="1"><c r="A1"><v>2</v></c><c r="B1"><f>A1*10</f><v>0</v></c><c r="C1"><f>NOSUCHFN(A1)</f><v>0</v></c></row></sheetData></worksheet>"#;
        let bytes = codesense_office::testutil::package_bytes(&[
            ("xl/workbook.xml", &wb[..]),
            ("xl/_rels/workbook.xml.rels", &rels[..]),
            ("xl/worksheets/sheet1.xml", &sheet[..]),
        ]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("q1.xlsx");
        std::fs::write(&path, bytes).unwrap();
        let read_back = read(&path, "A1:C1").unwrap();
        assert_eq!(
            read_back["rows"],
            json!([[2.0, 20.0, {"unsupported": "NOSUCHFN"}]])
        );
        assert_eq!(
            read_back["formulas"],
            json!({"B1": "=A1*10", "C1": "=NOSUCHFN(A1)"})
        );
        assert_eq!(read_back["computed"], json!(true));
        let edits = edits_of(&cells(&[("A1", json!(5))])).unwrap();
        let out = write(&path, None, &edits, |_, _| {
            unreachable!("a workbook is not a table")
        })
        .unwrap();
        assert_eq!(
            out,
            json!({"sheet": "Q1", "range": "A1:A1", "recomputed": 1})
        );
        assert_eq!(read(&path, "B1").unwrap()["rows"], json!([[50.0]]));
    }

    #[test]
    fn a_write_that_would_grow_a_table_past_the_size_gate_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.csv");
        std::fs::write(&path, "a,b\n").unwrap();
        // 100 cells in the last column: each row would pad to 16,384 cells.
        let far: Vec<(String, Json)> = (1..=100).map(|r| (format!("XFD{r}"), json!(1))).collect();
        let far: Vec<(&str, Json)> = far.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
        let edits = edits_of(&cells(&far)).unwrap();
        let error = write(&path, None, &edits, |_, _| {
            unreachable!("nothing is written")
        })
        .unwrap_err();
        assert!(error.contains("past 1000000"), "{error}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "a,b\n");
    }

    #[test]
    fn only_spreadsheets_and_bounded_reads() {
        assert!(kind_of("/t/notes.md").is_err());
        assert_eq!(kind_of("/t/a.TSV").unwrap(), SheetKind::Delimited('\t'));
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("big.csv");
        std::fs::write(&path, "a\n").unwrap();
        assert!(read(&path, "A1:Z1000").unwrap_err().contains("at most"));
    }
}
