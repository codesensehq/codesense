// SPDX-License-Identifier: MIT
//! Formulas computed: a workbook's cells loaded into IronCalc's model (`ironcalc_base`, MIT OR
//! Apache-2.0: its model and evaluator only; the package stays this crate's to read and write), so
//! a read gives each formula's current value and a write knows which formulas its edits changed.
//!
//! A formula that uses a function the engine does not have computes to
//! [`Computed::Unsupported`], naming it: never a guessed value.

use std::collections::BTreeMap;

use ironcalc_base::cell::CellValue;
use ironcalc_base::language::get_language;
use ironcalc_base::types::CellType;
use ironcalc_base::Model;

use crate::xlsx::{self, Cell, CellEdit, CellRef, Range, Value, XlsxError};
use crate::Package;

/// The most cells a workbook may have to be computed: the viewer's size gate, 5,000 rows × 200
/// columns. A larger workbook is read and written with its cached values, and says so.
pub const MAX_CELLS: usize = 5_000 * 200;

/// A formula cell's value as the engine computes it.
#[derive(Clone, Debug, PartialEq)]
pub enum Computed {
    Value(Value),
    /// The formula uses a function the engine does not have: its name.
    Unsupported(String),
}

/// A workbook loaded into the engine and computed.
pub struct Book {
    model: Model<'static>,
    /// Sheet names in order: the engine's sheet index is the position here.
    sheets: Vec<String>,
    /// Each sheet's formula cells.
    formulas: Vec<Vec<CellRef>>,
}

fn engine(e: String) -> XlsxError {
    XlsxError::Calc(e)
}

impl Book {
    /// Loads every sheet of the workbook and computes it. `XlsxError::TooLarge` past
    /// [`MAX_CELLS`].
    pub fn load(pkg: &Package) -> Result<Book, XlsxError> {
        let sheets = xlsx::workbook_sheets(pkg)?;
        let shared = xlsx::shared_strings_of(pkg)?;
        let everything = Range::parse("A1:XFD1048576").map_err(engine)?;
        let mut model = Model::new_empty("workbook", "en", "UTC", "en").map_err(engine)?;
        let mut names = Vec::with_capacity(sheets.len());
        let mut formulas = Vec::with_capacity(sheets.len());
        let mut count = 0usize;
        for (index, (name, part)) in sheets.iter().enumerate() {
            let index = index as u32;
            if index == 0 {
                model.rename_sheet_by_index(0, name).map_err(engine)?;
            } else {
                model.add_sheet(name).map_err(engine)?;
            }
            names.push(name.clone());
            let bytes = pkg.part(part)?.unwrap_or_default();
            let cells = xlsx::cells_in_xml(&bytes, &shared, &everything).map_err(|why| {
                XlsxError::BadXml {
                    part: part.clone(),
                    why,
                }
            })?;
            count += cells.len();
            if count > MAX_CELLS {
                return Err(XlsxError::TooLarge(format!(
                    "the workbook has more than {MAX_CELLS} cells to compute"
                )));
            }
            // Shared formulas: each group's master first, then its members, shifted from it.
            let mut masters: BTreeMap<u32, CellRef> = BTreeMap::new();
            let mut members = Vec::new();
            let mut here = Vec::new();
            for cell in &cells {
                let (row, col) = (cell.at.row as i32, cell.at.col as i32);
                match (&cell.formula, cell.shared) {
                    (Some(f), group) => {
                        let f = f.trim_start_matches('=');
                        model
                            .update_cell_with_formula(index, row, col, format!("={f}"))
                            .map_err(engine)?;
                        if let Some(group) = group {
                            masters.entry(group).or_insert(cell.at);
                        }
                        here.push(cell.at);
                    }
                    (None, Some(group)) => {
                        members.push((cell.at, group));
                        here.push(cell.at);
                    }
                    (None, None) => set_value(&mut model, index, cell.at, &cell.value)?,
                }
            }
            for (at, group) in members {
                let Some(master) = masters.get(&group) else {
                    continue;
                };
                let formula = model
                    .extend_to(
                        index,
                        master.row as i32,
                        master.col as i32,
                        at.row as i32,
                        at.col as i32,
                    )
                    .map_err(engine)?;
                model
                    .update_cell_with_formula(index, at.row as i32, at.col as i32, formula)
                    .map_err(engine)?;
            }
            formulas.push(here);
        }
        model.evaluate();
        Ok(Book {
            model,
            sheets: names,
            formulas,
        })
    }

    /// The engine's index of sheet `name` (exactly, else ignoring case), or the first sheet.
    pub fn sheet_index(&self, name: Option<&str>) -> Option<u32> {
        let Some(name) = name else { return Some(0) };
        self.sheets
            .iter()
            .position(|s| s == name)
            .or_else(|| {
                self.sheets
                    .iter()
                    .position(|s| s.eq_ignore_ascii_case(name))
            })
            .map(|i| i as u32)
    }

    /// The computed value at `at` on sheet `sheet`.
    pub fn computed(&self, sheet: u32, at: CellRef) -> Computed {
        let (row, col) = (at.row as i32, at.col as i32);
        if let Ok(Some(formula)) = self.model.get_cell_formula(sheet, row, col) {
            if let Some(name) = unsupported_function(&formula) {
                return Computed::Unsupported(name);
            }
        }
        let value = match self.model.get_cell_value_by_index(sheet, row, col) {
            Ok(CellValue::None) | Err(_) => Value::Empty,
            Ok(CellValue::Number(n)) => Value::Number(n),
            Ok(CellValue::Boolean(b)) => Value::Bool(b),
            Ok(CellValue::String(s)) => {
                if matches!(
                    self.model.get_cell_type(sheet, row, col),
                    Ok(CellType::ErrorValue)
                ) {
                    if s == "#N/IMPL" {
                        // A function the engine has but cannot compute yet.
                        let name = self
                            .model
                            .get_cell_formula(sheet, row, col)
                            .ok()
                            .flatten()
                            .and_then(|f| first_function(&f))
                            .unwrap_or_else(|| "this formula".into());
                        return Computed::Unsupported(name);
                    }
                    Value::Error(s)
                } else {
                    Value::Text(s)
                }
            }
        };
        Computed::Value(value)
    }

    /// The formula at `at` on sheet `sheet`, without its `=`: a shared group's member gets its
    /// own, shifted from the group's master.
    pub fn formula(&self, sheet: u32, at: CellRef) -> Option<String> {
        let formula = self
            .model
            .get_cell_formula(sheet, at.row as i32, at.col as i32)
            .ok()??;
        Some(formula.trim_start_matches('=').to_string())
    }

    /// Every formula cell's computed value, by sheet.
    pub fn formula_values(&self) -> Vec<BTreeMap<CellRef, Computed>> {
        self.formulas
            .iter()
            .enumerate()
            .map(|(sheet, cells)| {
                cells
                    .iter()
                    .map(|at| (*at, self.computed(sheet as u32, *at)))
                    .collect()
            })
            .collect()
    }

    /// Applies `edits` to sheet `sheet` and computes again.
    pub fn apply(&mut self, sheet: u32, edits: &[CellEdit]) -> Result<(), XlsxError> {
        for edit in edits {
            let (row, col) = (edit.at.row as i32, edit.at.col as i32);
            match &edit.formula {
                Some(f) => {
                    let f = f.trim_start_matches('=');
                    self.model
                        .update_cell_with_formula(sheet, row, col, format!("={f}"))
                        .map_err(engine)?;
                    let cells = &mut self.formulas[sheet as usize];
                    if !cells.contains(&edit.at) {
                        cells.push(edit.at);
                    }
                }
                None => {
                    set_value(&mut self.model, sheet, edit.at, &edit.value)?;
                    self.formulas[sheet as usize].retain(|at| *at != edit.at);
                }
            }
        }
        self.model.evaluate();
        Ok(())
    }
}

/// A range as read, its formulas computed.
#[derive(Debug, Clone, PartialEq)]
pub struct Read {
    pub sheet: String,
    /// The range's cells: a formula cell's value is its computed value, and its formula is given
    /// (a shared group's member included).
    pub cells: Vec<Cell>,
    /// The formula cells that use a function the engine does not have: the function's name.
    pub unsupported: BTreeMap<CellRef, String>,
    /// False when the workbook was too large to compute: formula cells show their cached values.
    pub computed: bool,
}

/// Reads `range` with its formulas computed.
pub fn read(pkg: &Package, range: &Range) -> Result<Read, XlsxError> {
    let (sheet, mut cells) = xlsx::read_range(pkg, range)?;
    let mut unsupported = BTreeMap::new();
    let computed = match Book::load(pkg) {
        Ok(book) => {
            let index = book.sheet_index(Some(&sheet)).unwrap_or(0);
            for cell in cells
                .iter_mut()
                .filter(|c| c.formula.is_some() || c.shared.is_some())
            {
                if cell.formula.is_none() {
                    cell.formula = book.formula(index, cell.at);
                }
                match book.computed(index, cell.at) {
                    Computed::Value(value) => cell.value = value,
                    Computed::Unsupported(name) => {
                        unsupported.insert(cell.at, name);
                    }
                }
            }
            true
        }
        Err(XlsxError::TooLarge(_)) => false,
        Err(e) => return Err(e),
    };
    Ok(Read {
        sheet,
        cells,
        unsupported,
        computed,
    })
}

fn set_value(model: &mut Model, sheet: u32, at: CellRef, value: &Value) -> Result<(), XlsxError> {
    let (row, col) = (at.row as i32, at.col as i32);
    match value {
        Value::Empty => model
            .workbook
            .worksheet_mut(sheet)
            .and_then(|w| w.cell_clear_contents(row, col)),
        Value::Number(n) => model.update_cell_with_number(sheet, row, col, *n),
        Value::Bool(b) => model.update_cell_with_bool(sheet, row, col, *b),
        Value::Text(t) => model.update_cell_with_text(sheet, row, col, t),
        // An error value typed into a cell is the error itself, as Excel has it.
        Value::Error(e) => model.update_cell_with_formula(sheet, row, col, format!("={e}")),
    }
    .map_err(engine)
}

/// The names of the functions `formula` calls: an identifier right before `(`, outside quotes.
fn functions_in(formula: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut name = String::new();
    let mut quoted = false;
    for c in formula.chars() {
        if c == '"' {
            quoted = !quoted;
            name.clear();
            continue;
        }
        if quoted {
            continue;
        }
        if c.is_ascii_alphanumeric() || c == '_' || c == '.' {
            name.push(c);
        } else {
            if c == '('
                && name
                    .chars()
                    .next()
                    .is_some_and(|f| f.is_ascii_alphabetic() || f == '_')
            {
                out.push(name.clone());
            }
            name.clear();
        }
    }
    out
}

fn bare(name: &str) -> String {
    name.trim_start_matches("_xlfn.")
        .trim_start_matches("_xlws.")
        .to_ascii_uppercase()
}

/// The first function `formula` calls that the engine does not have.
fn unsupported_function(formula: &str) -> Option<String> {
    let language = get_language("en").ok()?;
    functions_in(formula)
        .into_iter()
        .map(|n| bare(&n))
        .find(|n| language.functions.lookup(n).is_none())
}

fn first_function(formula: &str) -> Option<String> {
    functions_in(formula).first().map(|n| bare(n))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_functions_a_formula_calls() {
        assert_eq!(
            functions_in("=SUM(A1:A3)+_xlfn.XLOOKUP(B1,C:C,D:D)"),
            vec!["SUM", "_xlfn.XLOOKUP"]
        );
        assert_eq!(functions_in(r#"=IF(A1="SUM(x)",1,2)"#), vec!["IF"]);
        assert!(functions_in("=A1*2").is_empty());
        assert_eq!(unsupported_function("=SUM(A1:A3)"), None);
        assert_eq!(
            unsupported_function("=NOSUCHFN(A1)"),
            Some("NOSUCHFN".into())
        );
    }

    const SALES: &str = r#"<worksheet><sheetData><row r="1"><c r="A1"><v>10</v></c><c r="B1"><f t="shared" si="0" ref="B1:B2">A1*2</f><v>20</v></c><c r="C1"><f>NOSUCHFN(A1)</f><v>0</v></c></row><row r="2"><c r="A2"><v>20</v></c><c r="B2"><f t="shared" si="0"/><v>0</v></c></row><row r="3"><c r="A3"><f>SUM(A1:A2)</f><v>0</v></c></row></sheetData></worksheet>"#;
    const NOTES: &str = r#"<worksheet><sheetData><row r="1"><c r="A1"><f>Sales!A3*10</f><v>0</v></c></row></sheetData></worksheet>"#;

    /// A workbook whose cached formula values are stale (all 0), with a shared formula group, a
    /// function the engine does not have, and a formula on another sheet.
    fn book() -> (tempfile::TempDir, std::path::PathBuf) {
        let wb = br#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>"#;
        let rels = br#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>"#;
        let bytes = crate::testutil::package_bytes(&[
            ("xl/workbook.xml", &wb[..]),
            ("xl/_rels/workbook.xml.rels", &rels[..]),
            ("xl/worksheets/sheet1.xml", SALES.as_bytes()),
            ("xl/worksheets/sheet2.xml", NOTES.as_bytes()),
        ]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("book.xlsx");
        std::fs::write(&path, bytes).unwrap();
        (dir, path)
    }
    fn at(name: &str) -> CellRef {
        CellRef::parse(name).unwrap()
    }
    fn open(path: &std::path::Path) -> Package {
        Package::open(path, &crate::Guard::DEFAULT).unwrap()
    }
    fn value(read: &Read, name: &str) -> Option<Value> {
        read.cells
            .iter()
            .find(|c| c.at == at(name))
            .map(|c| c.value.clone())
    }

    #[test]
    fn a_read_computes_formulas_shared_groups_and_other_sheets() {
        let (_dir, path) = book();
        let pkg = open(&path);
        let read = super::read(&pkg, &Range::parse("A1:C3").unwrap()).unwrap();
        assert!(read.computed);
        // The cached 0s are not what a read gives.
        assert_eq!(value(&read, "A3"), Some(Value::Number(30.0)));
        assert_eq!(value(&read, "B1"), Some(Value::Number(20.0)));
        // A shared group's member computes from its master, and says its own formula.
        assert_eq!(value(&read, "B2"), Some(Value::Number(40.0)));
        let b2 = read.cells.iter().find(|c| c.at == at("B2")).unwrap();
        assert_eq!(b2.formula.as_deref(), Some("A2*2"));
        // A function the engine does not have is named, never guessed.
        assert_eq!(
            read.unsupported.get(&at("C1")).map(String::as_str),
            Some("NOSUCHFN")
        );
        let notes = super::read(&pkg, &Range::parse("Notes!A1").unwrap()).unwrap();
        assert_eq!(value(&notes, "A1"), Some(Value::Number(300.0)));
    }

    #[test]
    fn a_write_recomputes_what_depends_on_it_on_every_sheet() {
        let (_dir, path) = book();
        let written = crate::xlsx::write_cells(
            &open(&path),
            Some("Sales"),
            &[CellEdit {
                at: at("A1"),
                value: Value::Number(15.0),
                formula: None,
            }],
        )
        .unwrap();
        assert!(written.computed);
        // A3 (35), B1 (30) and Notes!A1 (350) changed; B2 and the unsupported C1 did not.
        assert_eq!(written.recomputed, 3);
        let pkg = open(&path);
        // The cached values in the file are the new ones: a plain read (no engine) agrees.
        let (_, cells) = crate::xlsx::read_range(&pkg, &Range::parse("A1:C3").unwrap()).unwrap();
        let cached = |n: &str| {
            cells
                .iter()
                .find(|c| c.at == at(n))
                .map(|c| c.value.clone())
        };
        assert_eq!(cached("A3"), Some(Value::Number(35.0)));
        assert_eq!(cached("B1"), Some(Value::Number(30.0)));
        let (_, notes) = crate::xlsx::read_range(&pkg, &Range::parse("Notes!A1").unwrap()).unwrap();
        assert_eq!(notes[0].value, Value::Number(350.0));
        // The shared group's master keeps its group, so its members still resolve.
        let sales =
            String::from_utf8(pkg.part("xl/worksheets/sheet1.xml").unwrap().unwrap()).unwrap();
        assert!(
            sales.contains(r#"<f t="shared" si="0" ref="B1:B2">A1*2</f><v>30</v>"#),
            "{sales}"
        );
        // The unsupported formula kept its old cached value.
        assert!(
            sales.contains(r#"<c r="C1"><f>NOSUCHFN(A1)</f><v>0</v></c>"#),
            "{sales}"
        );
    }

    #[test]
    fn replacing_a_shared_formulas_first_cell_keeps_the_cells_that_share_it() {
        let (_dir, path) = book();
        crate::xlsx::write_cells(
            &open(&path),
            Some("Sales"),
            &[CellEdit {
                at: at("B1"),
                value: Value::Number(7.0),
                formula: None,
            }],
        )
        .unwrap();
        let pkg = open(&path);
        let sales =
            String::from_utf8(pkg.part("xl/worksheets/sheet1.xml").unwrap().unwrap()).unwrap();
        // The member now holds its own formula and its value, and names no group.
        assert!(
            sales.contains(r#"<c r="B2"><f>A2*2</f><v>40</v></c>"#),
            "{sales}"
        );
        assert!(!sales.contains("t=\"shared\""), "{sales}");
        let read = super::read(&pkg, &Range::parse("B1:B2").unwrap()).unwrap();
        assert_eq!(value(&read, "B1"), Some(Value::Number(7.0)));
        assert_eq!(value(&read, "B2"), Some(Value::Number(40.0)));
    }

    #[test]
    fn a_new_formula_is_written_with_its_value() {
        let (_dir, path) = book();
        crate::xlsx::write_cells(
            &open(&path),
            None,
            &[CellEdit {
                at: at("D1"),
                value: Value::Empty,
                formula: Some("=A1+A2".into()),
            }],
        )
        .unwrap();
        let read = super::read(&open(&path), &Range::parse("D1").unwrap()).unwrap();
        assert_eq!(value(&read, "D1"), Some(Value::Number(30.0)));
        let sales = String::from_utf8(
            open(&path)
                .part("xl/worksheets/sheet1.xml")
                .unwrap()
                .unwrap(),
        )
        .unwrap();
        assert!(
            sales.contains(r#"<c r="D1"><f>A1+A2</f><v>30</v></c>"#),
            "{sales}"
        );
    }

    #[test]
    fn refreshing_a_cached_value_keeps_the_formula_and_style() {
        let xml = br#"<sheetData><row r="1"><c r="A1" s="3"><f>B1&amp;"x"</f><v>0</v></c><c r="A2"><v>5</v></c></row></sheetData>"#;
        let values = BTreeMap::from([(at("A1"), Value::Text("hix".into()))]);
        let out = String::from_utf8(crate::xlsx::refresh_cached(xml, &values).unwrap()).unwrap();
        assert_eq!(
            out,
            r#"<sheetData><row r="1"><c r="A1" s="3" t="str"><f>B1&amp;"x"</f><v>hix</v></c><c r="A2"><v>5</v></c></row></sheetData>"#
        );
    }
}
