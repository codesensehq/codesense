// SPDX-License-Identifier: MIT
/**
 * The live tile drag, as the screen draws it: the zones over the tiles, the ghost under the
 * pointer and a tab bar's gap. Plain module state read through React's external-store hook, so
 * a move redraws only the drag layer and the one bar whose gap changed, never a tile body.
 * `tile-drop-handler.ts` is its only writer; nothing here is written to any store.
 */
import { useSyncExternalStore } from "react";

import { TILE_DRAGGING_ATTR } from "@/shared/tiling/tile-group";
import type { TileDragSource } from "@/shared/tiling/tile-drops";
import type { DragZoneHit, ZoneRect, ZoneTile } from "@/shared/tiling/zones";

export interface TileDragView {
  source: TileDragSource;
  /** What the ghost names: the dragged tab or tile. */
  name: string;
  point: { x: number; y: number };
  /** The tiles the drag can drop on, with the sides each disables. */
  tiles: readonly ZoneTile[];
  /** The zone under the pointer, or null. */
  zone: DragZoneHit | null;
  /** A tab moved along its own bar: the gap it would drop in, by the bar's tile. */
  gap: { cell: string; index: number } | null;
  /** The pinned edge, offered to a one-tab tile while a pinned edge is in the window: its band,
   *  live while the pointer is in it, and what a drop there does. Absent otherwise. */
  pinEdge?: { rect: ZoneRect; live: boolean; label: string } | null;
  /** The closed file area, offered to a file while the area is closed: a band in the top row
   *  over where the area will open, live while the pointer is on it, with the landing outline
   *  of the area then. Absent otherwise. */
  areaBand?: { rect: ZoneRect; live: boolean; label: string; landing: ZoneRect | null } | null;
}

let view: TileDragView | null = null;
const listeners = new Set<() => void>();

/** Sets the live drag, or ends it with null. */
export function setTileDragView(next: TileDragView | null): void {
  if (next === view) return;
  view = next;
  // A divider's hit area over the bodies takes no pointer while a drag is live.
  document.documentElement.toggleAttribute(TILE_DRAGGING_ATTR, next !== null);
  for (const listener of listeners) listener();
}

export function getTileDragView(): TileDragView | null {
  return view;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The live drag, for the drag layer. */
export function useTileDragView(): TileDragView | null {
  return useSyncExternalStore(subscribe, getTileDragView, getTileDragView);
}

/** The gap a tab dragged along `cell`'s bar would drop in, or null: a move elsewhere never
 *  redraws this bar. */
export function useTileDropGap(cell: string): number | null {
  const gapOf = () => (view?.gap?.cell === cell ? view.gap.index : null);
  return useSyncExternalStore(subscribe, gapOf, gapOf);
}

/** The tab being dragged along `cell`'s own bar, or null: a move never redraws this bar unless
 *  the drag is one of its tabs. */
export function useTileDragKey(cell: string): string | null {
  const keyOf = () =>
    (view?.source.kind === "tab" || view?.source.kind === "outside") && view.source.cell === cell
      ? view.source.key
      : null;
  return useSyncExternalStore(subscribe, keyOf, keyOf);
}
