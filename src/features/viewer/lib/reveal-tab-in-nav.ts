// SPDX-License-Identifier: MIT
import { useNavFollowedFile } from "@/shared/stores/nav-followed-file";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { navPathOfTileKey } from "./nav-path-of-tile-key";

/** A double-click on a file tab: shows its file in `teamKey`'s Context nav, opening a collapsed
 *  nav, putting it on its files, and selecting the file's row. False, with the nav as it was, for
 *  a tab with no file and one the nav can't show (another source, or outside its content). */
export function revealTabInNav(teamKey: string, key: string): boolean {
  const path = navPathOfTileKey(key, teamKey);
  if (!path) return false;
  if (!useViewerStore.getState().revealInNav(teamKey, path, { expand: true })) return false;
  useNavFollowedFile.getState().setFollowed(teamKey, path);
  return true;
}
