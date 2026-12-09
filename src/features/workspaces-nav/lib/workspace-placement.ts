// SPDX-License-Identifier: MIT
/**
 * The store side of nesting: reads and writes a repo's placements, and runs the one-time move of
 * each team's old workspace groups into parent workspaces. The seams other work calls:
 * `moveWorkspace` for a drag, a drill or an agent's move verb, `useParentMap` for a breadcrumb.
 */
import {
  closeNamedWorkspace,
  createNamedWorkspace,
  namedWorkspaceRows,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { legacyGroupsOf, legacyGroupTeams } from "./legacy-groups";
import {
  applyGroupMigration,
  planGroupMigration,
  repoKeyOf,
  type MigratingGroup,
} from "./workspace-group-migration";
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

/** A closed named workspace, as a migrated group becomes. */
export async function createClosedParent(name: string): Promise<string> {
  const id = createNamedWorkspace({ name, createdBy: "person" });
  closeNamedWorkspace(id);
  return id;
}

/** Each repo's migration run, so runs one after another and each reads what the last left. */
const migrating = new Map<string, Promise<void>>();

/**
 * Turns the old workspace groups of `teamKey`'s repo into parent workspaces: each group becomes a
 * named workspace of the same name, and its members get it as their parent. Runs per team, for
 * the teams of the repo whose groups were read (`legacy-groups`) and that are not flagged yet,
 * and flags each only after that: a team whose groups load later runs when they load. Safe to
 * call again; a flagged team is never run twice.
 */
export function migrateWorkspaceGroups(teamKey: string): Promise<void> {
  const repo = repoKeyOf(teamKey);
  const run = (migrating.get(repo) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => migrateRead(teamKey));
  migrating.set(repo, run);
  void run
    .finally(() => {
      if (migrating.get(repo) === run) migrating.delete(repo);
    })
    .catch(() => undefined);
  return run;
}

async function migrateRead(teamKey: string): Promise<void> {
  const repo = repoKeyOf(teamKey);
  const done = useViewerStore.getState().workspaceParentsMigrated;
  const pending: Record<string, readonly MigratingGroup[]> = {};
  for (const team of new Set([teamKey, ...legacyGroupTeams()])) {
    if (repoKeyOf(team) !== repo || done[team]) continue;
    const groups = legacyGroupsOf(team);
    if (groups) pending[team] = groups;
  }
  const teams = Object.keys(pending);
  if (teams.length === 0) return;
  const steps = planGroupMigration({
    repoKey: repo,
    groupsByTeam: pending,
    parents: parentMapOf(teamKey),
    named: namedWorkspaceRows(),
  });
  await applyGroupMigration(steps, parentMapOf(teamKey), createClosedParent, (parents) =>
    useViewerStore.getState().setWorkspaceParents(repo, parents),
  );
  useViewerStore.getState().markWorkspaceParentsMigrated(teams);
}
