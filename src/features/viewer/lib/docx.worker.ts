// SPDX-License-Identifier: MIT
import { docxToHtml } from "./docx-convert";
import type { DocxWorkerRequest, DocxWorkerResponse } from "./docx-worker-types";

/** Opens an untrusted Word file off the main thread. It only returns markup as text: nothing in
 *  here touches a page, and the file's markup is cleaned by the page before it is drawn. */
self.addEventListener("message", (event: MessageEvent<DocxWorkerRequest>) => {
  const { id, bytes } = event.data;
  docxToHtml(bytes)
    .then((html): DocxWorkerResponse => ({ id, ok: true, html }))
    .catch(
      (e: unknown): DocxWorkerResponse => ({
        id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      }),
    )
    .then((response) => self.postMessage(response));
});
