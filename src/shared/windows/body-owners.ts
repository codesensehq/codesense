// SPDX-License-Identifier: MIT
/**
 * Which window holds each tile's live body, by tile key: the label of the window that shows it,
 * for a tile live in a window other than this one. A tile key that isn't in the map is live here,
 * or nowhere. The map is liveness only; which group file holds a tile is the store's.
 *
 * The tile host reads it through {@link BODY_OWNER_GATE}: it mounts no body for a tile another
 * window holds, and draws the "Showing in window" surface over its skeleton instead.
 *
 * Nothing on main fills it yet: the window registry's owner map holds viewer tabs, not tile
 * bodies, until the body move lands. The mock fills it for the two-window e2e.
 */

import { useSyncExternalStore } from "react";

import type { TileOwnerGate } from "@/shared/tiling/tile-host";

let owners: ReadonlyMap<string, string> = new Map();
const listeners = new Set<(keys: readonly string[]) => void>();

/** Replaces the map with `next` (tile key → label of the window holding its live body), and
 *  names the keys whose owner changed to every listener. */
export function setBodyOwners(next: Record<string, string>): void {
  const before = owners;
  owners = new Map(Object.entries(next));
  const keys = new Set([...before.keys(), ...owners.keys()]);
  const changed = [...keys].filter((key) => before.get(key) !== owners.get(key));
  if (changed.length === 0) return;
  for (const listener of listeners) listener(changed);
}

/** The label of the window holding `tileKey`'s live body, or null when no other window does. */
function ownerOfBody(tileKey: string): string | null {
  return owners.get(tileKey) ?? null;
}

function subscribe(listener: (keys: readonly string[]) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** {@link ownerOfBody}, kept current. */
export function useOwnerOfBody(tileKey: string): string | null {
  return useSyncExternalStore(subscribe, () => ownerOfBody(tileKey));
}

/** The tile host's owner gate: this window mounts a tile's live body unless another holds it. */
export const BODY_OWNER_GATE: TileOwnerGate = {
  owns: (key) => ownerOfBody(key) === null,
  subscribe,
};
