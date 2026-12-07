// SPDX-License-Identifier: MIT
import { zip } from "./zip";

/**
 * Word files for the viewer's tests, built when a test runs.
 *
 * `hostileDocx` is the one the sanitizer is tested with: two headings, a paragraph whose text is
 * a script tag, a link that runs script, a link to a web page, and a picture that lives at a
 * remote address (the file only links it; it does not embed it).
 */

export const REMOTE_IMAGE = "https://remote-image.invalid/tracker.png";
export const PAGE_TEXT = "Quarterly plan";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const paragraph = (text: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r><w:t xml:space="preserve">${escape(text)}</w:t></w:r></w:p>`;

const link = (id: string, text: string) =>
  `<w:p><w:hyperlink r:id="${id}"><w:r><w:t>${escape(text)}</w:t></w:r></w:hyperlink></w:p>`;

const linkedPicture = (id: string) =>
  `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="remote"/>` +
  `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>` +
  `<pic:blipFill><a:blip r:link="${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

const STYLES =
  `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
  `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>`;

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function container(body: string, relationships: string): Buffer {
  return zip({
    "[Content_Types].xml":
      `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels":
      `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels":
      `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/>${relationships}</Relationships>`,
    "word/styles.xml": STYLES,
    "word/document.xml": `<?xml version="1.0"?><w:document ${NS}><w:body>${body}</w:body></w:document>`,
  });
}

/** A plain document: a title, a second heading, and `paragraphs` paragraphs of body text. */
export function plainDocx(paragraphs = 3): Buffer {
  const body = [
    paragraph(PAGE_TEXT, "Heading1"),
    paragraph("Goals", "Heading2"),
    ...Array.from({ length: paragraphs }, (_, i) => paragraph(`Body paragraph ${i + 1}.`)),
  ].join("");
  return container(body, "");
}

/** A document with headings and everything a hostile file would carry. */
export function hostileDocx(): Buffer {
  const body = [
    paragraph(PAGE_TEXT, "Heading1"),
    paragraph("<script>window.__pwned = 1</script>"),
    paragraph("Goals", "Heading2"),
    link("rIdJs", "run it"),
    link("rIdWeb", "the site"),
    linkedPicture("rIdPicture"),
  ].join("");
  const relationships =
    `<Relationship Id="rIdJs" Type="${REL}/hyperlink" Target="javascript:window.__pwned=2" TargetMode="External"/>` +
    `<Relationship Id="rIdWeb" Type="${REL}/hyperlink" Target="https://example.com/plan" TargetMode="External"/>` +
    `<Relationship Id="rIdPicture" Type="${REL}/image" Target="${REMOTE_IMAGE}" TargetMode="External"/>`;
  return container(body, relationships);
}

/** A file past the viewers' 25 MB gate, made when the test runs. */
export const overGateBytes = (gate = 25 * 1024 * 1024) => Buffer.alloc(gate + 1, 0x20);
