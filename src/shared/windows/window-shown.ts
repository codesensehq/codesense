// SPDX-License-Identifier: MIT
import type { WindowShownSource } from "@/shared/tiling/tile-host";

let shown = true;
const listeners = new Set<() => void>();

/** Takes this window's `shown` from its newest slice: false only while the app hides the window
 *  (a minimized window is shown). A slice without the flag counts as shown. Listeners hear a
 *  change only. */
export function applyWindowShown(next: boolean | undefined): void {
  const value = next ?? true;
  if (value === shown) return;
  shown = value;
  for (const listener of [...listeners]) listener();
}

/** The tile host's `shown` source: this window's slice flag. */
export const WINDOW_SHOWN: WindowShownSource = {
  get: () => shown,
  subscribe(changed) {
    listeners.add(changed);
    return () => {
      listeners.delete(changed);
    };
  },
};

export function resetWindowShownForTests(): void {
  shown = true;
  listeners.clear();
}
