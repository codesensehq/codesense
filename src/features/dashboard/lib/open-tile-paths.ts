// SPDX-License-Identifier: MIT
/**
 * Which files under the Files root are open in a tile, read from the tile registry the nav's Open
 * section reads: a file row shows a dot, and each folder holding one shows a hollow dot, so coming
 * back up a level still says where the open files are. A tab's file is the one its tile shows
 * (`readTileDocFile`).
 */
import { readTileDocFile } from "@/features/viewer/lib/tile-doc-file";
import { dirname, isWithin, samePath } from "@/shared/lib/path";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";

export interface OpenTilePaths {
  /** Absolute paths of the files open in a tile. */
  files: ReadonlySet<string>;
  /** Absolute paths of the folders, under the root, that hold one. */
  folders: ReadonlySet<string>;
}

export const NO_OPEN_TILES: OpenTilePaths = { files: new Set(), folders: new Set() };

/** The files under `root` that `cells` hold as tabs, and the folders holding them. */
export function openTilePaths(
  cells: CellTabsMap,
  root: string,
  fileOf: (key: string) => string | null = (key) => readTileDocFile(key)?.filePath ?? null,
): OpenTilePaths {
  if (!root) return NO_OPEN_TILES;
  const files = new Set<string>();
  const folders = new Set<string>();
  for (const tabs of cells.values())
    for (const key of tabs.keys) {
      const path = fileOf(key);
      if (!path || files.has(path) || !isWithin(root, path)) continue;
      files.add(path);
      let dir = dirname(path);
      while (!samePath(dir, root) && isWithin(root, dir) && !folders.has(dir)) {
        folders.add(dir);
        dir = dirname(dir);
      }
    }
  return files.size === 0 ? NO_OPEN_TILES : { files, folders };
}
