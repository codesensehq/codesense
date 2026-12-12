// SPDX-License-Identifier: MIT
/**
 * Word file → HTML, in the docx worker (and in tests). The result is untrusted text of markup:
 * `sanitizeDocHtml` cleans it before the page draws it. Pictures that live inside the file come
 * out as data addresses; one the file only links is not fetched (no outside file access).
 */
// The browser build reads a file from an ArrayBuffer, in a worker and in tests alike.
import mammoth from "mammoth/mammoth.browser";

export async function docxToHtml(bytes: ArrayBuffer): Promise<string> {
  const result = await mammoth.convertToHtml(
    { arrayBuffer: bytes },
    // A linked picture or file is never read.
    { externalFileAccess: false },
  );
  return result.value;
}
