// SPDX-License-Identifier: MIT
/**
 * The right slot's setting, a sub-flag of tiles: with it on, the right bar steps aside and the
 * right edge of the main window is left for a workspace slot.
 */

/** Whether the right edge is a workspace slot this session. */
export function tilesRightSlotEnabled(): Promise<boolean> {
  return Promise.resolve(false);
}

/** Forgets the read value, so a test can read again. */
export function resetTilesRightSlotForTests(): void {}
