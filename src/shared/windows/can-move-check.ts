// SPDX-License-Identifier: MIT
/**
 * Every window's answer to `window:can-move-check`, the owner half of the up-front move
 * check (`window_can_move_bodies` in `src-tauri/src/windows/moves.rs`). Rust refuses a
 * locked key and runs each kind's check under its lock, then asks each owner once whether
 * its keys may leave it now; an owner that does not answer within the deadline refuses them
 * `no_ack`. So every window answers, a one-item satellite included, and changes nothing.
 */
import { useEffect } from "react";

import { logger } from "@/shared/lib/logger";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { windowCanMoveCheckAck } from "@/tauri/commands";

import { windowDirty } from "@/shared/tiling/window-dirty";

import { isItemDirty } from "./hand-off";
import { tileBusy } from "./hand-off-tile";
import { TILE_ITEM_KIND, type ItemKey } from "./item-key";
import { listenScoped } from "./listen-scoped";
import type { CanMoveResult } from "./move-commands";

/** The event an owner hears for each up-front check. */
export const CAN_MOVE_CHECK_EVENT = "window:can-move-check";

export interface CanMoveCheck {
  checkId: string;
  /** The keys this window holds that the move would take. */
  keys: ItemKey[];
}

/** Whether each key may leave this window now: a key with an unsaved edit is `dirty`, and so is
 *  a tile key whose body cannot go yet (its tab's unsaved edit, or its terminal attaching). */
function canMoveAnswers(keys: readonly ItemKey[]): CanMoveResult[] {
  return keys.map((key) =>
    (key.kind === TILE_ITEM_KIND ? tileBusy(key.id) || windowDirty([key]) : isItemDirty(key))
      ? { key, ok: false, reason: "dirty" }
      : { key, ok: true },
  );
}

/** Answers one check. */
export async function answerCanMoveCheck(
  { checkId, keys }: CanMoveCheck,
  ack: typeof windowCanMoveCheckAck = windowCanMoveCheckAck,
): Promise<void> {
  try {
    await ack(checkId, canMoveAnswers(keys));
  } catch (e) {
    logger.warn("windows", `can-move check ${checkId} not answered: ${String(e)}`);
  }
}

/** Mounts the answer in this window for its lifetime. */
export function useCanMoveCheckListener(): void {
  // The `cancelled` flag keeps a StrictMode double mount from leaking a second listener.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listenScoped<CanMoveCheck>(CAN_MOVE_CHECK_EVENT, "every-window", (event) => {
      void answerCanMoveCheck(event.payload);
    })
      .then((fn) => {
        if (cancelled) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch((err: unknown) => {
        logger.warn("windows", `${CAN_MOVE_CHECK_EVENT} listen failed — ${String(err)}`);
      });
    return () => {
      cancelled = true;
      if (unlisten) safeUnlisten(unlisten);
    };
  }, []);
}
