// SPDX-License-Identifier: MIT
/**
 * The tab bar's Rendered · Source switch, for a file app that registers `modes` (Markdown and
 * HTML). It sets the tile's one mode flag (`tile-file-edit.ts`), the flag ⇧⌘V flips: Source is the
 * tile editing its text, Rendered the page, and leaving Source saves first. A tile under 420 px
 * keeps the switch out of its bar: the same two choices are items in its ⋯ (`FileModeItems`).
 */
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import type { FileAppMode } from "@/shared/tiling/file-app";
import { useTabBarFit } from "@/shared/tiling/use-tile-size-class";

import { setTileFileMode, useTileFileMode, type TileFileMode } from "../lib/tile-file-edit";
import { useFileCopy } from "../lib/tile-file-copy";

const isMode = (id: string): id is TileFileMode => id === "rendered" || id === "source";

export function FileModeSwitch({
  tileKey,
  modes,
}: {
  tileKey: string;
  modes: readonly FileAppMode[];
}) {
  const copy = useFileCopy();
  const mode = useTileFileMode(tileKey, copy);
  const fit = useTabBarFit();
  if (!fit.folders) return null;
  return (
    <div
      role="radiogroup"
      aria-label="File view"
      data-testid="file-mode-switch"
      aria-keyshortcuts={ariaKeyshortcuts("CmdOrCtrl+Shift+V")}
      title={`Switch Rendered / Source (${formatKeystrokeDisplay("CmdOrCtrl+Shift+V")})`}
      className="mr-1 flex h-5 flex-shrink-0 items-center rounded-md border border-[var(--border)] p-px text-[0.7rem]"
    >
      {modes
        .filter((m) => isMode(m.id))
        .map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={mode === m.id}
            tabIndex={mode === m.id ? 0 : -1}
            onClick={() => void setTileFileMode(tileKey, m.id as TileFileMode, copy)}
            className={cn(
              "rounded px-1.5 font-medium focus-visible:outline-2 focus-visible:[outline-color:var(--ring)]",
              mode === m.id
                ? "bg-muted text-foreground shadow-[inset_0_0_0_1px_var(--border)]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {m.label}
          </button>
        ))}
    </div>
  );
}

/** The same switch as ⋯ items, for a tile too narrow to draw it in its bar. */
export function FileModeItems({
  tileKey,
  modes,
  copy,
}: {
  tileKey: string;
  modes: readonly FileAppMode[];
  copy: "area" | "tiles";
}) {
  const fit = useTabBarFit();
  const mode = useTileFileMode(tileKey, copy);
  if (fit.folders) return null;
  return (
    <DropdownMenuRadioGroup
      value={mode}
      onValueChange={(next) => isMode(next) && void setTileFileMode(tileKey, next, copy)}
    >
      {modes
        .filter((m) => isMode(m.id))
        .map((m) => (
          <DropdownMenuRadioItem key={m.id} value={m.id}>
            {m.label}
            {m.key && (
              <span className="ml-auto pl-4 text-xs text-muted-foreground">
                {formatKeystrokeDisplay(m.key)}
              </span>
            )}
          </DropdownMenuRadioItem>
        ))}
    </DropdownMenuRadioGroup>
  );
}
