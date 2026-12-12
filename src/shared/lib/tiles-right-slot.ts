// SPDX-License-Identifier: MIT
/**
 * Whether the right area is a workspace slot: it follows the bottom slot, so wherever the bottom
 * of the window is a slot, the right side is one too and the right bar steps aside. There is no
 * setting of its own. Read once per session, like `tilesBottomSlot`.
 */
import { tilesBottomSlotEnabled } from "./tiles-bottom-slot";
import { tilesEnabled } from "./tiles-enabled";

let read: Promise<boolean> | null = null;

/**
 * Whether the right slot replaces the right bar this session: tiles and the bottom slot are on.
 * A failed read is off.
 */
export function tilesRightSlotEnabled(): Promise<boolean> {
  read ??= (async () => {
    try {
      return (await tilesEnabled()) && (await tilesBottomSlotEnabled());
    } catch {
      return false;
    }
  })();
  return read;
}

/** Forgets the read value, so a test can read again. */
export function resetTilesRightSlotForTests(): void {
  read = null;
}
