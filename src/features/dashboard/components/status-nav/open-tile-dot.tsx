// SPDX-License-Identifier: MIT
/**
 * What the Files list gives its rows beyond their own data, provided once by the list and read
 * by each row: a file open in a tile shows a dot, a folder holding one a hollow dot, the folder
 * you came up from stays selected, and a file row peeks in the quick view.
 */
import { createContext, useContext, type KeyboardEvent } from "react";

import { hasAnyModifier } from "@/shared/lib/shortcuts/keystroke";

import { NO_OPEN_TILES, type OpenTilePaths } from "../../lib/open-tile-paths";

export interface RowMarks {
  open: OpenTilePaths;
  /** The folder the list last went up from: it stays selected until something else is. */
  cameFrom: string | null;
  /** Peeks a file row: Space toggles its quick view; `follow` (focus moving to it) shows it
   *  only while a peek is shown. */
  peek?: (path: string, follow: boolean) => void;
}

export const RowMarksContext = createContext<RowMarks>({ open: NO_OPEN_TILES, cameFrom: null });

/** The key and focus handlers that peek a file row, for its button. */
export function usePeekRow(path: string): {
  onKeyDown?: (e: KeyboardEvent) => void;
  onFocus?: () => void;
} {
  const { peek } = useContext(RowMarksContext);
  if (!peek) return {};
  return {
    onKeyDown: (e) => {
      if (e.key !== " " || hasAnyModifier(e)) return;
      e.preventDefault();
      peek(path, false);
    },
    onFocus: () => peek(path, true),
  };
}

/** Whether `path` is the folder the list went up from. */
export function useCameFrom(path: string): boolean {
  return useContext(RowMarksContext).cameFrom === path;
}

/** The mark for `path`: a dot for an open file, a hollow dot for a folder holding one. */
export function OpenTileDot({ path, folder = false }: { path: string; folder?: boolean }) {
  const { open } = useContext(RowMarksContext);
  const shown = folder ? open.folders.has(path) : open.files.has(path);
  if (!shown) return null;
  const label = folder ? "Holds a file that is open in a tile" : "Open in a tile";
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-open-tile={folder ? "folder" : "file"}
      className={
        folder
          ? "ml-auto mr-1 size-1.5 shrink-0 rounded-full border border-primary"
          : "ml-auto mr-1 size-1.5 shrink-0 rounded-full bg-primary"
      }
    />
  );
}
