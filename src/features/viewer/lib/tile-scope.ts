// SPDX-License-Identifier: MIT
/**
 * A tile scope: one tree of tiles a tile host draws and the tile keys act on. Its id is the one
 * thing a host, the seam and a slot pass around, and `resolveScope` is the one place an id is
 * read. A team key is a scope id: the team's foreground, its active rail's when a rail is active,
 * which is what every host draws today. A workspace key (a team key, the separator, a workspace
 * form) is a workspace's own tree, which no host draws yet: its three reads below throw or give
 * nothing until one does.
 *
 * It sits beside the seam rather than in the tiling kit, which reads no team and no store.
 */
import {
  WORKSPACE_KEY_SEPARATOR,
  parseWorkspaceKey,
  workspaceKey,
} from "@/shared/lib/workspace-key";
import type { LayoutTarget } from "@/shared/stores/layout-store-client";
import { activeRailKey, foregroundTarget, type ViewerState } from "@/shared/stores/viewer-store";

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

/** Whether `id` names a workspace's own tree rather than a team's foreground. */
export function isWorkspaceScopeId(id: TileScopeId): boolean {
  return id.includes(WORKSPACE_KEY_SEPARATOR);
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

/** The group file a scope's tree is saved to. A workspace's own tree has none yet. */
export function targetOfScope(state: ViewerState, id: TileScopeId): LayoutTarget {
  if (isWorkspaceScopeId(id)) throw new Error("a workspace scope has no tree to save yet");
  return foregroundTarget(state, id);
}

/** The key layout undo and the closed list hold a scope's tree by: a team's foreground, its rail's
 *  when a rail is active; a workspace's own key. */
export function undoKeyOf(state: ScopeState, id: TileScopeId): string {
  if (isWorkspaceScopeId(id)) return `workspace:${id}`;
  const rail = activeRailKey(state, id);
  return rail === null ? `foreground:${id}` : `foreground:${id}:${rail}`;
}
