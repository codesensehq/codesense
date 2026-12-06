// SPDX-License-Identifier: MIT
/**
 * The Snapshot action of a live HTML doc, by file path. The doc's viewer registers the one trigger
 * it already has (capture, archive, toast) while it can snapshot, and the file tab's ⋯ item
 * requests it, so the menu and the viewer share one flow. Window-local state.
 */
import { useSyncExternalStore } from "react";

import { canonicalPath, normalize } from "./path";

const triggers = new Map<string, Map<symbol, () => void>>();
const listeners = new Set<() => void>();

const keyOf = (path: string) => canonicalPath(normalize(path));
const notify = () => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Registers `trigger` as the Snapshot action of the doc at `path`; the returned fn removes it. */
export function registerSnapshotTrigger(path: string, trigger: () => void): () => void {
  const key = keyOf(path);
  const id = Symbol();
  const entries = triggers.get(key) ?? new Map<symbol, () => void>();
  entries.set(id, trigger);
  triggers.set(key, entries);
  notify();
  return () => {
    entries.delete(id);
    if (!entries.size && triggers.get(key) === entries) triggers.delete(key);
    notify();
  };
}

/** Runs the Snapshot action of the doc at `path`; false when no live viewer offers one. */
export function requestSnapshot(path: string): boolean {
  const entries = triggers.get(keyOf(path));
  const trigger = entries && [...entries.values()].pop();
  if (!trigger) return false;
  trigger();
  return true;
}

/** Whether a live viewer of the doc at `path` offers Snapshot; a render reading it follows that. */
export function useCanSnapshot(path: string): boolean {
  return useSyncExternalStore(subscribe, () => triggers.has(keyOf(path)));
}
