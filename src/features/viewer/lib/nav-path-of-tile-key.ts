// SPDX-License-Identifier: MIT
import { storyFilePathFromTree } from "@/shared/lib/pipeline-graph/resolve-story-file-path";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { useTeamSurfaceStore } from "./team-surface-store";
import { readTileDocFile } from "./tile-doc-file";

/** The file a tile tab stands for in `teamKey`'s nav: a file's or an outside path's own path (the
 *  private file while a tile shows it), a story page's story file; null for any other tab (an
 *  agent, a shell, notes, the inbox, a page) and for a story the team's tree doesn't list. */
export function navPathOfTileKey(key: string, teamKey: string): string | null {
  const ref = tileRefOfKey(key);
  if (ref?.kind === "file" || ref?.kind === "path") return readTileDocFile(key)?.filePath ?? null;
  if (ref?.kind !== "story") return null;
  const tree = useTeamSurfaceStore.getState().trees[teamKey];
  return tree ? storyFilePathFromTree(tree, ref.storyId) : null;
}
