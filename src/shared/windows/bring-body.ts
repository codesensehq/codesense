// SPDX-License-Identifier: MIT
/**
 * Bring here and Go to window for a tile whose live body another window holds. Bring here moves
 * the body into this window (`window_bring_item`, a `bring` move that waits for its end); a
 * refusal shows its reason through the move commands' toast, except a terminal still attaching,
 * which shows none. Go to window focuses the window holding the body
 * (`window_focus_body_owner`), `main` for a body no satellite holds. Each command is sent the
 * tab item this window shows the tile through (`tabItemOfTile`), so a tile a satellite holds by
 * that tab is found there.
 */
import { tileNameOf } from "@/features/viewer/lib/tile-key-actions";
import { logger } from "@/shared/lib/logger";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { terminalTabMirrorRows, useViewerStore } from "@/shared/stores/viewer-store";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { windowBringItem, windowCanMoveBodies, windowFocusBodyOwner } from "@/tauri/commands";

import { itemKeyForTile, TILE_ITEM_KIND, type ItemKey } from "./item-key";
import { showMoveRefusal, type CanMoveResult } from "./move-commands";
import { tabItemOfTile } from "./tile-tab-item";
import type { BringEnd } from "./window-slice";

/** `tile`'s window item key: a bare (shell) id takes its team from the terminal tab rows. */
export function tileItemKey(tile: string): ItemKey | null {
  const rows = terminalTabMirrorRows(useViewerStore.getState());
  return itemKeyForTile(tile, new Map(rows.map((row) => [row.id, row.team])));
}

/** A terminal tile has no unsaved edit: its `dirty` is a terminal still attaching. */
function isTerminalTile(tile: string): boolean {
  const kind = tileKindOf(tile);
  return kind === "shell" || kind === "agent";
}

/** Moves `tile`'s live body into this window; resolves with how the move ended. */
export async function bringTileBody(tile: string): Promise<BringEnd> {
  const key = tileItemKey(tile);
  if (key === null) return { status: "refused", reason: "gone" };
  let end: BringEnd;
  try {
    end = await windowBringItem(key, tabItemOfTile(tile));
  } catch (e) {
    logger.warn("windows", `bring of ${tile} failed: ${String(e)}`);
    end = { status: "refused", reason: "gone" };
  }
  if (end.status === "refused" && !(end.reason === "dirty" && isTerminalTile(tile))) {
    const teamKey = getActiveTeamKey();
    const name = teamKey ? tileNameOf(teamKey, tile) : undefined;
    showMoveRefusal(key, end.reason, end.text, name);
  }
  return end;
}

/** Focuses the window holding `tile`'s live body. */
export function focusTileBodyOwner(tile: string): void {
  const key = tileItemKey(tile);
  if (key === null) return;
  windowFocusBodyOwner(key, tabItemOfTile(tile)).catch((e) =>
    logger.warn("windows", `window of ${tile} not focused: ${String(e)}`),
  );
}

/** `window_can_move_bodies` for `keys`, each tile key sent with its tab item. */
export function canMoveBodies(keys: readonly ItemKey[], to: string): Promise<CanMoveResult[]> {
  const tabs = keys.map((key) => (key.kind === TILE_ITEM_KIND ? tabItemOfTile(key.id) : null));
  return windowCanMoveBodies(keys, to, tabs);
}
