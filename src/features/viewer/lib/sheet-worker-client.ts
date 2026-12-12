// SPDX-License-Identifier: MIT
import { serialWorker } from "./serial-worker";
import { SheetLimitError, type SheetWorkerResponse, type WorkbookData } from "./sheet-types";
import SheetWorker from "./sheet.worker.ts?worker";

/**
 * Excel files are untrusted input read by an old parser: they are opened in a worker, never on
 * the main thread, one file at a time. A file that takes longer than `SHEET_TIMEOUT_MS` is a limit
 * tripped: the worker is terminated, a new one serves the next file, and the tile says the sheet
 * is too large.
 */
export const SHEET_TIMEOUT_MS = 20_000;

const read = serialWorker<WorkbookData>({
  make: () => new SheetWorker(),
  timeoutMs: SHEET_TIMEOUT_MS,
  timeoutError: () => new SheetLimitError("The sheet took too long to read"),
  reply: (data) => {
    const reply = data as SheetWorkerResponse;
    if (reply.ok) return reply.workbook;
    return reply.tooLarge ? new SheetLimitError(reply.error) : new Error(reply.error);
  },
});

/** The sheets of the Excel file in `bytes`, as plain data. The buffer is handed to the worker,
 *  not copied. Rejects with `SheetLimitError` when a limit trips and an Error when the file can't
 *  be read; an abort drops a file still waiting, so a burst of writes reads only the last. */
export function readSheets(bytes: ArrayBuffer, signal?: AbortSignal): Promise<WorkbookData> {
  return read({ bytes }, [bytes], signal);
}
