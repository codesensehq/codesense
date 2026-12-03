// SPDX-License-Identifier: MIT
/**
 * A workspace or group file's side of an open in a new window (`hand-off.ts`, `window_open`).
 * The registry checked every tile of the file before the open; an edit begun since is caught
 * here: a tile this window shows of that file with an unsaved edit, or a terminal still
 * attaching, keeps the file here (`dirty`). A window that shows another file lets it go at once.
 *
 * On commit `main` leaves the group, so it shows the view the group's switch left. A satellite
 * does nothing: its slice shows no file now and its shell asks for its Home.
 */
import { customGroupId } from "@/features/viewer/lib/workspace-groups";
import { layoutFileRef } from "@/shared/stores/layout-store-client";
import {
  activeRailKey,
  selectForegroundTileRoot,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

import type { LayoutHandOff } from "./hand-off";
import { tileBusy } from "./hand-off-tile";
import type { ItemKey } from "./item-key";

/** The team whose foreground shows the file `key`, with its rail; null when none does. */
async function showing(key: ItemKey): Promise<{ teamKey: string; railKey: string | null } | null> {
  const s = useViewerStore.getState();
  for (const teamKey of Object.keys(s.workspaces)) {
    const railKey = activeRailKey(s, teamKey);
    const { org, file } = await layoutFileRef({ kind: "foreground", teamKey, railKey });
    if (org === key.team && file.id === key.id) return { teamKey, railKey };
  }
  return null;
}

/** `leave` runs on commit with the team and the group that left, when one did. */
export function layoutHandOff(
  leave?: (teamKey: string, groupId: string) => void,
): LayoutHandOff {
  let shown: { teamKey: string; railKey: string | null } | null = null;
  return {
    async letGo(key) {
      shown = await showing(key);
      if (shown === null) return true;
      const root = selectForegroundTileRoot(useViewerStore.getState(), shown.teamKey);
      return leafWorkspaceIds(root).some(tileBusy) ? "dirty" : true;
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
