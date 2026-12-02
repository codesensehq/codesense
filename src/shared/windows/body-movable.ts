// SPDX-License-Identifier: MIT
/**
 * The owner's side of a pending claim. For each tile in this window's claimed set whose body it
 * owns, it sends `window_body_movable` once on entry when the body can move, and again on each
 * edge into "can move": the body is not mounted, or it is not visible, not dirty and not
 * attaching. A save of a visible body sends nothing. Sends happen in effects and listeners,
 * never in a render.
 */
import { logger } from "@/shared/lib/logger";
import { subscribeTileDirty } from "@/features/viewer/lib/tile-dirty-guard";
import { windowBodyMovable } from "@/tauri/commands";

import { tileBusy } from "./hand-off-tile";
import { itemKeyForTile } from "./item-key";
import {
  tileBodyMounted,
  tileBodyVisible,
  tileOwnedHere,
  onTileVisible,
  tileTeams,
} from "./tile-body-owner";
import { tabItemOfTile } from "./tile-tab-item";
import { onWindowClaimed, windowClaimed } from "./window-claimed";

export interface MovableReporterDeps {
  movable(tile: string): boolean;
  send(tile: string): void;
}

export interface MovableReporter {
  /** The claimed set is now `tiles`; the ones that entered it are returned. */
  claimed(tiles: readonly string[]): string[];
  /** Something `movable` reads of `tile` may have changed. */
  changed(tile: string): void;
}

export function createMovableReporter(deps: MovableReporterDeps): MovableReporter {
  let claimed = new Set<string>();
  const last = new Map<string, boolean>();
  const check = (tile: string) => {
    if (!claimed.has(tile)) return;
    const now = deps.movable(tile);
    const was = last.get(tile);
    last.set(tile, now);
    if (now && was !== true) deps.send(tile);
  };
  return {
    claimed(tiles) {
      const next = new Set(tiles);
      for (const tile of claimed) if (!next.has(tile)) last.delete(tile);
      const entered = tiles.filter((tile) => !claimed.has(tile));
      claimed = next;
      entered.forEach(check);
      return entered;
    },
    changed: check,
  };
}

/** Reports this window's claimed tiles while a tile host is mounted; returns the stop. */
export function startBodyMovable(): () => void {
  const reporter = createMovableReporter({
    movable: (tile) =>
      tileOwnedHere(tile) &&
      (!tileBodyMounted(tile) || (!tileBodyVisible(tile) && !tileBusy(tile))),
    send(tile) {
      const key = itemKeyForTile(tile, tileTeams());
      if (key === null) return;
      windowBodyMovable(key, tabItemOfTile(tile)).catch((e) =>
        logger.warn("windows", `body of ${tile} not reported movable: ${String(e)}`),
      );
    },
  });
  const dirty = new Map<string, () => void>();
  const sync = () => {
    const tiles = windowClaimed();
    for (const [tile, off] of dirty)
      if (!tiles.includes(tile)) {
        off();
        dirty.delete(tile);
      }
    for (const tile of tiles)
      if (!dirty.has(tile))
        dirty.set(
          tile,
          subscribeTileDirty(tile, () => reporter.changed(tile)),
        );
    reporter.claimed(tiles);
  };
  sync();
  const offClaimed = onWindowClaimed(sync);
  const offVisible = onTileVisible((tile) => reporter.changed(tile));
  return () => {
    offClaimed();
    offVisible();
    for (const off of dirty.values()) off();
    dirty.clear();
  };
}
