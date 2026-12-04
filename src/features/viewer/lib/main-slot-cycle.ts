// SPDX-License-Identifier: MIT
/**
 * ⌘` (cycle panes) while main is the workspace slot: no viewer draws, so the panes are main's
 * tiles, then the scratch note while it is open. From anywhere else (the nav, the strip, the
 * title bar) it lands in main's tiles. The bottom joins the cycle once it can show a workspace.
 */
import { TILE_AREA_ATTR } from "./cli-host";
import { focusScratchNoteEditor } from "./focus-cascade";
import { focusTileCell, focusedTileOf } from "./tile-key-actions";

/** Main's tiles: its tile host and the body layer its tiles draw in. */
const MAIN_TILES_SELECTOR = `[${TILE_AREA_ATTR}="main"]`;

/** Moves focus to the next pane of main's slot; returns whether it moved. */
export function cycleMainSlotPanes(teamKey: string, scratchNoteOpen: boolean): boolean {
  const inTiles = document.activeElement?.closest(MAIN_TILES_SELECTOR) != null;
  if (inTiles) {
    if (!scratchNoteOpen) return false;
    requestAnimationFrame(focusScratchNoteEditor);
    return true;
  }
  const cell = focusedTileOf(teamKey);
  if (!cell) return false;
  focusTileCell(teamKey, cell);
  return true;
}
