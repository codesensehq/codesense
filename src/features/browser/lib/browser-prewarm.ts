// SPDX-License-Identifier: MIT
/**
 * Starts the Browser's engine ahead of a first Browser tab, a moment after the main window is up,
 * so that tab shows its page at once instead of waiting seconds for the engine. Rust decides
 * whether it is worth it: a profile that has used the Browser, no Low Power Mode, no memory
 * pressure (`browser_prewarm`).
 */
import { browserPrewarm } from "./browser-commands";

/** How long after the main window renders the engine is asked to start ahead. */
export const PREWARM_DELAY_MS = 2000;

/** Asks for the start ahead once, {@link PREWARM_DELAY_MS} from now. Never throws. */
export function prewarmBrowserSoon(): void {
  setTimeout(() => {
    void browserPrewarm().catch(() => {});
  }, PREWARM_DELAY_MS);
}
