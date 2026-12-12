// SPDX-License-Identifier: MIT
//! Office documents as agents read and edit them, through `codesense-office`: a Word file's
//! outline and text beside its bytes, and paragraph edits written through the app's own
//! locked, watcher-suppressed content save.

use std::path::Path;

use codesense_office::docx::{self, Edit};
use codesense_office::{Guard, Package};
use serde_json::{json, Value};

/// The most text an agent read returns for one document.
const MAX_TEXT: usize = 256 * 1024;

fn is_docx(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("docx"))
}

/// What `read_content_file` returns for an Office file beside its bytes: `{format, outline,
/// text, paragraphs}`; `None` for any other file, or one that does not open.
pub(crate) fn extract(path: &Path) -> Option<Value> {
    if !is_docx(path) {
        return None;
    }
    let package = Result::ok(Package::open(path, &Guard::DEFAULT))?;
    let document = Result::ok(docx::read(&package))?;
    let mut text = codesense_office::docx::Document::text(&document);
    let truncated = text.len() > MAX_TEXT;
    if truncated {
        let mut end = MAX_TEXT;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    Some(json!({
        "format": "docx",
        "sha256": package.sha256(),
        "outline": document.outline().iter().map(|h| json!({"id": h.id, "level": h.level, "title": h.title})).collect::<Vec<_>>(),
        "paragraphs": document.paragraphs.iter().map(|p| {
            let mut row = json!({"id": p.id, "text": p.text});
            if let Some(level) = p.heading { row["heading"] = level.into(); }
            if let Some(style) = &p.style { row["style"] = json!(style); }
            if p.in_table { row["inTable"] = true.into(); }
            row
        }).collect::<Vec<_>>(),
        "text": text,
        "truncated": truncated,
    }))
}

/// One edit of a `doc_edit` call.
#[derive(Debug, Clone, serde::Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DocEditItem {
    /// The id of the paragraph whose text this replaces (from `read_content_file`'s
    /// `document.paragraphs`). It keeps its style and its first run's formatting.
    #[serde(default)]
    pub replace: Option<String>,
    /// Or the id of the paragraph to add a new one after.
    #[serde(default)]
    pub insert_after: Option<String>,
    /// The paragraph's text; `\t` is a tab, `\n` a line break.
    pub text: String,
    /// For an insert: a paragraph style id (e.g. `Heading2`). Without one, a paragraph after
    /// a heading is body text, and after anything else it takes that paragraph's style.
    #[serde(default)]
    pub style: Option<String>,
}

/// `items` as edits: each names exactly one of `replace` or `insertAfter`.
pub(crate) fn edits_from(items: &[DocEditItem]) -> Result<Vec<Edit>, String> {
    if <[DocEditItem]>::is_empty(items) {
        return Err("edits is empty".into());
    }
    items
        .iter()
        .map(|item| match (&item.replace, &item.insert_after) {
            (Some(id), None) => Ok(Edit::Replace {
                id: id.clone(),
                text: item.text.clone(),
            }),
            (None, Some(after)) => Ok(Edit::InsertAfter {
                after: after.clone(),
                text: item.text.clone(),
                style: item.style.clone(),
            }),
            _ => Err("each edit names exactly one of replace or insertAfter".into()),
        })
        .collect()
}

/// Applies `edits` to the Word file at `path` (already admitted for writing) and saves it
/// through the editor's lock: refused when the file is not the version `expected` names (or,
/// with none, the version just read). Returns `{path, sha256}`.
pub(crate) fn edit_docx(
    app: &tauri::AppHandle,
    path: &Path,
    edits: &[Edit],
    expected: Option<&str>,
) -> Result<Value, String> {
    if !is_docx(path) {
        return Err("doc_edit edits Word documents (.docx)".into());
    }
    let package = Package::open(path, &Guard::DEFAULT).map_err(|e| e.to_string())?;
    if expected.is_some_and(|sha| sha != package.sha256()) {
        return Err(codesense_office::OfficeError::Changed.to_string());
    }
    let bytes = docx::edited_bytes(&package, edits).map_err(|e| e.to_string())?;
    let sha = super::files::write_locked_content(app, path, Some(package.sha256()), &bytes)?;
    Ok(json!({"path": path.to_string_lossy(), "sha256": sha}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn docx(dir: &tempfile::TempDir, name: &str) -> std::path::PathBuf {
        let document = br#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p><w:p><w:r><w:t>Ship it.</w:t></w:r></w:p></w:body></w:document>"#;
        let styles = br#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>"#;
        let path = dir.path().join(name);
        std::fs::write(
            &path,
            codesense_office::testutil::package_bytes(&[
                ("word/document.xml", document),
                ("word/styles.xml", styles),
            ]),
        )
        .unwrap();
        path
    }

    #[test]
    fn a_word_document_reads_as_its_outline_and_paragraphs() {
        let dir = tempfile::tempdir().unwrap();
        let read = extract(&docx(&dir, "plan.docx")).unwrap();
        assert_eq!(read["format"], "docx");
        assert_eq!(
            read["outline"],
            json!([{"id": "p0", "level": 1, "title": "Plan"}])
        );
        assert_eq!(
            read["paragraphs"],
            json!([
                {"id": "p0", "text": "Plan", "heading": 1, "style": "Heading1"},
                {"id": "p1", "text": "Ship it."}
            ])
        );
        assert_eq!(read["text"], "# Plan\nShip it.\n");
        assert_eq!(read["truncated"], false);
        assert_eq!(read["sha256"].as_str().unwrap().len(), 64);
    }

    #[test]
    fn other_files_and_damaged_documents_read_as_nothing_more() {
        let dir = tempfile::tempdir().unwrap();
        let notes = dir.path().join("notes.md");
        std::fs::write(&notes, "# notes").unwrap();
        assert_eq!(extract(&notes), None);
        let broken = dir.path().join("broken.docx");
        std::fs::write(&broken, b"not a zip").unwrap();
        assert_eq!(extract(&broken), None);
        // The extension decides, whatever its case.
        assert!(extract(&docx(&dir, "LOUD.DOCX")).is_some());
    }

    #[test]
    fn each_edit_names_exactly_one_paragraph_to_replace_or_follow() {
        let item = |replace: Option<&str>, after: Option<&str>| DocEditItem {
            replace: replace.map(str::to_string),
            insert_after: after.map(str::to_string),
            text: "t".into(),
            style: None,
        };
        assert_eq!(
            edits_from(&[item(Some("p1"), None), item(None, Some("p0"))]).unwrap(),
            [
                Edit::Replace {
                    id: "p1".into(),
                    text: "t".into()
                },
                Edit::InsertAfter {
                    after: "p0".into(),
                    text: "t".into(),
                    style: None
                },
            ]
        );
        assert!(edits_from(&[item(Some("a"), Some("b"))]).is_err());
        assert!(edits_from(&[item(None, None)]).is_err());
        assert!(edits_from(&[]).is_err());
    }
}
