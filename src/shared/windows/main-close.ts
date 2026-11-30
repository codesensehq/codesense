// SPDX-License-Identifier: MIT
/** `main`'s close handler: it flushes, then asks Rust what the close does. Only `quit` destroys
 *  the window; a hidden `main` (satellites open, or the background) and a quit that first checks
 *  the satellites for unsaved edits keep it, and so does a failed ask. A quit the check refuses
 *  because a satellite is already mid-close says so here (`window:quit-refused`). */
import { useEffect } from "react";
import { toast } from "sonner";

import { flushBeforeQuit } from "@/features/dashboard/lib/quit-flush";
import { logger } from "@/shared/lib/logger";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { windowMainCloseAction } from "@/tauri/commands";

import { WINDOW_CLOSING_NOTICE } from "./closing";
import { listenScoped } from "./listen-scoped";

/** From Rust to `main`: its close did not quit, because a satellite is mid-round. */
const QUIT_REFUSED_EVENT = "window:quit-refused";

export async function onMainCloseRequested(
  event: { preventDefault(): void },
  destroy: () => Promise<void>,
): Promise<void> {
  event.preventDefault();
  await flushBeforeQuit();
  const action = await windowMainCloseAction().catch(() => null);
  // destroy() bypasses the event system: close() would re-emit closeRequested.
  if (action === "quit") await destroy().catch(() => {});
}

/** Says why `main`'s close did not quit. */
export function onQuitRefused(_: { reason: "busy" }): void {
  toast.info(WINDOW_CLOSING_NOTICE);
}

/** Listens in `main` for a quit refused because a satellite is mid-close. */
export function useQuitRefusedListener(): void {
  useEffect(() => {
    let cancelled = false;
    let off: (() => void) | undefined;
    listenScoped<{ reason: "busy" }>(QUIT_REFUSED_EVENT, "main-only", (event) =>
      onQuitRefused(event.payload),
    )
      .then((unlisten) => {
        if (cancelled) safeUnlisten(unlisten);
        else off = unlisten;
      })
      .catch((e) => logger.warn("windows", `quit-refused listener failed: ${e}`));
    return () => {
      cancelled = true;
      if (off) safeUnlisten(off);
    };
  }, []);
}
