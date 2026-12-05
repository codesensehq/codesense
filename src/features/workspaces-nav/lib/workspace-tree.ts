// SPDX-License-Identifier: MIT
/**
 * The Workspaces list's tree under a workspace: its tile groups, and each group's tiles. An open
 * workspace reads its live tiles; a closed one reads the tabs its record saved. A group of one
 * tile is still a group.
 */
import { useMemo } from "react";

import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { minimizedGroupsOf, tileGroupsOf } from "@/features/viewer/lib/tile-key-actions";
import { workspaceScopeOf } from "@/features/shell/slots/slot-areas";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import type { NamedWorkspaceTabs } from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tabsOf } from "@/shared/tiling/tile-tabs";

export interface TileNode {
  key: string;
  name: string;
}

export interface GroupNode {
  /** The group's cell, which `focusTileCell` takes; empty for a closed workspace's. */
  id: string;
  name: string;
  minimized: boolean;
  tiles: TileNode[];
  /** The tile the group shows. */
  active?: string;
}

const tileOf = (key: string): TileNode => ({ key, name: tabFaceOfKey(key).name });

/** The one group a closed workspace's saved tabs make. */
export function groupsOfSavedTabs(
  tabs: { keys: readonly string[]; active?: string } | undefined,
  name = "Tiles",
): GroupNode[] {
  return tabs && tabs.keys.length > 0
    ? [{ id: "", name, minimized: false, tiles: tabs.keys.map(tileOf), active: tabs.active }]
    : [];
}

/** Every name a search can match in `groups`: the groups' and the tiles'. */
export function namesOfGroups(groups: readonly GroupNode[]): string[] {
  return groups.flatMap((g) => [g.name, ...g.tiles.map((t) => t.name)]);
}

/** The tile groups of every row, by workspace id. */
export function useWorkspaceTrees(
  teamKey: string,
  rows: readonly { id: string; name: string; open: boolean; tabs?: NamedWorkspaceTabs }[],
): ReadonlyMap<string, GroupNode[]> {
  const byTeam = useTileCellTabs((s) => s.byTeam);
  const layouts = useViewerStore((s) => s.workspaceTileLayout);
  const workspaces = useViewerStore((s) => s.workspaces[teamKey]);
  return useMemo(() => {
    void layouts;
    void workspaces;
    const cells = cellsOfTeam(byTeam, teamKey);
    const out = new Map<string, GroupNode[]>();
    for (const row of rows) {
      const scope = row.open ? workspaceScopeOf(teamKey, row.id) : null;
      const live = scope ? tileGroupsOf(scope) : null;
      if (live && live.length > 0) {
        const parked = new Map(minimizedGroupsOf(scope!).map((g) => [g.tileKey, g.tabs]));
        out.set(
          row.id,
          live.map((g) => ({
            id: g.tileId,
            name: g.name,
            minimized: g.minimized,
            active: g.minimized ? undefined : tabsOf(cells, g.tileId).active,
            tiles: (g.minimized ? (parked.get(g.tileId) ?? []) : tabsOf(cells, g.tileId).keys).map(
              tileOf,
            ),
          })),
        );
      } else {
        const own = row.open ? cells.get(row.id) : undefined;
        // An open workspace's own tile is the cell its joined tabs sit in.
        out.set(
          row.id,
          groupsOfSavedTabs(own ?? row.tabs, row.name).map((g) =>
            row.open ? { ...g, id: row.id } : g,
          ),
        );
      }
    }
    return out;
  }, [byTeam, layouts, workspaces, rows, teamKey]);
}
