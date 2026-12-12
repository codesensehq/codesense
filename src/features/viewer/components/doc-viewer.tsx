// SPDX-License-Identifier: MIT
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useRef, useState, type MouseEvent } from "react";

import { logger } from "@/shared/lib/logger";

import { convertDocx } from "../lib/docx-worker-client";
import { OfficeLimitError } from "../lib/office-zip";
import { sanitizeDocHtml } from "../lib/docx-sanitize";
import { probeFile } from "../lib/file-gate";
import { usePageLook } from "../lib/page-look";
import { useViewerFileUrl } from "../lib/use-viewer-file-url";
import { FileGatePlaceholder } from "./file-gate-placeholder";

type State =
  | { kind: "loading" }
  | { kind: "ready"; html: string }
  | { kind: "over" }
  | { kind: "missing" }
  | { kind: "failed" };

const WORD_PAGE_STYLE =
  "doc-page mx-auto w-full max-w-[816px] min-w-0 shadow-md [overflow-wrap:anywhere] " +
  "px-[clamp(1rem,8cqw,4.5rem)] py-[clamp(1rem,8cqw,4rem)] text-[0.9375rem] leading-relaxed";

/**
 * A Word file as a page on a desk. Its bytes are read from the local server, opened in a worker
 * (a file is untrusted input) and drawn from markup `sanitizeDocHtml` cleaned: no script, no
 * picture at an address, no style. The page reflows with the tile, with its margins narrowing
 * rather than the text scrolling sideways. A link opens in the system's app, never in this page.
 */
export default function DocViewer({
  filePath,
  teamContentPath,
}: {
  filePath: string;
  teamContentPath: string;
}) {
  const look = usePageLook("doc");
  const file = useViewerFileUrl(filePath, teamContentPath);
  const [state, setState] = useState<State>({ kind: "loading" });
  const url = file.status === "ready" ? file.url : null;
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    const ended = () => abort.signal.aborted;
    void (async () => {
      const probe = await probeFile(url, "doc", { read: true, signal: abort.signal });
      if (ended()) return;
      if (probe.kind !== "ready" || !probe.bytes)
        return setState({ kind: probe.kind === "ready" ? "failed" : probe.kind });
      try {
        const html = sanitizeDocHtml(await convertDocx(probe.bytes, abort.signal));
        if (!ended()) setState({ kind: "ready", html });
      } catch (e) {
        if (ended()) return;
        logger.warn("doc-viewer", `A Word file could not be opened: ${String(e)}`);
        setState({ kind: e instanceof OfficeLimitError ? "over" : "failed" });
      }
    })();
    return () => abort.abort();
  }, [url]);

  const page = useRef<HTMLDivElement>(null);
  const onClick = (event: MouseEvent) => {
    const link = (event.target as Element).closest?.("a");
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (href.startsWith("#")) {
      const id = decodeURIComponent(href.slice(1));
      page.current?.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" });
    } else if (/^(?:https?:|mailto:)/i.test(href)) {
      void openUrl(href).catch(() => {});
    }
  };

  if (file.status === "error" || state.kind === "failed")
    return <FileGatePlaceholder filePath={filePath} message="This document can't be shown here" />;
  if (state.kind === "missing")
    return <FileGatePlaceholder filePath={filePath} message="This file was removed from disk" />;
  if (state.kind === "over")
    return (
      <FileGatePlaceholder
        filePath={filePath}
        message="This document is too large to show here"
        detail="Word files over 25 MB open in your default app."
        testId="doc-over-gate"
      />
    );
  return (
    <div
      data-page-look={look}
      data-testid="doc-viewer"
      className="h-full w-full overflow-auto [container-type:inline-size] p-[clamp(0.25rem,3cqw,1.5rem)]"
      style={{ backgroundColor: "var(--cs-desk)" }}
    >
      {state.kind === "loading" ? (
        <p className="p-4 text-center text-sm text-muted-foreground">Loading…</p>
      ) : (
        // The markup is `sanitizeDocHtml`'s output.
        <div
          ref={page}
          data-testid="doc-page"
          className={WORD_PAGE_STYLE}
          style={{ backgroundColor: "var(--cs-page)", color: "var(--cs-page-fg)" }}
          onClick={onClick}
          dangerouslySetInnerHTML={{ __html: state.html }}
        />
      )}
    </div>
  );
}
