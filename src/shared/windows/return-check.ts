// SPDX-License-Identifier: MIT
/**
 * A satellite's side of the registry's return check (`src-tauri/src/windows/lifecycle.rs`),
 * asked before its items return to `main` on a close or a profile switch. An item with an
 * unsaved edit is shown again with the notice `closeTab` shows, and the answer is dirty: the
 * window stays. Otherwise the window flushes its frames within the budget and answers clean,
 * and from then on it is closing (`closing.ts`): no edit starts until
 * `window:return-check-cancel` says the round ended without closing it.
 */
import { useEffect } from "react";
import { toast } from "sonner";

import { flushAll } from "@/features/dashboard/lib/frame-lifecycle";
import { logger } from "@/shared/lib/logger";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { flushGroupCommits } from "@/shared/stores/layout-store-client";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { windowDirty } from "@/shared/tiling/window-dirty";
import { windowReturnCheckAck } from "@/tauri/commands";

import { FINISH_OR_DISCARD_EDIT, setWindowClosing } from "./closing";
import { isItemDirty } from "./hand-off";
import { repoPathForItem } from "./items-returned";
import { listenScoped } from "./listen-scoped";
import { sliceSource } from "./slice";

export { FINISH_OR_DISCARD_EDIT, isWindowClosing } from "./closing";

/** From Rust to a satellite: answer whether it holds an unsaved edit. */
const RETURN_CHECK_EVENT = "window:return-check";

/** From Rust to a satellite it asked: the round ended without closing it. */
const RETURN_CHECK_CANCEL_EVENT = "window:return-check-cancel";

export interface ReturnCheck {
  reason: string;
  budgetMs: number;
}

/** Answers the return check for this window's items. */
export async function onReturnCheck({ budgetMs }: ReturnCheck): Promise<void> {
  const slice = sliceSource().current();
  const items = slice?.items ?? [];
  if (slice?.shell === true) {
    // The coalesced `group_commit` goes first, so the dirty read sees what is still unwritten.
    try {
      await flushGroupCommits();
    } catch (e) {
      logger.warn("windows", `return-check group flush failed: ${e}`);
    }
    if (windowDirty(items)) {
      toast.info(FINISH_OR_DISCARD_EDIT);
      await ack(true);
      return;
    }
  } else {
    const dirty = items.find(isItemDirty);
    if (dirty) {
      useViewerStore.getState().setActiveTab(dirty.team, repoPathForItem(dirty), dirty.id);
      toast.info(FINISH_OR_DISCARD_EDIT);
      await ack(true);
      return;
    }
  }
  setWindowClosing(true);
  try {
    await flushAll(budgetMs);
  } catch (e) {
    logger.warn("windows", `return-check flush failed: ${e}`);
  }
  await ack(false);
}

/** The round ended without closing this window: edits may start again. */
export function onReturnCheckCancel(): void {
  setWindowClosing(false);
}

async function ack(dirty: boolean): Promise<void> {
  try {
    await windowReturnCheckAck(dirty);
  } catch (e) {
    logger.warn("windows", `return-check ack not sent: ${e}`);
  }
}

/** Listens for the return check and its cancel in this window. */
export function useReturnCheckListener(): void {
  useEffect(() => {
    let cancelled = false;
    const offs: (() => void)[] = [];
    const keep = (unlisten: () => void) => {
      if (cancelled) safeUnlisten(unlisten);
      else offs.push(unlisten);
    };
    const failed = (e: unknown) => logger.warn("windows", `return-check listener failed: ${e}`);
    listenScoped<ReturnCheck>(RETURN_CHECK_EVENT, "every-window", (event) => {
      void onReturnCheck(event.payload);
    })
      .then(keep)
      .catch(failed);
    listenScoped(RETURN_CHECK_CANCEL_EVENT, "every-window", onReturnCheckCancel)
      .then(keep)
      .catch(failed);
    return () => {
      cancelled = true;
      for (const off of offs) safeUnlisten(off);
    };
  }, []);
}
