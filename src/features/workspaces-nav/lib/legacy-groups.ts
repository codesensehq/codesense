// SPDX-License-Identifier: MIT
/**
 * The old flat workspace groups as the saved state still had them, held for this launch only:
 * they are no longer saved, so this is the migration's one read of them. A team is read once
 * its key is loaded here, or for every team once the whole saved state was read (a team the
 * saved state has no groups for has none).
 */
import type { MigratingGroup } from "./workspace-group-migration";

let byTeam: Record<string, readonly MigratingGroup[]> = {};
let complete = false;
const listeners = new Set<() => void>();

/** Hands over the groups of the teams in `groups`. With `all`, the saved state was read whole and
 *  replaces what an earlier read (another profile's) left. */
export function loadLegacyGroups(
  groups: Readonly<Record<string, readonly MigratingGroup[]>>,
  all = false,
): void {
  byTeam = all ? { ...groups } : { ...byTeam, ...groups };
  if (all) complete = true;
  for (const listener of [...listeners]) listener();
}

/** `teamKey`'s old groups, or undefined while they were not read yet. */
export function legacyGroupsOf(teamKey: string): readonly MigratingGroup[] | undefined {
  return byTeam[teamKey] ?? (complete ? [] : undefined);
}

/** The teams whose old groups were loaded by key. */
export function legacyGroupTeams(): string[] {
  return Object.keys(byTeam);
}

/** Calls `listener` after each load; returns the unsubscribe. */
export function subscribeLegacyGroups(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetLegacyGroupsForTests(): void {
  byTeam = {};
  complete = false;
  listeners.clear();
}
