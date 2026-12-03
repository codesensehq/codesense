// SPDX-License-Identifier: MIT
/**
 * The workspace header's Party click: the room's tab shown and its composer focused. A tab the
 * tiles already hold is selected where it is, never copied; any other opens as a tab of the
 * focused tile, else of the first with room, else of the current workspace (`tryOpenKeyInTiles`).
 * When every tile is full it splits off right of the focused tile as a tile of its own. Never a
 * silent no-op: when nothing can take it the status line says so.
 */
import { postStatusLine } from "@/shared/stores/status-line-store";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { leafWorkspaceIds, splitAt } from "@/shared/tiling/mosaic-tree";

import {
  commitTileLayout,
  focusedTileOf,
  focusTileCell,
  tileLayoutOf,
  tryOpenKeyInTiles,
} from "./tile-key-actions";

/** Frames the composer focus waits for the tab's body to mount and the tile's own focus to land. */
const COMPOSER_FRAMES = 12;

/** Opens or selects the Party tab `key` in `teamKey`'s tiles and focuses its composer. False when
 *  nothing could take it; the status line then says why. */
export function openPartyTab(teamKey: string, key: string): boolean {
  const opened = tryOpenKeyInTiles(teamKey, key, { empty: true });
  const shown = opened === "opened" || opened === "held" || splitRightWith(teamKey, key);
  if (!shown) {
    const text =
      opened === "full"
        ? "Every tile is full. Close a tab to open the Party chat."
        : "Turn tiles on to open the Party chat here.";
    postStatusLine({ kind: "info", text });
    return false;
  }
  focusComposerOf(key, COMPOSER_FRAMES);
  return true;
}

/** `key` as a tile of its own right of the focused tile (else the first), as Split Right does.
 *  False with no tile on screen or nothing committed. */
function splitRightWith(teamKey: string, key: string): boolean {
  const { tree, cells } = tileLayoutOf(teamKey);
  const beside = focusedTileOf(teamKey) ?? leafWorkspaceIds(tree)[0];
  if (!tree || !beside) return false;
  const next = { tree: splitAt(tree, beside, "row", "after", key), cells };
  if (!commitTileLayout(teamKey, next, { gesture: "tile.splitRight" })) return false;
  focusTileCell(teamKey, key);
  return true;
}

/** Focuses the composer of `key`'s shown body once it renders, trying again each frame until it
 *  holds focus or the frames run out. */
function focusComposerOf(key: string, frames: number): void {
  requestAnimationFrame(() => {
    const box = queryShown(
      `[data-tile-body="${CSS.escape(key)}"][data-tile-shown="true"] textarea[aria-label="Compose message"]`,
    );
    box?.focus();
    if (document.activeElement !== box && frames > 1) focusComposerOf(key, frames - 1);
  });
}
