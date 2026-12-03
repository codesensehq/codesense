// SPDX-License-Identifier: MIT
/**
 * A satellite letting go of a tile key it closed: the registry drops the key, and `main`'s
 * owner map loses it in one slice. Resolves once the registry has answered; a failure is
 * logged, and the key stays the satellite's until it closes.
 */
import { logger } from "@/shared/lib/logger";
import { windowCloseItem } from "@/tauri/commands";

import { itemKeyForTile } from "./item-key";

/** Lets this window's hold on `teamKey`'s tile `tile` go. */
export async function releaseTileKey(teamKey: string, tile: string): Promise<void> {
  const key = itemKeyForTile(tile, new Map([[tile, teamKey]]));
  if (!key) return;
  try {
    await windowCloseItem(key);
  } catch (e) {
    logger.warn("windows", `tile key ${tile} not let go: ${String(e)}`);
  }
}
