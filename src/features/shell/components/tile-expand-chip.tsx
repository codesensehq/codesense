// SPDX-License-Identifier: MIT
/**
 * The chip an expanded tile leaves over the tiles ("Expanded · 3 hidden · ⇧⌘M") and the polite
 * live region that says what expanded. Clicking the chip restores. Esc restores only from the
 * chip or a tab bar; inside a tile body Esc stays the body's.
 */
import { useEffect, useState } from "react";

import { focusTileCell } from "@/features/viewer/lib/tile-key-actions";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useTileExpand } from "@/shared/stores/tile-expand";

export function TileExpandChip({
  teamKey,
  name,
  hidden,
  cell,
}: {
  teamKey: string;
  /** The expanded cell, which takes focus back on restore. */
  cell?: string | null;
  name: string | null;
  hidden: number;
}) {
  const restore = useTileExpand((s) => s.restore);
  const expanded = name !== null;
  // Heard once per expand, not on each count change.
  const [said, setSaid] = useState("");
  useEffect(() => {
    setSaid(
      expanded ? `Expanded ${name}, ${hidden} ${hidden === 1 ? "tile" : "tiles"} hidden` : "",
    );
  }, [expanded, name, hidden]);
  return (
    <>
      <div role="status" aria-live="polite" className="sr-only" data-tile-expand-status="">
        {said}
      </div>
      {expanded && (
        <button
          type="button"
          data-tile-expand-chip=""
          className="pointer-events-auto absolute right-2 top-2 z-20 rounded-full border border-border bg-popover px-2.5 py-1 text-xs text-popover-foreground shadow"
          onClick={() => {
            restore(teamKey);
            if (cell) focusTileCell(teamKey, cell);
          }}
        >
          {`Expanded · ${hidden} hidden · ${formatKeystrokeDisplay("CmdOrCtrl+Shift+M")}`}
        </button>
      )}
    </>
  );
}

/** Whether Esc at `target` is the expand's: on the chip or a tab bar, not in a tile body. */
export function isExpandEscapeTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('[data-tile-expand-chip], [role="tablist"]');
}
