// SPDX-License-Identifier: MIT
/**
 * A file tile's own panels, by tile key, with the tiles flag on: whether its Metadata band is
 * open, whether its "Relate a file…" picker is open, whether its Version history is open, and whether find
 * is docked under its bar.
 * The tab's ⋯ items and ⌘F set them and the tile's body draws them, so a panel outlives the menu
 * that opened it. Window-local state: it is not in the group file and is not a kit op.
 */
import { useSyncExternalStore } from "react";

type Panel = "metadata" | "relate" | "find" | "history";

const open: Record<Panel, Set<string>> = {
  metadata: new Set(),
  relate: new Set(),
  find: new Set(),
  history: new Set(),
};
const listeners = new Set<() => void>();

const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Opens or closes the file tile `key`'s `panel`. */
export function setTileFilePanel(key: string, panel: Panel, on: boolean): void {
  if (open[panel].has(key) === on) return;
  if (on) open[panel].add(key);
  else open[panel].delete(key);
  for (const listener of [...listeners]) listener();
}

/** Closes every panel of the file tile `key`, as its tab closes. */
export function closeTileFilePanels(key: string): void {
  const panels = Object.values(open).filter((keys) => keys.has(key));
  if (panels.length === 0) return;
  for (const keys of panels) keys.delete(key);
  for (const listener of [...listeners]) listener();
}

/** Whether the file tile `key`'s `panel` is open now, outside a render. */
export function isTilePanelOpenNow(key: string, panel: Panel): boolean {
  return open[panel].has(key);
}

/** Whether the file tile `key`'s `panel` is open; a render reading it redraws when that changes. */
export function useTileFilePanel(key: string, panel: Panel): boolean {
  return useSyncExternalStore(subscribe, () => open[panel].has(key));
}

/** Closes every tile's panels, so a test starts clean. */
export function resetTileFilePanelsForTests(): void {
  open.metadata.clear();
  open.relate.clear();
  open.find.clear();
  open.history.clear();
  for (const listener of [...listeners]) listener();
}
