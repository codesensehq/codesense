// SPDX-License-Identifier: MIT
/**
 * A team rename, for every window. In `main` the registry goes first (`window_rekey_team`):
 * it rewrites the team and the id of every satellite item of the old team and answers with
 * `main`'s new slice, which the owner map takes. Only then does `main` run `rekeyTeam`, so the
 * viewer store's guard never compares the old team against a map that holds the new one. A
 * failed registry call is logged and `main` still rekeys.
 *
 * A satellite skips the registry (the command is main-only; `main`'s call covers it) and
 * rekeys its own state, from the every-window registry event.
 */
import { isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { windowRekeyTeam } from "@/tauri/commands";

import { mainSlice } from "./owner-map";

/** Rekeys `orgSlug`'s team `oldName` to `newName` in the registry, then in this window's
 *  viewer store. `beforeMain` runs between the two. */
export async function rekeyTeamEverywhere(
  orgSlug: string,
  oldName: string,
  newName: string,
  beforeMain?: () => void,
): Promise<void> {
  if (isMainWindow()) {
    try {
      const slice = await windowRekeyTeam(
        buildTeamKey(orgSlug, oldName),
        buildTeamKey(orgSlug, newName),
        oldName,
        newName,
      );
      mainSlice.offer(slice);
    } catch (e) {
      logger.warn(
        "windows",
        `team rename ${oldName} → ${newName} in the registry failed: ${String(e)}`,
      );
    }
  }
  beforeMain?.();
  useViewerStore.getState().rekeyTeam(orgSlug, oldName, newName);
}
