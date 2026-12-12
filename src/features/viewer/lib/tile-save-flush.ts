// SPDX-License-Identifier: MIT
/**
 * Saves a file tile's pending edit on request. A file tile's editor registers how it saves
 * (`registerTileFlush`); a close, or leaving edit mode, asks it (`flushTileFile`) before it acts, so
 * an edit made a moment ago is never lost and nothing asks the person to discard it. A save that
 * fails says so in words, and the caller keeps the tab.
 */
import type { FileCopy } from "./tile-file-edit";

/** Saves what the tile holds; resolves null once the file is saved, else the error in words. */
export type TileFlush = () => Promise<string | null>;

const flushes = new Map<string, TileFlush>();
const idOf = (key: string, copy: FileCopy) => `${copy}|${key}`;

/** Registers how the tile `key` of `copy` saves; returns the unregister. */
export function registerTileFlush(key: string, copy: FileCopy, flush: TileFlush): () => void {
  const id = idOf(key, copy);
  flushes.set(id, flush);
  return () => {
    if (flushes.get(id) === flush) flushes.delete(id);
  };
}

/** Whether the tile `key` of `copy` has an editor to save. */
export function hasTileFlush(key: string, copy: FileCopy): boolean {
  return flushes.has(idOf(key, copy));
}

/** Saves the tile `key` of `copy`: null once saved (or when nothing is open to save), else why not. */
export async function flushTileFile(key: string, copy: FileCopy): Promise<string | null> {
  const flush = flushes.get(idOf(key, copy));
  if (!flush) return null;
  try {
    return await flush();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Saves every file tile's pending edit (quitting saves them all); each failure is logged by
 *  its own save, so this never throws. */
export async function flushAllTiles(): Promise<void> {
  await Promise.allSettled([...flushes.values()].map((flush) => flush()));
}

/** Forgets every registration, so a test starts clean. */
export function resetTileFlushesForTests(): void {
  flushes.clear();
}
