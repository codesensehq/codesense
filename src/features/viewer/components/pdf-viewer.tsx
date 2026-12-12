// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";

import { basename } from "@/shared/lib/path";

import { overFileGate, probeFile, type FileProbe } from "../lib/file-gate";
import { usePageLook } from "../lib/page-look";
import { takeReveal, useRevealRequest } from "../lib/tile-file-reveal";
import { useViewerFileUrl } from "../lib/use-viewer-file-url";
import { FileGatePlaceholder } from "./file-gate-placeholder";

/** The dark page of Match theme: the page's colours turned over, and its hues turned back. */
const MATCH_THEME_FILTER = "invert(1) hue-rotate(180deg)";

const LOADING = (
  <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
    Loading…
  </div>
);

/**
 * A PDF in the web view's own renderer, fitted to the tile's width. `tileKey` lets an agent's open
 * ask for a page (`page=3`); a viewer outside a tile shows the first.
 *
 * Classic leaves the pages as they are, on a light grey desk. Match theme turns the page's colours
 * with a filter, and a photo goes wrong in it (a sky turns navy, a sun black), so PDF opens
 * Classic and Match theme is the person's choice.
 */
export default function PdfViewer({
  filePath,
  teamContentPath,
  tileKey,
}: {
  filePath: string;
  teamContentPath: string;
  tileKey?: string;
}) {
  const look = usePageLook("pdf");
  const file = useViewerFileUrl(filePath, teamContentPath);
  const [probe, setProbe] = useState<FileProbe | null>(null);
  const url = file.status === "ready" ? file.url : null;
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    void probeFile(url, "pdf", { read: false, signal: abort.signal }).then(
      (result) => !abort.signal.aborted && setProbe(result),
    );
    return () => abort.abort();
  }, [url]);

  const request = useRevealRequest(tileKey ?? "");
  const [at, setAt] = useState<{ page: number; id: number } | null>(null);
  // A request for a page is taken in the render it arrives in, so the frame reloads at that page.
  if (request && "page" in request.target && request.id !== at?.id)
    setAt({ page: request.target.page, id: request.id });
  const requestId = request?.id;
  useEffect(() => {
    if (tileKey && requestId !== undefined) takeReveal(tileKey, requestId);
  }, [tileKey, requestId]);

  let body;
  if (file.status === "error" || probe?.kind === "failed")
    body = <FileGatePlaceholder filePath={filePath} message="This PDF can't be shown here" />;
  else if (probe?.kind === "missing")
    body = <FileGatePlaceholder filePath={filePath} message="This file was removed from disk" />;
  else if (probe?.kind === "over")
    body = (
      <FileGatePlaceholder
        filePath={filePath}
        message="This PDF is too large to show here"
        detail="PDFs over 100 MB open in your default app."
        testId="pdf-over-gate"
      />
    );
  else if (!url || !probe) body = LOADING;
  else if (probe.size !== null && overFileGate("pdf", probe.size)) body = LOADING;
  else
    body = (
      <iframe
        // A new request reloads the document at its page.
        key={at?.id ?? 0}
        title={basename(filePath)}
        src={`${url}#${at ? `page=${at.page}&` : ""}view=FitH`}
        data-testid="pdf-frame"
        data-page={at?.page}
        className="h-full w-full border-0"
        style={look === "match" ? { filter: MATCH_THEME_FILTER } : undefined}
      />
    );
  return (
    <div
      data-page-look={look}
      data-testid="pdf-viewer"
      className="h-full w-full overflow-hidden"
      style={{ backgroundColor: "var(--cs-desk)" }}
    >
      {body}
    </div>
  );
}
