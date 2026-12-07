// SPDX-License-Identifier: MIT
import { FileGatePlaceholder } from "./file-gate-placeholder";

/** A legacy .xls file: the grid reads the newer .xlsx format only, so this one opens in the
 *  system's app. */
export default function XlsPlaceholder({ filePath }: { filePath: string }) {
  return (
    <FileGatePlaceholder
      filePath={filePath}
      message="Legacy .xls files open in your default app"
      detail="CodeSense shows .xlsx workbooks. Save this one as .xlsx to see it here."
      testId="xls-placeholder"
    />
  );
}
