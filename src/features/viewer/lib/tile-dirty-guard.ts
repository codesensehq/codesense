// SPDX-License-Identifier: MIT
/**
 * Unsaved edits in file tiles, with the tiles flag on. A file tile's editor reports whether its
 * text differs from the file (`setTileFileDirty`, from its `onDirtyChange`), by the file's tile
 * key, its `doc:<org>:<team>/<path>` leaf id. Three things read it:
 *
 * - The close: a check registered with `registerBeforeClose`, so every tile close (a tab's ✕ or
 *   its unsaved dot, ⌘W, Close Others, a verb) asks before the tab leaves its cell. A dirty file
 *   asks through the scope's `ask` ("Discard"); with no asker it refuses, naming the files and
 *   the fix (`confirm`, a verb's `{discard:true}`). The check drops no mark: the close drops it
 *   once the tab has left its cell (`tile-terminal-close.ts`, the tile keys), so a close that a
 *   later check refuses, or that fails, keeps the dot and the keep-alive.
 * - The host's keep-alive: a keep predicate, so a dirty file's body is never evicted, even when
 *   its leaf left the shown tree with no close (a rebased group file, a launch read).
 * - A window move: `isTileDirty` and `subscribeTileDirty` say whether a tile, or any tab its cell
 *   holds, has unsaved edits; `setTileClosing` marks a tile its window is closing.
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

const dirty = new Set<string>();
const closing = new Set<string>();
const listeners = new Set<() => void>();

/** The unsaved files as one value, replaced on each change, for a render to read. */
let snapshot: ReadonlySet<string> = new Set();

const notify = () => {
  snapshot = new Set(dirty);
  for (const listener of [...listeners]) listener();
};

const subscribeAll = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** The file tiles with unsaved edits, by key; a render reading it redraws when they change. */
export function useDirtyTileFiles(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeAll, () => snapshot);
}

/** Marks the file tile `key` as having unsaved edits, or not. */
export function setTileFileDirty(key: string, isDirty: boolean): void {
  if (dirty.has(key) === isDirty) return;
  if (isDirty) dirty.add(key);
  else dirty.delete(key);
  notify();
}

/** Whether the file tile `key` itself has unsaved edits. */
export function isTileFileDirty(key: string): boolean {
  return dirty.has(key);
}

/** The tabs a cell `key` holds in any team, beside `key` itself. */
function tabsHeldBy(key: string): string[] {
  const keys = [key];
  for (const cells of Object.values(useTileCellTabs.getState().byTeam))
    keys.push(...(cells.get(key)?.keys ?? []));
  return keys;
}

/** Whether the tile `key`, or any tab its cell holds, has unsaved edits. */
export function isTileDirty(key: string): boolean {
  return dirty.size > 0 && tabsHeldBy(key).some((k) => dirty.has(k));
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
const confirmClose: BeforeCloseCheck = async (tileKeys, { ask, confirm }) => {
  const unsaved = [...new Set(tileKeys.flatMap(tabsHeldBy))].filter((k) => dirty.has(k));
  if (unsaved.length === 0) return CLOSED;
  const files = unsaved.map(fileName);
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
registerKeepPredicate(isTileFileDirty);

/** Forgets every mark, so a test starts clean. */
export function resetTileDirtyForTests(): void {
  dirty.clear();
  closing.clear();
  notify();
}
