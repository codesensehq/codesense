// SPDX-License-Identifier: MIT
/**
 * A rescued window's one notice. When a display change moves a window off a display that is
 * gone, Rust sends `window:rescued` with `emit_to` to that window alone (`apply_tracked` in
 * `src-tauri/src/windows/placement.rs`), held until the window is ready. This registers on the
 * window's own webview handle, which hears only events aimed at its label, and shows a
 * text-only toast. Rust sends the reason only; the window names itself from its slice.
 *
 * Mounted by `App.tsx` and, through the boot inventory, by `satellite-root.tsx`, before the
 * window reports ready, so a notice sent at `ready` is heard.
 */
import { useEffect } from "react";
import { toast } from "sonner";

import { currentWebviewWindow, isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";

import { tabItemName } from "./move-item";
import { sliceSource, type SliceView } from "./slice";

/** The event a rescued window hears, once per rescue. */
export const RESCUED_EVENT = "window:rescued";

/** `window:rescued`'s payload. */
export interface RescuedNotice {
  reason: "displayGone";
}

/** What the notice calls the window: its item's name, or "This window" for `main` and a
 *  satellite whose slice holds no one item yet. */
export function rescuedWindowTitle(main: boolean, slice: SliceView | null): string {
  const item = !main && slice && slice.layoutRef == null ? slice.items[0] : undefined;
  return item ? tabItemName(item) : "This window";
}

export function rescueNoticeText(title: string): string {
  return `${title} moved here because its display is gone. It goes back when you plug it in.`;
}

function onRescued(): void {
  const title = rescuedWindowTitle(isMainWindow(), sliceSource().current());
  toast.info(rescueNoticeText(title), { icon: null });
}

/** Listens for `window:rescued` on this window's webview handle while mounted. */
export function useRescueNoticeListener(): void {
  // The `cancelled` flag keeps a StrictMode double mount from leaking a second listener.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    Promise.resolve()
      .then(() => currentWebviewWindow().listen<RescuedNotice>(RESCUED_EVENT, onRescued))
      .then((fn) => {
        if (cancelled) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch((err: unknown) => {
        logger.warn("windows", `${RESCUED_EVENT} listen failed — ${String(err)}`);
      });
    return () => {
      cancelled = true;
      if (unlisten) safeUnlisten(unlisten);
    };
  }, []);
}
