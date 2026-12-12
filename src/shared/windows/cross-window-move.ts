// SPDX-License-Identifier: MIT
/**
 * The one module every cross-window tile move goes through: the tile ⋯ menu's Window ‹n› rows
 * today and a drop on a window next. `checkTile` asks `window_can_move_bodies` first and
 * shows a refusal (`showMoveRefusal`), writing nothing. `moveTileToWindow` then sends one
 * `window_move_tile`, which writes the target and then the source under the store's one lock, and
 * checks the same body rules in Rust, so an agent's move refuses what this one does.
 *
 * A `{conflict}` without `collided` is replayed once from the heads; with `collided` it never is:
 * the source is reloaded and the person is told the tile changed. A target that already held the
 * tile had only the source's removal written, and its window is focused. A move records no layout
 * undo step (it spans two files), and it never moves a body or closes a window: the body follows
 * by the claim rule, and a satellite that lost its last tile stays open on its placeholder.
 */
import { toast } from "sonner";

import { tileNameOf } from "@/features/viewer/lib/tile-key-actions";
import { logger } from "@/shared/lib/logger";
import { scopeHoldingCell, targetOfScope } from "@/features/viewer/lib/tile-scope";
import { terminalTabMirrorRows, useViewerStore } from "@/shared/stores/viewer-store";
import { layoutHead, reloadLayout, type LayoutTarget } from "@/shared/stores/layout-store-client";
import { windowFocus, windowMoveTile, type GroupFileRef } from "@/tauri/commands";

import { canMoveBodies } from "./bring-body";
import { itemKeyForTile, type ItemKey } from "./item-key";
import { showMoveRefusal } from "./move-commands";
import { tabItemOfTile } from "./tile-tab-item";

/** A tile of a team's tiles: its leaf id and the team it is shown in. */
export interface TileRef {
  teamKey: string;
  id: string;
}

/** Where a tile lands: the target window's file, at the rev a drop read (none for the menu: the
 *  store reads the head), beside `zone` when the drop names one. */
export interface MoveDest {
  fileId: string;
  rev?: number;
  zone?: { targetWorkspaceId: string; axis: "row" | "column"; side: "before" | "after" };
}

/** How a move ended: `moved` (the target now holds the tile, its window focused when it already
 *  did), `refused` (a toast said why), `stale` (the tile changed under the move; a toast said so).
 */
export type MoveOutcome = "moved" | "refused" | "stale";

/** The target files of the rows are foreground files. */
const TARGET_OWNER = "group" as const;

/** The replays of a plain conflict: once, from the heads. */
const REPLAYS = 1;

/** `tile`'s window item key: a bare (shell) id takes its team from the terminal tab rows. */
function tileItemKey(tile: string): ItemKey | null {
  const rows = terminalTabMirrorRows(useViewerStore.getState());
  return itemKeyForTile(tile, new Map(rows.map((row) => [row.id, row.team])));
}

/** The layout `tile` moves out of: the tree of `teamKey`'s scope that holds it, its foreground
 *  (on the active rail) or the own tree of a workspace a slot area shows. */
function sourceTargetOf(teamKey: string, tile: string): LayoutTarget {
  const s = useViewerStore.getState();
  return targetOfScope(s, scopeHoldingCell(s, teamKey, tile));
}

/**
 * Whether `tile` may move to the window `label` now: `window_can_move_bodies` says so for its
 * body (a tile with no key, whose body is `main`'s, has nothing to ask). A refusal (`dirty`, the
 * remote or capability reason, `moving`, `no_ack`) shows its text and is false; nothing is written.
 */
async function checkTile(tile: TileRef, label: string): Promise<boolean> {
  const key = tileItemKey(tile.id);
  if (key === null) return true;
  const refused = (await canMoveBodies([key], label)).find((result) => !result.ok);
  if (!refused) return true;
  showMoveRefusal(key, refused.reason ?? "", refused.text, tileNameOf(tile.teamKey, tile.id));
  return false;
}

/** Tells the person why a move the store refused wrote nothing. */
function showStoreRefusal(tile: TileRef, reason: string, text?: string): void {
  const name = tileNameOf(tile.teamKey, tile.id);
  if (reason === "otherRepo") {
    toast.error(`${name} can only move to a window of the same context repo`);
  } else if (reason === "noWindow") {
    toast.error(`Couldn’t move ${name}: the other window closed`);
  } else {
    const key = tileItemKey(tile.id);
    if (key) showMoveRefusal(key, reason, text, name);
    else toast.error(`Couldn’t move ${name}`);
  }
}

/**
 * Moves `tile` into the window `label`, to `dest`. `refused` after `checkTile` or the store
 * refuses it. A plain conflict reloads the source head and replays once on the heads (the target
 * at its head); a `collided` one reloads the source and says "‹tile› changed while you moved it".
 * When the target already held the tile only the source's removal was written, and `label` is
 * focused.
 */
export async function moveTileToWindow(
  tile: TileRef,
  label: string,
  dest: MoveDest,
): Promise<MoveOutcome> {
  if (!(await checkTile(tile, label))) return "refused";
  const source = sourceTargetOf(tile.teamKey, tile.id);
  let toRev = dest.rev;
  for (let replay = 0; ; replay++) {
    const head = await layoutHead(source);
    if (!head) return "refused";
    const reply = await windowMoveTile({
      org: head.org,
      fromFile: head.file,
      fromRev: head.rev,
      toFile: { owner: TARGET_OWNER, id: dest.fileId } satisfies GroupFileRef,
      toRev,
      leafId: tile.id,
      zone: dest.zone,
      tab: tabItemOfTile(tile.id),
    });
    if ("refused" in reply) {
      showStoreRefusal(tile, reply.refused.reason, reply.refused.text);
      return "refused";
    }
    if ("conflict" in reply) {
      await reloadLayout(source);
      if (reply.conflict.collided || replay === REPLAYS) {
        toast.error(`${tileNameOf(tile.teamKey, tile.id)} changed while you moved it`);
        return "stale";
      }
      toRev = undefined;
      continue;
    }
    await reloadLayout(source);
    if (reply.alreadyThere) {
      await windowFocus(label).catch((e: unknown) =>
        logger.warn("windows", `window ${label} not focused: ${String(e)}`),
      );
    }
    return "moved";
  }
}
