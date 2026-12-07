// SPDX-License-Identifier: MIT
import { FileGatePlaceholder } from "./file-gate-placeholder";

/** An Excel file until its grid viewer lands. */
export default function SheetPlaceholder({ filePath }: { filePath: string }) {
  return (
    <FileGatePlaceholder
      filePath={filePath}
      message="Excel files open in a later update"
      testId="sheet-placeholder"
    />
  );
}
