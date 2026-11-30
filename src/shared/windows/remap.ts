// SPDX-License-Identifier: MIT
/**
 * The file nav's renames, moves and deletes, for every window. `main` remaps or closes its own
 * tab as before; when the owner map says a satellite holds the key, the registry follows it
 * there too (`window_remap_item`, `window_close_item`). Only the file nav comes here: an
 * agent's `move_content_file` and a rename outside the app remap nothing.
 *
 * A satellite's key that a move is carrying is rekeyed in the move itself, so the item lands
 * at the new path wherever the move ends.
 */
import { logger } from "@/shared/lib/logger";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { MAIN_WINDOW_LABEL } from "@/shared/lib/current-window";
import { windowCloseItem, windowRemapItem } from "@/tauri/commands";

import { itemKeyForTab } from "./item-key";
import { ownerOfItem } from "./owner-map";

/** The file nav renamed or moved `oldPath` to `newPath` in `team`'s bucket. */
export async function remapItem(team: string, oldPath: string, newPath: string): Promise<void> {
  useViewerStore.getState().remapTabPath(team, oldPath, newPath);
  if (ownerOfItem(itemKeyForTab(team, { path: oldPath })) === MAIN_WINDOW_LABEL) return;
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
  if (ownerOfItem(key) === MAIN_WINDOW_LABEL) return;
  try {
    await windowCloseItem(key);
  } catch (e) {
    logger.warn("windows", `close of ${path} in its window failed: ${String(e)}`);
  }
}
