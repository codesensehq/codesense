// SPDX-License-Identifier: MIT
import { useEffect } from "react";

import {
  useInboxSessionsStore,
  useWatchInboxSessions,
} from "@/features/inbox/hooks/use-inbox-sessions";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { reconcileTiledTerminals } from "../lib/tile-terminals";

/** While tiles are on: returns every tiled terminal no tile holds to its tray, on the layout's
 *  first read and after every change to the layout, a tree, the cell tabs or the session list. */
export function useTiledTerminalReconcile(): void {
  useWatchInboxSessions();
  const rows = useInboxSessionsStore((s) => s.sessions);
  const layout = useViewerStore((s) => s.terminalLayout);
  const loaded = useViewerStore((s) => s.stateLoaded);
  const trees = useViewerStore((s) => s.foregroundLayout);
  const rails = useViewerStore((s) => s.foregroundLayoutByRail);
  const cells = useTileCellTabs((s) => s.cells);
  useEffect(() => {
    reconcileTiledTerminals(rows);
  }, [rows, layout.byKey, layout.hydrated, layout.tiles, loaded, trees, rails, cells]);
}
