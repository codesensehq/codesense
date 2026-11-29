// SPDX-License-Identifier: MIT
import { useEffect } from "react";

import {
  useInboxSessionsStore,
  useWatchInboxSessions,
} from "@/features/inbox/hooks/use-inbox-sessions";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

import {
  useForegroundLayouts,
  useForegroundLayoutsByRail,
  useStateLoaded,
  useTerminalLayout,
} from "../lib/cli-workspace/store/terminal-selectors";
import { reconcileTiledTerminals } from "../lib/tile-terminals";

/** While tiles are on: returns every tiled terminal no tile holds to its tray, on the layout's
 *  first read and after every change to the layout, a tree, the cell tabs or the session list. */
export function useTiledTerminalReconcile(): void {
  useWatchInboxSessions();
  const rows = useInboxSessionsStore((s) => s.sessions);
  const layout = useTerminalLayout();
  const loaded = useStateLoaded();
  const trees = useForegroundLayouts();
  const rails = useForegroundLayoutsByRail();
  const cells = useTileCellTabs((s) => s.byTeam);
  useEffect(() => {
    reconcileTiledTerminals(rows);
  }, [rows, layout.byKey, layout.hydrated, layout.tiles, loaded, trees, rails, cells]);
}
