// SPDX-License-Identifier: MIT
import { useEffect, useSyncExternalStore } from "react";

import {
  useInboxSessionsStore,
  useWatchInboxSessions,
} from "@/features/inbox/hooks/use-inbox-sessions";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { onOwnerMapChange, ownerMapVersion } from "@/shared/windows/owner-map";

import {
  useForegroundLayouts,
  useForegroundLayoutsByRail,
  useStateLoaded,
  useTerminalLayout,
} from "../lib/cli-workspace/store/terminal-selectors";
import { startAgentTabRestore } from "../lib/agent-tab-restore";
import { feedTileKeysFromOwnerMap, reconcileTiledTerminals } from "../lib/tile-terminals";

/** While tiles are on: returns every tiled terminal no tile holds to its tray, on the layout's
 *  first read and after every change to the layout, a tree, the cell tabs, the session list or
 *  the owner map, whose satellite tile keys count as held. At its first mount, brings back the
 *  agent tabs that ended with the last run (`startAgentTabRestore`). */
export function useTiledTerminalReconcile(): void {
  useWatchInboxSessions();
  const rows = useInboxSessionsStore((s) => s.sessions);
  const layout = useTerminalLayout();
  const loaded = useStateLoaded();
  const trees = useForegroundLayouts();
  const rails = useForegroundLayoutsByRail();
  const cells = useTileCellTabs((s) => s.byTeam);
  const owners = useSyncExternalStore(onOwnerMapChange, ownerMapVersion);
  // Before the reconcile below, so its first run already counts the satellites' keys.
  useEffect(() => feedTileKeysFromOwnerMap(), []);
  // Agent tabs that ended with the last run come back, their conversations resumed.
  useEffect(() => startAgentTabRestore(), []);
  useEffect(() => {
    reconcileTiledTerminals(rows);
  }, [rows, layout.byKey, layout.hydrated, layout.tiles, loaded, trees, rails, cells, owners]);
}
