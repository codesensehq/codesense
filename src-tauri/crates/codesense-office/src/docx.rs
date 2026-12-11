// SPDX-License-Identifier: MIT
//! Word documents: the paragraph model an agent reads and edits on a [`Package`].
//!
//! Reading walks `word/document.xml` once and records each paragraph (`w:p`): its id, style,
//! heading level and plain text, and where its bytes lie. An edit splices new bytes over only
//! the paragraphs it touches, so the rest of the document, and every other part of the package,
//! stays exactly as Word wrote it.

use std::collections::{BTreeMap, HashMap};
use std::ops::Range;

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

use crate::package::{OfficeError, Package};

const DOCUMENT: &str = "word/document.xml";
const STYLES: &str = "word/styles.xml";

/// One paragraph of the document body, tables and text boxes included, in reading order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paragraph {
    /// Word's own `w14:paraId` when the paragraph has one, else `p<n>` (its place in reading
    /// order), so an agent can name it in an edit.
    pub id: String,
    /// Its paragraph style id (`w:pStyle`), if any.
    pub style: Option<String>,
    /// Its heading level, 1 for a top heading: from its own outline level, else its style's.
    pub heading: Option<u8>,
    /// Whether it sits in a table cell.
    pub in_table: bool,
    /// Its plain text: runs, tabs as `\t`, breaks as `\n`; deleted text left out.
    pub text: String,
    span: Range<usize>,
    props: Option<Range<usize>>,
    first_run_props: Option<Range<usize>>,
    markers: Vec<Range<usize>>,
    /// It holds paragraphs of its own (a text box): replacing it would drop them.
    holds_paragraphs: bool,
}

/// A document as an agent reads it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Document {
    pub paragraphs: Vec<Paragraph>,
}

/// One heading of the outline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Heading {
    pub id: String,
    pub level: u8,
    pub title: String,
}

impl Document {
    /// The headings, in order.
    pub fn outline(&self) -> Vec<Heading> {
        self.paragraphs
            .iter()
            .filter_map(|p| {
                p.heading.map(|level| Heading {
                    id: p.id.clone(),
                    level,
                    title: p.text.trim().to_string(),
                })
            })
            .collect()
    }

    /// The whole text, a paragraph per line, headings marked with `#`s as in Markdown.
    pub fn text(&self) -> String {
        let mut out = String::new();
        for p in &self.paragraphs {
            if let Some(level) = p.heading {
                out.push_str(&"#".repeat(usize::from(level)));
                out.push(' ');
            }
            out.push_str(&p.text);
            out.push('\n');
        }
        out
    }
}

/// An edit to a document's body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Edit {
    /// Replace paragraph `id`'s text. It keeps its paragraph properties, its bookmarks and its
    /// first run's formatting.
    Replace { id: String, text: String },
    /// Add a paragraph after paragraph `after`: with `style` when given; else a body paragraph
    /// after a heading, or the same properties as `after` otherwise.
    InsertAfter {
        after: String,
        text: String,
        style: Option<String>,
    },
}

fn corrupt(error: impl std::fmt::Display) -> OfficeError {
    OfficeError::Corrupt(format!("{DOCUMENT}: {error}"))
}

/// Reads the document in `package`.
pub fn read(package: &Package) -> Result<Document, OfficeError> {
    let xml = package.part(DOCUMENT)?.ok_or(OfficeError::NotOffice)?;
    let styles = match package.part(STYLES)? {
        Some(styles) => style_levels(&styles),
        None => HashMap::new(),
    };
    parse(&xml, &styles)
}

/// Applies `edits` to the document in `package` and writes it back; returns the new sha256.
/// Every edit names a paragraph from the same read, so an id that is not there refuses the
/// whole set and writes nothing.
pub fn edit(package: &Package, edits: &[Edit]) -> Result<String, OfficeError> {
    package.write(&changes(package, edits)?)
}

/// The package's bytes with `edits` applied, for a caller that writes through its own gate.
pub fn edited_bytes(package: &Package, edits: &[Edit]) -> Result<Vec<u8>, OfficeError> {
    package.bytes_with(&changes(package, edits)?)
}

fn changes(package: &Package, edits: &[Edit]) -> Result<BTreeMap<String, Vec<u8>>, OfficeError> {
    let xml = package.part(DOCUMENT)?.ok_or(OfficeError::NotOffice)?;
    let styles = match package.part(STYLES)? {
        Some(styles) => style_levels(&styles),
        None => HashMap::new(),
    };
    let document = parse(&xml, &styles)?;
    let edited = apply(&xml, &document, edits)?;
    // Never hand back a document this reader can't read again.
    parse(&edited, &styles)?;
    Ok(BTreeMap::from([(DOCUMENT.to_string(), edited)]))
}

/// Each paragraph style's heading level: its outline level, else a `heading N` name.
fn style_levels(styles: &[u8]) -> HashMap<String, u8> {
    let mut levels = HashMap::new();
    let mut reader = Reader::from_reader(styles);
    let mut current: Option<String> = None;
    loop {
        let event = match reader.read_event() {
            Ok(Event::Eof) | Err(_) => break,
            Ok(event) => event,
        };
        match event {
            Event::Start(e) if e.name().as_ref() == "w:style" => {
                current = attr(&e, "w:styleId");
            }
            Event::End(e) if e.name().as_ref() == "w:style" => current = None,
            Event::Empty(e) | Event::Start(e) => {
                let Some(id) = &current else { continue };
                let level = match e.name().as_ref() {
                    "w:outlineLvl" => attr(&e, "w:val")
                        .and_then(|v| v.parse::<u8>().ok())
                        .filter(|v| *v < 9)
                        .map(|v| v + 1),
                    "w:name" => attr(&e, "w:val").and_then(|name| {
                        let lower = name.to_ascii_lowercase();
                        lower.strip_prefix("heading ")?.parse::<u8>().ok()
                    }),
                    _ => None,
                };
                if let Some(level) = level.filter(|l| (1..=9).contains(l)) {
                    levels.entry(id.clone()).or_insert(level);
                }
            }
            _ => {}
        }
    }
    levels
}

fn attr(e: &BytesStart<'_>, name: &str) -> Option<String> {
    e.attributes()
        .flatten()
        .find(|a| a.key.as_ref() == name)
        .map(|a| a.value.into_owned())
}

/// A paragraph being read.
struct Open {
    p: Paragraph,
    outline: Option<u8>,
    in_props: bool,
    run_depth: usize,
    /// How deep in `w:pPr` / a run's `w:rPr`: a tracked change (`w:pPrChange`, `w:rPrChange`)
    /// nests the old properties inside the current ones, and only the outermost are its own.
    props_depth: usize,
    run_props_depth: usize,
}

fn parse(xml: &[u8], styles: &HashMap<String, u8>) -> Result<Document, OfficeError> {
    let mut reader = Reader::from_reader(xml);
    let mut stack: Vec<Open> = Vec::new();
    let mut done: Vec<(usize, Paragraph)> = Vec::new();
    let mut opened = 0usize;
    let mut tables = 0usize;
    let mut deleted = 0usize;
    let mut instr = 0usize;
    loop {
        let start = reader.buffer_position() as usize;
        let event = reader.read_event().map_err(corrupt)?;
        let end = reader.buffer_position() as usize;
        match event {
            Event::Eof => break,
            Event::Start(e) => match e.name().as_ref() {
                "w:p" => {
                    if let Some(parent) = stack.last_mut() {
                        parent.p.holds_paragraphs = true;
                    }
                    stack.push(Open {
                        p: Paragraph {
                            id: attr(&e, "w14:paraId").unwrap_or_else(|| format!("p{opened}")),
                            style: None,
                            heading: None,
                            in_table: tables > 0,
                            text: String::new(),
                            span: start..start,
                            props: None,
                            first_run_props: None,
                            markers: Vec::new(),
                            holds_paragraphs: false,
                        },
                        outline: None,
                        in_props: false,
                        run_depth: 0,
                        props_depth: 0,
                        run_props_depth: 0,
                    });
                    opened += 1;
                }
                "w:tbl" => tables += 1,
                "w:del" | "w:moveFrom" => deleted += 1,
                "w:instrText" => instr += 1,
                "w:pPr" => {
                    if let Some(open) = stack.last_mut() {
                        if open.run_depth == 0 {
                            open.props_depth += 1;
                            if open.props_depth == 1 {
                                open.in_props = true;
                                open.p.props = Some(start..start);
                            }
                        }
                    }
                }
                "w:r" => {
                    if let Some(open) = stack.last_mut() {
                        open.run_depth += 1;
                    }
                }
                "w:rPr" => {
                    if let Some(open) = stack.last_mut() {
                        if open.run_depth > 0 {
                            open.run_props_depth += 1;
                            if open.run_props_depth == 1 && open.p.first_run_props.is_none() {
                                open.p.first_run_props = Some(start..start);
                            }
                        }
                    }
                }
                _ => {}
            },
            Event::End(e) => match e.name().as_ref() {
                "w:p" => {
                    if let Some(mut open) = stack.pop() {
                        open.p.span.end = end;
                        open.p.heading = open
                            .outline
                            .or_else(|| open.p.style.as_ref().and_then(|s| styles.get(s).copied()));
                        let order = done.len();
                        done.push((order, open.p));
                    }
                }
                "w:tbl" => tables = tables.saturating_sub(1),
                "w:del" | "w:moveFrom" => deleted = deleted.saturating_sub(1),
                "w:instrText" => instr = instr.saturating_sub(1),
                "w:pPr" => {
                    if let Some(open) = stack.last_mut() {
                        if open.run_depth == 0 && open.props_depth > 0 {
                            if open.props_depth == 1 {
                                open.in_props = false;
                                if let Some(props) = &mut open.p.props {
                                    props.end = end;
                                }
                            }
                            open.props_depth -= 1;
                        }
                    }
                }
                "w:r" => {
                    if let Some(open) = stack.last_mut() {
                        open.run_depth = open.run_depth.saturating_sub(1);
                    }
                }
                "w:rPr" => {
                    if let Some(open) = stack.last_mut() {
                        if open.run_depth > 0 && open.run_props_depth > 0 {
                            if open.run_props_depth == 1 {
                                if let Some(props) = &mut open.p.first_run_props {
                                    if props.end == props.start {
                                        props.end = end;
                                    }
                                }
                            }
                            open.run_props_depth -= 1;
                        }
                    }
                }
                _ => {}
            },
            Event::Empty(e) => {
                let name = e.name();
                let Some(open) = stack.last_mut() else {
                    if name.as_ref() == "w:p" {
                        // An empty paragraph: `<w:p/>`.
                        let id = attr(&e, "w14:paraId").unwrap_or_else(|| format!("p{opened}"));
                        opened += 1;
                        let order = done.len();
                        done.push((
                            order,
                            Paragraph {
                                id,
                                style: None,
                                heading: None,
                                in_table: tables > 0,
                                text: String::new(),
                                span: start..end,
                                props: None,
                                first_run_props: None,
                                markers: Vec::new(),
                                holds_paragraphs: false,
                            },
                        ));
                    }
                    continue;
                };
                match name.as_ref() {
                    "w:pStyle" if open.props_depth == 1 => open.p.style = attr(&e, "w:val"),
                    "w:outlineLvl" if open.props_depth == 1 => {
                        open.outline = attr(&e, "w:val")
                            .and_then(|v| v.parse::<u8>().ok())
                            .filter(|v| *v < 9)
                            .map(|v| v + 1);
                    }
                    "w:tab" if open.run_depth > 0 && deleted == 0 => open.p.text.push('\t'),
                    "w:br" | "w:cr" if open.run_depth > 0 && deleted == 0 => open.p.text.push('\n'),
                    "w:bookmarkStart"
                    | "w:bookmarkEnd"
                    | "w:commentRangeStart"
                    | "w:commentRangeEnd"
                        if open.run_depth == 0 =>
                    {
                        open.p.markers.push(start..end);
                    }
                    "w:rPr"
                        if open.run_depth > 0
                            && open.run_props_depth == 0
                            && open.p.first_run_props.is_none() =>
                    {
                        open.p.first_run_props = Some(start..end);
                    }
                    "w:pPr" if open.run_depth == 0 && open.props_depth == 0 => {
                        open.p.props = Some(start..end)
                    }
                    _ => {}
                }
            }
            Event::Text(t) => {
                if let Some(open) = stack.last_mut() {
                    if open.run_depth > 0 && deleted == 0 && instr == 0 {
                        open.p.text.push_str(&t.xml10_content());
                    }
                }
            }
            Event::GeneralRef(r) => {
                if let Some(open) = stack.last_mut() {
                    if open.run_depth > 0 && deleted == 0 && instr == 0 {
                        let ch = match r.resolve_char_ref().map_err(corrupt)? {
                            Some(ch) => Some(ch),
                            None => match r.into_inner().as_ref() {
                                "amp" => Some('&'),
                                "lt" => Some('<'),
                                "gt" => Some('>'),
                                "quot" => Some('"'),
                                "apos" => Some('\''),
                                _ => None,
                            },
                        };
                        open.p.text.extend(ch);
                    }
                }
            }
            _ => {}
        }
    }
    // Nested paragraphs (text boxes) close before their container: reading order is by start.
    done.sort_by_key(|(_, p)| p.span.start);
    // Word documents can repeat a `w14:paraId`; a repeat gets `~2`, `~3`, so every id names
    // exactly one paragraph.
    let mut seen: HashMap<String, usize> = HashMap::new();
    for (_, p) in &mut done {
        let count = seen.entry(p.id.clone()).or_insert(0);
        *count += 1;
        if *count > 1 {
            p.id = format!("{}~{count}", p.id);
        }
    }
    Ok(Document {
        paragraphs: done.into_iter().map(|(_, p)| p).collect(),
    })
}

/// Whether XML 1.0 allows `c` in text at all; Word refuses a file with any other.
fn xml_char(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r') || (c >= ' ' && c != '\u{FFFE}' && c != '\u{FFFF}')
}

/// `text` escaped for XML, with the characters XML forbids left out.
fn escape(text: &str) -> String {
    text.chars()
        .filter(|c| xml_char(*c))
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// `text` as one run, with `props` (an `<w:rPr>` element) when given: tabs and line breaks
/// become Word's own elements.
fn run(text: &str, props: &[u8]) -> Vec<u8> {
    let mut out = b"<w:r>".to_vec();
    out.extend_from_slice(props);
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            out.extend_from_slice(b"<w:br/>");
        }
        for (j, piece) in line.split('\t').enumerate() {
            if j > 0 {
                out.extend_from_slice(b"<w:tab/>");
            }
            if !piece.is_empty() {
                out.extend_from_slice(b"<w:t xml:space=\"preserve\">");
                out.extend_from_slice(escape(piece).as_bytes());
                out.extend_from_slice(b"</w:t>");
            }
        }
    }
    out.extend_from_slice(b"</w:r>");
    out
}

/// The opening tag of paragraph `p` (its attributes, `w14:paraId` included).
fn open_tag<'x>(xml: &'x [u8], p: &Paragraph) -> &'x [u8] {
    let span = &xml[p.span.clone()];
    let end = span
        .iter()
        .position(|b| *b == b'>')
        .map_or(span.len(), |i| i + 1);
    let tag = &span[..end];
    // An empty `<w:p/>` opens a paragraph that now has content.
    tag.strip_suffix(b"/>").map_or(tag, |t| t)
}

fn replaced(xml: &[u8], p: &Paragraph, text: &str) -> Vec<u8> {
    let mut out = open_tag(xml, p).to_vec();
    if !out.ends_with(b">") {
        out.push(b'>');
    }
    if let Some(props) = &p.props {
        out.extend_from_slice(&xml[props.clone()]);
    }
    for marker in &p.markers {
        out.extend_from_slice(&xml[marker.clone()]);
    }
    let run_props = p
        .first_run_props
        .as_ref()
        .map_or(&[][..], |r| &xml[r.clone()]);
    out.extend_from_slice(&run(text, run_props));
    out.extend_from_slice(b"</w:p>");
    out
}

fn inserted(xml: &[u8], after: &Paragraph, text: &str, style: Option<&str>) -> Vec<u8> {
    let mut out = b"<w:p>".to_vec();
    match style {
        Some(style) => {
            out.extend_from_slice(b"<w:pPr><w:pStyle w:val=\"");
            out.extend_from_slice(escape(style).replace('"', "&quot;").as_bytes());
            out.extend_from_slice(b"\"/></w:pPr>");
        }
        None if after.heading.is_none() => {
            if let Some(props) = &after.props {
                out.extend_from_slice(&xml[props.clone()]);
            }
        }
        None => {}
    }
    out.extend_from_slice(&run(text, &[]));
    out.extend_from_slice(b"</w:p>");
    out
}

/// `xml` with `edits` spliced in: only the named paragraphs' bytes change.
fn apply(xml: &[u8], document: &Document, edits: &[Edit]) -> Result<Vec<u8>, OfficeError> {
    let by_id: HashMap<&str, &Paragraph> = document
        .paragraphs
        .iter()
        .map(|p| (p.id.as_str(), p))
        .collect();
    let find = |id: &str| {
        by_id
            .get(id)
            .copied()
            .ok_or_else(|| OfficeError::Corrupt(format!("no paragraph {id} in the document")))
    };
    // Splices by byte range, applied from the end so earlier ranges stay valid.
    let mut splices: Vec<(Range<usize>, Vec<u8>)> = Vec::new();
    for edit in edits {
        match edit {
            Edit::Replace { id, text } => {
                let p = find(id)?;
                if p.holds_paragraphs {
                    return Err(OfficeError::Corrupt(format!(
                        "paragraph {id} holds a text box; edit the paragraphs inside it"
                    )));
                }
                if splices.iter().any(|(r, _)| r == &p.span) {
                    return Err(OfficeError::Corrupt(format!("paragraph {id} edited twice")));
                }
                splices.push((p.span.clone(), replaced(xml, p, text)));
            }
            Edit::InsertAfter { after, text, style } => {
                let p = find(after)?;
                let at = p.span.end..p.span.end;
                splices.push((at, inserted(xml, p, text, style.as_deref())));
            }
        }
    }
    // Applied from the end of the document backwards. At one point, inserts go before the
    // replacement that ends there (so they land after its new bytes), and later inserts before
    // earlier ones (so they read in the order given).
    let mut order: Vec<usize> = (0..splices.len()).collect();
    order.sort_by(|&a, &b| {
        let (ra, rb) = (&splices[a].0, &splices[b].0);
        rb.end
            .cmp(&ra.end)
            .then_with(|| rb.is_empty().cmp(&ra.is_empty()))
            .then_with(|| b.cmp(&a))
    });
    // Ranges never overlap (a paragraph is replaced once, never one that holds others), and an
    // insert never lands inside a replaced paragraph; a slip here would corrupt the document.
    for (a, (ra, _)) in splices.iter().enumerate() {
        for (rb, _) in &splices[a + 1..] {
            let inside = |point: usize, r: &Range<usize>| r.start < point && point < r.end;
            if (!ra.is_empty() && !rb.is_empty() && ra.start < rb.end && rb.start < ra.end)
                || (rb.is_empty() && inside(rb.start, ra))
                || (ra.is_empty() && inside(ra.start, rb))
            {
                return Err(OfficeError::Corrupt("edits overlap".into()));
            }
        }
    }
    let mut out = xml.to_vec();
    for i in order {
        let (range, bytes) = &splices[i];
        out.splice(range.clone(), bytes.iter().copied());
    }
    Ok(out)
}

#[cfg(test)]
mod tests;
