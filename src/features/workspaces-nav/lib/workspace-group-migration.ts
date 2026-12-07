// SPDX-License-Identifier: MIT
/**
 * Turns the old flat workspace groups into parent workspaces, once per context repo: each group
 * becomes a named workspace with the group's name, and the group's members get it as their
 * parent. The groups' own data stays where it is, so the change can be rolled back; the list
 * just stops drawing group sections. The ⌃⌘N layouts (`namedGroupsByTeam`) are not groups in
 * this sense and are never touched.
 */
import { parseTeamKey } from "@/shared/lib/parse-team-key";

import { parentOf, type ParentMap } from "./workspace-parents";

/** The part of a workspace group the migration reads. */
export interface MigratingGroup {
  id: string;
  name: string;
  workspaceIds: readonly string[];
}

/** One group's step: make (or reuse) a workspace called `name` and put `memberIds` under it. */
export interface MigrationStep {
  teamKey: string;
  groupId: string;
  name: string;
  /** The members that still have no parent. */
  memberIds: string[];
  /** A workspace already made for this group by an earlier, interrupted run. */
  reuseId?: string;
}

/** The context repo a team key belongs to: its org part, so every team in a repo shares a tree. */
export function repoKeyOf(teamKey: string): string {
  return parseTeamKey(teamKey).orgSlug;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The steps that move `repoKey`'s groups into the tree. A group's name that another team's group
 * in the repo already took becomes "‹name› (‹team›)". A member placed under an earlier group
 * stays there, and one that already has a parent is left where the person put it. Running it
 * again after a finished run gives no steps.
 */
export function planGroupMigration(input: {
  repoKey: string;
  groupsByTeam: Readonly<Record<string, readonly MigratingGroup[]>>;
  parents: ParentMap;
  named: readonly { id: string; name: string }[];
}): MigrationStep[] {
  const { repoKey, groupsByTeam, parents, named } = input;
  const steps: MigrationStep[] = [];
  const taken: string[] = [];
  const claimed = new Set<string>();
  const teams = Object.keys(groupsByTeam)
    .filter((teamKey) => repoKeyOf(teamKey) === repoKey)
    .sort();
  for (const teamKey of teams) {
    const teamName = parseTeamKey(teamKey).teamName ?? teamKey;
    for (const group of groupsByTeam[teamKey] ?? []) {
      let name = group.name.trim();
      if (!name) continue;
      if (taken.some((t) => same(t, name))) name = `${name} (${teamName})`;
      for (let n = 2; taken.some((t) => same(t, name)); n += 1)
        name = `${group.name.trim()} (${teamName}) ${n}`;
      taken.push(name);
      const members = group.workspaceIds.filter(
        (id) => !claimed.has(id) && parentOf(parents, id) === undefined,
      );
      for (const id of group.workspaceIds) claimed.add(id);
      if (members.length === 0) continue;
      // A parent an interrupted run already made: the named workspace of that name that already
      // holds one of the group's members.
      const reuse = named.find(
        (n) => same(n.name, name) && group.workspaceIds.some((id) => parents[id] === n.id),
      );
      steps.push({
        teamKey,
        groupId: group.id,
        name,
        memberIds: members,
        ...(reuse ? { reuseId: reuse.id } : {}),
      });
    }
  }
  return steps;
}

/**
 * Carries the steps out: `createParent` makes a named workspace and returns its id, and each step's
 * members are placed under it. Returns the new map. A step that fails stops the run with what was
 * done so far in `parents`, so a later run picks up from there.
 */
export async function applyGroupMigration(
  steps: readonly MigrationStep[],
  parents: ParentMap,
  createParent: (name: string) => Promise<string>,
  onProgress?: (parents: ParentMap) => void,
): Promise<ParentMap> {
  let out = parents;
  for (const step of steps) {
    const parentId = step.reuseId ?? (await createParent(step.name));
    const next: Record<string, string> = { ...out };
    for (const id of step.memberIds) if (id !== parentId) next[id] = parentId;
    out = next;
    onProgress?.(out);
  }
  return out;
}
