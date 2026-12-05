// SPDX-License-Identifier: MIT
/**
 * Which file tiles are editing, by copy and tile key, with the tiles flag on. A file shows twice in
 * a window only as one copy in the file area and one in the tiles; each copy edits on its own. The tab's Edit turns a
 * tile's edit mode on; its Done asks the tile's editor to leave (`askTileEditDone`), and the
 * editor turns it off once its text is saved or discarded. Editing pins a preview tab; a closing window refuses it. Window-local
 * state: it is not in the group file and is not a kit op.
 */
import { useSyncExternalStore } from "react";

import { isWindowClosing } from "@/shared/windows/closing";

import { pinTilePreview } from "./tile-preview";

/** Where a file's body is drawn: the file area, or a workspace's tiles. A file shows at most once
 *  in each, so the copy and the tile key name one body. */
export type FileCopy = "area" | "tiles";

export const FILE_COPIES: readonly FileCopy[] = ["area", "tiles"];

const editing: Record<FileCopy, Set<string>> = { area: new Set(), tiles: new Set() };
const doneAsks = new Map<string, number>();
const listeners = new Set<() => void>();

const askKey = (key: string, copy: FileCopy) => `${copy}|${key}`;

const notify = () => {
  for (const listener of [...listeners]) listener();
};

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Turns the file tile `key`'s edit mode in `copy` on or off; on pins it when it is a preview. */
export function setTileFileEditing(key: string, on: boolean, copy: FileCopy = "tiles"): void {
  // A window that answered its close round clean takes no new edit until the round is cancelled.
  if (on && isWindowClosing()) return;
  if (on) pinTilePreview(key);
  if (editing[copy].has(key) === on) return;
  if (on) editing[copy].add(key);
  else editing[copy].delete(key);
  notify();
}

/** Turns the file `key`'s edit mode off in every copy: a tab that closes forgets it. */
export function clearTileFileEditing(key: string): void {
  for (const copy of FILE_COPIES) setTileFileEditing(key, false, copy);
}

/** Whether the file tile `key` is editing in `copy`. */
export function isTileFileEditing(key: string, copy: FileCopy = "tiles"): boolean {
  return editing[copy].has(key);
}

/** Whether the file `key` is editing in any copy. */
export function isTileFileEditingInAnyCopy(key: string): boolean {
  return FILE_COPIES.some((copy) => editing[copy].has(key));
}

/** Whether the file tile `key` is editing in `copy`; a render reading it redraws when that changes. */
export function useTileFileEditing(key: string, copy: FileCopy = "tiles"): boolean {
  return useSyncExternalStore(subscribe, () => editing[copy].has(key));
}

/** Moves the file `key`'s edit mode from the copy `from` to the copy `to`, as the tab moves. A
 *  `to` already editing stays editing. */
export function carryTileFileEditing(key: string, from: FileCopy, to: FileCopy): void {
  if (from === to || !editing[from].has(key)) return;
  setTileFileEditing(key, true, to);
  setTileFileEditing(key, false, from);
}

/** Asks the file tile `key`'s editor in `copy` to leave editing, as its own Done does. */
export function askTileEditDone(key: string, copy: FileCopy = "tiles"): void {
  const id = askKey(key, copy);
  doneAsks.set(id, (doneAsks.get(id) ?? 0) + 1);
  notify();
}

/** How many times the tile `key` was asked to leave editing in `copy`; the editor acts on each
 *  change. */
export function useTileEditDoneAsk(key: string, copy: FileCopy = "tiles"): number {
  return useSyncExternalStore(subscribe, () => doneAsks.get(askKey(key, copy)) ?? 0);
}

/** Forgets every tile's edit mode, so a test starts clean. */
export function resetTileFileEditForTests(): void {
  for (const copy of FILE_COPIES) editing[copy].clear();
  doneAsks.clear();
  notify();
}
