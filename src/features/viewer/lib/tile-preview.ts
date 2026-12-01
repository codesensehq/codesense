// SPDX-License-Identifier: MIT
/**
 * Preview tabs, with the tiles flag on: a file opened by a single click in the nav opens as a
 * preview, its name in italics, and the next preview open in the focused cell replaces it. Each
 * cell holds at most one. A preview is pinned, and stays, once it leaves the cell it opened in (moving,
 * splitting or tiling it), once it edits, or when it is opened again to keep (a double-click).
 *
 * Each preview is noted with the cell it opened in, so a tab found in any other cell is pinned
 * without any move having to say so. Window-local tab state: it is not in the group file and is
 * not a kit op; pinning a preview is not the kit's `pin` op, which pins a tile to the window.
 */
import { useSyncExternalStore } from "react";

import type { TileLayout } from "@/shared/tiling/tile-keys";
import { activateTab, openTab, replaceTab, tabsOf } from "@/shared/tiling/tile-tabs";

/** The cell each preview tab opened in, by tile key. */
let previews: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

function write(next: ReadonlyMap<string, string>): void {
  previews = next;
  for (const listener of [...listeners]) listener();
}

/** Whether `key` is a preview tab in `cells`: it is still in the cell it opened in. */
export function isPreviewIn(
  cells: TileLayout["cells"],
  map: ReadonlyMap<string, string>,
  key: string,
): boolean {
  const cell = map.get(key);
  return cell !== undefined && tabsOf(cells, cell).keys.includes(key);
}

/** The preview tab `cell` holds, or null. */
function previewOfCell(
  cells: TileLayout["cells"],
  map: ReadonlyMap<string, string>,
  cell: string,
): string | null {
  return tabsOf(cells, cell).keys.find((key) => map.get(key) === cell) ?? null;
}

/**
 * Where a preview open of `key`, a key no cell holds yet, lands: in place of the focused cell's
 * preview when it has one, shown, else as a new tab of the first cell of `order` with room; no other
 * cell's preview is replaced. `order` is the cells to try, the focused first. Null when none has
 * room.
 */
export function placePreviewKey(
  cells: TileLayout["cells"],
  map: ReadonlyMap<string, string>,
  key: string,
  order: readonly string[],
): { cells: TileLayout["cells"]; cell: string; replaced: string | null } | null {
  for (const into of order) {
    const replaced = into === order[0] ? previewOfCell(cells, map, into) : null;
    const next = replaced
      ? activateTab(replaceTab(cells, into, replaced, key), into, key)
      : openTab(cells, into, key);
    if (next !== cells) return { cells: next, cell: into, replaced };
  }
  return null;
}

/** Notes `key` as `cell`'s preview tab, forgetting `replaced`, the preview it replaced. */
export function setTilePreview(key: string, cell: string, replaced: string | null = null): void {
  const next = new Map(previews);
  if (replaced) next.delete(replaced);
  next.set(key, cell);
  write(next);
}

/** Pins `key`: it is no longer a preview. A tab that isn't one changes nothing. */
export function pinTilePreview(key: string): void {
  if (!previews.has(key)) return;
  const next = new Map(previews);
  next.delete(key);
  write(next);
}

/** The preview tabs and the cell each opened in. */
export function tilePreviews(): ReadonlyMap<string, string> {
  return previews;
}

/** The preview tabs; a render reading them redraws when one opens, is replaced or is pinned. */
export function useTilePreviews(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, () => previews);
}

/** Forgets every preview, so a test starts clean. */
export function resetTilePreviewsForTests(): void {
  write(new Map());
}
