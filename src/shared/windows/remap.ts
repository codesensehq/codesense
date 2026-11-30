// SPDX-License-Identifier: MIT
/**
 * The file nav's renames, moves and deletes, for every window. `main` remaps or closes its own
 * tab as before, then the registry follows the key (`window_remap_item`, `window_close_item`)
 * into the satellite holding it or the move carrying it, out of a satellite or out of `main`.
 * Only the file nav comes here: an agent's `move_content_file` and a rename outside the app
 * remap nothing.
 *
 * A key a move is carrying is rekeyed in the move itself, so the item lands at the new path
 * wherever the move ends; a deleted one ends the move.
 */
import { logger } from "@/shared/lib/logger";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { windowCloseItem, windowRemapItem } from "@/tauri/commands";

import { itemKeyForTab } from "./item-key";

/** The file nav renamed or moved `oldPath` to `newPath` in `team`'s bucket. */
export async function remapItem(team: string, oldPath: string, newPath: string): Promise<void> {
  useViewerStore.getState().remapTabPath(team, oldPath, newPath);
  try {
    const outcome = await windowRemapItem(team, oldPath, newPath);
    if (outcome.status === "collision") {
      logger.info("windows", `remap of ${oldPath}: ${newPath} is open in ${outcome.label}`);
    }
  } catch (e) {
    logger.warn("windows", `remap of ${oldPath} in its window failed: ${String(e)}`);
  }
}

/** The file nav deleted `path` or moved it out of view. */
export async function closeItem(team: string, repoPath: string, path: string): Promise<void> {
  useViewerStore.getState().closeTab(team, repoPath, path);
  const key = itemKeyForTab(team, { path });
  try {
    await windowCloseItem(key);
  } catch (e) {
    logger.warn("windows", `close of ${path} in its window failed: ${String(e)}`);
  }
}
