// SPDX-License-Identifier: MIT
/**
 * A tile scope: one tree of tiles a tile host draws and the tile keys act on. Its id is the one
 * thing a host, the seam and a slot pass around, and `resolveScope` is the one place an id is
 * read. A team key is a scope id: the team's foreground, its active rail's when a rail is active,
 * which is what the primary area draws. A workspace key (a team key, the separator, a workspace
 * form) is a workspace's own tree, which the slot area showing that workspace draws.
 *
 * It sits beside the seam rather than in the tiling kit, which reads no team and no store.
 */
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { isWorkspaceKey, parseWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";
import type { LayoutTarget } from "@/shared/stores/layout-store-client";
import { activeRailKey, foregroundTarget, type ViewerState } from "@/shared/stores/viewer-store";
import { cellHoldingTab } from "@/shared/stores/tile-cell-tabs";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { openTab, tabsOf, withCell, type CellTabsMap } from "@/shared/tiling/tile-tabs";

/** A scope's id: a team key, or a workspace key. A plain string, so every caller that passes a
 *  team key today passes a scope id. */
export type TileScopeId = string;

export interface TileScope {
  id: TileScopeId;
  kind: "team" | "workspace";
  teamKey: string;
  /** The team's active rail for a team scope (null in flat mode); null for a workspace. */
  railKey: string | null;
  /** The workspace a workspace scope draws; null for a team. */
  workspaceId: string | null;
}

/** The state a scope is read from. */
export type ScopeState = Pick<ViewerState, "workspaces"> & Parameters<typeof activeRailKey>[0];

let focusedAreaScope: () => TileScopeId | null = () => null;

/** Sets how the scope of the slot area holding focus is read: the area registry's, once an area
 *  registers. The seam keeps the tiling code from knowing about areas. */
export function setFocusedAreaScopeReader(read: () => TileScopeId | null): void {
  focusedAreaScope = read;
}

/** The scope the tile keys act on by default: the tree of the slot area focus is in, or was last
 *  in while it is outside every stop (the command palette, a menu), else the active team's
 *  foreground (the primary area, or no area focused). */
export function focusedScopeId(): TileScopeId {
  return focusedAreaScope() ?? getActiveTeamKey();
}

/** Whether `id` names a workspace's own tree rather than a team's foreground. */
export function isWorkspaceScopeId(id: TileScopeId): boolean {
  return isWorkspaceKey(id);
}

/** The scope `id` names, or null for an id that names none: empty, or a workspace key whose team
 *  holds no such workspace. */
export function resolveScope(state: ScopeState, id: TileScopeId): TileScope | null {
  if (!id) return null;
  if (!isWorkspaceScopeId(id)) {
    return { id, kind: "team", teamKey: id, railKey: activeRailKey(state, id), workspaceId: null };
  }
  const parsed = parseWorkspaceKey(id);
  if (!parsed) return null;
  const ws = (state.workspaces[parsed.teamKey] ?? []).find(
    (w) => workspaceKey(parsed.teamKey, w) === id,
  );
  if (!ws) return null;
  return { id, kind: "workspace", teamKey: parsed.teamKey, railKey: null, workspaceId: ws.id };
}

/** The team a scope id belongs to: the id itself for a team, the key's team for a workspace. */
export function teamOfScope(id: TileScopeId): string {
  return isWorkspaceScopeId(id) ? (parseWorkspaceKey(id)?.teamKey ?? "") : id;
}

/** The scope of `teamKey`'s tiles whose tree holds tile cell `cell`: the own tree of a workspace
 *  a slot area shows, else the team's foreground. */
export function scopeHoldingCell(
  state: Pick<ViewerState, "workspaceTileLayout">,
  teamKey: string,
  cell: string,
): TileScopeId {
  for (const [key, tree] of Object.entries(state.workspaceTileLayout)) {
    if (teamOfScope(key) === teamKey && leafWorkspaceIds(tree).includes(cell)) return key;
  }
  return teamKey;
}

/** The group file a scope's tree is saved to: a team's foreground's, on its rail, or a
 *  workspace's own (`wt-`). */
export function targetOfScope(state: ViewerState, id: TileScopeId): LayoutTarget {
  if (isWorkspaceScopeId(id)) return { kind: "workspace", workspaceKey: id };
  return foregroundTarget(state, id);
}

/**
 * `cells` with workspace `workspaceId`'s tree `tree` folded into the workspace's own cell, as it
 * leaves its slot area: every tab of every other tile of the tree, in tree order, becomes a tab
 * of the workspace's cell, after its own, not shown; those tiles' cells go. A key `held` names (a
 * tile the foreground or another tree shows) or another cell holds is not added twice, and one
 * `keep` refuses is left out (a terminal, which its session brings back). A tab the workspace's
 * cell has no room for (it holds `TABS_MAX`) closes, and `dropped` hears which, so the person is
 * told.
 */
export function flattenedCells(
  cells: CellTabsMap,
  tree: MosaicNode | null,
  workspaceId: string,
  held: ReadonlySet<string>,
  keep: (key: string) => boolean = () => true,
  dropped: (keys: string[]) => void = () => {},
): CellTabsMap {
  const leaves = leafWorkspaceIds(tree).filter((id) => id !== workspaceId);
  const folded = new Set([workspaceId, ...leaves]);
  let next = cells;
  const closed: string[] = [];
  for (const cell of leaves) {
    for (const key of tabsOf(cells, cell).keys) {
      if (key === workspaceId || held.has(key) || !keep(key)) continue;
      if (tabsOf(next, workspaceId).keys.includes(key)) continue;
      if (cellHoldingTab(next, key, (other) => !folded.has(other)) !== null) continue;
      next = openTab(next, workspaceId, key, { index: Number.MAX_SAFE_INTEGER, activate: false });
      if (!tabsOf(next, workspaceId).keys.includes(key)) closed.push(key);
    }
    if (next.has(cell)) next = withCell(next, cell, null);
  }
  if (closed.length > 0) dropped(closed);
  return next;
}

/** The key layout undo and the closed list hold a scope's tree by: a team's foreground, its rail's
 *  when a rail is active; a workspace's own key. */
export function undoKeyOf(state: ScopeState, id: TileScopeId): string {
  if (isWorkspaceScopeId(id)) return `workspace:${id}`;
  const rail = activeRailKey(state, id);
  return rail === null ? `foreground:${id}` : `foreground:${id}:${rail}`;
}
