// SPDX-License-Identifier: MIT
/**
 * Which window holds each tile's live body, read from the window registry's owner map
 * (`ownerOfBody`): one tile, one live place. The tile host reads it through
 * {@link TILE_OWNER_GATE}, so this window mounts a tile's body only when it owns it, and draws
 * the "Showing in window ‹n›" surface over the skeleton of a tile another window holds.
 *
 * The map's change names no keys, so the gate keeps the owner it last read for every tile it
 * was asked about, and on each change names the tiles whose owner moved.
 */
import { useSyncExternalStore } from "react";

import { currentWindowLabel } from "@/shared/lib/current-window";
import type { TileOwnerGate } from "@/shared/tiling/tile-host";

import { onOwnerMapChange, ownerOfBody, type BodyFacts } from "./owner-map";
import { tabItemOfTile } from "./tile-tab-item";

/** No bare id has a team yet: the viewer-state mirror has no terminal-tab rows, so a shell
 *  tile's body stays `main`'s. */
const NO_TEAMS: ReadonlyMap<string, string> = new Map();

const FACTS: BodyFacts = { teams: NO_TEAMS, tabOf: tabItemOfTile };

/** The owner last read for each tile asked about. */
const seen = new Map<string, string>();
const listeners = new Set<(keys: readonly string[]) => void>();
let offMap: (() => void) | null = null;

function ownerOf(tile: string): string {
  const owner = ownerOfBody(tile, FACTS);
  seen.set(tile, owner);
  return owner;
}

function onMapChange(): void {
  const changed = [...seen].filter(([tile, before]) => ownerOf(tile) !== before);
  if (changed.length === 0) return;
  const keys = changed.map(([tile]) => tile);
  for (const listener of listeners) listener(keys);
}

function subscribe(listener: (keys: readonly string[]) => void): () => void {
  listeners.add(listener);
  offMap ??= onOwnerMapChange(onMapChange);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    offMap?.();
    offMap = null;
  };
}

/** The label of the window holding `tile`'s live body, or null when this window holds it. */
function tileOwnerElsewhere(tile: string): string | null {
  const owner = ownerOf(tile);
  return owner === currentWindowLabel() ? null : owner;
}

/** {@link tileOwnerElsewhere}, kept current. */
export function useTileOwner(tile: string): string | null {
  return useSyncExternalStore(subscribe, () => tileOwnerElsewhere(tile));
}

/** The tile host's owner gate: `ownerOfBody(key) === thisWindow`. */
export const TILE_OWNER_GATE: TileOwnerGate = {
  owns: (key) => tileOwnerElsewhere(key) === null,
  subscribe,
};

/** Forgets every owner read, for tests. */
export function resetTileOwnersForTests(): void {
  seen.clear();
}
