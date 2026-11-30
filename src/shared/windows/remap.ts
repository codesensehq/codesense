// SPDX-License-Identifier: MIT
/**
 * The file nav's renames, moves and deletes, for every window. `main` remaps or closes its own
 * tab as before; when the owner map says a satellite holds the key, the registry follows it
 * there too (`window_remap_item`, `window_close_item`). Only the file nav comes here: an
 * agent's `move_content_file` and a rename outside the app remap nothing.
 *
 * A key a move holds is not rekeyed mid-move: the registry answers `{moving, retryMs}`, and the
 * pair waits for the next owner-map change. If `main` then owns the key, `main` remaps it; if
 * a satellite does, the registry is asked again. After `retryMs` with no answer the pair is
 * dropped and logged.
 */
import { logger } from "@/shared/lib/logger";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { MAIN_WINDOW_LABEL } from "@/shared/lib/current-window";
import { windowCloseItem, windowRemapItem } from "@/tauri/commands";

import { canonicalItemKey, itemKeyForTab, type ItemKey } from "./item-key";
import { onOwnerMapChange, ownerOfItem } from "./owner-map";

interface Waiting {
  team: string;
  oldPath: string;
  newPath: string;
  key: ItemKey;
  asking: boolean;
  /** The owner map changed while the registry was being asked. */
  changed: boolean;
  timer: ReturnType<typeof setTimeout>;
}

/** Remaps waiting for a move to end, by the old key's canonical string. */
const waiting = new Map<string, Waiting>();
let unsubscribe: (() => void) | null = null;

function stopWaiting(canonical: string): void {
  const w = waiting.get(canonical);
  if (!w) return;
  clearTimeout(w.timer);
  waiting.delete(canonical);
  if (waiting.size === 0 && unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
}

function onOwnersChanged(): void {
  for (const [canonical, w] of [...waiting]) {
    if (w.asking) {
      w.changed = true;
      continue;
    }
    if (ownerOfItem(w.key) === MAIN_WINDOW_LABEL) {
      stopWaiting(canonical);
      useViewerStore.getState().remapTabPath(w.team, w.oldPath, w.newPath);
      continue;
    }
    w.asking = true;
    w.changed = false;
    void askRegistry(w.team, w.oldPath, w.newPath).then((moving) => {
      w.asking = false;
      if (!moving) stopWaiting(canonical);
      else if (w.changed && waiting.get(canonical) === w) onOwnersChanged();
    });
  }
}

function wait(team: string, oldPath: string, newPath: string, retryMs: number): void {
  const key = itemKeyForTab(team, { path: oldPath });
  const canonical = canonicalItemKey(key);
  if (waiting.has(canonical)) return;
  const timer = setTimeout(() => {
    stopWaiting(canonical);
    logger.warn("windows", `remap of ${oldPath}: still moving after ${retryMs} ms; not remapped`);
  }, retryMs);
  waiting.set(canonical, { team, oldPath, newPath, key, asking: false, changed: false, timer });
  unsubscribe ??= onOwnerMapChange(onOwnersChanged);
}

/** Asks the registry to remap; returns whether a move holds the key, so the pair waits. */
async function askRegistry(team: string, oldPath: string, newPath: string): Promise<boolean> {
  try {
    const outcome = await windowRemapItem(team, oldPath, newPath);
    if (outcome.status === "moving") {
      wait(team, oldPath, newPath, outcome.retryMs);
      return true;
    }
    if (outcome.status === "collision") {
      logger.info("windows", `remap of ${oldPath}: ${newPath} is open in ${outcome.label}`);
    }
  } catch (e) {
    logger.warn("windows", `remap of ${oldPath} in its window failed: ${String(e)}`);
  }
  return false;
}

/** The file nav renamed or moved `oldPath` to `newPath` in `team`'s bucket. */
export async function remapItem(team: string, oldPath: string, newPath: string): Promise<void> {
  useViewerStore.getState().remapTabPath(team, oldPath, newPath);
  if (ownerOfItem(itemKeyForTab(team, { path: oldPath })) === MAIN_WINDOW_LABEL) return;
  await askRegistry(team, oldPath, newPath);
}

/** The file nav deleted `path` or moved it out of view. */
export async function closeItem(team: string, repoPath: string, path: string): Promise<void> {
  useViewerStore.getState().closeTab(team, repoPath, path);
  const key = itemKeyForTab(team, { path });
  if (ownerOfItem(key) === MAIN_WINDOW_LABEL) return;
  try {
    await windowCloseItem(key);
  } catch (e) {
    logger.warn("windows", `close of ${path} in its window failed: ${String(e)}`);
  }
}

/** Drops every waiting remap and its timer. */
export function resetRemapsForTests(): void {
  for (const canonical of [...waiting.keys()]) stopWaiting(canonical);
}
