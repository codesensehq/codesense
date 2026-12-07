// SPDX-License-Identifier: MIT
import type { FileAppSlotProps } from "@/shared/tiling/file-app";

import { useSheetView } from "../lib/sheet-view-state";

/**
 * The strip under an Excel tile's bar: the open sheet's name, the selected cell's address, and its
 * formula, or its text when it has none. The formula is text, never run. Under 420 px the sheet's
 * name goes (the status line's select names it).
 */
export function SheetAppBar({ tileKey }: FileAppSlotProps) {
  const view = useSheetView(tileKey);
  if (!view) return null;
  const sheet = view.sheets[view.active];
  const selection = view.selection;
  const shown = selection
    ? selection.formula !== null
      ? `=${selection.formula}`
      : selection.text
    : "";
  return (
    <div
      data-testid="sheet-app-bar"
      className="h-7 shrink-0 border-b border-border bg-background text-xs [container-type:inline-size]"
    >
      <div className="flex h-full min-w-0 items-center gap-1 px-2 whitespace-nowrap">
        <span
          data-testid="sheet-name"
          className="max-w-[10rem] truncate text-muted-foreground @max-[420px]:hidden"
        >
          {sheet?.name}
        </span>
        <span
          data-testid="sheet-cell-ref"
          className="w-[3.25rem] shrink-0 rounded-[5px] border border-border px-1 py-px text-center text-foreground"
        >
          {selection?.address ?? " "}
        </span>
        <span aria-hidden className="px-1 font-serif text-muted-foreground italic">
          fx
        </span>
        <span
          data-testid="sheet-formula"
          className="min-w-0 flex-1 truncate rounded-[5px] border border-border px-2 py-px font-mono"
          title={shown}
        >
          {shown || " "}
        </span>
      </div>
    </div>
  );
}
