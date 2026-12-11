// SPDX-License-Identifier: MIT
/**
 * Opening a file the person chose from anywhere on disk (a drop on the tiles, Finder's Open With,
 * a file picker, Recent) as a tile in the active team. The app may read a file outside every
 * context only once the person opened it (`grantPersonOpen`); an agent's open never grants.
 */
import { grantPersonOpen } from "@/tauri/commands";
import { logger } from "@/shared/lib/logger";
import { getActiveTeamKey, NO_TEAM_SENTINEL } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { openFileInTiles } from "./tile-key-actions";

/** Lets the app read `path`, records it in Recent and opens it as a tile. False when there is no
 *  team to open it in, or the path is no readable file. */
export async function openPersonFile(path: string): Promise<boolean> {
  const teamKey = getActiveTeamKey();
  if (teamKey === NO_TEAM_SENTINEL) return false;
  let real: string;
  try {
    real = await grantPersonOpen(path);
  } catch (e) {
    logger.warn("files", `Can't open ${path}: ${String(e)}`);
    return false;
  }
  useViewerStore.getState().touchViewerPath(teamKey, real);
  return openFileInTiles(teamKey, real);
}
