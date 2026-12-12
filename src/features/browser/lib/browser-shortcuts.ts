// SPDX-License-Identifier: MIT
/**
 * What a Browser tab's page passes up (`browser:shortcut`), its page being a native view the
 * window's own listeners never hear:
 * - ⌘Y and ⌘L, taken before the page sees them: the tab's address row acts.
 * - `keys`: the app's own chords (⌘ with ⌥ or ⌃: tile focus, moves, spans), replayed into this
 *   window as the `keydown` its shortcuts read, so they work while a page has the keyboard.
 * - `pressed`: a press on the page, replayed as a press on its tile's stage, so the tile takes
 *   focus as a press anywhere else in it does. The page keeps the keyboard.
 */
import { listenScoped } from "@/shared/windows/listen-scoped";

const BROWSER_SHORTCUT_EVENT = "browser:shortcut";

export type BrowserShortcut = "history" | "address";

/** A key pressed in a page, as a `keydown` reads it. */
export interface BrowserChord {
  key: string;
  code: string;
  metaKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}

type Passed =
  | { key: string; action: BrowserShortcut }
  | { key: string; action: "keys"; chord: BrowserChord }
  | { key: string; action: "pressed" };

const handlers = new Map<string, (action: BrowserShortcut) => void>();
let listening: Promise<() => void> | null = null;

/** Starts this window's one listener; later calls do nothing. */
export function listenToBrowserShortcuts(): void {
  if (listening) return;
  listening = listenScoped<Passed>(BROWSER_SHORTCUT_EVENT, "every-window", (event) => {
    const passed = event.payload;
    if (passed.action === "keys") replayChord(passed.chord);
    else if (passed.action === "pressed") pressTile(passed.key);
    else handlers.get(passed.key)?.(passed.action);
  });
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

/** The app's chord, pressed in a page, as this window's shortcuts hear a `keydown`. */
export function replayChord(chord: BrowserChord): void {
  document.dispatchEvent(
    new KeyboardEvent("keydown", { ...chord, bubbles: true, cancelable: true }),
  );
}

/** A press on tab `key`'s page, as a primary press on its stage in this window (none when the tab
 *  isn't here). */
export function pressTile(key: string): void {
  const stage = document.querySelector(
    `[data-browser-tile="${CSS.escape(key)}"] [data-browser-stage]`,
  );
  const Press = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
  stage?.dispatchEvent(new Press("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
}
