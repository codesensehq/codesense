// SPDX-License-Identifier: MIT
/**
 * The store side of nesting: reads and writes a repo's placements, and runs the one-time move of
 * the old workspace groups into parent workspaces. The seams other work calls: `moveWorkspace`
 * for a drag, a drill or an agent's move verb, `useParentMap` for a breadcrumb.
 */
import {
  closeNamedWorkspace,
  createNamedWorkspace,
  namedWorkspaceRows,
  saveNamedWorkspace,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { applyGroupMigration, planGroupMigration, repoKeyOf } from "./workspace-group-migration";
import {
  NO_PARENTS,
  removeWorkspace,
  setParent,
  type ParentMap,
  type PlacementResult,
} from "./workspace-parents";

/** The placements of `teamKey`'s context repo; every team in the repo shares them. */
export function useParentMap(teamKey: string): ParentMap {
  const repo = repoKeyOf(teamKey);
  return useViewerStore((s) => s.workspaceParentsByRepo[repo]) ?? NO_PARENTS;
}

/** The placements of `teamKey`'s repo, outside React. */
export function parentMapOf(teamKey: string): ParentMap {
  return useViewerStore.getState().workspaceParentsByRepo[repoKeyOf(teamKey)] ?? NO_PARENTS;
}

/** Every workspace id a move may name: the named ones and the open ones of the repo's teams. */
function knownIds(repo: string): Set<string> {
  const ids = new Set(namedWorkspaceRows().map((n) => n.id));
  const { workspaces } = useViewerStore.getState();
  for (const [teamKey, list] of Object.entries(workspaces))
    if (repoKeyOf(teamKey) === repo) for (const ws of list) ids.add(ws.id);
  return ids;
}

/**
 * Puts workspace `id` under `parentId`, or at the top level with null. Refuses a move into itself
 * or into its own descendants, and unknown ids, with a reason. Nothing about the workspace's
 * tiles, agents or worktree changes.
 */
export function moveWorkspace(
  teamKey: string,
  id: string,
  parentId: string | null,
): PlacementResult {
  const repo = repoKeyOf(teamKey);
  const result = setParent(parentMapOf(teamKey), id, parentId, knownIds(repo));
  if (result.ok) useViewerStore.getState().setWorkspaceParents(repo, result.parents);
  return result;
}

/**
 * Applies several placements at once: each `{id, parentId}` in turn on a working copy, then one
 * write. The first refusal returns its reason and changes nothing.
 */
export function applyPlacements(
  teamKey: string,
  edits: ReadonlyArray<{ id: string; parentId: string | null }>,
): PlacementResult {
  const repo = repoKeyOf(teamKey);
  const known = knownIds(repo);
  let parents = parentMapOf(teamKey);
  for (const { id, parentId } of edits) {
    const result = setParent(parents, id, parentId, known);
    if (!result.ok) return result;
    parents = result.parents;
  }
  useViewerStore.getState().setWorkspaceParents(repo, parents);
  return { ok: true, parents };
}

/** Takes `id` out of the tree when it is removed or forgotten: its children move up to its
 *  parent's place, and none is deleted. */
export function removeFromTree(teamKey: string, id: string): void {
  const repo = repoKeyOf(teamKey);
  const parents = parentMapOf(teamKey);
  const next = removeWorkspace(parents, id);
  if (next !== parents) useViewerStore.getState().setWorkspaceParents(repo, next);
}

/** A saved, closed named workspace, as a migrated group becomes. */
export async function createClosedParent(name: string): Promise<string> {
  const id = createNamedWorkspace({ name, createdBy: "person" });
  await saveNamedWorkspace(id);
  await closeNamedWorkspace(id, { interactive: false });
  return id;
}

const migrating = new Set<string>();

/**
 * Turns `teamKey`'s repo's workspace groups into parent workspaces, once: each group becomes a
 * named workspace of the same name, and its members get it as their parent. The groups' data is
 * left as it is. Safe to call again; it does nothing once the repo is flagged.
 */
export async function migrateWorkspaceGroups(teamKey: string): Promise<void> {
  const repo = repoKeyOf(teamKey);
  const store = useViewerStore.getState();
  if (store.workspaceParentsMigrated[repo] || migrating.has(repo)) return;
  migrating.add(repo);
  try {
    const steps = planGroupMigration({
      repoKey: repo,
      groupsByTeam: store.customGroupsByTeam,
      parents: parentMapOf(teamKey),
      named: namedWorkspaceRows(),
    });
    await applyGroupMigration(steps, parentMapOf(teamKey), createClosedParent, (parents) =>
      useViewerStore.getState().setWorkspaceParents(repo, parents),
    );
    useViewerStore.getState().markWorkspaceParentsMigrated(repo);
  } finally {
    migrating.delete(repo);
  }
}
