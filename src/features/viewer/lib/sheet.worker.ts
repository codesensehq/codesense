// SPDX-License-Identifier: MIT
import { readWorkbook } from "./sheet-read";
import { SheetLimitError, type SheetWorkerRequest, type SheetWorkerResponse } from "./sheet-types";

/** Opens an untrusted Excel file off the main thread. It only returns plain cell data: nothing in
 *  here touches a page. */
self.addEventListener("message", (event: MessageEvent<SheetWorkerRequest>) => {
  const { id, bytes } = event.data;
  readWorkbook(bytes)
    .then((workbook): SheetWorkerResponse => ({ id, ok: true, workbook }))
    .catch(
      (e: unknown): SheetWorkerResponse => ({
        id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
        tooLarge: e instanceof SheetLimitError,
      }),
    )
    .then((response) => self.postMessage(response));
});
