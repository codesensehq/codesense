// SPDX-License-Identifier: MIT
use super::*;
use crate::package::tests::package_bytes;
use crate::Guard;

const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml""#;

fn body(paragraphs: &str) -> Vec<u8> {
    format!(r#"<?xml version="1.0" encoding="UTF-8"?><w:document {W}><w:body>{paragraphs}<w:sectPr/></w:body></w:document>"#).into_bytes()
}

const STYLES_XML: &[u8] = br#"<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
<w:style w:type="paragraph" w:styleId="Rubrik2"><w:name w:val="Rubrik 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>"#;

/// A report: a title, a styled body paragraph with a bookmark, a localized level-2 heading,
/// a table, tracked deletions and a field.
fn report() -> Vec<u8> {
    body(concat!(
        r#"<w:p w14:paraId="1A2B3C4D"><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan &amp; risks</w:t></w:r></w:p>"#,
        r#"<w:p w14:paraId="00000002"><w:pPr><w:jc w:val="both"/></w:pPr><w:bookmarkStart w:id="0" w:name="intro"/><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:t xml:space="preserve">Old </w:t></w:r><w:r><w:t>text</w:t><w:tab/><w:t>here</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>"#,
        r#"<w:p><w:pPr><w:pStyle w:val="Rubrik2"/></w:pPr><w:r><w:t>Risks</w:t></w:r></w:p>"#,
        r#"<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"#,
        r#"<w:p><w:r><w:t>kept</w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:r><w:instrText>PAGE</w:instrText></w:r></w:p>"#,
        r#"<w:p/>"#,
    ))
}

fn open(document: Vec<u8>) -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("report.docx");
    let bytes = package_bytes(&[
        ("word/document.xml", &document),
        ("word/styles.xml", STYLES_XML),
        ("word/media/image1.png", b"\x89PNG not really"),
    ]);
    std::fs::write(&path, bytes).unwrap();
    (dir, path)
}

fn load(path: &std::path::Path) -> (Package, Document) {
    let package = Package::open(path, &Guard::DEFAULT).unwrap();
    let document = read(&package).unwrap();
    (package, document)
}

#[test]
fn reads_paragraphs_headings_and_text_in_reading_order() {
    let (_dir, path) = open(report());
    let (_, doc) = load(&path);
    let texts: Vec<&str> = doc.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(
        texts,
        [
            "Plan & risks",
            "Old text\there",
            "Risks",
            "cell",
            "kept",
            ""
        ]
    );
    let ids: Vec<&str> = doc.paragraphs.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids, ["1A2B3C4D", "00000002", "p2", "p3", "p4", "p5"]);
    assert!(doc.paragraphs[3].in_table);
    assert_eq!(
        doc.outline(),
        [
            Heading {
                id: "1A2B3C4D".into(),
                level: 1,
                title: "Plan & risks".into()
            },
            Heading {
                id: "p2".into(),
                level: 2,
                title: "Risks".into()
            },
        ]
    );
    assert!(doc
        .text()
        .starts_with("# Plan & risks\nOld text\there\n## Risks\n"));
}

#[test]
fn a_replace_keeps_the_paragraph_and_first_run_formatting_and_nothing_else_changes() {
    let (_dir, path) = open(report());
    let before = report();
    let (pkg, _) = load(&path);
    edit(
        &pkg,
        &[Edit::Replace {
            id: "00000002".into(),
            text: "New <words> & more".into(),
        }],
    )
    .unwrap();
    let (pkg, doc) = load(&path);
    assert_eq!(doc.paragraphs[1].text, "New <words> & more");
    assert_eq!(doc.paragraphs[1].id, "00000002");
    let xml = String::from_utf8(pkg.part("word/document.xml").unwrap().unwrap()).unwrap();
    let edited = r#"<w:p w14:paraId="00000002"><w:pPr><w:jc w:val="both"/></w:pPr><w:bookmarkStart w:id="0" w:name="intro"/><w:bookmarkEnd w:id="0"/><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:t xml:space="preserve">New &lt;words&gt; &amp; more</w:t></w:r></w:p>"#;
    assert!(xml.contains(edited), "{xml}");
    // Everything outside that paragraph is byte-identical.
    let before = String::from_utf8(before).unwrap();
    let old_p = &before[before.find(r#"<w:p w14:paraId="00000002">"#).unwrap()..];
    let old_p = &old_p[..old_p.find("</w:p>").unwrap() + "</w:p>".len()];
    assert_eq!(xml, before.replace(old_p, edited));
    // So are the other parts.
    assert_eq!(pkg.part("word/styles.xml").unwrap().unwrap(), STYLES_XML);
    assert_eq!(
        pkg.part("word/media/image1.png").unwrap().unwrap(),
        b"\x89PNG not really"
    );
}

#[test]
fn inserts_land_after_their_paragraph_in_the_order_given() {
    let (_dir, path) = open(report());
    let (pkg, _) = load(&path);
    edit(
        &pkg,
        &[
            Edit::Replace {
                id: "1A2B3C4D".into(),
                text: "Plan".into(),
            },
            Edit::InsertAfter {
                after: "1A2B3C4D".into(),
                text: "first".into(),
                style: None,
            },
            Edit::InsertAfter {
                after: "1A2B3C4D".into(),
                text: "second".into(),
                style: None,
            },
            Edit::InsertAfter {
                after: "p4".into(),
                text: "Next steps".into(),
                style: Some("Heading1".into()),
            },
        ],
    )
    .unwrap();
    let (_, doc) = load(&path);
    let texts: Vec<&str> = doc.paragraphs.iter().map(|p| p.text.as_str()).collect();
    assert_eq!(
        texts,
        [
            "Plan",
            "first",
            "second",
            "Old text\there",
            "Risks",
            "cell",
            "kept",
            "Next steps",
            ""
        ]
    );
    // After a heading, an insert is a body paragraph; a named style makes it a heading.
    assert_eq!(doc.paragraphs[1].heading, None);
    assert_eq!(doc.paragraphs[7].heading, Some(1));
}

#[test]
fn line_breaks_and_tabs_become_words_own_elements() {
    let (_dir, path) = open(report());
    let (pkg, _) = load(&path);
    edit(
        &pkg,
        &[Edit::Replace {
            id: "p5".into(),
            text: "a\tb\nc".into(),
        }],
    )
    .unwrap();
    let (pkg, doc) = load(&path);
    assert_eq!(doc.paragraphs[5].text, "a\tb\nc");
    let xml = String::from_utf8(pkg.part("word/document.xml").unwrap().unwrap()).unwrap();
    assert!(xml.contains(r#"<w:p><w:r><w:t xml:space="preserve">a</w:t><w:tab/><w:t xml:space="preserve">b</w:t><w:br/><w:t xml:space="preserve">c</w:t></w:r></w:p>"#), "{xml}");
}

#[test]
fn an_unknown_paragraph_refuses_the_whole_edit() {
    let (_dir, path) = open(report());
    let before = std::fs::read(&path).unwrap();
    let (pkg, _) = load(&path);
    let err = edit(
        &pkg,
        &[
            Edit::Replace {
                id: "1A2B3C4D".into(),
                text: "x".into(),
            },
            Edit::Replace {
                id: "nope".into(),
                text: "y".into(),
            },
        ],
    )
    .unwrap_err();
    assert!(err.to_string().contains("no paragraph nope"), "{err}");
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

/// The saved document reads back: it is well-formed XML this reader accepts.
fn reread(path: &std::path::Path) -> Document {
    load(path).1
}

#[test]
fn a_tracked_formatting_change_keeps_the_runs_own_properties_whole() {
    let doc = body(concat!(
        r#"<w:p><w:r><w:rPr><w:b/><w:rPrChange w:id="1" w:author="A"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:t>bold now</w:t></w:r></w:p>"#,
    ));
    let (_dir, path) = open(doc);
    let (pkg, _) = load(&path);
    edit(
        &pkg,
        &[Edit::Replace {
            id: "p0".into(),
            text: "changed".into(),
        }],
    )
    .unwrap();
    let (pkg, doc) = load(&path);
    assert_eq!(doc.paragraphs[0].text, "changed");
    let xml = String::from_utf8(pkg.part("word/document.xml").unwrap().unwrap()).unwrap();
    assert!(
        xml.contains(r#"<w:r><w:rPr><w:b/><w:rPrChange w:id="1" w:author="A"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:t xml:space="preserve">changed</w:t></w:r>"#),
        "{xml}"
    );
}

#[test]
fn a_tracked_paragraph_change_keeps_the_current_style() {
    let doc = body(concat!(
        r#"<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:pPrChange w:id="2" w:author="A"><w:pPr><w:pStyle w:val="Normal"/></w:pPr></w:pPrChange></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>"#,
    ));
    let (_dir, path) = open(doc);
    let (pkg, before) = load(&path);
    assert_eq!(before.paragraphs[0].style.as_deref(), Some("Heading1"));
    assert_eq!(before.paragraphs[0].heading, Some(1));
    edit(
        &pkg,
        &[Edit::Replace {
            id: "p0".into(),
            text: "New title".into(),
        }],
    )
    .unwrap();
    let after = reread(&path);
    assert_eq!(after.paragraphs[0].style.as_deref(), Some("Heading1"));
    assert_eq!(after.paragraphs[0].text, "New title");
}

/// A paragraph holding a text box, whose own paragraph sits inside it.
fn with_text_box() -> Vec<u8> {
    body(concat!(
        r#"<w:p><w:r><w:t>Before </w:t></w:r><w:r><w:drawing><wps:txbx xmlns:wps="x"><w:txbxContent><w:p><w:r><w:t>boxed</w:t></w:r></w:p></w:txbxContent></wps:txbx></w:drawing></w:r></w:p>"#,
        r#"<w:p><w:r><w:t>after</w:t></w:r></w:p>"#,
    ))
}

#[test]
fn a_paragraph_holding_a_text_box_is_never_replaced_and_its_box_stays() {
    let (_dir, path) = open(with_text_box());
    let before = std::fs::read(&path).unwrap();
    let (pkg, doc) = load(&path);
    let ids: Vec<&str> = doc.paragraphs.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids, ["p0", "p1", "p2"]);
    let err = edit(
        &pkg,
        &[Edit::Replace {
            id: "p0".into(),
            text: "x".into(),
        }],
    )
    .unwrap_err();
    assert!(err.to_string().contains("holds a text box"), "{err}");
    assert_eq!(std::fs::read(&path).unwrap(), before);
    // The box's own paragraph edits fine, with an insert after it, and nothing else moves.
    edit(
        &pkg,
        &[
            Edit::Replace {
                id: "p1".into(),
                text: "inside".into(),
            },
            Edit::InsertAfter {
                after: "p1".into(),
                text: "more".into(),
                style: None,
            },
        ],
    )
    .unwrap();
    let texts: Vec<String> = reread(&path)
        .paragraphs
        .into_iter()
        .map(|p| p.text)
        .collect();
    assert_eq!(texts, ["Before ", "inside", "more", "after"]);
}

#[test]
fn characters_xml_forbids_are_left_out_so_word_can_open_the_file() {
    let (_dir, path) = open(report());
    let (pkg, _) = load(&path);
    edit(
        &pkg,
        &[Edit::Replace {
            id: "p5".into(),
            text: "bell\u{7}form\u{c}feed\u{FFFE}ok".into(),
        }],
    )
    .unwrap();
    assert_eq!(reread(&path).paragraphs[5].text, "bellformfeedok");
}

#[test]
fn a_repeated_word_paragraph_id_still_names_one_paragraph() {
    let doc = body(concat!(
        r#"<w:p w14:paraId="AAAA0001"><w:r><w:t>first</w:t></w:r></w:p>"#,
        r#"<w:p w14:paraId="AAAA0001"><w:r><w:t>second</w:t></w:r></w:p>"#,
    ));
    let (_dir, path) = open(doc);
    let (pkg, doc) = load(&path);
    let ids: Vec<&str> = doc.paragraphs.iter().map(|p| p.id.as_str()).collect();
    assert_eq!(ids, ["AAAA0001", "AAAA0001~2"]);
    edit(
        &pkg,
        &[Edit::Replace {
            id: "AAAA0001~2".into(),
            text: "two".into(),
        }],
    )
    .unwrap();
    let texts: Vec<String> = reread(&path)
        .paragraphs
        .into_iter()
        .map(|p| p.text)
        .collect();
    assert_eq!(texts, ["first", "two"]);
}
