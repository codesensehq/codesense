// SPDX-License-Identifier: MIT
/**
 * The pinned edge as a drop zone: the window's right edge band, as wide as the pinned bar. A
 * tile dragged into it pins there; a tab dragged into it is refused, as only a tile is pinned.
 * With the tiles flag off there is no zone. Pure: the drop handler draws and drops it.
 */
import type { DragPoint } from "@/shared/tiling/tile-drag";
import type { ZoneRect } from "@/shared/tiling/zones";

/** The band's width: the pinned bar's own (`w-8`). */
export const PIN_EDGE_BAND_PX = 32;

/** What the pointer at the edge is offered: a pin, a refusal, or nothing. */
export type PinEdgeHit = "pin" | "refused" | null;

export interface PinEdgeZoneOptions {
  drag: "tile" | "tab";
  tilesOn: boolean;
}

/** The right edge band of `windowRect`. */
export function pinEdgeBand(windowRect: ZoneRect): ZoneRect {
  const width = Math.min(PIN_EDGE_BAND_PX, windowRect.width);
  return {
    left: windowRect.left + windowRect.width - width,
    top: windowRect.top,
    width,
    height: windowRect.height,
  };
}

/** What a drag at `point` meets at the window's right edge. */
export function pinEdgeZoneAt(
  point: DragPoint,
  windowRect: ZoneRect,
  { drag, tilesOn }: PinEdgeZoneOptions,
): PinEdgeHit {
  if (!tilesOn) return null;
  const band = pinEdgeBand(windowRect);
  const inBand =
    point.x >= band.left &&
    point.x < band.left + band.width &&
    point.y >= band.top &&
    point.y < band.top + band.height;
  if (!inBand) return null;
  return drag === "tile" ? "pin" : "refused";
}
