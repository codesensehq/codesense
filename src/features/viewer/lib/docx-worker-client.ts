// SPDX-License-Identifier: MIT
import type { DocxWorkerResponse } from "./docx-worker-types";
import DocxWorker from "./docx.worker.ts?worker";
import { checkOfficeLimits, OfficeLimitError } from "./office-zip";
import { serialWorker } from "./serial-worker";

/**
 * Word files are untrusted input: their zip directory is checked against the Office limits, then
 * they are converted in a worker, one at a time, never on the main thread. A file that takes
 * longer than `DOCX_TIMEOUT_MS` is a limit tripped, so one bad file never holds up the rest.
 */
export const DOCX_TIMEOUT_MS = 20_000;

const convert = serialWorker<string>({
  make: () => new DocxWorker(),
  timeoutMs: DOCX_TIMEOUT_MS,
  timeoutError: () => new OfficeLimitError("The document took too long to open"),
  reply: (data) => {
    const reply = data as DocxWorkerResponse;
    return reply.ok ? reply.html : new Error(reply.error);
  },
});

/** The HTML of the Word file in `bytes` (untrusted: `sanitizeDocHtml` before it is drawn). The
 *  buffer is handed to the worker, not copied. Rejects with `OfficeLimitError` when a limit trips
 *  and an Error when the file can't be read; an abort drops a file still waiting. */
export function convertDocx(bytes: ArrayBuffer, signal?: AbortSignal): Promise<string> {
  try {
    checkOfficeLimits(bytes);
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
  return convert({ bytes }, [bytes], signal);
}
