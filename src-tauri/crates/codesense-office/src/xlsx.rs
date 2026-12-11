// SPDX-License-Identifier: MIT
//! Workbooks: reading ranges and writing cells on a [`crate::Package`].
//!
//! Reading takes `xl/workbook.xml` and its relationships (which sheet is which part), the shared
//! strings, and a worksheet part. Writing edits only the cells it is given in one worksheet part,
//! passing every other byte of that part through as it was; new text goes in as an inline string,
//! so the shared strings part never changes. The workbook is marked to recalculate when opened, as
//! a written value can change what formulas show. Every other part of the package is written back
//! byte-identical by [`crate::Package::write`].

use std::collections::BTreeMap;

use quick_xml::escape::resolve_predefined_entity;
use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};

use crate::{OfficeError, Package};

/// A cell's place: 1-based row and column, as `C5` is row 5, column 3.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct CellRef {
    pub row: u32,
    pub col: u32,
}

/// The largest row and column a workbook can have (`XFD1048576`).
const MAX_ROW: u32 = 1_048_576;
const MAX_COL: u32 = 16_384;

impl CellRef {
    /// `C5`, `$C$5` or `c5`; None for anything else or past `XFD1048576`.
    pub fn parse(text: &str) -> Option<CellRef> {
        let text = text.trim().replace('$', "");
        let split = text.find(|c: char| c.is_ascii_digit())?;
        let (letters, digits) = text.split_at(split);
        if letters.is_empty()
            || letters.len() > 3
            || !letters.chars().all(|c| c.is_ascii_alphabetic())
        {
            return None;
        }
        let col = letters.chars().fold(0u32, |n, c| {
            n * 26 + (c.to_ascii_uppercase() as u32 - 'A' as u32 + 1)
        });
        let row: u32 = digits.parse().ok()?;
        (row >= 1 && row <= MAX_ROW && col >= 1 && col <= MAX_COL).then_some(CellRef { row, col })
    }

    /// The cell's name: `C5`.
    pub fn name(self) -> String {
        let mut letters = Vec::new();
        let mut n = self.col;
        while n > 0 {
            let rem = (n - 1) % 26;
            letters.push((b'A' + rem as u8) as char);
            n = (n - 1) / 26;
        }
        letters.iter().rev().collect::<String>() + &self.row.to_string()
    }
}

/// A block of cells, maybe on a named sheet: `A1:B5`, `Sheet2!C5`, `'My sheet'!A1:C3`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Range {
    pub sheet: Option<String>,
    pub start: CellRef,
    pub end: CellRef,
}

impl Range {
    /// Parses a range or a single cell (a one-cell range). Corners may come in any order.
    pub fn parse(text: &str) -> Result<Range, String> {
        let text = text.trim();
        let (sheet, cells) = match text.rfind('!') {
            Some(at) => {
                let name = &text[..at];
                let name = match name.strip_prefix('\'').and_then(|n| n.strip_suffix('\'')) {
                    Some(quoted) => quoted.replace("''", "'"),
                    None => name.to_string(),
                };
                if name.is_empty() {
                    return Err(format!("no sheet name before ! in {text:?}"));
                }
                (Some(name), &text[at + 1..])
            }
            None => (None, text),
        };
        let (a, b) = cells.split_once(':').unwrap_or((cells, cells));
        let bad = || format!("{text:?} is not a cell or range like A1, B2:D9 or Sheet2!A1:B5");
        let a = CellRef::parse(a).ok_or_else(bad)?;
        let b = CellRef::parse(b).ok_or_else(bad)?;
        Ok(Range {
            sheet,
            start: CellRef {
                row: a.row.min(b.row),
                col: a.col.min(b.col),
            },
            end: CellRef {
                row: a.row.max(b.row),
                col: a.col.max(b.col),
            },
        })
    }

    pub fn contains(&self, at: CellRef) -> bool {
        (self.start.row..=self.end.row).contains(&at.row)
            && (self.start.col..=self.end.col).contains(&at.col)
    }
}

/// What a cell holds.
#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Empty,
    Number(f64),
    Text(String),
    Bool(bool),
    /// An error value such as `#DIV/0!`.
    Error(String),
}

/// A cell as read: its place, its value (a formula's last computed value), and its formula.
#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    pub at: CellRef,
    pub value: Value,
    pub formula: Option<String>,
    /// A shared formula's group (`si`): its master holds the formula, the rest of the group
    /// only point at it and take it shifted to their own place.
    pub shared: Option<u32>,
}

/// A change to one cell: a value, or a formula (written without a value, so the workbook computes
/// it), or `Value::Empty` to clear it (its formatting stays).
#[derive(Clone, Debug, PartialEq)]
pub struct CellEdit {
    pub at: CellRef,
    pub value: Value,
    pub formula: Option<String>,
}

type XmlResult<T> = Result<T, String>;

fn reader(xml: &[u8]) -> Reader<&[u8]> {
    Reader::from_reader(xml)
}

fn attr(e: &BytesStart, name: &str) -> Option<String> {
    e.try_get_attribute(name)
        .ok()
        .flatten()
        .and_then(|a| a.unescape_value().ok().map(|v| v.into_owned()))
}

/// The text of an entity reference event: `&amp;` → `&`, `&#65;` → `A`.
fn entity_text(r: &quick_xml::events::BytesRef) -> String {
    if r.is_char_ref() {
        return r
            .resolve_char_ref()
            .ok()
            .flatten()
            .map(String::from)
            .unwrap_or_default();
    }
    resolve_predefined_entity(r).unwrap_or_default().to_string()
}

/// The workbook's sheets in order, as (name, part path): `("Sheet1", "xl/worksheets/sheet1.xml")`.
/// `workbook` is `xl/workbook.xml`, `rels` is `xl/_rels/workbook.xml.rels`.
pub fn sheets(workbook: &[u8], rels: &[u8]) -> XmlResult<Vec<(String, String)>> {
    let mut targets = BTreeMap::new();
    let mut r = reader(rels);
    let mut buf = Vec::new();
    loop {
        match r.read_event_into(&mut buf).map_err(|e| e.to_string())? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == "Relationship" => {
                if let (Some(id), Some(target)) = (attr(&e, "Id"), attr(&e, "Target")) {
                    let path = match target.strip_prefix('/') {
                        Some(absolute) => absolute.to_string(),
                        None => format!("xl/{target}"),
                    };
                    targets.insert(id, path);
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    let mut out = Vec::new();
    let mut r = reader(workbook);
    loop {
        match r.read_event_into(&mut buf).map_err(|e| e.to_string())? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == "sheet" => {
                let name = attr(&e, "name").unwrap_or_default();
                let id = e
                    .attributes()
                    .flatten()
                    .find(|a| a.key.local_name().as_ref() == "id")
                    .and_then(|a| a.unescape_value().ok().map(|v| v.into_owned()));
                if let Some(part) = id.and_then(|id| targets.get(&id).cloned()) {
                    out.push((name, part));
                }
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    Ok(out)
}

/// The shared strings (`xl/sharedStrings.xml`), in order; rich text runs joined.
pub fn shared_strings(xml: &[u8]) -> XmlResult<Vec<String>> {
    let mut out = Vec::new();
    let mut r = reader(xml);
    let mut buf = Vec::new();
    let (mut in_si, mut in_t, mut in_rph) = (false, false, false);
    let mut text = String::new();
    loop {
        match r.read_event_into(&mut buf).map_err(|e| e.to_string())? {
            Event::Start(e) => match e.local_name().as_ref() {
                "si" => {
                    in_si = true;
                    text.clear();
                }
                "t" if in_si && !in_rph => in_t = true,
                // Phonetic guides are not the cell's text.
                "rPh" => in_rph = true,
                _ => {}
            },
            Event::Empty(e) if e.local_name().as_ref() == "si" => out.push(String::new()),
            Event::Text(t) if in_t => text.push_str(&t),
            Event::GeneralRef(g) if in_t => text.push_str(&entity_text(&g)),
            Event::End(e) => match e.local_name().as_ref() {
                "t" => in_t = false,
                "rPh" => in_rph = false,
                "si" => {
                    in_si = false;
                    out.push(std::mem::take(&mut text));
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    Ok(out)
}

/// The cells of a worksheet part within `range` (its sheet name is not looked at here), in row
/// then column order. Empty cells (no value and no formula) are left out.
pub fn cells_in_xml(sheet: &[u8], shared: &[String], range: &Range) -> XmlResult<Vec<Cell>> {
    let mut out = Vec::new();
    let mut r = reader(sheet);
    let mut buf = Vec::new();
    // The cell being read: its place, its type, and the text of its <v>, <f> and <is>.
    let mut row = 0u32;
    let mut next_col = 1u32;
    let mut cell: Option<(CellRef, String)> = None;
    let (mut v, mut f, mut is) = (None::<String>, None::<String>, None::<String>);
    let mut group: Option<u32> = None;
    let mut into: Option<&'static str> = None;
    loop {
        match r.read_event_into(&mut buf).map_err(|e| e.to_string())? {
            Event::Start(e) | Event::Empty(e) if e.local_name().as_ref() == "row" => {
                row = attr(&e, "r")
                    .and_then(|n| n.parse().ok())
                    .unwrap_or(row + 1);
                next_col = 1;
            }
            Event::Start(e) if e.local_name().as_ref() == "c" => {
                let at = attr(&e, "r")
                    .and_then(|n| CellRef::parse(&n))
                    .unwrap_or(CellRef { row, col: next_col });
                next_col = at.col + 1;
                cell = Some((at, attr(&e, "t").unwrap_or_default()));
                (v, f, is, group) = (None, None, None, None);
            }
            Event::Empty(e) if e.local_name().as_ref() == "c" => {
                let at = attr(&e, "r").and_then(|n| CellRef::parse(&n));
                next_col = at.map_or(next_col, |a| a.col) + 1;
            }
            // A shared formula's member with no text of its own: `<f t="shared" si="0"/>`.
            Event::Empty(e) if cell.is_some() && e.local_name().as_ref() == "f" => {
                group = shared_group(&e);
            }
            Event::Start(e) if cell.is_some() => match e.local_name().as_ref() {
                "v" => into = Some("v"),
                "f" => {
                    into = Some("f");
                    group = shared_group(&e);
                }
                "t" if is.is_some() => into = Some("is"),
                "is" => is = Some(String::new()),
                _ => {}
            },
            Event::Text(t) => push_into(into, &t, &mut v, &mut f, &mut is),
            Event::GeneralRef(g) => push_into(into, &entity_text(&g), &mut v, &mut f, &mut is),
            Event::End(e) => match e.local_name().as_ref() {
                "v" | "f" | "t" => into = None,
                "c" => {
                    if let Some((at, kind)) = cell.take() {
                        if range.contains(at) {
                            let value = value_of(&kind, v.take(), is.take(), shared);
                            if value != Value::Empty || f.is_some() || group.is_some() {
                                out.push(Cell {
                                    at,
                                    value,
                                    formula: f.take(),
                                    shared: group.take(),
                                });
                            }
                        }
                    }
                }
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    out.sort_by_key(|c| c.at);
    Ok(out)
}

/// A `<f>`'s shared group (`t="shared" si="N"`), if it is one.
fn shared_group(f: &BytesStart) -> Option<u32> {
    (attr(f, "t").as_deref() == Some("shared"))
        .then(|| attr(f, "si").and_then(|n| n.parse().ok()))
        .flatten()
}

fn push_into(
    into: Option<&str>,
    text: &str,
    v: &mut Option<String>,
    f: &mut Option<String>,
    is: &mut Option<String>,
) {
    let slot = match into {
        Some("v") => v,
        Some("f") => f,
        Some("is") => is,
        _ => return,
    };
    slot.get_or_insert_with(String::new).push_str(text);
}

fn value_of(kind: &str, v: Option<String>, is: Option<String>, shared: &[String]) -> Value {
    match kind {
        "s" => v
            .and_then(|i| i.trim().parse::<usize>().ok())
            .and_then(|i| shared.get(i).cloned())
            .map_or(Value::Empty, Value::Text),
        "inlineStr" => is.map_or(Value::Empty, Value::Text),
        "str" => v.map_or(Value::Empty, Value::Text),
        "b" => v.map_or(Value::Empty, |b| Value::Bool(b.trim() == "1")),
        "e" => v.map_or(Value::Empty, Value::Error),
        _ => v
            .and_then(|n| n.trim().parse::<f64>().ok())
            .map_or(Value::Empty, Value::Number),
    }
}

/// Writes `edits` into a worksheet part and returns the new part. Every other row and cell, and
/// everything outside `<sheetData>`, passes through as it was. An edited cell keeps its style
/// (`s`); a cleared cell with no style goes away. Rows and cells stay in order, as the format
/// requires. Edits to the same cell: the last one wins.
pub fn edit_sheet_xml(sheet: &[u8], edits: &[CellEdit]) -> XmlResult<Vec<u8>> {
    let mut by_row: BTreeMap<u32, BTreeMap<u32, &CellEdit>> = BTreeMap::new();
    for e in edits {
        by_row.entry(e.at.row).or_default().insert(e.at.col, e);
    }
    let mut r = reader(sheet);
    let mut w = Writer::new(Vec::with_capacity(sheet.len() + 256));
    let mut buf = Vec::new();
    let put = |w: &mut Writer<Vec<u8>>, e: Event| w.write_event(e).map_err(|e| e.to_string());
    // The row whose cells are being merged with its edits.
    let mut row_edits: Option<BTreeMap<u32, &CellEdit>> = None;
    // Skipping an edited cell's old element until its end.
    let mut skipping = false;
    loop {
        let event = r.read_event_into(&mut buf).map_err(|e| e.to_string())?;
        if skipping {
            if matches!(&event, Event::End(e) if e.local_name().as_ref() == "c") {
                skipping = false;
            }
            buf.clear();
            continue;
        }
        match event {
            Event::Empty(e) if e.local_name().as_ref() == "sheetData" => {
                put(&mut w, Event::Start(e.borrow()))?;
                for (row, cells) in std::mem::take(&mut by_row) {
                    new_row(&mut w, row, &cells)?;
                }
                put(&mut w, Event::End(BytesEnd::new("sheetData")))?;
            }
            Event::End(e) if e.local_name().as_ref() == "sheetData" => {
                for (row, cells) in std::mem::take(&mut by_row) {
                    new_row(&mut w, row, &cells)?;
                }
                put(&mut w, Event::End(e))?;
            }
            Event::Start(ref e) | Event::Empty(ref e) if e.local_name().as_ref() == "row" => {
                let empty = matches!(event, Event::Empty(_));
                let e = e.clone().into_owned();
                let n: u32 = attr(&e, "r").and_then(|n| n.parse().ok()).unwrap_or(0);
                // New rows that come before this one.
                let before: Vec<u32> = by_row.range(..n).map(|(k, _)| *k).collect();
                for k in before {
                    let cells = by_row.remove(&k).unwrap_or_default();
                    new_row(&mut w, k, &cells)?;
                }
                match by_row.remove(&n) {
                    Some(cells) => {
                        put(&mut w, Event::Start(without_spans(&e)))?;
                        if empty {
                            write_new_cells(&mut w, &cells)?;
                            put(&mut w, Event::End(BytesEnd::new("row")))?;
                        } else {
                            row_edits = Some(cells);
                        }
                    }
                    None if empty => put(&mut w, Event::Empty(e))?,
                    None => put(&mut w, Event::Start(e))?,
                }
            }
            Event::Start(ref e) | Event::Empty(ref e)
                if e.local_name().as_ref() == "c" && row_edits.is_some() =>
            {
                let is_start = matches!(event, Event::Start(_));
                let e = e.clone().into_owned();
                let at = attr(&e, "r").and_then(|n| CellRef::parse(&n));
                let cells = row_edits.as_mut().expect("row edits");
                if let Some(at) = at {
                    let before: Vec<u32> = cells.range(..at.col).map(|(k, _)| *k).collect();
                    for k in before {
                        let edit = cells.remove(&k).expect("edit");
                        write_cell(&mut w, edit, None)?;
                    }
                    if let Some(edit) = cells.remove(&at.col) {
                        write_cell(&mut w, edit, attr(&e, "s"))?;
                        skipping = is_start;
                        buf.clear();
                        continue;
                    }
                }
                put(
                    &mut w,
                    if is_start {
                        Event::Start(e)
                    } else {
                        Event::Empty(e)
                    },
                )?;
            }
            Event::End(e) if e.local_name().as_ref() == "row" && row_edits.is_some() => {
                let cells = row_edits.take().expect("row edits");
                write_new_cells(&mut w, &cells)?;
                put(&mut w, Event::End(e))?;
            }
            Event::Eof => break,
            other => put(&mut w, other)?,
        }
        buf.clear();
    }
    Ok(w.into_inner())
}

/// `e` without its `spans` hint, which a changed row may no longer match (it is optional).
fn without_spans(e: &BytesStart) -> BytesStart<'static> {
    let mut out = BytesStart::new(e.name().as_ref().to_string());
    for a in e.attributes().flatten() {
        if a.key.as_ref() != "spans" {
            out.push_attribute(a);
        }
    }
    out.into_owned()
}

fn new_row(w: &mut Writer<Vec<u8>>, row: u32, cells: &BTreeMap<u32, &CellEdit>) -> XmlResult<()> {
    let mut start = BytesStart::new("row");
    start.push_attribute(("r", row.to_string().as_str()));
    w.write_event(Event::Start(start))
        .map_err(|e| e.to_string())?;
    write_new_cells(w, cells)?;
    w.write_event(Event::End(BytesEnd::new("row")))
        .map_err(|e| e.to_string())
}

fn write_new_cells(w: &mut Writer<Vec<u8>>, cells: &BTreeMap<u32, &CellEdit>) -> XmlResult<()> {
    for edit in cells.values() {
        write_cell(w, edit, None)?;
    }
    Ok(())
}

/// `text` without the characters XML 1.0 cannot hold (control characters other than tab, line
/// feed and carriage return, and U+FFFE/U+FFFF): Excel refuses a file that has one.
fn xml_text(text: &str) -> std::borrow::Cow<'_, str> {
    let illegal = |c: char| matches!(c, '\u{0}'..='\u{8}' | '\u{b}' | '\u{c}' | '\u{e}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}');
    if text.contains(illegal) {
        text.replace(illegal, "").into()
    } else {
        text.into()
    }
}

/// One cell's element for `edit`, keeping style `s`.
fn write_cell(w: &mut Writer<Vec<u8>>, edit: &CellEdit, s: Option<String>) -> XmlResult<()> {
    let name = edit.at.name();
    let mut c = BytesStart::new("c");
    c.push_attribute(("r", name.as_str()));
    if let Some(s) = s.as_deref() {
        c.push_attribute(("s", s));
    }
    let put = |w: &mut Writer<Vec<u8>>, e: Event| w.write_event(e).map_err(|e| e.to_string());
    let element = |w: &mut Writer<Vec<u8>>, tag: &str, text: &str| -> XmlResult<()> {
        let mut start = BytesStart::new(tag);
        if tag == "t" {
            start.push_attribute(("xml:space", "preserve"));
        }
        put(w, Event::Start(start))?;
        put(w, Event::Text(BytesText::new(&xml_text(text))))?;
        put(w, Event::End(BytesEnd::new(tag)))
    };
    // A formula is written alone: the workbook computes its value.
    if let Some(formula) = edit.formula.as_deref() {
        put(w, Event::Start(c))?;
        element(w, "f", formula.trim_start_matches('='))?;
        return put(w, Event::End(BytesEnd::new("c")));
    }
    match &edit.value {
        Value::Empty => {
            if s.is_some() {
                put(w, Event::Empty(c))?;
            }
            Ok(())
        }
        Value::Number(n) => {
            put(w, Event::Start(c))?;
            element(w, "v", &n.to_string())?;
            put(w, Event::End(BytesEnd::new("c")))
        }
        Value::Bool(b) => {
            c.push_attribute(("t", "b"));
            put(w, Event::Start(c))?;
            element(w, "v", if *b { "1" } else { "0" })?;
            put(w, Event::End(BytesEnd::new("c")))
        }
        Value::Error(code) => {
            c.push_attribute(("t", "e"));
            put(w, Event::Start(c))?;
            element(w, "v", code)?;
            put(w, Event::End(BytesEnd::new("c")))
        }
        Value::Text(text) => {
            c.push_attribute(("t", "inlineStr"));
            put(w, Event::Start(c))?;
            put(w, Event::Start(BytesStart::new("is")))?;
            element(w, "t", text)?;
            put(w, Event::End(BytesEnd::new("is")))?;
            put(w, Event::End(BytesEnd::new("c")))
        }
    }
}

/// A worksheet part with the cached value of each cell in `values` replaced: its `<v>` and its
/// type (`t`) change, its formula (`<f>`, shared group and all) and style pass through as they
/// were. For formula cells whose result changed; cells not named pass through untouched.
pub fn refresh_cached(sheet: &[u8], values: &BTreeMap<CellRef, Value>) -> XmlResult<Vec<u8>> {
    if values.is_empty() {
        return Ok(sheet.to_vec());
    }
    let mut r = reader(sheet);
    let mut w = Writer::new(Vec::with_capacity(sheet.len() + 64));
    let mut buf = Vec::new();
    let put = |w: &mut Writer<Vec<u8>>, e: Event| w.write_event(e).map_err(|e| e.to_string());
    // The value going into the cell being passed through, and whether its old <v> is skipped.
    let mut pending: Option<&Value> = None;
    let mut in_v = false;
    loop {
        let event = r.read_event_into(&mut buf).map_err(|e| e.to_string())?;
        match event {
            Event::Start(ref e) if e.local_name().as_ref() == "c" => {
                let value = attr(e, "r")
                    .and_then(|n| CellRef::parse(&n))
                    .and_then(|at| values.get(&at));
                match value {
                    Some(value) => {
                        let mut c = BytesStart::new("c");
                        for a in e.attributes().flatten() {
                            if a.key.as_ref() != "t" {
                                c.push_attribute(a);
                            }
                        }
                        if let Some(t) = cached_type(value) {
                            c.push_attribute(("t", t));
                        }
                        put(&mut w, Event::Start(c))?;
                        pending = Some(value);
                    }
                    None => put(&mut w, event.borrow())?,
                }
            }
            Event::Start(ref e) if pending.is_some() && e.local_name().as_ref() == "v" => {
                in_v = true
            }
            Event::End(ref e) if in_v && e.local_name().as_ref() == "v" => in_v = false,
            _ if in_v => {}
            Event::Empty(ref e) if pending.is_some() && e.local_name().as_ref() == "v" => {}
            Event::End(ref e) if pending.is_some() && e.local_name().as_ref() == "c" => {
                if let Some(text) = pending.take().and_then(cached_text) {
                    put(&mut w, Event::Start(BytesStart::new("v")))?;
                    put(&mut w, Event::Text(BytesText::new(&xml_text(&text))))?;
                    put(&mut w, Event::End(BytesEnd::new("v")))?;
                }
                put(&mut w, event.borrow())?;
            }
            Event::Eof => break,
            _ => put(&mut w, event.borrow())?,
        }
        buf.clear();
    }
    Ok(w.into_inner())
}

/// A formula result's cell type: `str`, `b` or `e`; none for a number.
fn cached_type(value: &Value) -> Option<&'static str> {
    match value {
        Value::Text(_) => Some("str"),
        Value::Bool(_) => Some("b"),
        Value::Error(_) => Some("e"),
        Value::Number(_) | Value::Empty => None,
    }
}

/// A formula result as a `<v>`'s text; none for an empty result.
fn cached_text(value: &Value) -> Option<String> {
    match value {
        Value::Empty => None,
        Value::Number(n) => Some(n.to_string()),
        Value::Text(t) | Value::Error(t) => Some(t.clone()),
        Value::Bool(b) => Some(if *b { "1" } else { "0" }.to_string()),
    }
}

/// The workbook children the schema (CT_Workbook) puts after `<calcPr>`.
const AFTER_CALC_PR: &[&str] = &[
    "oleSize",
    "customWorkbookViews",
    "pivotCaches",
    "smartTagPr",
    "smartTagTypes",
    "webPublishing",
    "fileRecoveryPr",
    "webPublishObjects",
    "extLst",
];

/// `xl/workbook.xml` marked to recalculate every formula when opened (`fullCalcOnLoad`), as written
/// values can change what formulas show. Adds `<calcPr>` when the workbook has none.
pub fn recalc_on_load(workbook: &[u8]) -> XmlResult<Vec<u8>> {
    let mut r = reader(workbook);
    let mut w = Writer::new(Vec::with_capacity(workbook.len() + 64));
    let mut buf = Vec::new();
    let mut done = false;
    let put = |w: &mut Writer<Vec<u8>>, e: Event| w.write_event(e).map_err(|e| e.to_string());
    let calc = |e: &BytesStart| -> BytesStart<'static> {
        let mut out = BytesStart::new(e.name().as_ref().to_string());
        for a in e.attributes().flatten() {
            if a.key.as_ref() != "fullCalcOnLoad" {
                out.push_attribute(a);
            }
        }
        out.push_attribute(("fullCalcOnLoad", "1"));
        out.into_owned()
    };
    loop {
        let event = r.read_event_into(&mut buf).map_err(|e| e.to_string())?;
        match event {
            Event::Empty(ref e) if e.local_name().as_ref() == "calcPr" => {
                put(&mut w, Event::Empty(calc(e)))?;
                done = true;
            }
            Event::Start(ref e) if e.local_name().as_ref() == "calcPr" => {
                put(&mut w, Event::Start(calc(e)))?;
                done = true;
            }
            // No <calcPr>: one goes where the schema puts it, before the first element that
            // follows it, or at the end.
            Event::Start(ref e) | Event::Empty(ref e)
                if !done && AFTER_CALC_PR.contains(&e.local_name().as_ref()) =>
            {
                let mut c = BytesStart::new("calcPr");
                c.push_attribute(("fullCalcOnLoad", "1"));
                put(&mut w, Event::Empty(c))?;
                done = true;
                put(&mut w, event.borrow())?;
            }
            Event::End(ref e) if e.local_name().as_ref() == "workbook" && !done => {
                let mut c = BytesStart::new("calcPr");
                c.push_attribute(("fullCalcOnLoad", "1"));
                put(&mut w, Event::Empty(c))?;
                put(&mut w, event.borrow())?;
            }
            Event::Eof => break,
            _ => put(&mut w, event.borrow())?,
        }
        buf.clear();
    }
    Ok(w.into_inner())
}

/// Why a workbook read or write failed.
#[derive(Debug)]
pub enum XlsxError {
    /// The package itself: not a workbook, too large, changed on disk, unreadable.
    Package(OfficeError),
    /// The workbook has no sheet of that name; the names it has are given.
    NoSheet { name: String, sheets: Vec<String> },
    /// A part is not the XML the format says it is.
    BadXml { part: String, why: String },
    /// Too many cells to compute (`calc::MAX_CELLS`).
    TooLarge(String),
    /// The formula engine refused the workbook.
    Calc(String),
}

impl std::fmt::Display for XlsxError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            XlsxError::Package(e) => e.fmt(f),
            XlsxError::NoSheet { name, sheets } => {
                write!(
                    f,
                    "no sheet named {name:?}; the sheets are {}",
                    sheets.join(", ")
                )
            }
            XlsxError::BadXml { part, why } => write!(f, "{part} is not valid workbook XML: {why}"),
            XlsxError::TooLarge(why) | XlsxError::Calc(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for XlsxError {}

impl From<OfficeError> for XlsxError {
    fn from(e: OfficeError) -> Self {
        XlsxError::Package(e)
    }
}

const WORKBOOK: &str = "xl/workbook.xml";
const WORKBOOK_RELS: &str = "xl/_rels/workbook.xml.rels";
const SHARED_STRINGS: &str = "xl/sharedStrings.xml";

/// A part's bytes, or a clear error when the workbook lacks it.
fn need(pkg: &Package, name: &str) -> Result<Vec<u8>, XlsxError> {
    pkg.part(name)?.ok_or_else(|| XlsxError::BadXml {
        part: name.to_string(),
        why: "the part is missing".to_string(),
    })
}

fn xml<T>(part: &str, result: XmlResult<T>) -> Result<T, XlsxError> {
    result.map_err(|why| XlsxError::BadXml {
        part: part.to_string(),
        why,
    })
}

/// The workbook's sheets in order: `(name, part)`.
pub fn workbook_sheets(pkg: &Package) -> Result<Vec<(String, String)>, XlsxError> {
    let workbook = need(pkg, WORKBOOK)?;
    let rels = need(pkg, WORKBOOK_RELS)?;
    xml(WORKBOOK, sheets(&workbook, &rels))
}

/// The sheet `name` names (exactly, else ignoring case), or the first sheet for None: its name and
/// part.
fn sheet_part(pkg: &Package, name: Option<&str>) -> Result<(String, String), XlsxError> {
    let all = workbook_sheets(pkg)?;
    let found = match name {
        None => all.first().cloned(),
        Some(n) => all
            .iter()
            .find(|(s, _)| s == n)
            .or_else(|| all.iter().find(|(s, _)| s.eq_ignore_ascii_case(n)))
            .cloned(),
    };
    found.ok_or_else(|| XlsxError::NoSheet {
        name: name.unwrap_or_default().to_string(),
        sheets: all.into_iter().map(|(s, _)| s).collect(),
    })
}

/// The cells of `range` (on its sheet, or the first sheet): the sheet's name and its non-empty
/// cells in row then column order.
pub fn read_range(pkg: &Package, range: &Range) -> Result<(String, Vec<Cell>), XlsxError> {
    let (sheet, part) = sheet_part(pkg, range.sheet.as_deref())?;
    let shared = shared_strings_of(pkg)?;
    let cells = xml(&part, cells_in_xml(&need(pkg, &part)?, &shared, range))?;
    Ok((sheet, cells))
}

/// The workbook's shared strings; none when it has no such part.
pub fn shared_strings_of(pkg: &Package) -> Result<Vec<String>, XlsxError> {
    match pkg.part(SHARED_STRINGS)? {
        Some(bytes) => xml(SHARED_STRINGS, shared_strings(&bytes)),
        None => Ok(Vec::new()),
    }
}

/// What a write did.
#[derive(Debug, Clone, PartialEq)]
pub struct Written {
    /// The sheet written.
    pub sheet: String,
    /// The file's sha256 after the write.
    pub sha256: String,
    /// How many formula cells (on any sheet) got a new value from the edits.
    pub recomputed: usize,
    /// False when the workbook was too large to compute: its formulas keep their old values
    /// until Excel opens it.
    pub computed: bool,
}

/// `edits`, plus each member of a shared formula group whose master an edit replaces, written
/// with its own formula: a member holds no formula of its own (`<f t="shared" si="0"/>`), so
/// without its master it would name nothing and Excel would refuse the file. The members' formulas
/// come from the engine, so a workbook too large to compute cannot have a master replaced.
fn with_shared_members(
    part: &str,
    source: &[u8],
    sheet: &str,
    book: Option<&crate::calc::Book>,
    edits: &[CellEdit],
) -> Result<Vec<CellEdit>, XlsxError> {
    let cells = xml(
        part,
        cells_in_xml(source, &[], &Range::parse("A1:XFD1048576").expect("range")),
    )?;
    let edited = |at: CellRef| edits.iter().any(|e| e.at == at);
    let orphaned: Vec<u32> = cells
        .iter()
        .filter(|c| c.formula.is_some() && edited(c.at))
        .filter_map(|c| c.shared)
        .collect();
    let members: Vec<CellRef> = cells
        .iter()
        .filter(|c| c.formula.is_none() && c.shared.is_some_and(|g| orphaned.contains(&g)))
        .map(|c| c.at)
        .filter(|at| !edited(*at))
        .collect();
    let mut out = Vec::with_capacity(edits.len() + members.len());
    if !members.is_empty() {
        let book = book.ok_or_else(|| {
            XlsxError::TooLarge(
                "this cell starts a shared formula, and the workbook is too large to rewrite the \
                 cells that share it"
                    .into(),
            )
        })?;
        let index = book.sheet_index(Some(sheet)).unwrap_or(0);
        for at in members {
            let formula = book.formula(index, at).ok_or_else(|| {
                XlsxError::Calc(format!(
                    "{}: no formula for a shared formula's cell",
                    at.name()
                ))
            })?;
            out.push(CellEdit {
                at,
                value: Value::Empty,
                formula: Some(formula),
            });
        }
    }
    // The edits last, so a later edit to the same cell still wins.
    out.extend(edits.iter().cloned());
    Ok(out)
}

/// Writes `edits` to the sheet `sheet` names (or the first sheet), and computes the workbook: every
/// formula whose value the edits changed, on any sheet, gets its new value cached, so a read after
/// the write is never stale. The workbook is also marked to recalculate on open. Only the
/// worksheets that changed and `xl/workbook.xml` are rewritten; the package refuses with `Changed`
/// if the file moved on since `pkg` was read.
pub fn write_cells(
    pkg: &Package,
    sheet: Option<&str>,
    edits: &[CellEdit],
) -> Result<Written, XlsxError> {
    let (name, part) = sheet_part(pkg, sheet)?;
    let source = need(pkg, &part)?;
    let book = match crate::calc::Book::load(pkg) {
        Ok(book) => Some(book),
        Err(XlsxError::TooLarge(_)) => None,
        Err(e) => return Err(e),
    };
    let edits = &with_shared_members(&part, &source, &name, book.as_ref(), edits)?;
    let mut changes = BTreeMap::new();
    changes.insert(part.clone(), xml(&part, edit_sheet_xml(&source, edits))?);
    let mut recomputed = 0;
    let computed = match book {
        Some(mut book) => {
            let written = book.sheet_index(Some(&name)).unwrap_or(0) as usize;
            let before = book.formula_values();
            book.apply(written as u32, edits)?;
            let after = book.formula_values();
            let edited: Vec<CellRef> = edits
                .iter()
                .filter(|e| e.formula.is_some())
                .map(|e| e.at)
                .collect();
            for (index, (_, sheet_part)) in workbook_sheets(pkg)?.iter().enumerate() {
                let values: BTreeMap<CellRef, Value> = after[index]
                    .iter()
                    .filter(|(at, now)| {
                        before[index].get(at) != Some(now)
                            || (index == written && edited.contains(at))
                    })
                    .filter_map(|(at, now)| match now {
                        crate::calc::Computed::Value(v) => Some((*at, v.clone())),
                        // An unsupported formula keeps the value it had.
                        crate::calc::Computed::Unsupported(_) => None,
                    })
                    .collect();
                if values.is_empty() {
                    continue;
                }
                recomputed += values.len();
                let base = match changes.get(sheet_part) {
                    Some(edited) => edited.clone(),
                    None => need(pkg, sheet_part)?,
                };
                changes.insert(
                    sheet_part.clone(),
                    xml(sheet_part, refresh_cached(&base, &values))?,
                );
            }
            true
        }
        None => false,
    };
    changes.insert(
        WORKBOOK.to_string(),
        xml(WORKBOOK, recalc_on_load(&need(pkg, WORKBOOK)?))?,
    );
    let sha256 = pkg.write(&changes)?;
    Ok(Written {
        sheet: name,
        sha256,
        recomputed,
        computed,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHEET: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C3"/><sheetData><row r="1" spans="1:3"><c r="A1" t="s"><v>0</v></c><c r="B1" s="2"><v>12.5</v></c><c r="C1"><f>B1*2</f><v>25</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Tom &amp; Jerry</t></is></c><c r="B3" t="b"><v>1</v></c></row><row r="4" s="5" customFormat="1"/></sheetData><pageMargins left="0.7"/></worksheet>"#;

    fn at(name: &str) -> CellRef {
        CellRef::parse(name).unwrap()
    }
    fn all() -> Range {
        Range::parse("A1:XFD1048576").unwrap()
    }
    fn edit(name: &str, value: Value) -> CellEdit {
        CellEdit {
            at: at(name),
            value,
            formula: None,
        }
    }
    fn read(xml: &[u8]) -> Vec<Cell> {
        cells_in_xml(xml, &["Name".to_string()], &all()).unwrap()
    }

    #[test]
    fn characters_xml_cannot_hold_are_left_out_of_a_written_cell() {
        let out = edit_sheet_xml(
            SHEET.as_bytes(),
            &[
                edit(
                    "A5",
                    Value::Text("tab\there\u{1}\u{1f}bell\u{7}\nok\u{fffe}".into()),
                ),
                CellEdit {
                    at: at("B5"),
                    value: Value::Empty,
                    formula: Some("=\"a\u{0}\"&A1".into()),
                },
            ],
        )
        .unwrap();
        let text = String::from_utf8(out.clone()).unwrap();
        assert!(!text.contains(|c: char| ('\u{0}'..='\u{8}').contains(&c)
            || c == '\u{1f}'
            || c == '\u{fffe}'));
        let cells = read(&out);
        let a5 = cells.iter().find(|c| c.at == at("A5")).unwrap();
        assert_eq!(a5.value, Value::Text("tab\therebell\nok".into()));
        let b5 = cells.iter().find(|c| c.at == at("B5")).unwrap();
        assert_eq!(b5.formula.as_deref(), Some("\"a\"&A1"));
    }

    #[test]
    fn cell_names_and_ranges() {
        assert_eq!(at("C5"), CellRef { row: 5, col: 3 });
        assert_eq!(at("$aa$10"), CellRef { row: 10, col: 27 });
        assert_eq!(at("XFD1048576").name(), "XFD1048576");
        assert_eq!(CellRef { row: 7, col: 28 }.name(), "AB7");
        assert!(CellRef::parse("XFE1").is_none());
        assert!(CellRef::parse("A0").is_none());
        let r = Range::parse("'My ''best'' sheet'!D9:B2").unwrap();
        assert_eq!(r.sheet.as_deref(), Some("My 'best' sheet"));
        assert_eq!((r.start, r.end), (at("B2"), at("D9")));
        assert_eq!(Range::parse("C5").unwrap().end, at("C5"));
        assert!(Range::parse("Sheet1!").is_err());
    }

    #[test]
    fn sheets_and_shared_strings() {
        let wb = br#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/><sheet name="Q&amp;A" sheetId="2" r:id="rId2"/></sheets></workbook>"#;
        let rels = br#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>"#;
        assert_eq!(
            sheets(wb, rels).unwrap(),
            vec![
                ("Sales".into(), "xl/worksheets/sheet1.xml".into()),
                ("Q&A".into(), "xl/worksheets/sheet2.xml".into())
            ]
        );
        let sst = br#"<sst><si><t>plain</t></si><si><r><t>rich </t></r><r><t>text</t></r><rPh><t>skip</t></rPh></si><si/><si><t>a &lt; b</t></si></sst>"#;
        assert_eq!(
            shared_strings(sst).unwrap(),
            vec!["plain", "rich text", "", "a < b"]
        );
    }

    #[test]
    fn reads_values_formulas_and_types_in_a_range() {
        let cells = read(SHEET.as_bytes());
        assert_eq!(
            cells,
            vec![
                Cell {
                    at: at("A1"),
                    value: Value::Text("Name".into()),
                    formula: None,
                    shared: None
                },
                Cell {
                    at: at("B1"),
                    value: Value::Number(12.5),
                    formula: None,
                    shared: None
                },
                Cell {
                    at: at("C1"),
                    value: Value::Number(25.0),
                    formula: Some("B1*2".into()),
                    shared: None
                },
                Cell {
                    at: at("A3"),
                    value: Value::Text("Tom & Jerry".into()),
                    formula: None,
                    shared: None
                },
                Cell {
                    at: at("B3"),
                    value: Value::Bool(true),
                    formula: None,
                    shared: None
                },
            ]
        );
        let some = cells_in_xml(
            SHEET.as_bytes(),
            &["Name".into()],
            &Range::parse("B1:C1").unwrap(),
        );
        assert_eq!(some.unwrap().len(), 2);
    }

    #[test]
    fn writes_cells_keeping_styles_order_and_everything_else() {
        let out = edit_sheet_xml(
            SHEET.as_bytes(),
            &[
                edit("B1", Value::Number(40.0)),
                edit("A2", Value::Text("new <row> & more".into())),
                edit("D1", Value::Bool(false)),
                edit("A4", Value::Number(1.0)),
                CellEdit {
                    at: at("C3"),
                    value: Value::Empty,
                    formula: Some("=SUM(B1:B3)".into()),
                },
                edit("A6", Value::Text("past the end".into())),
            ],
        )
        .unwrap();
        let text = String::from_utf8(out.clone()).unwrap();
        // The style of B1 is kept; untouched parts pass through.
        assert!(text.contains(r#"<c r="B1" s="2"><v>40</v></c>"#), "{text}");
        assert!(text.contains(r#"<dimension ref="A1:C3"/>"#));
        assert!(text.contains(r#"<pageMargins left="0.7"/>"#));
        assert!(text.contains(r#"<c r="C1"><f>B1*2</f><v>25</v></c>"#));
        // A changed row drops its spans hint; rows are in order.
        assert!(text.contains(r#"<row r="1"><c r="A1""#));
        let rows: Vec<usize> = [
            "<row r=\"1\"",
            "<row r=\"2\"",
            "<row r=\"3\"",
            "<row r=\"4\"",
            "<row r=\"6\"",
        ]
        .iter()
        .map(|r| text.find(r).unwrap())
        .collect();
        assert!(rows.windows(2).all(|w| w[0] < w[1]), "{text}");
        // An empty row element keeps its attributes and gains the cell.
        assert!(
            text.contains(r#"<row r="4" s="5" customFormat="1"><c r="A4"><v>1</v></c></row>"#),
            "{text}"
        );
        let cells = read(&out);
        let value = |n: &str| {
            cells
                .iter()
                .find(|c| c.at == at(n))
                .map(|c| c.value.clone())
        };
        assert_eq!(value("A2"), Some(Value::Text("new <row> & more".into())));
        assert_eq!(value("D1"), Some(Value::Bool(false)));
        assert_eq!(value("A6"), Some(Value::Text("past the end".into())));
        let c3 = cells.iter().find(|c| c.at == at("C3")).unwrap();
        assert_eq!(c3.formula.as_deref(), Some("SUM(B1:B3)"));
        // Cells in a row stay in column order: A1, B1, C1, D1.
        let pos = |s: &str| text.find(s).unwrap();
        assert!(pos(r#"r="C1""#) < pos(r#"r="D1""#));
    }

    #[test]
    fn clearing_keeps_a_styled_cell_and_drops_a_plain_one() {
        let out = edit_sheet_xml(
            SHEET.as_bytes(),
            &[edit("B1", Value::Empty), edit("A3", Value::Empty)],
        )
        .unwrap();
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains(r#"<c r="B1" s="2"/>"#), "{text}");
        assert!(!text.contains(r#"r="A3""#), "{text}");
        assert!(text.contains(r#"<c r="B3" t="b">"#));
    }

    #[test]
    fn writes_into_an_empty_sheet() {
        let empty = br#"<worksheet><sheetData/></worksheet>"#;
        let out = edit_sheet_xml(empty, &[edit("B2", Value::Number(3.0))]).unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"<worksheet><sheetData><row r="2"><c r="B2"><v>3</v></c></row></sheetData></worksheet>"#
        );
    }

    #[test]
    fn recalculates_on_load() {
        let with = br#"<workbook><sheets/><calcPr calcId="191029" fullCalcOnLoad="0"/></workbook>"#;
        assert_eq!(
            String::from_utf8(recalc_on_load(with).unwrap()).unwrap(),
            r#"<workbook><sheets/><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>"#
        );
        let before_ext = br#"<workbook><sheets/><extLst><ext/></extLst></workbook>"#;
        assert_eq!(
            String::from_utf8(recalc_on_load(before_ext).unwrap()).unwrap(),
            r#"<workbook><sheets/><calcPr fullCalcOnLoad="1"/><extLst><ext/></extLst></workbook>"#
        );
        let none = br#"<workbook><sheets/></workbook>"#;
        assert_eq!(
            String::from_utf8(recalc_on_load(none).unwrap()).unwrap(),
            r#"<workbook><sheets/><calcPr fullCalcOnLoad="1"/></workbook>"#
        );
    }

    /// A two-sheet workbook package, with a styles part that a write must leave as it was.
    fn workbook_file() -> (tempfile::TempDir, std::path::PathBuf) {
        let wb = br#"<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sales" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>"#;
        let rels = br#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>"#;
        let bytes = crate::testutil::package_bytes(&[
            ("xl/workbook.xml", &wb[..]),
            ("xl/_rels/workbook.xml.rels", &rels[..]),
            (
                "xl/sharedStrings.xml",
                &br#"<sst><si><t>Name</t></si></sst>"#[..],
            ),
            (
                "xl/styles.xml",
                &br#"<styleSheet><fonts count="1"/></styleSheet>"#[..],
            ),
            ("xl/worksheets/sheet1.xml", SHEET.as_bytes()),
            (
                "xl/worksheets/sheet2.xml",
                &br#"<worksheet><sheetData/></worksheet>"#[..],
            ),
        ]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("book.xlsx");
        std::fs::write(&path, bytes).unwrap();
        (dir, path)
    }

    #[test]
    fn reads_and_writes_a_workbook_leaving_other_parts_alone() {
        let (_dir, path) = workbook_file();
        let pkg = Package::open(&path, &crate::Guard::DEFAULT).unwrap();
        let (sheet, cells) = read_range(&pkg, &Range::parse("A1:B1").unwrap()).unwrap();
        assert_eq!(sheet, "Sales");
        assert_eq!(cells[0].value, Value::Text("Name".into()));
        let styles = pkg.part("xl/styles.xml").unwrap();
        let written = write_cells(
            &pkg,
            Some("notes"),
            &[edit("C2", Value::Text("hello".into()))],
        )
        .unwrap();
        assert_eq!(written.sheet, "Notes");
        let again = Package::open(&path, &crate::Guard::DEFAULT).unwrap();
        let (_, cells) = read_range(&again, &Range::parse("Notes!A1:D9").unwrap()).unwrap();
        assert_eq!(
            cells,
            vec![Cell {
                at: at("C2"),
                value: Value::Text("hello".into()),
                formula: None,
                shared: None
            }]
        );
        assert_eq!(again.part("xl/styles.xml").unwrap(), styles);
        let workbook = String::from_utf8(again.part("xl/workbook.xml").unwrap().unwrap()).unwrap();
        assert!(workbook.contains(r#"fullCalcOnLoad="1""#));
        // The first read is stale now: writing from it is refused.
        assert!(matches!(
            write_cells(&pkg, None, &[edit("A1", Value::Number(1.0))]),
            Err(XlsxError::Package(crate::OfficeError::Changed))
        ));
    }

    #[test]
    fn a_missing_sheet_names_the_sheets_there_are() {
        let (_dir, path) = workbook_file();
        let pkg = Package::open(&path, &crate::Guard::DEFAULT).unwrap();
        let err = read_range(&pkg, &Range::parse("Budget!A1").unwrap()).unwrap_err();
        assert_eq!(
            err.to_string(),
            r#"no sheet named "Budget"; the sheets are Sales, Notes"#
        );
    }
}
