// SPDX-License-Identifier: MIT
/**
 * The tiles' nav fold, per team, in memory only. When the width floor needs the nav's width the
 * team's nav draws collapsed (`navCollapsed || navSolverFolded`), and the stored nav state is
 * never written. Widening ends the fold, and so does any write of the stored state: a person's
 * toggle or collapse makes the nav theirs again. The fold lives here, not in a component, so a
 * remount or a team switch never loses it.
 */
import { useSyncExternalStore } from "react";

const folded = new Set<string>();
const listeners = new Set<() => void>();

export function setNavSolverFold(teamKey: string, fold: boolean) {
  if (folded.has(teamKey) === fold) return;
  if (fold) folded.add(teamKey);
  else folded.delete(teamKey);
  for (const listener of listeners) listener();
}

export function navSolverFolded(teamKey: string): boolean {
  return folded.has(teamKey);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether the tiles' floor holds the team's nav collapsed; false without a team. */
export function useNavSolverFolded(teamKey: string | null): boolean {
  return useSyncExternalStore(subscribe, () => (teamKey ? folded.has(teamKey) : false));
}
