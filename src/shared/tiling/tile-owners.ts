// SPDX-License-Identifier: MIT
/**
 * Which window holds each tile's live body, by tile key: the label of the window that shows it,
 * for a tile live in a window other than this one. A tile key that isn't in the map is live here,
 * or nowhere. The map is liveness only; which group file holds a tile is the store's.
 *
 * The tile host reads it through {@link TILE_OWNER_GATE}: it mounts no body for a tile another
 * window holds, and draws the "Showing in window" surface over its skeleton instead.
 *
 * A stand-in: the window registry's owner map holds viewer tabs, not tile bodies, and its change
 * names no keys, so the gate keeps this map until the registry's `ownerOfBody` replaces it; move
 * the gate onto `ownerOfBody` then and delete this file. Nothing on main fills it yet; the mock
 * fills it for the two-window e2e.
 */

import { useSyncExternalStore } from "react";

import type { TileOwnerGate } from "./tile-host";

let owners: ReadonlyMap<string, string> = new Map();
const listeners = new Set<(keys: readonly string[]) => void>();

/** Replaces the map with `next` (tile key → label of the window holding its live body), and
 *  names the keys whose owner changed to every listener. */
export function setTileOwners(next: Record<string, string>): void {
  const before = owners;
  owners = new Map(Object.entries(next));
  const keys = new Set([...before.keys(), ...owners.keys()]);
  const changed = [...keys].filter((key) => before.get(key) !== owners.get(key));
  if (changed.length === 0) return;
  for (const listener of listeners) listener(changed);
}

/** The label of the window holding `tileKey`'s live body, or null when no other window does. */
function ownerOfTile(tileKey: string): string | null {
  return owners.get(tileKey) ?? null;
}

function subscribe(listener: (keys: readonly string[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** {@link ownerOfTile}, kept current. */
export function useTileOwner(tileKey: string): string | null {
  return useSyncExternalStore(subscribe, () => ownerOfTile(tileKey));
}

/** The tile host's owner gate: this window mounts a tile's live body unless another holds it. */
export const TILE_OWNER_GATE: TileOwnerGate = {
  owns: (key) => ownerOfTile(key) === null,
  subscribe,
};
