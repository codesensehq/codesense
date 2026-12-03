// SPDX-License-Identifier: MIT
/**
 * Which hidden tile bodies a window's tile host lets go. The host keeps at most
 * `tileKeepAliveMaxHidden` hidden bodies, least recently shown out first, and never evicts a
 * protected one: a pin, a key the caller keeps (a cell's active tab) or a key a registered keep
 * predicate names (a file with an unsaved edit, an agent that needs you). Protected bodies count
 * toward the cap; when they alone exceed it every other hidden body goes and the pass stops.
 * Under memory pressure the cap halves (`tileKeepAliveCap`). An evicted body that shows again
 * mounts anew, and the host reports it (`onEvictedReload`), so its reload is never silent.
 *
 * A visible body is never hidden, so it is never a candidate. A hidden body's frames still count
 * against the frame budget, which applies its own cap; this policy adds none to it.
 */
import { useSyncExternalStore } from "react";

import { VIEWER_PERF } from "../lib/viewer-perf-config";

export interface KeepAliveInput {
  /** The hidden bodies' keys, least recently shown first. */
  hidden: readonly string[];
  /** How many hidden bodies to keep. Default `tileKeepAliveMaxHidden`. */
  cap?: number;
  /** The window's pinned tile keys. Default none. */
  pins?: ReadonlySet<string>;
  /** Keys the caller never lets go, such as each cell's active tab. */
  keep?: (key: string) => boolean;
}

type KeepPredicate = (key: string) => boolean;

const predicates = new Set<KeepPredicate>();

/** Registers a predicate whose keys are never evicted. Returns its unregister. */
export function registerKeepPredicate(predicate: KeepPredicate): () => void {
  predicates.add(predicate);
  return () => {
    predicates.delete(predicate);
  };
}

/** Whether a registered keep predicate names `key`. */
export function isKeptByPredicate(key: string): boolean {
  for (const predicate of predicates) if (predicate(key)) return true;
  return false;
}

/** Forgets every registered predicate, so a test starts with none. */
export function resetKeepPredicatesForTests(): void {
  predicates.clear();
}

/** The hidden-body cap: `tileKeepAliveMaxHidden`, halved while the renderer is under memory
 *  pressure. */
export function tileKeepAliveCap(underPressure: boolean): number {
  return underPressure
    ? VIEWER_PERF.tileKeepAlivePressureMaxHidden
    : VIEWER_PERF.tileKeepAliveMaxHidden;
}

/** The hidden bodies to evict, least recent first, in one pass. */
export function evictHidden({
  hidden,
  cap = VIEWER_PERF.tileKeepAliveMaxHidden,
  pins,
  keep,
}: KeepAliveInput): string[] {
  let excess = hidden.length - cap;
  const evicted: string[] = [];
  for (const key of hidden) {
    if (excess <= 0) break;
    if (pins?.has(key) || keep?.(key) || isKeptByPredicate(key)) continue;
    evicted.push(key);
    excess -= 1;
  }
  return evicted;
}

type ReloadListener = (key: string) => void;

const reloadListeners = new Set<ReloadListener>();

/** Listens for a body the host evicted that mounts again, a new mount whose state started over.
 *  Returns its unsubscribe. */
export function onEvictedReload(listener: ReloadListener): () => void {
  reloadListeners.add(listener);
  return () => {
    reloadListeners.delete(listener);
  };
}

/** Tells the listeners that the host mounted `key` again after evicting it. */
export function reportEvictedReload(key: string): void {
  for (const listener of reloadListeners) listener(key);
}

/** The keys the host evicted and has not mounted again: their tabs show as unloaded. */
let evictedKeys: ReadonlySet<string> = new Set();
const evictedListeners = new Set<() => void>();

function setEvicted(next: ReadonlySet<string>): void {
  evictedKeys = next;
  for (const listener of evictedListeners) listener();
}

/** Records keys the host evicted. */
export function markEvicted(keys: Iterable<string>): void {
  setEvicted(new Set([...evictedKeys, ...keys]));
}

/** Whether the host evicted `key` since it last mounted; either way it no longer counts as
 *  evicted, as the host mounts it now. */
export function takeEvicted(key: string): boolean {
  if (!evictedKeys.has(key)) return false;
  const next = new Set(evictedKeys);
  next.delete(key);
  setEvicted(next);
  return true;
}

/** Forgets the evicted keys `open` no longer names: a tab closed while unloaded opens fresh,
 *  never as a reload. */
export function forgetClosedEvicted(open: (key: string) => boolean): void {
  const next = new Set([...evictedKeys].filter(open));
  if (next.size !== evictedKeys.size) setEvicted(next);
}

const subscribeEvicted = (listener: () => void) => {
  evictedListeners.add(listener);
  return () => {
    evictedListeners.delete(listener);
  };
};

/** The keys evicted and not mounted since, for the tabs that show them as unloaded. */
export function useEvictedKeys(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeEvicted, () => evictedKeys);
}
