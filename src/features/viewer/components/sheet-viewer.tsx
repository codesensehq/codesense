// SPDX-License-Identifier: MIT
import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { logger } from "@/shared/lib/logger";

import { probeFile } from "../lib/file-gate";
import { usePageLook } from "../lib/page-look";
import { cellAddress } from "../lib/sheet-address";
import { cellKey, layoutSheet, mergeHead } from "../lib/sheet-layout";
import { safeLink } from "../lib/sheet-link";
import { resolveSheetReveal } from "../lib/sheet-reveal";
import { SheetLimitError, type WorkbookData } from "../lib/sheet-types";
import {
  clearSheetView,
  patchSheetView,
  publishSheetView,
  useSheetView,
} from "../lib/sheet-view-state";
import { readSheets } from "../lib/sheet-worker-client";
import { takeReveal, useRevealRequest } from "../lib/tile-file-reveal";
import { useViewerFileUrl } from "../lib/use-viewer-file-url";
import { FileGatePlaceholder } from "./file-gate-placeholder";
import { SheetGrid, type GridPoint } from "./sheet-grid";

type State =
  | { kind: "loading" }
  /** `url` is the file read: a reload (an agent's write) keeps showing the last data until the
   *  new read lands, and nothing acts on that data as if it were the new file. */
  | { kind: "ready"; data: WorkbookData; url: string }
  | { kind: "over" }
  | { kind: "missing" }
  | { kind: "tooLarge" }
  | { kind: "failed" };

/**
 * An Excel file as a grid. Its bytes are read from the local server and opened in a worker (a
 * file is untrusted input); the page only ever gets plain cell data: each cell's shown text, and a
 * formula's source and cached result, which are shown as text and never run. The sheet tabs, the
 * selected cell's address and formula and the sheet's size are drawn by the app bar and status line
 * around the grid (`sheet-app-bar.tsx`, `sheet-status-line.tsx`), which read what this publishes.
 * A link opens in the system's app, and only a web or mail address does.
 */
export default function SheetViewer({
  filePath,
  teamContentPath,
  tileKey,
}: {
  filePath: string;
  teamContentPath: string;
  tileKey?: string;
}) {
  const look = usePageLook("sheet");
  const file = useViewerFileUrl(filePath, teamContentPath);
  const [state, setState] = useState<State>({ kind: "loading" });
  const url = file.status === "ready" ? file.url : null;
  const viewKey = tileKey ?? filePath;
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    const ended = () => abort.signal.aborted;
    void (async () => {
      const probe = await probeFile(url, "sheet", { read: true, signal: abort.signal });
      if (ended()) return;
      if (probe.kind !== "ready" || !probe.bytes)
        return setState({ kind: probe.kind === "ready" ? "failed" : probe.kind });
      try {
        // A newer read (a burst of writes) aborts this one, so only the last is read.
        const data = await readSheets(probe.bytes, abort.signal);
        if (!ended()) setState({ kind: "ready", data, url });
      } catch (e) {
        if (ended()) return;
        logger.warn("sheet-viewer", `An Excel file could not be opened: ${String(e)}`);
        setState({ kind: e instanceof SheetLimitError ? "tooLarge" : "failed" });
      }
    })();
    return () => abort.abort();
  }, [url]);

  const data = state.kind === "ready" ? state.data : null;
  // The data is the file now shown, not the one before a reload.
  const current = state.kind === "ready" && state.url === url;
  // The sheet the person has open, by name, so a reload keeps them on it.
  const openSheet = useRef<string | null>(null);
  // The strips around the grid read the sheets and the open one from here.
  useEffect(() => {
    if (!data) return;
    const kept = data.sheets.findIndex((s) => s.name === openSheet.current);
    publishSheetView(viewKey, {
      sheets: data.sheets.map((s) => ({
        name: s.name,
        rows: s.rows,
        cols: s.cols,
        shownRows: s.shownRows,
        shownCols: s.shownCols,
      })),
      active: Math.max(0, kept),
      selection: null,
      note: null,
    });
    return () => clearSheetView(viewKey);
  }, [data, viewKey]);

  const view = useSheetView(viewKey);
  const active = Math.min(view?.active ?? 0, Math.max(0, (data?.sheets.length ?? 1) - 1));
  const sheet = data?.sheets[active];
  useEffect(() => {
    if (sheet) openSheet.current = sheet.name;
  }, [sheet]);
  const layout = useMemo(() => (sheet ? layoutSheet(sheet) : null), [sheet]);

  // Each sheet keeps its own selected cell as the tabs change.
  const [selections, setSelections] = useState<Record<number, GridPoint>>({});
  const selected = selections[active] ?? null;
  useEffect(() => {
    if (!layout) return;
    if (!selected) return patchSheetView(viewKey, { selection: null });
    const cell = layout.cells.get(cellKey(selected.r, selected.c));
    patchSheetView(viewKey, {
      selection: {
        address: cellAddress(selected.r, selected.c),
        formula: cell?.formula ?? null,
        text: cell?.text ?? "",
      },
    });
  }, [layout, selected, viewKey]);

  const select = useCallback(
    (point: GridPoint) => {
      if (!layout) return;
      const head = mergeHead(layout, point.r, point.c);
      setSelections((all) => ({ ...all, [active]: head }));
    },
    [layout, active],
  );

  // An agent's open that names a cell: the sheet and the cell, or the first sheet and a note.
  const request = useRevealRequest(viewKey);
  const [focus, setFocus] = useState<(GridPoint & { id: number }) | null>(null);
  const requestId = request?.id;
  useEffect(() => {
    // Against the file now shown: a write's reveal waits for the read that holds the write.
    if (!request || !data || !current) return;
    const reveal = resolveSheetReveal(data.sheets, request.target);
    if (reveal) {
      patchSheetView(viewKey, { active: reveal.sheet, note: reveal.note });
      if (reveal.cell) {
        const cell = reveal.cell;
        setSelections((all) => ({ ...all, [reveal.sheet]: cell }));
        setFocus({ ...cell, id: request.id });
      }
    }
    takeReveal(viewKey, request.id);
    // A request is handled once, by its id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestId, data, current, viewKey]);

  const openLink = useCallback((target: string) => {
    const safe = safeLink(target);
    if (safe) void openUrl(safe).catch(() => {});
  }, []);

  if (file.status === "error" || state.kind === "failed")
    return <FileGatePlaceholder filePath={filePath} message="This workbook can't be shown here" />;
  if (state.kind === "missing")
    return <FileGatePlaceholder filePath={filePath} message="This file was removed from disk" />;
  if (state.kind === "over")
    return (
      <FileGatePlaceholder
        filePath={filePath}
        message="This workbook is too large to show here"
        detail="Excel files over 25 MB open in your default app."
        testId="sheet-over-gate"
      />
    );
  if (state.kind === "tooLarge")
    return (
      <FileGatePlaceholder
        filePath={filePath}
        message="This sheet is too large to show here"
        detail="Open it in your default app."
        testId="sheet-too-large"
      />
    );
  return (
    <div
      data-page-look={look}
      data-testid="sheet-viewer"
      className="h-full w-full overflow-hidden"
      style={{ backgroundColor: "var(--cs-page)" }}
    >
      {!layout ? (
        <p className="p-4 text-center text-sm text-muted-foreground">Loading…</p>
      ) : (
        <SheetGrid
          key={active}
          layout={layout}
          selection={selected}
          onSelect={select}
          onOpenLink={openLink}
          focusTarget={focus}
        />
      )}
    </div>
  );
}
