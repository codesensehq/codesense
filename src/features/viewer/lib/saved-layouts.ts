// SPDX-License-Identifier: MIT
/**
 * The tile layouts the saved state still holds (the old "Save as group…" layouts, saved under
 * `namedGroupsByTeam`), until the migration turns each into a named workspace
 * (`layout-migration.ts`). They are read once at load and written back only while some are left,
 * so a launch whose migration failed keeps them for the next one.
 */
import type { WorkspaceGroup } from "./named-groups";

let byTeam: Record<string, readonly WorkspaceGroup[]> = {};
const listeners = new Set<() => void>();

/** Hands over the layouts the saved state holds, replacing any held before. */
export function loadSavedLayouts(
  layouts: Readonly<Record<string, readonly WorkspaceGroup[]>>,
): void {
  byTeam = Object.fromEntries(Object.entries(layouts).filter(([, list]) => list.length > 0));
  for (const listener of [...listeners]) listener();
}

/** `teamKey`'s layouts still to migrate, in their old order. */
export function savedLayoutsOf(teamKey: string): readonly WorkspaceGroup[] {
  return byTeam[teamKey] ?? [];
}

/** The teams with layouts still to migrate. */
export function savedLayoutTeams(): string[] {
  return Object.keys(byTeam);
}

/** Forgets layout `id` of `teamKey` once it became a workspace; a team left with none goes. */
export function dropSavedLayout(teamKey: string, id: string): void {
  const left = savedLayoutsOf(teamKey).filter((l) => l.id !== id);
  const { [teamKey]: _gone, ...rest } = byTeam;
  byTeam = left.length > 0 ? { ...rest, [teamKey]: left } : rest;
}

/** The layouts to save: the ones not migrated yet. */
export function savedLayoutsToKeep(): Record<string, WorkspaceGroup[]> {
  return Object.fromEntries(Object.entries(byTeam).map(([team, list]) => [team, [...list]]));
}

/** Calls `listener` after each load; returns the unsubscribe. */
export function subscribeSavedLayouts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetSavedLayoutsForTests(): void {
  byTeam = {};
  listeners.clear();
}
