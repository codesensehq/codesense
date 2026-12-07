// SPDX-License-Identifier: MIT
/**
 * The page a Word file is shown on is HTML made from an untrusted file, so it is cleaned before
 * it reaches the DOM: only the tags and attributes a document needs stay. No script, no event
 * handler, no style (a style could load a background), no frame or form. A picture stays only
 * when it is inside the file as a raster image; one at any address is dropped, so opening a
 * document never makes a request. A link stays only to a web page, a mail address or a place in
 * the same page, and it never opens in the page (see `DocViewer`).
 */
import createDOMPurify, { type Config, type DOMPurify } from "dompurify";

const TAGS = [
  "a",
  "b",
  "blockquote",
  "br",
  "caption",
  "code",
  "col",
  "colgroup",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
];

const ATTRIBUTES = ["alt", "colspan", "href", "id", "rowspan", "src", "title"];

/** A picture inside the file, as a raster type (not SVG, which can carry script). */
const EMBEDDED_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|tiff?);base64,[a-z0-9+/=\s]*$/i;
const SAFE_LINK = /^(?:https?:|mailto:|#)/i;

const CONFIG: Config = {
  ALLOWED_TAGS: TAGS,
  ALLOWED_ATTR: ATTRIBUTES,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  KEEP_CONTENT: true,
};

let purifier: DOMPurify | null = null;

function purify(): DOMPurify {
  if (purifier) return purifier;
  const instance = createDOMPurify(window);
  // Without a DOM it would hand the markup back as it came.
  if (!instance.isSupported) throw new Error("No DOM to clean the document with");
  instance.addHook("uponSanitizeAttribute", (node, data) => {
    const value = data.attrValue.trim();
    if (data.attrName === "src") {
      if (node.nodeName !== "IMG" || !EMBEDDED_IMAGE.test(value)) data.keepAttr = false;
    } else if (data.attrName === "href") {
      if (node.nodeName !== "A" || !SAFE_LINK.test(value)) data.keepAttr = false;
    }
  });
  instance.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeName === "IMG" && !node.hasAttribute("src")) {
      node.remove();
      return;
    }
    if (node.nodeName === "A") node.setAttribute("rel", "noopener noreferrer");
  });
  purifier = instance;
  return instance;
}

/** `html` (a converted Word file) cleaned for the page. */
export function sanitizeDocHtml(html: string): string {
  if (!html) return "";
  return purify().sanitize(html, CONFIG) as string;
}
