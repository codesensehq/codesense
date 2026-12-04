// SPDX-License-Identifier: MIT
/**
 * The main slot's setting, a sub-flag of tiles: with it on, main's content area hosts a workspace
 * of tiles rather than the per-team viewer, and pages open there as tiles. Read once per session,
 * like `tilesBottomSlot`, from the local setting `viewer.settings.tilesMainWorkspace`. It needs the
 * bottom slot: with `tilesBottomSlot` off it reads as off.
 */
import { readPrefsState } from "@/features/dashboard/lib/prefs-client";
import { tilesBottomSlotEnabled } from "./tiles-bottom-slot";
import { tilesEnabled } from "./tiles-enabled";

let read: Promise<boolean> | null = null;

/**
 * Whether main's content area hosts a workspace this session: tiles and the bottom slot are on and
 * the setting says so. Unset, it is on only in a test build (the app injects the `internal`
 * channel); a beta build, the mock and a failed read are off.
 */
export function tilesMainWorkspaceEnabled(): Promise<boolean> {
  read ??= (async () => {
    try {
      if (!(await tilesEnabled())) return false;
      if (!(await tilesBottomSlotEnabled())) return false;
      const settings = (await readPrefsState()).viewer?.settings as
        | { tilesMainWorkspace?: unknown }
        | undefined;
      const saved = settings?.tilesMainWorkspace;
      if (typeof saved === "boolean") return saved;
      return typeof window !== "undefined" && window.__CODESENSE_CHANNEL__ === "internal";
    } catch {
      return false;
    }
  })();
  return read;
}

/** Forgets the read value, so a test can read again. */
export function resetTilesMainWorkspaceForTests(): void {
  read = null;
}
