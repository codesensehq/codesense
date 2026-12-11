// SPDX-License-Identifier: MIT
/**
 * Shortcuts pressed while a Browser tab's page has the keyboard: the engine takes ⌘Y and ⌘L before
 * the page sees them and sends them here (`browser:shortcut`), and the tab's address row acts.
 */
import { listenScoped } from "@/shared/windows/listen-scoped";

export const BROWSER_SHORTCUT_EVENT = "browser:shortcut";

export type BrowserShortcut = "history" | "address";

const handlers = new Map<string, (action: BrowserShortcut) => void>();
let listening: Promise<() => void> | null = null;

/** Starts this window's one listener; later calls do nothing. */
export function listenToBrowserShortcuts(): void {
  if (listening) return;
  listening = listenScoped<{ key: string; action: BrowserShortcut }>(
    BROWSER_SHORTCUT_EVENT,
    "every-window",
    (event) => handlers.get(event.payload.key)?.(event.payload.action),
  );
  listening.catch(() => {
    listening = null;
  });
}

/** Hears tab `key`'s shortcuts; returns the stop. */
export function onBrowserShortcut(key: string, handler: (action: BrowserShortcut) => void) {
  handlers.set(key, handler);
  return () => {
    if (handlers.get(key) === handler) handlers.delete(key);
  };
}
