// SPDX-License-Identifier: MIT
import { lazy, Suspense, type ReactElement } from "react";

/**
 * The PDF, Word and Excel viewers load when the first such file opens, so the document library
 * (and the worker it runs in) stay out of the main bundle.
 */
const PdfViewer = lazy(() => import("./pdf-viewer"));
const DocViewer = lazy(() => import("./doc-viewer"));
const SheetPlaceholder = lazy(() => import("./sheet-placeholder"));

const loading = (
  <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
    Loading…
  </div>
);

export interface FileAppViewerProps {
  filePath: string;
  teamContentPath: string;
  /** The tile showing the file, which an agent's open can ask to show a place in it. */
  tileKey?: string;
}

/** The viewer for a PDF, Word or Excel file, by its type. */
export function renderFileAppViewer(
  type: "pdf" | "doc" | "sheet",
  { filePath, teamContentPath, tileKey }: FileAppViewerProps,
): ReactElement {
  return (
    <Suspense fallback={loading}>
      {type === "pdf" ? (
        <PdfViewer filePath={filePath} teamContentPath={teamContentPath} tileKey={tileKey} />
      ) : type === "doc" ? (
        <DocViewer filePath={filePath} teamContentPath={teamContentPath} />
      ) : (
        <SheetPlaceholder filePath={filePath} />
      )}
    </Suspense>
  );
}
