// SPDX-License-Identifier: MIT
/**
 * How many sheets (dialogs, alert dialogs) are open over the window. A sheet counts itself while
 * its content is mounted (`SheetOpen`); the tiles go inert while any is open
 * (`tile-sheet-inert.ts`).
 */
import { useLayoutEffect } from "react";

let open = 0;
const listeners = new Set<() => void>();

/** Whether any sheet is open. */
export function sheetsOpen(): boolean {
  return open > 0;
}

/** Calls `listener` whenever a sheet opens or closes, until the returned stop is called. */
export function onSheetsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Counts the calling sheet open while it is mounted. A layout effect, so the tiles go inert
 *  before the sheet moves focus into itself. */
function useSheetOpen(): void {
  useLayoutEffect(() => {
    change(1);
    return () => change(-1);
  }, []);
}

/** Counts its sheet open while mounted: render it inside the sheet's content, which mounts only
 *  while the sheet is open. */
export function SheetOpen(): null {
  useSheetOpen();
  return null;
}

function change(by: 1 | -1) {
  open += by;
  for (const listener of listeners) listener();
}
