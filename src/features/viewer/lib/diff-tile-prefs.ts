// SPDX-License-Identifier: MIT
/**
 * A diff tile's view choices, by its tile key: the body reads them and its ⋯ sets them. They live
 * outside the body so the bar's menu and the body share them without a store of their own, and a
 * tile that is hidden and shown again keeps them.
 */
import { useSyncExternalStore } from "react";

export interface DiffTilePrefs {
  /** One column (true, the default) or side by side. */
  inline: boolean;
  wrap: boolean;
  /** Counts the Refresh asks; the body reads again on each. */
  refresh: number;
}

const DEFAULTS: DiffTilePrefs = { inline: true, wrap: false, refresh: 0 };

const prefs = new Map<string, DiffTilePrefs>();
const listeners = new Set<() => void>();

export function diffTilePrefsOf(tileKey: string): DiffTilePrefs {
  return prefs.get(tileKey) ?? DEFAULTS;
}

export function setDiffTilePrefs(tileKey: string, patch: Partial<DiffTilePrefs>): void {
  prefs.set(tileKey, { ...diffTilePrefsOf(tileKey), ...patch });
  for (const listener of listeners) listener();
}

/** Asks the diff tile `tileKey` to read its changes again. */
export function refreshDiffTile(tileKey: string): void {
  setDiffTilePrefs(tileKey, { refresh: diffTilePrefsOf(tileKey).refresh + 1 });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDiffTilePrefs(tileKey: string): DiffTilePrefs {
  return useSyncExternalStore(subscribe, () => diffTilePrefsOf(tileKey));
}
