// SPDX-License-Identifier: MIT
/**
 * Unsaved edits in file tiles, with the tiles flag on. A file tile's editor reports whether its
 * text differs from the file (`setTileFileDirty`, from its `onDirtyChange`), by the file's tile
 * key, its `doc:<org>:<team>/<path>` leaf id, and its copy: a file shows twice in a window only as
 * one copy in the file area and one in the tiles, each with its own buffer, so each keeps its own
 * mark and one going clean never wipes the other's. Three things read it:
 *
 * - The close: a check registered with `registerBeforeClose`, so every tile close (a tab's ✕ or
 *   its unsaved dot, ⌘W, Close Others, a verb) asks before the tab leaves its cell, by the copy
 *   being closed (`scope.inArea`: the area's, else the tiles'). A dirty file
 *   saves first (`flushTileFile`), with no dialog; a save that fails keeps the tab and says why. A
 *   file with no editor to save asks through the scope's `ask` ("Discard"); with no asker it
 *   refuses, naming the files and the fix (`confirm`, a verb's `{discard:true}`). The check drops no mark: the close drops it
 *   once the tab has left its cell (`tile-terminal-close.ts`, the tile keys), so a close that a
 *   later check refuses, or that fails, keeps the dot and the keep-alive.
 * - The host's keep-alive: a keep predicate, dirty in any copy, so a dirty file's body is never evicted, even when
 *   its leaf left the shown tree with no close (a rebased group file, a launch read).
 * - A window move: `isTileDirty` and `subscribeTileDirty` say whether a tile, or any tab its cell
 *   holds, has unsaved edits in any copy; `setTileClosing` marks a tile its window is closing.
 *
 * It adds no event and no live topic, and edits no viewer store: the flag-off view keeps its
 * team-keyed guard (`setEditingDirtyPaths`, `closeTab`). Its callers read the flag.
 */
import { useSyncExternalStore } from "react";

import { basename } from "@/shared/lib/path";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import {
  CLOSED,
  registerBeforeClose,
  type BeforeCloseCheck,
} from "@/shared/tiling/tile-before-close";
import { registerKeepPredicate } from "@/shared/tiling/tile-keep-alive";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { FILE_COPIES, type FileCopy } from "./tile-file-edit";
import { flushTileFile, hasTileFlush } from "./tile-save-flush";

const dirty: Record<FileCopy, Set<string>> = { area: new Set(), tiles: new Set() };
const closing = new Set<string>();
const listeners = new Set<() => void>();

/** Each copy's unsaved files as one value, replaced on each change, for a render to read. */
let snapshots: Record<FileCopy, ReadonlySet<string>> = { area: new Set(), tiles: new Set() };

const notify = () => {
  snapshots = { area: new Set(dirty.area), tiles: new Set(dirty.tiles) };
  for (const listener of [...listeners]) listener();
};

const subscribeAll = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** The file tiles of `copy` with unsaved edits, by key; a render reading it redraws when they
 *  change. */
export function useDirtyTileFiles(copy: FileCopy = "tiles"): ReadonlySet<string> {
  return useSyncExternalStore(subscribeAll, () => snapshots[copy]);
}

/** Marks the file tile `key` of `copy` as having unsaved edits, or not. */
export function setTileFileDirty(key: string, isDirty: boolean, copy: FileCopy = "tiles"): void {
  if (dirty[copy].has(key) === isDirty) return;
  if (isDirty) dirty[copy].add(key);
  else dirty[copy].delete(key);
  notify();
}

/** Drops the file `key`'s mark in every copy: a close that discarded its edits, once the tab left. */
export function clearTileFileDirty(key: string): void {
  for (const copy of FILE_COPIES) setTileFileDirty(key, false, copy);
}

/** Whether the file tile `key` itself has unsaved edits in `copy`. */
export function isTileFileDirty(key: string, copy: FileCopy = "tiles"): boolean {
  return dirty[copy].has(key);
}

/** Whether the file `key` has unsaved edits in any copy. */
export function isTileFileDirtyInAnyCopy(key: string): boolean {
  return FILE_COPIES.some((copy) => dirty[copy].has(key));
}

/** Moves the file `key`'s unsaved mark from the copy `from` to the copy `to`, as the tab moves. A
 *  `to` with a mark of its own keeps it: neither buffer's protection is dropped. */
export function carryTileFileDirty(key: string, from: FileCopy, to: FileCopy): void {
  if (from === to || !dirty[from].has(key)) return;
  setTileFileDirty(key, true, to);
  setTileFileDirty(key, false, from);
}

const anyDirty = () => FILE_COPIES.some((copy) => dirty[copy].size > 0);

/** The tabs a cell `key` holds in any team, beside `key` itself. */
function tabsHeldBy(key: string): string[] {
  const keys = [key];
  for (const cells of Object.values(useTileCellTabs.getState().byTeam))
    keys.push(...(cells.get(key)?.keys ?? []));
  return keys;
}

/** Whether the tile `key`, or any tab its cell holds, has unsaved edits. */
export function isTileDirty(key: string): boolean {
  return anyDirty() && tabsHeldBy(key).some(isTileFileDirtyInAnyCopy);
}

/** Calls `onChange` with `isTileDirty(key)` each time it changes; returns its unsubscribe. */
export function subscribeTileDirty(key: string, onChange: (isDirty: boolean) => void): () => void {
  let last = isTileDirty(key);
  const listener = () => {
    const now = isTileDirty(key);
    if (now === last) return;
    last = now;
    onChange(now);
  };
  listeners.add(listener);
  const offTabs = useTileCellTabs.subscribe(listener);
  return () => {
    listeners.delete(listener);
    offTabs();
  };
}

/** Marks the tile `key` as closing with its window, or not. */
export function setTileClosing(key: string, isClosing = true): void {
  if (isClosing) closing.add(key);
  else closing.delete(key);
}

/** Whether the tile `key` is marked closing. */
export function isTileClosing(key: string): boolean {
  return closing.has(key);
}

const fileName = (key: string) => {
  const ref = tileRefOfKey(key);
  return ref?.kind === "file" ? basename(ref.path) : key;
};

/** Lets `tileKeys` close when none has unsaved edits, the person discards them, or the caller
 *  confirmed; a cancel clears the tiles' closing mark. The marks stay until the close lands. */
const confirmClose: BeforeCloseCheck = async (tileKeys, { ask, confirm, inArea }) => {
  const copy: FileCopy = inArea ? "area" : "tiles";
  // The area holds no cell: its tabs are the keys themselves.
  const held = inArea ? tileKeys : tileKeys.flatMap(tabsHeldBy);
  const unsaved = [...new Set(held)].filter((k) => dirty[copy].has(k));
  if (unsaved.length === 0) return CLOSED;
  // A tile with an editor saves first; a save that fails keeps the tab, with its error in words.
  const saved = await Promise.all(
    unsaved.map(async (k) => (hasTileFlush(k, copy) ? await flushTileFile(k, copy) : undefined)),
  );
  const failed = unsaved.flatMap((k, i) => (typeof saved[i] === "string" ? [k] : []));
  if (failed.length > 0) {
    for (const key of tileKeys) closing.delete(key);
    return {
      closed: false,
      reason: "saveFailed",
      fix: `Couldn't save ${failed.map(fileName).join(", ")}: ${saved.find((r) => typeof r === "string")}`,
      files: failed.map(fileName),
    };
  }
  const left = unsaved.filter((_, i) => saved[i] === undefined);
  if (left.length === 0) return CLOSED;
  const files = left.map(fileName);
  const discard =
    confirm ||
    (!!ask &&
      (await ask({
        title:
          files.length === 1
            ? "Discard unsaved edits?"
            : `Discard unsaved edits in ${files.length} files?`,
        running: files,
        confirmLabel: "Discard",
      })));
  if (!discard) {
    for (const key of tileKeys) closing.delete(key);
    return {
      closed: false,
      reason: "unsavedEdits",
      fix: "Save or discard the edits first, or close with discard to lose them.",
      files,
    };
  }
  return CLOSED;
};

registerBeforeClose(confirmClose);
registerKeepPredicate(isTileFileDirtyInAnyCopy);

/** Forgets every mark, so a test starts clean. */
export function resetTileDirtyForTests(): void {
  for (const copy of FILE_COPIES) dirty[copy].clear();
  closing.clear();
  notify();
}
