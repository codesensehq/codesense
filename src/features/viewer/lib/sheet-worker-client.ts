// SPDX-License-Identifier: MIT
import {
  SheetLimitError,
  type SheetWorkerRequest,
  type SheetWorkerResponse,
  type WorkbookData,
} from "./sheet-types";
import SheetWorker from "./sheet.worker.ts?worker";

/**
 * Excel files are untrusted input read by an old parser: they are opened in a worker, never on
 * the main thread, one file at a time. A file that takes longer than `SHEET_TIMEOUT_MS` is a limit
 * tripped: the worker is terminated, a new one serves the next file, and the tile says the sheet
 * is too large.
 */
export const SHEET_TIMEOUT_MS = 20_000;

interface Job {
  id: number;
  bytes: ArrayBuffer;
  resolve: (workbook: WorkbookData) => void;
  reject: (e: Error) => void;
}

let worker: Worker | null = null;
let nextId = 1;
let current: (Job & { timer: ReturnType<typeof setTimeout> }) | null = null;
const waiting: Job[] = [];

function stopWorker(made: Worker) {
  made.terminate();
  if (worker === made) worker = null;
}

function finish(): void {
  if (current) clearTimeout(current.timer);
  current = null;
  runNext();
}

function ensureWorker(): Worker {
  if (worker) return worker;
  const made = new SheetWorker();
  made.addEventListener("message", (event: MessageEvent<SheetWorkerResponse>) => {
    if (!current || current.id !== event.data.id) return;
    const job = current;
    if (event.data.ok) job.resolve(event.data.workbook);
    else
      job.reject(
        event.data.tooLarge ? new SheetLimitError(event.data.error) : new Error(event.data.error),
      );
    finish();
  });
  made.addEventListener("error", (event) => {
    // A crashed worker fails what it held and is made again for the next file.
    const job = current;
    stopWorker(made);
    if (job) {
      job.reject(new Error(event.message || "The sheet worker stopped"));
      finish();
    }
  });
  worker = made;
  return made;
}

function runNext(): void {
  if (current) return;
  const job = waiting.shift();
  if (!job) return;
  const made = ensureWorker();
  current = {
    ...job,
    timer: setTimeout(() => {
      stopWorker(made);
      job.reject(new SheetLimitError("The sheet took too long to read"));
      finish();
    }, SHEET_TIMEOUT_MS),
  };
  try {
    const request: SheetWorkerRequest = { id: job.id, bytes: job.bytes };
    made.postMessage(request, [job.bytes]);
  } catch (e) {
    stopWorker(made);
    job.reject(e instanceof Error ? e : new Error(String(e)));
    finish();
  }
}

/** The sheets of the Excel file in `bytes`, as plain data. The buffer is handed to the worker,
 *  not copied. Rejects with `SheetLimitError` when a limit trips and an Error when the file can't
 *  be read. */
export function readSheets(bytes: ArrayBuffer): Promise<WorkbookData> {
  return new Promise((resolve, reject) => {
    waiting.push({ id: nextId++, bytes, resolve, reject });
    runNext();
  });
}
