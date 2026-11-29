// SPDX-License-Identifier: MIT
/**
 * Which windows a terminal may move into a tile in: only the main window, for now. Each window
 * keeps its own tiles' tabs, and only the main window returns a terminal no tile holds to its
 * tray, so a terminal another window's tile held would read there as held by none. This lifts
 * once windows tell the main window which keys their tiles hold.
 */
import { isMainWindow } from "@/shared/lib/current-window";

/** Why a terminal does not move into a tile in this window. */
export const TERMINAL_TILE_WINDOW_REASON = "A terminal moves into a tile only in the main window.";

/** Why a terminal may not move into a tile in this window, or null when it may. */
export function terminalTileRefusal(): string | null {
  return isMainWindow() ? null : TERMINAL_TILE_WINDOW_REASON;
}
