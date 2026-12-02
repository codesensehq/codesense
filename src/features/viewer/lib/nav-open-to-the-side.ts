// SPDX-License-Identifier: MIT
/**
 * ⌥⌘\ (Open to the Side) acts on the nav's selected file: the file row holding keyboard focus,
 * else the row the nav marks selected; with no file selected it does nothing. Through
 * `openToTheSide`, a file not open yet gets a new tile right of the focused one; a file already
 * open is focused where it is.
 */
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";

import { fileTileKeyOf } from "./tile-key-actions";
import { openToTheSide } from "./tile-menu-moves";

/** A nav file row: the nav draws each file as a list item carrying its path. */
const NAV_FILE = "[data-filepath]";

/** The nav's selected file's path, or null with none. */
function navSelectedFile(): string | null {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const focused = active?.closest<HTMLElement>(NAV_FILE)?.dataset.filepath;
  if (focused) return focused;
  return queryShown(`${NAV_FILE}.cs-sidebar-item-selected`)?.dataset.filepath ?? null;
}

/**
 * Opens the nav's selected file to the side in `teamKey`'s tiles. False, doing nothing, with no
 * file selected, a file that opens no tile (not an HTML or Markdown file of the team's content),
 * the flag off or no tile on screen.
 */
export function openNavFileToTheSide(teamKey: string): boolean {
  const path = navSelectedFile();
  const key = path ? fileTileKeyOf(teamKey, path) : null;
  return key !== null && openToTheSide(teamKey, key);
}
