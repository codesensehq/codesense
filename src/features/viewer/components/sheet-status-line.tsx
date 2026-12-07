// SPDX-License-Identifier: MIT
import { cn } from "@/lib/utils";
import type { FileAppSlotProps } from "@/shared/tiling/file-app";

import { patchSheetView, useSheetView, type SheetTab } from "../lib/sheet-view-state";

const count = (n: number) => n.toLocaleString("en-US");

/** "Showing 5,000 of 12,000 rows" when the grid cut the sheet, else its size. */
export function sheetSizeText(sheet: SheetTab): string {
  const cut: string[] = [];
  if (sheet.shownRows < sheet.rows)
    cut.push(`${count(sheet.shownRows)} of ${count(sheet.rows)} rows`);
  if (sheet.shownCols < sheet.cols)
    cut.push(`${count(sheet.shownCols)} of ${count(sheet.cols)} columns`);
  if (cut.length) return `Showing ${cut.join(" · ")}`;
  return `${count(sheet.rows)} ${sheet.rows === 1 ? "row" : "rows"} × ${count(sheet.cols)} ${sheet.cols === 1 ? "column" : "columns"}`;
}

/**
 * The strip under an Excel tile's grid: the sheet tabs (a select under 420 px), then the sheet's
 * size, or a note when an agent's open asked for a sheet or cell the file doesn't have.
 */
export function SheetStatusLine({ tileKey }: FileAppSlotProps) {
  const view = useSheetView(tileKey);
  if (!view) return null;
  const select = (index: number) => patchSheetView(tileKey, { active: index, note: null });
  const sheet = view.sheets[view.active];
  return (
    <div
      data-testid="sheet-status-line"
      className="h-[22px] shrink-0 border-t border-border bg-background text-[11px] text-muted-foreground [container-type:inline-size]"
    >
      <div className="flex h-full items-center gap-2.5 px-2.5 whitespace-nowrap">
        <div
          role="tablist"
          aria-label="Sheets"
          className="flex min-w-0 items-center overflow-x-auto @max-[420px]:hidden"
        >
          {view.sheets.map((tab, i) => (
            <button
              key={i}
              role="tab"
              type="button"
              aria-selected={i === view.active}
              data-testid="sheet-tab"
              onClick={() => select(i)}
              className={cn(
                "inline-flex h-5 shrink-0 items-center border-b-2 border-transparent px-2",
                i === view.active
                  ? "border-primary font-semibold text-foreground"
                  : "hover:text-foreground",
              )}
            >
              {tab.name}
            </button>
          ))}
        </div>
        <select
          aria-label="Sheet"
          data-testid="sheet-select"
          value={view.active}
          onChange={(event) => select(Number(event.target.value))}
          className="hidden h-[18px] min-w-0 max-w-[10rem] rounded border border-border bg-background px-1 text-foreground @max-[420px]:block"
        >
          {view.sheets.map((tab, i) => (
            <option key={i} value={i}>
              {tab.name}
            </option>
          ))}
        </select>
        <span
          data-testid="sheet-status"
          role="status"
          className="ml-auto min-w-0 truncate"
          title={view.note ?? undefined}
        >
          {view.note ?? (sheet ? sheetSizeText(sheet) : "")}
        </span>
      </div>
    </div>
  );
}
