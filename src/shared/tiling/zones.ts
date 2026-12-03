// SPDX-License-Identifier: MIT
// ---------------------------------------------------------------------------
// The one drop-zone rule. Each tile has four edge bands; a drop on a band splits that tile toward
// that side. A tile drag or a tab drag also has the centre: a tab joins the tile there, a tile
// swaps with it. The DOM draws the zones from `EDGE_BANDS` and `CENTRE_BAND` and the drag asks
// `resolveZoneAt`, so what a user sees highlighted and where a drop lands never disagree.
// ---------------------------------------------------------------------------

import type { Axis, SplitSide } from "./mosaic-tree";

/** A drop side on a tile. `center` never splits: a tab joins the tile there, a tile swaps. */
export type TileDropSide = "left" | "right" | "top" | "bottom" | "center";

/** The four edge sides, the only sides that produce a split. */
export const TILE_EDGE_SIDES = ["left", "right", "top", "bottom"] as const;
export type TileEdgeSide = (typeof TILE_EDGE_SIDES)[number];

/** One edge band, as fractions of its tile's box. */
export interface EdgeBand {
  side: TileEdgeSide;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The bands, in hit order. Left and right take the outer quarter of the width at full height,
 *  so they win the corners; top and bottom take the outer quarter of the height over the middle
 *  half of the width. The centre is inert. Every band is half-open: it holds its left and top
 *  edges, not its right and bottom ones. */
export const EDGE_BANDS: readonly EdgeBand[] = [
  { side: "left", x: 0, y: 0, w: 0.25, h: 1 },
  { side: "right", x: 0.75, y: 0, w: 0.25, h: 1 },
  { side: "top", x: 0.25, y: 0, w: 0.5, h: 0.25 },
  { side: "bottom", x: 0.25, y: 0.75, w: 0.5, h: 0.25 },
];

/** The split each edge makes: the new tile goes before or after its target, on that axis. */
export const EDGE_SPLIT: Readonly<Record<TileEdgeSide, { axis: Axis; side: SplitSide }>> = {
  left: { axis: "row", side: "before" },
  right: { axis: "row", side: "after" },
  top: { axis: "column", side: "before" },
  bottom: { axis: "column", side: "after" },
};

/** The centre, the part of a tile no edge band holds: what a drag's centre zone covers. */
export const CENTRE_BAND: Readonly<Omit<EdgeBand, "side">> = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };

/** Where a drop lands, as fractions of its tile's box: the half of the tile toward an edge for a
 *  split, the whole tile for the centre (a tab joins it, a tile swaps with it). The drag's overlay
 *  outlines this for the live zone, so what lights is the space the dropped tile will take, while
 *  the bands above stay the hit areas. */
export const LANDING_BANDS: Readonly<Record<TileDropSide, Omit<EdgeBand, "side">>> = {
  left: { x: 0, y: 0, w: 0.5, h: 1 },
  right: { x: 0.5, y: 0, w: 0.5, h: 1 },
  top: { x: 0, y: 0, w: 1, h: 0.5 },
  bottom: { x: 0, y: 0.5, w: 1, h: 0.5 },
  center: { x: 0, y: 0, w: 1, h: 1 },
};

/** What a drag holds: one tab, or a whole tile, grabbed by the empty part of its tab bar. */
export type TileDragKind = "tab" | "tile";

/** What a drop on a zone does: split toward an edge, join the tile as a tab, or swap with it. */
export type ZoneAction = "split" | "join" | "swap";

export interface ZoneRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A tile as the zone rule sees it: its id, its box and the sides it doesn't offer. */
export interface ZoneTile {
  id: string;
  rect: ZoneRect;
  disabledSides?: readonly TileDropSide[];
}

export interface ZoneHit {
  tileId: string;
  side: TileEdgeSide;
}

/** A drag's zone: the edge bands split for a tab drag and a tile drag alike; the centre joins
 *  for a tab and swaps for a tile. */
export interface DragZoneHit {
  tileId: string;
  side: TileDropSide;
  action: ZoneAction;
}

export interface DragZoneOptions {
  drag: TileDragKind;
}

/** A band's box inside a tile's box. */
export function bandRect(rect: ZoneRect, band: Omit<EdgeBand, "side">): ZoneRect {
  return {
    left: rect.left + band.x * rect.width,
    top: rect.top + band.y * rect.height,
    width: band.w * rect.width,
    height: band.h * rect.height,
  };
}

/** The box a drop on `side` of a tile lands in: see `LANDING_BANDS`. */
export function landingRect(rect: ZoneRect, side: TileDropSide): ZoneRect {
  return bandRect(rect, LANDING_BANDS[side]);
}

const contains = (r: ZoneRect, p: { x: number; y: number }) =>
  p.x >= r.left && p.x < r.left + r.width && p.y >= r.top && p.y < r.top + r.height;

/** The band under `point`, or null. The first tile containing the point decides: a point on its
 *  centre or on a side it disables is null, never a neighbour's band. With a drag, the centre is
 *  a zone too. Which zones keep the floor is the drag's to say, as disabled sides
 *  (`dragZoneTiles`). */
export function resolveZoneAt(
  point: { x: number; y: number },
  tiles: readonly ZoneTile[],
): ZoneHit | null;
export function resolveZoneAt(
  point: { x: number; y: number },
  tiles: readonly ZoneTile[],
  options: DragZoneOptions,
): DragZoneHit | null;
export function resolveZoneAt(
  point: { x: number; y: number },
  tiles: readonly ZoneTile[],
  options?: DragZoneOptions,
): ZoneHit | DragZoneHit | null {
  const tile = tiles.find((t) => contains(t.rect, point));
  if (!tile) return null;
  const band = EDGE_BANDS.find((b) => contains(bandRect(tile.rect, b), point));
  const side: TileDropSide | undefined = band?.side ?? (options ? "center" : undefined);
  if (!side || tile.disabledSides?.includes(side)) return null;
  if (!options) return { tileId: tile.id, side: side as TileEdgeSide };
  const action: ZoneAction = side !== "center" ? "split" : options.drag === "tab" ? "join" : "swap";
  return { tileId: tile.id, side, action };
}

const SPLIT_LABEL: Record<TileEdgeSide, string> = {
  left: "Split left",
  right: "Split right",
  top: "Split up",
  bottom: "Split down",
};

/** A zone's label, as the drag's overlay draws it and the hint names it. */
export function zoneLabel(zone: Pick<DragZoneHit, "side" | "action">): string {
  if (zone.action === "join") return "Join as tab";
  if (zone.action === "swap" || zone.side === "center") return "Swap";
  return SPLIT_LABEL[zone.side];
}
