// SPDX-License-Identifier: MIT
/**
 * Where a nav file click will land, before the file area is open: while the pointer is on a nav
 * file row, a faint dashed outline of the area, drawn where it will open in main's row. Nothing
 * moves until the click. With the area open a click always lands in it, so the workbench draws no
 * hint then.
 */
import { useEffect, useState } from "react";

/** A nav file row (`status-nav/rows.tsx`): a list item naming its file. */
const NAV_FILE_ROW = '[role="listitem"][data-filepath]';

/** Whether the pointer is on a nav file row, followed all along so it is right the moment the
 *  hint may draw again. */
function usePointerOnNavFile(): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const follow = (e: PointerEvent) => {
      const to = e.type === "pointerover" ? e.target : e.relatedTarget;
      setOver(to instanceof Element && to.closest(NAV_FILE_ROW) !== null);
    };
    document.addEventListener("pointerover", follow);
    document.addEventListener("pointerout", follow);
    return () => {
      document.removeEventListener("pointerover", follow);
      document.removeEventListener("pointerout", follow);
    };
  }, []);
  return over;
}

/**
 * The outline, inside main's row, from `left` (a CSS length: where main's share ends, or 0 when
 * the area will fill main) to the row's right edge. Drawn only while `on` and the pointer is on a
 * nav file row.
 */
export function FileAreaHint({ on, left }: { on: boolean; left: string }) {
  const over = usePointerOnNavFile();
  if (!on || !over) return null;
  return (
    <div
      aria-hidden
      data-testid="file-area-hint"
      className="pointer-events-none absolute inset-y-1 right-1 z-20 rounded-md border border-dashed border-muted-foreground/50"
      style={{ left: `calc(${left} + 4px)` }}
    />
  );
}
