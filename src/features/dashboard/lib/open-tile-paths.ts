// SPDX-License-Identifier: MIT
/**
 * Which of a team's files are open in a tile, read from the tile registry the nav's Open section
 * reads: a file row shows a dot, and each folder holding one shows a hollow dot, so coming back
 * up a level still says where the open files are.
 */
import { dirname, isWithin, join, samePath } from "@/shared/lib/path";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";

export interface OpenTilePaths {
  /** Absolute paths of the files open in a tile. */
  files: ReadonlySet<string>;
  /** Absolute paths of the folders, under the content root, that hold one. */
  folders: ReadonlySet<string>;
}

export const NO_OPEN_TILES: OpenTilePaths = { files: new Set(), folders: new Set() };

/** The files `org`/`team`'s cells hold as tabs, and the folders holding them, as absolute paths
 *  under `contentRoot`. */
export function openTilePaths(
  cells: CellTabsMap,
  org: string,
  team: string,
  contentRoot: string,
): OpenTilePaths {
  if (!contentRoot) return NO_OPEN_TILES;
  const files = new Set<string>();
  const folders = new Set<string>();
  for (const tabs of cells.values())
    for (const key of tabs.keys) {
      const ref = tileRefOfKey(key);
      if (ref?.kind !== "file" || ref.org !== org || ref.team !== team) continue;
      const path = join(contentRoot, ref.path);
      if (files.has(path)) continue;
      files.add(path);
      let dir = dirname(path);
      while (!samePath(dir, contentRoot) && isWithin(contentRoot, dir) && !folders.has(dir)) {
        folders.add(dir);
        dir = dirname(dir);
      }
    }
  return files.size === 0 ? NO_OPEN_TILES : { files, folders };
}
