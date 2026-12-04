// SPDX-License-Identifier: MIT
/**
 * The right slot's setting, a sub-flag of tiles: with it on, the right bar steps aside and the
 * tiles take the right side. Read once per session, like `tilesBottomSlot`, from the local setting
 * `viewer.settings.tilesRightSlot`. It needs the bottom slot: with `tilesBottomSlot` off it reads
 * as off.
 */
import { readPrefsState } from "@/features/dashboard/lib/prefs-client";
import { tilesBottomSlotEnabled } from "./tiles-bottom-slot";
import { tilesEnabled } from "./tiles-enabled";

let read: Promise<boolean> | null = null;

/**
 * Whether the right slot replaces the right bar this session: tiles and the bottom slot are on and
 * the setting says so. Unset is off in every channel, and so is a failed read.
 */
export function tilesRightSlotEnabled(): Promise<boolean> {
  read ??= (async () => {
    try {
      if (!(await tilesEnabled())) return false;
      if (!(await tilesBottomSlotEnabled())) return false;
      const settings = (await readPrefsState()).viewer?.settings as
        | { tilesRightSlot?: unknown }
        | undefined;
      return settings?.tilesRightSlot === true;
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
