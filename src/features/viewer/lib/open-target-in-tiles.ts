// SPDX-License-Identifier: MIT
import { buildTeamKey, getActiveTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { fileTileKeyOf, openFileInTiles, openKeyInTiles } from "./tile-key-actions";

/**
 * Opens a resolved file of any team in the tiles of the team on screen, focused: one of that
 * team's as `openFileInTiles` opens it, another team's as that team's file (its tab names the
 * team). With `hash` its tile scrolls to that anchor (`requestFileHash`). False with tiles off or
 * none on screen, so the caller's main-view open runs; when every tile is full the status line
 * says so and it is still true.
 */
export function openTargetInTiles(
  target: { org: string; team: string; path: string },
  options?: { hash?: string; preview?: boolean },
): boolean {
  const onScreen = getActiveTeamKey();
  if (!onScreen) return false;
  const preview = options?.preview ?? true;
  const teamKey = buildTeamKey(target.org, target.team);
  let opened: boolean;
  if (teamKey === onScreen) {
    opened = openFileInTiles(onScreen, target.path, undefined, { preview, focus: true });
  } else {
    const key = fileTileKeyOf(teamKey, target.path);
    opened = key !== null && openKeyInTiles(onScreen, key, { preview });
  }
  if (opened) useViewerStore.getState().requestFileHash(onScreen, target.path, options?.hash);
  return opened;
}
