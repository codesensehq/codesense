// SPDX-License-Identifier: MIT
/**
 * A workspace or group file's side of an open in a new window (`hand-off.ts`, `window_open`).
 * The registry checked every tile of the file before the open; an edit begun since is caught
 * here: any tile of that file, shown or not, with an unsaved edit in this window, or a terminal
 * still attaching, keeps the file here (`dirty`). A window that shows another file lets it go at once.
 *
 * On commit `main` leaves the group, so it shows the view the group's switch left. A satellite
 * does nothing: its slice shows no file now and its shell asks for its Home.
 */
import { customGroupId } from "@/features/viewer/lib/workspace-groups";
import { logger } from "@/shared/lib/logger";
import { layoutFileRef } from "@/shared/stores/layout-store-client";
import {
  activeRailKey,
  selectForegroundTileRoot,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import type { SavedNode } from "@/shared/tiling/group-file.generated";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { groupRead, type GroupFileRef } from "@/tauri/commands";

import type { LayoutHandOff } from "./hand-off";
import { tileBusy } from "./hand-off-tile";
import type { ItemKey } from "./item-key";

interface Shown {
  teamKey: string;
  railKey: string | null;
  file: GroupFileRef;
}

/** The team whose foreground shows the file `key`, with its rail; null when none does. */
async function showing(key: ItemKey): Promise<Shown | null> {
  const s = useViewerStore.getState();
  for (const teamKey of Object.keys(s.workspaces)) {
    const railKey = activeRailKey(s, teamKey);
    const { org, file } = await layoutFileRef({ kind: "foreground", teamKey, railKey });
    if (org === key.team && file.id === key.id) return { teamKey, railKey, file };
  }
  return null;
}

/** The tile keys of a saved tree, as the Rust up-front check reads them: a cell's tabs, or its
 *  own id when it has none. */
function savedTiles(node: SavedNode | null): string[] {
  if (node === null) return [];
  if (node.kind === "split") return node.children.flatMap(savedTiles);
  return node.tabs?.length ? node.tabs : [node.id];
}

/** Every tile of the file `shown`: the saved file's cells, tabs behind the front one included,
 *  and the tiles the foreground shows (a read that fails leaves just those). */
async function fileTiles(key: ItemKey, shown: Shown): Promise<string[]> {
  const root = selectForegroundTileRoot(useViewerStore.getState(), shown.teamKey);
  const tiles = new Set(leafWorkspaceIds(root));
  try {
    for (const tile of savedTiles((await groupRead(key.team, shown.file))?.tree ?? null)) {
      tiles.add(tile);
    }
  } catch (error) {
    logger.warn("windows", `the file's tiles were not read: ${String(error)}`);
  }
  return [...tiles];
}

/** `leave` runs on commit with the team and the group that left, when one did. */
export function layoutHandOff(leave?: (teamKey: string, groupId: string) => void): LayoutHandOff {
  let shown: Shown | null = null;
  return {
    async letGo(key) {
      shown = await showing(key);
      if (shown === null) return true;
      return (await fileTiles(key, shown)).some(tileBusy) ? "dirty" : true;
    },
    committed() {
      const left = shown;
      shown = null;
      if (left === null || left.railKey === null || !leave) return;
      const groupId = customGroupId(left.railKey);
      if (groupId !== null) leave(left.teamKey, groupId);
    },
  };
}
