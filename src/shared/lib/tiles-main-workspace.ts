// SPDX-License-Identifier: MIT
/**
 * The main workspace's setting, a sub-flag of tiles: with it on, the main area hosts a workspace of
 * tiles beside the two slots, and pages open there as tiles rather than in the viewer. Read once
 * per session, like `tiles`, from the local setting `viewer.settings.tilesMainWorkspace`.
 */
import { readPrefsState } from "@/features/dashboard/lib/prefs-client";
import { tilesEnabled } from "./tiles-enabled";

let read: Promise<boolean> | null = null;

/**
 * Whether the main area hosts a workspace this session: tiles are on and the setting says so.
 * Unset, it is on only in a test build (the app injects the `internal` channel); a beta build, the
 * mock and a failed read are off.
 */
export function tilesMainWorkspaceEnabled(): Promise<boolean> {
  read ??= (async () => {
    try {
      if (!(await tilesEnabled())) return false;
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
