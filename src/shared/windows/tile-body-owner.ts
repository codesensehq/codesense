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
import { useState, useSyncExternalStore } from "react";

import { currentWindowLabel } from "@/shared/lib/current-window";
import {
  terminalTabMirrorRows,
  useViewerStore,
  type TerminalTabMirrorRow,
} from "@/shared/stores/viewer-store";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import type { TileHostHandle, TileOwnerGate } from "@/shared/tiling/tile-host";
import { windowClaimItem, windowClaimWithdraw } from "@/tauri/commands";

import { itemKeyForTile } from "./item-key";
import { onOwnerMapChange, ownerOfBody, type BodyFacts } from "./owner-map";
import { createTileClaims } from "./tile-claims";
import { tabItemOfTile } from "./tile-tab-item";

let teamsOfRows: { rows: TerminalTabMirrorRow[]; teams: ReadonlyMap<string, string> } | null = null;

/** The team of each terminal tab's bare id, from the same rows the native mirror holds. */
function teams(): ReadonlyMap<string, string> {
  const rows = terminalTabMirrorRows(useViewerStore.getState());
  if (teamsOfRows?.rows !== rows)
    teamsOfRows = { rows, teams: new Map(rows.map((row) => [row.id, row.team])) };
  return teamsOfRows.teams;
}

const FACTS: BodyFacts = {
  get teams() {
    return teams();
  },
  tabOf: tabItemOfTile,
};

/** The owner last read for each tile asked about. */
const seen = new Map<string, string>();
const listeners = new Set<(keys: readonly string[]) => void>();
let offMap: (() => void) | null = null;
/** Tiles this window let go in a move that has not ended: their bodies stay unmounted here
 *  until the map names their new owner, or the move aborts. */
const released = new Set<string>();
/** The tile hosts mounted in this window. */
const hosts = new Set<TileHostHandle>();

function tell(keys: readonly string[]): void {
  for (const listener of listeners) listener(keys);
}

function ownerOf(tile: string): string {
  const owner = ownerOfBody(tile, FACTS);
  seen.set(tile, owner);
  return owner;
}

function onMapChange(): void {
  const changed = [...seen].filter(([tile, before]) => ownerOf(tile) !== before);
  if (changed.length === 0) return;
  const keys = changed.map(([tile]) => tile);
  for (const tile of keys) if (seen.get(tile) !== currentWindowLabel()) released.delete(tile);
  claims.ownersChanged(keys);
  tell(keys);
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
export function tileOwnerElsewhere(tile: string): string | null {
  const owner = ownerOf(tile);
  return owner === currentWindowLabel() ? null : owner;
}

/** {@link tileOwnerElsewhere}, kept current. */
export function useTileOwner(tile: string): string | null {
  return useSyncExternalStore(subscribe, () => tileOwnerElsewhere(tile));
}

const owns = (key: string) => !released.has(key) && tileOwnerElsewhere(key) === null;

/** This window's claims on the tiles it shows and another window holds. */
const claims = createTileClaims({
  owns,
  tell,
  async claim(tile) {
    // With tiles off nothing claims.
    if (!(await tilesEnabled())) return null;
    const key = itemKeyForTile(tile, teams());
    return key === null ? null : windowClaimItem(key, tabItemOfTile(tile));
  },
  async withdraw(tile) {
    const key = itemKeyForTile(tile, teams());
    if (key !== null) await windowClaimWithdraw(key);
  },
});

/** The tile host's owner gate: `ownerOfBody(key) === thisWindow`, and the claim a tile that
 *  becomes visible here makes for a body another window holds. */
export const TILE_OWNER_GATE: TileOwnerGate = {
  owns,
  subscribe,
  claiming: claims.claiming,
  visible(tile, visible) {
    claims.visible(tile, visible);
    for (const listener of [...visibleListeners]) listener(tile, visible);
  },
};

const visibleListeners = new Set<(tile: string, visible: boolean) => void>();

/** Hears each tile host's visibility edges in this window. */
export function onTileVisible(listener: (tile: string, visible: boolean) => void): () => void {
  visibleListeners.add(listener);
  return () => {
    visibleListeners.delete(listener);
  };
}

/** This window holds `tile`'s body. */
export const tileOwnedHere = owns;

/** The team of each terminal tab's bare id, for a tile's item key. */
export const tileTeams = teams;

/** Unmounts `tile`'s body here while a move carries it away. */
export function releaseTileBody(tile: string): void {
  // Read its owner now, so the map's change that names a new owner clears the release.
  ownerOf(tile);
  released.add(tile);
  tell([tile]);
}

/** Mounts `tile`'s body here again: the move that released it aborted. */
export function restoreTileBody(tile: string): void {
  if (released.delete(tile)) tell([tile]);
}

/** A tile host's `handleRef`, so a move can ask the window's hosts about a body. */
export function useTileHostRef(): (handle: TileHostHandle | null) => void {
  const [ref] = useState(() => {
    let held: TileHostHandle | null = null;
    return (handle: TileHostHandle | null) => {
      if (held) hosts.delete(held);
      held = handle;
      if (handle) hosts.add(handle);
    };
  });
  return ref;
}

/** A host in this window has `tile`'s body mounted, shown or not. */
export function tileBodyMounted(tile: string): boolean {
  return [...hosts].some((h) => h.hasBody(tile));
}

/** A host in this window shows `tile`'s body on screen. */
export function tileBodyVisible(tile: string): boolean {
  return [...hosts].some((h) => h.isBodyVisible(tile));
}

/** The frames mounted in `tile`'s body in this window. */
export function tileFrames(tile: string): HTMLIFrameElement[] {
  return [...hosts].flatMap((h) => h.framesOf(tile));
}

/** Forgets every owner read, for tests. */
export function resetTileOwnersForTests(): void {
  seen.clear();
  released.clear();
}
