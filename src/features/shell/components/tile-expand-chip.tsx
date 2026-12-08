// SPDX-License-Identifier: MIT
/**
 * The chip an expanded tile leaves over the tiles ("Expanded · 3 hidden · ⇧⌘M", "Full width ·
 * 1 hidden · ⌃⇧⌘→", "Full height · 1 hidden · ⌃⇧⌘↓"), with the key as bound now, and the polite
 * live region that says what expanded. Clicking the chip restores. It sits under the tab bars, so
 * the expanded group's own □ / ⧉ and × stay clickable. Esc restores only from the
 * chip or a tab bar; inside a tile body Esc stays the body's.
 */
import { useEffect, useState } from "react";

import { focusTileCell, restoreTileView } from "@/features/viewer/lib/tile-key-actions";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import type { TileViewMode } from "@/shared/tiling/tile-view-zoom";

/** Each way of expanding: the chip's word, how the polite region says it, and its key. */
const MODES: Record<TileViewMode, { word: string; said: (name: string) => string; key: string }> = {
  fill: {
    word: "Expanded",
    said: (name) => `Expanded ${name}`,
    key: "viewer.toggle-terminal-zoom",
  },
  width: {
    word: "Full width",
    said: (name) => `${name} full width`,
    key: "viewer.full-width-tile-right",
  },
  height: {
    word: "Full height",
    said: (name) => `${name} full height`,
    key: "viewer.full-height-tile-down",
  },
};

export function TileExpandChip({
  teamKey,
  name,
  hidden,
  cell,
  mode = "fill",
}: {
  teamKey: string;
  /** The expanded cell, which takes focus back on restore. */
  cell?: string | null;
  name: string | null;
  hidden: number;
  mode?: TileViewMode;
}) {
  const { word, said: say, key } = MODES[mode];
  const keystroke = useEffectiveShortcut(key);
  const expanded = name !== null;
  // Heard once per expand, not on each count change.
  const [said, setSaid] = useState("");
  useEffect(() => {
    setSaid(
      name !== null ? `${say(name)}, ${hidden} ${hidden === 1 ? "tile" : "tiles"} hidden` : "",
    );
    // `say` is the mode's, read through `mode`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, name, hidden, mode]);
  return (
    <>
      <div role="status" aria-live="polite" className="sr-only" data-tile-expand-status="">
        {said}
      </div>
      {expanded && (
        <button
          type="button"
          data-tile-expand-chip=""
          className="pointer-events-auto absolute right-2 top-10 z-20 rounded-full border border-border bg-popover px-2.5 py-1 text-xs text-popover-foreground shadow"
          onClick={() => {
            restoreTileView(teamKey);
            if (cell) focusTileCell(teamKey, cell);
          }}
        >
          {[word, `${hidden} hidden`, keystroke && formatKeystrokeDisplay(keystroke)]
            .filter(Boolean)
            .join(" · ")}
        </button>
      )}
    </>
  );
}

/** Whether Esc at `target` is the expand's: on the chip or a tab bar, not in a tile body. */
export function isExpandEscapeTarget(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('[data-tile-expand-chip], [role="tablist"]');
}
