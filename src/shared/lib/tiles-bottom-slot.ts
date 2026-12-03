// SPDX-License-Identifier: MIT
/**
 * The bottom slot's setting, a sub-flag of tiles: with it on, the bottom of the main window is a
 * workspace slot rather than the CLI pane. Read once per session, like `tiles`, from the local
 * setting `viewer.settings.tilesBottomSlot`, and mirrored once into the store's
 * `terminalLayout.bottomSlot` (`useTilesFlag`), which every reader goes through
 * (`terminal-column.ts`).
 */
import { readPrefsState } from "@/features/dashboard/lib/prefs-client";
import { tilesEnabled } from "./tiles-enabled";

let read: Promise<boolean> | null = null;

/**
 * Whether the bottom of the window is a workspace slot this session: tiles are on and the setting
 * says so. Unset, it is on only in a test build (the app injects the `internal` channel); a beta
 * build, the mock and a failed read are off.
 */
export function tilesBottomSlotEnabled(): Promise<boolean> {
  read ??= (async () => {
    try {
      if (!(await tilesEnabled())) return false;
      const settings = (await readPrefsState()).viewer?.settings as
        | { tilesBottomSlot?: unknown }
        | undefined;
      const saved = settings?.tilesBottomSlot;
      if (typeof saved === "boolean") return saved;
      return typeof window !== "undefined" && window.__CODESENSE_CHANNEL__ === "internal";
    } catch {
      return false;
    }
  })();
  return read;
}

/** Forgets the read value, so a test can read again. */
export function resetTilesBottomSlotForTests(): void {
  read = null;
}
