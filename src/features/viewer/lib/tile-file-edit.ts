// SPDX-License-Identifier: MIT
/**
 * Which file tiles are editing, by copy and tile key, with the tiles flag on. A file shows twice in
 * a window only as one copy in the file area and one in the tiles; each copy edits on its own. A
 * Markdown or HTML tile's edit mode is its Source mode: the tab bar's Rendered · Source switch and
 * ⇧⌘V turn it on, and leaving it (`leaveTileFileEditing`) saves first, so nothing asks to discard.
 * Editing pins a preview tab; a closing window refuses it. Window-local state: it is not in the
 * group file and is not a kit op.
 */
import { useSyncExternalStore } from "react";

import { isWindowClosing } from "@/shared/windows/closing";

import { pinTilePreview } from "./tile-preview";
import { flushTileFile } from "./tile-save-flush";

/** Where a file's body is drawn: the file area, or a workspace's tiles. A file shows at most once
 *  in each, so the copy and the tile key name one body. */
export type FileCopy = "area" | "tiles";

export const FILE_COPIES: readonly FileCopy[] = ["area", "tiles"];

const editing: Record<FileCopy, Set<string>> = { area: new Set(), tiles: new Set() };
const listeners = new Set<() => void>();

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

/** Turns the file tile `key`'s edit mode off in `copy` once its text is saved: null when it left,
 *  else why the save failed, and the tile keeps editing so nothing is lost. */
export async function leaveTileFileEditing(
  key: string,
  copy: FileCopy = "tiles",
): Promise<string | null> {
  const failed = await flushTileFile(key, copy);
  if (failed === null) setTileFileEditing(key, false, copy);
  return failed;
}

/** How a Markdown or HTML tile shows its file: the page, or the text under it. */
export type TileFileMode = "rendered" | "source";

/** The mode the file tile `key` is in: Source while it edits, else Rendered. */
export function tileFileModeOf(key: string, copy: FileCopy = "tiles"): TileFileMode {
  return editing[copy].has(key) ? "source" : "rendered";
}

/** The mode of the file tile `key`; a render reading it redraws when that changes. */
export function useTileFileMode(key: string, copy: FileCopy = "tiles"): TileFileMode {
  return useTileFileEditing(key, copy) ? "source" : "rendered";
}

/** Puts the file tile `key` in `mode`: Source at once, Rendered once its text is saved. Null when
 *  it is there, else why the save failed (and the tile stays in Source). */
export async function setTileFileMode(
  key: string,
  mode: TileFileMode,
  copy: FileCopy = "tiles",
): Promise<string | null> {
  if (mode === "source") {
    setTileFileEditing(key, true, copy);
    return null;
  }
  return leaveTileFileEditing(key, copy);
}

/** Switches the file tile `key` between Rendered and Source (⇧⌘V). */
export function toggleTileFileMode(key: string, copy: FileCopy = "tiles"): Promise<string | null> {
  return setTileFileMode(key, editing[copy].has(key) ? "rendered" : "source", copy);
}

/** Forgets every tile's edit mode, so a test starts clean. */
export function resetTileFileEditForTests(): void {
  for (const copy of FILE_COPIES) editing[copy].clear();
  notify();
}
