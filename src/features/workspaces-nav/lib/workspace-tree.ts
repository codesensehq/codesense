// SPDX-License-Identifier: MIT
/**
 * The Workspaces list's tree under a workspace: its tile groups, and each group's tiles. An open
 * workspace an area shows reads its live tiles; any other reads its own layout file (its group
 * tree and each tile's tabs), and falls back to the tabs its record saved. A group of one tile is
 * still a group. An agent is the tile whose tab is its session; one no group holds gets a group
 * of its own.
 */
import { useMemo } from "react";

import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { agentRowLabel } from "@/features/viewer/lib/agent-row-presentation";
import { minimizedGroupsOf, tileGroupsOf } from "@/features/viewer/lib/tile-key-actions";
import {
  defaultGroupName,
  groupNamesOf,
  groupSeedOf,
} from "@/features/viewer/lib/tile-group-names";
import { workspaceScopeOf } from "@/features/shell/slots/slot-areas";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import type { NamedWorkspaceTabs } from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import type { AgentSessionRow } from "@/tauri/commands";

import { useStoredLayouts, type StoredLayout } from "./stored-layouts";

export interface TileNode {
  key: string;
  name: string;
  /** The agent whose session this tile's tab is. */
  agent?: AgentSessionRow;
}

export interface GroupNode {
  /** The group's cell, which `focusTileCell` takes; empty for a closed workspace's and for an
   *  agent's own group. */
  id: string;
  name: string;
  minimized: boolean;
  tiles: TileNode[];
  /** The tile the group shows. */
  active?: string;
}

/** Whether a workspace's groups are known: read, being read, or unreadable. */
export type TreeLayout = "ready" | "loading" | "error";

export interface WorkspaceTree {
  groups: GroupNode[];
  layout: TreeLayout;
  /** The key of the group file this tree is read from, when it is not a live one. */
  fileKey?: string;
}

export interface TreeRow {
  id: string;
  name: string;
  open: boolean;
  tabs?: NamedWorkspaceTabs;
  kind?: string;
  storyId?: string;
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

/**
 * `groups` with each agent in the tile of its session. An agent no group holds is a tile in a
 * group of its own, named as a group nobody named is.
 */
export function placeAgentsInGroups(
  groups: readonly GroupNode[],
  agents: readonly AgentSessionRow[],
): GroupNode[] {
  const bySession = new Map<string, AgentSessionRow>();
  for (const agent of agents) if (agent.sessionId) bySession.set(agent.sessionId, agent);
  const placed = new Set<string>();
  const out = groups.map((group) => ({
    ...group,
    tiles: group.tiles.map((tile) => {
      const agent = bySession.get(tile.key);
      if (!agent) return tile;
      placed.add(tile.key);
      return { ...tile, name: agentRowLabel(agent), agent };
    }),
  }));
  const taken = new Set(out.map((group) => group.name));
  for (const agent of agents) {
    if (agent.sessionId && placed.has(agent.sessionId)) continue;
    const seed = agent.sessionId ?? agent.handle;
    const name = defaultGroupName(seed, taken);
    taken.add(name);
    out.push({
      id: "",
      name,
      minimized: false,
      tiles: [{ key: seed, name: agentRowLabel(agent), agent }],
      active: seed,
    });
  }
  return out;
}

const NOT_READ: StoredLayout = { status: "loading" };

/** The key a workspace's own group file is read by. */
function layoutKeyOf(
  teamKey: string,
  row: TreeRow,
  known: readonly { id: string; kind?: string; storyId?: string }[] | undefined,
): string {
  const ws = known?.find((w) => w.id === row.id);
  return workspaceKey(
    teamKey,
    ws ?? { id: row.id, kind: row.kind === "story" ? "story" : undefined, storyId: row.storyId },
  );
}

/** The tile groups of every row, by workspace id, and whether they are known. */
export function useWorkspaceTrees(
  teamKey: string,
  rows: readonly TreeRow[],
): ReadonlyMap<string, WorkspaceTree> {
  const byTeam = useTileCellTabs((s) => s.byTeam);
  const layouts = useViewerStore((s) => s.workspaceTileLayout);
  const workspaces = useViewerStore((s) => s.workspaces[teamKey]);
  const stored = useStoredLayouts((s) => s.byKey);
  return useMemo(() => {
    void layouts;
    const cells = cellsOfTeam(byTeam, teamKey);
    const out = new Map<string, WorkspaceTree>();
    for (const row of rows) {
      const scope = row.open ? workspaceScopeOf(teamKey, row.id) : null;
      const live = scope ? tileGroupsOf(scope) : null;
      // An open workspace's own tile is the cell its joined tabs sit in.
      const own = (): GroupNode[] => {
        const held = row.open ? cells.get(row.id) : undefined;
        return groupsOfSavedTabs(held ?? row.tabs, row.name).map((g) =>
          row.open ? { ...g, id: row.id } : g,
        );
      };
      if (live && live.length > 0) {
        const parked = new Map(minimizedGroupsOf(scope!).map((g) => [g.tileKey, g.tabs]));
        const groups = live.map((g) => ({
          id: g.tileId,
          name: g.name,
          minimized: g.minimized,
          active: g.minimized ? undefined : tabsOf(cells, g.tileId).active,
          tiles: (g.minimized ? (parked.get(g.tileId) ?? []) : tabsOf(cells, g.tileId).keys).map(
            tileOf,
          ),
        }));
        out.set(row.id, { groups: [...groups, ...own()], layout: "ready" });
        continue;
      }
      const fileKey = layoutKeyOf(teamKey, row, workspaces);
      const read = stored[fileKey] ?? NOT_READ;
      const fallback = own();
      if (read.status !== "ready" || !read.tree) {
        // Not read, unreadable or empty: what the record saved shows, if it saved any.
        const layout: TreeLayout =
          fallback.length > 0 || read.status === "ready" ? "ready" : read.status;
        out.set(row.id, { groups: fallback, layout, fileKey });
        continue;
      }
      const leaves = leafWorkspaceIds(read.tree);
      const cellLeaves = leaves.filter((leaf) => leaf !== row.id);
      const parkedNames = read.minimized.flatMap((g) => (g.name ? [g.name] : []));
      const keysOf = (leaf: string) => {
        const held = cells.get(leaf);
        if (held && held.keys.length > 0) return { keys: held.keys, active: held.active };
        const saved = read.tabs.get(leaf);
        return saved && saved.tabs.length > 0
          ? { keys: saved.tabs, active: saved.active }
          : { keys: [leaf], active: leaf };
      };
      const names = groupNamesOf(
        fileKey,
        cellLeaves,
        parkedNames,
        undefined,
        (leaf) => keysOf(leaf).keys,
      );
      const groups: GroupNode[] = cellLeaves.map((leaf) => {
        const { keys, active } = keysOf(leaf);
        return {
          id: row.open ? leaf : "",
          name: names.get(leaf) ?? leaf,
          minimized: false,
          active,
          tiles: keys.map(tileOf),
        };
      });
      const taken = new Set([...names.values(), ...parkedNames]);
      for (const g of read.minimized) {
        const name = g.name || defaultGroupName(groupSeedOf(g.tileKey, g.tabs), taken);
        taken.add(name);
        groups.push({
          id: row.open ? g.tileKey : "",
          name,
          minimized: true,
          tiles: g.tabs.map(tileOf),
        });
      }
      // The workspace's own tile, when it holds tabs beyond itself.
      const ownTabs = keysOf(row.id);
      const ownGroup =
        fallback[0] ?? (ownTabs.keys.length > 1 ? ownTiles(row, ownTabs) : undefined);
      if (ownGroup) groups.push(ownGroup);
      out.set(row.id, { groups, layout: "ready", fileKey });
    }
    return out;
  }, [byTeam, layouts, workspaces, rows, teamKey, stored]);
}

function ownTiles(row: TreeRow, tabs: { keys: readonly string[]; active: string }): GroupNode {
  return {
    id: row.open ? row.id : "",
    name: row.name,
    minimized: false,
    active: tabs.active,
    tiles: tabs.keys.map(tileOf),
  };
}
