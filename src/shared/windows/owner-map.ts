// SPDX-License-Identifier: MIT
/**
 * `main`'s copy of the satellite-owned map: every key a satellite holds → that
 * satellite's label, from `main`'s registry slice (`owners`). `main` owns every key not
 * in it. Reads are synchronous, so `main`'s store actions never wait on IPC.
 *
 * Tab keys are also indexed as `Map<team, Set<path>>`, so the viewer store's guard
 * (`guardSatelliteItems`) checks a tab with two lookups instead of building its key.
 */
import { windowGetSlice } from "@/tauri/commands";
import { logger } from "@/shared/lib/logger";
import {
  canonicalItemKey,
  itemKeyForTile,
  parseCanonicalItemKey,
  TAB_ITEM_KIND,
  TILE_ITEM_KIND,
  type ItemKey,
} from "./item-key";
import { createSliceHolder, type SliceHolder } from "./registry-client";
import { MAIN_WINDOW_LABEL } from "@/shared/lib/current-window";
import type { WindowSlice } from "./window-slice";
import { applyWindowClaimed } from "./window-claimed";
import { applyWindowShown } from "./window-shown";

const EMPTY_TABS: ReadonlyMap<string, ReadonlySet<string>> = new Map();

let owners: ReadonlyMap<string, string> = new Map();
let tabs: ReadonlyMap<string, ReadonlySet<string>> = EMPTY_TABS;
let tiles: ReadonlyMap<string, ReadonlySet<string>> = EMPTY_TABS;
let version = 0;
let read = false;
const listeners = new Set<() => void>();

/** Replaces the map with `next` (canonical key → satellite label) and tells listeners. */
export function applyOwnerMap(next: Record<string, string>): void {
  const nextOwners = new Map<string, string>();
  const nextTabs = new Map<string, Set<string>>();
  const nextTiles = new Map<string, Set<string>>();
  for (const [canonical, label] of Object.entries(next)) {
    const key = parseCanonicalItemKey(canonical);
    if (!key) {
      logger.warn("windows", `owner map: skipped a malformed key ${canonical}`);
      continue;
    }
    nextOwners.set(canonical, label);
    if (key.kind === TILE_ITEM_KIND) {
      let ids = nextTiles.get(label);
      if (!ids) nextTiles.set(label, (ids = new Set()));
      ids.add(key.id);
    }
    if (key.kind !== TAB_ITEM_KIND) continue;
    let paths = nextTabs.get(key.team);
    if (!paths) nextTabs.set(key.team, (paths = new Set()));
    paths.add(key.id);
  }
  owners = nextOwners;
  tabs = nextTabs.size === 0 ? EMPTY_TABS : nextTabs;
  tiles = nextTiles.size === 0 ? EMPTY_TABS : nextTiles;
  version += 1;
  read = true;
  for (const listener of listeners) listener();
}

/** Bumped by every map update, for a `useSyncExternalStore` read over `onOwnerMapChange`. */
export function ownerMapVersion(): number {
  return version;
}

/** Whether this window has read `main`'s map once: its first update, or a failed pull (no
 *  registry, where `main` owns all). Before it, a key a satellite holds reads as `main`'s. */
export function ownerMapRead(): boolean {
  return read;
}

/** The tile ids each satellite holds, by its label. */
export function satelliteTileIds(): ReadonlyMap<string, ReadonlySet<string>> {
  return tiles;
}

/** How many keys satellites hold; `0` means `main` owns everything. */
export function ownerMapSize(): number {
  return owners.size;
}

/** The satellite-owned tab paths, by `openTabs` bucket key. */
export function satelliteOwnedTabs(): ReadonlyMap<string, ReadonlySet<string>> {
  return tabs;
}

/** The label of the window that owns `key`. */
export function ownerOfItem(key: ItemKey): string {
  return owners.get(canonicalItemKey(key)) ?? MAIN_WINDOW_LABEL;
}

/** What a window knows of a tile's body: the viewer-state mirror's team of a bare id, and the
 *  `tab` key of a frame tile's content (`null` for any other tile). */
export interface BodyFacts {
  teams: ReadonlyMap<string, string>;
  tabOf(tile: string): ItemKey | null;
}

/**
 * The key that holds the body of the tile `tile`: its `tile` key when a satellite holds it,
 * else its content's `tab` key when a satellite holds that, else its own `tile` key. `null`
 * for a tile with no key, whose body is `main`'s. Rust's `Locked::body_holder` is the twin,
 * pinned by `fixtures/body-owners.json`.
 */
export function bodyHolder(tile: string, facts: BodyFacts): ItemKey | null {
  const own = itemKeyForTile(tile, facts.teams);
  if (own && owners.has(canonicalItemKey(own))) return own;
  const tab = facts.tabOf(tile);
  if (tab && owners.has(canonicalItemKey(tab))) return tab;
  return own;
}

/** The label of the window that owns the body of the tile `tile`. */
export function ownerOfBody(tile: string, facts: BodyFacts): string {
  const holder = bodyHolder(tile, facts);
  return holder ? ownerOfItem(holder) : MAIN_WINDOW_LABEL;
}

/** The number of the window `label` (its slice's `number`), or `null` when it can't be read. */
export async function windowNumberOf(label: string): Promise<number | null> {
  try {
    return (await windowGetSlice(label)).number ?? null;
  } catch {
    return null;
  }
}

/** Calls `listener` after every map update; returns the unsubscribe. */
export function onOwnerMapChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function createMainHolder() {
  return createSliceHolder((slice: WindowSlice) => {
    applyOwnerMap(slice.owners ?? {});
    applyWindowShown(slice.shown);
    applyWindowClaimed(slice.claimed);
  });
}

let mainHolder = createMainHolder();

/** `main`'s newest slice: a newer one replaces the map, an older one is ignored. */
export const mainSlice: SliceHolder = {
  offer: (slice) => mainHolder.offer(slice),
  current: () => mainHolder.current(),
};

/** Empties the map and forgets the held slice, without telling listeners. */
export function resetOwnerMapForTests(): void {
  owners = new Map();
  tabs = EMPTY_TABS;
  tiles = EMPTY_TABS;
  version = 0;
  read = false;
  mainHolder = createMainHolder();
}

/**
 * Pulls `main`'s slice into the map (the hydrate pull). A failed pull leaves the map as
 * it is: outside the app (tests, the mock) there is no registry and `main` owns all, so the
 * map counts as read. It tells no listener; the viewer's load, which awaits this pull, follows.
 */
export async function pullMainSlice(
  getSlice?: (label: string) => Promise<WindowSlice>,
): Promise<void> {
  try {
    mainSlice.offer(await (getSlice ?? windowGetSlice)(MAIN_WINDOW_LABEL));
  } catch (e) {
    logger.warn("windows", `main slice pull failed: ${String(e)}`);
    read = true;
  }
}
