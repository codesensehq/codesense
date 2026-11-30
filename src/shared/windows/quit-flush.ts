// SPDX-License-Identifier: MIT
/**
 * The quit flush, in every window. Rust sends `app:quit-flush` to each registered window
 * and waits for each one's `window_quit_flush_ack`, under one 500 ms cap. `main` saves its
 * whole state (`flushBeforeQuit`); a satellite flushes its frames within the cap. A failed
 * flush still acks, so the quit is never held to the cap by an error.
 *
 * `flushBeforeQuit` is imported only when `main` flushes, so a satellite never loads the
 * close-flush effect's module (`boot-inventory.test.ts`).
 */
import { useEffect } from "react";

import { flushAll } from "@/features/dashboard/lib/frame-lifecycle";
import { isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { windowQuitFlushAck } from "@/tauri/commands";

import { listenScoped } from "./listen-scoped";

/** From Rust to every window: flush for the quit, then ack. */
export const QUIT_FLUSH_EVENT = "app:quit-flush";

/** The flush a satellite gets, the quit's whole cap. */
const SATELLITE_FLUSH_MS = 500;

/** Flushes this window for the quit, then acks it. */
export async function onQuitFlush(): Promise<void> {
  try {
    if (isMainWindow()) {
      const { flushBeforeQuit } = await import("@/features/dashboard/lib/quit-flush");
      await flushBeforeQuit();
    } else {
      await flushAll(SATELLITE_FLUSH_MS);
    }
  } catch (e) {
    logger.warn("windows", `quit flush failed: ${e}`);
  }
  await windowQuitFlushAck().catch((e) => logger.warn("windows", `quit flush ack failed: ${e}`));
}

/** Listens for the quit flush in this window. */
export function useQuitFlushListener(): void {
  useEffect(() => {
    let cancelled = false;
    let off: (() => void) | undefined;
    listenScoped(QUIT_FLUSH_EVENT, "every-window", () => void onQuitFlush())
      .then((unlisten) => {
        if (cancelled) safeUnlisten(unlisten);
        else off = unlisten;
      })
      .catch((e) => logger.warn("windows", `quit-flush listener failed: ${e}`));
    return () => {
      cancelled = true;
      if (off) safeUnlisten(off);
    };
  }, []);
}
