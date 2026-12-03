// SPDX-License-Identifier: MIT
/**
 * Which file tiles show their Changes (the file against its baseline) instead of the file, by
 * tile key, with the tiles flag on, and the repo each reads its baseline from. Opening a changed
 * file from the nav's Changes filter turns it on, as `openChangeTab` does for a viewer tab.
 * Window-local state: it is not in the group file and is not a kit op.
 */
import { useSyncExternalStore } from "react";

const changes = new Map<string, string>();
const listeners = new Set<() => void>();

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Shows the file tile `key` as its Changes, read from the repo at `navRepoPath`. */
export function setTileFileChange(key: string, navRepoPath: string): void {
  if (changes.get(key) === navRepoPath) return;
  changes.set(key, navRepoPath);
  for (const listener of [...listeners]) listener();
}

/** The repo the file tile `key` reads its Changes from, or null while it shows the file. A render
 *  reading it redraws when that changes. */
export function useTileFileChange(key: string): string | null {
  return useSyncExternalStore(subscribe, () => changes.get(key) ?? null);
}

/** Forgets every tile's Changes, so a test starts clean. */
export function resetTileFileChangeForTests(): void {
  changes.clear();
  for (const listener of [...listeners]) listener();
}
