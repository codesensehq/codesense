// SPDX-License-Identifier: MIT
/**
 * Which file tiles are editing, by tile key, with the tiles flag on. The tab's Edit turns a
 * tile's edit mode on; its Done asks the tile's editor to leave (`askTileEditDone`), and the
 * editor turns it off once its text is saved or discarded. Editing pins a preview tab; a closing window refuses it. Window-local
 * state: it is not in the group file and is not a kit op.
 */
import { useSyncExternalStore } from "react";

import { isWindowClosing } from "@/shared/windows/closing";

import { pinTilePreview } from "./tile-preview";

const editing = new Set<string>();
const doneAsks = new Map<string, number>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of [...listeners]) listener();
};

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Turns the file tile `key`'s edit mode on or off; on pins it when it is a preview. */
export function setTileFileEditing(key: string, on: boolean): void {
  // A window that answered its close round clean takes no new edit until the round is cancelled.
  if (on && isWindowClosing()) return;
  if (on) pinTilePreview(key);
  if (editing.has(key) === on) return;
  if (on) editing.add(key);
  else editing.delete(key);
  notify();
}

/** Whether the file tile `key` is editing. */
export function isTileFileEditing(key: string): boolean {
  return editing.has(key);
}

/** Whether the file tile `key` is editing; a render reading it redraws when that changes. */
export function useTileFileEditing(key: string): boolean {
  return useSyncExternalStore(subscribe, () => editing.has(key));
}

/** Asks the file tile `key`'s editor to leave editing, as its own Done does. */
export function askTileEditDone(key: string): void {
  doneAsks.set(key, (doneAsks.get(key) ?? 0) + 1);
  notify();
}

/** How many times the tile `key` was asked to leave editing; the editor acts on each change. */
export function useTileEditDoneAsk(key: string): number {
  return useSyncExternalStore(subscribe, () => doneAsks.get(key) ?? 0);
}

/** Forgets every tile's edit mode, so a test starts clean. */
export function resetTileFileEditForTests(): void {
  editing.clear();
  doneAsks.clear();
  notify();
}
