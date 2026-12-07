// SPDX-License-Identifier: MIT
import type { DocxWorkerRequest, DocxWorkerResponse } from "./docx-worker-types";
import DocxWorker from "./docx.worker.ts?worker";

/**
 * Word files are untrusted input: they are opened and converted in a worker, never on the main
 * thread. One worker serves every Word tile and is made when the first file opens.
 */
let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (html: string) => void; reject: (e: Error) => void }>();

function ensureWorker(): Worker {
  if (worker) return worker;
  const made = new DocxWorker();
  made.addEventListener("message", (event: MessageEvent<DocxWorkerResponse>) => {
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    if (event.data.ok) entry.resolve(event.data.html);
    else entry.reject(new Error(event.data.error));
  });
  made.addEventListener("error", (event) => {
    // A crashed worker fails what it held and is made again for the next file.
    const failure = new Error(event.message || "The document worker stopped");
    for (const entry of pending.values()) entry.reject(failure);
    pending.clear();
    made.terminate();
    if (worker === made) worker = null;
  });
  worker = made;
  return made;
}

/** The HTML of the Word file in `bytes` (untrusted: `sanitizeDocHtml` before it is drawn). The
 *  buffer is handed to the worker, not copied. */
export function convertDocx(bytes: ArrayBuffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    const request: DocxWorkerRequest = { id, bytes };
    try {
      ensureWorker().postMessage(request, [bytes]);
    } catch (e) {
      pending.delete(id);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}
