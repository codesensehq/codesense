// SPDX-License-Identifier: MIT
/**
 * A file tile's private override, by tile key, with the tiles flag on. A private file that
 * replaces a team file opens as the team path's tile, and its tab notes the private file here,
 * shown: the body reads the private file and the tab shows "Private override". Show team version
 * hides it, so the body reads the team's file, and Show private version shows it again. Opening
 * either file again shows that one. Window-local tab state: it is not in the group file and is
 * not a kit op.
 */
import { useSyncExternalStore } from "react";

export interface PrivateOverride {
  /** The private file. */
  path: string;
  /** Its content folder, the one its links resolve from. */
  contentRoot: string;
  /** Whether the tile shows it, not the team's file. */
  shown: boolean;
}

let overrides: ReadonlyMap<string, PrivateOverride> = new Map();
let shownKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

function write(next: Map<string, PrivateOverride>): void {
  overrides = next;
  shownKeys = new Set([...next].filter(([, o]) => o.shown).map(([key]) => key));
  for (const listener of [...listeners]) listener();
}

/** Notes the private file the tile `key` shows, or forgets it (`null`). */
export function setTilePrivateOverride(key: string, override: PrivateOverride | null): void {
  const next = new Map(overrides);
  if (override) next.set(key, override);
  else next.delete(key);
  write(next);
}

/** Shows the tile `key`'s private file (`true`) or its team's file; nothing without one. */
export function showTilePrivateVersion(key: string, shown: boolean): void {
  const current = overrides.get(key);
  if (!current || current.shown === shown) return;
  write(new Map(overrides).set(key, { ...current, shown }));
}

/** The tile `key`'s private override; null when it has none. */
export function tilePrivateOverrideOf(key: string): PrivateOverride | null {
  return overrides.get(key) ?? null;
}

/** The tile `key`'s private override; a render reading it redraws when it changes. */
export function useTilePrivateOverride(key: string): PrivateOverride | null {
  return useSyncExternalStore(subscribe, () => overrides.get(key) ?? null);
}

/** The tiles showing their private file. */
export function usePrivateShownTiles(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => shownKeys);
}

/** Forgets every tile's private override, so a test starts clean. */
export function resetTilePrivateOverridesForTests(): void {
  write(new Map());
}
